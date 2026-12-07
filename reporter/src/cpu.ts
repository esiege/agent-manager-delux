// What used this PC's CPU since the heartbeat before, for the heartbeat (system.ts): each Claude
// Code session with every process it started, then the other programs by process name, the
// busiest first. The process list gives each process's CPU time since it started; what it used in
// between is the difference from the last reading. A program that started and ended between two
// readings isn't in either list, so its CPU isn't counted here. Pure: system.ts keeps the readings.

import { CPU_PARTS_MAX, CPU_USES_MAX, type CpuPart, type CpuUse, type SystemUsage } from '@agent-manager-delux/shared';
import { programName, sessionOwners, type SessionProcess } from './memory';

/** One process, as the process list gives it. */
export interface ProcessCpu {
  pid: number;
  ppid: number;
  name: string;
  /** The CPU time it has used since it started, in ms. */
  cpuMs?: number;
}

/** One reading of the CPU: each process's CPU time, and every core's. */
export interface CpuReading {
  /** When it was read, in ms since 1970. */
  at: number;
  /** Each process's CPU time in ms, by PID and name: a PID used again is another program. */
  times: Map<string, number>;
  /** The time every core has had, busy and idle, in ms, and the idle part of it. */
  totalMs: number;
  idleMs: number;
}

/** Programs kept by name; the rest are added up as one. */
const TOP_APPS = 15;
/** Readings closer together than this say too little. */
const MIN_SPAN_MS = 5_000;
/** Windows lists the idle time as a process; it isn't one. */
const IDLE = /^(system idle process|idle)$/i;

const keyOf = (p: ProcessCpu) => `${p.pid}:${p.name}`;
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

export function cpuReading(procs: ProcessCpu[], cores: { totalMs: number; idleMs: number }, at = Date.now()): CpuReading {
  const times = new Map<string, number>();
  for (const p of procs) if (p.cpuMs !== undefined && !IDLE.test(p.name)) times.set(keyOf(p), p.cpuMs);
  return { at, times, ...cores };
}

/**
 * "1-02:03:04", "02:03:04" or "03:04" (Linux), "0:01.23" (macOS): ps's CPU time, in ms. Undefined
 * when it doesn't read.
 */
export function parseCpuTime(s: string): number | undefined {
  const m = /^(?:(\d+)-)?(\d+(?::\d+){0,2}(?:\.\d+)?)$/.exec(s.trim());
  if (!m) return undefined;
  let seconds = 0;
  for (const part of m[2]!.split(':')) seconds = seconds * 60 + Number(part);
  return Number.isFinite(seconds) ? Math.round((Number(m[1] ?? 0) * 86_400 + seconds) * 1000) : undefined;
}

interface Sum {
  processes: number;
  ms: number;
}

/**
 * What used the CPU between two readings, as shares of the whole PC (every core), with the
 * sessions first, the busiest programs, and the rest together. Null when the readings don't span
 * enough time to say.
 */
export function cpuUses(
  before: CpuReading,
  now: CpuReading,
  procs: ProcessCpu[],
  sessions: SessionProcess[],
): { span: NonNullable<SystemUsage['cpu']['span']>; uses: CpuUse[] } | null {
  const totalMs = now.totalMs - before.totalMs;
  if (totalMs <= 0 || now.at - before.at < MIN_SPAN_MS) return null;
  const share = (ms: number) => Math.min(100, round((ms / totalMs) * 100, 2));
  const busy = Math.max(0, Math.min(100, round((1 - (now.idleMs - before.idleMs) / totalMs) * 100, 1)));

  const ownerOf = sessionOwners(procs, sessions);
  const sessionSums = new Map<string, { s: SessionProcess; sum: Sum; parts: Map<string, CpuPart & { ms: number }> }>();
  const apps = new Map<string, Sum>();
  for (const p of procs) {
    if (p.cpuMs === undefined || IDLE.test(p.name)) continue;
    const was = before.times.get(keyOf(p));
    // New since the last reading, or a PID used again by a program of the same name: all of it is new.
    const ms = was === undefined || was > p.cpuMs ? p.cpuMs : p.cpuMs - was;
    const name = programName(p.name);
    const s = ownerOf(p.pid);
    if (s) {
      let one = sessionSums.get(s.agentId);
      if (!one) sessionSums.set(s.agentId, (one = { s, sum: { processes: 0, ms: 0 }, parts: new Map() }));
      one.sum.processes += 1;
      one.sum.ms += ms;
      let part = one.parts.get(name);
      if (!part) one.parts.set(name, (part = { name, processes: 0, percent: 0, ms: 0 }));
      part.processes += 1;
      part.ms += ms;
      continue;
    }
    let app = apps.get(name);
    if (!app) apps.set(name, (app = { processes: 0, ms: 0 }));
    app.processes += 1;
    app.ms += ms;
  }

  const uses: CpuUse[] = [...sessionSums.values()]
    .sort((a, b) => b.sum.ms - a.sum.ms)
    .slice(0, CPU_USES_MAX - TOP_APPS - 1)
    .map(({ s, sum, parts }) => ({
      kind: 'session',
      name: s.name,
      agentId: s.agentId,
      project: s.project,
      processes: sum.processes,
      percent: share(sum.ms),
      parts: [...parts.values()]
        .filter((p) => p.ms > 0)
        .sort((a, b) => b.ms - a.ms)
        .slice(0, CPU_PARTS_MAX)
        .map(({ name, processes, ms }) => ({ name, processes, percent: share(ms) })),
    }));
  // Programs that used a share too small to show go in with the rest.
  const ranked = [...apps.entries()].sort((a, b) => b[1].ms - a[1].ms);
  const top = ranked.filter(([, sum]) => share(sum.ms) > 0).slice(0, TOP_APPS);
  for (const [name, sum] of top) uses.push({ kind: 'app', name, processes: sum.processes, percent: share(sum.ms) });
  const rest: Sum = { processes: 0, ms: 0 };
  for (const [, sum] of ranked.slice(top.length)) {
    rest.processes += sum.processes;
    rest.ms += sum.ms;
  }
  if (rest.processes) uses.push({ kind: 'rest', name: 'Everything else', processes: rest.processes, percent: share(rest.ms) });
  return { span: { seconds: Math.round((now.at - before.at) / 1000), percent: busy }, uses };
}

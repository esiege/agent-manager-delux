// What uses this PC's memory, for the heartbeat (system.ts): each Claude Code session with every
// process it started (its shells, MCP servers, dev servers, game builds), then the other programs
// by process name, the biggest first. Pure: system.ts reads the process list and the sessions.

import { MEMORY_PARTS_MAX, MEMORY_USES_MAX, type MemoryPart, type MemoryUse } from '@agent-manager-delux/shared';

/** One process, as the process list gives it. */
export interface ProcessMemory {
  pid: number;
  ppid: number;
  /** The program's name; a path or .exe is taken off. */
  name: string;
  ramBytes: number;
  /** Private bytes, on Windows. */
  committedBytes?: number;
  /** The CPU time it has used since it started, in ms (cpu.ts). */
  cpuMs?: number;
}

/** A live session, from its session.json. */
export interface SessionProcess {
  pid: number;
  agentId: string;
  name: string;
  project: string;
}

/** Programs kept by name; the rest are added up as one. */
const TOP_APPS = 15;
/** How far up the tree a process is followed to find its session. */
const MAX_DEPTH = 64;

/** "C:\Program Files\Foo\Foo.exe" and "/usr/bin/foo" as "Foo" and "foo". */
export function programName(name: string): string {
  const base = name.trim().split(/[\\/]/).pop() ?? '';
  return base.replace(/\.exe$/i, '') || name.trim();
}

/**
 * The process a session's hooks ran under is Claude Code (claude.exe, or node with an npm install).
 * A PID that now belongs to anything else was reused after the window closed.
 */
export const looksLikeClaude = (name: string) => /^(claude|node)$/i.test(programName(name));

interface Sum {
  processes: number;
  ramBytes: number;
  committedBytes?: number;
}

function add(sum: Sum, p: ProcessMemory) {
  sum.processes += 1;
  sum.ramBytes += p.ramBytes;
  if (p.committedBytes !== undefined) sum.committedBytes = (sum.committedBytes ?? 0) + p.committedBytes;
}

/**
 * Largest first, by the larger of its RAM and its committed memory: committed is what a program
 * asked for, but Windows' compressed memory sits in RAM without committing any.
 */
const size = (s: Sum) => Math.max(s.ramBytes, s.committedBytes ?? 0);
const bySize = (a: Sum, b: Sum) => size(b) - size(a);

/**
 * Finds the session each process belongs to: the nearest one above it, if any, so a session
 * started from another session's shell is its own. Also used for the CPU (cpu.ts).
 */
export function sessionOwners(procs: { pid: number; ppid: number; name: string }[], sessions: SessionProcess[]): (pid: number) => SessionProcess | null {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const sessionAt = new Map<number, SessionProcess>();
  for (const s of sessions) {
    const p = byPid.get(s.pid);
    if (p && looksLikeClaude(p.name)) sessionAt.set(s.pid, s);
  }

  const owner = new Map<number, SessionProcess | null>();
  return (pid: number): SessionProcess | null => {
    const chain: number[] = [];
    let found: SessionProcess | null = null;
    for (let at = pid, depth = 0; depth < MAX_DEPTH; depth++) {
      if (owner.has(at)) {
        found = owner.get(at)!;
        break;
      }
      chain.push(at);
      const s = sessionAt.get(at);
      if (s) {
        found = s;
        break;
      }
      const parent = byPid.get(at)?.ppid;
      if (parent === undefined || parent === at || parent <= 0 || chain.includes(parent)) break;
      at = parent;
    }
    for (const c of chain) owner.set(c, found);
    return found;
  };
}

/** Splits the process list into sessions, the biggest programs, and the rest together. */
export function memoryUses(procs: ProcessMemory[], sessions: SessionProcess[]): MemoryUse[] {
  const ownerOf = sessionOwners(procs, sessions);
  const sessionSums = new Map<string, { s: SessionProcess; sum: Sum; parts: Map<string, MemoryPart> }>();
  const apps = new Map<string, Sum>();
  for (const p of procs) {
    const name = programName(p.name);
    const s = ownerOf(p.pid);
    if (s) {
      let one = sessionSums.get(s.agentId);
      if (!one) sessionSums.set(s.agentId, (one = { s, sum: { processes: 0, ramBytes: 0 }, parts: new Map() }));
      add(one.sum, p);
      let part = one.parts.get(name);
      if (!part) one.parts.set(name, (part = { name, processes: 0, ramBytes: 0 }));
      add(part, p);
      continue;
    }
    let app = apps.get(name);
    if (!app) apps.set(name, (app = { processes: 0, ramBytes: 0 }));
    add(app, p);
  }

  const out: MemoryUse[] = [...sessionSums.values()]
    .sort((a, b) => bySize(a.sum, b.sum))
    .slice(0, MEMORY_USES_MAX - TOP_APPS - 1)
    .map(({ s, sum, parts }) => ({
      kind: 'session',
      name: s.name,
      agentId: s.agentId,
      project: s.project,
      ...sum,
      parts: [...parts.values()].sort(bySize).slice(0, MEMORY_PARTS_MAX),
    }));
  const ranked = [...apps.entries()].sort((a, b) => bySize(a[1], b[1]));
  for (const [name, sum] of ranked.slice(0, TOP_APPS)) out.push({ kind: 'app', name, ...sum });
  const rest: Sum = { processes: 0, ramBytes: 0 };
  for (const [, sum] of ranked.slice(TOP_APPS)) {
    rest.processes += sum.processes;
    rest.ramBytes += sum.ramBytes;
    if (sum.committedBytes !== undefined) rest.committedBytes = (rest.committedBytes ?? 0) + sum.committedBytes;
  }
  if (rest.processes) out.push({ kind: 'rest', name: 'Everything else', ...rest });
  return out;
}

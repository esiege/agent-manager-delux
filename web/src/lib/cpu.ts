// What used a PC's CPU over its last heartbeat's span (about a minute), as the Reporting tab shows
// it (components/CpuBreakdown.tsx): the heartbeat's list (reporter/src/cpu.ts) turned into rows,
// with the CPU time no running program accounts for and the idle time added. Shares are of the
// whole PC: every core.

import type { CpuUse, SystemUsage } from '@agent-manager-delux/shared';
import type { MemoryGroup } from './memory';
import { programLabel } from './memory';

/** The groups of the split bar: the memory tab's, so the colors mean the same. */
export type CpuGroup = MemoryGroup;

export interface CpuRow {
  key: string;
  group: CpuGroup;
  label: string;
  /** The process name, when the label is a friendlier one. */
  program?: string;
  processes: number;
  /** Share of the whole PC's CPU, 0 to 100. */
  percent: number;
  /** A session's agent and project; the Claude Code row's sessions. */
  use?: CpuUse;
  sessions?: CpuUse[];
}

export interface CpuView {
  /** The CPU's use over the span, 0 to 100, and the span. */
  percent: number;
  seconds: number;
  cores: number;
  model: string;
  /** Share by group, for the split bar, and what's idle. */
  groups: Record<CpuGroup, number>;
  idle: number;
  /** Busiest first; the catch-alls (the rest, the unaccounted) last. */
  rows: CpuRow[];
  sessions: number;
}

/** The rows for one PC; null when its agentctl doesn't send the breakdown yet. */
export function cpuView(system: SystemUsage): CpuView | null {
  const { span, uses, cores, model } = system.cpu;
  if (!span || !uses?.length) return null;
  const sessions = uses.filter((u) => u.kind === 'session');
  const groups: Record<CpuGroup, number> = { claude: 0, programs: 0, system: 0 };
  const rows: CpuRow[] = [];
  if (sessions.length) {
    const row: CpuRow = {
      key: 'claude',
      group: 'claude',
      label: 'Claude Code sessions',
      processes: sessions.reduce((n, s) => n + s.processes, 0),
      percent: sessions.reduce((n, s) => n + s.percent, 0),
      sessions: [...sessions].sort((a, b) => b.percent - a.percent),
    };
    groups.claude = row.percent;
    rows.push(row);
  }
  for (const u of uses) {
    if (u.kind !== 'app') continue;
    const label = programLabel(u.name);
    rows.push({ key: `app:${u.name}`, group: 'programs', label, ...(label !== u.name ? { program: u.name } : {}), processes: u.processes, percent: u.percent, use: u });
    groups.programs += u.percent;
  }
  rows.sort((a, b) => b.percent - a.percent);

  const rest = uses.find((u) => u.kind === 'rest');
  if (rest) {
    rows.push({ key: 'rest', group: 'programs', label: 'Everything else', processes: rest.processes, percent: rest.percent });
    groups.programs += rest.percent;
  }
  // What no running program accounts for: drivers and interrupts, and programs that ended in the span.
  const accounted = uses.reduce((n, u) => n + u.percent, 0);
  const unaccounted = Math.max(0, span.percent - accounted);
  if (unaccounted >= 0.05) {
    rows.push({ key: 'system', group: 'system', label: system.memory.commit ? 'Drivers and short-lived programs' : 'Kernel and short-lived programs', processes: 0, percent: unaccounted });
    groups.system = unaccounted;
  }
  return { percent: span.percent, seconds: span.seconds, cores, model, groups, idle: Math.max(0, 100 - Math.max(span.percent, accounted)), rows, sessions: sessions.length };
}

/** "23%", "4.5%", "<0.1%": a share as people read it. */
export function percentLabel(p: number): string {
  if (p <= 0) return '0%';
  if (p < 0.1) return '<0.1%';
  return p >= 10 ? `${Math.round(p)}%` : `${p.toFixed(1)}%`;
}

/** A share of a PC with this many cores, as cores: "1.2 cores", "0.05 cores". */
export function coresLabel(p: number, cores: number): string {
  const n = (p / 100) * cores;
  if (n <= 0) return '0 cores';
  if (n < 0.01) return '<0.01 cores';
  const text = n >= 10 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : n.toFixed(2);
  return `${text} ${text === '1.0' ? 'core' : 'cores'}`;
}

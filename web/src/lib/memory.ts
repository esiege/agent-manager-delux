// What uses a PC's memory, as the Reporting tab shows it (components/MemoryBreakdown.tsx): the
// heartbeat's list (reporter/src/memory.ts) turned into rows, with the RAM no program holds and the
// free RAM added, and the programs given the names people know them by.

import type { MemoryUse, SystemUsage } from '@agent-manager-delux/shared';

/** The three groups of the split bar, by the job their color does. */
export type MemoryGroup = 'claude' | 'programs' | 'system';

export interface MemoryRow {
  key: string;
  group: MemoryGroup;
  label: string;
  /** The process name, when the label is a friendlier one. */
  program?: string;
  processes: number;
  ramBytes: number;
  committedBytes: number | null;
  /** A session's agent and project; the Claude Code row's sessions. */
  use?: MemoryUse;
  sessions?: MemoryUse[];
}

export interface MemoryView {
  usedBytes: number;
  totalBytes: number;
  freeBytes: number;
  commit: { usedBytes: number; limitBytes: number } | null;
  /** RAM by group, for the split bar. */
  ram: Record<MemoryGroup, number>;
  /** Largest first; the catch-alls (the rest, Windows) last. */
  rows: MemoryRow[];
  sessions: number;
}

/** Process names as people know them. Anything else shows as it is. */
const PROGRAMS: Record<string, string> = {
  claude: 'Claude Code (not reporting)',
  code: 'VS Code',
  'code - insiders': 'VS Code Insiders',
  cursor: 'Cursor',
  chrome: 'Chrome',
  msedge: 'Edge',
  msedgewebview2: 'Edge WebView (used by apps)',
  firefox: 'Firefox',
  brave: 'Brave',
  node: 'Node.js',
  python: 'Python',
  svchost: 'Windows services',
  dwm: 'Desktop Window Manager',
  explorer: 'File Explorer',
  msmpeng: 'Microsoft Defender',
  'memory compression': 'Compressed memory',
  system: 'Windows kernel',
  registry: 'Windows registry',
  searchindexer: 'Windows Search',
  vmmem: 'Virtual machines (WSL, Docker)',
  vmmemwsl: 'WSL',
  'com.docker.backend': 'Docker',
  'docker desktop': 'Docker Desktop',
  unity: 'Unity',
  unrealeditor: 'Unreal Editor',
  godot: 'Godot',
  devenv: 'Visual Studio',
  rider64: 'Rider',
  idea64: 'IntelliJ IDEA',
  powershell: 'PowerShell',
  pwsh: 'PowerShell',
  bash: 'Bash',
  conhost: 'Console host',
  windowsterminal: 'Windows Terminal',
  'ms-teams': 'Teams',
  slack: 'Slack',
  discord: 'Discord',
  spotify: 'Spotify',
  steam: 'Steam',
  steamwebhelper: 'Steam',
  'nvidia share': 'NVIDIA overlay',
  msrdc: 'Remote Desktop',
  wmiprvse: 'WMI (system readings)',
  audiodg: 'Windows audio',
};

export function programLabel(name: string): string {
  return PROGRAMS[name.toLowerCase()] ?? name;
}

const committed = (u: { committedBytes?: number }) => u.committedBytes ?? null;
const sumCommitted = (list: { committedBytes?: number }[]) => (list.some((u) => u.committedBytes !== undefined) ? list.reduce((n, u) => n + (u.committedBytes ?? 0), 0) : null);
/** How big a row reads: the larger of its RAM and its committed memory (compressed memory commits none). */
export const rowSize = (r: { ramBytes: number; committedBytes?: number | null }) => Math.max(r.ramBytes, r.committedBytes ?? 0);

/** The rows for one PC; null when its agentctl doesn't send the breakdown yet. */
export function memoryView(system: SystemUsage): MemoryView | null {
  const { usedBytes, totalBytes, uses } = system.memory;
  if (!uses?.length) return null;
  const commit = system.memory.commit ?? null;
  const sessions = uses.filter((u) => u.kind === 'session');
  const ram: Record<MemoryGroup, number> = { claude: 0, programs: 0, system: 0 };
  const rows: MemoryRow[] = [];
  if (sessions.length) {
    const row: MemoryRow = {
      key: 'claude',
      group: 'claude',
      label: 'Claude Code sessions',
      processes: sessions.reduce((n, s) => n + s.processes, 0),
      ramBytes: sessions.reduce((n, s) => n + s.ramBytes, 0),
      committedBytes: sumCommitted(sessions),
      sessions,
    };
    ram.claude = row.ramBytes;
    rows.push(row);
  }
  for (const u of uses) {
    if (u.kind !== 'app') continue;
    const label = programLabel(u.name);
    rows.push({
      key: `app:${u.name}`,
      group: 'programs',
      label,
      ...(label !== u.name ? { program: u.name } : {}),
      processes: u.processes,
      ramBytes: u.ramBytes,
      committedBytes: committed(u),
      use: u,
    });
    ram.programs += u.ramBytes;
  }
  rows.sort((a, b) => rowSize(b) - rowSize(a));

  const rest = uses.find((u) => u.kind === 'rest');
  if (rest) {
    rows.push({ key: 'rest', group: 'programs', label: 'Everything else', processes: rest.processes, ramBytes: rest.ramBytes, committedBytes: committed(rest) });
    ram.programs += rest.ramBytes;
  }
  // What no program holds: the kernel and drivers, and pages on their way to the page file.
  const held = uses.reduce((n, u) => n + u.ramBytes, 0);
  const systemRam = Math.max(0, usedBytes - held);
  const heldCommitted = sumCommitted(uses);
  const systemCommitted = commit && heldCommitted !== null ? Math.max(0, commit.usedBytes - heldCommitted) : null;
  if (systemRam > 0 || systemCommitted) {
    rows.push({ key: 'system', group: 'system', label: commit ? 'Windows and drivers' : 'System', processes: 0, ramBytes: systemRam, committedBytes: systemCommitted });
    ram.system = systemRam;
  }
  return { usedBytes, totalBytes, freeBytes: Math.max(0, totalBytes - usedBytes), commit, ram, rows, sessions: sessions.length };
}

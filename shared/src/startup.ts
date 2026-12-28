// What a session loads before any work: CLAUDE.md files, memory, the skill list, connectors. Every
// request reads it again, and compacting doesn't remove it. agentctl sends the sizes of the files
// (never their text) with a PC's connectors, and what a session's first request held with its first
// report; the Connectors tab shows both, and warns of a file that's far too long.

export const STARTUP_KINDS = ['personal', 'project', 'import', 'rule', 'memory'] as const;
export type StartupKind = (typeof STARTUP_KINDS)[number];

/** A file sessions load at their start. */
export interface StartupFile {
  kind: StartupKind;
  /** As people know it: "CLAUDE.md", "~/.claude/CLAUDE.md", ".claude/rules/tests.md". */
  name: string;
  chars: number;
}

/** The measured parts of a session's start, from its transcript. */
export const START_PARTS = ['skills', 'connectors', 'tools', 'agents', 'instructions'] as const;
export type StartPart = (typeof START_PARTS)[number];

/** What a session's (or sub-agent's) first request held. */
export interface SessionStart {
  /** All of it, as the API counted it. */
  tokens: number;
  /** Parts Claude Code wrote down, by length: estimates. */
  parts: Partial<Record<StartPart, number>>;
}

/** The recent starts in a project. */
export interface ProjectStarts {
  project: string;
  /** Sub-agents', not sessions'. */
  sub: boolean;
  count: number;
  /** The middle one, and the largest. */
  tokens: number;
  largest: number;
  parts: SessionStart['parts'];
}

export const STARTUP_LIMITS = { files: 60, name: 120, chars: 50_000_000 } as const;

/** About four characters a token: an estimate, more for prose than for code or tables. */
export const startupTokens = (chars: number) => Math.ceil(chars / 4);

/** A file this long is far too long to load every time: Claude Code's own advice is under 200 lines. */
export const STARTUP_FILE_MAX_CHARS = 40_000;
export const startupTooLong = (f: Pick<StartupFile, 'chars'>) => f.chars > STARTUP_FILE_MAX_CHARS;

/** What to do about a file that's too long. */
export function startupAdvice(kind: StartupKind): string {
  if (kind === 'memory') return 'Keep one line for each memory there, and the rest in files of their own.';
  if (kind === 'personal') return 'Every project loads it. Move what one project needs into that project, and how-to steps into skills.';
  if (kind === 'rule') return 'Give it a paths field, so it loads only with the files it is about.';
  return "Move how-to steps into skills, and a folder's rules into a CLAUDE.md in that folder: both load only when needed. Keep what every task needs.";
}

export function readStartupFiles(raw: unknown): StartupFile[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, STARTUP_LIMITS.files).flatMap((f: { kind?: unknown; name?: unknown; chars?: unknown } | null) =>
    f && (STARTUP_KINDS as readonly unknown[]).includes(f.kind) && typeof f.name === 'string' && f.name.trim() && typeof f.chars === 'number' && f.chars > 0 && f.chars <= STARTUP_LIMITS.chars
      ? [{ kind: f.kind as StartupKind, name: f.name.trim().slice(0, STARTUP_LIMITS.name), chars: Math.round(f.chars) }]
      : [],
  );
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 10_000_000;

export function readSessionStart(raw: unknown): SessionStart | null {
  const r = raw as { tokens?: unknown; parts?: Record<string, unknown> } | null | undefined;
  if (!r || typeof r !== 'object' || !isCount(r.tokens)) return null;
  const parts: SessionStart['parts'] = {};
  for (const p of START_PARTS) {
    const v = r.parts?.[p];
    if (isCount(v)) parts[p] = Math.round(v);
  }
  return { tokens: Math.round(r.tokens), parts };
}

const middle = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;

/** Each project's recent starts, sessions' and sub-agents' apart. */
export function projectStarts(agents: readonly { project?: string | null; parentId?: string | null; start?: SessionStart | null }[]): ProjectStarts[] {
  const groups = new Map<string, { project: string; sub: boolean; starts: SessionStart[] }>();
  for (const a of agents) {
    if (!a.start || !a.project) continue;
    const sub = Boolean(a.parentId);
    const key = `${a.project.toLowerCase()} ${sub}`;
    const g = groups.get(key) ?? { project: a.project, sub, starts: [] };
    g.starts.push(a.start);
    groups.set(key, g);
  }
  return [...groups.values()].map(({ project, sub, starts }) => {
    const parts: SessionStart['parts'] = {};
    for (const p of START_PARTS) {
      const m = middle(starts.map((s) => s.parts[p] ?? 0));
      if (m) parts[p] = m;
    }
    const sizes = starts.map((s) => s.tokens);
    return { project, sub, count: starts.length, tokens: middle(sizes), largest: Math.max(...sizes), parts };
  });
}

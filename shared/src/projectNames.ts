// Project names: renaming a project, making two names one, and taking a stray name away (Settings).
// PCs name a project after its folder, so the name it had keeps coming in after a rename: each
// rename stays as a rule that turns it into the new one (api/src/handlers/projectNames.ts for what
// comes in, reporter/src/projectNames.ts for what a PC matches its own sessions on).

/** What came of a name: it's `to` now, or (null) a name to leave out. */
export interface ProjectNameRule {
  from: string;
  to: string | null;
  at: string;
  by: string;
  /** Tasks that got another key on the way, by the one they had (upper case): links to them still work. */
  keys?: Record<string, string>;
}

/** A rename under way: it runs over several calls, and picks up where it was. */
export interface ProjectNameJob {
  from: string;
  to: string | null;
  by: string;
  startedAt: string;
  /** `to` had work of its own: the two become one. */
  merge: boolean;
  /** Tasks whose key `to` has too, by their old key (upper case): the key each gets. */
  keys: Record<string, string>;
  /** Records changed so far. */
  moved: number;
  /** Why some files stay in the old Google Drive folder. */
  note?: string;
}

export interface ProjectNamesRecord {
  rules: ProjectNameRule[];
  job: ProjectNameJob | null;
}

/** What records a name is on, as Settings counts them. */
export const PROJECT_NAME_KINDS = {
  tasks: ['task', 'tasks'],
  loops: ['loop', 'loops'],
  releases: ['release', 'releases'],
  assets: ['asset', 'assets'],
  feedback: ['feedback request', 'feedback requests'],
  sessions: ['agent session', 'agent sessions'],
  board: ['board with chats or comments', 'boards with chats or comments'],
  artifacts: ['artifact', 'artifacts'],
  testRuns: ['test run', 'test runs'],
  testCases: ['listed test', 'listed tests'],
  performance: ['performance session', 'performance sessions'],
  crashes: ['crash', 'crashes'],
  connectors: ['connector record', 'connector records'],
  other: ['other record', 'other records'],
} as const;
export type ProjectNameKind = keyof typeof PROJECT_NAME_KINDS;

/** Work a name can't be removed with: it's renamed into another project instead. */
export const PROJECT_WORK_KINDS: readonly ProjectNameKind[] = ['tasks', 'loops', 'releases', 'assets', 'board', 'performance', 'crashes'];

export interface ProjectNameUse {
  name: string;
  counts: Partial<Record<ProjectNameKind, number>>;
  total: number;
  lastAt: string | null;
  machines: string[];
}

/** GET /api/v1/projects/names, as the owner. */
export interface ProjectNamesResponse extends ProjectNamesRecord {
  names: ProjectNameUse[];
}

/** POST /api/v1/projects/names, as the owner. `to` null removes the name; `check` only says what it would do. */
export interface ProjectRenameInput {
  from: string;
  to: string | null;
  check?: boolean;
  /** Required when `to` has work of its own. */
  merge?: boolean;
}

export interface ProjectRenameCheck {
  from: string;
  /** As it will be spelled: a name already in use keeps its spelling. */
  to: string | null;
  merge: boolean;
  /** Why it can't be done now. */
  problems: string[];
  /** Tasks that get a new key, as "T-3 becomes T-41". */
  rekeyed: string[];
}

/** POST /api/v1/projects/names and /names/step: how far it is; `job` null once it's done. */
export interface ProjectRenameProgress {
  job: ProjectNameJob | null;
  /** Records changed in all. */
  moved: number;
  /** How many seconds to wait before the next step. */
  wait: number;
  note?: string;
}

const fold = (s: string) => s.trim().toLowerCase();

/** What a name is now: another name, null to leave it out, or undefined when nothing was done to it. */
export function projectNameLookup(rules: readonly Pick<ProjectNameRule, 'from' | 'to'>[]): (name: string) => string | null | undefined {
  const by = new Map(rules.map((r) => [fold(r.from), r.to]));
  return (name) => by.get(fold(name));
}

/** A name after the renames; one to leave out stays as it is. */
export const renamedProject = (rules: readonly Pick<ProjectNameRule, 'from' | 'to'>[], name: string): string => projectNameLookup(rules)(name) ?? name;

/** The keys of two renames one after the other. */
function keysAfter(first: Record<string, string> = {}, then: Record<string, string> = {}): { keys?: Record<string, string> } {
  const keys = { ...then, ...Object.fromEntries(Object.entries(first).map(([k, v]) => [k, then[v] ?? v])) };
  return Object.keys(keys).length ? { keys } : {};
}

/** The rules once `from` is `to`: earlier renames to `from` go on to `to`, and one of `to` itself is off. */
export function withProjectRule(rules: readonly ProjectNameRule[], next: ProjectNameRule): ProjectNameRule[] {
  const from = fold(next.from);
  const to = next.to === null ? null : fold(next.to);
  const others = rules.filter((r) => fold(r.from) !== from && fold(r.from) !== to);
  return [...others.map((r) => (r.to !== null && fold(r.to) === from ? { ...r, to: next.to, ...keysAfter(r.keys, next.keys) } : r)), next];
}

/** Fields that name a session, which is called after its project: "my-game-3f2a". */
const SESSION_NAMES = new Set(['name', 'agentName', 'by', 'sentToName']);
const SESSION_NAME = /^(.+)-([0-9a-f]{4})$/;

/** A session's name after its project was renamed. */
export function renamedSession(name: string, lookup: (project: string) => string | null | undefined): string {
  const m = SESSION_NAME.exec(name);
  const to = m ? lookup(m[1]!) : undefined;
  return to ? `${to}-${m![2]}` : name;
}

/**
 * A copy of `value` with each project renamed, wherever it's named: `project` and `game` fields,
 * lists in `projects`, and sessions called after one. `keyOf` gives a task's key where a field next
 * to the project names one. Words (titles, notes, instructions) stay as written. The same object
 * when nothing changes. Names to leave out are the caller's to handle.
 */
export function renameProjects<T>(value: T, lookup: (project: string) => string | null | undefined, keyOf?: (key: string) => string): T {
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => {
      const next: unknown = renameProjects(v as unknown, lookup, keyOf);
      if (next !== v) changed = true;
      return next;
    });
    return changed ? (out as T) : value;
  }
  if (typeof value !== 'object' || value === null) return value;
  let out: Record<string, unknown> | null = null;
  const set = (k: string, v: unknown) => ((out ??= { ...(value as Record<string, unknown>) })[k] = v);
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string') {
      if (k === 'project' || k === 'game') {
        const to = lookup(v);
        if (typeof to !== 'string') continue;
        if (to !== v) set(k, to);
        const key = (value as Record<string, unknown>).key;
        if (keyOf && k === 'project' && typeof key === 'string' && keyOf(key) !== key) set('key', keyOf(key));
      } else if (SESSION_NAMES.has(k)) {
        const to = renamedSession(v, lookup);
        if (to !== v) set(k, to);
      }
    } else if (k === 'projects' && Array.isArray(v) && v.some((p) => typeof p === 'string')) {
      const names = v.map((p: unknown) => (typeof p === 'string' ? (lookup(p) ?? p) : p));
      if (names.some((n, i) => n !== v[i])) set(k, [...new Set(names)]);
    } else {
      const next: unknown = renameProjects(v as unknown, lookup, keyOf);
      if (next !== v) set(k, next);
    }
  }
  return (out as T | null) ?? value;
}

/** A name without its case, spaces and dashes, and without what Unreal puts before a game's ("UE-"). */
const plain = (s: string) => s.replace(/^UE[45]?-/i, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Names that look like one project, in groups of two or more, the one with the most records first. */
export function alikeProjects(names: readonly ProjectNameUse[]): ProjectNameUse[][] {
  const groups = new Map<string, ProjectNameUse[]>();
  for (const n of names) {
    const letters = plain(n.name);
    // The manager's folder and its name.
    const key = letters === 'agentmanagerdelux' ? 'agentmanager' : letters;
    if (key) groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  return [...groups.values()].filter((g) => g.length > 1).map((g) => [...g].sort((a, b) => b.total - a.total));
}

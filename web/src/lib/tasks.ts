// The Tasks tab's arithmetic: projects and their progress, the board's columns, and which live
// sessions are on which task (a session whose story starts with the task's key).

import {
  TASK_KEY,
  TASK_LIMITS,
  WORK_TYPES,
  compareTaskKeys,
  countTasks,
  doneDateUnknown,
  hasWords,
  isOpenStatus,
  loopWords,
  normalizeTaskKey,
  numberedTaskKey,
  searchWords,
  taskSearchText,
  taskKeyOf,
  taskPointsOf,
  taskWeight,
  type AgentView,
  type Loop,
  type TaskFeedback,
  type TaskPoints,
  type TaskPriority,
  type TaskStatus,
  type TaskSummary,
  type WorkType,
} from '@agent-manager-delux/shared';

/** The board's columns. Held tasks sit in New and blocked ones in In progress, marked; dropped ones in Done when shown. */
export const COLUMNS = [
  { id: 'new', label: 'New', statuses: ['new', 'hold'] },
  { id: 'doing', label: 'In progress', statuses: ['doing', 'blocked'] },
  { id: 'done', label: 'Done', statuses: ['done', 'dropped'] },
] as const satisfies readonly { id: TaskStatus; label: string; statuses: readonly TaskStatus[] }[];

export type ColumnId = (typeof COLUMNS)[number]['id'];

export const columnOf = (status: TaskStatus): ColumnId => COLUMNS.find((c) => (c.statuses as readonly TaskStatus[]).includes(status))!.id;

export const TASK_COLOR: Record<TaskStatus, string> = {
  new: 'gray',
  doing: 'blue',
  blocked: 'red',
  hold: 'yellow',
  done: 'teal',
  dropped: 'gray',
};

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** A key for a task within the whole site: its project and key. */
export const taskRef = (project: string, key: string) => `${fold(project)}\n${key.toUpperCase()}`;

/**
 * The tasks a loop's finished work names, the one to open first: keys anywhere ("T-2414: ...",
 * "o-008"), then bare numbers of 3 to 6 digits as T-<n> ("Epic hosting fixed (2414)", "Weapon 1472,
 * 1571 done", "Task 1659: ..."), not a run's number ("run 90"); each only if the project has it
 * (`has`). Until its tasks are known (`has` null), only the key the title starts with.
 */
export function tasksNamedIn(title: string, has: ((key: string) => boolean) | null): string[] {
  if (!has) {
    const key = taskKeyOf(title);
    return key ? [key] : [];
  }
  const keys: string[] = [];
  for (const m of title.matchAll(/(?<![A-Za-z0-9-])([A-Za-z][A-Za-z0-9]{0,15}-\d{1,6})(?![A-Za-z0-9])/g)) keys.push(normalizeTaskKey(m[1]!));
  for (const m of title.matchAll(/(?<![A-Za-z0-9.-])(\d{3,6})(?![A-Za-z0-9-]|\.\d)/g)) {
    if (!/\brun\s*#?\s*$/i.test(title.slice(0, m.index))) keys.push(numberedTaskKey(m[1]!));
  }
  return [...new Set(keys)].filter(has);
}

/** A task's own page. */
export const taskPath = (project: string, key: string) => `/tasks/task?${new URLSearchParams({ project, key: key.toUpperCase() }).toString()}`;

/** The board filtered: a project's tasks, those one loop owns (its Loop: line), in one status, touched in a period ("30", "1h"). */
export function tasksBoardPath(f: { project: string; loop?: string | null; status?: TaskStatus | null; period?: string | null }): string {
  const q = new URLSearchParams({ project: f.project });
  if (f.loop) q.set('loop', f.loop);
  if (f.status) q.set('status', f.status);
  if (f.period) q.set('period', f.period);
  return `/tasks?${q.toString()}`;
}

export interface ProjectSummary {
  name: string;
  total: number;
  counts: Record<TaskStatus, number>;
  /** The same by effort: each status's points. */
  points: Record<TaskStatus, number>;
  /** Tasks not dropped that have no points, so `points` leaves them out. */
  unestimated: number;
  /** Done out of everything not dropped, 0 to 1. */
  progress: number;
  /** The latest change to any of its tasks. */
  updatedAt: string;
  /** Sessions on one of its tasks right now. */
  live: number;
}

/** Live sessions by the task their story names: only those still going (working, waiting or idle). */
export function sessionsOnTasks(agents: readonly AgentView[]): Map<string, AgentView[]> {
  const on = new Map<string, AgentView[]>();
  for (const a of agents) {
    if (a.hiddenAt || !a.project || !['working', 'waiting', 'idle'].includes(a.effectiveState)) continue;
    const key = taskKeyOf(a.story);
    if (!key) continue;
    const ref = taskRef(a.project, key);
    on.set(ref, [...(on.get(ref) ?? []), a]);
  }
  // The one waiting on you first, then the ones at work.
  const rank = (a: AgentView) => (a.effectiveState === 'waiting' ? 0 : a.effectiveState === 'working' ? 1 : 2);
  for (const list of on.values()) list.sort((x, y) => rank(x) - rank(y));
  return on;
}

/** The board's assignment filter: assigned to anyone, to no one, or to one session or loop. */
export type AssignmentFilter = 'yes' | 'no' | `agent:${string}` | `loop:${string}`;

export const parseAssignment = (v: string | null): AssignmentFilter | null => (v && /^(yes|no|(agent|loop):.+)$/.test(v) ? (v as AssignmentFilter) : null);

type AssigningLoop = Pick<Loop, 'id' | 'name' | 'title' | 'project' | 'queue'>;

/**
 * Whether a task passes the assignment filter. An open task is assigned when a live session is on it
 * (`on`), it was started in a session of its own, or it's a loop's: in its queue, or naming it as its
 * owner (its Loop: line). A loop that's no longer there counts for nothing; until the loops are known
 * (`loops` null), any owner named counts. A finished task is neither assigned nor waiting for anyone.
 */
export function assignmentTest(filter: AssignmentFilter | null, on: Map<string, AgentView[]>, loops: readonly AssigningLoop[] | null): (t: TaskSummary) => boolean {
  if (!filter) return () => true;
  const queued = new Map<string, Set<string>>();
  const owners = new Map<string, string>();
  for (const l of loops ?? []) {
    if (!l.project) continue;
    for (const q of l.queue ?? []) {
      const ref = taskRef(l.project, q.key);
      queued.set(ref, (queued.get(ref) ?? new Set()).add(l.id));
    }
    for (const n of [l.name, l.title]) if (n?.trim()) owners.set(`${fold(l.project)}\n${loopWords(n)}`, l.id);
  }
  return (t) => {
    if (!isOpenStatus(t.status)) return false;
    const ref = taskRef(t.project, t.key);
    const sessions = on.get(ref) ?? [];
    if (filter.startsWith('agent:')) return sessions.some((a) => a.id === filter.slice('agent:'.length));
    const words = t.loop ? loopWords(t.loop) : '';
    // Started in a session of its own, it's no loop's.
    const owner = t.ownSession ? undefined : owners.get(`${fold(t.project)}\n${words}`);
    const inQueues = t.ownSession ? undefined : queued.get(ref);
    if (filter.startsWith('loop:')) {
      const id = filter.slice('loop:'.length);
      return owner === id || !!inQueues?.has(id);
    }
    const assigned = sessions.length > 0 || !!t.ownSession || !!owner || !!inQueues || (!loops && !!words && words !== 'none');
    return assigned === (filter === 'yes');
  };
}

/** A stretch of time to count tasks in, as ms: from `since` to `now`. */
export interface TaskWindow {
  since: number;
  now: number;
}

/**
 * Whether something happened to a task in the window: added, started, finished or changed in it.
 * A done or dropped one counts only when it was finished in it (one imported already done, with no
 * date for that, never does), as the Metrics view's Done does.
 */
export function touchedIn(t: TaskSummary, w: TaskWindow): boolean {
  const inside = (iso: string | null | undefined) => {
    const ms = iso ? Date.parse(iso) : NaN;
    return ms >= w.since && ms <= w.now;
  };
  if (t.status === 'done' || t.status === 'dropped') return !doneDateUnknown(t) && inside(t.doneAt);
  return inside(t.createdAt) || inside(t.startedAt) || inside(t.updatedAt);
}

/**
 * Whether a task belongs to a period, as the board and the project tiles go by: touched in it
 * (touchedIn), or open with a session on it now. Every task does with no window.
 */
export function inTaskWindow(window: TaskWindow | undefined, on: Map<string, AgentView[]>): (t: TaskSummary) => boolean {
  return (t) => !window || touchedIn(t, window) || (t.status !== 'done' && t.status !== 'dropped' && on.has(taskRef(t.project, t.key)));
}

/**
 * Each project with tasks, the most recently changed first. Given a window, its counts are only of
 * the tasks in it (inTaskWindow); every project stays, in the same order, so the one picked doesn't
 * drop out of a short period.
 */
export function summarizeProjects(tasks: readonly TaskSummary[], on: Map<string, AgentView[]>, window?: TaskWindow): ProjectSummary[] {
  const by = new Map<string, TaskSummary[]>();
  for (const t of tasks) {
    const k = fold(t.project);
    by.set(k, [...(by.get(k) ?? []), t]);
  }
  const isLive = (t: TaskSummary) => on.has(taskRef(t.project, t.key));
  const inWindow = inTaskWindow(window, on);
  return [...by.values()]
    .map((all) => {
      const list = all.filter(inWindow);
      const counts = countTasks(list);
      const counted = list.length - counts.dropped;
      const points = countTasks([]);
      for (const t of list) points[t.status] += taskWeight(t, 'points');
      return {
        name: all[0]!.project,
        total: list.length,
        counts,
        points,
        unestimated: list.filter((t) => t.status !== 'dropped' && !t.points).length,
        progress: counted ? counts.done / counted : 0,
        updatedAt: all.reduce((m, t) => (t.updatedAt > m ? t.updatedAt : m), ''),
        live: all.filter(isLive).length,
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
}

/**
 * A column's tasks in the order shown, every column the same: the latest activity first (the last
 * change of any kind: a move, an edit, a comment, which is the card's Modified stamp), then the
 * newer key. `sortAt` can give a card another time to sort by (one whose priority was clicked keeps
 * its place while the board is open).
 */
export function columnTasks(column: ColumnId, tasks: readonly TaskSummary[], showDropped: boolean, sortAt: (t: TaskSummary) => string = (t) => t.updatedAt): TaskSummary[] {
  const statuses: readonly TaskStatus[] = COLUMNS.find((c) => c.id === column)!.statuses;
  const list = tasks.filter((t) => statuses.includes(t.status) && (showDropped || t.status !== 'dropped'));
  return list.sort((a, b) => sortAt(b).localeCompare(sortAt(a)) || compareTaskKeys(b.key, a.key));
}

/** Where a card whose priority was clicked on the open board sorts: as it did before, until a later change. */
export interface HeldPlace {
  /** Its last change before the click. */
  at: string;
  /** Its change by the click, once saved: anything later lets it sort as usual. */
  until: string;
}

/** The time a card sorts by on the board: its held place's while it has one, else its last change. */
export const boardSortAt = (held: Readonly<Record<string, HeldPlace>>) => (t: TaskSummary): string => {
  const h = held[t.id];
  return h && t.updatedAt <= h.until ? h.at : t.updatedAt;
};

/** How a priority shows on a card; Normal shows nothing. */
export const PRIORITY_COLOR: Record<TaskPriority, string | null> = { low: 'gray', normal: null, high: 'orange', 'extra-high': 'red' };

/**
 * The priority a click on a card's tag gives: Low, Medium, High and round again. Extra high (set in
 * the task) goes on to Low too.
 */
export function nextPriority(p: TaskPriority | null | undefined): TaskPriority {
  return ({ low: 'normal', normal: 'high', high: 'low', 'extra-high': 'low' } as const)[p ?? 'normal'];
}

// ---- A new task from one box of text ----

export interface TaskDraft {
  project: string | null;
  /** A key it starts with ("O-009: ..."); null takes the next T-<n>. */
  key: string | null;
  title: string;
  body: string | null;
  type: WorkType | null;
  group: string | null;
  /** What an "Effort: 3" (or "Points: 5") line says; null when the text doesn't say. */
  points: TaskPoints | null;
}

/** The kind of work a title's words name, the more telling first. */
const TYPE_WORDS: [WorkType, RegExp][] = [
  ['bugfix', /\b(bugs?|fix(es|ed|ing)?|broken|breaks|crash(es|ed|ing)?|errors?|regressions?|glitch(es|y)?|doesn'?t work|not working|fails?|failing)\b/],
  ['testing', /\b(tests?|testing|test coverage|playtest(s|ing)?)\b/],
  ['refactor', /\b(refactor(s|ing)?|clean ?up|tidy|simplify)\b/],
  ['docs', /\b(docs?|documentation|readme)\b/],
  ['infra', /\b(deploy(s|ment)?|ci|pipeline|infra(structure)?|hosting|build server)\b/],
  ['level-design', /\b(levels?|maps?|biomes?|layouts?)\b/],
  ['art', /\b(art|sprites?|textures?|models?|animations?|icons?|shaders?|vfx|gfx|visuals?)\b/],
  ['game-design', /\b(balance|balancing|mechanics?|gameplay|difficulty|economy)\b/],
  ['writing', /\b(dialogue|dialog|lore|story text|copy|captions?)\b/],
  ['community', /\b(discord|community|trailer|steam page|newsletter)\b/],
  ['planning', /\b(plan|planning|roadmap|spec|research|investigate)\b/],
];
const FEATURE_START = /^(add|make|let|allow|support|show|new|implement|build|create|enable)\b/;

/** The kind of work a title names, or null when it says nothing telling. */
export function workTypeOf(title: string): WorkType | null {
  const t = title.toLowerCase();
  for (const [type, words] of TYPE_WORDS) if (words.test(t)) return type;
  return FEATURE_START.test(t) ? 'feature' : null;
}

/** A first line longer than this gives its first sentence as the title. */
const TITLE_SOFT = 120;
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A task from free text: the first line is the title (its first sentence when the line runs long),
 * the rest the description. A key it starts with ("O-009: ...") is its key; "Kind: art" or "Group:
 * Sprint 24" lines say those outright, else the kind comes from the title's words and the group from
 * a group of the project the text names. The project is the one given, else one the text names.
 */
export function draftTask(text: string, opts: { project: string | null; projects: readonly string[]; groups: readonly string[] }): TaskDraft | null {
  let type: WorkType | null = null;
  let group: string | null = null;
  let points: TaskPoints | null = null;
  // Lines that say the kind, group or effort outright are taken out of the text.
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => {
      const said = /^\s*(kind|type|group|sprint|effort|points|story points|estimate)\s*:\s*(.+?)\s*$/i.exec(line);
      if (!said) return true;
      const value = said[2]!;
      if (/^(effort|points|story points|estimate)$/i.test(said[1]!)) {
        const known = taskPointsOf(value);
        if (!known) return true;
        points = known;
      } else if (/^(kind|type)$/i.test(said[1]!)) {
        const known = WORK_TYPES.find((w) => w === value.toLowerCase().replace(/\s+/g, '-'));
        if (!known) return true;
        type = known;
      } else group = value.slice(0, TASK_LIMITS.groupLength);
      return false;
    });
  while (lines.length && !lines[0]!.trim()) lines.shift();
  if (!lines.length) return null;
  let first = lines[0]!.replace(/^\s*(#+|[-*])\s+/, '').trim();
  let rest = lines.slice(1).join('\n').trim();
  let key: string | null = null;
  const keyed = /^([A-Za-z][A-Za-z0-9]{0,15}-\d{1,6})\s*[:.–—-]\s*(.*)$/.exec(first);
  if (keyed && TASK_KEY.test(keyed[1]!) && keyed[2]!.trim()) {
    key = normalizeTaskKey(keyed[1]!);
    first = keyed[2]!.trim();
  }
  let title = first;
  if (first.length > TITLE_SOFT) {
    const sentence = /^(.{12,120}?[.!?])\s+(.+)$/s.exec(first);
    if (sentence) {
      title = sentence[1]!;
      rest = [sentence[2]!.trim(), rest].filter(Boolean).join('\n\n');
    } else {
      // One long run with no sentence end: a short title, and all of it as the description.
      title = `${first.slice(0, 100).replace(/\s+\S*$/, '')}…`;
      rest = [first, rest].filter(Boolean).join('\n\n');
    }
  }
  // A one-sentence title doesn't keep its full stop.
  title = title.replace(/(?<!\.)\.$/, '').slice(0, TASK_LIMITS.titleLength);
  if (!title) return null;
  const lower = ` ${text.toLowerCase()} `;
  const named = (name: string) => name.length >= 3 && new RegExp(`[^a-z0-9]${escapeRegExp(name.toLowerCase())}[^a-z0-9]`).test(lower);
  const project = opts.project ?? opts.projects.find(named) ?? opts.projects[0] ?? null;
  group ??= [...opts.groups].sort((a, b) => b.length - a.length).find(named) ?? null;
  return { project, key, title, body: rest ? rest.slice(0, TASK_LIMITS.bodyLength) : null, type: type ?? workTypeOf(title), group, points };
}

/**
 * Whether a task's summary matches the search: every word in its key, title, group or note, in any
 * order, case and accents aside ("quoted words" together). The API searches descriptions too.
 */
export function matchesSearch(t: TaskSummary, search: string): boolean {
  return hasWords(taskSearchText(t), searchWords(search));
}

/** Groups (sprints, epics) of some tasks, in reading order ("Sprint 2" before "Sprint 10"). */
export function groupsOf(tasks: readonly TaskSummary[]): string[] {
  return [...new Set(tasks.map((t) => t.group).filter((g): g is string => Boolean(g)))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** Sessions of a project that can be sent a comment: Claude Code sessions still going, working ones first. */
export function projectSessions(agents: readonly AgentView[], project: string): AgentView[] {
  const rank = (a: AgentView) => (a.effectiveState === 'working' ? 0 : a.effectiveState === 'waiting' ? 1 : 2);
  return agents
    .filter((a) => !a.hiddenAt && !a.parentId && a.kind === 'claude-code' && fold(a.project) === fold(project) && ['working', 'waiting', 'idle'].includes(a.effectiveState))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/**
 * The request a held task's note says it waits on (the API's answerWaitNote), with the note split
 * around its title so the title can link to it. Null when the note says something else. A long title
 * is cut short in the note, with an ellipsis.
 */
export function awaitedInNote(note: string | null | undefined, items: readonly TaskFeedback[]): { id: string; before: string; title: string; after: string } | null {
  const said = /^(Waiting on your answer on the Feedback tab: ")(.+)(")$/s.exec(note ?? '');
  if (!said) return null;
  const [, before, title, after] = said as unknown as [string, string, string, string];
  const item = items.find(({ feedback: f, why }) => why === 'waiting' && (f.title === title || (title.endsWith('…') && f.title.startsWith(title.slice(0, -1)))));
  return item ? { id: item.feedback.id, before, title, after } : null;
}

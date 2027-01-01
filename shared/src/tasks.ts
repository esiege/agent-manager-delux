// Tasks: a project's backlog, kept by Agent Manager Delux instead of task files in folders.
// Agents add and move them with agentctl tasks (or POST /api/v1/tasks); the Tasks tab shows each
// project's board (New, In progress, Done) and lets the owner move, edit and add them too.
// A task has a key unique in its project ("O-008", "AC-01", or T-<n> when none is given; a task
// numbered 1763 on disk is T-1763). A session whose story starts with that key ("O-008: one call for
// AnalyzeVision", or "Task 1763: ...") is shown on the task, and starting such a story moves a New
// task to In progress.

import type { Feedback, FeedbackMedia, RunEngine, WorkType } from './contract';
import type { TaskFeedback } from './feedback';
import type { TaskCommit } from './taskCommits';

/**
 * Blocked tasks show in the In progress column, marked; dropped ones only when asked for. Hold is
 * the person's (or an agent's) choice to park a task, with a reason (the note): open, but no loop
 * takes it until it's moved back.
 */
export const TASK_STATUSES = ['new', 'doing', 'blocked', 'hold', 'done', 'dropped'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  new: 'New',
  doing: 'In progress',
  blocked: 'Blocked',
  hold: 'On hold',
  done: 'Done',
  dropped: 'Dropped',
};

/** What agentctl and the API also take for a status, in any case. */
const STATUS_WORDS: Record<string, TaskStatus> = {
  new: 'new',
  todo: 'new',
  'to-do': 'new',
  backlog: 'new',
  open: 'new',
  doing: 'doing',
  'in-progress': 'doing',
  inprogress: 'doing',
  progress: 'doing',
  started: 'doing',
  start: 'doing',
  active: 'doing',
  blocked: 'blocked',
  waiting: 'blocked',
  hold: 'hold',
  'on-hold': 'hold',
  onhold: 'hold',
  held: 'hold',
  paused: 'hold',
  parked: 'hold',
  stuck: 'blocked',
  done: 'done',
  finished: 'done',
  complete: 'done',
  completed: 'done',
  closed: 'done',
  dropped: 'dropped',
  drop: 'dropped',
  cancelled: 'dropped',
  canceled: 'dropped',
  retired: 'dropped',
  wontdo: 'dropped',
  "won't-do": 'dropped',
};

/** Not closed: New, In progress, Blocked or On hold. */
export const isOpenStatus = (s: TaskStatus): boolean => s === 'new' || s === 'doing' || s === 'blocked' || s === 'hold';

/** A hold needs its reason: the note given with the move. */
export const HOLD_NEEDS_REASON = 'Give a reason to put a task on hold (--note "<why>").';

/** A status from a word an agent or a folder uses for it ("ToDo", "In progress", "Done"), or null. */
export function taskStatusOf(word: string | null | undefined): TaskStatus | null {
  if (!word) return null;
  const folded = word.trim().toLowerCase().replace(/[\s_]+/g, '-');
  return STATUS_WORDS[folded] ?? STATUS_WORDS[folded.replace(/-/g, '')] ?? null;
}

/** How much a task matters next to the others; a task that doesn't say is Normal. */
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'extra-high'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const TASK_PRIORITY_LABEL: Record<TaskPriority, string> = { low: 'Low', normal: 'Medium', high: 'High', 'extra-high': 'Extra high' };

const PRIORITY_WORDS: Record<string, TaskPriority> = {
  low: 'low', minor: 'low', p3: 'low', p4: 'low',
  normal: 'normal', medium: 'normal', default: 'normal', p2: 'normal',
  high: 'high', important: 'high', p1: 'high',
  'extra high': 'extra-high', extrahigh: 'extra-high', 'very high': 'extra-high', highest: 'extra-high', urgent: 'extra-high', critical: 'extra-high', top: 'extra-high', asap: 'extra-high', p0: 'extra-high',
};

/** "Extra high", "extra-high", "urgent", "P1"... as one of the priorities, or null. */
export function taskPriorityOf(raw: string): TaskPriority | null {
  const folded = raw.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  return PRIORITY_WORDS[folded] ?? PRIORITY_WORDS[folded.replace(/ /g, '')] ?? null;
}

/** Extra high first, Low last: for sorting. */
export const taskPriorityRank = (p: TaskPriority | null | undefined): number => ({ 'extra-high': 0, high: 1, normal: 2, low: 3 })[p ?? 'normal'];

/**
 * Effort points: how much work a task is next to the others, on a Fibonacci scale. Metrics count
 * these instead of tasks, so a big task weighs more than a one-line fix. 13 and 21 are too big to
 * take in one go: split them, or find a cheaper way.
 */
export const TASK_POINTS = [1, 2, 3, 5, 8, 13, 21] as const;
export type TaskPoints = (typeof TASK_POINTS)[number];

export const TASK_POINTS_ABOUT: Record<TaskPoints, string> = {
  1: 'Tiny: a line, a setting, a typo',
  2: 'Small: one place, clear what to do',
  3: 'Medium: a few files, some thought',
  5: 'Large: a feature or a tricky bug',
  8: 'Very large: many parts, or unknowns',
  13: 'Huge: a project of its own, split it',
  21: 'Massive: 100 hours or so, split it or find a cheaper way',
};

const SIZE_WORDS: Record<string, TaskPoints> = {
  xs: 1, tiny: 1, trivial: 1, s: 2, small: 2, m: 3, medium: 3, l: 5, large: 5, xl: 8, 'very large': 8, xxl: 13, huge: 13, xxxl: 21, massive: 21,
};

/** A number on the scale, rounding up to the next step (4 → 5); null for none. */
const snapPoints = (n: number): TaskPoints | null => (!Number.isFinite(n) || n <= 0 ? null : (TASK_POINTS.find((p) => n <= p) ?? 21));

/** Points from a number or a size: 3, "3 points", "4" (→ 5, the next step up), "M" (→ 3); null for anything else. */
export function taskPointsOf(raw: unknown): TaskPoints | null {
  if (typeof raw === 'number') return snapPoints(raw);
  if (typeof raw !== 'string') return null;
  const text = raw.trim().toLowerCase();
  const num = /^(\d{1,3}(?:\.\d+)?)\s*(?:points?|pts?|sp)?$/.exec(text);
  if (num) return snapPoints(Number(num[1]));
  return SIZE_WORDS[text.replace(/[\s_-]+/g, ' ')] ?? null;
}

/** Whether a task's effort went up enough to tell the person: two steps or more on the scale, or up to a 13 or 21. */
export function effortJumped(from: TaskPoints | null | undefined, to: TaskPoints | null | undefined): boolean {
  if (!from || !to || to <= from) return false;
  return to >= 13 || TASK_POINTS.indexOf(to) - TASK_POINTS.indexOf(from) >= 2;
}

/** "1 point", "5 points". */
export const pointsText = (n: number): string => `${Number.isInteger(n) ? n.toLocaleString() : n.toFixed(1)} ${n === 1 ? 'point' : 'points'}`;

/** What metrics count: effort points (a task with none yet counts 0), or tasks (each counts 1). */
export type TaskMeasure = 'points' | 'tasks';

/** What a task weighs in metrics. */
export const taskWeight = (t: Pick<TaskSummary, 'points'>, measure: TaskMeasure): number => (measure === 'tasks' ? 1 : (t.points ?? 0));

export const TASK_LIMITS = {
  keyLength: 24,
  titleLength: 200,
  bodyLength: 20000,
  groupLength: 120,
  sourceLength: 300,
  noteLength: 1000,
  loopLength: 120,
  commitUrlLength: 500,
  /** Steps kept on a task (status changes with who made them); the oldest drop off. */
  historyKept: 30,
  /** Tasks sent in one import. */
  importTasks: 500,
  /** Tasks the Tasks tab lists, every project together. */
  listed: 5000,
  commentLength: 4000,
  /** Comments kept on a task; the oldest drop off. */
  commentsKept: 100,
  /** Pictures (or clips) attached to one task, its comments' included. */
  media: 40,
  /** Pictures attached to one comment. */
  commentMedia: 10,
  /** Tasks one task can be related to. */
  related: 30,
  /** Tasks one task can depend on. */
  dependsOn: 30,
} as const;

/** "O-008", "AC-01", "KEY-123", "T-7": letters and digits, a dash, then a number. */
export const TASK_KEY = /^[A-Za-z][A-Za-z0-9]{0,15}-\d{1,6}$/;

/** Keys are kept in capitals, so "o-008" and "O-008" are one task. */
export const normalizeTaskKey = (key: string): string => key.trim().toUpperCase();

/** The prefix of keys given when a task is added without one: T-1, T-2... */
export const AUTO_TASK_PREFIX = 'T';

/** The key of a task known by its number alone ("task 1763" → "T-1763"). */
export const numberedTaskKey = (n: number | string): string => `${AUTO_TASK_PREFIX}-${Number(n)}`;

/** A commit id: 7 to 40 hex digits. */
export const COMMIT_SHA = /^[0-9a-f]{7,40}$/i;

/** The task key a story starts with ("O-008: one call for AnalyzeVision" → "O-008", "Task 1763: ..." → "T-1763"), or null. */
export function taskKeyOf(story: string | null | undefined): string | null {
  if (!story) return null;
  const m = /^\s*\[?([A-Za-z][A-Za-z0-9]{0,15}-\d{1,6})\]?(?=$|[\s:.,;)\]—–-])/.exec(story);
  if (m) return normalizeTaskKey(m[1]!);
  const numbered = /^\s*task\s*#?\s*(\d{1,6})(?=$|[\s:.,;)\]—–-])/i.exec(story);
  return numbered ? numberedTaskKey(numbered[1]!) : null;
}

/**
 * Every task a commit's subject or a report's title names: the key it starts with ("T-12: ...",
 * "Task 1763: ..."), and "task 1763" or "tasks 1690, 1688 and 1705" anywhere in it. At most 10.
 */
export function taskKeysIn(text: string | null | undefined): string[] {
  if (!text) return [];
  const keys = new Set<string>();
  const lead = taskKeyOf(text);
  if (lead) keys.add(lead);
  for (const m of text.matchAll(/\btasks?\s*#?\s*(\d{1,6}(?:\s*(?:,|&|and)\s*#?\d{1,6})*)\b/gi)) {
    for (const n of m[1]!.match(/\d+/g) ?? []) keys.add(numberedTaskKey(n));
  }
  return [...keys].slice(0, 10);
}

/** A task a release's change notes name, as GET /releases?tasks=1 gives it for the page's links. */
export type ReleaseTask = Pick<TaskSummary, 'project' | 'key' | 'title' | 'status'>;

/** A task some text names: where in the text (end not included), and the task's key. */
export interface TaskMention {
  start: number;
  end: number;
  key: string;
}

/** A key written out anywhere: "T-12", "O-008", "KEY-123", not part of a longer word. */
const KEY_IN_TEXT = /(?<![\w-])[A-Za-z][A-Za-z0-9]{0,15}-\d{1,6}(?![\w-])/g;
/** "task 1763", "tasks 1690, 1688 and 1705", "task #12". */
const TASK_NUMBERS = /\btasks?\s*#?\s*(\d{1,6}(?:\s*(?:,|&|and)\s*#?\d{1,6})*)\b/gi;
/** A number a list item starts with, before a colon or dash: "1020: UFOs only in Las Vegas", "**#1020** — ...". */
const LEADING_NUMBER = /^(?:\*\*|__|[*_])?(#?\d{1,6})(?=[*_]*(?:$|\s*[:—–]|\s+-\s))/;
/** A list item's marker (and a checkbox), within quotes too. */
const LIST_MARKER = /^\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/;

/**
 * The tasks a piece of text names, in order and not overlapping: keys written out ("T-12"),
 * "task 1763" (T-1763), and with `leading`, for the start of a list item, the number it starts
 * with ("1020: ..." is T-1020). Not every one is a task: look them up before linking them.
 */
export function taskMentionsIn(text: string, opts: { leading?: boolean } = {}): TaskMention[] {
  const found: TaskMention[] = [];
  if (opts.leading) {
    const m = LEADING_NUMBER.exec(text);
    if (m) {
      const start = m[0].length - m[1]!.length;
      found.push({ start, end: m[0].length, key: numberedTaskKey(m[1]!.replace('#', '')) });
    }
  }
  for (const m of text.matchAll(KEY_IN_TEXT)) found.push({ start: m.index, end: m.index + m[0].length, key: normalizeTaskKey(m[0]) });
  for (const m of text.matchAll(TASK_NUMBERS)) {
    const at = m.index + m[0].length - m[1]!.length;
    for (const n of m[1]!.matchAll(/#?(\d+)/g)) found.push({ start: at + n.index, end: at + n.index + n[0].length, key: numberedTaskKey(n[1]!) });
  }
  found.sort((a, b) => a.start - b.start);
  let taken = 0;
  return found.filter((f) => {
    if (f.start < taken) return false;
    taken = f.end;
    return true;
  });
}

/**
 * Every task Markdown text names (taskMentionsIn), line by line, with the number a list item starts
 * with. More than the page links where a line's Markdown hides a mention (in code, a link): only a
 * look-up, so that's fine.
 */
export function taskKeysInMarkdown(text: string | null | undefined): string[] {
  const keys = new Set<string>();
  for (const line of (text ?? '').split(/\r?\n/)) {
    const marker = LIST_MARKER.exec(line);
    const rest = marker ? line.slice(marker[0].length) : line;
    for (const m of taskMentionsIn(rest, { leading: Boolean(marker) })) keys.add(m.key);
  }
  return [...keys];
}

/** One change of status, with who made it: an agent's name, or "you" for the owner. */
export interface TaskStep {
  at: string;
  status: TaskStatus;
  by: string;
  note?: string | null;
}

/**
 * A comment on a task: the person's (posted into an agent's session, which answers it) or an agent's
 * (its answer, or something it has to say about the task).
 */
export interface TaskComment {
  id: string;
  text: string;
  /** The person's login, or the agent's name. */
  from: string;
  byAgent: boolean;
  /** The agent's session, on an agent's comment. */
  agentId: string | null;
  at: string;
  /**
   * The person's: the session it went to (posted in as a message, or handed over when that session
   * started on the task), and when. Both null while it waits for one.
   */
  sentTo: string | null;
  sentToName: string | null;
  deliveredAt: string | null;
  /** The person's: when an agent answered it, and which. */
  answeredAt: string | null;
  answeredBy: string | null;
  /** The pictures attached to it: ids in the task's media. */
  media?: string[];
  /** The message that took it to the session, for what it's doing with it (live.ts). */
  messageId?: string;
  /** An agent's: the tags in it that the manager knows. */
  refs?: import('./chat').ChatRef[];
}

export interface Task {
  /** From the project and key: see taskId(). */
  id: string;
  /** The game or app it belongs to, as sessions name it. */
  project: string;
  key: string;
  title: string;
  /** What it is, in Markdown: the story, its acceptance criteria. Not in lists: read bodyChars. */
  body: string | null;
  /** The length of the body, so lists can say there is one without sending it. */
  bodyChars: number;
  status: TaskStatus;
  /** The kind of work, from the same list as agentctl story --type. */
  type: WorkType | null;
  /** A sprint, epic or milestone it belongs to ("Sprint 24: Writing scene wizard"). */
  group: string | null;
  /** Where it came from when it was imported: the file, relative to its repo. */
  source: string | null;
  /** The latest note given with a change ("blocked on the cache"). */
  note: string | null;
  /** Who last changed it: an agent's id and name, or null for the owner. */
  agentId: string | null;
  agentName: string | null;
  createdAt: string;
  updatedAt: string;
  /** When it last went to In progress, and to Done or Dropped. */
  startedAt: string | null;
  doneAt: string | null;
  /**
   * When a session last worked it: began a story that starts with its key, started a loop's run on
   * one, or reported a commit for it. Missing on tasks not worked since this was kept: startedAt
   * stands in (workedAt).
   */
  workedAt?: string;
  /** Status changes, oldest first; the latest TASK_LIMITS.historyKept. */
  history: TaskStep[];
  /** The machine key that added it, or null when the owner did. */
  keyName: string | null;
  /** Comments, oldest first; the latest TASK_LIMITS.commentsKept. Missing on tasks from before comments. */
  comments?: TaskComment[];
  /** How many comments it has, and how many of the person's no agent has answered yet (for lists). */
  commentCount?: number;
  openComments?: number;
  /**
   * Finished by an import (its file got to done), not here. True when the import didn't say when, so
   * doneAt is when it was imported; false when the file said (or the import saw it finish). Dropped
   * when its status changes here; missing on tasks from before it was kept (doneDateUnknown tells
   * those apart).
   */
  importedDone?: boolean;
  /**
   * The loop that last moved it (to In progress or Done) or committed work for it: the loop's name,
   * or what its file's `Loop:` line says ("boss"). Missing when no loop did.
   */
  loop?: string | null;
  /**
   * The commit that did it, and its web link: one task is one commit where it can be, so a later
   * session reads the work there (git show) instead of carrying notes.
   */
  commit?: string | null;
  commitUrl?: string | null;
  /**
   * The models and efforts it was worked at, each once, in the order seen (rework too). Kept with the
   * task for good. Missing when no request that named it said.
   */
  engines?: RunEngine[];
  /** The person started it in a session of its own, past the loops (taskStart.ts): loops leave it. */
  ownSession?: import('./taskStart').TaskOwnSession;
  /** Missing or null is Normal. */
  priority?: TaskPriority | null;
  /** Effort points (TASK_POINTS). Missing or null: not estimated yet; metrics count it as 0. */
  points?: TaskPoints | null;
  /** The points are the estimator's guess from the title and description; set by someone, this goes. */
  pointsGuessed?: boolean;
  /** The level the person picked (taskLevel.ts). Missing: the suggested one. */
  level?: import('./taskLevel').TaskLevel;
  /** The level Jev gave it (jev.ts): it goes before the rules' while Jev has that function. */
  jevLevel?: import('./taskLevel').TaskLevel;
  /** Times it was done and then opened again. Missing: none, or not since this was kept. */
  reopens?: number;
  /** What sub-agents that worked it ran at, each type, model and effort once. */
  ranAt?: { agent: string; model: string; effort: string | null }[];
  /**
   * Pictures (or clips) the person attached, oldest first, at most TASK_LIMITS.media: GET
   * /tasks/media gives each, and agentctl tasks show saves them. Not in lists.
   */
  media?: FeedbackMedia[];
  /** How many media holds, for lists (which leave media out). */
  mediaCount?: number;
  /**
   * Keys of the project's tasks that are technically related to this one (the same code, the same
   * system): a loop takes the open ones together and ships them in one build. Kept both ways: linking
   * T-3 to T-7 links T-7 to T-3. Missing when it has none.
   */
  related?: string[];
  /**
   * Keys of the project's tasks that have to be finished before this one can be worked. Kept on this
   * task only. While one of them is open the task waits (openDependencies): its status stays, but no
   * loop is given it. Missing when it has none.
   */
  dependsOn?: string[];
  /** The person's rating of how it came out (taskRating.ts). Missing until they rate it. */
  rating?: import('./taskRating').TaskRating;
}

/** A task as lists carry it: without its body, history, comments and pictures. */
export type TaskSummary = Omit<Task, 'body' | 'history' | 'comments' | 'media'>;

/**
 * Whether a finished task's doneAt isn't when it was finished: it was imported already Done or
 * Dropped, and nothing said when. Metrics leave those out of what got done when.
 */
export function doneDateUnknown(t: Pick<TaskSummary, 'status' | 'doneAt' | 'createdAt' | 'startedAt' | 'source' | 'importedDone'>): boolean {
  if (t.status !== 'done' && t.status !== 'dropped') return false;
  if (t.importedDone !== undefined) return t.importedDone;
  // From before the flag: imported straight into Done or Dropped, never started here.
  return Boolean(t.source) && !t.startedAt && t.doneAt === t.createdAt;
}

/** The person's comments no agent has answered yet. */
export const openTaskComments = (comments: readonly TaskComment[] | undefined): TaskComment[] => (comments ?? []).filter((c) => !c.byAgent && !c.answeredAt);

/**
 * POST /api/v1/tasks/comment: a comment on a task, found by id or by project and key. The owner's is
 * posted into an agent's session (`to`, or the one on the task); an agent's (with a machine key)
 * answers the person's open comments.
 */
export interface TaskCommentInput {
  id?: string;
  project?: string;
  key?: string;
  text: string;
  /** The owner's: the session to send it to. Left out, the one on the task (see the handler). */
  to?: string;
  /** An agent's: its session. */
  agentId?: string;
  /** Pictures already on the task (POST /tasks/media) that go with the comment. */
  media?: string[];
}

export interface TaskCommentResponse {
  task: Task;
  comment: TaskComment;
  /** Where it went, in a sentence: "Sent to Task loop", "Waits for an agent: ...". */
  delivery: string;
}

/**
 * POST /api/v1/tasks, with a machine key or as the owner: adds a task, or changes the one with this
 * key (or this source, for an import run again). Fields left out keep what they were; null clears.
 */
export interface TaskInput {
  /** The project. Defaults to the agent's. */
  project?: string;
  /** The session sending it, when an agent does: names who changed it. */
  agentId?: string;
  /** The task's key. Left out on a new task, the next T-<n> is given. */
  key?: string;
  /** Needed for a new task. */
  title?: string;
  body?: string | null;
  status?: TaskStatus;
  type?: WorkType | null;
  group?: string | null;
  source?: string | null;
  note?: string | null;
  /** The loop doing it, by name (agentctl sends the session's loop run). */
  loop?: string | null;
  /** The commit that did it (7 to 40 hex digits), and its web link. */
  commit?: string | null;
  commitUrl?: string | null;
  /** low, normal, high or extra-high; null goes back to Normal. */
  priority?: TaskPriority | null;
  /** Effort points: 1, 2, 3, 5, 8, 13 or 21 (another number goes up to the next). New tasks should say. */
  points?: TaskPoints | null;
  /** The person's pick of its level; null goes back to the suggested one. Only the owner's counts. */
  level?: import('./taskLevel').TaskLevel | null;
  /**
   * Keys of the project's tasks to relate it to, and to unrelate it from (TaskSummary.related); its
   * other relations stay. Each link is kept on both tasks.
   */
  relate?: string[];
  unrelate?: string[];
  /**
   * Keys of the project's tasks it can't start before, and ones it no longer waits for
   * (TaskSummary.dependsOn); its other dependencies stay. One that would make a circle is refused.
   */
  depend?: string[];
  undepend?: string[];
  /** True: only a new task; a key that's taken is refused instead of changed. */
  create?: boolean;
  test?: boolean;
}

export interface TaskWriteResponse {
  ok: true;
  test: boolean;
  stored: Task;
  created: boolean;
  /** The task on the Tasks tab. */
  taskUrl: string;
  warnings: string[];
  /**
   * On a new task: open tasks of the project that look like it (similarTasks), not related to it yet:
   * candidates to relate it to (agentctl tasks relate). Missing when none look alike.
   */
  similar?: Pick<TaskSummary, 'key' | 'title' | 'status'>[];
}

/** POST /api/v1/tasks/move's answer: the task in its new project, under the key it has there. */
export interface TaskMoveResponse {
  task: Task;
  /** Its key changed: the new project had a task with its old one. */
  rekeyed: boolean;
  warnings: string[];
}

/**
 * When an imported task's file says it was added and finished (agentctl reads them from git, or the
 * file's times), for what the manager didn't see itself. An earlier added date replaces the
 * manager's; a task imported already Done or Dropped gets the finish date, and one the manager saw
 * finish keeps its own.
 */
export interface TaskImportDates {
  /** When its file first appeared. */
  createdAt?: string;
  /** For one Done or Dropped: when its file last changed, or got to the done folder. */
  doneAt?: string;
}

/** POST /api/v1/tasks/import: many tasks of one project at once, matched by their file (source), then by key. */
export interface TaskImportInput {
  project: string;
  agentId?: string;
  tasks: (Omit<TaskInput, 'project' | 'agentId' | 'create' | 'test'> & TaskImportDates)[];
  test?: boolean;
}

export interface TaskImportResponse {
  ok: true;
  test: boolean;
  project: string;
  /** Keys of the tasks added, changed, and sent again unchanged. */
  created: string[];
  updated: string[];
  unchanged: string[];
  warnings: string[];
  /** Tasks moved to the key their file gives ("T-1629 → T-1824"), keeping all else. */
  rekeyed?: string[];
}

/** POST /api/v1/tasks/delete, as the owner. */
export interface TaskDeleteInput {
  id: string;
}

export interface TasksResponse {
  tasks: TaskSummary[];
  /** More tasks exist than were listed. */
  truncated: boolean;
}

/**
 * A finished task's agent time: the requests (an agent's turns) that named it, in the session's
 * story ("T-12: ...") or in a report of finished work sent during them ("T-12: the ring built").
 * A request that named several tasks is shared out between them.
 */
export interface TaskEffort {
  seconds: number;
  /** The requests that named it, and the sessions they were in. */
  requests: number;
  sessions: number;
  /** It may have had requests from before `since`, which weren't read: the time is at least this. */
  partial?: boolean;
  /** Tokens of those requests and their sub-agents, without cache reads. Missing when none were reported. */
  tokens?: number;
  /**
   * What the requests ran at, each model and effort once: more than one is a mixed task. For a task
   * that was reopened, only what it ran at before that. Missing when it isn't known.
   */
  engines?: RunEngine[];
  /** The person's next prompt pushed back on one of its requests ("no, that broke ..."): isCorrection. */
  corrected?: boolean;
  /** When it was first moved from Done back to an open column. */
  reopenedAt?: string;
  /** When it had been done that time: how long it held is reopenedAt less this. */
  reopenedFrom?: string;
}

/** GET /api/v1/tasks/effort?days=N, as the owner: the agent time of the tasks done (or reopened) in the last N days. */
export interface TaskEffortResponse {
  /** By task id; tasks no request named are left out. */
  effort: Record<string, TaskEffort>;
  /** The requests read start here. */
  since: string;
  /** Tasks done before this aren't counted (a long period is cut to TASK_EFFORT_MAX_DAYS). */
  doneSince: string;
}

/** The longest period agent time is counted for: each day more reads every request of it. */
export const TASK_EFFORT_MAX_DAYS = 31;

export interface TaskDetailResponse {
  task: Task;
  /** Every commit whose subject names it, newest first (taskCommits.ts). */
  commits?: TaskCommit[];
  /** The feedback that has to do with it, newest first. Only for the owner, and missing when none. */
  feedback?: TaskFeedback[];
}

/** POST /tasks/media: the task with the file added, and the file. */
export interface TaskMediaResponse {
  task: Task;
  stored: FeedbackMedia;
}

/** A task with no points yet, as the estimator reads it: a bit of its description, not all. */
export interface TaskToEstimate {
  key: string;
  title: string;
  type: WorkType | null;
  group: string | null;
  status: TaskStatus;
  /** The description's start (TASK_ESTIMATE.excerpt characters, or JEV_EXCERPT when Jev is on), or null for none. */
  excerpt: string | null;
}

export const TASK_ESTIMATE = {
  /** Tasks the estimator gets at once. */
  batch: 100,
  excerpt: 240,
  /** Tasks with points someone set, sent along so guesses match how the project sizes work. */
  examples: 16,
  /** How long a project's estimate order waits for a PC to finish before another is sent. */
  retryMinutes: 30,
} as const;

/**
 * GET /api/v1/tasks/unestimated?project=X, as the owner or with a machine key: the next tasks of a
 * project with no points (open ones first, dropped ones left out), and examples sized by someone.
 */
export interface UnestimatedTasksResponse {
  project: string;
  tasks: TaskToEstimate[];
  /** Every task of the project with no points, these included. */
  remaining: number;
  examples: (Pick<TaskToEstimate, 'key' | 'title' | 'type'> & { points: TaskPoints })[];
  /** The functions Jev has, when it has any: a PC with a key asks it, and Claude for the rest. */
  jev?: import('./jev').JevSwitches;
}

/** POST /api/v1/tasks/points, as the owner or with a machine key: points for many tasks of a project at once. */
export interface TaskPointsInput {
  project: string;
  /** By key. */
  points: Record<string, number>;
  /** They're guesses (the estimator's): a task given points by someone keeps those. */
  guessed?: boolean;
  /** The levels Jev gave them, by key. */
  levels?: Record<string, import('./taskLevel').TaskLevel>;
  agentId?: string;
  test?: boolean;
}

export interface TaskPointsResponse {
  ok: true;
  test: boolean;
  project: string;
  /** Keys given points. */
  set: string[];
  /** Keys not found, or with points someone set (for guesses). */
  skipped: string[];
  /** Tasks of the project still with no points. */
  remaining: number;
}

/** POST /api/v1/tasks/estimate, as the owner: guess the points of a project's tasks that have none, on a PC with one of its sessions. */
export interface TaskEstimateAskInput {
  project: string;
}

/**
 * A project's estimates, kept on its TaskProject document: tasks that came in with no points (an
 * import, an older agentctl) get guessed by a PC with a session of the project, a while after they
 * came, or at once when the person asks.
 */
export interface TaskEstimateState {
  /** When tasks with no points came in, or null when none wait. */
  wantedAt: string | null;
  /** The person asked: it goes out at the next heartbeat. */
  asked: boolean;
  /** When an order last went out, and to which PC. */
  sentAt: string | null;
  machine: string | null;
  /** When the last estimate ended, and how many it set; or why it couldn't. */
  doneAt: string | null;
  set: number;
  failed: string | null;
}

/** POST /api/v1/tasks/estimate-done, with a machine key: how an estimate went (the points came by POST /tasks/points). */
export interface TaskEstimateDoneInput {
  project: string;
  set: number;
  failed?: string | null;
}

/** In a heartbeat's answer: estimate this project's tasks with no points (agentctl tasks estimate). */
export interface TaskEstimateOrder {
  project: string;
}

/**
 * GET /api/v1/releases/notes, as the owner: every playtest note on every release (kept as long as
 * feedback is), with the tasks they were filed as, as they are now.
 */
export interface ReleaseNotesListResponse {
  now: string;
  feedback: Feedback[];
  tasks: TaskSummary[];
}

/** The tasks of each project, counted by status. */
export function countTasks(tasks: readonly Pick<TaskSummary, 'status'>[]): Record<TaskStatus, number> {
  const counts: Record<TaskStatus, number> = { new: 0, doing: 0, blocked: 0, hold: 0, done: 0, dropped: 0 };
  for (const t of tasks) counts[t.status]++;
  return counts;
}

/** The number in a key ("O-008" → 8), for sorting keys as people read them. */
export function taskKeyNumber(key: string): number {
  const m = /-(\d+)$/.exec(key);
  return m ? Number(m[1]) : 0;
}

/** Keys in reading order: by prefix, then by number ("T-2" before "T-10"). */
export function compareTaskKeys(a: string, b: string): number {
  const pa = a.replace(/-\d+$/, '');
  const pb = b.replace(/-\d+$/, '');
  return pa === pb ? taskKeyNumber(a) - taskKeyNumber(b) : pa.localeCompare(pb);
}

/**
 * The open tasks related to these (TaskSummary.related), followed link by link (T-3 is related to
 * T-7, which is related to T-9: all three), leaving out the given ones and finished ones. In key
 * order. `tasks` are the project's.
 */
export function relatedOpenTasks<T extends Pick<TaskSummary, 'key' | 'status' | 'related'>>(keys: readonly string[], tasks: readonly T[]): T[] {
  const byKey = new Map(tasks.map((t) => [t.key.toUpperCase(), t]));
  const start = new Set(keys.map((k) => k.toUpperCase()));
  const seen = new Set(start);
  const todo = [...start];
  const found: T[] = [];
  while (todo.length) {
    const t = byKey.get(todo.pop()!);
    for (const r of t?.related ?? []) {
      const k = r.toUpperCase();
      if (seen.has(k)) continue;
      seen.add(k);
      const other = byKey.get(k);
      if (!other) continue;
      todo.push(k);
      if (isOpenStatus(other.status)) found.push(other);
    }
  }
  return found.sort((a, b) => compareTaskKeys(a.key, b.key));
}

type Dependent = Pick<TaskSummary, 'key' | 'status' | 'dependsOn'>;

/** Tasks by key, whatever its case, for the look-ups below. */
export const tasksByKey = <T extends { key: string }>(tasks: readonly T[]): Map<string, T> => new Map(tasks.map((t) => [t.key.toUpperCase(), t]));

/**
 * The tasks an open task still waits for: those it depends on that aren't done or dropped. One that
 * isn't in `byKey` (deleted) holds nothing up. A finished task waits for none.
 */
export function openDependencies<T extends Pick<TaskSummary, 'key' | 'status'>>(task: Pick<Dependent, 'dependsOn'> & { status: string }, byKey: ReadonlyMap<string, T>): T[] {
  if (!task.dependsOn?.length || task.status === 'done' || task.status === 'dropped') return [];
  return task.dependsOn.flatMap((k) => {
    const t = byKey.get(k.toUpperCase());
    return t && isOpenStatus(t.status) ? [t] : [];
  });
}

/** The tasks that depend on this one, in key order. */
export const dependentsOf = <T extends Pick<TaskSummary, 'key' | 'dependsOn'>>(key: string, tasks: readonly T[]): T[] =>
  tasks.filter((t) => t.dependsOn?.some((k) => k.toUpperCase() === key.toUpperCase())).sort((a, b) => compareTaskKeys(a.key, b.key));

/**
 * The circle that `key` depending on `on` would close, as the keys along it (T-1, T-2, T-1), or null.
 * `tasks` are the project's.
 */
export function dependencyCircle(key: string, on: string, tasks: readonly Pick<TaskSummary, 'key' | 'dependsOn'>[]): string[] | null {
  const byKey = tasksByKey(tasks);
  const goal = key.toUpperCase();
  const seen = new Set<string>();
  const walk = (k: string): string[] | null => {
    if (k === goal) return [k];
    if (seen.has(k)) return null;
    seen.add(k);
    for (const next of byKey.get(k)?.dependsOn ?? []) {
      const rest = walk(next.toUpperCase());
      if (rest) return [k, ...rest];
    }
    return null;
  };
  const path = walk(on.toUpperCase());
  return path ? [goal, ...path] : null;
}

/** What a session starting on a task that still waits for others is told, or null when it waits for none. */
export function dependsNote(key: string, waitsOn: readonly RelatedLine[]): string | null {
  if (!waitsOn.length) return null;
  const lines = waitsOn.map((t) => `  ${t.key}  ${TASK_STATUS_LABEL[t.status].toLowerCase()}${t.loop ? `, loop ${t.loop}` : ''}: ${t.title.length > 80 ? `${t.title.slice(0, 79)}…` : t.title}`);
  return (
    `DEPENDS: ${key} depends on ${waitsOn.length === 1 ? "a task that isn't" : `${waitsOn.length} tasks that aren't`} finished yet. ` +
    `Don't build ${key} before ${waitsOn.length === 1 ? 'it is' : 'they are'} done: do ${waitsOn.length === 1 ? 'that one' : 'those'} first if nobody is on ${waitsOn.length === 1 ? 'it' : 'them'}, else take another task. ` +
    `If ${key} doesn't need ${waitsOn.length === 1 ? 'it' : 'one'} after all, take the dependency off (agentctl tasks undepend ${key} <key>).\n${lines.join('\n')}`
  );
}

/**
 * The open tasks of a project on the same subject as this one, for its page: those in its group (a
 * sprint or epic) and those whose words are alike (similarTasks), leaving out the ones it's related
 * to already. Alike in both ways first, then by words, then the rest of its group.
 */
export function sameSubjectTasks<T extends Pick<TaskSummary, 'key' | 'title' | 'status' | 'group'>>(
  task: Pick<Task, 'key' | 'title' | 'body' | 'group' | 'related'>,
  tasks: readonly T[],
): { task: T; why: 'both' | 'words' | 'group' }[] {
  const skip = [task.key, ...(task.related ?? [])];
  const alike = similarTasks(task.title, task.body, tasks, skip);
  const skipped = new Set(skip.map((k) => k.toUpperCase()));
  const group = task.group?.trim().toLowerCase();
  // Groups the manager makes for playtest notes name a version, not a subject.
  const inGroup = (t: T) => Boolean(group) && !group!.startsWith('playtest ') && t.group?.trim().toLowerCase() === group;
  const rest = tasks.filter((t) => isOpenStatus(t.status) && !skipped.has(t.key.toUpperCase()) && !alike.includes(t) && inGroup(t)).sort((a, b) => compareTaskKeys(a.key, b.key));
  return [
    ...alike.filter(inGroup).map((t) => ({ task: t, why: 'both' as const })),
    ...alike.filter((t) => !inGroup(t)).map((t) => ({ task: t, why: 'words' as const })),
    ...rest.map((t) => ({ task: t, why: 'group' as const })),
  ].slice(0, SAME_SUBJECT_SHOWN);
}

/** How many tasks on the same subject a task's page lists at most. */
export const SAME_SUBJECT_SHOWN = 6;

/** A related task as a note lists it. */
type RelatedLine = Pick<TaskSummary, 'key' | 'title' | 'status'> & { loop?: string | null };

/**
 * What a session starting on `keys` (a loop's queue, or the task its story names) is told about
 * their open related tasks, or null when they have none.
 */
export function relatedTasksNote(keys: readonly string[], related: readonly RelatedLine[]): string | null {
  if (!related.length) return null;
  const lines = related.slice(0, 12).map((t) => {
    const title = t.title.length > 80 ? `${t.title.slice(0, 79)}…` : t.title;
    return `  ${t.key}  ${TASK_STATUS_LABEL[t.status].toLowerCase()}${t.loop ? `, loop ${t.loop}` : ''}: ${title}`;
  });
  if (related.length > 12) lines.push(`  and ${related.length - 12} more (agentctl tasks show <key> lists them)`);
  return (
    `RELATED: ${related.length === 1 ? 'an open task is' : `${related.length} open tasks are`} technically related to ${keys.join(', ')} (the same code or system): ` +
    `take ${related.length === 1 ? 'it' : 'them'} in the same pass and ship them in the same build, one commit each with its own key, and mark each done. ` +
    `Leave one that's blocked, or in progress in another loop's run.\n${lines.join('\n')}`
  );
}

/** Words too common in task titles to say two tasks are alike. */
const COMMON_WORDS = new Set(
  ('the a an and or of to in on for with from by at is are be it its this that as into when not no add fix make use new show more less ' +
    'task tasks bug feature update change support should can cant does dont after before still now all one two').split(' '),
);

/** A title's (and description's start's) telling words: lower case, no common or short ones, a plural's s dropped. */
function tellingWords(text: string): Set<string> {
  const words = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !COMMON_WORDS.has(w) && !/^\d+$/.test(w))
    .map((w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
  return new Set(words);
}

/** Two titles of what is likely one task: the shorter one's telling words are at least half in the other. */
export function titlesAlike(a: string, b: string): boolean {
  const x = tellingWords(a);
  const y = tellingWords(b);
  if (!x.size || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase();
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / Math.min(x.size, y.size) >= 0.5;
}

/**
 * Whether an imported file with a task's key is that task's own file, not another one that took the
 * same number: its name has the whole key ("T-12-..."), the task's file had that number or name too
 * (it moved, or was renamed), or their titles are alike. A file named by a bare number ("12-...")
 * says nothing by itself: whoever wrote it may not have known the board had that number.
 */
export function isTasksFile(task: Pick<TaskSummary, 'key' | 'title' | 'source'>, file: { source?: string | null; title?: string }): boolean {
  if (!file.source || !file.title) return true;
  const base = (path: string) => path.split(/[\\/]/).at(-1)!.toLowerCase();
  const name = base(file.source);
  const [letters, digits] = task.key.toLowerCase().split('-');
  if (new RegExp(`(^|[^a-z0-9])${letters}-?0*${Number(digits)}([^0-9]|$)`).test(name)) return true;
  if (task.source && (base(task.source) === name || new RegExp(`(^|[^0-9])0*${Number(digits)}([^0-9]|$)`).test(base(task.source)))) return true;
  return titlesAlike(task.title, file.title);
}

/** How many look-alikes tasks add shows at most. */
export const SIMILAR_TASKS_SHOWN = 5;

/**
 * The open tasks of a project most like a new one, by the telling words their titles share with its
 * title and description (rarer words weigh more): candidates to relate it to. Best first, at most
 * SIMILAR_TASKS_SHOWN; none share fewer than 2 words, or 1 rare one in a long-ish title.
 */
export function similarTasks<T extends Pick<TaskSummary, 'key' | 'title' | 'status'>>(title: string, body: string | null | undefined, tasks: readonly T[], skip: readonly string[] = []): T[] {
  const mine = tellingWords(`${title} ${(body ?? '').slice(0, 400)}`);
  const titleWords = tellingWords(title);
  if (!mine.size) return [];
  const skipped = new Set(skip.map((k) => k.toUpperCase()));
  const open = tasks.filter((t) => isOpenStatus(t.status) && !skipped.has(t.key.toUpperCase()));
  const sets = open.map((t) => tellingWords(t.title));
  const seen = new Map<string, number>();
  for (const set of sets) for (const w of set) seen.set(w, (seen.get(w) ?? 0) + 1);
  const scored = open.flatMap((t, i) => {
    const shared = [...sets[i]!].filter((w) => mine.has(w));
    const inTitle = shared.filter((w) => titleWords.has(w)).length;
    const rare = shared.filter((w) => (seen.get(w) ?? 0) <= Math.max(2, open.length / 50)).length;
    if (shared.length < 2 && !(shared.length === 1 && rare === 1 && inTitle === 1 && titleWords.size <= 4)) return [];
    const score = shared.reduce((sum, w) => sum + Math.log(1 + open.length / (seen.get(w) ?? 1)), 0) + inTitle * 0.5;
    return [{ t, score }];
  });
  return scored
    .sort((a, b) => b.score - a.score || compareTaskKeys(a.t.key, b.t.key))
    .slice(0, SIMILAR_TASKS_SHOWN)
    .map((s) => s.t);
}

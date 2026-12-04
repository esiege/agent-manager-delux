// Tasks: a project's backlog, kept by Agent Manager Delux instead of task files in folders.
// Agents add and move them with agentctl tasks (or POST /api/v1/tasks); the Tasks tab shows each
// project's board (New, In progress, Done) and lets the owner move, edit and add them too.
// A task has a key unique in its project ("O-008", "AC-01", or T-<n> when none is given; a task
// numbered 1763 on disk is T-1763). A session whose story starts with that key ("O-008: one call for
// AnalyzeVision", or "Task 1763: ...") is shown on the task, and starting such a story moves a New
// task to In progress.

import type { WorkType } from './contract';

/** Blocked tasks show in the In progress column, marked; dropped ones only when asked for. */
export const TASK_STATUSES = ['new', 'doing', 'blocked', 'done', 'dropped'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  new: 'New',
  doing: 'In progress',
  blocked: 'Blocked',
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
  'on-hold': 'blocked',
  onhold: 'blocked',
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

/** A status from a word an agent or a folder uses for it ("ToDo", "In progress", "Done"), or null. */
export function taskStatusOf(word: string | null | undefined): TaskStatus | null {
  if (!word) return null;
  const folded = word.trim().toLowerCase().replace(/[\s_]+/g, '-');
  return STATUS_WORDS[folded] ?? STATUS_WORDS[folded.replace(/-/g, '')] ?? null;
}

export const TASK_LIMITS = {
  keyLength: 24,
  titleLength: 200,
  bodyLength: 20000,
  groupLength: 120,
  sourceLength: 300,
  noteLength: 1000,
  /** Steps kept on a task (status changes with who made them); the oldest drop off. */
  historyKept: 30,
  /** Tasks sent in one import. */
  importTasks: 500,
  /** Tasks the Tasks tab lists, every project together. */
  listed: 5000,
} as const;

/** "O-008", "AC-01", "KEY-123", "T-7": letters and digits, a dash, then a number. */
export const TASK_KEY = /^[A-Za-z][A-Za-z0-9]{0,15}-\d{1,6}$/;

/** Keys are kept in capitals, so "o-008" and "O-008" are one task. */
export const normalizeTaskKey = (key: string): string => key.trim().toUpperCase();

/** The prefix of keys given when a task is added without one: T-1, T-2... */
export const AUTO_TASK_PREFIX = 'T';

/** The key of a task known by its number alone ("task 1763" → "T-1763"). */
export const numberedTaskKey = (n: number | string): string => `${AUTO_TASK_PREFIX}-${Number(n)}`;

/** The task key a story starts with ("O-008: one call for AnalyzeVision" → "O-008", "Task 1763: ..." → "T-1763"), or null. */
export function taskKeyOf(story: string | null | undefined): string | null {
  if (!story) return null;
  const m = /^\s*\[?([A-Za-z][A-Za-z0-9]{0,15}-\d{1,6})\]?(?=$|[\s:.,;)\]—–-])/.exec(story);
  if (m) return normalizeTaskKey(m[1]!);
  const numbered = /^\s*task\s*#?\s*(\d{1,6})(?=$|[\s:.,;)\]—–-])/i.exec(story);
  return numbered ? numberedTaskKey(numbered[1]!) : null;
}

/** One change of status, with who made it: an agent's name, or "you" for the owner. */
export interface TaskStep {
  at: string;
  status: TaskStatus;
  by: string;
  note?: string | null;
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
  /** Status changes, oldest first; the latest TASK_LIMITS.historyKept. */
  history: TaskStep[];
  /** The machine key that added it, or null when the owner did. */
  keyName: string | null;
}

/** A task as lists carry it: without its body and history. */
export type TaskSummary = Omit<Task, 'body' | 'history'>;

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
}

/** POST /api/v1/tasks/import: many tasks of one project at once, matched by key, then by source. */
export interface TaskImportInput {
  project: string;
  agentId?: string;
  tasks: Omit<TaskInput, 'project' | 'agentId' | 'create' | 'test'>[];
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

export interface TaskDetailResponse {
  task: Task;
}

/** The tasks of each project, counted by status. */
export function countTasks(tasks: readonly Pick<TaskSummary, 'status'>[]): Record<TaskStatus, number> {
  const counts: Record<TaskStatus, number> = { new: 0, doing: 0, blocked: 0, done: 0, dropped: 0 };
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

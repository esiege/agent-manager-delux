// Loop cadences as people write and read them: "5m", "1h", "1h30m", "1d".

import { LIMITS, LOOP_MAX_SECONDS, LOOP_MIN_SECONDS } from './contract';
import { TASK_PRIORITY_LABEL, TASK_STATUS_LABEL, compareTaskKeys, taskPriorityRank, type TaskPriority, type TaskStatus } from './tasks';

/** The longest line loopSummary takes from the instructions: their whole first sentence, short of a wall of text. */
export const LOOP_SUMMARY_TAKEN_LENGTH = 280;

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 };

/**
 * Seconds from "30m", "1h", "1h30m", "2d" or a plain number of seconds. Null when it isn't one,
 * or is outside a minute to a week.
 */
export function parseCadence(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, '');
  let seconds = 0;
  if (/^\d+$/.test(t)) seconds = Number(t);
  else {
    if (!/^(\d+[smhd])+$/.test(t)) return null;
    for (const [, n, unit] of t.matchAll(/(\d+)([smhd])/g)) seconds += Number(n) * UNIT_SECONDS[unit!]!;
  }
  return seconds >= LOOP_MIN_SECONDS && seconds <= LOOP_MAX_SECONDS ? seconds : null;
}

/** "5 min", "1 hour", "1 h 30 min", "2 days". */
export function formatCadence(seconds: number): string {
  if (seconds % 86_400 === 0) return seconds === 86_400 ? '1 day' : `${seconds / 86_400} days`;
  if (seconds % 3600 === 0) return seconds === 3600 ? '1 hour' : `${seconds / 3600} hours`;
  if (seconds < 3600) return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`;
  const h = Math.floor(seconds / 3600);
  return `${h} h ${Math.round((seconds % 3600) / 60)} min`;
}

/** The cadence as a flag value: "5m", "1h", "90m". */
export function cadenceFlag(seconds: number): string {
  if (seconds % 86_400 === 0) return `${seconds / 86_400}d`;
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

/**
 * One line on what a loop does (its tagline), for under its name: the owner's own, else the one its
 * agent proposed, else the instructions' goal ("Goal: ..."), else their first line of prose: its
 * first sentence, whole up to LOOP_SUMMARY_TAKEN_LENGTH. Null with none.
 */
export function loopSummary(loop: { summary?: string | null; proposedSummary?: string | null; instructions: string | null }): string | null {
  if (loop.summary) return loop.summary;
  if (loop.proposedSummary) return loop.proposedSummary;
  // Front matter (a skill's name: and description:) isn't what it does.
  const lines = (loop.instructions ?? '')
    .replace(/^\s*---\r?\n[\s\S]*?\r?\n---\s*(\r?\n|$)/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const goal = lines.find((l) => /^(\*\*)?(goal|purpose|what it does)(\*\*)?\s*[:-]/i.test(l));
  const prose = lines.find((l) => !/^(#|```|\||-{3,}|>)/.test(l) && !/:$/.test(l));
  const line = goal ? goal.replace(/^(\*\*)?[^:-]+(\*\*)?\s*[:-]\s*(\*\*)?/, '') : prose;
  if (!line) return null;
  const plain = line
    .replace(/^([-*+]|\d+[.)])\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]+/g, '')
    .trim();
  if (!plain) return null;
  const sentence = plain.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? plain;
  const max = LOOP_SUMMARY_TAKEN_LENGTH;
  return sentence.length <= max ? sentence : `${sentence.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

/**
 * What the person says the loop is for: their name for it (when it isn't the one the agent runs it
 * by) and their own line on what it does. Null when they gave neither. A loop's instructions are
 * the agent's to write, so they drift; `loop run` and a review set them against this.
 */
export function loopPurpose(loop: { name: string; title?: string | null; summary?: string | null }): string | null {
  const title = loop.title?.trim();
  const named = title && title !== loop.name ? title : null;
  const summary = loop.summary?.trim() || null;
  if (!named && !summary) return null;
  return [
    named ? `The person's name for this loop: "${named}" (it runs as "${loop.name}").` : null,
    summary ? `What it's for, in the person's words: ${summary}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * A cadence as a person types it: "20m", "20 minutes", "1h 30m", "1.5 hours", "2 days", or a bare
 * number, which is minutes. Whole minutes, from a minute to a week; otherwise why not.
 */
export function parseCadenceInput(text: string): { seconds: number } | { error: string } {
  const t = text.trim().toLowerCase();
  if (!t) return { error: 'Type how often, such as 20m or 2h' };
  const units: [RegExp, number][] = [
    [/^(s|secs?|seconds?)$/, 1],
    [/^(m|mins?|minutes?)$/, 60],
    [/^(h|hrs?|hours?)$/, 3600],
    [/^(d|days?)$/, 86_400],
  ];
  let seconds = 0;
  const parts = [...t.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]*)/g)];
  if (!parts.length || t.replace(/(\d+(?:\.\d+)?)\s*([a-z]*)/g, '').replace(/\band\b|[\s,]+/g, '') !== '') return { error: `"${text.trim()}" isn't a cadence: try 20m, 2h or 1d` };
  for (const [, n, unit] of parts) {
    const per = unit ? units.find(([re]) => re.test(unit!))?.[1] : 60;
    if (!per) return { error: `"${unit}" isn't a unit: use m, h or d` };
    seconds += Number(n) * per;
  }
  seconds = Math.round(seconds);
  if (seconds < LOOP_MIN_SECONDS) return { error: 'At least a minute' };
  if (seconds > LOOP_MAX_SECONDS) return { error: 'At most a week' };
  if (seconds % 60 !== 0) return { error: 'Whole minutes only: a loop wakes on the minute' };
  return { seconds };
}

/** "Boss loop", "boss", "BOSS-loop" → "boss": how a task's `Loop:` line and a loop's name are matched. */
export const loopWords = (s: string): string =>
  s
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .replace(/ ?loop$/, '')
    .trim();

/** Open tasks by where they stand, and those done since a time (when asked for). */
export interface TaskQueue {
  new: number;
  doing: number;
  blocked: number;
  done: number;
}

const OPEN_STATUSES = ['new', 'doing', 'blocked'] as const;
const emptyQueue = (): TaskQueue => ({ new: 0, doing: 0, blocked: 0, done: 0 });

/** Open tasks in a queue: not started, in progress or blocked. */
export const openCount = (q: TaskQueue): number => q.new + q.doing + q.blocked;

/**
 * Who owns the project's open tasks, for its lead: each loop's (by its name or the person's, matched
 * with loopWords), those that name no owner ("none" counts as none), and those whose owner is none of
 * these loops (a stopped loop's old name, a free-text note), by what they say. With `doneSince` (ms),
 * each also counts the tasks it finished since then. `weight` says what a task counts for (its effort
 * points, say); each counts 1 without it.
 */
export function loopQueues<T extends { status: string; loop?: string | null; doneAt?: string | null }>(
  loops: readonly { name: string; title?: string | null }[],
  tasks: readonly T[],
  doneSince?: number,
  weight: (t: T) => number = () => 1,
): { byLoop: Map<string, TaskQueue>; unowned: TaskQueue; strays: Map<string, TaskQueue> } {
  const byWords = new Map<string, string>();
  const byLoop = new Map<string, TaskQueue>();
  for (const l of loops) {
    byLoop.set(l.name, emptyQueue());
    for (const n of [l.name, l.title]) if (n?.trim()) byWords.set(loopWords(n), l.name);
  }
  const unowned = emptyQueue();
  const strays = new Map<string, TaskQueue>();
  for (const t of tasks) {
    const finished = doneSince !== undefined && t.status === 'done' && t.doneAt ? Date.parse(t.doneAt) >= doneSince : false;
    const status = finished ? 'done' : OPEN_STATUSES.find((s) => s === t.status);
    if (!status) continue;
    const words = t.loop ? loopWords(t.loop) : '';
    const owner = byWords.get(words);
    let q: TaskQueue;
    if (owner) q = byLoop.get(owner)!;
    else if (!words || words === 'none') q = unowned;
    else {
      const said = t.loop!.trim();
      q = strays.get(said) ?? emptyQueue();
      strays.set(said, q);
    }
    q[status] += weight(t);
  }
  return { byLoop, unowned, strays };
}

/** An open task the person marked High or Extra high, as a loop's run lists it. */
export interface UrgentTask {
  key: string;
  title: string;
  priority: Extract<TaskPriority, 'high' | 'extra-high'>;
  status: Extract<TaskStatus, 'new' | 'doing'>;
}

/** The urgent tasks a loop's run is told about: its own, and those no loop of its project owns. */
export interface UrgentTasks {
  mine: UrgentTask[];
  unowned: UrgentTask[];
}

type LoopNames = { name: string; title?: string | null };
type UrgentInput = { key: string; title: string; status: string; priority?: string | null; loop?: string | null };

const isUrgent = (t: UrgentInput): t is UrgentInput & Pick<UrgentTask, 'priority' | 'status'> =>
  (t.priority === 'high' || t.priority === 'extra-high') && (t.status === 'new' || t.status === 'doing');

/** Extra high first; then one in progress before a new one; then the lower key. */
const urgentOrder = (a: UrgentTask, b: UrgentTask) =>
  Number(b.priority === 'extra-high') - Number(a.priority === 'extra-high') || Number(b.status === 'doing') - Number(a.status === 'doing') || compareTaskKeys(a.key, b.key);

/**
 * For a loop's run: its project's open High and Extra high tasks (blocked ones left out: they wait on
 * someone) that it owns, by their "Loop:" line matched with loopWords; and, when `loops` (the
 * project's loops) is given, the New ones no loop of them owns (no line, "none", or a loop that's
 * gone). An unowned one in progress is someone's already. `tasks` are the project's.
 */
export function urgentTasksFor(loop: LoopNames, tasks: readonly UrgentInput[], loops?: readonly LoopNames[]): UrgentTasks {
  const words = (l: LoopNames) => [l.name, l.title].filter((n): n is string => Boolean(n?.trim())).map(loopWords);
  const own = new Set(words(loop));
  const known = loops ? new Set(loops.flatMap(words)) : null;
  const mine: UrgentTask[] = [];
  const unowned: UrgentTask[] = [];
  for (const t of tasks) {
    if (!isUrgent(t)) continue;
    const owner = t.loop ? loopWords(t.loop) : '';
    const task: UrgentTask = { key: t.key, title: t.title, priority: t.priority, status: t.status };
    if (owner && own.has(owner)) mine.push(task);
    else if (known && t.status === 'new' && (!owner || owner === 'none' || !known.has(owner))) unowned.push(task);
  }
  return { mine: mine.sort(urgentOrder), unowned: unowned.sort(urgentOrder) };
}

/** Tasks a note lists before "and N more". */
const URGENT_SHOWN = 8;

function urgentLines(list: readonly UrgentTask[]): string {
  const shown = list.slice(0, URGENT_SHOWN).map((t) => {
    const title = t.title.length > 90 ? `${t.title.slice(0, 89)}…` : t.title;
    return `  ${t.key}  ${TASK_PRIORITY_LABEL[t.priority]}, ${TASK_STATUS_LABEL[t.status].toLowerCase()}: ${title}`;
  });
  if (list.length > URGENT_SHOWN) shown.push(`  and ${list.length - URGENT_SHOWN} more (agentctl tasks list shows them all)`);
  return shown.join('\n');
}

/**
 * What a loop's run is told about the urgent tasks, or null when there are none for it: its own to
 * take first; unowned ones for its project's lead to give owners, or, in a project with no lead, for
 * any loop whose kind of work they are.
 */
export function urgentTasksNote(urgent: UrgentTasks, loop: { lead?: boolean }, projectHasLead: boolean): string | null {
  const parts: string[] = [];
  if (urgent.mine.length) {
    parts.push(
      `PRIORITY from the person: ${urgent.mine.length === 1 ? 'a task this loop owns is' : `${urgent.mine.length} tasks this loop owns are`} marked High or Extra high on the Tasks tab. ` +
        `Take ${urgent.mine.length === 1 ? 'it' : 'them'} before the loop's other work, whatever order its instructions give (Extra high first, then one in progress before a new one):\n` +
        `${urgentLines(urgent.mine)}\n` +
        `Start one with a story that begins with its key (agentctl story "${urgent.mine[0]!.key}: <title>"), so the Tasks tab shows it in progress. In a task folder, it's the file numbered like its key.`,
    );
  }
  if (urgent.unowned.length && (loop.lead || !projectHasLead)) {
    parts.push(
      loop.lead
        ? `High or Extra high tasks with no owner: give each one an owner (its "Loop:" line) before anything else, so a loop takes it on its next run:\n${urgentLines(urgent.unowned)}`
        : `High or Extra high tasks no loop owns yet: if one is this loop's kind of work, take it before the loop's other work, and first move it to In progress (agentctl tasks start <key>) so the other loops leave it:\n${urgentLines(urgent.unowned)}`,
    );
  }
  return parts.length ? parts.join('\n') : null;
}

/** A task queued for a loop (Loop.queue), as its run and its lead are told it. */
export interface QueuedTask {
  key: string;
  title: string;
  status: Extract<TaskStatus, 'new' | 'doing' | 'blocked'>;
  /** Normal when the task names none. */
  priority: TaskPriority;
}

type QueueInput = { key: string; title: string; status: string; priority?: TaskPriority | null; loop?: string | null };

const openStatus = (s: string): s is QueuedTask['status'] => s === 'new' || s === 'doing' || s === 'blocked';

/** The order a loop's queue is filled in: tasks in progress first, then by priority (Extra high first), then the lower key. */
export const queueOrder = (a: Pick<QueueInput, 'key' | 'status' | 'priority'>, b: Pick<QueueInput, 'key' | 'status' | 'priority'>): number =>
  Number(b.status === 'doing') - Number(a.status === 'doing') || taskPriorityRank(a.priority) - taskPriorityRank(b.priority) || compareTaskKeys(a.key, b.key);

/**
 * A loop's queue as tasks, in its order: the open ones. A task that's done, dropped or gone has left
 * it. `tasks` are its project's (the queued ones at least).
 */
export function queuedTasks(queue: readonly { key: string }[] | undefined, tasks: readonly QueueInput[]): QueuedTask[] {
  if (!queue?.length) return [];
  const byKey = new Map(tasks.map((t) => [t.key.toUpperCase(), t]));
  const out: QueuedTask[] = [];
  for (const q of queue) {
    const t = byKey.get(q.key.toUpperCase());
    if (t && openStatus(t.status)) out.push({ key: t.key, title: t.title, status: t.status, priority: t.priority ?? 'normal' });
  }
  return out;
}

/**
 * The tasks a loop could queue next, in the order to queue them (queueOrder): open ones it owns (its
 * "Loop:" line, matched with loopWords), not blocked, and in no loop's queue (`queued`, by key).
 */
export function queueCandidates<T extends QueueInput>(loop: LoopNames, tasks: readonly T[], queued: ReadonlySet<string>): T[] {
  const own = new Set([loop.name, loop.title].filter((n): n is string => Boolean(n?.trim())).map(loopWords));
  return tasks
    .filter((t) => (t.status === 'new' || t.status === 'doing') && t.loop && own.has(loopWords(t.loop)) && !queued.has(t.key.toUpperCase()))
    .sort(queueOrder);
}

/** "T-12  in progress, High: the title" */
function queuedLine(t: QueuedTask): string {
  const title = t.title.length > 90 ? `${t.title.slice(0, 89)}…` : t.title;
  const priority = t.priority === 'normal' ? '' : `, ${TASK_PRIORITY_LABEL[t.priority]}`;
  return `${t.key}  ${TASK_STATUS_LABEL[t.status].toLowerCase()}${priority}: ${title}`;
}

/**
 * What a loop's run is told about its queue: the tasks in it, to work first to last; or, when it had
 * some and they're all done, that the lead fills it. Null for a loop nothing was ever queued for (or
 * the lead, which fills the others').
 */
export function queueNote(queued: readonly QueuedTask[], loop: { lead?: boolean; queue?: readonly unknown[] }): string | null {
  if (loop.lead || loop.queue === undefined) return null;
  if (!queued.length) {
    return (
      `QUEUE: nothing is queued for this loop now; its project's lead (or the person) fills it. ` +
      `Until then take the next task it owns: one in progress first, then by priority.`
    );
  }
  const workable = queued.filter((t) => t.status !== 'blocked');
  return (
    `QUEUE: the tasks queued for this loop, in the order to do them (its project's lead keeps it filled):\n` +
    `${queued.map((t, i) => `  ${i + 1}. ${queuedLine(t)}`).join('\n')}\n` +
    `Work them first to last: carry on with one in progress before starting a new one, and start nothing outside the queue while one in it can be worked ` +
    `(the person's High and Extra high tasks come first, if a note above lists them). ` +
    `Start one with a story that begins with its key (agentctl story "${(workable[0] ?? queued[0]!).key}: <title>"), and mark it done when it's done: it leaves the queue, and the lead fills its place. ` +
    `If none of them can be worked now, say why in the run's Run: line and take the next task the loop owns.`
  );
}

/** A loop of the lead's project, with its queue as tasks, for the lead's run. */
export interface LeadQueueRow {
  name: string;
  title?: string | null;
  paused: boolean;
  queued: readonly QueuedTask[];
}

/**
 * What the lead's run is told about the other loops' queues: the rule to fill them by, how, and
 * each loop's queue with the places left.
 */
export function leadQueuesNote(project: string, rows: readonly LeadQueueRow[]): string {
  const max = LIMITS.loopQueue;
  const game = JSON.stringify(project);
  const lines = rows.map((r) => {
    const name = r.title && r.title !== r.name ? `${r.name} (the person calls it "${r.title}")` : r.name;
    if (r.paused) return `  ${name}: paused, leave it${r.queued.length ? ` (${r.queued.map((t) => t.key).join(', ')})` : ''}`;
    const open = max - r.queued.length;
    const what = r.queued.map((t) => `${t.key}${t.status === 'doing' ? ' in progress' : t.status === 'blocked' ? ' blocked' : ''}`).join(', ');
    return `  ${name}: ${open <= 0 ? 'full' : r.queued.length ? `${open} to fill` : `empty, ${max} to fill`}${what ? ` (${what})` : ''}`;
  });
  return (
    `Queues: keep each loop's queue at ${max} of the tasks it owns, in the order to do them: its tasks in progress first, then by priority (Extra high, High, Medium, Low). ` +
    `Set one with agentctl loop queue "<loop>" <key> <key> <key> --game ${game}: it replaces what's queued, a task with no owner becomes the loop's, and a task leaves the queue it was in. ` +
    `A loop with nothing it owns to queue needs tasks given to it. agentctl loop list --game ${game} shows the tasks each could take next. Now:\n${lines.join('\n')}`
  );
}

/** "7 new, 10 in progress, 1 blocked", or "none". */
export function formatQueue(q: TaskQueue): string {
  const parts = [q.new ? `${q.new} new` : '', q.doing ? `${q.doing} in progress` : '', q.blocked ? `${q.blocked} blocked` : ''].filter(Boolean);
  return parts.length ? parts.join(', ') : 'none';
}

/**
 * The requests on the Feedback tab a loop waits on the person for: still open, and the loop's:
 * tagged with it, or, asked before requests kept their loop (untagged), asked by one of its
 * sessions or their sub-agents. Oldest first.
 */
export function loopAsks<F extends { status: string; agentId: string; createdAt: string; loop?: { id: string } | null }>(
  loop: { id: string; agentId: string; runs: readonly { agentId: string }[] },
  list: readonly F[],
): F[] {
  const sessions = new Set([loop.agentId, ...loop.runs.map((r) => r.agentId)]);
  const ofSession = (agentId: string) => sessions.has(agentId) || sessions.has(agentId.slice(0, agentId.lastIndexOf('/')));
  return list
    .filter((f) => f.status === 'open' && (f.loop ? f.loop.id === loop.id : f.loop === undefined && ofSession(f.agentId)))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Words that make a result real work even when it also filed a task ("T-2005: filed, coded in the tree"). */
const WORK_DONE = /\b(done|fixed|fix|landed|landing|coded|committed|proving|proved|closed|shipped|released|built)\b/i;

/**
 * A loop result whose point is a task filed (put on the board for later), not work finished:
 * "T-2116 filed: ...", "Task filed: ...", "Clunk: filed the ...", "Boss 2036: filed from Feedback ...".
 * Only the first part counts (before a ";"), and a status that also says work was done stays work.
 */
export function isFiledResult(title: string): boolean {
  const head = title.split(';')[0]!;
  const m = /^[^:(]{0,24}?\bfiled\b|^[^:(]{0,24}:\s*filed\b/i.exec(head);
  if (!m) return false;
  // The status clause: up to the next ":" or "(" after "filed", where the task's own words start.
  const rest = head.slice(m[0].length);
  const status = m[0] + rest.slice(0, rest.search(/[:(]|$/));
  return !WORK_DONE.test(status);
}

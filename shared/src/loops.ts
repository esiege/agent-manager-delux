// Loop cadences as people write and read them: "5m", "1h", "1h30m", "1d".

import { LOOP_MAX_SECONDS, LOOP_MIN_SECONDS } from './contract';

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
 * each also counts the tasks it finished since then.
 */
export function loopQueues(
  loops: readonly { name: string; title?: string | null }[],
  tasks: readonly { status: string; loop?: string | null; doneAt?: string | null }[],
  doneSince?: number,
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
    q[status] += 1;
  }
  return { byLoop, unowned, strays };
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

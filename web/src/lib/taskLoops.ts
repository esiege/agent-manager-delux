// Which loop closed each task, and what each loop did over a period: tasks closed (by bucket, too),
// what it has in progress, its run time and tokens. For the Tasks tab's Metrics view.
//
// Who closed a task, in order:
// 1. The loop it names: set when a loop's run moved it or reported a commit for it, or from its file
//    ("Loop: boss"). "boss" is the Boss loop: names match without " loop" and in any case.
// 2. The loop whose reported work is the task's commit.
// 3. Finished by an import (its file got to done): the one loop of the project that had a run going
//    then, if just one did; else "From the files".
// 4. The session that finished it: its loop, if it had a run going then (not for a task from a file,
//    whose session may only have imported it); else the session.
// 5. The person.

import { doneDateUnknown, loopWords, taskKeysIn, taskWeight, totalTokens, wholeRunUsage, type LoopView, type TaskMeasure, type TaskSummary } from '@agent-manager-delux/shared';
import { bucketFor, bucketKey, bucketMs, bucketStart, nextBucket, periodStart, type TaskBucket } from './taskMetrics';

/** Who closed a task: a loop of the project (by id), or someone or something else, by name. */
export type Closer = { kind: 'loop'; loop: LoopView } | { kind: 'other'; key: string; name: string };

const DAY = 86_400_000;
/** A run counts as going until a little after it ended: its last commit can land just after. */
const RUN_GRACE_MS = 5 * 60_000;
/** Loops get a color each, in the order of the most tasks closed ever; the rest are Other. */
export const LOOP_COLORS = 7;
export const OTHER = 'other';
export const FILES = 'files';

const fold = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
export { loopWords };

export const loopName = (l: Pick<LoopView, 'name' | 'title'>) => l.title?.trim() || l.name;

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const v = Date.parse(iso);
  return Number.isNaN(v) ? null : v;
};

export interface LoopIndex {
  loops: LoopView[];
  byName: Map<string, LoopView>;
  bySha: Map<string, LoopView>;
}

/** The loops, findable by project and name (or title), and by the commits of the work they reported. */
export function loopIndex(loops: readonly LoopView[]): LoopIndex {
  const byName = new Map<string, LoopView>();
  const bySha = new Map<string, LoopView>();
  for (const l of loops) {
    for (const name of [l.name, l.title]) if (name) byName.set(`${fold(l.project)}\n${loopWords(name)}`, l);
    for (const r of l.results) {
      const sha = /\/commits?\/([0-9a-f]{7,64})/i.exec(r.commitUrl ?? '')?.[1];
      if (sha) bySha.set(sha.slice(0, 7).toLowerCase(), l);
    }
  }
  return { loops: [...loops], byName, bySha };
}

/** The project's loops that had a run going at `at` (by this session, if given). */
function runningAt(idx: LoopIndex, project: string, at: number, now: number, agentId?: string): LoopView[] {
  return idx.loops.filter(
    (l) =>
      fold(l.project) === fold(project) &&
      l.runs.some((r) => {
        if (agentId && r.agentId !== agentId) return false;
        const from = Date.parse(r.startedAt);
        const to = r.endedAt ? Date.parse(r.endedAt) + RUN_GRACE_MS : now;
        return from <= at && at <= to;
      }),
  );
}

/** The loop a task names, if the project has it. */
function namedLoop(idx: LoopIndex, t: Pick<TaskSummary, 'project' | 'loop'>): LoopView | null {
  return t.loop ? (idx.byName.get(`${fold(t.project)}\n${loopWords(t.loop)}`) ?? null) : null;
}

/** Who closed a finished task (see the top). */
export function closerOf(t: TaskSummary, idx: LoopIndex, now: number): Closer {
  const named = namedLoop(idx, t);
  if (named) return { kind: 'loop', loop: named };
  if (t.loop) return { kind: 'other', key: `loop:${loopWords(t.loop)}`, name: t.loop };
  const byCommit = t.commit ? idx.bySha.get(t.commit.slice(0, 7).toLowerCase()) : undefined;
  if (byCommit && fold(byCommit.project) === fold(t.project)) return { kind: 'loop', loop: byCommit };
  const at = ms(t.doneAt);
  if (t.importedDone !== undefined) {
    // Its file got to done: who moved it isn't on the task.
    const going = at !== null && !t.importedDone ? runningAt(idx, t.project, at, now) : [];
    return going.length === 1 ? { kind: 'loop', loop: going[0]! } : { kind: 'other', key: FILES, name: 'From the files' };
  }
  if (t.agentId) {
    const own = at !== null && !t.source ? runningAt(idx, t.project, at, now, t.agentId) : [];
    if (own.length === 1) return { kind: 'loop', loop: own[0]! };
    return { kind: 'other', key: `agent:${t.agentId}`, name: t.agentName ?? 'A session' };
  }
  return { kind: 'other', key: 'you', name: 'You' };
}

/**
 * The loop working on an open task: the one it names, else its session's loop with a run going now
 * (not for a task from a file: its session may only have imported it).
 */
export function workerOf(t: TaskSummary, idx: LoopIndex, now: number): LoopView | null {
  const named = namedLoop(idx, t);
  if (named) return named;
  if (!t.agentId || t.source) return null;
  const own = runningAt(idx, t.project, now, now, t.agentId);
  return own.length === 1 ? own[0]! : null;
}

/** A loop that worked on a task, and its latest finished work that names the task (if it's still listed on the loop). */
export interface TaskWorker {
  loop: LoopView;
  work: { at: string; title: string } | null;
}

/**
 * The loops that worked on a task, for its page, the main one first: the loop that closed it
 * (closerOf) once it's finished, else the loop working on it (workerOf); then the loop whose session
 * last changed it (not for a task from a file: that session may only have imported it); then any
 * other loop of the project whose finished work names it.
 */
export function taskWorkers(t: TaskSummary, idx: LoopIndex, now: number): TaskWorker[] {
  const found = new Map<string, TaskWorker>();
  const workOf = (l: LoopView) => {
    const r = l.results.find((x) => taskKeysIn(x.title).includes(t.key));
    return r ? { at: r.at, title: r.title } : null;
  };
  const add = (l: LoopView | null | undefined) => {
    if (l && !found.has(l.id)) found.set(l.id, { loop: l, work: workOf(l) });
  };
  if (t.status === 'done' || t.status === 'dropped') {
    const c = closerOf(t, idx, now);
    if (c.kind === 'loop') add(c.loop);
  } else add(workerOf(t, idx, now));
  const ours = idx.loops.filter((l) => fold(l.project) === fold(t.project));
  if (t.agentId && !t.source) add(ours.find((l) => l.agentId === t.agentId));
  for (const l of ours) if (workOf(l)) add(l);
  return [...found.values()];
}

export interface LoopRow {
  loop: LoopView;
  /** What it closed in the period (points or tasks, as measured), and how many tasks that was. */
  closed: number;
  closedTasks: number;
  /** Tasks it closed ever (of the tasks listed): its color goes by this. */
  closedEver: number;
  /** Open tasks it's on now. */
  doing: number;
  lastClosed: number | null;
  runs: number;
  runSeconds: number;
  /** Tokens its runs used in the period; null when none of its days in it counted them. */
  tokens: number | null;
  /** Some of its days in the period are from before tokens were counted by day. */
  tokensPartial: boolean;
}

export interface LoopSeries {
  /** A loop's id, or OTHER. */
  key: string;
  label: string;
  color: string;
}

export interface LoopBucket {
  key: string;
  from: number;
  /** Tasks closed in it, by series key. */
  counts: Record<string, number>;
}

export interface TaskLoopMetrics {
  /** The loops that closed or are on something, or ran, in the period: the most closed first. */
  rows: LoopRow[];
  /** Points or tasks, as measured. */
  measure: TaskMeasure;
  /** Closed in the period by no loop (the files, sessions, the person), by who. */
  others: { key: string; name: string; closed: number }[];
  closedByLoops: number;
  closedByOthers: number;
  /** The chart's bucket, the Metrics view's for the period: 1, 5 or 15 minutes, hours up to 2 days, then days or weeks. */
  unit: TaskBucket;
  series: LoopSeries[];
  buckets: LoopBucket[];
  /** Each finished task's closer, by task id, for the tables. */
  closers: Map<string, Closer>;
}

/** A chart bucket as its axis labels it: "14:05", "14:00", "Dec 4 14:00", "Dec 4", "Wk of Dec 1". */
export function loopBucketLabel(from: number, unit: TaskBucket, days: number): string {
  const d = new Date(from);
  const date = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  if (bucketMs(unit)) {
    const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    return days <= 1 ? time : `${date} ${time}`;
  }
  return unit === 'week' ? `Wk of ${date}` : date;
}

/**
 * A loop's runs, run time and tokens over a period under a day, from its kept runs: each run's time
 * inside the period, and its tokens in that share. Null when the kept runs don't reach back to the
 * period's start, for the days to say instead.
 */
function runsEffort(loop: LoopView, since: number, now: number): Pick<LoopRow, 'runs' | 'runSeconds' | 'tokens' | 'tokensPartial'> | null {
  const oldest = loop.runs.at(-1);
  const all = loop.runs.length >= loop.runCount;
  if (!all && !(oldest && Date.parse(oldest.startedAt) <= since)) return null;
  let runs = 0;
  let runSeconds = 0;
  let tokens = 0;
  for (const r of loop.runs) {
    const start = Date.parse(r.startedAt);
    // Only the latest run can be going now; an older one never ended counts no time.
    const end = r.endedAt ? Date.parse(r.endedAt) : r === loop.runs[0] ? now : start;
    if (Number.isNaN(start) || end < since || start > now) continue;
    const inside = Math.max(0, Math.min(end, now) - Math.max(start, since));
    if (start >= since) runs++;
    runSeconds += inside / 1000;
    const used = wholeRunUsage(r).reduce((sum, u) => sum + totalTokens(u), 0);
    tokens += end > start ? used * (inside / (end - start)) : start >= since ? used : 0;
  }
  return { runs, runSeconds, tokens: Math.round(tokens), tokensPartial: false };
}

/**
 * One loop's runs, run time and tokens over the period, the run going now counted up to now. For a
 * period under a day (`short`), from its kept runs when they reach back that far (runsEffort). Else
 * from its days, which are UTC days: one the period starts in counts for its share of the part of
 * that day gone by.
 */
function effort(loop: LoopView, since: number, now: number, short: boolean): Pick<LoopRow, 'runs' | 'runSeconds' | 'tokens' | 'tokensPartial'> {
  if (short) {
    const fromRuns = runsEffort(loop, since, now);
    if (fromRuns) return fromRuns;
  }
  let runs = 0;
  let runSeconds = 0;
  let tokens = 0;
  let counted = 0;
  let uncounted = 0;
  for (const [day, d] of Object.entries(loop.days ?? {})) {
    const start = Date.parse(`${day}T00:00:00Z`);
    const gone = Math.min(DAY, now - start);
    const share = gone <= 0 ? 0 : Math.min(1, Math.max(0, (start + gone - since) / gone));
    if (share <= 0) continue;
    runs += d.runs * share;
    runSeconds += d.runSeconds * share;
    if (d.tokens !== undefined) {
      // Its runs' requests, and what's counted after them: its session between runs, late sub-agents.
      tokens += (d.tokens + (d.afterTokens ?? 0)) * share;
      counted++;
    } else if (d.runs > 0) uncounted++;
  }
  runs = Math.round(runs);
  const open = loop.runs[0] && !loop.runs[0].endedAt ? loop.runs[0] : null;
  if (open) runSeconds += Math.max(0, (now - Math.max(since, Date.parse(open.startedAt))) / 1000);
  return { runs, runSeconds, tokens: counted ? tokens : null, tokensPartial: counted > 0 && uncounted > 0 };
}

/**
 * What each loop of these tasks' projects did over the last `days` days (today included): see the
 * top. `loops` may hold other projects' loops too; only those of the tasks' projects count.
 */
export function taskLoopMetrics(tasks: readonly TaskSummary[], loops: readonly LoopView[], days: number, now: number, measure: TaskMeasure = 'points'): TaskLoopMetrics {
  const projects = new Set(tasks.map((t) => fold(t.project)));
  const idx = loopIndex(loops.filter((l) => projects.has(fold(l.project))));
  const since = periodStart(days, now);
  const inPeriod = (t: number) => t >= since && t <= now;

  const rows = new Map<string, LoopRow>(
    idx.loops.map((l) => [l.id, { loop: l, closed: 0, closedTasks: 0, closedEver: 0, doing: 0, lastClosed: null, ...effort(l, since, now, days < 1) }]),
  );
  const others = new Map<string, { key: string; name: string; closed: number }>();
  const closers = new Map<string, Closer>();
  const closedIn: { at: number; closer: Closer; w: number }[] = [];

  for (const t of tasks) {
    if (t.status === 'done') {
      const closer = closerOf(t, idx, now);
      closers.set(t.id, closer);
      const at = doneDateUnknown(t) ? null : ms(t.doneAt);
      const row = closer.kind === 'loop' ? rows.get(closer.loop.id)! : null;
      if (row) row.closedEver++;
      if (at === null || !inPeriod(at)) continue;
      const w = taskWeight(t, measure);
      closedIn.push({ at, closer, w });
      if (row) {
        row.closed += w;
        row.closedTasks++;
        row.lastClosed = Math.max(row.lastClosed ?? 0, at);
      } else if (closer.kind === 'other') {
        const o = others.get(closer.key) ?? { key: closer.key, name: closer.name, closed: 0 };
        o.closed += w;
        others.set(closer.key, o);
      }
    } else if (t.status === 'doing' || t.status === 'blocked') {
      const worker = workerOf(t, idx, now);
      if (worker) rows.get(worker.id)!.doing++;
    }
  }

  const shown = [...rows.values()]
    .filter((r) => r.closedTasks || r.doing || r.runSeconds > 0)
    .sort((a, b) => b.closed - a.closed || b.doing - a.doing || b.runSeconds - a.runSeconds || loopName(a.loop).localeCompare(loopName(b.loop)));

  const colored = coloredRows([...rows.values()]);
  const seriesOf = new Map(colored.map((r, i) => [r.loop.id, { key: r.loop.id, label: loopName(r.loop), color: `var(--am-loop-${i + 1})` }]));
  const keyOf = (c: Closer) => (c.kind === 'loop' && seriesOf.has(c.loop.id) ? c.loop.id : OTHER);

  const unit: TaskBucket = bucketFor(days);
  const buckets: LoopBucket[] = [];
  for (let from = bucketStart(since, unit); from <= now; from = nextBucket(from, unit)) buckets.push({ key: bucketKey(from, unit), from, counts: {} });
  let i = 0;
  for (const c of closedIn.sort((a, b) => a.at - b.at)) {
    while (i + 1 < buckets.length && buckets[i + 1]!.from <= c.at) i++;
    const b = buckets[i];
    if (!b) continue;
    const key = keyOf(c.closer);
    b.counts[key] = (b.counts[key] ?? 0) + c.w;
  }
  const used = new Set(buckets.flatMap((b) => Object.keys(b.counts)));
  const series = [...seriesOf.values()].filter((s) => used.has(s.key));
  if (used.has(OTHER)) series.push({ key: OTHER, label: 'Other', color: 'var(--am-series-other)' });

  const otherRows = [...others.values()].sort((a, b) => b.closed - a.closed || a.name.localeCompare(b.name));
  return {
    measure,
    rows: shown,
    others: otherRows,
    closedByLoops: shown.reduce((s, r) => s + r.closed, 0),
    closedByOthers: otherRows.reduce((s, o) => s + o.closed, 0),
    unit,
    series,
    buckets,
    closers,
  };
}

/** Colors follow the loop, not this period's ranking: the most tasks closed ever, then the oldest. */
function coloredRows<R extends { loop: LoopView; closedEver: number }>(rows: R[]): R[] {
  return rows
    .filter((r) => r.closedEver > 0)
    .sort((a, b) => b.closedEver - a.closedEver || a.loop.createdAt.localeCompare(b.loop.createdAt))
    .slice(0, LOOP_COLORS);
}

/**
 * The chart's series a finished task is in, as taskLoopMetrics draws it over the same tasks: its
 * loop's id when the loop has a color of its own, else OTHER. Null for a task not done. The board
 * uses it to show one segment of the chart.
 */
export function closedSeriesOf(tasks: readonly TaskSummary[], loops: readonly LoopView[], now: number): (t: TaskSummary) => string | null {
  const projects = new Set(tasks.map((t) => fold(t.project)));
  const idx = loopIndex(loops.filter((l) => projects.has(fold(l.project))));
  const closers = new Map<string, Closer>();
  const ever = new Map(idx.loops.map((l) => [l.id, { loop: l, closedEver: 0 }]));
  for (const t of tasks) {
    if (t.status !== 'done') continue;
    const c = closerOf(t, idx, now);
    closers.set(t.id, c);
    if (c.kind === 'loop') ever.get(c.loop.id)!.closedEver++;
  }
  const colored = new Set(coloredRows([...ever.values()]).map((r) => r.loop.id));
  return (t) => {
    const c = closers.get(t.id);
    return !c ? null : c.kind === 'loop' && colored.has(c.loop.id) ? c.loop.id : OTHER;
  };
}

/** Who closed a task, in words, for the tables. */
export const closerName = (c: Closer | undefined): string => (!c ? '–' : c.kind === 'loop' ? loopName(c.loop) : c.name);

// The Tasks tab's Metrics view: what got done and when, how the backlog moved, and what it's about.
// All of it comes from the task list (no bodies or histories): when each task was added, last
// started and finished. A task imported already done has no finish date (doneDateUnknown): it counts
// as done from when it arrived, but not in what got done when.

import { WORK_TYPE_INFO, doneDateUnknown, workType, type TaskSummary, type WorkGroup, type WorkType } from '@agent-manager-delux/shared';

export const TASK_PERIODS = [
  { value: '1', label: '24 h', text: '24 hours' },
  { value: '7', label: '7 days', text: '7 days' },
  { value: '30', label: '30 days', text: '30 days' },
  { value: '90', label: '90 days', text: '90 days' },
  { value: '365', label: '1 year', text: 'year' },
] as const;
export const DEFAULT_TASK_PERIOD = '30';

/** A day shows each hour; up to a month, each day; longer, each week (from Monday). */
export type TaskBucket = 'hour' | 'day' | 'week';
export const bucketFor = (days: number): TaskBucket => (days <= 1 ? 'hour' : days <= 31 ? 'day' : 'week');

const HOUR = 3_600_000;

function startOfHour(ms: number): number {
  const d = new Date(ms);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}

/** Where a period of `days` days starts: local midnight `days - 1` days ago, or for one day, the last 24 hours. */
export function periodStart(days: number, now: number): number {
  return days <= 1 ? startOfHour(now - 23 * HOUR) : addDays(startOfDay(now), -(days - 1));
}

/** The next bucket's start: an hour, a day or a week (by the calendar, so a daylight-saving change doesn't move midnight). */
export const nextBucket = (ms: number, bucket: TaskBucket): number => (bucket === 'hour' ? ms + HOUR : addDays(ms, bucket === 'day' ? 1 : 7));

/** The start of the bucket a time falls in. */
export const bucketStart = (ms: number, bucket: TaskBucket): number => (bucket === 'hour' ? startOfHour(ms) : bucket === 'day' ? startOfDay(ms) : startOfWeek(ms));

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Days later by the calendar, so a daylight-saving change doesn't move midnight. */
function addDays(ms: number, n: number): number {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

function startOfWeek(ms: number): number {
  const d = new Date(startOfDay(ms));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

const localDay = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** A bucket's key: its day as YYYY-MM-DD, with the hour ("2026-12-04T14") for hours. */
export const bucketKey = (ms: number, bucket: TaskBucket) => (bucket === 'hour' ? `${localDay(ms)}T${String(new Date(ms).getHours()).padStart(2, '0')}` : localDay(ms));

const at = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A task's times, worked out once. */
interface Timed {
  task: TaskSummary;
  created: number;
  /** When it last went to In progress; null for one that's New now (moved back, or never started). */
  started: number | null;
  /** When it went to Done or Dropped, for one that is now. */
  finished: number | null;
  /** Done or Dropped with no date for it: its finish is when it was imported. */
  undated: boolean;
}

function timed(t: TaskSummary): Timed {
  const finished = t.status === 'done' || t.status === 'dropped' ? at(t.doneAt) : null;
  const created = at(t.createdAt) ?? finished ?? 0;
  return {
    task: t,
    created: finished !== null ? Math.min(created, finished) : created,
    started: t.status === 'new' ? null : at(t.startedAt),
    finished,
    undated: doneDateUnknown(t),
  };
}

/** Done with a date to go by: what "got done" counts. */
const doneWithDate = (t: Timed) => t.task.status === 'done' && !t.undated && t.finished !== null;

export interface PeriodRow {
  /** The day, or the Monday its week starts, as YYYY-MM-DD; for hours, "YYYY-MM-DDTHH". */
  key: string;
  from: number;
  to: number;
  added: number;
  done: number;
}

/** The backlog at the end of a day or week: Done, In progress (blocked ones too) and New. */
export interface FlowRow {
  key: string;
  at: number;
  done: number;
  doing: number;
  waiting: number;
}

/** Tasks by state: one kind of work, topic, group or project. */
export interface StateCounts {
  done: number;
  doing: number;
  blocked: number;
  waiting: number;
  /** Done in the period, with a date. */
  doneInPeriod: number;
}

export interface KindRow extends StateCounts {
  type: WorkType;
  label: string;
  group: WorkGroup;
  /** How many were sorted by their title's words, no kind given. */
  guessed: number;
}

export interface NamedRow extends StateCounts {
  name: string;
}

export interface TopicRow extends NamedRow {
  /** The word's singular, which the topic filter goes by (hasTopic). */
  stem: string;
}

export interface SpanBin {
  label: string;
  /** Up to this many hours (the last one has no end). */
  upTo: number;
  count: number;
}

export interface AgeBin {
  label: string;
  upTo: number;
  waiting: number;
  doing: number;
  blocked: number;
}

export interface TaskMetrics {
  days: number;
  bucket: TaskBucket;
  /** The period's start (local midnight) and now. */
  since: number;
  now: number;
  totals: {
    done: number;
    /** Done in the period before, as long. */
    donePrev: number;
    added: number;
    dropped: number;
    started: number;
    waiting: number;
    doing: number;
    blocked: number;
    /** Done, ever, and everything not dropped. */
    allDone: number;
    counted: number;
    /** Done or dropped with no date for when (imported already done). */
    undated: number;
    /** Median hours from added to done, and from last started to done, of what got done in the period. */
    leadHours: number | null;
    cycleHours: number | null;
    /** How many of those had a start to measure from. */
    cycleCount: number;
  };
  periods: PeriodRow[];
  flow: FlowRow[];
  kinds: KindRow[];
  topics: TopicRow[];
  groups: NamedRow[];
  projects: NamedRow[];
  /** Time from added to done of what got done in the period. */
  spans: SpanBin[];
  /** Open tasks by how long ago they were added. */
  ages: AgeBin[];
  /** Done in the period, the latest first. */
  recent: TaskSummary[];
}

const SPANS: [string, number][] = [
  ['< 1 h', 1],
  ['1–8 h', 8],
  ['8–24 h', 24],
  ['1–3 d', 72],
  ['3–7 d', 168],
  ['1–4 wk', 672],
  ['> 4 wk', Infinity],
];

const AGES: [string, number][] = [
  ['Under a day', 24],
  ['1–7 days', 168],
  ['1–4 weeks', 672],
  ['1–3 months', 2160],
  ['Longer', Infinity],
];

const emptyCounts = (): StateCounts => ({ done: 0, doing: 0, blocked: 0, waiting: 0, doneInPeriod: 0 });

/** Adds a task to its row's counts; dropped ones aren't counted. */
function count(row: StateCounts, t: Timed, inPeriod: (ms: number) => boolean) {
  const s = t.task.status;
  if (s === 'dropped') return;
  if (s === 'done') row.done++;
  else if (s === 'doing') row.doing++;
  else if (s === 'blocked') row.blocked++;
  else row.waiting++;
  if (doneWithDate(t) && inPeriod(t.finished!)) row.doneInPeriod++;
}

export const totalOf = (r: StateCounts) => r.done + r.doing + r.blocked + r.waiting;

/** The kind of work a task is: what it says, or what its title's words suggest (else a feature). */
export function taskKind(t: Pick<TaskSummary, 'type' | 'title' | 'group'>): { type: WorkType; guessed: boolean } {
  const { type, source } = workType({ declared: t.type, kind: 'claude-code', texts: [t.title, t.group] });
  return { type, guessed: source !== 'agent' };
}

// ---- Topics ----

/** Words too common in task titles to say what one is about. */
const STOP_WORDS = new Set(
  `a about above after again against all also always an and another any are around as at away back bad be because been before being
  below better between big both but by can cannot can't could did didn't do does doesn't doing don't done down during each either
  else even ever every few first for from further get gets getting give go goes going good got had has have having he her here his
  how if in instead into is isn't it it's its itself just last least left less let lets like little lot lots made make makes making
  many may maybe me might more most much must my need needs never new next no non none nor not nothing now of off on once one only
  onto or other others our out over own per real right same see seen set sets she should show shows shown since so some something
  still such sure take than that the their them then there these they thing things this those though three through to too two under
  until up upon us use used uses using very via vs want was way ways we well were what when where whether which while who whose why
  will with within without won't work works would yet you your add adds added fix fixes fixed new now task tasks todo`.split(/\s+/),
);

/** A word's singular, so "dens" and "den", "bosses" and "boss" are one topic. */
export function topicStem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(?:ss|sh|ch|x|z)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/** The words of a title worth counting: no task numbers, keys or common words. */
export function topicWords(title: string): string[] {
  const text = title
    .replace(/^\s*(?:\[?[A-Za-z][A-Za-z0-9]{0,15}-\d+\]?|\d+)\s*[:.)\-–—]?\s*/, '')
    .toLowerCase()
    .replace(/[’`]/g, "'");
  const words = text.match(/\p{L}[\p{L}'-]*\p{L}/gu) ?? [];
  return [...new Set(words.map((w) => w.replace(/'s$/, '')).filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && !/^\d/.test(w)))];
}

/** Whether a title is about a topic: one of its words has that singular ("den" for "Ferretrike dens"). */
export const hasTopic = (title: string, stem: string): boolean => topicWords(title).some((w) => topicStem(w) === stem);

/** Topics need this many tasks to show. */
const TOPIC_MIN = 3;
const TOPICS_SHOWN = 12;

function topicsOf(list: Timed[], inPeriod: (ms: number) => boolean): TopicRow[] {
  const rows = new Map<string, { counts: StateCounts; forms: Map<string, number> }>();
  for (const t of list) {
    if (t.task.status === 'dropped') continue;
    const seen = new Set<string>();
    for (const word of topicWords(t.task.title)) {
      const stem = topicStem(word);
      if (seen.has(stem)) continue;
      seen.add(stem);
      const row = rows.get(stem) ?? { counts: emptyCounts(), forms: new Map() };
      count(row.counts, t, inPeriod);
      row.forms.set(word, (row.forms.get(word) ?? 0) + 1);
      rows.set(stem, row);
    }
  }
  return [...rows.entries()]
    .map(([stem, { counts, forms }]) => ({
      // Named by the form titles use most ("clunk", not "clunks").
      name: [...forms.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0]![0],
      stem,
      ...counts,
    }))
    .filter((r) => totalOf(r) >= TOPIC_MIN)
    .sort((a, b) => totalOf(b) - totalOf(a) || a.name.localeCompare(b.name))
    .slice(0, TOPICS_SHOWN);
}

function namedRows(list: Timed[], nameOf: (t: TaskSummary) => string | null, inPeriod: (ms: number) => boolean): NamedRow[] {
  const rows = new Map<string, NamedRow>();
  for (const t of list) {
    const name = nameOf(t.task);
    if (!name) continue;
    const key = name.trim().toLowerCase();
    const row = rows.get(key) ?? { name, ...emptyCounts() };
    count(row, t, inPeriod);
    rows.set(key, row);
  }
  return [...rows.values()].filter((r) => totalOf(r) > 0);
}

// ---- Everything ----

/** The metrics of some tasks over the last `days` days (today included), as of `now`. */
export function taskMetrics(tasks: readonly TaskSummary[], days: number, now: number): TaskMetrics {
  const bucket = bucketFor(days);
  const since = periodStart(days, now);
  const before = days <= 1 ? since - 24 * HOUR : addDays(since, -days);
  const inPeriod = (ms: number) => ms >= since && ms <= now;
  const list = tasks.map(timed);

  // ---- Totals ----
  const done = list.filter((t) => doneWithDate(t) && inPeriod(t.finished!));
  const lead = done.map((t) => (t.finished! - t.created) / HOUR);
  const withStart = done.filter((t) => t.started !== null && t.started <= t.finished!);
  const totals: TaskMetrics['totals'] = {
    done: done.length,
    donePrev: list.filter((t) => doneWithDate(t) && t.finished! >= before && t.finished! < since).length,
    added: list.filter((t) => !t.undated && inPeriod(t.created)).length,
    dropped: list.filter((t) => t.task.status === 'dropped' && !t.undated && t.finished !== null && inPeriod(t.finished)).length,
    started: list.filter((t) => t.started !== null && inPeriod(t.started)).length,
    waiting: list.filter((t) => t.task.status === 'new').length,
    doing: list.filter((t) => t.task.status === 'doing').length,
    blocked: list.filter((t) => t.task.status === 'blocked').length,
    allDone: list.filter((t) => t.task.status === 'done').length,
    counted: list.filter((t) => t.task.status !== 'dropped').length,
    undated: list.filter((t) => t.undated).length,
    leadHours: median(lead),
    cycleHours: median(withStart.map((t) => (t.finished! - t.started!) / HOUR)),
    cycleCount: withStart.length,
  };

  // ---- Over time ----
  const periods: PeriodRow[] = [];
  for (let from = bucketStart(since, bucket); from <= now; ) {
    const to = nextBucket(from, bucket);
    periods.push({ key: bucketKey(from, bucket), from, to, added: 0, done: 0 });
    from = to;
  }
  const rowOf = (ms: number) => periods.find((p) => ms >= p.from && ms < p.to);
  for (const t of list) {
    if (!t.undated && inPeriod(t.created)) {
      const row = rowOf(t.created);
      if (row) row.added++;
    }
    if (doneWithDate(t) && inPeriod(t.finished!)) {
      const row = rowOf(t.finished!);
      if (row) row.done++;
    }
  }

  // The backlog at each day's or week's end (now, for the one going on). A task imported already
  // done is done from when it arrived: its doneAt is that.
  const flow: FlowRow[] = periods.map((p) => {
    const end = Math.min(p.to - 1, now);
    const row: FlowRow = { key: p.key, at: end, done: 0, doing: 0, waiting: 0 };
    for (const t of list) {
      if (t.created > end) continue;
      if (t.finished !== null && t.finished <= end) {
        if (t.task.status === 'done') row.done++;
      } else if (t.started !== null && t.started <= end) row.doing++;
      else row.waiting++;
    }
    return row;
  });

  // ---- What it's about ----
  const kinds = new Map<WorkType, KindRow>();
  for (const t of list) {
    if (t.task.status === 'dropped') continue;
    const { type, guessed } = taskKind(t.task);
    const row = kinds.get(type) ?? { type, label: WORK_TYPE_INFO[type].label, group: WORK_TYPE_INFO[type].group, guessed: 0, ...emptyCounts() };
    count(row, t, inPeriod);
    if (guessed) row.guessed++;
    kinds.set(type, row);
  }

  const spans: SpanBin[] = SPANS.map(([label, upTo]) => ({ label, upTo, count: 0 }));
  for (const hours of lead) spans.find((b) => hours < b.upTo)!.count++;

  const ages: AgeBin[] = AGES.map(([label, upTo]) => ({ label, upTo, waiting: 0, doing: 0, blocked: 0 }));
  for (const t of list) {
    const s = t.task.status;
    if (s !== 'new' && s !== 'doing' && s !== 'blocked') continue;
    const bin = ages.find((b) => (now - t.created) / HOUR < b.upTo)!;
    if (s === 'new') bin.waiting++;
    else if (s === 'doing') bin.doing++;
    else bin.blocked++;
  }

  return {
    days,
    bucket,
    since,
    now,
    totals,
    periods,
    flow,
    kinds: [...kinds.values()].sort((a, b) => totalOf(b) - totalOf(a) || a.label.localeCompare(b.label)),
    topics: topicsOf(list, inPeriod),
    groups: namedRows(list, (t) => t.group, inPeriod).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
    projects: namedRows(list, (t) => t.project, inPeriod).sort((a, b) => totalOf(b) - totalOf(a) || a.name.localeCompare(b.name)),
    spans,
    ages,
    recent: done.sort((a, b) => b.finished! - a.finished!).map((t) => t.task),
  };
}

/** How long a task took, from added (or started) to done, in words: "40 min", "5.5 h", "3 days", "6 weeks". */
export function formatSpan(hours: number | null): string {
  if (hours === null) return '–';
  if (hours * 60 < 0.5) return '<1 min';
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 24) return `${hours < 10 ? hours.toFixed(1) : Math.round(hours)} h`;
  const d = hours / 24;
  if (d < 14) return `${d < 10 ? d.toFixed(1) : Math.round(d)} days`;
  return `${Math.round(d / 7)} weeks`;
}

/** A task's time from added to done, in hours. */
export const leadHoursOf = (t: Pick<TaskSummary, 'createdAt' | 'doneAt'>): number | null => {
  const from = at(t.createdAt);
  const to = at(t.doneAt);
  return from === null || to === null ? null : Math.max(0, (to - from) / HOUR);
};

/** How long a finished task waited in New: from added to started, in hours. Null when it was never started here. */
export const waitHoursOf = (t: Pick<TaskSummary, 'createdAt' | 'startedAt' | 'doneAt'>): number | null => {
  const from = at(t.createdAt);
  const to = at(t.startedAt);
  const done = at(t.doneAt);
  if (from === null || to === null || (done !== null && to > done)) return null;
  return Math.max(0, (to - from) / HOUR);
};

/** How long a finished task was In progress, by the clock: from started (the last time) to done, in hours. */
export const inProgressHoursOf = (t: Pick<TaskSummary, 'startedAt' | 'doneAt'>): number | null => {
  const from = at(t.startedAt);
  const to = at(t.doneAt);
  return from === null || to === null || from > to ? null : (to - from) / HOUR;
};

/** An hour, day or week as charts label it: "14:00", "Dec 4", or "Wk of Nov 30". */
export function periodLabel(key: string, bucket: TaskBucket): string {
  const [date = '', hour] = key.split('T');
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  if (bucket === 'hour') return new Date(y, m - 1, d, Number(hour ?? 0)).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const text = new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return bucket === 'week' ? `Wk of ${text}` : text;
}

// The Tasks tab's Metrics view: what got done and when, how the backlog moved, and what it's about.
// All of it comes from the task list (no bodies or histories): when each task was added, last
// started and finished. A task imported already done has no finish date (doneDateUnknown): it counts
// as done from when it arrived, but not in what got done when.
// Everything is counted in effort points by default (a task with none yet counts 0), or in tasks.

import { WORK_TYPE_INFO, doneDateUnknown, taskWeight, workType, type TaskMeasure, type TaskSummary, type WorkGroup, type WorkType } from '@agent-manager-delux/shared';

/** A period the Metrics view looks back over: `days` may be a part of one (an hour is 1/24). */
export interface TaskPeriod {
  /** In the URL: a preset's ("15m", "1h", "30"), or a custom one's length ("45m", "6h", "3d"). */
  value: string;
  label: string;
  /** After "in the last": "hour", "45 minutes". */
  text: string;
  days: number;
}

export const TASK_PERIODS: readonly TaskPeriod[] = [
  { value: '15m', label: '15 min', text: '15 minutes', days: 15 / 1440 },
  { value: '1h', label: '1 h', text: 'hour', days: 1 / 24 },
  { value: '1', label: '24 h', text: '24 hours', days: 1 },
  { value: '7', label: '7 days', text: '7 days', days: 7 },
  { value: '30', label: '30 days', text: '30 days', days: 30 },
  { value: '90', label: '90 days', text: '90 days', days: 90 },
  { value: '365', label: '1 year', text: 'year', days: 365 },
];
export const DEFAULT_TASK_PERIOD = '30';

/** A custom period's units, and how long it may be: 5 minutes to a year. */
export type PeriodUnit = 'm' | 'h' | 'd';
export const PERIOD_UNITS: { value: PeriodUnit; label: string }[] = [
  { value: 'm', label: 'minutes' },
  { value: 'h', label: 'hours' },
  { value: 'd', label: 'days' },
];
const UNIT_DAYS: Record<PeriodUnit, number> = { m: 1 / 1440, h: 1 / 24, d: 1 };
const UNIT_WORD: Record<PeriodUnit, [string, string]> = { m: ['minute', 'minutes'], h: ['hour', 'hours'], d: ['day', 'days'] };
const UNIT_SHORT: Record<PeriodUnit, string> = { m: 'min', h: 'h', d: 'days' };
export const PERIOD_MIN_DAYS = 5 / 1440;
export const PERIOD_MAX_DAYS = 365;

/** A custom period of `amount` units, or null when it's under 5 minutes or over a year. */
export function customPeriod(amount: number, unit: PeriodUnit): TaskPeriod | null {
  const days = amount * UNIT_DAYS[unit];
  if (!Number.isInteger(amount) || amount < 1 || days < PERIOD_MIN_DAYS - 1e-9 || days > PERIOD_MAX_DAYS) return null;
  const [one, many] = UNIT_WORD[unit];
  return { value: `${amount}${unit}`, label: unit === 'd' && amount === 1 ? '1 day' : `${amount} ${UNIT_SHORT[unit]}`, text: amount === 1 ? one : `${amount} ${many}`, days };
}

/** The period a URL names: a preset, or a custom length ("45m", "6h", "3d"); null for anything else. A custom one a preset has is that preset. */
export function parsePeriod(value: string | null): TaskPeriod | null {
  if (!value) return null;
  const preset = TASK_PERIODS.find((p) => p.value === value);
  if (preset) return preset;
  const match = /^(\d{1,6})([mhd])$/.exec(value);
  const custom = match ? customPeriod(Number(match[1]), match[2] as PeriodUnit) : null;
  return custom ? (TASK_PERIODS.find((p) => Math.abs(p.days - custom.days) < 1e-9) ?? custom) : null;
}

/** A custom period's amount and unit, to edit it: the biggest unit it's a whole number of. */
export function periodParts(p: TaskPeriod): { amount: number; unit: PeriodUnit } {
  const minutes = Math.round(p.days * 1440);
  return minutes % 1440 === 0 ? { amount: minutes / 1440, unit: 'd' } : minutes % 60 === 0 ? { amount: minutes / 60, unit: 'h' } : { amount: minutes, unit: 'm' };
}

/**
 * 15 minutes or less shows each minute; up to an hour, each 5; up to 6 hours, each 15; up to 2 days,
 * each hour; up to a month, each day; longer, each week (from Monday).
 */
export type TaskBucket = 'min1' | 'min5' | 'min15' | 'hour' | 'day' | 'week';
export const bucketFor = (days: number): TaskBucket => (days <= 15 / 1440 ? 'min1' : days <= 1 / 24 ? 'min5' : days <= 0.25 ? 'min15' : days <= 2 ? 'hour' : days <= 31 ? 'day' : 'week');

/** A bucket in words, after "per" or "each": "5 minutes", "hour". */
export const BUCKET_TEXT: Record<TaskBucket, string> = { min1: 'minute', min5: '5 minutes', min15: '15 minutes', hour: 'hour', day: 'day', week: 'week' };

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** Buckets of a fixed length; days and weeks go by the calendar. */
const FIXED: Partial<Record<TaskBucket, number>> = { min1: MINUTE, min5: 5 * MINUTE, min15: 15 * MINUTE, hour: HOUR };
/** The length of a bucket in fixed time, or null for days and weeks. */
export const bucketMs = (bucket: TaskBucket): number | null => FIXED[bucket] ?? null;

/** The start of the minutes bucket (or hour) a time falls in, by the local clock. */
function startOfFixed(ms: number, size: number): number {
  const d = new Date(ms);
  const minutes = size / MINUTE;
  d.setMinutes(minutes >= 60 ? 0 : Math.floor(d.getMinutes() / minutes) * minutes, 0, 0);
  return d.getTime();
}

/**
 * Where a period of `days` days starts: for one shown by minutes or hours, the start of the bucket
 * that has it last that long ("the last 24 hours" starts on the hour, 23 hours ago); else local
 * midnight `days - 1` days ago.
 */
export function periodStart(days: number, now: number): number {
  const size = bucketMs(bucketFor(days));
  return size ? startOfFixed(now - days * DAY + size, size) : addDays(startOfDay(now), -(Math.ceil(days) - 1));
}

/** The next bucket's start: minutes or an hour later, or a day or a week (by the calendar, so a daylight-saving change doesn't move midnight). */
export const nextBucket = (ms: number, bucket: TaskBucket): number => {
  const size = bucketMs(bucket);
  return size ? ms + size : addDays(ms, bucket === 'day' ? 1 : 7);
};

/** The start of the bucket a time falls in. */
export const bucketStart = (ms: number, bucket: TaskBucket): number => {
  const size = bucketMs(bucket);
  return size ? startOfFixed(ms, size) : bucket === 'day' ? startOfDay(ms) : startOfWeek(ms);
};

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

const pad2 = (n: number) => String(n).padStart(2, '0');

/** A bucket's key: its day as YYYY-MM-DD, with the hour ("2026-12-04T14") for hours, and the minute ("2026-12-04T14:05") for minutes. */
export const bucketKey = (ms: number, bucket: TaskBucket) => {
  if (bucket === 'day' || bucket === 'week') return localDay(ms);
  const d = new Date(ms);
  return `${localDay(ms)}T${pad2(d.getHours())}${bucket === 'hour' ? '' : `:${pad2(d.getMinutes())}`}`;
};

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
  /** What it counts for: its points, or 1. */
  w: number;
}

function timed(t: TaskSummary, measure: TaskMeasure): Timed {
  const finished = t.status === 'done' || t.status === 'dropped' ? at(t.doneAt) : null;
  const created = at(t.createdAt) ?? finished ?? 0;
  return {
    task: t,
    created: finished !== null ? Math.min(created, finished) : created,
    started: t.status === 'new' ? null : at(t.startedAt),
    finished,
    undated: doneDateUnknown(t),
    w: taskWeight(t, measure),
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

/** Tasks by state (in points or tasks, as measured): one kind of work, topic, group or project. */
export interface StateCounts {
  done: number;
  doing: number;
  blocked: number;
  waiting: number;
  /** Done in the period, with a date. */
  doneInPeriod: number;
  /** How many tasks, whatever they weigh. */
  tasks: number;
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
  /** Points or tasks: what every number here counts. */
  measure: TaskMeasure;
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
    /** Tasks (not points) done in the period, for beside the points. */
    doneTasks: number;
    /** Tasks not dropped with no points yet (they count 0 points), and with guessed ones. */
    unestimated: number;
    guessed: number;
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

const emptyCounts = (): StateCounts => ({ done: 0, doing: 0, blocked: 0, waiting: 0, doneInPeriod: 0, tasks: 0 });

/** Adds a task to its row's counts; dropped ones aren't counted. */
function count(row: StateCounts, t: Timed, inPeriod: (ms: number) => boolean) {
  const s = t.task.status;
  if (s === 'dropped') return;
  row.tasks++;
  if (s === 'done') row.done += t.w;
  else if (s === 'doing') row.doing += t.w;
  else if (s === 'blocked') row.blocked += t.w;
  else row.waiting += t.w;
  if (doneWithDate(t) && inPeriod(t.finished!)) row.doneInPeriod += t.w;
}

const sum = (list: readonly Timed[]) => list.reduce((s, t) => s + t.w, 0);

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
    .filter((r) => r.tasks >= TOPIC_MIN)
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
  return [...rows.values()].filter((r) => r.tasks > 0);
}

// ---- Everything ----

/** The metrics of some tasks over the last `days` days (today included), as of `now`, in points or tasks. */
export function taskMetrics(tasks: readonly TaskSummary[], days: number, now: number, measure: TaskMeasure = 'points'): TaskMetrics {
  const bucket = bucketFor(days);
  const since = periodStart(days, now);
  const before = bucketMs(bucket) ? since - days * DAY : addDays(since, -Math.ceil(days));
  const inPeriod = (ms: number) => ms >= since && ms <= now;
  const list = tasks.map((t) => timed(t, measure));

  // ---- Totals ----
  const done = list.filter((t) => doneWithDate(t) && inPeriod(t.finished!));
  const lead = done.map((t) => (t.finished! - t.created) / HOUR);
  const withStart = done.filter((t) => t.started !== null && t.started <= t.finished!);
  const totals: TaskMetrics['totals'] = {
    done: sum(done),
    donePrev: sum(list.filter((t) => doneWithDate(t) && t.finished! >= before && t.finished! < since)),
    added: sum(list.filter((t) => !t.undated && inPeriod(t.created))),
    dropped: sum(list.filter((t) => t.task.status === 'dropped' && !t.undated && t.finished !== null && inPeriod(t.finished))),
    started: sum(list.filter((t) => t.started !== null && inPeriod(t.started))),
    waiting: sum(list.filter((t) => t.task.status === 'new')),
    doing: sum(list.filter((t) => t.task.status === 'doing')),
    blocked: sum(list.filter((t) => t.task.status === 'blocked')),
    allDone: sum(list.filter((t) => t.task.status === 'done')),
    counted: sum(list.filter((t) => t.task.status !== 'dropped')),
    undated: list.filter((t) => t.undated).length,
    doneTasks: done.length,
    unestimated: list.filter((t) => t.task.status !== 'dropped' && !t.task.points).length,
    guessed: list.filter((t) => t.task.status !== 'dropped' && t.task.points && t.task.pointsGuessed).length,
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
      if (row) row.added += t.w;
    }
    if (doneWithDate(t) && inPeriod(t.finished!)) {
      const row = rowOf(t.finished!);
      if (row) row.done += t.w;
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
        if (t.task.status === 'done') row.done += t.w;
      } else if (t.started !== null && t.started <= end) row.doing += t.w;
      else row.waiting += t.w;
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
  done.forEach((t, i) => (spans.find((b) => lead[i]! < b.upTo)!.count += t.w));

  const ages: AgeBin[] = AGES.map(([label, upTo]) => ({ label, upTo, waiting: 0, doing: 0, blocked: 0 }));
  for (const t of list) {
    const s = t.task.status;
    if (s !== 'new' && s !== 'doing' && s !== 'blocked') continue;
    const bin = ages.find((b) => (now - t.created) / HOUR < b.upTo)!;
    if (s === 'new') bin.waiting += t.w;
    else if (s === 'doing') bin.doing += t.w;
    else bin.blocked += t.w;
  }

  return {
    measure,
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

/** Minutes, an hour, a day or a week as charts label it: "14:05", "14:00", "Dec 4", or "Wk of Nov 30". */
export function periodLabel(key: string, bucket: TaskBucket): string {
  const [date = '', time = ''] = key.split('T');
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  if (bucketMs(bucket)) {
    const [hour = 0, minute = 0] = time.split(':').map(Number);
    return new Date(y, m - 1, d, hour, minute).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  const text = new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return bucket === 'week' ? `Wk of ${text}` : text;
}

/** Too little of a period has gone by before this share of it: its rate so far says nothing yet. */
const PROJECT_FROM = 0.1;

/**
 * What the period going on (the last one) will likely have done by its end, at the rate it has
 * gone so far: done so far × its length ÷ the time gone by. Null when it's over, when too little
 * of it has gone by (under a tenth), or when nothing is done yet.
 */
export function projectedDone(m: Pick<TaskMetrics, 'periods' | 'now'>): { done: number; projected: number; share: number } | null {
  const p = m.periods[m.periods.length - 1];
  if (!p || m.now >= p.to || m.now < p.from) return null;
  const share = (m.now - p.from) / (p.to - p.from);
  if (share < PROJECT_FROM || p.done <= 0) return null;
  return { done: p.done, projected: Math.round(p.done / share), share };
}

// How tasks turned out by the model and effort they were worked at, for the Tasks tab's Metrics view.
// Pure, so it's testable. A task counts where its requests all ran at one model and effort; more than
// one is a row of its own (Mixed). What a task ran at, its time and its tokens come from the API
// (taskEffort.ts); per point, only tasks with points and all their requests read count.

import { doneDateUnknown, type RunEngine, type TaskEffort, type TaskRating, type TaskSummary } from '@agent-manager-delux/shared';

/** Fewer tasks than this, and a share of them says nothing: the counts show instead. */
export const ENOUGH_TASKS = 10;

export interface EngineRow {
  /** "<model>|<effort>", or "mixed". */
  key: string;
  /** Null for tasks that ran at more than one. */
  engine: RunEngine | null;
  tasks: number;
  reopened: number;
  corrected: number;
  /** Its tasks the person rated, by rating. */
  ratings: Record<TaskRating, number>;
  rated: number;
  /** Mean points of the tasks that have them. */
  pointsPerTask: number | null;
  secondsPerPoint: number | null;
  /** Without cache reads. */
  tokensPerPoint: number | null;
}

export interface EngineComparison {
  /** The most tasks first, Mixed last. */
  rows: EngineRow[];
  /** Tasks of the period with no known model and effort. */
  unknown: number;
  /** Done tasks with a known model and effort and no rating yet, the latest first. */
  unrated: TaskSummary[];
}

const inPeriod = (iso: string | null | undefined, since: number) => Boolean(iso) && Date.parse(iso!) >= since;

/** A task's rating, for what it was first done at: one given after it was reopened is about the rework. */
const ratingOf = (t: TaskSummary, e: TaskEffort): TaskRating | null => (t.rating && !(e.reopenedAt && (t.ratedAt ?? '') > e.reopenedAt) ? t.rating : null);

/** The tasks done since then, and those reopened since then that aren't done again yet. */
export function engineComparison(tasks: readonly TaskSummary[], effort: Record<string, TaskEffort>, since: number): EngineComparison {
  const groups = new Map<string, { engine: RunEngine | null; list: { t: TaskSummary; e: TaskEffort }[] }>();
  let unknown = 0;
  const unrated: TaskSummary[] = [];
  for (const t of tasks) {
    const e = effort[t.id];
    const counts = t.status === 'done' ? inPeriod(t.doneAt, since) && !doneDateUnknown(t) : t.status !== 'dropped' && inPeriod(e?.reopenedAt, since);
    if (!counts) continue;
    if (!e?.engines?.length) {
      unknown++;
      continue;
    }
    // A reopened one is left out: its rating would be about work done at something else.
    if (t.status === 'done' && !t.rating && !e.reopenedAt) unrated.push(t);
    const engine = e.engines.length === 1 ? e.engines[0]! : null;
    const key = engine ? `${engine.model}|${engine.effort ?? ''}` : 'mixed';
    const group = groups.get(key) ?? { engine, list: [] };
    group.list.push({ t, e });
    groups.set(key, group);
  }
  const rows = [...groups].map(([key, { engine, list }]): EngineRow => {
    const sized = list.filter(({ t }) => t.points);
    const whole = sized.filter(({ e }) => !e.partial);
    const counted = whole.filter(({ e }) => e.tokens);
    const ratings = { good: 0, okay: 0, poor: 0 };
    for (const { t, e } of list) {
      const r = ratingOf(t, e);
      if (r) ratings[r]++;
    }
    const points = (of: typeof list) => of.reduce((s, { t }) => s + (t.points ?? 0), 0);
    return {
      key,
      engine,
      tasks: list.length,
      reopened: list.filter(({ e }) => e.reopenedAt).length,
      corrected: list.filter(({ e }) => e.corrected).length,
      ratings,
      rated: ratings.good + ratings.okay + ratings.poor,
      pointsPerTask: sized.length ? points(sized) / sized.length : null,
      secondsPerPoint: whole.length ? whole.reduce((s, { e }) => s + e.seconds, 0) / points(whole) : null,
      tokensPerPoint: counted.length ? counted.reduce((s, { e }) => s + e.tokens!, 0) / points(counted) : null,
    };
  });
  rows.sort((a, b) => Number(!a.engine) - Number(!b.engine) || b.tasks - a.tasks || a.key.localeCompare(b.key));
  unrated.sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));
  return { rows, unknown, unrated };
}

/** "12%", or "1 of 4" while there are too few tasks for a share to say anything. */
export const shareText = (part: number, of: number): string => (of < ENOUGH_TASKS ? `${part} of ${of}` : `${Math.round((part / of) * 100)}%`);

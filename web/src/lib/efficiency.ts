// The Efficiency subtab of Reporting: how finished tasks turned out by the model and effort they ran
// at (time and tokens per point, came back, the person's rating), over time, and which finished
// tasks to ask the person to rate next. Pure, so it's testable.

import type { TaskEffort, TaskSummary, WorkType } from '@agent-manager-delux/shared';
import { byEngine, engineGroups, engineRow, type EngineRow, type WorkedTask } from './effortCompare';
import { bucketKey, bucketStart, nextBucket, type TaskBucket } from './taskMetrics';

const DAY = 86_400_000;
/** A task has this long to come back. Newer ones aren't counted yet, or the latest model would always look best. */
export const SETTLE_DAYS = 7;

export interface EfficiencyRow extends EngineRow {
  /** Of the settled tasks, those reopened within SETTLE_DAYS of being done, or that the person pushed back on. */
  back: number;
  /** Tasks finished long enough ago to have come back. */
  settled: number;
  /** The mean of the person's ratings; null with none. */
  rating: number | null;
  rated: number;
}

export interface EfficiencyReport {
  total: EfficiencyRow;
  rows: EfficiencyRow[];
  /** Finished tasks with no known model and effort: in none of the numbers. */
  unknown: number;
  /** By when tasks were done. */
  trend: { key: string; row: EfficiencyRow }[];
  /** Ids of the tasks to rate, in the order to ask. */
  queue: string[];
}

const at = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);
/** When it was first done, as far as that's known. */
const firstDone = ({ t, e }: WorkedTask) => at(e.reopenedFrom ?? t.doneAt);

function cameBack(w: WorkedTask): boolean {
  if (w.e.corrected) return true;
  return Boolean(w.e.reopenedAt) && at(w.e.reopenedAt) - firstDone(w) <= SETTLE_DAYS * DAY;
}

/** The rating that is about what the task's engines did: one given after it was reopened is about the rework. */
function ratingOf({ t, e }: WorkedTask): number | null {
  if (!t.rating || t.rating.result === null) return null;
  return e.reopenedAt && t.rating.at > e.reopenedAt ? null : t.rating.result;
}

function measure(row: EngineRow, list: readonly WorkedTask[], now: number): EfficiencyRow {
  const settled = list.filter((w) => now - firstDone(w) >= SETTLE_DAYS * DAY);
  const ratings = list.map(ratingOf).filter((r) => r !== null);
  return {
    ...row,
    back: settled.filter(cameBack).length,
    settled: settled.length,
    rating: ratings.length ? ratings.reduce((n, r) => n + r, 0) / ratings.length : null,
    rated: ratings.length,
  };
}

/** Kinds of work with no result a person can look at. */
const UNSEEN: ReadonlySet<WorkType> = new Set(['testing', 'refactor', 'infra', 'planning']);

/** A steady number for a task, so a pick looks random and stays the same. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  return (h ^ (h >>> 13)) >>> 0;
}

const sizeOf = (t: TaskSummary) => (!t.points ? 3 : t.points <= 2 ? 0 : t.points <= 5 ? 1 : 2);

/**
 * The finished tasks to rate, in order: round by round, each model and effort gives one task of the
 * same size, so their ratings are of like work. Rounds take turns between the task that used the
 * most tokens and one at random: only the biggest would be only the troubled ones.
 */
export function ratingQueue(groups: Iterable<readonly WorkedTask[]>): string[] {
  const pools = [...groups].map((list) => {
    const sizes: { random: WorkedTask[]; biggest: WorkedTask[] }[] = [0, 1, 2, 3].map((size) => {
      const of = list.filter(({ t }) => t.status === 'done' && sizeOf(t) === size && !(t.type && UNSEEN.has(t.type)) && !(t.rating && t.rating.at >= (t.doneAt ?? '')));
      return {
        random: [...of].sort((a, b) => hash(a.t.id) - hash(b.t.id)),
        biggest: [...of].sort((a, b) => (b.e.tokens ?? 0) - (a.e.tokens ?? 0) || hash(a.t.id) - hash(b.t.id)),
      };
    });
    return sizes;
  });
  const out = new Set<string>();
  const total = pools.reduce((n, p) => n + p.reduce((m, s) => m + s.random.length, 0), 0);
  for (let round = 0; out.size < total; round++) {
    // Four sizes a pass; passes take turns.
    const order = Math.floor(round / 4) % 2 ? 'random' : 'biggest';
    const picks: string[] = [];
    for (const p of pools) {
      const next = p[round % 4]![order].find(({ t }) => !out.has(t.id));
      if (next) picks.push(next.t.id);
    }
    // In no steady order, so a task's place doesn't tell which model it was.
    for (const id of picks.sort((a, b) => hash(a) - hash(b))) out.add(id);
  }
  return [...out];
}

export function efficiencyReport(
  tasks: readonly TaskSummary[],
  effort: Record<string, TaskEffort>,
  { since, now, project, bucket }: { since: number; now: number; project: string | null; bucket: TaskBucket },
): EfficiencyReport {
  const fold = (s: string) => s.trim().toLowerCase();
  const own = project === null ? tasks : tasks.filter((t) => fold(t.project) === fold(project));
  const { groups, unknown } = engineGroups(own, effort, since);
  const all = [...groups.values()].flatMap((g) => g.list);

  const slots = new Map<string, WorkedTask[]>();
  for (let from = bucketStart(since, bucket); from <= now; from = nextBucket(from, bucket)) slots.set(bucketKey(from, bucket), []);
  for (const w of all) {
    const done = firstDone(w);
    if (!Number.isNaN(done)) slots.get(bucketKey(bucketStart(done, bucket), bucket))?.push(w);
  }
  return {
    total: measure(engineRow('all', null, all), all, now),
    rows: [...groups].map(([key, { engine, list }]) => measure(engineRow(key, engine, list), list, now)).sort(byEngine),
    unknown,
    trend: [...slots].map(([key, list]) => ({ key, row: measure(engineRow(key, null, list), list, now) })),
    queue: ratingQueue([...groups.values()].filter((g) => g.engine).map((g) => g.list)),
  };
}

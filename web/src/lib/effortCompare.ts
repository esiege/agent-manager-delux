// How tasks turned out by the model and effort they were worked at, for the Tasks tab's Metrics view.
// Pure, so it's testable. A task counts where its requests all ran at one model and effort; more than
// one is a row of its own (Mixed). What a task ran at, its time and its tokens come from the API
// (taskEffort.ts); per point, only tasks with points and all their requests read count.

import { doneDateUnknown, type RunEngine, type TaskEffort, type TaskSummary } from '@agent-manager-delux/shared';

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
}

const inPeriod = (iso: string | null | undefined, since: number) => Boolean(iso) && Date.parse(iso!) >= since;

export interface WorkedTask {
  t: TaskSummary;
  e: TaskEffort;
}

/** The tasks done since then, and those reopened since then that aren't done again yet, by what they ran at. */
export function engineGroups(tasks: readonly TaskSummary[], effort: Record<string, TaskEffort>, since: number) {
  const groups = new Map<string, { engine: RunEngine | null; list: WorkedTask[] }>();
  let unknown = 0;
  for (const t of tasks) {
    const e = effort[t.id];
    const counts = t.status === 'done' ? inPeriod(t.doneAt, since) && !doneDateUnknown(t) : t.status !== 'dropped' && inPeriod(e?.reopenedAt, since);
    if (!counts) continue;
    if (!e?.engines?.length) {
      unknown++;
      continue;
    }
    const engine = e.engines.length === 1 ? e.engines[0]! : null;
    const key = engine ? `${engine.model}|${engine.effort ?? ''}` : 'mixed';
    const group = groups.get(key) ?? { engine, list: [] };
    group.list.push({ t, e });
    groups.set(key, group);
  }
  return { groups, unknown };
}

export function engineRow(key: string, engine: RunEngine | null, list: readonly WorkedTask[]): EngineRow {
  const sized = list.filter(({ t }) => t.points);
  const whole = sized.filter(({ e }) => !e.partial);
  const counted = whole.filter(({ e }) => e.tokens);
  const points = (of: readonly WorkedTask[]) => of.reduce((s, { t }) => s + (t.points ?? 0), 0);
  return {
    key,
    engine,
    tasks: list.length,
    reopened: list.filter(({ e }) => e.reopenedAt).length,
    corrected: list.filter(({ e }) => e.corrected).length,
    pointsPerTask: sized.length ? points(sized) / sized.length : null,
    secondsPerPoint: whole.length ? whole.reduce((s, { e }) => s + e.seconds, 0) / points(whole) : null,
    tokensPerPoint: counted.length ? counted.reduce((s, { e }) => s + e.tokens!, 0) / points(counted) : null,
  };
}

/** The most tasks first, Mixed last. */
export const byEngine = (a: EngineRow, b: EngineRow) => Number(!a.engine) - Number(!b.engine) || b.tasks - a.tasks || a.key.localeCompare(b.key);

export function engineComparison(tasks: readonly TaskSummary[], effort: Record<string, TaskEffort>, since: number): EngineComparison {
  const { groups, unknown } = engineGroups(tasks, effort, since);
  return { rows: [...groups].map(([key, { engine, list }]) => engineRow(key, engine, list)).sort(byEngine), unknown };
}

/** "12%", or "1 of 4" while there are too few tasks for a share to say anything. */
export const shareText = (part: number, of: number): string => (of < ENOUGH_TASKS ? `${part} of ${of}` : `${Math.round((part / of) * 100)}%`);

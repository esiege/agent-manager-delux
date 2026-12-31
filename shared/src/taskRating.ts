// The person's rating of a finished task's result, 0 to 5, from the Efficiency subtab of Reporting:
// did what was made come out right? It's kept on the task, and compared by the model and effort the
// task was worked at, which the person isn't shown while they rate.

export const TASK_RATING_MAX = 5;

/** What each score means, from 0. */
export const TASK_RATING_ABOUT = ["Doesn't work", 'Poor', 'Not what I wanted', 'Okay', 'Good', 'Just right'] as const;

export interface TaskRating {
  /** 0 to TASK_RATING_MAX; null when the person couldn't tell, so it isn't asked again. */
  result: number | null;
  by: string;
  at: string;
}

/** POST /api/v1/tasks/rate, as the owner: a score, "cant-tell", or null to take the rating back. */
export interface TaskRateInput {
  id: string;
  result: number | 'cant-tell' | null;
}

export function readTaskRate(raw: unknown): { ok: true; value: TaskRateInput } | { ok: false; error: string } {
  const r = (raw ?? {}) as { id?: unknown; result?: unknown };
  if (typeof r.id !== 'string' || !/^[0-9a-f]{32}$/.test(r.id)) return { ok: false, error: 'id is required: the task to rate' };
  const score = typeof r.result === 'number' && Number.isInteger(r.result) && r.result >= 0 && r.result <= TASK_RATING_MAX;
  if (!score && r.result !== 'cant-tell' && r.result !== null) return { ok: false, error: `result must be a whole number from 0 to ${TASK_RATING_MAX}, "cant-tell", or null to take it back` };
  return { ok: true, value: { id: r.id, result: r.result as TaskRateInput['result'] } };
}

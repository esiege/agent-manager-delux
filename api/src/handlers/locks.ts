// The Locks tab: each time a loop waited for a lock, what held it, and the totals that show the
// bottlenecks. The loops keep their latest few jobs; the rest come from the lock history
// (Store.putLockJob, written as each job is queued, runs and ends). See shared/src/locks.ts.

import {
  LOCK_LABELS_KEPT,
  LOOP_JOB_MAX_SECONDS,
  lockKey,
  lockPeriodDays,
  locksReport,
  loopJobEnd,
  settleLoopJobs,
  validateLockLabel,
  type Loop,
  type LockGroup,
  type LockLabel,
  type LocksResponse,
} from '@agent-manager-delux/shared';
import { requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { fail, ok, query, readJson, type Ctx, type Handler } from '../http';

const MAX_LOOPS = 500;
const DEFAULT_DAYS = 7;
const MAX_BODY = 32 * 1024;

/**
 * The loops with the ends of jobs their own lists lost (settleLoopJobs): a job still open there is
 * looked up in the history, which keeps each job on its own. Reads the history only when a job is open.
 */
export async function withSettledJobs<T extends Loop>(ctx: Ctx, loops: T[]): Promise<T[]> {
  const now = ctx.now().getTime();
  const open = loops.flatMap((l) => (l.jobs ?? []).filter((j) => loopJobEnd(j, now) === null));
  if (open.length === 0) return loops;
  try {
    const since = open.map((j) => j.queuedAt).sort()[0]!;
    const ended = new Map((await ctx.store.listLockJobs(since)).filter((h) => h.endedAt).map((h) => [h.id, h]));
    return ended.size ? loops.map((l) => settleLoopJobs(l, ended)) : loops;
  } catch (e) {
    console.error('settling jobs from the lock history failed', e);
    return loops;
  }
}

/** GET /api/v1/locks?days=<5 minutes to 365, in days: 0.0416 for an hour>: the period's waits for locks, and each loop's Locked time. */
export const listLocks: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const days = lockPeriodDays(query(req).get('days')) ?? DEFAULT_DAYS;
  const now = ctx.now().getTime();
  // Jobs queued before the period can still be running in it (up to their cap), holding others up.
  const from = new Date(now - days * 86_400_000 - LOOP_JOB_MAX_SECONDS * 1000).toISOString();
  const [loops, history, labels] = await Promise.all([ctx.store.listLoops(MAX_LOOPS), ctx.store.listLockJobs(from), ctx.store.getLockLabels()]);
  const body: LocksResponse = locksReport(loops, history, now, days, labels);
  return ok(body);
};

/**
 * POST /api/v1/locks/label, as the owner: name groups of jobs as one process ("Unreal Engine
 * build"), with a line on what it is; an empty name forgets the groups' names.
 */
export const labelLocks: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const result = validateLockLabel(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const { groups, name, about } = result.value;
  const labels = await saveLockLabels(ctx, groups, name, about);
  return ok({ ok: true, labels, warnings: result.warnings });
};

/** Gives the groups one name (one lock) and a line on what it is, or with an empty name forgets theirs: the names kept after. */
export async function saveLockLabels(ctx: Ctx, groups: LockGroup[], name: string, about: string | null): Promise<LockLabel[]> {
  const at = ctx.now().toISOString();
  const keys = new Set(groups.map(lockKey));
  const kept = (await ctx.store.getLockLabels()).filter((l) => !keys.has(lockKey(l)));
  const added: LockLabel[] = name ? groups.map((g) => ({ machine: g.machine, lock: g.lock, project: g.project, job: g.job, name, about, at })) : [];
  const labels = [...kept, ...added].sort((a, b) => b.at.localeCompare(a.at)).slice(0, LOCK_LABELS_KEPT);
  await ctx.store.putLockLabels(labels);
  return labels;
}

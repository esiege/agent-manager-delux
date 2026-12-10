// The Locks tab: each time a loop waited for a lock, what held it, and the totals that show the
// bottlenecks. The loops keep their latest few jobs; the rest come from the lock history
// (Store.putLockJob, written as each job is queued, runs and ends). See shared/src/locks.ts.

import {
  LOCK_LABELS_KEPT,
  LOCK_PERIODS,
  LOOP_JOB_MAX_SECONDS,
  lockKey,
  locksReport,
  validateLockLabel,
  type LockGroup,
  type LockLabel,
  type LocksResponse,
} from '@agent-manager-delux/shared';
import { requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { fail, ok, query, readJson, type Ctx, type Handler } from '../http';

const MAX_LOOPS = 500;
const DEFAULT_DAYS = 7;
const MAX_BODY = 32 * 1024;

/** GET /api/v1/locks?days=<1|7|30>: the period's waits for locks, and each loop's Locked time. */
export const listLocks: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const asked = Number(query(req).get('days'));
  const days = (LOCK_PERIODS as readonly number[]).includes(asked) ? asked : DEFAULT_DAYS;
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

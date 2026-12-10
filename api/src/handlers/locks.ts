// The Locks tab: each time a loop waited for a lock, what held it, and the totals that show the
// bottlenecks. The loops keep their latest few jobs; the rest come from the lock history
// (Store.putLockJob, written as each job is queued, runs and ends). See shared/src/locks.ts.

import { LOCK_PERIODS, LOOP_JOB_MAX_SECONDS, locksReport, type LocksResponse } from '@agent-manager-delux/shared';
import { requireOwnerOrKey } from '../auth';
import { ok, query, type Handler } from '../http';

const MAX_LOOPS = 500;
const DEFAULT_DAYS = 7;

/** GET /api/v1/locks?days=<1|7|30>: the period's waits for locks, and each loop's Locked time. */
export const listLocks: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const asked = Number(query(req).get('days'));
  const days = (LOCK_PERIODS as readonly number[]).includes(asked) ? asked : DEFAULT_DAYS;
  const now = ctx.now().getTime();
  // Jobs queued before the period can still be running in it (up to their cap), holding others up.
  const from = new Date(now - days * 86_400_000 - LOOP_JOB_MAX_SECONDS * 1000).toISOString();
  const [loops, history] = await Promise.all([ctx.store.listLoops(MAX_LOOPS), ctx.store.listLockJobs(from)]);
  const body: LocksResponse = locksReport(loops, history, now, days);
  return ok(body);
};

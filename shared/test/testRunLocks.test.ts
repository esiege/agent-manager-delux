import { describe, expect, it } from 'vitest';
import { jobForRun, withHeldLock, type LockJob, type TestRun } from '../src';

const job = (over: Partial<LockJob>): LockJob => ({
  id: 'loop1-aaaaaaaa',
  runId: null,
  name: 'Tests',
  state: 'running',
  queuedAt: '2026-12-15T10:00:00.000Z',
  startedAt: '2026-12-15T10:02:00.000Z',
  endedAt: null,
  loopId: 'loop1',
  loop: 'Task loop',
  project: 'Game',
  machine: 'pc',
  ...over,
});
const run = (over: Partial<TestRun> = {}): TestRun => ({
  id: 'r1',
  command: 'run_scenarios',
  runner: null,
  outcome: 'passed',
  passed: 3,
  failed: 0,
  skipped: 0,
  durationMs: null,
  failures: [],
  excerpt: null,
  at: '2026-12-15T10:05:00.000Z',
  agentId: 'pc/claude/1',
  agentName: 'Task loop',
  sessionId: 'pc/claude/1',
  machine: 'pc',
  project: 'Game',
  branch: null,
  story: null,
  loop: null,
  receivedAt: '2026-12-15T10:05:00.000Z',
  ...over,
});

describe('the lock a test run held', () => {
  it('takes the job the run names', () => {
    const jobs = [job({ id: 'a', lock: 'editor' }), job({ id: 'b', lock: 'build' })];
    expect(jobForRun(jobs, run({ jobId: 'b' }))?.id).toBe('b');
  });
  it('finds the job that held a lock on its PC when it ended, its loop and test jobs first', () => {
    const jobs = [
      job({ id: 'other-pc', machine: 'pc2' }),
      job({ id: 'over', startedAt: '2026-12-15T09:00:00.000Z', endedAt: '2026-12-15T09:30:00.000Z' }),
      job({ id: 'build', name: 'Build', loop: 'Graphics loop', startedAt: '2026-12-15T10:03:00.000Z' }),
      job({ id: 'tests', name: 'Tests', loop: 'Graphics loop', lock: 'editor' }),
    ];
    expect(jobForRun(jobs, run())?.id).toBe('tests');
    expect(jobForRun(jobs, run({ loop: 'Graphics loop', at: '2026-12-15T09:40:00.000Z' }))).toBeNull();
    expect(jobForRun(jobs, run({ machine: 'pc3' }))).toBeNull();
  });
  it("gives the run the job's lock, wait and time", () => {
    const held = withHeldLock(run(), job({ lock: 'editor' }));
    expect(held.held).toEqual({ job: 'loop1-aaaaaaaa', name: 'Tests', lock: 'editor', loop: 'Task loop', waitedMs: 120_000 });
    expect(held.durationMs).toBe(180_000);
    expect(withHeldLock(run({ durationMs: 5000 }), job({})).durationMs).toBe(5000);
    expect(withHeldLock(run({ lock: 'editor' }), null).held).toMatchObject({ lock: 'editor', job: '' });
    expect(withHeldLock(run(), null).held).toBeUndefined();
  });
});

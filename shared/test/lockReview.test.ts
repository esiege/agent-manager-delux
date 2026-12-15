import { describe, expect, it } from 'vitest';
import {
  lockFindings,
  lockJobGroups,
  lockKey,
  lockMetricsBetween,
  lockOnly,
  lockProjectOf,
  lockReviewIsOn,
  lockReviewFacts,
  lockReviewGroups,
  lockReviewMetrics,
  locksReport,
  mergeLockJobs,
  summarizeLocks,
  validateLockReviewAnswer,
  validateLockReviewAsk,
  validateLockReviewSuggestion,
  type Loop,
  type LoopJob,
} from '../src';

const T0 = Date.parse('2026-12-09T10:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const NOW = T0 + 600 * 60_000;

function job(id: string, name: string, queued: number, started: number | null, ended: number | null): LoopJob {
  return {
    id: `${'a'.repeat(32)}-${id.padStart(8, '0')}`,
    runId: null,
    name,
    state: ended !== null ? 'done' : started !== null ? 'running' : 'queued',
    queuedAt: at(queued),
    startedAt: started === null ? null : at(started),
    endedAt: ended === null ? null : at(ended),
  };
}

function loop(id: string, name: string, jobs: LoopJob[]): Loop {
  return { id: id.repeat(32).slice(0, 32), name, project: 'Game', machine: 'PC', jobs, runs: [], comments: [] } as unknown as Loop;
}

describe('lock reviews', () => {
  // Builds wait on nothing that reports (2 h each, five times); tests run apart and never wait; four jobs were dropped.
  const builds = [0, 100, 200, 300, 400].map((m, i) => job(`b${i}`, 'Build', m, m + 120, m + 130));
  const dropped = [10, 20, 30, 40].map((m, i) => job(`d${i}`, 'Build', m, null, null));
  const tests = [job('t1', 'Tests', 5, 5, 50)];
  const loops = [loop('a', 'Build loop', [...builds, ...dropped]), loop('b', 'Test loop', tests)];
  const report = locksReport(loops, [], NOW, 1);
  const summary = summarizeLocks(report, 'Game');

  it('finds what stands out: no lock named, jobs that never started, waits with nothing running, long typical waits', () => {
    const ids = lockFindings(summary, NOW).map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(['unnamed', 'never-started', `unheld-${summary.locks[0]!.key}`, `long-${summary.locks[0]!.key}`]));
    expect(lockReviewMetrics(summary, 1)).toMatchObject({ days: 1, waits: 5, locks: 1, named: 0, neverStarted: 4, longest: 7200 });
  });

  it('measures a lock between two times, for setting against a review: only waits that began then', () => {
    const key = summary.locks[0]!.key;
    expect(lockMetricsBetween(report, key, at(150), null)).toMatchObject({ waits: 3, seconds: 3 * 7200, days: 450 / 1440, cut: false });
    expect(lockMetricsBetween(report, key, at(150), at(350))).toMatchObject({ waits: 2, days: 200 / 1440 });
    // A start before the report's period is cut to it; a time all before it, or ahead of now, has nothing.
    expect(lockMetricsBetween(report, key, at(-2000), null)).toMatchObject({ waits: 5, cut: true });
    expect(lockMetricsBetween(report, key, at(-3000), at(-2000))).toBeNull();
    expect(lockMetricsBetween(report, key, at(700), null)).toBeNull();
  });

  it('gives every group of jobs an id, those that never waited after, and lists them in the facts', () => {
    const groups = lockReviewGroups(summary, lockJobGroups(mergeLockJobs(loops, []), 'game', Date.parse(report.since)));
    expect(groups.map((g) => [g.id, g.job, g.waits])).toEqual([
      ['G1', 'Build', 5],
      ['G2', 'Tests', 0],
    ]);
    const facts = lockReviewFacts('Game', summary, groups, 1, NOW);
    expect(facts).toContain('G2: the Tests jobs of Game on PC, not named · never waited');
    expect(facts).toContain('Jobs queued that never said they started');
    // What the jobs said they do goes with them.
    const said = locksReport([loop('a', 'Build loop', [{ ...builds[0]!, reason: 'records the trailer' }, builds[1]!])], [], NOW, 1);
    const s = summarizeLocks(said, 'Game');
    expect(lockReviewFacts('Game', s, lockReviewGroups(s), 1, NOW)).toContain('What its jobs said they do: Build: records the trailer.');
    // A job of another project, or one done before the period, isn't a group.
    expect(lockJobGroups(mergeLockJobs(loops, []), 'Other', 0)).toEqual([]);
    expect(lockJobGroups(mergeLockJobs(loops, []), 'Game', NOW)).toEqual([]);
  });

  it('checks what the owner asks, what the reviewer answers, and what the owner does with a suggestion', () => {
    const lock = { machine: 'PC', project: 'Game', job: 'Build' };
    expect(validateLockReviewAsk({ project: 'Game', lock, questions: ['processes', 'next'], days: 30 })).toMatchObject({ ok: true, value: { project: 'Game', lock: { ...lock, lock: null }, questions: ['processes', 'next'], days: 30 } });
    expect(validateLockReviewAsk({ project: 'Game', lock: { machine: 'PC', lock: 'Unreal  Build' }, questions: [] })).toMatchObject({ ok: true, value: { lock: { machine: 'PC', lock: 'unreal build', project: null, job: null } } });
    expect(validateLockReviewAsk({ project: 'Game', questions: [] }).ok).toBe(false);
    expect(validateLockReviewAsk({ project: 'Game', lock, questions: ['nope'] }).ok).toBe(false);
    // Any period the tab offers, 5 minutes to a year.
    expect(validateLockReviewAsk({ project: 'Game', lock, questions: [], days: 1 / 24 })).toMatchObject({ ok: true, value: { days: 1 / 24 } });
    expect(validateLockReviewAsk({ project: 'Game', lock, questions: [], days: 3 })).toMatchObject({ ok: true, value: { days: 3 } });
    for (const days of [0, 1 / 1440, 400]) expect(validateLockReviewAsk({ project: 'Game', lock, questions: [], days }).ok).toBe(false);
    const answered = validateLockReviewAnswer({
      project: 'Game',
      review: 'ab12cd34',
      answer: { summary: 'One lock.', suggestions: [{ text: 'Name them', kind: 'name', groups: ['G1', 'G2'], name: 'Unreal build' }, { text: 'Other', kind: 'nonsense' }] },
    });
    expect(answered.ok && answered.value.answer!.suggestions[0]).toMatchObject({ kind: 'name', groups: ['G1', 'G2'], name: 'Unreal build' });
    expect(answered.ok && answered.value.answer!.suggestions[1]!.kind).toBeUndefined();
    expect(validateLockReviewSuggestion({ project: 'Game', review: 'ab12cd34', index: 0, action: 'name' }).ok).toBe(true);
    expect(validateLockReviewSuggestion({ project: 'Game', review: 'ab12cd34', index: 0, action: 'merge' }).ok).toBe(false);
  });

  it('cuts the report to one lock, finds the project it is reviewed from, and finds its reviews after it is renamed', () => {
    const two = locksReport([...loops, loop('c', 'Other loop', [job('o1', 'Tests', 60, 70, 80), job('o2', 'Tests', 65, 80, 90)])], [], NOW, 1);
    const build = summarizeLocks(two, null).locks.find((l) => l.job === 'Build')!;
    const only = lockOnly(two, build.key);
    expect(only.waits.every((w) => lockKey(w) === build.key)).toBe(true);
    expect(only.loops.map((l) => l.name)).toEqual(['Build loop']);
    expect(summarizeLocks(only, null).locks.map((l) => l.job)).toEqual(['Build']);
    expect(lockProjectOf(build, two.waits)).toBe('Game');
    const review = { lock: { machine: 'PC', lock: null, project: 'Game', job: 'Build' }, lockGroups: [{ machine: 'PC', lock: null, project: 'Game', job: 'Build' }] };
    expect(lockReviewIsOn(review, build)).toBe(true);
    // Named with the tests as one lock, the Build group is in the new lock: the review goes with it.
    expect(lockReviewIsOn(review, { key: 'PC\u0000lock\u0000unreal build', groups: [{ machine: 'PC', lock: null, project: 'Game', job: 'Tests' }, ...review.lockGroups] })).toBe(true);
    expect(lockReviewIsOn(review, { key: 'other', groups: [{ machine: 'PC', lock: null, project: 'Game', job: 'Tests' }] })).toBe(false);
  });
});

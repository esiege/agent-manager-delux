import { describe, expect, it } from 'vitest';
import { lockLoops, lockName, lockPeriodDays, lockPeriodText, lockTaskOf, locksReport, summarizeLocks, validateLockLabel, validateLoopJob, validateLoopStatus, type LockLabel, type Loop, type LoopJob } from '../src';

const T0 = Date.parse('2026-12-09T10:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const NOW = T0 + 300 * 60_000;

function job(id: string, name: string, queued: number, started: number | null, ended: number | null, lock?: string): LoopJob {
  return {
    id: `${'a'.repeat(32)}-${id.padStart(8, '0')}`,
    runId: null,
    name,
    ...(lock ? { lock } : {}),
    state: ended !== null ? 'done' : started !== null ? 'running' : 'queued',
    queuedAt: at(queued),
    startedAt: started === null ? null : at(started),
    endedAt: ended === null ? null : at(ended),
  };
}

function loop(id: string, name: string, jobs: LoopJob[], extra: Partial<Loop> = {}): Loop {
  return {
    id: id.repeat(32).slice(0, 32),
    name,
    project: 'Game',
    agentId: `pc/claude/${id}`,
    agentName: name,
    kind: 'claude',
    machine: 'PC',
    keyName: 'k',
    instructions: null,
    instructionsRev: 0,
    instructionsAt: null,
    instructionsBy: null,
    instructionsSeenRev: 0,
    cadenceSeconds: 600,
    wantedCadenceSeconds: null,
    paused: false,
    runs: [],
    runCount: 0,
    idleCount: 0,
    lastRunAt: null,
    usageTotals: [],
    results: [],
    resultCount: 0,
    comments: [],
    createdAt: at(-600),
    updatedAt: at(0),
    jobs,
    ...extra,
  } as Loop;
}

describe('lock waits', () => {
  it("splits a wait among what ran on the lock then, and counts the rest as unheld", () => {
    // A waits 0–60. B's build runs 0–30 alone, then 30–40 alongside C's build; nothing runs 40–60.
    const a = loop('a', 'A loop', [job('1', 'Build', 0, 60, 70)]);
    const b = loop('b', 'B loop', [job('2', 'Build', 0, 0, 40)]);
    const c = loop('c', 'C loop', [job('3', 'Build', 30, 30, 40)]);
    const report = locksReport([a, b, c], [], NOW, 1);
    const w = report.waits.find((x) => x.loopId === a.id)!;
    expect(w.seconds).toBe(3600);
    expect(w.holders.map((h) => [h.loop, h.job, Math.round(h.seconds)])).toEqual([
      ['B loop', 'Build', 30 * 60 + 5 * 60],
      ['C loop', 'Build', 5 * 60],
    ]);
    expect(Math.round(w.unheld)).toBe(20 * 60);
  });

  it('takes each kind of job of a project as its own process while the lock has no name', () => {
    // A's build waits 0–30 while B runs tests: another process, so nothing held A's build.
    const a = loop('a', 'A loop', [job('1', 'Build', 0, 30, 40)]);
    const b = loop('b', 'B loop', [job('2', 'Tests', 0, 0, 30)]);
    const w = locksReport([a, b], [], NOW, 1).waits.find((x) => x.loopId === a.id)!;
    expect(w.holders).toEqual([]);
    expect(Math.round(w.unheld)).toBe(30 * 60);
  });

  it('leaves out waits shorter than the queue round trip', () => {
    const a = loop('a', 'A loop', [job('1', 'Build', 0, 0.1, 5)]);
    expect(locksReport([a], [], NOW, 1).waits).toEqual([]);
  });

  it('keeps a named lock apart: only jobs with that name on the PC hold it', () => {
    const a = loop('a', 'A loop', [job('1', 'Build', 0, 30, 40, 'editor')]);
    const b = loop('b', 'B loop', [job('2', 'Build', 0, 0, 30, 'editor'), job('3', 'Tests', 0, 0, 30)]);
    const w = locksReport([a, b], [], NOW, 1).waits.find((x) => x.loopId === a.id)!;
    expect(w.lock).toBe('editor');
    expect(w.holders.map((h) => h.job)).toEqual(['Build']);
  });

  it("doesn't take another project's unnamed queue as the same lock", () => {
    const a = loop('a', 'A loop', [job('1', 'Build', 0, 30, 40)]);
    const other = loop('b', 'Other', [job('2', 'Build', 0, 0, 30)], { project: 'Other game' });
    const w = locksReport([a, other], [], NOW, 1).waits.find((x) => x.loopId === a.id)!;
    expect(w.holders).toEqual([]);
    expect(Math.round(w.unheld)).toBe(30 * 60);
  });

  it('marks a job that never ran, and one still waiting', () => {
    const a = loop('a', 'A loop', [job('1', 'Build', -400, null, null), job('2', 'Tests', 280, null, null)]);
    const waits = locksReport([a], [], NOW, 1).waits;
    expect(waits.find((w) => w.job === 'Build')).toMatchObject({ neverStarted: true, open: false, seconds: 6 * 3600 });
    expect(waits.find((w) => w.job === 'Tests')).toMatchObject({ open: true, seconds: 20 * 60 });
  });

  it("takes a job from the history when the loop no longer keeps it, and the loop's own copy over the history's", () => {
    const kept = job('1', 'Build', 0, 30, 40);
    const old = job('9', 'Build', -100, -50, -40);
    const a = loop('a', 'A loop', [kept]);
    const history = [
      { ...old, loopId: a.id, loop: 'Old name', project: 'Game', machine: 'PC' },
      { ...kept, startedAt: null, state: 'queued' as const, loopId: a.id, loop: 'A loop', project: 'Game', machine: 'PC' },
    ];
    const report = locksReport([a], history, NOW, 1);
    expect(report.waits.map((w) => [w.loop, Math.round(w.seconds / 60)])).toEqual([
      ['A loop', 30],
      ['A loop', 50],
    ]);
    expect(report.historySince).toBe(at(-100));
  });

  it("counts a loop's own Locked status, unless it's its job's wait", () => {
    const a = loop('a', 'A loop', [job('1', 'Build', 0, 30, 40)], {
      runs: [
        {
          id: 'r1',
          agentId: 'x',
          startedAt: at(-10),
          endedAt: at(200),
          note: null,
          idle: false,
          usage: [],
          results: 0,
          segments: [
            { name: 'Locked', from: at(5), to: at(20) },
            { name: 'Locked', from: at(100), to: at(130), lock: 'device' },
          ],
        },
      ],
    });
    const waits = locksReport([a], [], NOW, 1).waits;
    expect(waits.map((w) => [w.kind, w.lock, Math.round(w.seconds / 60)])).toEqual([
      ['status', 'device', 30],
      ['job', null, 30],
    ]);
  });
});

describe('lock totals', () => {
  it("adds up each lock, the jobs that held them, and each loop's held-up time with overlaps once", () => {
    const a = loop('a', 'A loop', [job('1', 'Build', 0, 60, 70), job('2', 'Build', 30, 60, 70), job('4', 'Build', -400, null, null)]);
    const b = loop('b', 'B loop', [job('3', 'Build', 0, 0, 60)]);
    const s = summarizeLocks(locksReport([a, b], [], NOW, 1), null);
    expect(s.locks).toHaveLength(1);
    expect(s.locks[0]).toMatchObject({ machine: 'PC', project: 'Game', job: 'Build', lock: null, waits: 2, seconds: 90 * 60, longest: 3600 });
    expect(s.holders[0]).toMatchObject({ loop: 'B loop', job: 'Build', seconds: 90 * 60, waits: 2 });
    const aTotal = s.loops.find((l) => l.name === 'A loop')!;
    expect(aTotal).toMatchObject({ heldUpSeconds: 3600, waits: 2, neverStarted: 1 });
    expect(s.neverStarted).toHaveLength(1);
  });

  it('counts only the part of a wait in the period', () => {
    // The period starts 1140 minutes before T0.
    const a = loop('a', 'A loop', [job('1', 'Build', -1200, -1080, -1070)]);
    const b = loop('b', 'B loop', [job('2', 'Build', -1200, -1200, -1080)]);
    const s = summarizeLocks(locksReport([a, b], [], NOW, 1), null);
    const w = s.waits[0]!;
    expect(w.seconds).toBe(120 * 60);
    expect(w.inPeriod).toBe(60 * 60);
    expect(s.holders[0]!.seconds).toBe(60 * 60);
  });

  it('filters to one project', () => {
    const a = loop('a', 'A loop', [job('1', 'Build', 0, 60, 70)]);
    const other = loop('b', 'Other', [job('2', 'Build', 0, 60, 70)], { project: 'Other game' });
    const s = summarizeLocks(locksReport([a, other], [], NOW, 1), 'Other game');
    expect(s.waits.map((w) => w.loop)).toEqual(['Other']);
  });
});

describe('lock names', () => {
  it('are kept short, trimmed and in lower case', () => {
    expect(lockName('  The  Editor ')).toBe('the editor');
    expect(lockName('')).toBeUndefined();
  });

  it('come with a queued job', () => {
    const r = validateLoopJob({ loop: 'a'.repeat(32), name: 'Build', state: 'queued', lock: 'Editor' });
    expect(r.ok && r.value.lock).toBe('editor');
  });

  it('come with Locked, as --lock or after a colon', () => {
    const loopId = 'a'.repeat(32);
    const given = validateLoopStatus({ loop: loopId, status: 'Locked', lock: 'GPU' });
    expect(given.ok && given.value).toMatchObject({ status: 'Locked', lock: 'gpu' });
    const said = validateLoopStatus({ loop: loopId, status: 'Locked: editor' });
    expect(said.ok && said.value).toMatchObject({ status: 'Locked', lock: 'editor' });
    const bare = validateLoopStatus({ loop: loopId, status: 'Locked' });
    expect(bare.ok && bare.value.lock).toBeUndefined();
    const other = validateLoopStatus({ loop: loopId, status: 'Build', lock: 'editor' });
    expect(other.ok && other.value.lock).toBeUndefined();
  });
});

describe("the person's names and the tasks", () => {
  const label = (job: string | null, name: string, about: string | null = null): LockLabel => ({ machine: 'PC', lock: null, project: 'Game', job, name, about, at: at(0) });

  it('makes the groups given one name one lock, called by that name', () => {
    // A's build waits 0–30 while B's tests run: named one process, the tests held the build.
    const a = loop('a', 'A loop', [{ ...job('1', 'Build', 0, 30, 40), task: 'T-12: the arena', taskFrom: 'story' }]);
    const b = loop('b', 'B loop', [{ ...job('2', 'Tests', 0, 0, 30), task: 'T-40', taskFrom: 'queue' }]);
    const labels = [label('Build', 'Unreal Engine build', 'Builds the game'), label('Tests', 'Unreal Engine build')];
    const report = locksReport([a, b], [], NOW, 1, labels);
    const w = report.waits.find((x) => x.loopId === a.id)!;
    expect(w).toMatchObject({ lock: 'unreal engine build', group: { lock: null, project: 'Game', job: 'Build' }, task: { key: 'T-12', title: 'the arena', from: 'story' } });
    expect(w.holders).toEqual([expect.objectContaining({ loop: 'B loop', job: 'Tests', task: { key: 'T-40', title: '', from: 'queue' } })]);
    const [lock] = summarizeLocks(report, null).locks;
    expect(lock).toMatchObject({ name: 'Unreal Engine build', about: 'Builds the game', lock: 'unreal engine build', project: null, job: null });
    expect(lock!.groups.map((g) => g.job)).toEqual(['Build']);
    expect(lock!.tasks).toEqual([expect.objectContaining({ key: 'T-40', project: 'Game', seconds: 1800, loops: ['B loop'] })]);
  });

  it("merges a group into a lock the queue named, and keeps a loop's unnamed Locked waiting on any of its project's jobs", () => {
    const a = loop('a', 'A loop', [job('1', 'Build', 0, 30, 40)]);
    const b = loop('b', 'B loop', [job('2', 'Tests', 0, 0, 30, 'unreal build')]);
    const c = loop('c', 'C loop', [], {
      runs: [{ id: 'r', agentId: 'x', startedAt: at(0), endedAt: at(40), note: null, idle: false, usage: [], segments: [{ name: 'Locked', from: at(0), to: at(20) }] }] as unknown as Loop['runs'],
    });
    const report = locksReport([a, b, c], [], NOW, 1, [label('Build', 'Unreal build')]);
    expect(report.waits.find((x) => x.loopId === a.id)!.holders.map((h) => h.loop)).toEqual(['B loop']);
    // C said Locked with no name: Build is named now, but it may still have waited for it.
    const cw = report.waits.find((x) => x.loopId === c.id)!;
    expect(cw.lock).toBeNull();
    expect(cw.holders.map((h) => h.loop)).toEqual([]);
    expect(Math.round(cw.unheld)).toBe(20 * 60);
  });

  it('shows what holds each lock now, also one no one waited for', () => {
    const a = loop('a', 'A loop', [{ ...job('1', 'Build', 260, 260, null), task: 'Task 1763: films' }]);
    const report = locksReport([a], [], NOW, 1);
    expect(report.running).toEqual([expect.objectContaining({ loop: 'A loop', job: 'Build', lock: null, since: at(260), task: { key: 'T-1763', title: 'films', from: 'story' } })]);
    const [lock] = summarizeLocks(report, null).locks;
    expect(lock).toMatchObject({ waits: 0, name: null, project: 'Game', job: 'Build' });
    expect(lock!.holding.map((r) => r.loop)).toEqual(['A loop']);
  });

  it('reads the task from a story', () => {
    expect(lockTaskOf({ task: 'O-008: one call for AnalyzeVision' })).toEqual({ key: 'O-008', title: 'one call for AnalyzeVision', from: 'story' });
    expect(lockTaskOf({ task: 'Polish the arena', taskFrom: 'queue' })).toEqual({ key: null, title: 'Polish the arena', from: 'queue' });
    expect(lockTaskOf({})).toBeUndefined();
  });

  it('checks a name the person gives', () => {
    const ok = validateLockLabel({ groups: [{ machine: 'PC', project: 'Game', job: 'Build' }, { machine: 'PC', lock: ' Unreal  Build ' }], name: ' Unreal  Engine build ', about: 'x' });
    expect(ok.ok && ok.value).toEqual({
      groups: [
        { machine: 'PC', lock: null, project: 'Game', job: 'Build' },
        { machine: 'PC', lock: 'unreal build', project: null, job: null },
      ],
      name: 'Unreal Engine build',
      about: 'x',
    });
    expect(validateLockLabel({ groups: [], name: 'x' }).ok).toBe(false);
    expect(validateLockLabel({ groups: [{ machine: 'PC' }], name: 'x' }).ok).toBe(false);
    expect(validateLockLabel({ groups: [{ machine: 'PC', lock: 'a' }], name: 'x'.repeat(41) }).ok).toBe(false);
    const cleared = validateLockLabel({ groups: [{ machine: 'PC', lock: 'a' }], name: '', about: 'kept?' });
    expect(cleared.ok && cleared.value).toMatchObject({ name: '', about: null });
  });

  it('takes the task a queue gives with the job', () => {
    const r = validateLoopJob({ loop: 'a'.repeat(32), name: 'Build', state: 'queued', task: '  T-12:  the arena ' });
    expect(r.ok && r.value.task).toBe('T-12: the arena');
  });
});

describe('periods', () => {
  it('takes any period from 5 minutes to a year, as the Tasks tab offers', () => {
    expect(lockPeriodDays('7')).toBe(7);
    expect(lockPeriodDays(String(1 / 24))).toBe(1 / 24);
    expect(lockPeriodDays(5 * (1 / 1440))).not.toBeNull();
    for (const asked of [null, '', 'week', '0', 1 / 1440, 366]) expect(lockPeriodDays(asked)).toBeNull();
    expect([1 / 24, 45 / 1440, 1, 6 / 24, 3, 365, 2 / 1440].map(lockPeriodText)).toEqual(['hour', '45 minutes', '24 hours', '6 hours', '3 days', 'year', '2 minutes']);
  });

  it("counts a loop's Locked days only for a day or more: less goes by the waits and the status going on now", () => {
    const today = new Date(NOW).toISOString().slice(0, 10);
    const statusSince = NOW - 3 * 3_600_000;
    const l = loop('a', 'Level loop', [], {
      days: { [today]: { statusSeconds: { Locked: 1800 } } },
      runs: [{ id: 'r', startedAt: at(0), endedAt: null }],
      status: { name: 'Locked', since: new Date(statusSince).toISOString() },
    } as unknown as Partial<Loop>);
    expect(lockLoops([l], [], NOW, 1)[0]!.lockedSeconds).toBe(1800 + 3 * 3600);
    // The last hour: only the status's last hour, not the day's half hour from before.
    expect(lockLoops([l], [], NOW, 1 / 24)[0]!.lockedSeconds).toBe(3600);
    const report = locksReport([l], [], NOW, 1 / 24);
    expect(Date.parse(report.now) - Date.parse(report.since)).toBe(3_600_000);
  });
});

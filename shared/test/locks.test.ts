import { describe, expect, it } from 'vitest';
import { lockName, locksReport, summarizeLocks, validateLoopJob, validateLoopStatus, type Loop, type LoopJob } from '../src';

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

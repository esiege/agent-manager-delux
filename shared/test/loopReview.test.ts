import { describe, expect, it } from 'vitest';
import { CACHE_READ_FACTOR, loopFindings, loopReviewMetrics, managerKinds, managerPart, modelShortName, reviewTokens, subagentPart, withoutMoney, withoutMoneyDeep, type Loop, type LoopRun } from '../src';

const T0 = Date.parse('2026-12-01T00:00:00Z');
const iso = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const usage = (output: number) => [{ model: 'claude-opus-5-5', input: 0, output, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 }];

/** A run that started `start` minutes in and took `took` minutes, its time in the statuses given (minutes). */
function run(start: number, took: number, extra: Partial<LoopRun> & { status?: Record<string, number> } = {}): LoopRun {
  const { status, ...rest } = extra;
  return {
    id: `r${start}`,
    agentId: 'pc/claude/s1',
    startedAt: iso(start),
    endedAt: iso(start + took),
    note: 'Did things',
    idle: false,
    usage: [],
    results: 1,
    statusSeconds: Object.fromEntries(Object.entries(status ?? { Build: took }).map(([k, v]) => [k, v * 60])),
    ...rest,
  };
}

/** Newest first, as a loop keeps them. */
const loop = (runs: LoopRun[], extra: Partial<Loop> = {}): Loop =>
  ({ id: 'a'.repeat(32), name: 'Dev loop', project: 'Game', machine: 'pc', cadenceSeconds: 1800, instructions: 'Do it.', runs: [...runs].reverse(), comments: [], runCount: runs.length, idleCount: 0, ...extra }) as Loop;

const ids = (l: Loop, others: Loop[] = []) => loopFindings(l, others).map((f) => f.id);

describe('loop review', () => {
  it('measures a loop over its ended runs, or those since a time', () => {
    const l = loop([run(0, 10, { usage: usage(1_000_000) }), run(30, 2, { idle: true, results: 0, status: {} }), run(60, 20, { status: { Build: 10, Locked: 10 } }), { ...run(90, 5), endedAt: null }]);
    const m = loopReviewMetrics(l);
    expect(m).toMatchObject({ runs: 3, workRuns: 2, runSeconds: 900, idleShare: 1 / 3, lockedShare: 1 / 3, gapSeconds: 1800 });
    expect(m.resultsPerRun).toBeCloseTo(2 / 3);
    expect(loopReviewMetrics(l, iso(45))).toMatchObject({ runs: 1, workRuns: 1, runSeconds: 1200 });
    // Between one review and the next.
    expect(loopReviewMetrics(l, iso(-1), iso(45))).toMatchObject({ runs: 2, workRuns: 1, runSeconds: 600 });
    expect(loopReviewMetrics(loop([]))).toMatchObject({ runs: 0, runSeconds: null, idleShare: null });
  });

  it('finds nothing in a loop that runs as it says', () => {
    expect(ids(loop(Array.from({ length: 10 }, (_, i) => run(i * 30, 10))))).toEqual([]);
  });

  it('names what the numbers show, worst first, each with a question', () => {
    // Mostly idle, and Locked for most of the time it works.
    const runs = Array.from({ length: 10 }, (_, i) => (i % 5 === 0 ? run(i * 30, 20, { status: { Build: 5, Locked: 15 } }) : run(i * 30, 1, { idle: true, results: 0, status: {} })));
    const sibling = loop([], { id: 'b'.repeat(32), name: 'Boss loop' });
    const found = loopFindings(loop(runs), [sibling]);
    expect(found.map((f) => f.id)).toEqual(['idle', 'locked']);
    expect(found[0]).toMatchObject({ severity: 'high', title: '8 of the last 10 runs had nothing to do' });
    expect(found[1]!.detail).toContain('Boss loop');
    expect(found.every((f) => f.question.endsWith('?'))).toBe(true);
  });

  it('sees runs getting longer, startup taking over, late runs and missing instructions', () => {
    const slower = Array.from({ length: 10 }, (_, i) => run(i * 60, i < 5 ? 5 : 15));
    expect(ids(loop(slower))).toContain('slower');
    const orient = Array.from({ length: 6 }, (_, i) => run(i * 30, 10, { status: { Orient: 5, Build: 5 } }));
    expect(ids(loop(orient))).toContain('orient');
    // Every 30 minutes on the card, two hours apart in fact.
    const late = Array.from({ length: 8 }, (_, i) => run(i * 120, 10));
    expect(ids(loop(late))).toContain('gap');
    expect(ids(loop(late, { cadenceChange: { seconds: 300, fromSeconds: 1800, by: 'owner', steps: [{ step: 'late', at: iso(0), note: 'The next run came 31m after' }] } }))).toContain('late');
    expect(ids(loop([run(0, 5)], { instructions: null }))).toEqual(['no-instructions']);
    const silent = Array.from({ length: 8 }, (_, i) => run(i * 30, 10, { results: 0 }));
    expect(ids(loop(silent))).toContain('no-results');
  });

  it("counts all a run used, with what came after its requests, and says when that's most of it", () => {
    const runs = Array.from({ length: 6 }, (_, i) => run(i * 30, 10, { usage: usage(100), after: usage(300) }));
    const m = loopReviewMetrics(loop(runs));
    expect(m).toMatchObject({ tokensPerRun: 400, afterPerRun: 300 });
    const found = loopFindings(loop(runs)).find((f) => f.id === 'after');
    expect(found).toMatchObject({ severity: 'high', title: "75% of its tokens come after its runs' requests" });
    expect(ids(loop(runs.map((r) => ({ ...r, after: usage(10) }))))).not.toContain('after');
  });

  it("weighs a review from before the after-request count against the runs' own tokens since", () => {
    const since = loopReviewMetrics(loop(Array.from({ length: 6 }, (_, i) => run(i * 30, 10, { usage: usage(100), after: usage(300) }))));
    const { afterPerRun: _a, ...old } = { ...since, tokensPerRun: 120 };
    expect(reviewTokens(old, since)).toEqual({ before: 120, since: 100 });
    expect(reviewTokens({ ...since, tokensPerRun: 500 }, since)).toEqual({ before: 500, since: 400 });
  });

  it("says how much of a run is extra from Agent Manager Delux, by kind, once enough runs counted it", () => {
    const runs = Array.from({ length: 6 }, (_, i) =>
      // New tokens, and cache reads that count at CACHE_READ_FACTOR: 120 a run in all, of 1,000.
      run(i * 30, 10, {
        usage: usage(800),
        after: usage(200),
        managerNew: { 'loop run': 30, 'loop status': 10 },
        managerReads: { instructions: 30 / CACHE_READ_FACTOR, 'loop status': 50 / CACHE_READ_FACTOR },
        managerRequests: 50 / CACHE_READ_FACTOR,
      }),
    );
    expect(loopReviewMetrics(loop(runs)).managerShare).toBeCloseTo(0.12);
    expect(managerKinds(managerPart(runs)!)).toEqual([
      ['extra requests', 300],
      ['agentctl text', 240],
      ['CLAUDE.md section', 180],
    ]);
    expect(loopFindings(loop(runs)).find((f) => f.id === 'manager')).toMatchObject({
      severity: 'high',
      title: '12% of its tokens are extra, from Agent Manager Delux',
      detail:
        "About 120 tokens a run that it wouldn't use without the manager: extra requests 42%, agentctl text 33%, CLAUDE.md section 25%. " +
        'The agentctl calls that cost most, with the requests they add: agentctl loop status and agentctl loop run.',
    });
    expect(ids(loop(runs.map((r) => ({ ...r, managerNew: undefined, managerReads: { instructions: 20 / CACHE_READ_FACTOR } }))))).not.toContain('manager');
    // Too few runs counted it yet: no finding, and no share for runs that didn't count it.
    const without = ({ managerNew: _n, managerReads: _r, ...r }: LoopRun) => r;
    expect(ids(loop([...runs.slice(0, 3), ...runs.slice(3).map(without)]))).not.toContain('manager');
    expect(loopReviewMetrics(loop(runs.map(without))).managerShare ?? null).toBeNull();
    // Runs counted before cache reads were kept apart mixed the two: they show no share.
    expect(loopReviewMetrics(loop(runs.map((r) => ({ ...without(r), manager: { instructions: 30 } })))).managerShare ?? null).toBeNull();
  });
});

describe("a loop's sub-agents", () => {
  const sonnet = (output: number) => [{ model: 'claude-sonnet-5-5[1m]', input: 0, output, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 }];

  it('adds up how many a run starts, their time, and their part of its tokens by model', () => {
    const runs = [
      run(0, 10, { usage: usage(1000), subagents: { count: 2, seconds: 600, usage: [...usage(200), ...sonnet(600)] } }),
      run(30, 10, { usage: usage(1000) }),
      run(60, 10, { usage: usage(1000), subagents: { count: 1, usage: sonnet(200) } }),
    ];
    expect(subagentPart(runs, true)).toEqual({ runs: 3, count: 3, tokens: 1000, all: 3000, seconds: 600, timed: 2, byModel: [['claude-sonnet-5-5', 800], ['claude-opus-5-5', 200]] });
    // Before the loop was recounted, runs without them aren't known to have had none.
    expect(subagentPart(runs, false)).toMatchObject({ runs: 2, all: 2000 });
    expect(subagentPart([run(0, 10, { usage: usage(1000) })], false)).toBeNull();
    expect(modelShortName('claude-sonnet-5-5[1m]')).toBe('Sonnet 5.5');
    expect(modelShortName('gpt-x')).toBe('gpt-x');
  });
});

describe('withoutMoney', () => {
  it.each([
    ['A run uses 1.4M tokens ($2.24), even when idle.', 'A run uses 1.4M tokens, even when idle.'],
    ['It used 2M tokens (87¢) for 0.3 finished.', 'It used 2M tokens for 0.3 finished.'],
    ['2M tokens a run (about 40¢ of 87¢).', '2M tokens a run.'],
    ['At about 59¢ a run, those runs replay the context.', 'At about … a run, those runs replay the context.'],
    ['roughly 20–35¢ a waiting run', 'roughly … a waiting run'],
    ['roughly $5–8 a day', 'roughly … a day'],
    ['Nearly all of the $0.45-1.02 per run', 'Nearly all of the … per run'],
    ['roughly $1 a run, $20+ a day', 'roughly … a run, … a day'],
    ['Cost per run went from 41¢ to $1.12.', 'Cost per run went from … to ….'],
    ['1.3M tokens, 62s, 48% better', '1.3M tokens, 62s, 48% better'],
  ])('%s', (input, expected) => {
    expect(withoutMoney(input)).toBe(expected);
  });

  it('cleans every string in an answer', () => {
    expect(withoutMoneyDeep({ summary: 'about 21¢ each', n: 3, items: [{ why: '($1.49)' }] })).toEqual({ summary: 'about … each', n: 3, items: [{ why: '' }] });
  });
});

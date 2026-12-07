import { describe, expect, it } from 'vitest';
import { CACHE_READ_FACTOR, type LoopRun, type LoopView, type ReportingAgent, type ReportingResponse, type ReportingUsage, type TaskSummary, type TokenUsage } from '@agent-manager-delux/shared';
import { buildLoopCosts, perTask, perWorkRun } from '../src/lib/loopCosts';
import { switchedModel } from '../src/lib/loopModel';

const NOW = Date.parse('2026-12-07T18:00:00Z');
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();

const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
const SESSION = 'pc/claude/s1';
const OTHER = 'pc/claude/other';
const M = 1_000_000;
/** What a million cache reads count for: cache reads (calculated). */
const R = M * CACHE_READ_FACTOR;

/** A million cache-read tokens, unless told otherwise. */
const reads = (model: string, n = 1_000_000): TokenUsage => ({ model, input: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: n });

function agent(id: string, parentId: string | null = null): ReportingAgent {
  return { id, name: id, kind: 'claude-code', machine: 'pc', project: 'Vanworld', parentId, story: null, workType: null, model: null, lastSeen: iso(0) };
}

function use(agentId: string, hoursAgo: number, usage: TokenUsage[], loop?: string): ReportingUsage {
  return { agentId, at: iso(hoursAgo), usage, story: null, workType: null, ...(loop ? { loop } : {}) };
}

function run(hoursAgo: number, minutes: number, model: string, idle = false, usage: TokenUsage[] = []): LoopRun {
  return {
    id: `r${hoursAgo}`,
    agentId: SESSION,
    startedAt: iso(hoursAgo),
    endedAt: iso(hoursAgo - minutes / 60),
    note: null,
    idle,
    usage,
    engines: [{ model, effort: 'medium' }],
    results: 0,
  };
}

function loop(extra: Partial<LoopView> = {}): LoopView {
  return {
    id: 'L1',
    name: 'Bot loop',
    title: null,
    project: 'Vanworld',
    agentId: SESSION,
    cadenceSeconds: 1200,
    createdAt: iso(500),
    updatedAt: iso(0),
    lastRunAt: iso(1),
    runs: [],
    results: [],
    days: {},
    ...extra,
  } as unknown as LoopView;
}

function data(usage: ReportingUsage[], agents: ReportingAgent[] = [agent(SESSION), agent(`${SESSION}/sub1`, SESSION), agent(OTHER)]): ReportingResponse {
  return { now: new Date(NOW).toISOString(), days: 7, agents, turns: [], usage, results: [] };
}

// On Opus until 3 hours ago, then on Sonnet.
const usage = () => [
    use(SESSION, 5, [reads(OPUS)], 'L1'), // a run
    use(SESSION, 4.5, [reads(OPUS)]), // between runs
    use(`${SESSION}/sub1`, 4, [reads(OPUS, 2_000_000)]), // a sub-agent, untagged: it ended after the run
    use(SESSION, 2, [reads(SONNET)], 'L1'), // a run on Sonnet
    use(`${SESSION}/sub1`, 1.5, [reads(OPUS, 4_000_000)], 'L1'), // a sub-agent still on Opus
    use(OTHER, 1, [reads(OPUS)]), // not a loop's
];

describe('buildLoopCosts', () => {
  const runs = [run(2, 10, SONNET, false, [reads(SONNET)]), run(3, 5, SONNET, true), run(5, 30, OPUS, false, [reads(OPUS)])];

  it("counts a loop's runs, its session between runs and its sub-agents, by the model its session was on", () => {
    const r = buildLoopCosts(data(usage()), [loop({ runs })], null, { project: null, minutes: 24 * 60 });
    expect(r.loops).toHaveLength(1);
    const row = r.loops[0]!;
    expect(row.byKind.runs.tokens).toBeCloseTo(2 * R);
    expect(row.byKind.between.tokens).toBeCloseTo(R);
    expect(row.byKind.subagents.tokens).toBeCloseTo(6 * R);
    expect(r.all.tokens).toBeCloseTo(10 * R);
    expect(row.model).toBe(SONNET);
    const opus = row.byModel.find((m) => m.model === OPUS)!;
    const sonnet = row.byModel.find((m) => m.model === SONNET)!;
    expect(opus.spend.tokens).toBeCloseTo(4 * R);
    expect(sonnet.spend.tokens).toBeCloseTo(5 * R);
    expect(sonnet.subModels[OPUS]!.tokens).toBeCloseTo(4 * R);
    expect(opus.runs).toBe(1);
    expect(sonnet.runs).toBe(2);
    expect(sonnet.idleRuns).toBe(1);
    expect(sonnet.workHours).toBeCloseTo(10 / 60);
  });

  it('splits a model by the effort its runs ran at, and counts the loop once on it', () => {
    const high = { ...run(2, 10, SONNET, false, [reads(SONNET)]), engines: [{ model: SONNET, effort: 'high' }] };
    const r = buildLoopCosts(data(usage()), [loop({ runs: [high, run(3, 5, SONNET, true), run(5, 30, OPUS, false, [reads(OPUS)])] })], null, { project: null, minutes: 24 * 60 });
    const row = r.loops[0]!;
    expect(row.byModel.map((m) => `${m.model} ${m.effort}`)).toEqual([`${OPUS} medium`, `${SONNET} medium`, `${SONNET} high`]);
    expect(row.byModel.find((m) => m.effort === 'high')!.runs).toBe(1);
    // Its latest run's effort, and the reports since go with it.
    expect(row.effort).toBe('high');
    expect(row.byModel.find((m) => m.effort === 'high')!.byKind.subagents.tokens).toBeCloseTo(4 * R);
    expect(r.models.find((m) => m.model === SONNET)!.loops).toBe(1);
    expect(r.models.find((m) => m.model === SONNET)!.runs).toBe(2);
  });

  it("counts its sub-agents a run, and their time, from its kept runs", () => {
    const withSubs = (r: LoopRun, count: number, seconds?: number): LoopRun => ({ ...r, subagents: { count, ...(seconds !== undefined ? { seconds } : {}), usage: [] } });
    const kept = [withSubs(runs[0]!, 2, 600), withSubs(runs[1]!, 0), withSubs(runs[2]!, 1)];
    const row = buildLoopCosts(data(usage()), [loop({ runs: kept, subCountedAt: iso(10) } as Partial<LoopView>)], null, { project: null, minutes: 24 * 60 }).loops[0]!;
    expect(row.sub).toEqual({ runs: 3, count: 3, seconds: 600, timed: 2 });
    // Not recounted: only the runs that have them.
    const old = buildLoopCosts(data(usage()), [loop({ runs: [withSubs(runs[0]!, 2, 600), runs[1]!, runs[2]!] })], null, { project: null, minutes: 24 * 60 }).loops[0]!;
    expect(old.sub).toEqual({ runs: 1, count: 2, seconds: 600, timed: 2 });
  });

  it('flags sub-agents on a bigger model than the session, and splits by model', () => {
    const r = buildLoopCosts(data(usage()), [loop({ runs })], null, { project: null, minutes: 24 * 60 });
    const flag = r.loops[0]!.flags.find((f) => f.key === 'subagent-model')!;
    expect(flag.tokens).toBeCloseTo(4 * R);
    expect(flag.text).toBe("Opus 5.5: 80% of its tokens since it's been on Sonnet 5.5");
    // Most tokens first.
    const tokens = r.loops[0]!.flags.map((f) => f.tokens);
    expect(tokens).toEqual([...tokens].sort((a, b) => b - a));
    expect(r.models.map((m) => m.model)).toEqual([SONNET, OPUS]);
  });

  it('counts tokens per bucket by the model the session was on', () => {
    const r = buildLoopCosts(data(usage()), [loop({ runs })], null, { project: null, minutes: 24 * 60 });
    const sum = (model: string) => r.buckets.reduce((s, b) => s + (b.tokens[model] ?? 0), 0);
    expect(sum(OPUS)).toBeCloseTo(4 * R);
    expect(sum(SONNET)).toBeCloseTo(5 * R);
  });

  it("doesn't charge a session's later work to a loop it stopped running", () => {
    const later = [use(SESSION, 30, [reads(OPUS)], 'L1'), use(SESSION, 2, [reads(OPUS)])];
    const r = buildLoopCosts(data(later), [loop({ lastRunAt: iso(30) })], null, { project: null, minutes: 48 * 60 });
    expect(r.loops[0]!.byKind.between.tokens).toBe(0);
    expect(r.loops[0]!.spend.tokens).toBeCloseTo(R);
  });

  it('credits tasks to the model the loop was on when it closed them, and gives per task and per work run', () => {
    const tasks = [
      { id: 't1', project: 'Vanworld', status: 'done', doneAt: iso(1), createdAt: iso(10), startedAt: iso(2), loop: 'Bot loop', source: null } as unknown as TaskSummary,
      { id: 't2', project: 'Vanworld', status: 'done', doneAt: iso(4.8), createdAt: iso(10), startedAt: iso(6), loop: 'bot', source: null } as unknown as TaskSummary,
      { id: 't3', project: 'Vanworld', status: 'doing', doneAt: null, createdAt: iso(10), startedAt: iso(6), loop: 'bot', source: null } as unknown as TaskSummary,
    ];
    const r = buildLoopCosts(data(usage()), [loop({ runs })], tasks, { project: null, minutes: 24 * 60 });
    const row = r.loops[0]!;
    expect(row.tasks).toBe(2);
    expect(row.byModel.find((m) => m.model === SONNET)!.tasks).toBe(1);
    expect(row.byModel.find((m) => m.model === OPUS)!.tasks).toBe(1);
    expect(perTask(row, row.spend.tokens)).toBeCloseTo((9 * R) / 2);
    expect(perWorkRun(row, row.spend.tokens)).toBeCloseTo((9 * R) / 2);
    expect(r.models.find((m) => m.model === SONNET)!.tasks).toBe(1);
  });

  it('keeps to the period and the project', () => {
    const r = buildLoopCosts(data(usage()), [loop({ runs })], null, { project: null, minutes: 3 * 60 });
    expect(r.loops[0]!.byModel.map((m) => m.model)).toEqual([SONNET]);
    expect(buildLoopCosts(data(usage()), [loop({ runs })], null, { project: 'Elsewhere', minutes: 24 * 60 }).loops).toEqual([]);
  });

  it('fills in runs from the days before its oldest kept run', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ ...run(i * 0.5 + 0.5, 5, SONNET), id: `k${i}` }));
    const days = { '2026-12-05': { runs: 30, idleRuns: 10, runSeconds: 3600, statusSeconds: {}, statusCounts: {} } };
    const old = [use(SESSION, 60, [reads(OPUS)], 'L1'), ...usage()];
    const r = buildLoopCosts(data(old), [loop({ runs: many, days })], null, { project: null, minutes: 7 * 24 * 60 });
    const row = r.loops[0]!;
    expect(row.runs).toBe(70);
    expect(row.byModel.find((m) => m.model === OPUS)!.runs).toBe(30);
    expect(row.byModel.find((m) => m.model === OPUS)!.idleRuns).toBe(10);
  });
});

describe('switchedModel', () => {
  const settings = { runSettings: { model: OPUS, effort: 'medium' as const }, runSettingsAt: iso(30) };

  it('finds a session switched in place after running on the saved model', () => {
    const runs = [run(1, 5, SONNET), run(2, 5, OPUS), run(3, 5, OPUS)];
    expect(switchedModel({ runs, ...settings })).toEqual({ running: SONNET, saved: OPUS });
  });

  it("takes an alias as its models, and says nothing while the saved model hasn't reached the session", () => {
    expect(switchedModel({ runs: [run(1, 5, OPUS)], runSettings: { model: 'opus' }, runSettingsAt: iso(30) })).toBeNull();
    // Saved after its runs, none of them on it: waiting for a restart, not switched.
    expect(switchedModel({ runs: [run(1, 5, SONNET), run(2, 5, SONNET)], runSettings: { model: OPUS }, runSettingsAt: iso(10) })).toBeNull();
    expect(switchedModel({ runs: [run(1, 5, SONNET)], runSettings: { effort: 'medium' }, runSettingsAt: iso(30) })).toBeNull();
  });

  it('flags it on the Reporting tab, with the model to keep', () => {
    const runs = [run(2, 10, SONNET, false, [reads(SONNET)]), run(3, 5, SONNET, true), run(5, 30, OPUS, false, [reads(OPUS)])];
    const r = buildLoopCosts(data(usage()), [loop({ runs, ...settings })], null, { project: null, minutes: 24 * 60 });
    expect(r.loops[0]!.flags.find((f) => f.key === 'settings-model')).toMatchObject({ model: SONNET });
  });
});

describe('where the tokens go', () => {
  it('splits tokens by kind, cache reads (calculated), adding up to its tokens, and knows how long each model ran', () => {
    // cacheWrite counts the hour-long writes too.
    const mixed: TokenUsage = { model: OPUS, input: M, output: 2 * M, cacheWrite: 3 * M, cacheWrite1h: M, cacheRead: 4 * M };
    const r = buildLoopCosts(data([use(SESSION, 5, [mixed], 'L1'), use(SESSION, 2, [reads(OPUS)], 'L1')]), [loop()], null, { project: null, minutes: 24 * 60 });
    const m = r.models[0]!;
    expect(m.parts).toEqual({ input: M, output: 2 * M, writes: 3 * M, reads: expect.closeTo(5 * R, 5) });
    expect(m.writeTokens).toBe(3 * M);
    expect(m.cacheReads).toBe(5 * M);
    expect(m.spend.tokens).toBeCloseTo(m.parts.input + m.parts.output + m.parts.writes + m.parts.reads);
    expect(m.lastAt! - m.firstAt!).toBe(3 * 3_600_000);
  });

  it('counts a cache read at CACHE_READ_FACTOR in the tokens', () => {
    const r = buildLoopCosts(data([use(SESSION, 5, [{ model: OPUS, input: 1_000, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 50_000 }], 'L1')]), [loop()], null, { project: null, minutes: 24 * 60 });
    const row = r.loops[0]!;
    expect(row.spend.tokens).toBeCloseTo(1_000 + 50_000 * CACHE_READ_FACTOR);
    expect(row.byKind.runs.tokens).toBeCloseTo(1_000 + 50_000 * CACHE_READ_FACTOR);
    expect(r.all.tokens).toBeCloseTo(1_000 + 50_000 * CACHE_READ_FACTOR);
    expect(row.cacheReads).toBe(50_000);
  });

  it("counts the manager's own tokens, cache reads (calculated)", () => {
    const withManager = {
      ...use(SESSION, 5, [reads(OPUS)], 'L1'),
      manager: { model: OPUS, requests: 3, sources: [{ source: 'instructions', calls: 0, written: 0, added: 0, reread: 30_000 }, { source: 'done', calls: 1, written: 100, added: 400, reread: 2_000, extraTokens: 50_000 }] },
    };
    const r = buildLoopCosts(data([withManager]), [loop()], null, { project: null, minutes: 24 * 60 });
    const manager = 100 + 400 + (30_000 + 2_000 + 50_000) * CACHE_READ_FACTOR;
    expect(r.loops[0]!.managerTokens).toBeCloseTo(manager);
    expect(r.total.managerTokens).toBeCloseTo(manager);
  });

  it('flags a loop that writes its context to the cache again and again: writes against raw cache reads', () => {
    const flagsOf = (u: TokenUsage, l = loop()) => buildLoopCosts(data([use(SESSION, 5, [u], 'L1')]), [l], null, { project: null, minutes: 24 * 60 }).loops[0]!.flags;
    // Writes are 20% of what it writes and reads in the cache.
    const rewrites: TokenUsage = { model: OPUS, input: 0, output: 0, cacheWrite: 200_000, cacheWrite1h: 0, cacheRead: 800_000 };
    expect(flagsOf(rewrites).find((f) => f.key === 'writes')).toMatchObject({ tokens: 200_000, text: '20% of its cache tokens are writes' });
    expect(flagsOf(rewrites, loop({ cadenceSeconds: 2 * 3600 })).find((f) => f.key === 'writes')!.text).toBe('20% of its cache tokens are writes: it runs less often than the hour the cache keeps a context');
    // 5%: the cache holds its context, whatever share of its tokens the writes are.
    expect(flagsOf({ ...rewrites, cacheWrite: 50_000, cacheRead: 950_000 }).map((f) => f.key)).not.toContain('writes');
    // Right at the line.
    expect(flagsOf({ ...rewrites, cacheWrite: 150_000, cacheRead: 850_000 }).map((f) => f.key)).toContain('writes');
  });

  it('flags a loop whose sub-agents use most of its tokens', () => {
    const r = buildLoopCosts(data([use(SESSION, 5, [reads(OPUS)], 'L1'), use(`${SESSION}/sub1`, 4, [reads(OPUS, 3_000_000)])]), [loop()], null, { project: null, minutes: 24 * 60 });
    expect(r.loops[0]!.flags.map((f) => f.key)).toContain('subagents');
  });
});

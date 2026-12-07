import { describe, expect, it } from 'vitest';
import type { LoopRun, LoopView, ReportingAgent, ReportingResponse, ReportingUsage, TaskSummary, TokenUsage } from '@agent-manager-delux/shared';
import { buildLoopCosts, perTask, perWorkRun } from '../src/lib/loopCosts';

const NOW = Date.parse('2026-12-07T18:00:00Z');
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();

const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
const SESSION = 'pc/claude/s1';
const OTHER = 'pc/claude/other';

/** A million cache-read tokens: weighted 0.2 on Opus 5.5, 0.1 on Sonnet 5.5. */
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

describe('buildLoopCosts', () => {
  // On Opus until 3 hours ago, then on Sonnet.
  const usage = [
    use(SESSION, 5, [reads(OPUS)], 'L1'), // a run
    use(SESSION, 4.5, [reads(OPUS)]), // between runs
    use(`${SESSION}/sub1`, 4, [reads(OPUS, 2_000_000)]), // a sub-agent, untagged: it ended after the run
    use(SESSION, 2, [reads(SONNET)], 'L1'), // a run on Sonnet
    use(`${SESSION}/sub1`, 1.5, [reads(OPUS, 4_000_000)], 'L1'), // a sub-agent still on Opus
    use(OTHER, 1, [reads(OPUS)]), // not a loop's
  ];
  const runs = [run(2, 10, SONNET, false, [reads(SONNET)]), run(3, 5, SONNET, true), run(5, 30, OPUS, false, [reads(OPUS)])];

  it("counts a loop's runs, its session between runs and its sub-agents, by the model its session was on", () => {
    const r = buildLoopCosts(data(usage), [loop({ runs })], null, { project: null, minutes: 24 * 60 });
    expect(r.loops).toHaveLength(1);
    const row = r.loops[0]!;
    expect(row.byKind.runs.cost).toBeCloseTo(0.2 + 0.1);
    expect(row.byKind.between.cost).toBeCloseTo(0.2);
    expect(row.byKind.subagents.cost).toBeCloseTo(0.4 + 0.8);
    expect(r.all.cost).toBeCloseTo(0.2 + 0.2 + 0.4 + 0.1 + 0.8 + 0.2);
    expect(row.model).toBe(SONNET);
    const opus = row.byModel.find((m) => m.model === OPUS)!;
    const sonnet = row.byModel.find((m) => m.model === SONNET)!;
    expect(opus.spend.cost).toBeCloseTo(0.8);
    expect(sonnet.spend.cost).toBeCloseTo(0.9);
    expect(sonnet.subModels[OPUS]!.cost).toBeCloseTo(0.8);
    expect(opus.runs).toBe(1);
    expect(sonnet.runs).toBe(2);
    expect(sonnet.idleRuns).toBe(1);
    expect(sonnet.workHours).toBeCloseTo(10 / 60);
  });

  it('flags sub-agents on a pricier model than the session, and splits by model', () => {
    const r = buildLoopCosts(data(usage), [loop({ runs })], null, { project: null, minutes: 24 * 60 });
    const keys = r.loops[0]!.flags.map((f) => f.key);
    expect(keys).toContain('subagent-model');
    expect(r.models.map((m) => m.model).sort()).toEqual([OPUS, SONNET]);
  });

  it("doesn't charge a session's later work to a loop it stopped running", () => {
    const later = [use(SESSION, 30, [reads(OPUS)], 'L1'), use(SESSION, 2, [reads(OPUS)])];
    const r = buildLoopCosts(data(later), [loop({ lastRunAt: iso(30) })], null, { project: null, minutes: 48 * 60 });
    expect(r.loops[0]!.byKind.between.cost).toBe(0);
    expect(r.loops[0]!.spend.cost).toBeCloseTo(0.2);
  });

  it('credits tasks to the model the loop was on when it closed them, and gives per task and per work run', () => {
    const tasks = [
      { id: 't1', project: 'Vanworld', status: 'done', doneAt: iso(1), createdAt: iso(10), startedAt: iso(2), loop: 'Bot loop', source: null } as unknown as TaskSummary,
      { id: 't2', project: 'Vanworld', status: 'done', doneAt: iso(4.8), createdAt: iso(10), startedAt: iso(6), loop: 'bot', source: null } as unknown as TaskSummary,
      { id: 't3', project: 'Vanworld', status: 'doing', doneAt: null, createdAt: iso(10), startedAt: iso(6), loop: 'bot', source: null } as unknown as TaskSummary,
    ];
    const r = buildLoopCosts(data(usage), [loop({ runs })], tasks, { project: null, minutes: 24 * 60 });
    const row = r.loops[0]!;
    expect(row.tasks).toBe(2);
    expect(row.byModel.find((m) => m.model === SONNET)!.tasks).toBe(1);
    expect(row.byModel.find((m) => m.model === OPUS)!.tasks).toBe(1);
    expect(perTask(row, row.spend.cost)).toBeCloseTo(1.7 / 2);
    expect(perWorkRun(row, row.spend.cost)).toBeCloseTo(1.7 / 2);
    expect(r.models.find((m) => m.model === SONNET)!.tasks).toBe(1);
  });

  it('keeps to the period and the project', () => {
    const r = buildLoopCosts(data(usage), [loop({ runs })], null, { project: null, minutes: 3 * 60 });
    expect(r.loops[0]!.byModel.map((m) => m.model)).toEqual([SONNET]);
    expect(buildLoopCosts(data(usage), [loop({ runs })], null, { project: 'Elsewhere', minutes: 24 * 60 }).loops).toEqual([]);
  });

  it('fills in runs from the days before its oldest kept run', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ ...run(i * 0.5 + 0.5, 5, SONNET), id: `k${i}` }));
    const days = { '2026-12-05': { runs: 30, idleRuns: 10, runSeconds: 3600, statusSeconds: {}, statusCounts: {} } };
    const old = [use(SESSION, 60, [reads(OPUS)], 'L1'), ...usage];
    const r = buildLoopCosts(data(old), [loop({ runs: many, days })], null, { project: null, minutes: 7 * 24 * 60 });
    const row = r.loops[0]!;
    expect(row.runs).toBe(70);
    expect(row.byModel.find((m) => m.model === OPUS)!.runs).toBe(30);
    expect(row.byModel.find((m) => m.model === OPUS)!.idleRuns).toBe(10);
  });
});

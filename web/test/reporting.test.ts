import type { ReportingAgent, ReportingResponse } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { allowancePerDay, calibrate, MAX_20X_WEEKLY } from '../src/lib/plans';
import { buildRate, buildReport, formatCount, formatHours, RATE_SLICES } from '../src/lib/reporting';

const agent = (id: string, extra: Partial<ReportingAgent> = {}): ReportingAgent => ({
  id,
  name: id,
  kind: 'claude-code',
  machine: 'pc',
  project: 'game',
  parentId: null,
  story: null,
  workType: null,
  model: null,
  lastSeen: '2026-10-26T12:00:00.000Z',
  ...extra,
});
const tokens = (output: number) => [{ model: 'claude-opus-5-5', input: 0, output, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 }];

const data: ReportingResponse = {
  now: '2026-10-26T12:00:00.000Z',
  days: 7,
  agents: [
    agent('s1', { story: 'Level 3', workType: 'level-design' }),
    agent('s1/sub', { parentId: 's1', project: null }),
    agent('s2', { project: 'site', lastSeen: '2026-10-26T09:30:00.000Z' }),
  ],
  turns: [
    // Two hours of level design the agent named.
    { agentId: 's1', startedAt: '2026-10-25T10:00:00.000Z', endedAt: '2026-10-25T12:00:00.000Z', outcome: 'finished', prompt: 'Block it out', story: 'Level 3', workType: 'level-design' },
    // Still "running" on an agent that went silent at 09:30: counts to 09:30, not to now.
    { agentId: 's2', startedAt: '2026-10-26T09:00:00.000Z', endedAt: null, outcome: 'running', prompt: 'Add tests for the form', story: null, workType: null },
  ],
  usage: [
    { agentId: 's1', at: '2026-10-25T12:00:00.000Z', usage: tokens(1_000_000), story: 'Level 3', workType: 'level-design' },
    // A sub-agent's tokens go by its parent: the parent's project and work type.
    { agentId: 's1/sub', at: '2026-10-25T11:00:00.000Z', usage: tokens(500_000), story: null, workType: null },
  ],
  results: [{ agentId: 's1', at: '2026-10-25T12:00:00.000Z', title: 'Level 3 blockout', commitUrl: null, story: 'Level 3', workType: 'level-design' }],
};

describe('buildReport', () => {
  it("adds up the manager's extra tokens by source, project and day, as a share of the reports that counted them", () => {
    const manager = (reread: number, model = 'claude-opus-5-5') => ({
      model,
      requests: 4,
      sources: [
        { source: 'instructions', calls: 0, written: 0, added: 0, reread },
        { source: 'done', calls: 1, written: 100, added: 50, reread: 450 },
      ],
    });
    const extra = { source: 'loop status', calls: 1, written: 20, added: 10, reread: 0, extraRequests: 1, extraTokens: 2000 };
    const withManager: ReportingResponse = {
      ...data,
      usage: [
        ...data.usage,
        { agentId: 's1', at: '2026-10-26T10:00:00.000Z', usage: tokens(10_000), manager: manager(3000), story: null, workType: null },
        { agentId: 's2', at: '2026-10-26T11:00:00.000Z', usage: tokens(30_000), manager: manager(1000), story: null, workType: null },
      ],
    };
    const withExtra: ReportingResponse = {
      ...withManager,
      usage: [...withManager.usage, { agentId: 's1', at: '2026-10-26T12:00:00.000Z', usage: tokens(10_000), manager: { model: 'claude-opus-5-5', requests: 1, sources: [extra] }, story: null, workType: null }],
    };
    expect(buildReport(data, { project: null }).manager.counted).toBe(false);
    const m = buildReport(withManager, { project: null }).manager;
    expect(m).toMatchObject({ counted: true, tokens: 5200, sessionTokens: 40_000, requests: 8, calls: 2 });
    // Uncached only: what the agents wrote and agentctl printed, against the sessions' uncached tokens.
    expect(m).toMatchObject({ newTokens: 2 * (100 + 50), sessionNewTokens: 40_000 });
    expect(m.bySource.map((r) => [r.source, r.tokens, r.calls])).toEqual([
      ['instructions', 4000, 0],
      ['done', 1200, 2],
    ]);
    // Weighted like plan usage: written as output, added as cache writes, re-reads as cache reads.
    expect(m.bySource[1]!.cost).toBeCloseTo((2 * (100 * 20 + 50 * 4 * 1.25 + 450 * 0.2)) / 1e6);
    expect(m.byProject).toEqual([
      { project: 'game', tokens: 3600, sessionTokens: 10_000 },
      { project: 'site', tokens: 1600, sessionTokens: 30_000 },
    ]);
    // The chart counts uncached tokens only: command lines written and agentctl's output.
    expect(m.byDay.at(-1)).toEqual({ day: expect.any(String), written: 200, printed: 100 });
    // The project and model filters apply.
    expect(buildReport(withManager, { project: 'site' }).manager.tokens).toBe(1600);
    expect(buildReport(withManager, { project: null, model: 'claude-sonnet-5-5' }).manager.counted).toBe(false);
    // Extra requests: made only to carry on after an agentctl call on its own, weighted as cache reads.
    const e = buildReport(withExtra, { project: null }).manager;
    expect(e).toMatchObject({ tokens: 5200 + 2030, extraRequests: 1, extraTokens: 2000 });
    expect(e.bySource.find((r) => r.source === 'loop status')).toMatchObject({ extraRequests: 1, extraTokens: 2000, tokens: 2030 });
    expect(e.bySource.find((r) => r.source === 'loop status')!.cost).toBeCloseTo((20 * 20 + 10 * 4 * 1.25 + 2000 * 0.2) / 1e6);
    expect(e.byDay.at(-1)).toMatchObject({ written: 220, printed: 110 });
    // Their weighted part, for the share of plan usage the Extra requests card shows.
    expect(e.extraCost).toBeCloseTo((2000 * 0.2) / 1e6);
  });

  it('adds up hours and cost by kind of work, group and project', () => {
    const r = buildReport(data, { project: null });
    expect(r.totals).toMatchObject({ hours: 2.5, requests: 2, finished: 1, ended: 1, results: 1, tokens: 1_500_000 });
    expect(r.totals.cost).toBeCloseTo(30); // 1.5M output tokens at $20 per million
    expect(r.byType.map((t) => [t.type, t.hours])).toEqual([
      ['level-design', 2],
      ['testing', 0.5],
    ]);
    expect(r.byGroup).toEqual({ technical: 0.5, 'non-technical': 2, other: 0 });
    expect(r.costByGroup['non-technical']).toBeCloseTo(30);
    expect(r.byProject.map((p) => [p.project, p.hours])).toEqual([
      ['game', 2],
      ['site', 0.5],
    ]);
    expect(r.byDay).toHaveLength(7);
    expect(r.projects).toEqual(['game', 'site']);
  });

  it('keeps one model: its tokens, and the requests of agents on it', () => {
    const mixed: ReportingResponse = {
      ...data,
      agents: [agent('s1', { model: 'claude-opus-5-5[1m]' }), agent('s2', { project: 'site', model: 'claude-haiku-5-5' })],
      usage: [
        { agentId: 's1', at: '2026-10-25T12:00:00.000Z', usage: [...tokens(1000), { ...tokens(50)[0]!, model: 'claude-haiku-5-5' }], story: null, workType: null },
      ],
    };
    const r = buildReport(mixed, { project: null, model: 'claude-opus-5-5' });
    expect(r.totals).toMatchObject({ hours: 2, requests: 1, results: 1, tokens: 1000 });
    expect(r.byModel.map((m) => m.model)).toEqual(['claude-opus-5-5']);
    expect(r.costLast7Days).toBeGreaterThan(r.totals.cost); // the plan's week counts every model
  });

  it('keeps one project', () => {
    const r = buildReport(data, { project: 'site' });
    expect(r.totals).toMatchObject({ hours: 0.5, tokens: 0, results: 0 });
  });

  it('keeps the last hour of a day of data, with the part of each request inside it', () => {
    const day: ReportingResponse = {
      ...data,
      days: 1,
      turns: [
        // Ended before the hour: left out.
        { agentId: 's1', startedAt: '2026-10-26T09:00:00.000Z', endedAt: '2026-10-26T10:00:00.000Z', outcome: 'finished', prompt: null, story: null, workType: null },
        // Started before it: only the half hour inside counts.
        { agentId: 's1', startedAt: '2026-10-26T10:00:00.000Z', endedAt: '2026-10-26T11:30:00.000Z', outcome: 'finished', prompt: null, story: null, workType: null },
      ],
      usage: [
        { agentId: 's1', at: '2026-10-26T10:00:00.000Z', usage: tokens(1000), story: null, workType: null },
        { agentId: 's1', at: '2026-10-26T11:30:00.000Z', usage: tokens(200), story: null, workType: null },
      ],
      results: [],
    };
    const r = buildReport(day, { project: null, minutes: 60 });
    expect(r.totals).toMatchObject({ hours: 0.5, requests: 1, tokens: 200 });
    expect(r.bucket).toBe('minute');
    expect(r.byDay).toHaveLength(60);
    expect(r.byDay.reduce((sum, d) => sum + d.tokens, 0)).toBe(200);
    expect(r.costLast7Days).toBeCloseTo(0.024); // all 1,200 tokens, whatever the period
    expect(buildReport(day, { project: null, minutes: 1440 }).bucket).toBe('hour');
  });

  it("files requests by the story they ended on, not the session's story now", () => {
    const named: ReportingResponse = {
      ...data,
      // The session named its story only at the end.
      agents: [agent('s1', { name: 'game-01', story: '1715: Pad dead' }), agent('s1/sub', { parentId: 's1', project: null })],
      turns: [
        { agentId: 's1', startedAt: '2026-10-25T08:00:00.000Z', endedAt: '2026-10-25T10:00:00.000Z', outcome: 'finished', prompt: null, story: null, workType: null },
        { agentId: 's1', startedAt: '2026-10-25T11:00:00.000Z', endedAt: '2026-10-25T11:30:00.000Z', outcome: 'finished', prompt: null, story: '1715: Pad dead', workType: null },
      ],
      usage: [
        { agentId: 's1', at: '2026-10-25T10:00:00.000Z', usage: tokens(900), story: null, workType: null },
        // A sub-agent's tokens go to the story of the parent's request they came in.
        { agentId: 's1/sub', at: '2026-10-25T11:20:00.000Z', usage: tokens(100), story: null, workType: null },
      ],
    };
    const r = buildReport(named, { project: null });
    expect(r.stories.map((s) => [s.story, s.noStory, s.hours, s.tokens])).toEqual([
      ['game-01', true, 2, 900],
      ['1715: Pad dead', false, 0.5, 100],
    ]);
  });

  it('counts a request left waiting for days as 4 hours', () => {
    const stuck: ReportingResponse = {
      ...data,
      turns: [{ agentId: 's1', startedAt: '2026-10-22T10:00:00.000Z', endedAt: '2026-10-25T10:00:00.000Z', outcome: 'interrupted', prompt: null, story: 'Level 3', workType: null }],
    };
    expect(buildReport(stuck, { project: null }).totals.hours).toBe(4);
  });

  it('buckets long windows by week', () => {
    expect(buildReport({ ...data, days: 365 }, { project: null }).bucket).toBe('week');
  });
});

describe('buildRate', () => {
  const use = (model: string, part: Partial<ReturnType<typeof tokens>[number]>) => [{ ...tokens(0)[0]!, model, ...part }];
  const live: ReportingResponse = {
    ...data,
    days: 1,
    usage: [
      // Before the last 15 minutes: left out.
      { agentId: 's1', at: '2026-10-26T11:00:00.000Z', usage: tokens(9_000_000), story: null, workType: null },
      { agentId: 's1', at: '2026-10-26T11:50:00.000Z', usage: use('claude-opus-5-5', { input: 1000, cacheWrite: 1000, cacheRead: 8000, output: 500 }), story: null, workType: null },
      { agentId: 's1/sub', at: '2026-10-26T11:58:00.000Z', usage: use('claude-haiku-5-5', { output: 300 }), story: null, workType: null },
      { agentId: 's2', at: '2026-10-26T11:55:00.000Z', usage: tokens(1500), story: null, workType: null },
    ],
  };

  it('averages tokens in and out per minute over the rolling period', () => {
    const r = buildRate(live, { project: null, model: null, minutes: 15 });
    expect(r.inPerMin).toBeCloseTo(10_000 / 15);
    expect(r.cachedPerMin).toBeCloseTo(8000 / 15);
    expect(r.outPerMin).toBeCloseTo(2300 / 15);
    expect(r.agents).toBe(3);
    expect(r.models).toEqual(['claude-haiku-5-5', 'claude-opus-5-5']);
    expect(r.series).toHaveLength(RATE_SLICES);
    expect(r.series[0]).toMatchObject({ from: Date.parse('2026-10-26T11:45:00.000Z'), to: Date.parse('2026-10-26T11:45:30.000Z') });
    expect(r.series.at(-1)!.to).toBe(Date.parse(live.now));
    // The slices average back to the rate.
    expect(r.series.reduce((sum, s) => sum + s.out, 0) / RATE_SLICES).toBeCloseTo(r.outPerMin);
  });

  it('keeps one project (sub-agents go by their parent) or one model', () => {
    expect(buildRate(live, { project: 'game', model: null, minutes: 15 }).outPerMin).toBeCloseTo(800 / 15);
    const site = buildRate(live, { project: 'site', model: null, minutes: 15 });
    expect(site.outPerMin).toBeCloseTo(100);
    expect(site.costPerHour).toBeCloseTo(0.12); // 1,500 output tokens at $20 per million, four times an hour
    const haiku = buildRate(live, { project: null, model: 'claude-haiku-5-5', minutes: 15 });
    expect([haiku.inPerMin, haiku.outPerMin, haiku.agents]).toEqual([0, 20, 1]);
  });
});

describe('formatting', () => {
  it('reads well at every size', () => {
    expect([0.25, 2.5, 140].map(formatHours)).toEqual(['15 min', '2.5 h', '140 h']);
    expect([0, 4_200, 25_000, 1_500_000, 2_000_000_000].map(formatCount)).toEqual(['0', '4.2K', '25K', '1.5M', '2.0B']);
  });
});

describe('plans', () => {
  it("works out the weekly allowance from the % Claude shows, and spreads it over days", () => {
    expect(calibrate(120, 40)).toBe(300);
    expect(calibrate(0, 40)).toBeNull();
    expect(calibrate(120, 0)).toBeNull();
    expect(allowancePerDay({ weekly: 70 })).toBe(10);
    // Nothing set: the Claude Max 20x estimate.
    expect(allowancePerDay({ weekly: 0 })).toBe(MAX_20X_WEEKLY / 7);
  });
});

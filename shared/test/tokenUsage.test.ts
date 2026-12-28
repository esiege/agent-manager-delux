import { describe, expect, it } from 'vitest';
import {
  TOKEN_DIMENSIONS,
  addBreakdowns,
  capSources,
  emptyBands,
  sliceTokens,
  sourceTokens,
  sourceTree,
  sumTokens,
  tokenDimension,
  tokenFindings,
  tokenItems,
  tokenNumbers,
  tokenReviewFacts,
  tokenReviewMetrics,
  tokenSuggestionEffect,
  validateReport,
  type ReportingAgent,
  type TokenBreakdown,
  type TokenLoop,
  type TokenSource,
  type UsageData,
} from '../src';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const agent = (id: string, more: Partial<ReportingAgent> = {}): ReportingAgent => ({
  id, name: id, kind: 'claude-code', machine: 'pc', project: 'Game', parentId: null, story: null, workType: null, model: null, lastSeen: ago(0), ...more,
});
const used = (model: string, output: number, cacheWrite: number, cacheRead: number) => ({ model, input: 10, output, cacheWrite, cacheWrite1h: 0, cacheRead });
const LOOP = 'a'.repeat(32);
const loops: TokenLoop[] = [{ id: LOOP, name: 'Task loop', agentId: 's1', cadenceSeconds: 600, lastRunAt: ago(1), runs: [] }];
const data: UsageData = {
  agents: [agent('s1'), agent('s1/x', { name: 'Explore', project: null, parentId: 's1' }), agent('s2', { project: 'Site', machine: 'laptop' })],
  turns: [{ agentId: 's2', startedAt: ago(6), endedAt: ago(5), outcome: 'finished', prompt: null, story: 'T-9: Fix the menu', workType: null }],
  usage: [
    { agentId: 's1', at: ago(1), usage: [used('opus', 100, 890, 5000), used('haiku', 40, 50, 0)], story: 'T-1: Boss', workType: 'feature', loop: LOOP, effort: 'high' },
    { agentId: 's1/x', at: ago(1), usage: [used('haiku', 90, 900, 100)], story: null, workType: null },
    { agentId: 's2', at: ago(5), usage: [used('opus', 90, 1900, 700)], story: null, workType: null },
  ],
};

describe('token slices', () => {
  const items = tokenItems(data, loops);
  const by = (id: string) => sliceTokens(items, tokenDimension(id)!);

  it('put every token in exactly one row, whatever they are split by', () => {
    const all = sumTokens(items);
    expect(all).toMatchObject({ tokens: 4100, output: 320, input: 40, cacheWrite: 3740, cacheReads: 5800, reports: 3 });
    for (const a of TOKEN_DIMENSIONS) {
      for (const b of TOKEN_DIMENSIONS) {
        const rows = sliceTokens(items, a, b);
        expect(rows.reduce((n, r) => n + r.tokens, 0)).toBe(all.tokens);
        for (const r of rows) expect(r.parts.reduce((n, p) => n + p.tokens, 0)).toBe(r.tokens);
      }
    }
  });

  it('count sub-agents for their session and its loop, and a request for its story', () => {
    expect(by('project').map((r) => [r.label, r.tokens, r.reports])).toEqual([['Game', 2100, 2], ['Site', 2000, 1]]);
    expect(by('loop').map((r) => [r.label, r.tokens])).toEqual([['Task loop', 2100], ['Not a loop', 2000]]);
    expect(by('part').map((r) => r.key).sort()).toEqual(['loop-sub', 'run', 'session']);
    expect(by('subagent').find((r) => r.key === 'Explore')!.tokens).toBe(1000);
    expect(by('session')).toHaveLength(2);
    expect(by('story').map((r) => r.label)).toContain('T-9: Fix the menu');
    expect(by('effort').find((r) => r.key === 'high')!.tokens).toBe(1100);
  });

  it('keep to the project, model and period', () => {
    expect(sumTokens(tokenItems(data, loops, { project: 'Game', model: 'opus' }))).toMatchObject({ tokens: 1000, reports: 1 });
    expect(sumTokens(tokenItems(data, loops, { since: NOW - 2 * 3_600_000 })).tokens).toBe(2100);
  });
});

const src = (source: string, more: Partial<TokenSource> = {}): TokenSource => ({ source, calls: 1, written: 0, added: 0, reread: 0, largest: 0, ...more });
const parts = (sources: TokenSource[]): TokenBreakdown => ({ model: 'opus', effort: 'high', requests: 4, bands: emptyBands(), sources });

describe('token breakdowns', () => {
  it('add up as a tree and over time, and lose nothing when cut short', () => {
    const sources = [src('tool:Bash:git log', { added: 100 }), src('tool:Bash:node', { added: 50, written: 5 }), src('tool:Bash', { added: 7 }), src('thinking', { written: 30 })];
    const p = addBreakdowns([{ at: ago(1), breakdown: [parts(sources)] }, { at: ago(30), breakdown: [parts([src('tool:Read:.md', { added: 10 })])] }]);
    expect(p.tokens).toBe(202);
    expect(p.trend.map((t) => t.kinds)).toEqual([{ tool: 10 }, { tool: 162, thinking: 30 }]);
    const [tool] = sourceTree(p.sources);
    expect(tool).toMatchObject({ source: 'tool', added: 167, written: 5 });
    expect(tool!.children.map((c) => [c.source, sourceTokens(c), c.children.length])).toEqual([['tool:Bash', 162, 3], ['tool:Read', 10, 1]]);
    const many = Array.from({ length: 90 }, (_, i) => src(`tool:Bash:p${i}`, { added: i + 1 }));
    const cut = capSources(many, 60);
    expect(cut.length).toBeLessThanOrEqual(60);
    expect(cut.reduce((n, s) => n + sourceTokens(s), 0)).toBe((90 * 91) / 2);
  });

  it('come through a report, dropping what is not one, and never fail it', () => {
    const body = { agentId: 'pc/claude/s1', kind: 'claude-code', machine: 'pc', usage: [used('opus', 1, 1, 1)] };
    const ok = validateReport({ ...body, breakdown: [parts([src('tool:Read:.ts', { added: 5 }), src('C:\\secret\\x')]), 'no', { model: 4 }] });
    expect(ok.ok && ok.value.breakdown).toEqual([parts([src('tool:Read:.ts', { added: 5 })])]);
    const bad = validateReport({ ...body, breakdown: 'nonsense' });
    expect(bad.ok && bad.value.breakdown).toBeUndefined();
  });
});

describe('the review’s numbers', () => {
  it('find the largest leaks and say what each raises', () => {
    const p = addBreakdowns([{ at: ago(1), breakdown: [parts([src('rebuild:expired', { added: 1500, calls: 3 }), src('tool:Bash:node', { added: 600, largest: 400 })])] }]);
    const n = tokenNumbers(tokenItems(data, loops, { project: 'Game' }), p, 2, 1, NOW);
    const found = tokenFindings(n);
    expect(found.map((f) => f.id)).toEqual(expect.arrayContaining(['rebuilds', 'tools', 'one-loop', 'subagents']));
    expect(found.find((f) => f.id === 'rebuilds')).toMatchObject({ severity: 'high', title: '71% of tokens rebuild the cache' });
    const facts = tokenReviewFacts('Game', n);
    expect(facts).toContain('Finished work reported: 2');
    expect(facts).toContain('The cache had expired');
    const m = tokenReviewMetrics(n);
    expect(m).toMatchObject({ tokens: 2100, results: 2, reports: 2 });
    const effect = tokenSuggestionEffect({ ...m, points: 2 }, { ...m, tokens: 1050, points: 3 }, ago(24), null);
    expect(effect.enough).toBe(true);
    expect(effect.rows[0]).toMatchObject({ label: 'Tokens per effort point', after: 350 });
    expect(effect.rows[1]).toMatchObject({ before: 1050, after: 525, better: 'lower' });
  });

  it('say nothing of a project with no tokens', () => {
    const n = tokenNumbers([], addBreakdowns([]), 0, 7, NOW);
    expect(tokenFindings(n)).toEqual([]);
    expect(tokenReviewMetrics(n)).toMatchObject({ rebuildShare: null, context: null });
  });
});

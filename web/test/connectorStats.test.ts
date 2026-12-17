import { describe, expect, it } from 'vitest';
import type { ConnectorUseDay } from '@agent-manager-delux/shared';
import { baselines, beforeAfter, effectOf, headline, metrics } from '../src/lib/connectorStats';

const doc = (day: string, key: string, stats: Partial<ConnectorUseDay>): ConnectorUseDay => ({
  id: `${day}${key}`,
  day,
  kind: key === 'all:requests' ? 'all' : 'skill',
  name: key,
  key,
  project: 'Game',
  machine: 'pc',
  calls: 1,
  sessions: [],
  agents: [],
  loops: [],
  lastAt: `${day}T10:00:00Z`,
  ...stats,
});

describe('is it worth it?', () => {
  const usage = [
    doc('2026-12-10', 'all:requests', {
      requests: 10,
      tokens: 10_000,
      seconds: 6000,
      committed: 5,
      corrected: 4,
      interrupted: 2,
      steps: 100,
      toolCalls: 80,
      toolErrors: 16,
    }),
    doc('2026-12-10', 'skill:perf', {
      requests: 4,
      tokens: 2000,
      seconds: 1200,
      committed: 3,
      corrected: 0,
      interrupted: 0,
      steps: 20,
      toolCalls: 16,
      toolErrors: 0,
    }),
  ];

  it('sets the requests that used it against the rest, every number both sides have', () => {
    const e = effectOf([usage[1]!], baselines(usage));
    expect(e.enough).toBe(true);
    expect(e.others).toMatchObject({ requests: 6, corrected: 4, interrupted: 2 });
    const byLabel = Object.fromEntries(metrics(e).map((m) => [m.label, m]));
    expect(Object.keys(byLabel)).toEqual([
      'Tokens per request',
      'Minutes per request',
      'Ended in a commit',
      'Pushed back on next',
      'Cut off before done',
      'Steps per request',
      'Tool calls per request',
      'Tool calls that failed',
    ]);
    expect(byLabel['Pushed back on next']!.delta).toBeCloseTo(-4 / 6);
    // It leads with the numbers that moved most.
    expect(headline(e)).toEqual({ text: '−67 pts pushback · −62% tokens', tone: 'better' });
  });

  it("compares the project's requests before and since it was added", () => {
    const base = baselines([
      doc('2026-12-01', 'all:requests', { requests: 5, tokens: 5000 }),
      doc('2026-12-12', 'all:requests', { requests: 5, tokens: 2500 }),
    ]);
    const e = beforeAfter(base, new Set(['Game']), '2026-12-10');
    expect(e).toMatchObject({ enough: true, with: { requests: 5, tokens: 2500 }, others: { requests: 5, tokens: 5000 } });
    expect(beforeAfter(base, new Set(['Other']), '2026-12-10').enough).toBe(false);
  });
});

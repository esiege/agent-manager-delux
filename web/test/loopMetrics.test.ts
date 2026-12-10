import { LOOP_STATUSES, type AgentEvent, type LoopView } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { loopTotals, loopsTotals, runGoing, runParts, runSections, runSpanSeconds, statusColor, UNNAMED } from '../src/components/LoopMetrics';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const day = (runs: number, runSeconds: number, statusSeconds: Record<string, number> = {}, idleRuns = 0) => ({ runs, idleRuns, runSeconds, statusSeconds, statusCounts: {} });
const run = (startedAt: string, endedAt: string | null) => ({ id: startedAt, agentId: 'a', startedAt, endedAt, note: null, idle: false, usage: [], results: 0 });

const loop = {
  id: 'a'.repeat(32),
  name: 'Balance pass',
  createdAt: '2026-11-29T12:00:00.000Z',
  days: {
    '2026-11-20': day(9, 9000, { Build: 9000 }),
    '2026-11-29': day(2, 1800, { Build: 600, Locked: 900 }, 1),
    '2026-11-30': day(2, 600, { Build: 300 }),
  },
  runs: [run('2026-11-30T11:50:00Z', null), run('2026-11-30T10:00:00Z', '2026-11-30T10:10:00Z'), run('2026-11-29T20:00:00Z', '2026-11-29T20:20:00Z')],
  status: { name: 'Tests', since: '2026-11-30T11:55:00.000Z' },
} as unknown as LoopView;

describe('loopTotals', () => {
  it('adds up the days in the period, with the run and status going on now', () => {
    const t = loopTotals(loop, 7, NOW);
    expect(t).toMatchObject({ runs: 4, idleRuns: 1, runSeconds: 1800 + 600 + 600, aliveSeconds: 86_400, medianRunSeconds: 900 });
    // What no status was named for is the rest of the run time.
    expect(t.statuses).toEqual({ Build: 900, Locked: 900, Tests: 300, 'No status named': 900 });
  });

  it('keeps to the period', () => {
    const t = loopTotals(loop, 1, NOW);
    expect(t).toMatchObject({ runs: 2, runSeconds: 1200, aliveSeconds: 12 * 3600, medianRunSeconds: 600 });
    expect(loopTotals(loop, 30, NOW).runs).toBe(13);
  });

  it('counts a period under a day from the runs, cut to it', () => {
    const l = {
      ...loop,
      status: null,
      runs: [
        { ...run('2026-11-30T11:30:00Z', '2026-11-30T11:50:00Z'), segments: [{ name: 'Code', from: '2026-11-30T11:30:00Z', to: '2026-11-30T11:40:00Z' }, { name: 'Locked', from: '2026-11-30T11:40:00Z', to: '2026-11-30T11:50:00Z' }] },
        { ...run('2026-11-30T09:00:00Z', '2026-11-30T09:30:00Z'), idle: true, segments: [{ name: 'Orient', from: '2026-11-30T09:00:00Z', to: '2026-11-30T09:30:00Z' }] },
      ],
    } as unknown as LoopView;
    // The last 45 minutes: from 11:15, only the later run, and all of it.
    expect(loopTotals(l, 45 / 1440, NOW)).toMatchObject({ runs: 1, idleRuns: 0, runSeconds: 1200, statuses: { Code: 600, Locked: 600 }, medianRunSeconds: 1200 });
    // The last hour, from 11:00: still that run alone. Three hours: both, the earlier one idle.
    expect(loopTotals(l, 1 / 24, NOW).runs).toBe(1);
    expect(loopTotals(l, 3 / 24, NOW)).toMatchObject({ runs: 2, idleRuns: 1, runSeconds: 3000, statuses: { Code: 600, Locked: 600, Orient: 1800 } });
    // Cut: the last 15 minutes (from 11:45) hold 5 of its Locked minutes.
    expect(loopTotals(l, 15 / 1440, NOW).statuses).toEqual({ Locked: 300 });
  });
});

describe('runParts', () => {
  it('splits the run going now by status, the one it is in now included, with the rest unnamed', () => {
    const going = { ...loop.runs[0]!, statusSeconds: { Build: 120 } };
    const l = { ...loop, runs: [going, ...loop.runs.slice(1)] } as LoopView;
    expect(runParts(l, going, NOW)).toEqual([
      ['Tests', 300],
      ['Build', 120],
      ['No status named', 180],
    ]);
  });

  it('shows a finished run from before statuses were kept as unnamed, or, with nothing to do, as the check it made (Orient)', () => {
    const old = loop.runs[1]!;
    expect(runParts(loop, old, NOW)).toEqual([['No status named', 600]]);
    expect(runParts(loop, { ...old, idle: true }, NOW)).toEqual([['Orient', 600]]);
  });
});

describe('a run its session lost', () => {
  // Open since 11:00 in Code, but its request ended at 11:14 and its session went on without it.
  const lostRun = { ...run('2026-11-30T11:00:00Z', null), statusSeconds: { Plan: 60 }, segments: [{ name: 'Plan', from: '2026-11-30T11:00:00Z', to: '2026-11-30T11:01:00Z' }] };
  const lost = {
    ...loop,
    agentId: 'a',
    runs: [lostRun],
    status: { name: 'Code', since: '2026-11-30T11:01:00.000Z' },
    agentIdleAt: '2026-11-30T11:14:00.000Z',
    agentTurnStartedAt: '2026-11-30T11:00:00.000Z',
    days: { '2026-11-30': day(0, 0, { Plan: 60 }) },
  } as unknown as LoopView;

  it('counts the status it named only to the last it heard from it: the rest is unnamed', () => {
    expect(runParts(lost, lostRun, NOW)).toEqual([
      ['Plan', 60],
      ['No status named', 3540],
    ]);
    expect(runSections(lost, lostRun, [], NOW).map((s) => [s.name, (s.to - s.from) / 60_000])).toEqual([
      ['Plan', 1],
      ['No status named', 59],
    ]);
    expect(loopTotals(lost, 1, NOW).statuses).toEqual({ Plan: 60, 'No status named': 3540 });
  });

  it('counts it up to now while its session is still in its request', () => {
    const going = { ...lost, agentIdleAt: '2026-11-30T10:30:00.000Z' } as LoopView;
    expect(runParts(going, lostRun, NOW)).toEqual([
      ['Code', 3540],
      ['Plan', 60],
    ]);
  });
});

describe('jobs', () => {
  it('add their time to the run that queued them, past its end, and keep it going until they end', () => {
    const r = { ...run('2026-11-30T11:00:00Z', '2026-11-30T11:05:00Z'), statusSeconds: { Code: 300 }, segments: [{ name: 'Code', from: '2026-11-30T11:00:00Z', to: '2026-11-30T11:05:00Z' }] };
    const job = { id: 'j', runId: r.id, name: 'Build', state: 'running' as const, queuedAt: '2026-11-30T11:04:00Z', startedAt: '2026-11-30T11:50:00Z', endedAt: null };
    const l = { ...loop, runs: [r], jobs: [job], status: null } as unknown as LoopView;
    expect(runParts(l, r, NOW)).toEqual([
      ['Locked', 45 * 60],
      ['Build', 10 * 60],
      ['Code', 300],
    ]);
    expect(runGoing(l, r, NOW)).toBe(true);
    expect(runSpanSeconds(l, r, NOW)).toBe(3600);
    expect(runSections(l, r, [], NOW).map((s) => s.name)).toEqual(['Code', 'Locked', 'Build']);
    const done = { ...l, jobs: [{ ...job, state: 'done', endedAt: '2026-11-30T11:55:00Z' }] } as unknown as LoopView;
    expect(runGoing(done, r, NOW)).toBe(false);
    expect(runSpanSeconds(done, r, NOW)).toBe(55 * 60);
  });
});

describe('statuses kept from before names were checked', () => {
  it('show as their category, or Other when they were a sentence', () => {
    const l = {
      ...loop,
      days: { '2026-11-30': day(1, 900, { Build: 100, 'Build: finger-post letters fix': 200, 'G5 removal and glint fix queued behind the lock': 300 }) },
      runs: [],
      status: null,
    } as unknown as LoopView;
    expect(loopTotals(l, 1, NOW).statuses).toEqual({ Build: 300, Other: 300, 'No status named': 300 });
  });
});

describe('runSections', () => {
  const ev = (at: string, activity: string, result?: { title: string; commitUrl: string | null }) =>
    ({ id: at + activity, agentId: 'a', type: 'report', at, receivedAt: at, state: null, activity, result: result ?? null, link: null, details: null }) as AgentEvent;

  it('cuts a run into its stretches in order, with the gaps unnamed and each report under its stretch', () => {
    const r = {
      ...run('2026-11-30T10:00:00Z', '2026-11-30T10:10:00Z'),
      segments: [
        { name: 'Build', from: '2026-11-30T10:01:00Z', to: '2026-11-30T10:04:00Z' },
        { name: 'Tests', from: '2026-11-30T10:04:00Z', to: '2026-11-30T10:08:00Z' },
      ],
    };
    const sections = runSections(loop, r, [
      ev('2026-11-30T10:00:30Z', 'Reading the instructions'),
      ev('2026-11-30T10:02:00Z', 'Editing Ring.tsx'),
      ev('2026-11-30T10:02:10Z', 'Editing Ring.tsx'),
      ev('2026-11-30T10:03:00Z', 'Committing', { title: 'Ring by status', commitUrl: 'https://x.test/c' }),
      ev('2026-11-30T10:05:00Z', 'Running tests'),
      ev('2026-11-30T10:09:00Z', 'Reporting'),
    ], NOW);
    expect(sections.map((s) => [s.name, (s.to - s.from) / 60_000])).toEqual([
      ['No status named', 1],
      ['Build', 3],
      ['Tests', 4],
      ['No status named', 2],
    ]);
    expect(sections[1]!.lines.map((l) => [l.text, l.times, l.finished])).toEqual([
      ['Editing Ring.tsx', 2, false],
      ['Ring by status', 1, true],
    ]);
    expect(sections[3]!.lines.map((l) => l.text)).toEqual(['Reporting']);
  });
});

describe('status colors', () => {
  it('give each status its own color, whatever words a loop used for it', () => {
    expect(new Set(LOOP_STATUSES.map(statusColor)).size).toBe(LOOP_STATUSES.length);
    expect(statusColor('building')).toBe(statusColor('Build'));
    expect(statusColor('Build: finger-post letters fix')).toBe(statusColor('Build'));
  });

  it('follow the status, not its share of the hours: the same in every loop and period', () => {
    const docs = { ...loop, days: { '2026-11-30': day(3, 9000, { Docs: 8000, Build: 1000 }) } } as unknown as LoopView;
    expect(loopsTotals([docs], 7, NOW).colorOf('Docs')).toBe(loopsTotals([loop], 7, NOW).colorOf('Docs'));
    expect(loopsTotals([docs], 1, NOW).colorOf('Build')).toBe(statusColor('Build'));
  });

  it('give anything else one color of its own, and unnamed time grey', () => {
    expect(statusColor('Import')).toBe(statusColor('Other'));
    expect(LOOP_STATUSES.map(statusColor)).not.toContain(statusColor('Other'));
    expect(statusColor(UNNAMED)).toBe('var(--am-series-other)');
  });
});

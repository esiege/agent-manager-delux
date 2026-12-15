import { describe, expect, it } from 'vitest';
import type { LoopView, TaskSummary } from '@agent-manager-delux/shared';
import { OTHER, closedSeriesOf, closerName, closerOf, loopIndex, loopWords, taskLoopMetrics, taskWorkers } from '../src/lib/taskLoops';

const NOW = Date.parse('2026-12-04T18:30:00Z');
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();

function loop(id: string, name: string, extra: Partial<LoopView> = {}): LoopView {
  return {
    id,
    name,
    title: null,
    project: 'Vanworld',
    createdAt: iso(500),
    runs: [],
    results: [],
    days: {},
    ...extra,
  } as unknown as LoopView;
}

let n = 0;
function task(extra: Partial<TaskSummary>): TaskSummary {
  n++;
  return {
    id: `t${n}`,
    project: 'Vanworld',
    key: `T-${n}`,
    title: `Task ${n}`,
    bodyChars: 0,
    status: 'done',
    type: null,
    group: null,
    source: null,
    note: null,
    agentId: null,
    agentName: null,
    createdAt: iso(48),
    updatedAt: iso(1),
    startedAt: null,
    doneAt: iso(1),
    keyName: null,
    ...extra,
  };
}

const run = (agentId: string, from: number, to: number | null) => ({ id: `r${from}`, agentId, startedAt: iso(from), endedAt: to === null ? null : iso(to), usage: [], results: 0, idle: false, note: null });

describe('which loop closed a task', () => {
  const boss = loop('boss', 'Boss loop', { results: [{ at: iso(2), agentId: 's1', title: 'Boss tasks done', commitUrl: 'https://github.com/o/r/commit/abcdef1234567890' }] });
  const level = loop('level', 'Level loop', { title: 'Levels', runs: [run('s2', 3, 2)] as LoopView['runs'] });
  const taskLoop = loop('task', 'Task loop', { runs: [run('s3', 5, null)] as LoopView['runs'] });
  const idx = loopIndex([boss, level, taskLoop]);

  it('matches loop names without "loop", in any case, by name or title', () => {
    expect(loopWords('Boss Loop')).toBe('boss');
    expect(loopWords('task-loop')).toBe('task');
    expect(closerOf(task({ loop: 'boss' }), idx, NOW)).toMatchObject({ kind: 'loop', loop: { id: 'boss' } });
    expect(closerOf(task({ loop: 'levels' }), idx, NOW)).toMatchObject({ kind: 'loop', loop: { id: 'level' } });
    // A loop the manager doesn't know is still named.
    expect(closerName(closerOf(task({ loop: 'weapon' }), idx, NOW))).toBe('weapon');
  });

  it("goes by the commit a loop reported, then by the one loop running when a file got to done, then by the session's loop", () => {
    expect(closerOf(task({ commit: 'abcdef1999' }), idx, NOW)).toMatchObject({ kind: 'loop', loop: { id: 'boss' } });
    // Only the Task loop was running 4 hours ago; 2.5 hours ago the Level loop was too.
    expect(closerOf(task({ importedDone: false, doneAt: iso(4) }), idx, NOW)).toMatchObject({ kind: 'loop', loop: { id: 'task' } });
    expect(closerName(closerOf(task({ importedDone: false, doneAt: iso(2.5) }), idx, NOW))).toBe('From the files');
    expect(closerOf(task({ agentId: 's2', agentName: 'Vanworld-s2', doneAt: iso(2.5) }), idx, NOW)).toMatchObject({ kind: 'loop', loop: { id: 'level' } });
    expect(closerName(closerOf(task({ agentId: 's2', agentName: 'Vanworld-s2', doneAt: iso(10) }), idx, NOW))).toBe('Vanworld-s2');
    expect(closerName(closerOf(task({}), idx, NOW))).toBe('You');
  });
});

describe('what each loop did', () => {
  it('counts what each loop closed per hour and has in progress, with its run time and tokens, colored by the most closed ever', () => {
    const today = new Date(NOW).toISOString().slice(0, 10);
    const boss = loop('boss', 'Boss loop', { createdAt: iso(400), days: { [today]: { runs: 3, idleRuns: 0, runSeconds: 5400, statusSeconds: {}, statusCounts: {}, tokens: 900_000 } } });
    const taskLoop = loop('task', 'Task loop', { createdAt: iso(300), runs: [run('s3', 2, null)] as LoopView['runs'] });
    const tasks = [
      task({ loop: 'boss', doneAt: iso(1.2) }),
      task({ loop: 'boss', doneAt: iso(1.1) }),
      task({ loop: 'Task loop', doneAt: iso(3.5) }),
      task({ loop: 'Task loop', doneAt: iso(100) }),
      task({ loop: 'Task loop', doneAt: iso(120) }),
      task({ status: 'doing', agentId: 's3', doneAt: null }),
      task({ doneAt: iso(2) }),
    ];
    const m = taskLoopMetrics(tasks, [boss, taskLoop], 1, NOW, 'tasks');
    expect(m.rows.map((r) => [r.loop.id, r.closed, r.closedEver, r.doing])).toEqual([
      ['boss', 2, 2, 0],
      ['task', 1, 3, 1],
    ]);
    expect(m.rows[0]).toMatchObject({ runs: 3, runSeconds: 5400, tokens: 900_000, tokensPartial: false });
    // The Task loop's run going now counts up to now; its days say nothing of tokens.
    expect(m.rows[1]!.runSeconds).toBe(7200);
    expect(m.rows[1]!.tokens).toBeNull();
    expect(m.others).toEqual([{ key: 'you', name: 'You', closed: 1 }]);
    // Each hour of the last 24; colors by the most closed ever, so the Task loop is first.
    expect(m.unit).toBe('hour');
    expect(m.buckets).toHaveLength(24);
    expect(m.series.map((s) => [s.key, s.color])).toEqual([
      ['task', 'var(--am-loop-1)'],
      ['boss', 'var(--am-loop-2)'],
      ['other', 'var(--am-series-other)'],
    ]);
    const total = m.buckets.reduce((s, b) => s + Object.values(b.counts).reduce((a, c) => a + c, 0), 0);
    expect(total).toBe(4);
    expect(m.buckets.at(-2)!.counts).toEqual({ boss: 2 });
    // In points, the same tasks: boss's two weigh 5 and 3, the rest have none.
    const pts = taskLoopMetrics(tasks.map((t, i) => (i === 0 ? { ...t, points: 5 as const } : i === 1 ? { ...t, points: 3 as const } : t)), [boss, taskLoop], 1, NOW);
    expect(pts.rows.map((r) => [r.loop.id, r.closed, r.closedTasks])).toEqual([
      ['boss', 8, 2],
      ['task', 0, 1],
    ]);
    expect(pts.buckets.at(-2)!.counts).toEqual({ boss: 8 });
    // A week or a month: a bar a day, as the Metrics view's other charts.
    const week = taskLoopMetrics(tasks, [boss, taskLoop], 7, NOW, 'tasks');
    expect(week.unit).toBe('day');
    expect(week.buckets).toHaveLength(7);
    expect(week.buckets.reduce((s, b) => s + Object.values(b.counts).reduce((a, c) => a + c, 0), 0)).toBe(6);
    expect(taskLoopMetrics(tasks, [boss, taskLoop], 30, NOW).unit).toBe('day');
  });

  it("weighs a loop's tokens in all: its runs', and those counted after them", () => {
    const today = new Date(NOW).toISOString().slice(0, 10);
    const boss = loop('boss', 'Boss loop', { days: { [today]: { runs: 3, idleRuns: 0, runSeconds: 5400, statusSeconds: {}, statusCounts: {}, tokens: 900_000, afterTokens: 600_000 } } });
    const m = taskLoopMetrics([task({ loop: 'boss', doneAt: iso(1) })], [boss], 1, NOW);
    expect(m.rows[0]!.tokens).toBe(1_500_000);
  });

  it('counts the last hour from the runs kept, by 5 minutes, when they reach back that far', () => {
    const today = new Date(NOW).toISOString().slice(0, 10);
    const usage = (input: number) => [{ model: 'claude-sonnet-5-5', input, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 99_999 }];
    const runs = [
      // All inside the hour; half in it (it started 1.5 h ago); before it.
      { ...run('s1', 0.5, 0.25), usage: usage(2000) },
      { ...run('s1', 1.5, 0.75), usage: usage(4500) },
      { ...run('s1', 3, 2), usage: usage(7000) },
    ];
    const days = { [today]: { runs: 10, idleRuns: 0, runSeconds: 36_000, statusSeconds: {}, statusCounts: {}, tokens: 9_000_000 } };
    const boss = loop('boss', 'Boss loop', { runs: runs as unknown as LoopView['runs'], runCount: 3, days });
    const m = taskLoopMetrics([task({ loop: 'boss', doneAt: iso(0.2) })], [boss], 1 / 24, NOW);
    expect(m.unit).toBe('min5');
    expect(m.buckets).toHaveLength(12);
    // 55 minutes back: the 1.5 h run counts for its last 10 of 45 minutes.
    expect(m.rows[0]).toMatchObject({ runs: 1, runSeconds: 1500, tokens: 3000, tokensPartial: false });
    // Kept runs that don't reach back: the day, for its share of the part gone by.
    const older = loop('boss', 'Boss loop', { runs: runs.slice(0, 1) as unknown as LoopView['runs'], runCount: 50, days });
    const byDay = taskLoopMetrics([task({ loop: 'boss', doneAt: iso(0.2) })], [older], 1 / 24, NOW).rows[0]!;
    expect(byDay.runs).toBe(Math.round(10 * (55 / 60 / 18.5)));
  });
});

describe("a segment of the loops chart, for the board", () => {
  it("puts each finished task in the chart's series: its loop's while the loop has a color, else Other", () => {
    const loops = Array.from({ length: 9 }, (_, i) => loop(`l${i}`, `L${i} loop`, { createdAt: iso(500 - i) }));
    // l0 closed the most, l8 the fewest: l7 and l8 are past the palette.
    const tasks = loops.flatMap((l, i) => Array.from({ length: 9 - i }, () => task({ loop: l.name })));
    const open = task({ status: 'doing', loop: 'L0' });
    const byPerson = task({});
    const all = [...tasks, open, byPerson];
    const seriesOf = closedSeriesOf(all, loops, NOW);
    const lm = taskLoopMetrics(all, loops, 1, NOW, 'tasks');
    expect(lm.series.map((s) => s.key)).toEqual(['l0', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6', OTHER]);
    expect(seriesOf(tasks[0]!)).toBe('l0');
    expect(seriesOf(tasks.find((t) => t.loop === 'L8 loop')!)).toBe(OTHER);
    expect(seriesOf(byPerson)).toBe(OTHER);
    expect(seriesOf(open)).toBeNull();
    // What the chart counts for each series is what the board shows for it.
    const counted = (key: string) => lm.buckets.reduce((s, b) => s + (b.counts[key] ?? 0), 0);
    for (const s of lm.series) expect(all.filter((t) => seriesOf(t) === s.key).length).toBe(counted(s.key));
  });
});

describe('the loops that worked on a task, for its page', () => {
  const dev = loop('dev', 'Dev loop', { title: 'Dev-Optimize loop', agentId: 's-dev', results: [{ at: iso(2), agentId: 's-dev', title: 'T-900: the tree build hung', commitUrl: null }] } as Partial<LoopView>);
  const bot = loop('bot', 'Bot loop', { agentId: 's-bot', results: [{ at: iso(5), agentId: 's-bot', title: 'T-900 tests pass again', commitUrl: null }] } as Partial<LoopView>);
  const other = loop('other', 'Other loop', { agentId: 's-other', project: 'Elsewhere', results: [{ at: iso(1), agentId: 's-other', title: 'T-900: not this project', commitUrl: null }] } as Partial<LoopView>);
  const idx = loopIndex([dev, bot, other]);

  it('puts the loop it names first, then other loops whose finished work names it', () => {
    const w = taskWorkers(task({ key: 'T-900', status: 'doing', doneAt: null, loop: 'dev' }), idx, NOW);
    expect(w.map((x) => x.loop.id)).toEqual(['dev', 'bot']);
    expect(w[0]!.work).toMatchObject({ title: 'T-900: the tree build hung' });
  });

  it("finds the loop by the session that last changed it, when the task names none", () => {
    const w = taskWorkers(task({ key: 'T-901', status: 'doing', doneAt: null, agentId: 's-bot', agentName: 'Vanworld-b0t' }), idx, NOW);
    expect(w.map((x) => x.loop.id)).toEqual(['bot']);
    expect(w[0]!.work).toBeNull();
  });

  it("doesn't take the session's loop for a task from a file, nor loops of other projects", () => {
    expect(taskWorkers(task({ key: 'T-902', status: 'new', doneAt: null, agentId: 's-bot', source: 'tasks/T-902.md' }), idx, NOW)).toEqual([]);
  });
});

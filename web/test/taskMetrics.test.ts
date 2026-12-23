import { describe, expect, it } from 'vitest';
import { doneDateUnknown, type TaskSummary } from '@agent-manager-delux/shared';
import { bucketFor, formatSpan, hasTopic, inProgressHoursOf, parsePeriod, periodLabel, periodParts, taskKind, taskMetrics, topicStem, topicWords, waitHoursOf } from '../src/lib/taskMetrics';

/** Local times, so day buckets don't depend on the time zone the tests run in. */
const local = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
const NOW = new Date(2026, 11, 4, 15).getTime(); // Dec 4, 3 pm

const task = (key: string, status: TaskSummary['status'], extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id: key,
  project: 'Vanworld',
  key,
  title: `Task ${key}`,
  bodyChars: 0,
  status,
  type: null,
  group: null,
  source: null,
  note: null,
  agentId: null,
  agentName: null,
  createdAt: local(2026, 12, 1),
  updatedAt: local(2026, 12, 1),
  startedAt: null,
  doneAt: null,
  keyName: null,
  ...extra,
});

describe('doneDateUnknown', () => {
  it('spots a task imported straight into Done, and trusts the flag when there is one', () => {
    const imported = task('T-1', 'done', { source: 'Tasks/1.md', createdAt: local(2026, 12, 4), doneAt: local(2026, 12, 4) });
    expect(doneDateUnknown(imported)).toBe(true);
    expect(doneDateUnknown({ ...imported, importedDone: false })).toBe(false);
    expect(doneDateUnknown({ ...imported, source: null })).toBe(false);
    expect(doneDateUnknown({ ...imported, startedAt: local(2026, 12, 3) })).toBe(false);
    expect(doneDateUnknown({ ...imported, status: 'new', doneAt: null })).toBe(false);
  });
});

describe('taskMetrics', () => {
  const tasks = [
    // Added Dec 1, started Dec 2, done Dec 3 (week).
    task('T-1', 'done', { startedAt: local(2026, 12, 2), doneAt: local(2026, 12, 3) }),
    // Done today, never started here.
    task('T-2', 'done', { createdAt: local(2026, 12, 4, 9), doneAt: local(2026, 12, 4, 10) }),
    // Done before the 7 days.
    task('T-3', 'done', { createdAt: local(2026, 11, 20), doneAt: local(2026, 11, 25) }),
    task('T-4', 'doing', { startedAt: local(2026, 12, 4, 8) }),
    task('T-5', 'blocked', { startedAt: local(2026, 12, 2) }),
    task('T-6', 'new', { createdAt: local(2026, 10, 1) }),
    task('T-7', 'dropped', { doneAt: local(2026, 12, 2) }),
    // Imported already done today: no date for when.
    task('T-8', 'done', { source: 'Tasks/8.md', createdAt: local(2026, 12, 4, 11), doneAt: local(2026, 12, 4, 11) }),
  ];
  const m = taskMetrics(tasks, 7, NOW, 'tasks');

  it('counts what got done, added and is open', () => {
    expect(m.totals.done).toBe(2);
    expect(m.totals.donePrev).toBe(1);
    // T-3 and T-6 were added before; T-8 came in done.
    expect(m.totals.added).toBe(5);
    expect(m.totals.dropped).toBe(1);
    expect(m.totals).toMatchObject({ waiting: 1, doing: 1, blocked: 1, allDone: 4, counted: 7, undated: 1 });
  });

  it('takes medians from added and from started', () => {
    // T-1: 48 h from added, 24 h from started; T-2: 1 h from added, never started.
    expect(m.totals.leadHours).toBeCloseTo(24.5);
    expect(m.totals.cycleHours).toBeCloseTo(24);
    expect(m.totals.cycleCount).toBe(1);
  });

  it('puts each day of the period in a row, with what was added and done that day', () => {
    expect(m.bucket).toBe('day');
    expect(m.periods.map((p) => p.key)).toEqual(['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
    const day = (key: string) => m.periods.find((p) => p.key === key)!;
    expect(day('2026-12-03').done).toBe(1);
    expect(day('2026-12-04')).toMatchObject({ done: 1, added: 1 });
    expect(day('2026-12-01').added).toBe(4);
  });

  it('shows the backlog at each day’s end, with an imported done task done from when it arrived', () => {
    const end = (key: string) => m.flow.find((f) => f.key === key)!;
    // Dec 1: T-3 done; T-1, T-4, T-5, T-6 and T-7 waiting.
    expect(end('2026-12-01')).toMatchObject({ done: 1, doing: 0, waiting: 5 });
    // Dec 2: T-1 and T-5 started; T-7 dropped.
    expect(end('2026-12-02')).toMatchObject({ done: 1, doing: 2, waiting: 2 });
    // Now: T-1, T-2, T-3 and T-8 done; T-4 and T-5 going; T-6 waiting.
    expect(end('2026-12-04')).toMatchObject({ done: 4, doing: 2, waiting: 1 });
  });

  it('bins time to done and the open tasks’ age', () => {
    expect(m.spans.find((b) => b.label === '1–8 h')!.count).toBe(1);
    expect(m.spans.find((b) => b.label === '1–3 d')!.count).toBe(1);
    expect(m.ages.find((b) => b.label === 'Under a day')).toMatchObject({ waiting: 0, doing: 0, blocked: 0 });
    expect(m.ages.find((b) => b.label === '1–7 days')).toMatchObject({ doing: 1, blocked: 1 });
    expect(m.ages.find((b) => b.label === '1–3 months')).toMatchObject({ waiting: 1 });
  });

  it('lists what got done, latest first, without the undated ones', () => {
    expect(m.recent.map((t) => t.key)).toEqual(['T-2', 'T-1']);
  });

  it('goes by week over longer periods', () => {
    const year = taskMetrics(tasks, 365, NOW, 'tasks');
    expect(year.bucket).toBe('week');
    // Weeks start on Monday: Dec 4, 2026 is a Friday.
    expect(year.periods.at(-1)!.key).toBe('2026-11-30');
    expect(year.periods.at(-1)!.done).toBe(2);
    expect(year.totals.done).toBe(3);
  });
});

describe('areas of focus', () => {
  it('sorts tasks by the kind they say, or guesses from the title', () => {
    expect(taskKind({ type: 'art', title: 'Anything', group: null })).toEqual({ type: 'art', guessed: false });
    expect(taskKind({ type: null, title: 'Crash swapping into a new Clunk', group: null })).toEqual({ type: 'bugfix', guessed: true });
    expect(taskKind({ type: null, title: 'Boss: the Iguanacrane', group: null })).toEqual({ type: 'feature', guessed: true });
  });

  it('finds topics in titles, singular and plural together', () => {
    expect(topicWords('1824: Or revamp the spiral tower at 809, 6998: half the spiral')).toEqual(['revamp', 'spiral', 'tower', 'half']);
    expect(topicWords("O-008: The Dromedolly's dens")).toEqual(['dromedolly', 'dens']);
    expect(['dens', 'bosses', 'enemies', 'bus', 'class', 'den'].map(topicStem)).toEqual(['den', 'boss', 'enemy', 'bus', 'class', 'den']);
    const m = taskMetrics(
      [
        task('T-1', 'done', { title: 'Ferretrike dens in the Suburbs', doneAt: local(2026, 12, 3) }),
        task('T-2', 'new', { title: 'Magrader dens (Paris)' }),
        task('T-3', 'doing', { title: 'A den for the Swandalo' }),
        task('T-4', 'new', { title: 'Boss attacks' }),
        task('T-5', 'dropped', { title: 'Old dens' }),
      ],
      7,
      NOW,
      'tasks',
    );
    expect(m.topics).toEqual([{ name: 'dens', stem: 'den', done: 1, doing: 1, blocked: 0, waiting: 1, doneInPeriod: 1, tasks: 3 }]);
    expect(hasTopic('A den for the Swandalo', 'den')).toBe(true);
    expect(hasTopic('A garden for the Swandalo', 'den')).toBe(false);
  });

  it('counts groups and projects', () => {
    const m = taskMetrics(
      [task('T-1', 'done', { group: 'Sprint 2', doneAt: local(2026, 12, 3) }), task('T-2', 'new', { group: 'Sprint 10' }), task('T-3', 'new', { group: 'Sprint 2', project: 'Shroomancer' })],
      7,
      NOW,
      'tasks',
    );
    expect(m.groups.map((g) => [g.name, g.done, g.waiting])).toEqual([
      ['Sprint 2', 1, 1],
      ['Sprint 10', 0, 1],
    ]);
    expect(m.projects.map((p) => p.name)).toEqual(['Vanworld', 'Shroomancer']);
  });
});

describe('effort points', () => {
  const tasks = [
    task('T-1', 'done', { points: 5, startedAt: local(2026, 12, 2), doneAt: local(2026, 12, 3) }),
    task('T-2', 'done', { points: 1, pointsGuessed: true, createdAt: local(2026, 12, 4, 9), doneAt: local(2026, 12, 4, 10) }),
    task('T-3', 'done', { createdAt: local(2026, 12, 2), doneAt: local(2026, 12, 3) }),
    task('T-4', 'doing', { points: 8, startedAt: local(2026, 12, 4, 8) }),
    task('T-5', 'new', { points: 3 }),
    task('T-6', 'dropped', { doneAt: local(2026, 12, 2) }),
  ];

  it('counts points by default, a task with none as 0, and says how many have none or a guess', () => {
    const m = taskMetrics(tasks, 7, NOW);
    expect(m.measure).toBe('points');
    expect(m.totals).toMatchObject({ done: 6, doneTasks: 3, doing: 8, waiting: 3, allDone: 6, counted: 17, unestimated: 1, guessed: 1 });
    expect(m.periods.reduce((s, p) => s + p.done, 0)).toBe(6);
    expect(m.flow.at(-1)).toMatchObject({ done: 6, doing: 8, waiting: 3 });
    expect(m.spans.reduce((s, b) => s + b.count, 0)).toBe(6);
    expect(m.projects[0]).toMatchObject({ name: 'Vanworld', done: 6, doing: 8, waiting: 3, tasks: 5 });
  });

  it('counts tasks when asked', () => {
    const m = taskMetrics(tasks, 7, NOW, 'tasks');
    expect(m.totals).toMatchObject({ done: 3, doneTasks: 3, doing: 1, waiting: 1, counted: 5, unestimated: 1 });
  });
});

describe('formatSpan', () => {
  it('reads as minutes, hours, days or weeks', () => {
    expect([null, 0.25, 5.5, 30, 72, 24 * 30].map(formatSpan)).toEqual(['–', '15 min', '5.5 h', '1.3 days', '3.0 days', '4 weeks']);
  });

  it("doesn't call no time at all a minute", () => {
    expect([0, 0.005, 0.01].map(formatSpan)).toEqual(['<1 min', '<1 min', '1 min']);
  });
});

describe('waitHoursOf and inProgressHoursOf', () => {
  const t = { createdAt: '2026-12-06T20:00:00Z', startedAt: '2026-12-07T04:00:00Z', doneAt: '2026-12-09T16:00:00Z' };

  it('split added to done at the start', () => {
    expect(waitHoursOf(t)).toBe(8);
    expect(inProgressHoursOf(t)).toBe(60);
  });

  it('give nothing for a task that went straight to Done', () => {
    const straight = { ...t, startedAt: null, doneAt: t.createdAt };
    expect(waitHoursOf(straight)).toBeNull();
    expect(inProgressHoursOf(straight)).toBeNull();
  });
});

describe('periods', () => {
  it('reads a preset or a custom length from the URL, a preset for a custom one it has', () => {
    expect(parsePeriod('1h')).toMatchObject({ value: '1h', text: 'hour' });
    expect(parsePeriod('1h')!.days).toBeCloseTo(1 / 24);
    expect(parsePeriod('15m')).toMatchObject({ value: '15m', label: '15 min', text: '15 minutes' });
    expect(parsePeriod('45m')).toMatchObject({ value: '45m', label: '45 min', text: '45 minutes' });
    expect(parsePeriod('6h')).toMatchObject({ value: '6h', label: '6 h', text: '6 hours', days: 0.25 });
    expect(parsePeriod('3d')).toMatchObject({ value: '3d', label: '3 days', text: '3 days', days: 3 });
    expect(['60m', '24h', '1d', '7d'].map((v) => parsePeriod(v)!.value)).toEqual(['1h', '1', '1', '7']);
  });

  it('takes 5 minutes to a year, and nothing else', () => {
    expect(parsePeriod('5m')!.value).toBe('5m');
    expect(['4m', '0h', '366d', '1.5h', 'x', '', null].map((v) => parsePeriod(v))).toEqual([null, null, null, null, null, null, null]);
  });

  it('splits a custom period into the biggest whole unit, to edit it', () => {
    expect(['90m', '120m', '48h', '3d'].map((v) => periodParts(parsePeriod(v)!))).toEqual([
      { amount: 90, unit: 'm' },
      { amount: 2, unit: 'h' },
      { amount: 2, unit: 'd' },
      { amount: 3, unit: 'd' },
    ]);
  });

  it('shows a minute at a time up to 15 minutes, 5 up to an hour, 15 up to 6 hours, then hours up to 2 days', () => {
    expect([5 / 1440, parsePeriod('15m')!.days, 0.5 / 24, 1 / 24, 3 / 24, 0.25, 0.5, 1, 2, 3].map(bucketFor)).toEqual(['min1', 'min1', 'min5', 'min5', 'min15', 'min15', 'hour', 'hour', 'hour', 'day']);
  });

  it('counts the last 15 minutes by the minute', () => {
    const at = (h: number, min: number) => new Date(2026, 11, 4, h, min).toISOString();
    const m = taskMetrics([task('T-1', 'done', { createdAt: at(14, 0), doneAt: at(14, 47) }), task('T-2', 'done', { createdAt: at(14, 0), doneAt: at(14, 40) })], 15 / 1440, NOW, 'tasks');
    expect(m.bucket).toBe('min1');
    expect(m.periods).toHaveLength(15);
    expect(m.totals).toMatchObject({ done: 1, donePrev: 1 });
    expect(m.periods.find((p) => p.key === '2026-12-04T14:47')).toMatchObject({ done: 1 });
  });

  it('counts the last hour by 5 minutes, against the hour before', () => {
    const at = (h: number, min: number) => new Date(2026, 11, 4, h, min).toISOString();
    const tasks = [
      task('T-1', 'done', { createdAt: at(14, 10), startedAt: at(14, 12), doneAt: at(14, 20) }),
      task('T-2', 'done', { createdAt: at(14, 10), doneAt: at(14, 52) }),
      task('T-3', 'done', { createdAt: at(13, 0), doneAt: at(13, 30) }),
      task('T-4', 'new', { createdAt: at(14, 40) }),
    ];
    const m = taskMetrics(tasks, 1 / 24, NOW, 'tasks');
    expect(m.bucket).toBe('min5');
    expect(m.periods).toHaveLength(12);
    expect(m.periods[0]!.key).toBe('2026-12-04T14:05');
    expect(m.periods.at(-1)!.key).toBe('2026-12-04T15:00');
    expect(m.totals).toMatchObject({ done: 2, donePrev: 1, added: 3, started: 1 });
    expect(m.periods.find((p) => p.key === '2026-12-04T14:20')).toMatchObject({ done: 1 });
    expect(m.periods.find((p) => p.key === '2026-12-04T14:10')).toMatchObject({ added: 2 });
    expect(periodLabel('2026-12-04T14:05', 'min5')).toMatch(/05/);
  });
});

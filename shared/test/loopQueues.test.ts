import { describe, expect, it } from 'vitest';
import { formatQueue, loopQueues, loopWords, urgentTasksFor, urgentTasksNote } from '../src/loops';

describe('loopWords', () => {
  it('matches a loop however a task names it', () => {
    expect(loopWords('Boss loop')).toBe('boss');
    expect(loopWords('boss')).toBe('boss');
    expect(loopWords('  BOSS-loop ')).toBe('boss');
    expect(loopWords('UI Loop')).toBe('ui');
  });
});

describe('loopQueues', () => {
  const loops = [{ name: 'Boss loop' }, { name: 'Task loop', title: 'Lead' }, { name: 'UI Loop' }];

  it("counts each loop's open tasks, by its name or the person's", () => {
    const q = loopQueues(loops, [
      { status: 'new', loop: 'boss' },
      { status: 'doing', loop: 'Boss loop' },
      { status: 'done', loop: 'boss' },
      { status: 'dropped', loop: 'boss' },
      { status: 'blocked', loop: 'lead' },
      { status: 'new', loop: 'ui' },
    ]);
    expect(q.byLoop.get('Boss loop')).toEqual({ new: 1, doing: 1, blocked: 0, done: 0 });
    expect(q.byLoop.get('Task loop')).toEqual({ new: 0, doing: 0, blocked: 1, done: 0 });
    expect(q.byLoop.get('UI Loop')).toEqual({ new: 1, doing: 0, blocked: 0, done: 0 });
  });

  it('counts what each loop finished since a time, when asked', () => {
    const since = Date.parse('2026-12-08T00:00:00Z');
    const q = loopQueues(
      loops,
      [
        { status: 'done', loop: 'boss', doneAt: '2026-12-08T10:00:00Z' },
        { status: 'done', loop: 'boss', doneAt: '2026-12-07T10:00:00Z' },
        { status: 'done', loop: 'boss', doneAt: null },
        { status: 'dropped', loop: 'boss', doneAt: '2026-12-08T10:00:00Z' },
      ],
      since,
    );
    expect(q.byLoop.get('Boss loop')).toEqual({ new: 0, doing: 0, blocked: 0, done: 1 });
    expect(loopQueues(loops, [{ status: 'done', loop: 'boss', doneAt: '2026-12-08T10:00:00Z' }]).byLoop.get('Boss loop')!.done).toBe(0);
  });

  it('keeps tasks with no owner apart from owners that are no loop', () => {
    const q = loopQueues(loops, [
      { status: 'new', loop: null },
      { status: 'new' },
      { status: 'doing', loop: 'none' },
      { status: 'new', loop: 'optimize' },
      { status: 'doing', loop: 'graphics. Session: graphics-loop' },
    ]);
    expect(q.unowned).toEqual({ new: 2, doing: 1, blocked: 0, done: 0 });
    expect([...q.strays.keys()]).toEqual(['optimize', 'graphics. Session: graphics-loop']);
    expect(q.strays.get('optimize')).toEqual({ new: 1, doing: 0, blocked: 0, done: 0 });
  });

  it('says a queue in words', () => {
    expect(formatQueue({ new: 7, doing: 10, blocked: 0, done: 3 })).toBe('7 new, 10 in progress');
    expect(formatQueue({ new: 0, doing: 0, blocked: 2, done: 0 })).toBe('2 blocked');
    expect(formatQueue({ new: 0, doing: 0, blocked: 0, done: 0 })).toBe('none');
  });
});

describe('urgentTasksFor', () => {
  const t = (key: string, priority: string | null, status: string, loop: string | null = null) => ({ key, title: `Task ${key}`, priority, status, loop });
  const tasks = [
    t('T-5', 'high', 'new', 'Boss'),
    t('T-3', 'extra-high', 'new', 'boss loop'),
    t('T-9', 'high', 'doing', 'Boss loop'),
    t('T-4', 'high', 'blocked', 'Boss loop'),
    t('T-6', 'normal', 'new', 'Boss loop'),
    t('T-7', 'high', 'new', null),
    t('T-8', 'high', 'new', 'Gone loop'),
    t('T-10', 'high', 'doing', null),
    t('T-11', 'extra-high', 'new', 'Task loop'),
  ];
  const loops = [{ name: 'Boss loop' }, { name: 'Task loop' }];

  it("lists a loop's own High and Extra high tasks: Extra high first, then in progress, then by key; blocked ones left out", () => {
    expect(urgentTasksFor({ name: 'Boss loop' }, tasks).mine.map((x) => x.key)).toEqual(['T-3', 'T-9', 'T-5']);
  });

  it("lists the New ones no loop owns, only when the project's loops are given", () => {
    expect(urgentTasksFor({ name: 'Boss loop' }, tasks).unowned).toEqual([]);
    expect(urgentTasksFor({ name: 'Boss loop' }, tasks, loops).unowned.map((x) => x.key)).toEqual(['T-7', 'T-8']);
  });

  it('matches the person-given title too', () => {
    expect(urgentTasksFor({ name: 'bosses', title: 'Boss' }, tasks).mine.map((x) => x.key)).toEqual(['T-3', 'T-9', 'T-5']);
  });
});

describe('urgentTasksNote', () => {
  const mine = [{ key: 'T-3', title: 'The anaconda', priority: 'extra-high' as const, status: 'new' as const }];
  const unowned = [{ key: 'T-7', title: 'Crater', priority: 'high' as const, status: 'new' as const }];

  it("tells a loop its own to take first, and how to start one", () => {
    const note = urgentTasksNote({ mine, unowned: [] }, {}, false)!;
    expect(note).toContain('PRIORITY from the person');
    expect(note).toContain('  T-3  Extra high, new: The anaconda');
    expect(note).toContain('agentctl story "T-3: <title>"');
  });

  it('gives unowned ones to the lead to assign, or to any loop when the project has no lead', () => {
    expect(urgentTasksNote({ mine: [], unowned }, { lead: true }, true)).toContain('give each one an owner');
    expect(urgentTasksNote({ mine: [], unowned }, {}, false)).toContain('agentctl tasks start <key>');
    expect(urgentTasksNote({ mine: [], unowned }, {}, true)).toBeNull();
    expect(urgentTasksNote({ mine: [], unowned: [] }, {}, false)).toBeNull();
  });
});

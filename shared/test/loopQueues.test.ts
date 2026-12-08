import { describe, expect, it } from 'vitest';
import { formatQueue, loopQueues, loopWords } from '../src/loops';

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

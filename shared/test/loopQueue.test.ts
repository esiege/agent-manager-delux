import { describe, expect, it } from 'vitest';
import { leadQueuesNote, queueCandidates, queuedTasks, queueNote, queueOrder } from '../src/loops';

const task = (key: string, status: string, priority: string | null = null, loop: string | null = 'Boss loop') => ({ key, title: `Task ${key}`, status, priority: priority as never, loop });

describe('queueOrder', () => {
  it('puts tasks in progress first, then by priority, then the lower key', () => {
    const list = [task('T-9', 'new', 'high'), task('T-3', 'new'), task('T-12', 'doing', 'low'), task('T-2', 'new', 'extra-high'), task('T-10', 'new')];
    expect(list.sort(queueOrder).map((t) => t.key)).toEqual(['T-12', 'T-2', 'T-9', 'T-3', 'T-10']);
  });
});

describe('queuedTasks', () => {
  it('keeps the open ones, in the queue\'s order', () => {
    const tasks = [task('T-1', 'done'), task('T-2', 'blocked'), task('T-3', 'new', 'high')];
    const q = queuedTasks([{ key: 'T-3' }, { key: 'T-1' }, { key: 'T-2' }, { key: 'T-404' }], tasks);
    expect(q).toEqual([
      { key: 'T-3', title: 'Task T-3', status: 'new', priority: 'high' },
      { key: 'T-2', title: 'Task T-2', status: 'blocked', priority: 'normal' },
    ]);
  });
});

describe('queueCandidates', () => {
  it("offers the loop's own open tasks not queued anywhere, blocked ones left out", () => {
    const tasks = [task('T-1', 'new'), task('T-2', 'doing'), task('T-3', 'blocked'), task('T-4', 'new', 'high', 'boss'), task('T-5', 'new', null, 'UI loop'), task('T-6', 'new')];
    expect(queueCandidates({ name: 'Boss loop' }, tasks, new Set(['T-6'])).map((t) => t.key)).toEqual(['T-2', 'T-4', 'T-1']);
  });
});

describe('queueNote', () => {
  const queued = queuedTasks([{ key: 'T-2' }, { key: 'T-1' }], [task('T-1', 'new'), task('T-2', 'doing', 'high')]);

  it('lists the queue in order, to work first to last', () => {
    const note = queueNote(queued, { queue: [{}, {}] })!;
    expect(note).toContain('1. T-2  in progress, High: Task T-2');
    expect(note).toContain('2. T-1  new: Task T-1');
    expect(note).toContain('agentctl story "T-2: <title>"');
  });

  it('says the lead fills an emptied queue, and nothing for a loop never queued for, or the lead', () => {
    expect(queueNote([], { queue: [] })).toContain('nothing is queued');
    expect(queueNote([], {})).toBeNull();
    expect(queueNote(queued, { lead: true, queue: [{}] })).toBeNull();
  });
});

describe('leadQueuesNote', () => {
  it('gives the rule, the command and each queue with its places to fill', () => {
    const note = leadQueuesNote('Twisted Vanworld', [
      { name: 'Boss loop', paused: false, queued: queuedTasks([{ key: 'T-2' }], [task('T-2', 'doing')]) },
      { name: 'UI Loop', title: 'Menus', paused: false, queued: [] },
      { name: 'Level loop', paused: true, queued: [] },
    ]);
    expect(note).toContain('in progress first, then by priority');
    expect(note).toContain('agentctl loop queue "<loop>" <key> <key> <key> --game "Twisted Vanworld"');
    expect(note).toContain('Boss loop: 2 to fill (T-2 in progress)');
    expect(note).toContain('UI Loop (the person calls it "Menus"): empty, 3 to fill');
    expect(note).toContain('Level loop: paused, leave it');
  });
});

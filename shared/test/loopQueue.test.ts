import { describe, expect, it } from 'vitest';
import { idleStreak, leadQueuesNote, offQueueTask, queueCandidates, queuedTasks, queueNote, queueOrder, staleHours } from '../src/loops';
import { relatedOpenTasks, relatedTasksNote, sameSubjectTasks, similarTasks } from '../src/tasks';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();

const task = (key: string, status: string, priority: string | null = null, loop: string | null = 'Boss loop', workedAt: string | null = status === 'doing' ? hoursAgo(1) : null) => ({
  key,
  title: `Task ${key}`,
  status,
  priority: priority as never,
  loop,
  startedAt: workedAt,
});

describe('queueOrder', () => {
  it('puts tasks in progress first, then by priority, then the lower key', () => {
    const list = [task('T-9', 'new', 'high'), task('T-3', 'new'), task('T-12', 'doing', 'low'), task('T-2', 'new', 'extra-high'), task('T-10', 'new')];
    expect(list.sort(queueOrder(NOW)).map((t) => t.key)).toEqual(['T-12', 'T-2', 'T-9', 'T-3', 'T-10']);
  });

  it('sorts a task in progress no session worked for 6 hours by its priority, like a new one', () => {
    const stale = { ...task('T-12', 'doing', 'low', 'Boss loop', hoursAgo(30)), workedAt: hoursAgo(7) };
    const list = [task('T-9', 'new', 'high'), stale, task('T-3', 'new')];
    expect(list.sort(queueOrder(NOW)).map((t) => t.key)).toEqual(['T-9', 'T-3', 'T-12']);
    expect(staleHours(stale, NOW)).toBe(7);
    // Worked since it was started: workedAt counts.
    expect(staleHours({ ...stale, workedAt: hoursAgo(2) }, NOW)).toBeNull();
    // Started again after it was last worked: that counts.
    expect(staleHours({ ...stale, startedAt: hoursAgo(1) }, NOW)).toBeNull();
    expect(staleHours(task('T-1', 'new'), NOW)).toBeNull();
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
    expect(queueCandidates({ name: 'Boss loop' }, tasks, new Set(['T-6']), NOW).map((t) => t.key)).toEqual(['T-2', 'T-4', 'T-1']);
  });
});

describe('queueNote', () => {
  const queued = queuedTasks([{ key: 'T-2' }, { key: 'T-1' }], [task('T-1', 'new'), task('T-2', 'doing', 'high')]);

  it('lists the queue in order, to work first to last', () => {
    const note = queueNote(queued, { queue: [{}, {}] })!;
    expect(note).toContain('1. T-2  in progress, High: Task T-2');
    expect(note).toContain('2. T-1  new: Task T-1');
    expect(note).toContain('agentctl story "T-2: <title>"');
    expect(note).toContain("don't idle: start the next task in the queue that can be worked");
    expect(note).not.toContain("isn't in the queue");
  });

  it('tells a run its session is on a task outside the queue', () => {
    const note = queueNote(queued, { queue: [{}, {}] }, { key: 'T-9', title: 'Boss drops loot' })!;
    expect(note).toContain("Your session is on T-9 (Boss drops loot), which isn't in the queue: land or park what's already in flight for it, then go to the queue");
    expect(queueNote([], { queue: [] }, { key: 'T-9', title: 'x' })).toContain('Your session is on T-9');
  });

  it('says the lead fills an emptied queue, and nothing for a loop never queued for, or the lead', () => {
    expect(queueNote([], { queue: [] })).toContain('nothing is queued');
    expect(queueNote([], {})).toBeNull();
    expect(queueNote(queued, { lead: true, queue: [{}] })).toBeNull();
  });
});

describe('offQueueTask', () => {
  const tasks = [task('T-1', 'doing'), task('T-2', 'new'), task('T-3', 'done')];
  it("is the latest run's task when it's open and not queued", () => {
    expect(offQueueTask([{ task: 'T-1' }], [{ key: 'T-2' }], tasks)?.key).toBe('T-1');
    expect(offQueueTask([{}, { task: 'T-1' }], [], tasks)?.key).toBe('T-1');
    expect(offQueueTask([{ task: 't-2' }], [{ key: 'T-2' }], tasks)).toBeNull();
    expect(offQueueTask([{ task: 'T-3' }], [], tasks)).toBeNull();
    expect(offQueueTask([{}], [], tasks)).toBeNull();
  });
});

describe('queuedTasks with a time', () => {
  it('marks a stale one with its hours', () => {
    const q = queuedTasks([{ key: 'T-1' }, { key: 'T-2' }], [task('T-1', 'doing', null, 'Boss loop', hoursAgo(30)), task('T-2', 'doing')], NOW);
    expect(q.map((t) => t.staleHours)).toEqual([30, undefined]);
    expect(queueNote(q, { queue: [{}, {}] })).toContain('1. T-1  in progress, not worked for 30h: Task T-1');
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

  it('marks stale tasks and a loop working outside its queue, and says what to do about them', () => {
    const note = leadQueuesNote('TVW', [
      { name: 'Boss loop', paused: false, queued: queuedTasks([{ key: 'T-2' }], [task('T-2', 'doing', null, 'Boss loop', hoursAgo(9))], NOW), off: { key: 'T-7' } },
    ]);
    expect(note).toContain('Boss loop: 2 to fill (T-2 in progress, not worked for 9h); its runs are on T-7, outside its queue');
    expect(note).toContain('In progress counts only for a task a session worked in the last 6h');
    expect(note).toContain('queue that task if it');
  });
});

describe('related tasks in the queue note', () => {
  it('adds the related note after the queue', () => {
    const queued = queuedTasks([{ key: 'T-1' }], [{ key: 'T-1', title: 'Road mesh', status: 'new' }]);
    const note = queueNote(queued, { queue: [{}] }, null, relatedTasksNote(['T-1'], [{ key: 'T-2', title: 'Road decals', status: 'new' }]))!;
    expect(note).toContain('RELATED: an open task is technically related to T-1');
    expect(note).toContain('T-2  new: Road decals');
  });

  it('follows links, leaving out finished tasks and the ones given', () => {
    const tasks: { key: string; status: 'new' | 'done' | 'doing'; related: string[] }[] = [
      { key: 'T-1', status: 'new', related: ['T-2'] },
      { key: 'T-2', status: 'done', related: ['T-1', 'T-3'] },
      { key: 'T-3', status: 'doing', related: ['T-2'] },
    ];
    expect(relatedOpenTasks(['T-1'], tasks).map((t) => t.key)).toEqual(['T-3']);
    expect(relatedTasksNote(['T-1'], [])).toBeNull();
  });
});

describe('sameSubjectTasks', () => {
  const t = (key: string, title: string, group: string | null, status: 'new' | 'done' = 'new') => ({ key, title, status, group });
  const board = [t('T-1', 'Clunk should go faster', 'Clunks'), t('T-2', 'Menu font', 'Clunks'), t('T-3', 'Clunk armor plating', null), t('T-4', 'Clunk wheels', 'Clunks', 'done'), t('T-5', 'Road signs', 'Level')];
  const mine = { key: 'T-9', title: 'Clunk needs more armor and goes faster', body: null, group: 'clunks' };
  it('puts tasks alike in words and group first, then words, then the rest of the group', () => {
    expect(sameSubjectTasks(mine, board).map((x) => [x.task.key, x.why])).toEqual([['T-1', 'both'], ['T-3', 'words'], ['T-2', 'group']]);
  });
  it('leaves out the task itself, finished ones and those linked already', () => {
    expect(sameSubjectTasks({ ...mine, related: ['T-1'] }, [...board, t('T-9', mine.title, 'Clunks')]).map((x) => x.task.key)).toEqual(['T-3', 'T-2']);
  });
  it("doesn't take the group of a release's playtest notes for a subject", () => {
    expect(sameSubjectTasks({ key: 'T-9', title: 'Zoom blur', body: null, group: 'Playtest 0.1.4' }, [t('T-1', 'Goo speed', 'Playtest 0.1.4')])).toEqual([]);
  });
});

describe('similarTasks', () => {
  const t = (key: string, title: string, status: 'new' | 'done' = 'new') => ({ key, title, status });
  const board = [
    t('T-1', 'Road decals flicker at night'),
    t('T-2', 'Road collision lets the van fall through'),
    t('T-3', 'Menu music loops too early'),
    t('T-4', 'Road decals missing on bridges', 'done'),
    t('T-5', 'Inventory sorting by weight'),
  ];
  it('finds open tasks sharing telling words, best first, leaving out finished and skipped ones', () => {
    const found = similarTasks('Road decals stretch on slopes', null, board).map((x) => x.key);
    expect(found[0]).toBe('T-1');
    expect(found).not.toContain('T-4');
    expect(found).not.toContain('T-3');
    expect(similarTasks('Road decals stretch', null, board, ['T-1']).map((x) => x.key)).not.toContain('T-1');
  });
  it('finds none for unrelated work', () => {
    expect(similarTasks('Add a credits screen', null, board)).toEqual([]);
  });
});

describe('idle runs with a workable queue', () => {
  const queued = queuedTasks([{ key: 'T-1' }, { key: 'T-2' }, { key: 'T-3' }], [task('T-1', 'doing'), task('T-2', 'new'), task('T-3', 'blocked')], NOW);
  const run = (idle: boolean, endedAt: string | null = hoursAgo(1)) => ({ idle, endedAt });

  it('counts the latest ended runs that ended Idle in a row', () => {
    expect(idleStreak([run(false, null), run(true), run(true), run(false), run(true)])).toBe(2);
    expect(idleStreak([run(false)])).toBe(0);
  });

  it('tells the loop, and its lead, to start the next queued task while the first waits', () => {
    const note = queueNote(queued, { queue: [] }, null, null, 3)!;
    expect(note).toContain('Your last 3 runs ended Idle while T-2 was queued and could be worked: start T-2 this run');
    expect(note).toContain('This queue comes before the way the loop');
    expect(queueNote(queued, { queue: [] }, null, null, 1)).not.toContain('ended Idle while');
    const lead = leadQueuesNote('Game', [{ name: 'Boss loop', paused: false, queued, idle: 4 }]);
    expect(lead).toContain('its last 4 runs ended Idle with T-2 workable in its queue');
  });
});

describe('queued tasks that depend on others', () => {
  const t = (key: string, status: string, dependsOn?: string[]) => ({ key, title: key, status, loop: 'Task loop', ...(dependsOn ? { dependsOn } : {}) });

  it('says what one waits for, and starts with one that can be worked', () => {
    const queue = [{ key: 'T-2' }, { key: 'T-3' }];
    const queued = queuedTasks(queue, [t('T-1', 'doing'), t('T-2', 'new', ['T-1']), t('T-3', 'new')]);
    expect(queued.map((q) => q.waitsOn)).toEqual([['T-1'], undefined]);
    const note = queueNote(queued, { queue })!;
    expect(note).toContain('T-2  new, waits for T-1');
    expect(note).toContain('agentctl story "T-3: <title>"');
    // Done, dropped or gone: it waits for nothing.
    for (const board of [[t('T-1', 'done')], [t('T-1', 'dropped')], []]) expect(queuedTasks(queue, [...board, t('T-2', 'new', ['T-1'])])[0]!.waitsOn).toBeUndefined();
  });

  it('offers only tasks that wait for none', () => {
    const board = [t('T-1', 'new'), t('T-2', 'new', ['T-1']), t('T-3', 'new', ['T-9'])];
    expect(queueCandidates({ name: 'Task loop' }, board, new Set(), Date.now()).map((x) => x.key)).toEqual(['T-1', 'T-3']);
  });
});

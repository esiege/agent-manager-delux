import { describe, expect, it } from 'vitest';
import type { AgentView, TaskFeedback, TaskSummary } from '@agent-manager-delux/shared';
import { assignmentTest, awaitedInNote, boardSortAt, columnTasks, draftTask, groupsOf, inTaskWindow, matchesSearch, nextPriority, projectSessions, sessionsOnTasks, summarizeProjects, taskRef, workTypeOf, tasksNamedIn } from '../src/lib/tasks';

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
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  startedAt: null,
  doneAt: null,
  keyName: null,
  ...extra,
});

const agent = (name: string, story: string, effectiveState: AgentView['effectiveState'], project = 'vanworld') =>
  ({ id: name, name, project, story, effectiveState, hiddenAt: null, parentId: null, kind: 'claude-code' }) as unknown as AgentView;

describe('sessionsOnTasks', () => {
  it('matches live sessions to the task their story starts with, working ones first', () => {
    const on = sessionsOnTasks([
      agent('idle-one', 'T-2: polish', 'idle'),
      agent('busy', 'T-2 polish', 'working'),
      agent('gone', 'T-3: old', 'stopped'),
      agent('chat', 'Refactor the loader', 'working'),
      agent('numbered', 'Task 1763: boss', 'waiting'),
    ]);
    expect(on.get(taskRef('Vanworld', 'T-2'))!.map((a) => a.name)).toEqual(['busy', 'idle-one']);
    expect(on.has(taskRef('Vanworld', 'T-3'))).toBe(false);
    expect(on.get(taskRef('VANWORLD', 't-1763'))!.map((a) => a.name)).toEqual(['numbered']);
  });
});

describe('assignmentTest', () => {
  const tasks = [
    task('T-1', 'doing'),
    task('T-2', 'new', { loop: 'Boss' }),
    task('T-3', 'new'),
    task('T-4', 'new', { loop: 'old loop' }),
    task('T-5', 'new'),
    task('T-6', 'doing', { loop: 'Boss', ownSession: { start: 's', at: '2026-12-01T00:00:00Z', machine: 'pc' } }),
    task('T-7', 'done', { loop: 'Boss' }),
    task('T-8', 'done'),
    task('T-3', 'new', { project: 'Shroomancer' }),
  ];
  const on = sessionsOnTasks([agent('busy', 'T-1: tests', 'working')]);
  const loops = [{ id: 'l1', name: 'boss-loop', title: 'Big bosses', project: 'vanworld', queue: [{ key: 'T-3' }] }] as unknown as NonNullable<Parameters<typeof assignmentTest>[2]>;
  const keys = (f: Parameters<typeof assignmentTest>[0], l: typeof loops | null = loops) => tasks.filter(assignmentTest(f, on, l)).map((t) => `${t.project[0]}:${t.key}`);

  it('counts a session, a session of its own, a queue and an owner that exists; finished tasks are neither', () => {
    expect(keys('yes')).toEqual(['V:T-1', 'V:T-2', 'V:T-3', 'V:T-6']);
    expect(keys('no')).toEqual(['V:T-4', 'V:T-5', 'S:T-3']);
    expect(keys(null)).toHaveLength(tasks.length);
  });

  it('narrows to one session or one loop', () => {
    expect(keys('agent:busy')).toEqual(['V:T-1']);
    expect(keys('loop:l1')).toEqual(['V:T-2', 'V:T-3']);
  });

  it('takes any named owner until the loops are known', () => {
    expect(keys('no', null)).toEqual(['V:T-3', 'V:T-5', 'S:T-3']);
  });
});

describe('the board', () => {
  const tasks = [
    task('T-10', 'new'),
    task('T-2', 'new'),
    task('T-3', 'blocked', { startedAt: '2026-12-03T00:00:00Z' }),
    task('T-4', 'doing', { startedAt: '2026-12-02T00:00:00Z' }),
    task('T-5', 'doing', { startedAt: '2026-12-01T00:00:00Z' }),
    task('T-6', 'done', { doneAt: '2026-12-02T00:00:00Z' }),
    task('T-7', 'done', { doneAt: '2026-12-04T00:00:00Z' }),
    task('T-8', 'dropped', { doneAt: '2026-12-05T00:00:00Z' }),
  ];
  const on = sessionsOnTasks([agent('busy', 'T-5: tests', 'working')]);

  it('orders every column by the latest activity, then the newer key', () => {
    // Same activity: the newer key first.
    expect(columnTasks('new', tasks, false).map((t) => t.key)).toEqual(['T-10', 'T-2']);
    const at = (d: number) => `2026-12-0${d}T00:00:00Z`;
    const touched = [
      task('T-1', 'new', { updatedAt: at(3) }),
      task('T-2', 'new', { updatedAt: at(5) }),
      task('T-3', 'new', { updatedAt: at(4), priority: 'extra-high' }),
      task('T-4', 'blocked', { startedAt: at(1), updatedAt: at(6) }),
      task('T-5', 'doing', { startedAt: at(4), updatedAt: at(4) }),
      task('T-6', 'doing', { startedAt: at(2), updatedAt: at(5) }),
      // Finished first, commented on since: its activity is the comment.
      task('T-7', 'done', { doneAt: at(2), updatedAt: at(7) }),
      task('T-8', 'done', { doneAt: at(5), updatedAt: at(5) }),
      task('T-9', 'dropped', { doneAt: at(6), updatedAt: at(6) }),
    ];
    // Neither priority nor a session on it puts a task ahead of one changed later.
    expect(columnTasks('new', touched, false).map((t) => t.key)).toEqual(['T-2', 'T-3', 'T-1']);
    expect(columnTasks('doing', touched, false).map((t) => t.key)).toEqual(['T-4', 'T-6', 'T-5']);
    expect(columnTasks('done', touched, false).map((t) => t.key)).toEqual(['T-7', 'T-8']);
    expect(columnTasks('done', touched, true).map((t) => t.key)).toEqual(['T-7', 'T-9', 'T-8']);
  });

  it('sums up each project: done out of all but dropped, and how many are being worked on', () => {
    const [p] = summarizeProjects(tasks, on);
    expect(p).toMatchObject({ name: 'Vanworld', total: 8, live: 1 });
    expect(p!.progress).toBeCloseTo(2 / 7);
  });

  it("adds up each status's points, and counts the tasks without any", () => {
    const sized = [task('T-1', 'done', { points: 5 }), task('T-2', 'blocked', { points: 3 }), task('T-3', 'blocked', { points: 2 }), task('T-4', 'new'), task('T-5', 'dropped')];
    expect(summarizeProjects(sized, on)[0]).toMatchObject({ points: { new: 0, doing: 0, blocked: 5, hold: 0, done: 5, dropped: 0 }, unestimated: 1 });
  });

  it("counts a period's tasks only: added, started, finished or changed in it, or worked on now", () => {
    const window = { since: Date.parse('2026-12-03T00:00:00Z'), now: Date.parse('2026-12-05T12:00:00Z') };
    const more = [
      ...tasks,
      task('T-9', 'new', { createdAt: '2026-12-04T00:00:00Z', updatedAt: '2026-12-04T00:00:00Z' }),
      // Changed in it after finishing before it: not the period's.
      task('T-11', 'done', { doneAt: '2026-12-02T00:00:00Z', updatedAt: '2026-12-04T00:00:00Z' }),
      // Imported already done, in the period: no date for when it was done.
      task('T-12', 'done', { source: 'tasks/12.md', createdAt: '2026-12-04T00:00:00Z', doneAt: '2026-12-04T00:00:00Z', updatedAt: '2026-12-04T00:00:00Z' }),
      task('Other-1', 'new', { project: 'Shroomancer' }),
    ];
    const [vanworld, other] = summarizeProjects(more, on, window);
    // T-3 started in it, T-5 has a session on it, T-7 done and T-8 dropped in it, T-9 added in it.
    expect(vanworld).toMatchObject({ name: 'Vanworld', total: 5, live: 1, counts: { new: 1, doing: 1, blocked: 1, done: 1, dropped: 1 } });
    expect(vanworld!.progress).toBeCloseTo(1 / 4);
    // A project with nothing in the period stays, with nothing counted.
    expect(other).toMatchObject({ name: 'Shroomancer', total: 0, progress: 0 });
    // Without a window, all of them.
    expect(summarizeProjects(more, on)[0]).toMatchObject({ total: 11 });
    // The board's cards in the period are the tile's tasks.
    const shown = more.filter(inTaskWindow(window, on)).filter((t) => t.project === 'Vanworld');
    expect(shown).toHaveLength(5);
    expect(more.filter(inTaskWindow(undefined, on))).toHaveLength(more.length);
  });

  it('searches keys, titles and groups, and lists groups in reading order', () => {
    const t = task('O-8', 'new', { title: 'AnalyzeVision in one call', group: 'Sprint 10' });
    expect(matchesSearch(t, 'vision one')).toBe(true);
    expect(matchesSearch(t, 'o-8')).toBe(true);
    expect(matchesSearch(t, 'sprint 10')).toBe(true);
    expect(matchesSearch(t, 'boss')).toBe(false);
    expect(groupsOf([task('a-1', 'new', { group: 'Sprint 10' }), task('a-2', 'new', { group: 'Sprint 2' }), task('a-3', 'new')])).toEqual(['Sprint 2', 'Sprint 10']);
  });
});

describe('projectSessions', () => {
  it("lists the project's running Claude Code sessions to send a comment to, working first", () => {
    const list = projectSessions(
      [
        agent('idle-one', '', 'idle'),
        agent('busy', '', 'working'),
        agent('gone', '', 'stopped'),
        agent('elsewhere', '', 'working', 'shroomancer'),
        { ...agent('helper', '', 'working'), parentId: 'busy' } as AgentView,
      ],
      'Vanworld',
    );
    expect(list.map((a) => a.name)).toEqual(['busy', 'idle-one']);
  });
});

describe('a new task from one box of text', () => {
  const opts = { project: 'Vanworld', projects: ['Vanworld', 'Shroomancer'], groups: ['Sprint 2', 'Sprint 24: Winter'] };

  it('takes the first line as the title and the rest as the description, and reads the kind from the title', () => {
    expect(draftTask('Fix the crash when the van hits ice.\nIt happens on the lake level.\n\nDone when it skids.', opts)).toEqual({
      project: 'Vanworld',
      key: null,
      title: 'Fix the crash when the van hits ice',
      body: 'It happens on the lake level.\n\nDone when it skids.',
      type: 'bugfix',
      group: null,
      points: null,
    });
    expect(draftTask('   \n  ', opts)).toBeNull();
    expect(workTypeOf('Add a horn to the van')).toBe('feature');
    expect(workTypeOf('New sprites for the frog')).toBe('art');
    expect(workTypeOf('Something vague')).toBeNull();
  });

  it('takes a key it starts with, "Kind:" and "Group:" lines, and a group or project the text names', () => {
    const d = draftTask('O-9: Snow on the roofs\nKind: art\nFor sprint 24: winter, before the lake.', opts)!;
    expect(d).toMatchObject({ key: 'O-9', title: 'Snow on the roofs', type: 'art', group: 'Sprint 24: Winter', body: 'For sprint 24: winter, before the lake.' });
    expect(draftTask('Group: Sprint 2\nTidy the menus', opts)).toMatchObject({ title: 'Tidy the menus', group: 'Sprint 2', body: null });
    // No project picked: one the text names, else the first.
    expect(draftTask('Shroomancer: spore cloud is too big', { ...opts, project: null })!.project).toBe('Shroomancer');
    expect(draftTask('Spore cloud is too big', { ...opts, project: null })!.project).toBe('Vanworld');
  });

  it('takes an "Effort:" line as the points, the next step up when between two', () => {
    expect(draftTask('Snow on the roofs\nEffort: 3', opts)).toMatchObject({ title: 'Snow on the roofs', points: 3, body: null });
    expect(draftTask('Points: 4\nSnow on the roofs', opts)!.points).toBe(5);
    expect(draftTask('Snow on the roofs\nEstimate: L', opts)!.points).toBe(5);
    // Not points: kept as text.
    expect(draftTask('Snow on the roofs\nEffort: lots', opts)).toMatchObject({ points: null, body: 'Effort: lots' });
  });

  it('cuts a long first line at its first sentence, or keeps it all as the description when it has none', () => {
    const long = `The frog tractor needs a second seat. ${'It should fit a passenger and turn with the cab, '.repeat(3)}and the doors should open.`;
    const d = draftTask(long, opts)!;
    expect(d.title).toBe('The frog tractor needs a second seat');
    expect(d.body).toMatch(/^It should fit a passenger/);
    const run = 'word '.repeat(40).trim();
    const r = draftTask(run, opts)!;
    expect(r.title.endsWith('…')).toBe(true);
    expect(r.title.length).toBeLessThanOrEqual(101);
    expect(r.body).toBe(run);
  });
});

describe('nextPriority', () => {
  it('steps Low, Medium, High and round again; Extra high goes on to Low', () => {
    expect([null, undefined, 'low', 'normal', 'high', 'extra-high'].map((p) => nextPriority(p as never))).toEqual(['high', 'high', 'normal', 'high', 'low', 'low']);
  });
});

describe('boardSortAt', () => {
  const card = (id: string, updatedAt: string) => ({ id, updatedAt }) as TaskSummary;
  const held = { a: { at: '2026-12-01T00:00:00Z', until: '2026-12-09T12:00:00Z' } };

  it('keeps a card whose priority was clicked where it was, until something changes it later', () => {
    const sortAt = boardSortAt(held);
    expect(sortAt(card('a', '2026-12-09T12:00:00Z'))).toBe('2026-12-01T00:00:00Z');
    expect(sortAt(card('a', '2026-12-09T12:05:00Z'))).toBe('2026-12-09T12:05:00Z');
    expect(sortAt(card('b', '2026-12-09T12:00:00Z'))).toBe('2026-12-09T12:00:00Z');
  });

  it('orders a column by it', () => {
    const tasks = [card('a', '2026-12-09T12:00:00Z'), card('b', '2026-12-05T00:00:00Z')].map((t) => ({ ...t, key: `T-${t.id === 'a' ? 1 : 2}`, status: 'new' }) as TaskSummary);
    expect(columnTasks('new', tasks, false).map((t) => t.id)).toEqual(['a', 'b']);
    expect(columnTasks('new', tasks, false, boardSortAt(held)).map((t) => t.id)).toEqual(['b', 'a']);
  });
});

describe('the task a loop\'s finished work names', () => {
  const tasks = new Set(['T-2414', 'T-1445', 'T-1472', 'T-1571', 'T-90', 'T-240', 'O-008', 'T-1659']);
  const has = (key: string) => tasks.has(key);

  it('finds a bare number as T-<n>, not the run\'s number', () => {
    expect(tasksNamedIn('Lead loop run 90: Epic hosting fixed (2414), the roadmap to a new page', has)).toEqual(['T-2414']);
    expect(tasksNamedIn('Weapon 1472, 1571 done: Bubble Wand cleared', has)).toEqual(['T-1472', 'T-1571']);
    expect(tasksNamedIn('Bots 1445: try 1 (PutBackMemory 240) not yet', has)[0]).toBe('T-1445');
    expect(tasksNamedIn('Task 1659: the yard film', has)).toEqual(['T-1659']);
  });

  it('puts keys first, and leaves out tasks the project lacks, versions and commits', () => {
    expect(tasksNamedIn('built 3141 then O-008: one call', has)).toEqual(['O-008']);
    expect(tasksNamedIn('v1.52.13 shipped, landed 89e1d16f9 on 2026-12-10', has)).toEqual([]);
  });

  it('takes only the key it starts with until the tasks are known', () => {
    expect(tasksNamedIn('T-2366: the new tree build hung', null)).toEqual(['T-2366']);
    expect(tasksNamedIn('Epic hosting fixed (2414)', null)).toEqual([]);
  });
});

describe('tasksBoardPath', () => {
  it('links the board filtered to a project, loop, status and period', async () => {
    const { tasksBoardPath } = await import('../src/lib/tasks');
    expect(tasksBoardPath({ project: 'Twisted Vanworld', loop: 'Media Loop', status: 'new', period: '1' })).toBe('/tasks?project=Twisted+Vanworld&loop=Media+Loop&status=new&period=1');
    expect(tasksBoardPath({ project: 'P', status: 'done' })).toBe('/tasks?project=P&status=done');
  });
});

describe('awaitedInNote', () => {
  const asked = (id: string, title: string, why: TaskFeedback['why'] = 'waiting') => ({ feedback: { id, title }, why }) as unknown as TaskFeedback;
  const note = (title: string) => `Waiting on your answer on the Feedback tab: "${title}"`;

  it('finds the request the note names, among those the task waits on', () => {
    const items = [asked('a', 'Other'), asked('b', 'The "depot" number', 'named'), asked('c', 'The "depot" number')];
    expect(awaitedInNote(note('The "depot" number'), items)).toEqual({ id: 'c', before: 'Waiting on your answer on the Feedback tab: "', title: 'The "depot" number', after: '"' });
  });

  it('matches a title the note cut short', () => {
    const long = 'x'.repeat(150);
    expect(awaitedInNote(note(`${long.slice(0, 119)}…`), [asked('a', long)])?.id).toBe('a');
  });

  it('leaves other notes, and requests it cannot find, alone', () => {
    expect(awaitedInNote('Needs a key', [asked('a', 'Needs a key')])).toBeNull();
    expect(awaitedInNote(null, [])).toBeNull();
    expect(awaitedInNote(note('Gone'), [asked('a', 'Other')])).toBeNull();
  });
});

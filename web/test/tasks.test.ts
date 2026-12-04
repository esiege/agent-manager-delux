import { describe, expect, it } from 'vitest';
import type { AgentView, TaskSummary } from '@agent-manager-delux/shared';
import { columnTasks, groupsOf, matchesSearch, projectSessions, sessionsOnTasks, summarizeProjects, taskRef } from '../src/lib/tasks';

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

  it('orders each column: new by key, worked-on first and blocked last, latest done first', () => {
    expect(columnTasks('new', tasks, on, false).map((t) => t.key)).toEqual(['T-2', 'T-10']);
    expect(columnTasks('doing', tasks, on, false).map((t) => t.key)).toEqual(['T-5', 'T-4', 'T-3']);
    expect(columnTasks('done', tasks, on, false).map((t) => t.key)).toEqual(['T-7', 'T-6']);
    expect(columnTasks('done', tasks, on, true).map((t) => t.key)).toEqual(['T-8', 'T-7', 'T-6']);
  });

  it('sums up each project: done out of all but dropped, and how many are being worked on', () => {
    const [p] = summarizeProjects(tasks, on);
    expect(p).toMatchObject({ name: 'Vanworld', total: 8, live: 1 });
    expect(p!.progress).toBeCloseTo(2 / 7);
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

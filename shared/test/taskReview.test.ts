import { describe, expect, it } from 'vitest';
import { taskFindings, taskReviewFacts, taskReviewMetrics, type ReviewLoop, type TaskSummary } from '../src';

const NOW = Date.parse('2026-12-04T18:00:00Z');
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();

let n = 0;
function task(extra: Partial<TaskSummary>): TaskSummary {
  n++;
  return {
    id: `t${n}`,
    project: 'Vanworld',
    key: `T-${n}`,
    title: `Task ${n}`,
    bodyChars: 0,
    status: 'new',
    type: null,
    group: null,
    source: null,
    note: null,
    agentId: null,
    agentName: null,
    createdAt: iso(60),
    updatedAt: iso(60),
    startedAt: null,
    doneAt: null,
    keyName: null,
    ...extra,
  };
}

const run = (agentId: string, daysAgo: number, idle = false) => ({ agentId, startedAt: iso(daysAgo), endedAt: iso(daysAgo - 0.01), idle });

describe("what a project's tasks show", () => {
  it('counts what is open, closed and added, and the median time from added to done', () => {
    const tasks = [
      task({ status: 'done', createdAt: iso(3), doneAt: iso(1), updatedAt: iso(1), points: 3 }),
      task({ status: 'done', createdAt: iso(20), doneAt: iso(10), updatedAt: iso(10), points: 8 }),
      // Imported already done, with no date: not counted as closed.
      task({ status: 'done', source: 'tasks/a.md', importedDone: true, createdAt: iso(2), doneAt: iso(2) }),
      task({ status: 'doing', startedAt: iso(5), updatedAt: iso(5) }),
      task({ status: 'blocked', createdAt: iso(1), updatedAt: iso(1) }),
    ];
    expect(taskReviewMetrics(tasks, NOW)).toEqual({ open: 2, newCount: 0, doing: 1, blocked: 1, done7: 1, added7: 3, done30: 2, added30: 4, dropped30: 0, leadHours: 240, stuck: 1, undated: 1, imported: 0, points7: 3, points30: 11, unestimated: 3 });
  });

  it('names a growing backlog, old New tasks, and a loop that ran without closing a task', () => {
    const fresh = Array.from({ length: 6 }, () => task({ createdAt: iso(2), updatedAt: iso(2) }));
    const old = Array.from({ length: 10 }, () => task({}));
    const closed = task({ status: 'done', loop: 'boss', doneAt: iso(1), createdAt: iso(4), updatedAt: iso(1) });
    const committed = task({ status: 'done', commit: 'abcdef1234', doneAt: iso(1), createdAt: iso(50), updatedAt: iso(1) });
    const loops: ReviewLoop[] = [
      { name: 'Boss loop', project: 'Vanworld', runs: [run('s1', 1), run('s1', 2), run('s1', 3)] },
      { name: 'Level loop', title: 'Levels', project: 'Vanworld', runs: [run('s2', 1), run('s2', 2), run('s2', 3), run('s2', 4, true)] },
      { name: 'Other loop', project: 'Elsewhere', runs: [run('s3', 1), run('s3', 2), run('s3', 3)] },
      { name: 'Commit loop', project: 'Vanworld', runs: [run('s4', 1), run('s4', 2), run('s4', 3)], results: [{ commitUrl: 'https://github.com/o/r/commit/abcdef1234567' }] },
    ];
    const ids = taskFindings('vanworld', [...fresh, ...old, closed, committed], loops, NOW).map((f) => f.id);
    expect(ids).toEqual(['backlog-growing', 'old-new', 'loop-level']);

    const facts = taskReviewFacts('Vanworld', [...fresh, ...old, closed], loops, NOW);
    expect(facts).toContain('Open: 16 (New 16, in progress 0, blocked 0). Closed in 7 days: 1 (added 7)');
    expect(facts).toContain(`- ${closed.key} · ${closed.title} · ${closed.doneAt!.slice(0, 10)} · loop boss`);
    expect(facts).toContain('- Boss loop: 3 runs, 1 closed');
    expect(facts).toContain('- Levels: 3 runs, 0 closed');
    expect(facts).not.toContain('Other loop');
  });

  it("says when closes can't be told: a folder imported without dates, with commits on tasks still open", () => {
    const at = iso(0.3);
    const imported = [
      ...Array.from({ length: 12 }, (_, i) => task({ status: 'done', source: `Tasks/${i}.md`, createdAt: at, updatedAt: at, doneAt: at })),
      ...Array.from({ length: 8 }, (_, i) => task({ status: 'new', source: `Tasks/n${i}.md`, createdAt: at, updatedAt: at })),
      task({ status: 'doing', source: 'Tasks/d.md', createdAt: at, startedAt: at, updatedAt: iso(0.1), loop: 'Level loop', commit: 'abcdef1234' }),
    ];
    const loops: ReviewLoop[] = [{ name: 'Level loop', project: 'Vanworld', runs: [run('s2', 0.1), run('s2', 0.2), run('s2', 0.25)] }];
    const m = taskReviewMetrics(imported, NOW);
    expect(m).toMatchObject({ added7: 0, done7: 0, undated: 12, imported: 21 });
    const ids = taskFindings('Vanworld', imported, loops, NOW).map((f) => f.id);
    expect(ids).toEqual(['no-dates', 'open-committed']);
    const facts = taskReviewFacts('Vanworld', imported, loops, NOW);
    expect(facts).toContain("21 tasks came in by an import that didn't say when they were added");
    expect(facts).toContain('With a commit linked in the last 7 days');
  });
});

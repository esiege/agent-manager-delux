import { describe, expect, it } from 'vitest';
import type { TaskEffort, TaskSummary } from '@agent-manager-delux/shared';
import { efficiencyReport, ratingQueue } from '../src/lib/efficiency';

const OPUS = { model: 'claude-opus-5-6', effort: 'high' };
const SONNET = { model: 'claude-sonnet-5-6', effort: 'medium' };
const NOW = Date.parse('2026-12-28T12:00:00Z');
const task = (id: string, over: Partial<TaskSummary> = {}) =>
  ({ id, key: id, project: 'Game', status: 'done', type: 'feature', source: null, points: 2, createdAt: '2026-12-01T00:00:00Z', startedAt: null, doneAt: '2026-12-10T12:00:00Z', ...over }) as TaskSummary;
const took = (over: Partial<TaskEffort> = {}): TaskEffort => ({ seconds: 600, requests: 1, sessions: 1, tokens: 1000, engines: [OPUS], ...over });
const rated = (result: number | null, at = '2026-12-20T00:00:00Z') => ({ rating: { result, by: 'me', at } });
const run = (tasks: TaskSummary[], effort: Record<string, TaskEffort>, project: string | null = null) =>
  efficiencyReport(tasks, effort, { since: Date.parse('2026-12-01T00:00:00Z'), now: NOW, project, bucket: 'week' });

describe('efficiencyReport', () => {
  it('counts what came back within a week, only of tasks that had the week', () => {
    const r = run(
      [task('a'), task('b'), task('c'), task('d'), task('new', { doneAt: '2026-12-27T00:00:00Z' })],
      {
        a: took(),
        b: took({ reopenedFrom: '2026-12-05T00:00:00Z', reopenedAt: '2026-12-08T00:00:00Z' }),
        // Held for more than a week first.
        c: took({ reopenedFrom: '2026-12-01T06:00:00Z', reopenedAt: '2026-12-09T12:00:00Z' }),
        d: took({ corrected: true }),
        new: took({ corrected: true }),
      },
    );
    expect(r.total).toMatchObject({ tasks: 5, settled: 4, back: 2 });
  });

  it('averages ratings, leaving out "can\'t tell" and ones about the rework', () => {
    const r = run(
      [task('a', rated(5)), task('b', rated(2)), task('c', rated(null)), task('d', rated(0)), task('e', rated(4))],
      { a: took(), b: took(), c: took(), d: took({ engines: [SONNET] }), e: took({ reopenedFrom: '2026-12-05T00:00:00Z', reopenedAt: '2026-12-08T00:00:00Z' }) },
    );
    expect(r.rows.map((x) => [x.key, x.rating, x.rated])).toEqual([['claude-opus-5-6|high', 3.5, 2], ['claude-sonnet-5-6|medium', 0, 1]]);
    expect(r.trend.reduce((n, t) => n + t.row.tasks, 0)).toBe(5);
  });

  it('keeps to one project, however its name is written', () => {
    expect(run([task('a'), task('b', { project: 'Other' })], { a: took(), b: took() }, 'game').total.tasks).toBe(1);
  });
});

describe('ratingQueue', () => {
  const list = (engine: typeof OPUS, ids: string[], over: Partial<TaskSummary> = {}) => ids.map((id, i) => ({ t: task(id, over), e: took({ engines: [engine], tokens: (i + 1) * 100 }) }));

  it('takes one of like size from each model in turn, the most tokens first', () => {
    const q = ratingQueue([list(OPUS, ['o1', 'o2', 'o3']), list(SONNET, ['s1', 's2', 's3'])]);
    expect(new Set(q.slice(0, 2))).toEqual(new Set(['o3', 's3']));
    expect(new Set(q.slice(2, 4).map((id) => id[0]))).toEqual(new Set(['o', 's']));
    expect(new Set(q).size).toBe(6);
  });

  it('leaves out what is rated, not done, or has nothing to look at, and asks again after rework', () => {
    const q = ratingQueue([
      [
        ...list(OPUS, ['rated'], rated(3)),
        ...list(OPUS, ['unsure'], rated(null)),
        ...list(OPUS, ['open'], { status: 'doing' }),
        ...list(OPUS, ['infra'], { type: 'infra' }),
        ...list(OPUS, ['redone'], rated(1, '2026-12-09T00:00:00Z')),
      ],
    ]);
    expect(q).toEqual(['redone']);
  });
});

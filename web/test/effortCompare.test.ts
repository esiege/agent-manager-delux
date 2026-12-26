import { describe, expect, it } from 'vitest';
import type { TaskEffort, TaskSummary } from '@agent-manager-delux/shared';
import { engineComparison, shareText } from '../src/lib/effortCompare';

const MAX = { model: 'claude-opus-5-6', effort: 'max' };
const MED = { model: 'claude-opus-5-6', effort: 'medium' };
const task = (id: string, over: Partial<TaskSummary> = {}) =>
  ({ id, key: id, status: 'done', source: null, points: 2, createdAt: '2026-12-01T00:00:00Z', startedAt: null, doneAt: '2026-12-10T00:00:00Z', ...over }) as TaskSummary;
const took = (over: Partial<TaskEffort> = {}): TaskEffort => ({ seconds: 600, requests: 1, sessions: 1, tokens: 1000, engines: [MAX], ...over });
const SINCE = Date.parse('2026-12-05T00:00:00Z');

describe('engineComparison', () => {
  it('sets each model and effort side by side, mixed ones last and unknown ones counted', () => {
    const tasks = [
      task('a'),
      task('b', { points: 8 }),
      task('c'),
      task('d'),
      task('e'),
      task('old', { doneAt: '2026-12-01T00:00:00Z' }),
      // Reopened and not done again: still counts against max.
      task('f', { status: 'doing', doneAt: null }),
      task('open', { status: 'doing', doneAt: null }),
    ];
    const { rows, unknown } = engineComparison(
      tasks,
      {
        a: took(),
        b: took({ seconds: 2400, corrected: true }),
        c: took({ engines: [MED] }),
        d: took({ engines: [MAX, MED] }),
        e: took({ engines: undefined }),
        old: took(),
        f: took({ partial: true, reopenedAt: '2026-12-11T00:00:00Z' }),
        open: took(),
      },
      SINCE,
    );
    expect(unknown).toBe(1);
    expect(rows.map((r) => [r.key, r.tasks])).toEqual([['claude-opus-5-6|max', 3], ['claude-opus-5-6|medium', 1], ['mixed', 1]]);
    // f's time isn't all known, so it's left out per point.
    expect(rows[0]).toMatchObject({ reopened: 1, corrected: 1, pointsPerTask: 4, secondsPerPoint: 300, tokensPerPoint: 200 });
  });

  it('counts ratings of the first work only, and lists done tasks still to rate', () => {
    const { rows, unrated } = engineComparison(
      [
        task('a', { rating: 'good', ratedAt: '2026-12-10T01:00:00Z' }),
        // Rated before it was reopened, and after.
        task('b', { rating: 'poor', ratedAt: '2026-12-10T01:00:00Z' }),
        task('c', { rating: 'good', ratedAt: '2026-12-12T00:00:00Z' }),
        task('d', { doneAt: '2026-12-09T00:00:00Z' }),
        task('e'),
        task('f', { status: 'doing', doneAt: null }),
      ],
      { a: took(), b: took({ reopenedAt: '2026-12-11T00:00:00Z' }), c: took({ reopenedAt: '2026-12-11T00:00:00Z' }), d: took(), e: took(), f: took({ reopenedAt: '2026-12-11T00:00:00Z' }) },
      SINCE,
    );
    expect(rows[0]).toMatchObject({ tasks: 6, rated: 2, ratings: { good: 1, okay: 0, poor: 1 } });
    expect(unrated.map((t) => t.id)).toEqual(['e', 'd']);
  });

  it('has no numbers per point for tasks with no points', () => {
    const { rows } = engineComparison([task('a', { points: null })], { a: took() }, SINCE);
    expect(rows[0]).toMatchObject({ pointsPerTask: null, secondsPerPoint: null, tokensPerPoint: null });
  });

  it('gives counts, not a share, for few tasks', () => {
    expect(shareText(1, 4)).toBe('1 of 4');
    expect(shareText(3, 20)).toBe('15%');
  });
});

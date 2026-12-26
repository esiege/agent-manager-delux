import type { LoopReview, LoopReviewSuggestion } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { waitingSuggestions } from '../src/lib/loopReviews';

const review = (id: string, askedAt: string, suggestions: LoopReviewSuggestion[] | null) =>
  ({ id, askedAt, answer: suggestions && { suggestions } }) as unknown as LoopReview;

describe('suggestions waiting for Approve all', () => {
  it('lists only the undecided ones, oldest review first, each on one line', () => {
    const reviews = [
      review('new', '2026-12-25T00:00:00Z', [{ text: 'Run the tests\n  once', saves: 'Saves 4 min a run' }]),
      review('open', '2026-12-24T00:00:00Z', null),
      review('old', '2026-12-20T00:00:00Z', [{ text: 'Asked', state: 'asked' }, { text: 'Poll less' }, { text: 'Skipped', state: 'skipped' }]),
    ];
    expect(waitingSuggestions(reviews)).toEqual([
      { key: 'old:1', text: 'Poll less', saves: null },
      { key: 'new:0', text: 'Run the tests once', saves: '4 min a run' },
    ]);
  });
});

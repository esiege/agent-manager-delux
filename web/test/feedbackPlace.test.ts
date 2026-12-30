import { describe, expect, it } from 'vitest';
import { shownSection, statusSection, withLatest, type FeedbackSection } from '../src/lib/feedbackPlace';

describe('where a feedback request shows', () => {
  it('goes by its status', () => {
    expect(statusSection({ status: 'open' })).toBe('waiting');
    expect(statusSection({ status: 'sent' })).toBe('progress');
    expect(statusSection({ status: 'closed' })).toBe('done');
  });

  it('keeps a reopened one where it was, only while it is open', () => {
    const reopened = new Map<string, FeedbackSection>([['a', 'progress'], ['b', 'done']]);
    expect(shownSection({ id: 'a', status: 'open' }, reopened)).toBe('progress');
    expect(shownSection({ id: 'b', status: 'open' }, reopened)).toBe('done');
    expect(shownSection({ id: 'b', status: 'sent' }, reopened)).toBe('progress');
    expect(shownSection({ id: 'c', status: 'open' }, reopened)).toBe('waiting');
  });

  it('shows what an action returned until a load is as new', () => {
    const old = { id: 'a', updatedAt: '2026-12-30T10:00:00.000Z', from: 'load' };
    const mine = { id: 'a', updatedAt: '2026-12-30T10:00:05.000Z', from: 'action' };
    const latest = new Map([['a', mine]]);
    expect(withLatest([old], latest)[0]!.from).toBe('action');
    expect(withLatest([{ ...mine, from: 'load' }], latest)[0]!.from).toBe('load');
  });
});

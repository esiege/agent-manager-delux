import { describe, expect, it } from 'vitest';
import { liveMessages } from '../src/components/LiveReply';

const now = Date.parse('2026-12-31T12:00:00Z');
const c = (id: string, messageId: string | undefined, answered = false, sentAt: string | null = '2026-12-31T11:50:00Z') => ({ id, messageId, answered, sentAt });

describe('liveMessages', () => {
  it('shows each message once, under the last comment it took, while it waits for an answer', () => {
    const live = liveMessages([c('a', 'm1'), c('b', 'm1'), c('c', 'm2', true), c('d', undefined), c('e', 'm3', false, '2026-12-31T11:20:00Z'), c('f', 'm4', false, null)], now);
    expect([...live]).toEqual([['b', 'm1']]);
  });
});

import { describe, expect, it } from 'vitest';
import {
  addToHistory,
  checkSubscriptionsInput,
  checkUsageReport,
  fullUntil,
  homeSubscription,
  lastHours,
  mergeSubscriptionUsage,
  pickSubscription,
  reviewsKey,
  subscriptionIdFor,
  subscriptionVar,
  type SubscriptionUsage,
} from '../src';

const NOW = new Date('2026-12-08T12:00:00Z');
const LATER = '2026-12-08T15:00:00.000Z';
const NEXT_WEEK = '2026-12-14T09:00:00.000Z';
const settings = {
  subscriptions: [
    { id: 'main', name: 'Main' },
    { id: 'second', name: 'Second' },
    { id: 'third', name: 'Third' },
  ],
  switchAt: 95,
};
const use = (subscription: string, week: number, extra: Partial<SubscriptionUsage> = {}): SubscriptionUsage => ({
  subscription,
  agentId: 'pc/claude/s',
  at: '2026-12-08T11:59:00.000Z',
  machine: 'pc',
  sevenDay: { usedPercent: week, resetsAt: NEXT_WEEK },
  ...extra,
});

describe('subscriptions', () => {
  it('names the variable a token is saved in', () => {
    expect(subscriptionVar('main')).toBeNull();
    expect(subscriptionVar('second-ultra')).toBe('CLAUDE_SUB_SECOND_ULTRA');
    expect(subscriptionVar('Bad')).toBeNull();
    expect(subscriptionIdFor('Second Ultra!', ['main'])).toBe('second-ultra');
    expect(subscriptionIdFor('Second Ultra', ['second-ultra'])).toBe('second-ultra-2');
    expect(subscriptionIdFor('2nd', [])).toBe('nd');
  });

  it('is full past switchAt until the window resets, or after a limit stop', () => {
    expect(fullUntil(use('main', 96), 95, NOW)).toBe(NEXT_WEEK);
    expect(fullUntil(use('main', 90), 95, NOW)).toBeNull();
    // Reset already: room again, even with old numbers.
    expect(fullUntil(use('main', 99, { sevenDay: { usedPercent: 99, resetsAt: '2026-12-08T11:00:00.000Z' } }), 95, NOW)).toBeNull();
    // A limit stop with no window known counts for half an hour.
    expect(fullUntil({ subscription: 'main', agentId: 'a', at: '', hitLimitAt: '2026-12-08T11:45:00.000Z' }, 95, NOW)).toBe('2026-12-08T12:15:00.000Z');
    expect(fullUntil({ subscription: 'main', agentId: 'a', at: '', hitLimitAt: '2026-12-08T11:00:00.000Z' }, 95, NOW)).toBeNull();
    // With a window known, until it resets.
    expect(fullUntil(use('main', 50, { hitLimitAt: '2026-12-08T11:00:00.000Z', fiveHour: { usedPercent: 100, resetsAt: LATER } }), 95, NOW)).toBe(NEXT_WEEK);
    expect(fullUntil(null, 95, NOW)).toBeNull();
  });

  it('keeps a loop home while home has room, else moves it down the list', () => {
    expect(pickSubscription('main', settings, [use('main', 50)], NOW)).toBe('main');
    expect(pickSubscription('main', settings, [use('main', 97)], NOW)).toBe('second');
    expect(pickSubscription('main', settings, [use('main', 97), use('second', 99)], NOW)).toBe('third');
    expect(pickSubscription('second', settings, [use('second', 99)], NOW)).toBe('main');
    expect(pickSubscription('main', settings, [use('main', 97), use('second', 99), use('third', 100)], NOW)).toBeNull();
    // A home the list no longer has is main.
    expect(pickSubscription('gone', settings, [], NOW)).toBe('main');
  });

  it('never puts a loop on an API key, and runs reviews only on one', () => {
    const withKey = { ...settings, subscriptions: [{ id: 'main', name: 'Main' }, { id: 'credits', name: 'Credits', apiKey: true }, ...settings.subscriptions.slice(1)] };
    expect(pickSubscription('main', withKey, [use('main', 97)], NOW)).toBe('second');
    expect(pickSubscription('main', withKey, [use('main', 97), use('second', 99), use('third', 99)], NOW)).toBeNull();
    expect(homeSubscription('credits', withKey)).toBe('main');
    expect(reviewsKey({ ...withKey, reviewsOn: 'credits' })).toMatchObject({ id: 'credits' });
    expect(reviewsKey({ ...withKey, reviewsOn: 'second' })).toBeNull();
    expect(reviewsKey({ ...withKey, reviewsOn: null })).toBeNull();
    const input = (extra: Record<string, unknown>) => checkSubscriptionsInput({ subscriptions: withKey.subscriptions, failover: true, switchAt: 95, ...extra });
    expect(input({ reviewsOn: 'credits' })).toMatchObject({ ok: true, value: { reviewsOn: 'credits' } });
    expect(input({})).toMatchObject({ ok: true, value: { subscriptions: expect.arrayContaining([{ id: 'credits', name: 'Credits', apiKey: true }]) } });
    expect(input({ reviewsOn: 'second' })).toMatchObject({ ok: false, error: /API key/ });
    expect(checkSubscriptionsInput({ subscriptions: [{ id: 'main', name: 'M', apiKey: true }], failover: true, switchAt: 95 })).toMatchObject({ ok: false });
  });

  it('counts how far each limit rose, hour by hour', () => {
    const report = (at: string, five: number | null, week: number | null, fiveReset = '2026-12-08T14:00:00.000Z') => ({
      subscription: 'main',
      agentId: 'pc/claude/s',
      at,
      fiveHour: five === null ? null : { usedPercent: five, resetsAt: fiveReset },
      sevenDay: week === null ? null : { usedPercent: week, resetsAt: NEXT_WEEK },
    });
    // The first reading has nothing to rise from.
    let h = addToHistory([], [report('2026-12-08T10:10:00.000Z', 10, 40)], NOW);
    expect(h[0]!.hours).toEqual([{ hour: '2026-12-08T10:00:00.000Z', fiveHourUsed: 0, sevenDayUsed: 0, fiveHour: 10, sevenDay: 40 }]);
    // Rises count once, a PC's lower (older) reading counts for nothing, out of order or not.
    h = addToHistory(h, [report('2026-12-08T10:50:00.000Z', 25, 43), report('2026-12-08T10:40:00.000Z', 20, 42), report('2026-12-08T10:55:00.000Z', 18, 41)], NOW);
    expect(h[0]!.hours[0]).toMatchObject({ fiveHourUsed: 15, sevenDayUsed: 3, fiveHour: 25, sevenDay: 43 });
    // The 5-hour window resets at 14:00: all of the new window's use counts, in the hour it's seen.
    h = addToHistory(h, [report('2026-12-08T13:30:00.000Z', 60, 50), report('2026-12-08T14:20:00.000Z', 5, 51, '2026-12-08T19:00:00.000Z')], NOW);
    expect(h[0]!.hours.map((b) => [b.hour.slice(11, 13), b.fiveHourUsed, b.sevenDayUsed])).toEqual([
      ['10', 15, 3],
      ['13', 35, 7],
      ['14', 5, 1],
    ]);
    // A status line still showing a window that is over counts for nothing.
    h = addToHistory(h, [report('2026-12-08T14:30:00.000Z', 90, null, '2026-12-08T14:00:00.000Z')], NOW);
    expect(h[0]!.hours.at(-1)).toMatchObject({ fiveHourUsed: 5, fiveHour: 5 });

    const rows = lastHours(h[0], 24, new Date('2026-12-08T14:40:00Z'));
    expect(rows).toHaveLength(24);
    expect(rows.at(-1)).toMatchObject({ hour: '2026-12-08T14:00:00.000Z', fiveHourUsed: 5, sevenDayUsed: 1 });
    // Before the first reading nothing is known; after it, an hour with no reading used nothing seen.
    expect(rows.at(-6)).toMatchObject({ hour: '2026-12-08T09:00:00.000Z', sevenDayUsed: null });
    expect(rows.at(-4)).toMatchObject({ hour: '2026-12-08T11:00:00.000Z', sevenDayUsed: 0, sevenDay: null });
    // Only the last 8 days are kept.
    expect(addToHistory(h, [], new Date('2026-12-20T00:00:00Z'))[0]!.hours).toEqual([]);
  });

  it('takes the list only with main in it', () => {
    expect(checkSubscriptionsInput({ subscriptions: settings.subscriptions, failover: true, switchAt: 95 }).ok).toBe(true);
    expect(checkSubscriptionsInput({ subscriptions: [{ id: 'second', name: 'S' }], failover: true, switchAt: 95 })).toMatchObject({ ok: false, error: /main/ });
    expect(checkSubscriptionsInput({ subscriptions: [{ id: 'main', name: 'M' }, { id: 'main', name: 'N' }], failover: true, switchAt: 95 })).toMatchObject({ ok: false });
    expect(checkSubscriptionsInput({ subscriptions: [{ id: 'main', name: 'M' }], failover: true, switchAt: 40 })).toMatchObject({ ok: false });
  });

  it('keeps the newest of each, and the latest limit stop', () => {
    const old = use('main', 40, { at: '2026-12-08T10:00:00.000Z', hitLimitAt: '2026-12-08T09:00:00.000Z' });
    const merged = mergeSubscriptionUsage([old], [use('main', 60, { at: '2026-12-08T11:00:00.000Z' }), use('second', 10)]);
    expect(merged.find((u) => u.subscription === 'main')).toMatchObject({ sevenDay: { usedPercent: 60 }, hitLimitAt: '2026-12-08T09:00:00.000Z' });
    // A stop alone keeps the windows it had.
    const stop = mergeSubscriptionUsage([old], [{ subscription: 'main', agentId: 'a', at: '2026-12-08T11:30:00.000Z', machine: 'pc', hitLimitAt: '2026-12-08T11:30:00.000Z' }]);
    expect(stop[0]).toMatchObject({ sevenDay: { usedPercent: 40 }, hitLimitAt: '2026-12-08T11:30:00.000Z', at: '2026-12-08T11:30:00.000Z' });
    expect(merged).toHaveLength(2);
  });

  it('checks what PCs report', () => {
    expect(checkUsageReport({ subscription: 'main', agentId: 'a', at: '2026-12-08T11:00:00Z', sevenDay: { usedPercent: 12, resetsAt: NEXT_WEEK } })).toMatchObject({ sevenDay: { usedPercent: 12 } });
    expect(checkUsageReport({ subscription: 'Main!', agentId: 'a', at: '2026-12-08T11:00:00Z' })).toBeNull();
    expect(checkUsageReport({ subscription: 'main', agentId: 'a', at: 'soon' })).toBeNull();
  });

});

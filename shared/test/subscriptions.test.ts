import { describe, expect, it } from 'vitest';
import {
  addToHistory,
  checkSubscriptionsInput,
  checkUsageReport,
  fullUntil,
  homeSubscription,
  lastHours,
  mergeSubscriptionUsage,
  nextWeeklyReset,
  pickSubscription,
  setUpOn,
  rankSubscriptions,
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
    // A full 5-hour window holds it until that resets, not the week's.
    expect(fullUntil(use('main', 50, { hitLimitAt: '2026-12-08T11:00:00.000Z', fiveHour: { usedPercent: 100, resetsAt: LATER } }), 95, NOW)).toBe(LATER);
    // A stop with only a roomy week known: until the 5-hour reset if known, else half an hour; never the weekly reset.
    const stop = { at: '2026-12-08T11:45:00.000Z', hitLimitAt: '2026-12-08T11:45:00.000Z' };
    expect(fullUntil(use('main', 9, stop), 95, NOW)).toBe('2026-12-08T12:15:00.000Z');
    expect(fullUntil(use('main', 9, { ...stop, fiveHour: { usedPercent: 40, resetsAt: LATER } }), 95, NOW)).toBe(LATER);
    // A reading after the stop with room clears it.
    expect(fullUntil(use('main', 9, { at: '2026-12-08T11:50:00.000Z', hitLimitAt: '2026-12-08T11:45:00.000Z', fiveHour: { usedPercent: 40, resetsAt: LATER } }), 95, NOW)).toBeNull();
    expect(fullUntil(null, 95, NOW)).toBeNull();
  });

  it('knows a PC is set up for main, and for another plan only once it names its token', () => {
    expect(setUpOn('main', null)).toBe(true);
    expect(setUpOn('second', ['CLAUDE_SUB_SECOND'])).toBe(true);
    expect(setUpOn('second', ['CLAUDE_SUB_THIRD'])).toBe(false);
    // An older agentctl that doesn't say: not as far as anyone knows.
    expect(setUpOn('second', undefined)).toBe(false);
  });

  it('uses first the plan under its cap whose week resets soonest, then the one with less used', () => {
    const SOON = '2026-12-10T09:00:00.000Z';
    // Nothing seen: the list's order.
    expect(pickSubscription(settings, [], NOW)).toBe('main');
    // A plan never seen counts as resetting last: its week starts at its first use.
    expect(pickSubscription(settings, [use('main', 50)], NOW)).toBe('main');
    expect(pickSubscription(settings, [use('main', 50), use('second', 10, { sevenDay: { usedPercent: 10, resetsAt: SOON } })], NOW)).toBe('second');
    // Same reset: the one with less of its week used.
    expect(pickSubscription(settings, [use('main', 50), use('second', 20)], NOW)).toBe('second');
    // At its cap: the next.
    expect(pickSubscription(settings, [use('main', 97)], NOW)).toBe('second');
    expect(pickSubscription(settings, [use('main', 97), use('second', 99)], NOW)).toBe('third');
    expect(pickSubscription(settings, [use('main', 97), use('second', 99), use('third', 100)], NOW)).toBeNull();
    // On a PC set up for main and the third only: the best of those.
    const has = (id: string) => setUpOn(id, ['CLAUDE_SUB_THIRD']);
    expect(pickSubscription(settings, [use('main', 97)], NOW, has)).toBe('third');
    expect(pickSubscription(settings, [use('main', 50), use('second', 10, { sevenDay: { usedPercent: 10, resetsAt: SOON } })], NOW, has)).toBe('main');
    // Each plan's own cap: main keeps 10% back, second runs to 100%.
    const capped = { ...settings, subscriptions: [{ id: 'main', name: 'Main', maxPercent: 90 }, { id: 'second', name: 'Second', maxPercent: 100 }] };
    expect(pickSubscription(capped, [use('main', 91), use('second', 97)], NOW)).toBe('second');
    expect(rankSubscriptions(capped, [use('main', 91), use('second', 97)], NOW)).toEqual([
      { id: 'second', cap: 100, fullUntil: null, weeklyResetsAt: NEXT_WEEK, weeklyUsed: 97 },
      { id: 'main', cap: 90, fullUntil: NEXT_WEEK, weeklyResetsAt: NEXT_WEEK, weeklyUsed: 91 },
    ]);
  });

  it('puts the least used first when the owner says so', () => {
    const SOON = '2026-12-10T09:00:00.000Z';
    const usage = [use('main', 40, { sevenDay: { usedPercent: 40, resetsAt: SOON } }), use('second', 10)];
    const two = { ...settings, subscriptions: settings.subscriptions.slice(0, 2) };
    expect(pickSubscription(two, usage, NOW)).toBe('main');
    expect(pickSubscription({ ...two, priority: 'least-used' }, usage, NOW)).toBe('second');
    // A plan never seen counts as unused.
    expect(pickSubscription({ ...settings, priority: 'least-used' }, [use('main', 40), use('second', 10)], NOW)).toBe('third');
    expect(checkSubscriptionsInput({ subscriptions: [{ id: 'main', name: 'M' }], failover: true, switchAt: 95, priority: 'least-used' })).toMatchObject({ ok: true, value: { priority: 'least-used' } });
    expect(checkSubscriptionsInput({ subscriptions: [{ id: 'main', name: 'M' }], failover: true, switchAt: 95, priority: 'random' })).toMatchObject({ ok: false });
  });

  it('rolls a weekly reset already past on a week at a time', () => {
    expect(nextWeeklyReset(use('main', 50), NOW)).toBe(Date.parse(NEXT_WEEK));
    expect(nextWeeklyReset(use('main', 50, { sevenDay: { usedPercent: 50, resetsAt: '2026-12-01T09:00:00.000Z' } }), NOW)).toBe(Date.parse('2026-12-15T09:00:00.000Z'));
    expect(nextWeeklyReset(null, NOW)).toBeNull();
    // A week that reset since its reading has its whole limit back.
    const old = use('main', 99, { sevenDay: { usedPercent: 99, resetsAt: '2026-12-08T09:00:00.000Z' } });
    expect(rankSubscriptions(settings, [old], NOW)[0]).toMatchObject({ id: 'main', weeklyUsed: 0, weeklyResetsAt: '2026-12-15T09:00:00.000Z', fullUntil: null });
  });

  it('takes a cap per plan, from 50 to 100', () => {
    const input = (maxPercent: unknown) => checkSubscriptionsInput({ subscriptions: [{ id: 'main', name: 'M', maxPercent }], failover: true, switchAt: 95 });
    expect(input(90)).toMatchObject({ ok: true, value: { subscriptions: [{ id: 'main', name: 'M', maxPercent: 90 }] } });
    expect(input(undefined)).toMatchObject({ ok: true, value: { subscriptions: [{ id: 'main', name: 'M' }] } });
    expect(input(101)).toMatchObject({ ok: false });
    expect(input(49.5)).toMatchObject({ ok: false });
  });

  it('never puts a loop on an API key, and runs reviews only on one', () => {
    const withKey = { ...settings, subscriptions: [{ id: 'main', name: 'Main' }, { id: 'credits', name: 'Credits', apiKey: true }, ...settings.subscriptions.slice(1)] };
    expect(pickSubscription(withKey, [use('main', 97)], NOW)).toBe('second');
    expect(pickSubscription(withKey, [use('main', 97), use('second', 99), use('third', 99)], NOW)).toBeNull();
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

describe('offMainMachines', () => {
  it('singles out PCs whose own sign-in differs from most, and none on a tie', async () => {
    const { offMainMachines } = await import('../src/subscriptions');
    expect(offMainMachines([{ machine: 'a', signIn: 'x' }, { machine: 'b', signIn: 'x' }, { machine: 'c', signIn: 'y' }, { machine: 'd' }])).toEqual(['c']);
    expect(offMainMachines([{ machine: 'a', signIn: 'x' }, { machine: 'b', signIn: 'y' }])).toEqual([]);
    expect(offMainMachines([{ machine: 'a', signIn: 'x' }, { machine: 'b' }])).toEqual([]);
  });
});

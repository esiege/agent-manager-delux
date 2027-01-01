import { describe, expect, it } from 'vitest';
import { bumpVersion, checkReleaseSettings, DEFAULT_RELEASE_SETTINGS, parseVersion, planRelease, releaseSettingsFor, scheduleSlots, versionBump } from '../src/releaseSettings';

const stories = (n: number) => Array.from({ length: n }, (_, i) => ({ story: `S-${i}`, at: `2026-12-0${(i % 3) + 1}T10:00:00Z` }));
const base = { game: 'Vanworld', product: null, source: 'game' as const, now: new Date('2026-12-03T12:00:00Z') };
const last = { version: 'v1.46.2', releasedAt: '2026-11-30T09:00:00Z', id: 'x' };

describe('versions', () => {
  it('reads and raises MAJOR.MINOR.PATCH, keeping the prefix', () => {
    expect(parseVersion('Web v1.46.0-rc1')).toEqual({ prefix: 'Web v', major: 1, minor: 46, patch: 0, rest: '-rc1' });
    expect(bumpVersion('v1.46.2', 'minor')).toBe('v1.47.0');
    expect(bumpVersion('1.46', 'patch')).toBe('1.46.1');
    expect(bumpVersion('nightly', 'patch')).toBeNull();
    expect(versionBump('v1.46.2', 'v2.0.0')).toBe('major');
    expect(versionBump('v1.46.2', 'v1.47.0')).toBe('minor');
    expect(versionBump('v1.46.2', 'v1.46.3')).toBe('patch');
    expect(versionBump('v1.46.2', 'v1.45.9')).toBe('older');
  });
});

describe('settings', () => {
  it('checks what is sent and falls back to the default, then the built-in settings', () => {
    expect(checkReleaseSettings({ ...DEFAULT_RELEASE_SETTINGS, timeZone: 'Mars/Base' }).ok).toBe(false);
    expect(checkReleaseSettings({ ...DEFAULT_RELEASE_SETTINGS, cadence: 'scheduled', days: [] }).ok).toBe(false);
    expect(checkReleaseSettings({ ...DEFAULT_RELEASE_SETTINGS, minorStories: 0 }).ok).toBe(false);
    expect(checkReleaseSettings({ ...DEFAULT_RELEASE_SETTINGS, days: [5, 1, 1] })).toMatchObject({ ok: true, values: { days: [1, 5] } });
    const rec = (game: string, minorStories: number) => ({ game, values: { ...DEFAULT_RELEASE_SETTINGS, minorStories }, updatedAt: '', updatedBy: '' });
    expect(releaseSettingsFor([rec('', 10), rec('vanworld', 5)], 'Vanworld')).toMatchObject({ source: 'game', values: { minorStories: 5 } });
    expect(releaseSettingsFor([rec('', 10)], 'Other')).toMatchObject({ source: 'default', values: { minorStories: 10 } });
    expect(releaseSettingsFor([], 'Other').source).toBe('built-in');
  });
});

describe('schedules', () => {
  it('finds the last and next release time in the time zone', () => {
    // Thursday 2026-12-03 12:00 UTC is 04:00 in Los Angeles: today's 08:00 hasn't come yet.
    const { previous, next } = scheduleSlots({ days: [1, 2, 3, 4, 5], time: '08:00', timeZone: 'America/Los_Angeles' }, base.now);
    expect(previous?.toISOString()).toBe('2026-12-02T16:00:00.000Z');
    expect(next?.toISOString()).toBe('2026-12-03T16:00:00.000Z');
    const weekly = scheduleSlots({ days: [1], time: '08:00', timeZone: 'UTC' }, base.now);
    expect(weekly.previous?.toISOString()).toBe('2026-11-30T08:00:00.000Z');
    expect(weekly.next?.toISOString()).toBe('2026-12-07T08:00:00.000Z');
  });
});

describe('the plan', () => {
  it('raises MINOR once enough stories are finished, PATCH before', () => {
    const settings = { ...DEFAULT_RELEASE_SETTINGS, minorStories: 15 };
    expect(planRelease({ ...base, settings, last, stories: stories(15) })).toMatchObject({ next: 'v1.47.0', bump: 'minor', hotfix: 'v1.46.3', due: false });
    expect(planRelease({ ...base, settings, last, stories: stories(3) })).toMatchObject({ next: 'v1.46.3', bump: 'patch', storiesSince: 3 });
    expect(planRelease({ ...base, settings: { ...settings, hotfixes: false }, last, stories: [] }).hotfix).toBeNull();
    expect(planRelease({ ...base, settings, last: null, stories: [] })).toMatchObject({ next: null, bump: null });
  });

  it('raises MINOR after 15 releases too, so PATCH never passes 15, a critical fix included', () => {
    const at = (version: string, storiesSinceMinor = 0) =>
      planRelease({ ...base, settings: DEFAULT_RELEASE_SETTINGS, last: { ...last, version }, stories: [], storiesSinceMinor });
    expect(at('1.54.14')).toMatchObject({ next: '1.54.15', bump: 'patch', hotfix: '1.54.15' });
    expect(at('1.54.15')).toMatchObject({ next: '1.55.0', bump: 'minor', hotfix: '1.55.0', releasesSinceMinor: 15 });
    expect(at('1.54.95').next).toBe('1.55.0');
    // Stories add up across the releases since MINOR last went up.
    expect(at('1.54.4', 14).next).toBe('1.54.5');
    expect(at('1.54.4', 15)).toMatchObject({ next: '1.55.0', hotfix: '1.54.5', storiesSince: 0 });
  });

  it('is due after enough stories on a progress cadence', () => {
    const settings = { ...DEFAULT_RELEASE_SETTINGS, cadence: 'progress' as const, progressStories: 5 };
    expect(planRelease({ ...base, settings, last, stories: stories(4) }).due).toBe(false);
    expect(planRelease({ ...base, settings, last, stories: stories(5) }).due).toBe(true);
  });

  it('is due when the person asked for one, until a release goes out after it', () => {
    const settings = { ...DEFAULT_RELEASE_SETTINGS, cadence: 'progress' as const, progressStories: 5 };
    const last = { version: 'v1.46.2', releasedAt: '2026-12-01T09:00:00Z', id: 'r1' };
    const request = { at: '2026-12-02T09:00:00Z', by: 'owner', task: 'T-9' };
    const asked = planRelease({ ...base, settings, last, stories: stories(1), request });
    expect(asked).toMatchObject({ due: true, requested: request, next: 'v1.46.3' });
    expect(asked.why).toMatch(/asked for a release now .*T-9/);
    const after = { ...last, releasedAt: '2026-12-02T10:00:00Z' };
    expect(planRelease({ ...base, settings, last: after, stories: stories(1), request })).toMatchObject({ due: false, requested: null });
    expect(planRelease({ ...base, settings, last: null, stories: [], request })).toMatchObject({ due: true, requested: request });
  });

  it('is due when a scheduled time passed since the last release, with something to release', () => {
    const settings = { ...DEFAULT_RELEASE_SETTINGS, cadence: 'scheduled' as const, days: [0, 1, 2, 3, 4, 5, 6], time: '08:00', timeZone: 'UTC' };
    expect(planRelease({ ...base, settings, last, stories: stories(2) })).toMatchObject({ due: true, nextAt: '2026-12-04T08:00:00.000Z' });
    expect(planRelease({ ...base, settings, last, stories: [] }).due).toBe(false);
    const fresh = { ...last, releasedAt: '2026-12-03T08:30:00Z' };
    expect(planRelease({ ...base, settings, last: fresh, stories: stories(2) }).due).toBe(false);
  });

  it("counts a release earlier the same day, in the schedule's time zone, as that day's", () => {
    const settings = { ...DEFAULT_RELEASE_SETTINGS, cadence: 'scheduled' as const, days: [0, 1, 2, 3, 4, 5, 6], time: '08:00', timeZone: 'America/Los_Angeles' };
    const plan = (releasedAt: string, now: string) => planRelease({ ...base, settings, last: { ...last, releasedAt }, stories: stories(2), now: new Date(now) });
    // Out at 07:55, asked at 10:00: that was today's, and the next is tomorrow's.
    expect(plan('2026-12-28T15:55:16Z', '2026-12-28T18:00:00Z')).toMatchObject({ due: false, dueSince: null, nextAt: '2026-12-29T16:00:00.000Z' });
    // Asked at 07:58, before today's time: today's is already out.
    expect(plan('2026-12-28T15:55:16Z', '2026-12-28T15:58:00Z')).toMatchObject({ due: false, nextAt: '2026-12-29T16:00:00.000Z' });
    // Out at 23:00 the evening before (the same day in UTC): today's is still due.
    expect(plan('2026-12-28T07:00:00Z', '2026-12-28T18:00:00Z')).toMatchObject({ due: true, dueSince: '2026-12-28T16:00:00.000Z' });
    // The day after, it's due again.
    expect(plan('2026-12-28T15:55:16Z', '2026-12-29T16:01:00Z').due).toBe(true);
  });
});

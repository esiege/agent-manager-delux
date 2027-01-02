import { steamByRelease, type Release, type SteamGameView, type SteamRun } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';

const release = (version: string, day: number, more: Partial<Release> = {}) =>
  ({
    id: version,
    version,
    project: 'Vanworld',
    title: null,
    url: 'https://x.test',
    type: 'game',
    releasedAt: `2027-01-0${day}T00:00:00Z`,
    createdAt: `2027-01-0${day}T00:00:00Z`,
    ...more,
  }) as Release;
const releases = [
  release('v0.47.0', 3),
  release('v0.46.0', 2),
  release('site 1', 4, { type: 'website' }),
  release('guide 1', 4, { product: 'Field Guide' }),
  release('other 1', 4, { project: 'Other' }),
];
const run = (id: string, build: string, state: SteamRun['state']) => ({ id, state, scope: 'upload', upload: { build }, steps: [] }) as unknown as SteamRun;
const view = (upload: Partial<NonNullable<SteamGameView['upload']>>, more: Partial<SteamGameView> = {}) =>
  ({
    config: { game: 'vanworld', stagingBranch: 'staging' },
    staging: null,
    production: null,
    pending: null,
    previous: null,
    upload: { runs: [], build: null, branchToMake: null, ...upload },
    ...more,
  }) as unknown as SteamGameView;
const build = (buildId: number, version: string | null) => ({ buildId, description: null, release: version ? { id: version, version, title: null } : null });

describe('steamByRelease', () => {
  it("covers the game's own releases, not websites, guides or other games", () => {
    expect([...steamByRelease(view({}), releases).keys()]).toEqual(['v0.47.0', 'v0.46.0']);
  });

  it('offers the finished package only on its own release', () => {
    const by = steamByRelease(view({ build: 'v0.46.0 test 2 (abc1234)' }), releases);
    expect(by.get('v0.46.0')).toMatchObject({ packaged: true, packagedVersion: null });
    expect(by.get('v0.47.0')).toMatchObject({ packaged: false, packagedVersion: 'v0.46.0' });
  });

  it('offers a package with no release nowhere', () => {
    const by = steamByRelease(view({ build: 'v0.46.5 (abc1234)' }), releases);
    expect([...by.values()].map((o) => [o.packaged, o.packagedVersion])).toEqual([
      [false, null],
      [false, null],
    ]);
  });

  it('gives each release its own last run, and says when another is under way', () => {
    const by = steamByRelease(
      view({ runs: [run('b', 'v0.47.0 (b)', 'running'), run('a', 'v0.46.0 (a)', 'done')], branchToMake: { run: 'a', buildId: 1 } }),
      releases,
    );
    expect(by.get('v0.47.0')).toMatchObject({ run: { id: 'b' }, otherRun: null, branchToMake: false });
    expect(by.get('v0.46.0')).toMatchObject({ run: { id: 'a' }, otherRun: { id: 'b' }, branchToMake: true });
  });

  it('puts Promote on the release staging has and Roll back on the one it puts back', () => {
    const by = steamByRelease(
      view({}, { staging: build(3, 'v0.47.0'), production: build(2, null), previous: { buildId: 1, version: 'v0.46.0' } } as Partial<SteamGameView>),
      releases,
    );
    expect(by.get('v0.47.0')).toMatchObject({ staged: true, promote: { buildId: 3 }, rollback: null });
    expect(by.get('v0.46.0')).toMatchObject({ staged: false, promote: null, rollback: { buildId: 1 } });
  });

  it('keeps a staging build no release matches in sight, on the newest, and nothing to promote when players have it', () => {
    const by = steamByRelease(view({}, { staging: build(3, null) } as Partial<SteamGameView>), releases);
    expect(by.get('v0.47.0')).toMatchObject({ staged: false, promote: { buildId: 3 } });
    const same = steamByRelease(view({}, { staging: build(3, 'v0.47.0'), production: build(3, 'v0.47.0') } as Partial<SteamGameView>), releases);
    expect(same.get('v0.47.0')).toMatchObject({ live: true, promote: null });
  });
});

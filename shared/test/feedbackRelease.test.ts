import { describe, expect, it } from 'vitest';
import { feedbackReleases, type Feedback, type Release } from '../src';

const release = (version: string, releasedAt: string, extra: Partial<Release> = {}): Release =>
  ({ id: `g-${version}`, project: 'Game', version, releasedAt, createdAt: releasedAt, url: 'https://x', notes: null, ...extra }) as Release;

const request = (id: string, extra: Partial<Feedback> = {}): Feedback =>
  ({
    id,
    agentName: 'agent',
    project: 'game',
    status: 'closed',
    history: [
      { status: 'open', at: '2026-12-01T00:00:00Z', by: 'agent', note: null },
      { status: 'closed', at: '2026-12-02T00:00:00Z', by: 'agent', note: 'Done' },
    ],
    ...extra,
  }) as Feedback;

describe('feedbackReleases', () => {
  const releases = [release('1.0', '2026-12-01T12:00:00Z'), release('1.1', '2026-12-03T00:00:00Z'), release('1.2', '2026-12-05T00:00:00Z')];

  it('takes the first release out after the agent closed it, any case of the game name', () => {
    expect(feedbackReleases([request('a')], releases).a?.version).toBe('1.1');
  });

  it('says null when the game has releases but none since', () => {
    const late = request('b', { history: [{ status: 'closed', at: '2026-12-06T00:00:00Z', by: 'agent', note: null }] });
    expect(feedbackReleases([late], releases)).toEqual({ b: null });
  });

  it('leaves out requests in progress, without a game, of a game with no releases, or the person closed', () => {
    const list = [
      request('c', { status: 'implementing' }),
      request('d', { project: null }),
      request('e', { project: 'Other' }),
      request('f', { history: [{ status: 'closed', at: '2026-12-02T00:00:00Z', by: 'owner', note: 'Closed by owner' }] }),
    ];
    expect(feedbackReleases(list, releases)).toEqual({});
  });

  it('takes the release whose notes name its task or its id, even before it closed', () => {
    const named = [...releases.slice(0, 2), release('1.2', '2026-12-05T00:00:00Z', { notes: '- Fixed the door (T-12)' })];
    const filed = request('g', { status: 'filed', tasks: [{ project: 'Game', key: 'T-12', title: 'Door', at: '2026-12-02T00:00:00Z' }] });
    expect(feedbackReleases([filed], named).g?.version).toBe('1.2');
    const id = '55f94c27-78d6-4bf2-9a0b-dbb839c5fd0b';
    const cited = [...releases.slice(0, 2), release('1.2', '2026-12-05T00:00:00Z', { notes: `Fixed (Feedback ${id})` })];
    expect(feedbackReleases([request(id, { status: 'implementing' })], cited)[id]?.version).toBe('1.2');
  });

  it("prefers the game's own releases to a product's", () => {
    const withGuide = [release('g1', '2026-12-02T12:00:00Z', { id: 'guide', product: 'Field Guide' }), ...releases];
    expect(feedbackReleases([request('h')], withGuide).h?.version).toBe('1.1');
  });
});

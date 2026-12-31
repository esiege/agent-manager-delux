import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changesBetween,
  namesVersion,
  OWNER_WRITE_HEADER,
  readSteamBranches,
  readSteamBuilds,
  type Release,
  type SteamGameView,
  type SteamResponse,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { createKey } from '../src/handlers/keys';
import { listSteam, promoteSteam, saveSteamSettings, stopSteamWait } from '../src/handlers/steam';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const KEY = 'A'.repeat(32);
const GAME = 'Vanworld';
const CONFIG = { appId: 480, steamId: '76561198000000001', stagingBranch: 'staging', promotions: true };
let clock: Date;
let ctx: Ctx;

/** A pretend Steam: builds, branches, and how it answers a promotion. */
let steam: {
  builds: Record<string, unknown>;
  branches: Record<string, number>;
  answer: () => Response | Promise<Response>;
  applies: boolean;
  posts: URLSearchParams[];
  urls: string[];
  keys: (string | null)[];
};

function call(handler: Handler, method: string, body?: unknown, opts: { owner?: boolean; key?: string; write?: boolean } = { owner: true }) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    if (method === 'POST' && opts.write !== false) headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: 'https://manager.test/api/v1/releases/steam', headers, body: body === undefined ? '' : JSON.stringify(body) };
  return guarded(handler, () => {})(req, ctx);
}

const release = (version: string, day: string, extra: Partial<Release> = {}): Release => ({
  id: version.padEnd(32, '0'),
  agentId: 'a',
  agentName: 'dev',
  kind: 'claude-code',
  project: GAME,
  machine: 'pc',
  version,
  title: null,
  url: 'https://example.com',
  links: [],
  notes: `Notes of ${version}`,
  comment: null,
  releasedAt: `${day}T00:00:00Z`,
  createdAt: `${day}T00:00:00Z`,
  updatedAt: `${day}T00:00:00Z`,
  keyName: 'k',
  ...extra,
});
const look = async () => ((await call(listSteam, 'GET')).body as SteamResponse).games[0]!;
const setup = (config: unknown = CONFIG) => call(saveSteamSettings, 'POST', { game: GAME, config });
const promote = (over: Record<string, unknown> = {}) => call(promoteSteam, 'POST', { game: GAME, kind: 'promote', buildId: 103, liveBuildId: 101, ...over });
const production = async () => (await ctx.store.listReleases(100)).filter((r) => r.product === 'Production');

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-31T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER, STEAM_PUBLISHER_KEY: KEY } };
  steam = {
    builds: {
      101: { BuildID: 101, Description: 'v0.44.0' },
      102: { BuildID: 102, Description: 'v0.45.0' },
      103: { BuildID: 103, Description: 'v0.46.0 staging' },
    },
    branches: { public: 101, staging: 103 },
    answer: () => Response.json({ response: { result: 1 } }),
    applies: true,
    posts: [],
    urls: [],
    keys: [],
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    steam.urls.push(url);
    steam.keys.push(new Headers(init.headers).get('x-webapi-key'));
    if (url.includes('GetAppBuilds')) return Response.json({ response: { result: 1, builds: steam.builds } });
    if (url.includes('GetAppBetas'))
      return Response.json({ response: { result: 1, betas: Object.fromEntries(Object.entries(steam.branches).map(([k, v]) => [k, { BuildID: v }])) } });
    const body = init.body as URLSearchParams;
    steam.posts.push(body);
    const res = await steam.answer();
    if (res.status === 200 && steam.applies) steam.branches.public = Number(body.get('buildid'));
    return res;
  });
  for (const r of [
    release('v0.44.0', '2026-12-23'),
    release('v0.45.0', '2026-12-28'),
    release('v0.46.0', '2026-12-30'),
    release('v1.6.4', '2026-12-29', { product: 'Field Guide' }),
  ])
    await ctx.store.putRelease(r);
});
afterEach(() => vi.unstubAllGlobals());

describe('reading Steam', () => {
  it('matches a whole version only', () => {
    expect(namesVersion('v0.46.0 staging', '0.46.0')).toBe(true);
    expect(namesVersion('Build 0.46.0.', 'v0.46.0')).toBe(true);
    for (const d of ['v0.46.01', '10.46.0', 'v0.46.0-rc1', 'v0.46.0.2', '1.0.46.0']) expect(namesVersion(d, 'v0.46.0')).toBe(false);
  });
  it('reads lists and maps, and turns away what it does not know', () => {
    expect(readSteamBuilds({ response: { builds: [{ buildid: '7', description: 'x' }] } })).toEqual([{ buildId: 7, description: 'x' }]);
    expect(readSteamBranches({ response: { betas: { public: { BuildID: 0 } } } })!.get('public')).toBeNull();
    expect(readSteamBuilds({ response: {} })).toBeNull();
    expect(readSteamBranches({ response: { betas: { public: { build: 4 } } } })).toBeNull();
  });
  it('keeps long notes under the limit and says what it left out', () => {
    const own = ['v3', 'v2', 'v1', 'v0'].map((v) => release(v, '2026-12-01', { notes: 'n'.repeat(400) }));
    const { notes, count } = changesBetween(own, own[3]!, own[0]!, 1000);
    expect(count).toBe(3);
    expect(notes!.length).toBeLessThanOrEqual(1000);
    expect(notes).toContain('earlier release');
  });
});

describe('the panel', () => {
  it('shows both branches with their releases, and the notes between', async () => {
    await setup();
    const v = await look();
    expect(v.staging).toMatchObject({ buildId: 103, release: { version: 'v0.46.0' } });
    expect(v.production).toMatchObject({ buildId: 101, release: { version: 'v0.44.0' } });
    expect(v.changesCount).toBe(2);
    expect(v.changes).toContain('Notes of v0.45.0');
    expect(v.changes).not.toContain('Notes of v0.44.0');
    expect(v.changes).not.toContain('v1.6.4');
  });
  it('never puts the key in an address or an answer', async () => {
    await setup();
    await promote();
    const res = await call(listSteam, 'GET');
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(steam.urls.join()).not.toContain(KEY);
    expect(new Set(steam.keys)).toEqual(new Set([KEY]));
  });
  it('says why when Steam cannot be read', async () => {
    await setup({ ...CONFIG, promotions: false });
    delete (steam.branches as Record<string, unknown>).staging;
    expect((await look()).error).toContain('no branch named staging');
  });
});

describe('who and what is let through', () => {
  it('only lets the owner in', async () => {
    await setup();
    const { secret } = (await call(createKey, 'POST', { name: 'pc' })).body as { secret: string };
    expect((await call(promoteSteam, 'POST', {}, { key: secret })).status).toBe(401);
    expect((await call(listSteam, 'GET', undefined, { key: secret })).status).toBe(401);
    expect((await call(promoteSteam, 'POST', {}, { owner: true, write: false })).status).toBe(403);
    expect(steam.posts).toHaveLength(0);
  });
  it('turns promotions on only when Steam can be read', async () => {
    steam.branches = { public: 101 };
    expect((await setup()).status).toBe(502);
    expect(await ctx.store.getSteamRecords()).toHaveLength(0);
    ctx.env.STEAM_PUBLISHER_KEY = '';
    expect((await setup()).status).toBe(409);
  });
  it('turns away bad settings', async () => {
    for (const bad of [{ stagingBranch: 'public' }, { stagingBranch: 'Default' }, { steamId: '123' }, { appId: 0 }])
      expect((await setup({ ...CONFIG, ...bad })).status).toBe(400);
  });
  it('refuses while promotions are off', async () => {
    await setup({ ...CONFIG, promotions: false });
    expect((await promote()).status).toBe(409);
    expect(steam.posts).toHaveLength(0);
  });
  it('refuses when staging or production changed since the owner looked', async () => {
    await setup();
    expect((await promote({ buildId: 102 })).status).toBe(409);
    expect((await promote({ liveBuildId: 100 })).status).toBe(409);
    expect((await promote({ kind: 'rollback', buildId: 102 })).status).toBe(409);
    expect(steam.posts).toHaveLength(0);
  });
});

describe('promoting', () => {
  it('makes the staging build live and records the production release', async () => {
    await setup();
    const res = await promote();
    expect(res.status).toBe(200);
    expect(Object.fromEntries(steam.posts[0]!)).toEqual({ appid: '480', buildid: '103', betakey: 'public', steamid: CONFIG.steamId, description: 'v0.46.0' });
    const v = res.body as SteamGameView;
    expect(v.pending).toBeNull();
    expect(v.history[0]).toMatchObject({ state: 'live', version: 'v0.46.0', fromVersion: 'v0.44.0' });
    const [p, ...more] = await production();
    expect(more).toHaveLength(0);
    expect(p).toMatchObject({ version: 'v0.46.0', url: 'https://store.steampowered.com/app/480' });
    expect(p!.notes).toContain('Notes of v0.45.0');
    // The staging release is left as it was.
    expect((await ctx.store.getRelease(release('v0.46.0', '2026-12-30').id))!.product).toBeUndefined();
  });
  it('waits for the phone, then finishes when Steam shows it live', async () => {
    await setup();
    steam.answer = () => new Response('{}', { status: 201 });
    expect(((await promote()).body as SteamGameView).pending!.note).toContain('mobile app');
    expect(await production()).toHaveLength(0);
    expect((await promote()).status).toBe(409);
    expect(steam.posts).toHaveLength(1);
    clock = new Date('2026-12-31T12:05:00Z');
    steam.branches.public = 103;
    const v = await look();
    expect(v.pending).toBeNull();
    expect(v.history[0]!.endedAt).toBe('2026-12-31T12:05:00.000Z');
    expect(await production()).toHaveLength(1);
  });
  it('keeps waiting when the answer is lost, and clears when Steam refuses', async () => {
    await setup();
    steam.answer = () => Promise.reject(new Error('reset'));
    expect(((await promote()).body as SteamGameView).pending!.note).toContain('may still go through');
    expect(((await call(stopSteamWait, 'POST', { game: GAME })).body as SteamGameView).history[0]!.state).toBe('stopped');
    steam.answer = () => new Response('no', { status: 403 });
    expect((await promote()).status).toBe(502);
    expect((await look()).pending).toBeNull();
    steam.answer = () => Response.json({ response: { result: 8 } });
    steam.applies = false;
    expect((await promote()).status).toBe(502);
    expect((await look()).pending).toBeNull();
  });
  it('rolls back to the build before, and does not offer the backed-out one after', async () => {
    await setup();
    await promote();
    expect((await look()).previous).toEqual({ buildId: 101, version: 'v0.44.0' });
    const res = await promote({ kind: 'rollback', buildId: 101, liveBuildId: 103 });
    expect(res.status).toBe(200);
    expect(steam.branches.public).toBe(101);
    expect((res.body as SteamGameView).previous).toBeNull();
    expect(await production()).toHaveLength(1);
  });
});

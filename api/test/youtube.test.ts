import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSET_LIMITS,
  OWNER_WRITE_HEADER,
  youtubeTagsLength,
  type Asset,
  type AssetsResponse,
  type YouTubeUploadResponse,
  type YouTubeView,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { resetDriveTokens } from '../src/drive';
import { assetVersion, listAssets, updateAsset } from '../src/handlers/assets';
import { saveAssetStorage } from '../src/handlers/assetStorage';
import { connectYouTube, defaultYouTube, disconnectYouTube, getYouTube, googleCallback, sendYouTubePart, startYouTubeUpload, stopYouTubeUpload } from '../src/handlers/youtube';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryMediaStore } from '../src/store/media';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const CLIENT = '123-abc.apps.googleusercontent.com';
const PART = ASSET_LIMITS.partBytes;
const ID = '11111111-1111-4111-8111-111111111111';
const SCOPES = 'openid https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';

/** Just enough of Google's token endpoint and YouTube's resumable upload. */
class FakeYouTube {
  scope = SCOPES;
  channels: unknown[] = [{ id: 'UC1', snippet: { title: 'My Games' } }];
  /** Which Google sign-in the next connect gives, and which one each upload call used. */
  account = '';
  used: string[] = [];
  privacy: string | null = null;
  meta: { snippet: Record<string, unknown>; status: Record<string, unknown> } | null = null;
  got = Buffer.alloc(0);
  total = 0;
  videos = 0;
  /** Set to make the next calls to an upload fail. */
  session: 'ok' | 'gone' | 'loseAnswer' = 'ok';
  refuse: { status: number; reason: string } | null = null;

  fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: extra });
    if (url.host === 'oauth2.googleapis.com') {
      const form = new URLSearchParams(String(init.body));
      return form.get('grant_type') === 'refresh_token'
        ? json({ access_token: `access${form.get('refresh_token')!.slice('refresh-yt'.length)}`, expires_in: 3600 })
        : json({ refresh_token: `refresh-yt${this.account}`, scope: this.scope });
    }
    const auth = headers.get('authorization')!;
    expect(auth).toMatch(/^Bearer access/);
    if (url.pathname !== '/youtube/v3/channels') this.used.push(auth.slice('Bearer access'.length));
    if (this.refuse) return json({ error: { message: 'no', errors: [{ reason: this.refuse.reason }] } }, this.refuse.status);
    if (url.pathname === '/youtube/v3/channels') return json({ items: this.channels });
    if (url.pathname === '/upload/youtube/v3/videos') {
      this.meta = JSON.parse(String(init.body));
      this.total = Number(headers.get('x-upload-content-length'));
      this.got = Buffer.alloc(0);
      return json({}, 200, { location: 'https://upload.fake/secret-session' });
    }
    if (url.host !== 'upload.fake') throw new Error(`Fake YouTube has no ${url}`);
    if (this.session === 'gone') return new Response('', { status: 404 });
    const range = headers.get('content-range')!;
    const put = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
    if (put) {
      expect(Number(put[1])).toBe(this.got.length);
      this.got = Buffer.concat([this.got, Buffer.from(init.body as Uint8Array)]);
      if (this.got.length === this.total) this.videos++;
      if (this.session === 'loseAnswer') {
        this.session = 'ok';
        throw new TypeError('fetch failed');
      }
    } else expect(range).toBe(`bytes */${this.total}`);
    if (this.got.length < this.total) return new Response(null, { status: 308, headers: this.got.length ? { range: `bytes=0-${this.got.length - 1}` } : {} });
    return json({ id: 'vid1', status: { privacyStatus: this.privacy ?? this.meta!.status.privacyStatus } }, 201);
  };
}

let ctx: Ctx;
let yt: FakeYouTube;
const file = Buffer.alloc(PART + 700, 1).fill(2, PART);

function call(handler: Handler, path: string, opts: { body?: unknown; method?: string; as?: 'owner' | 'nobody' | 'agent' } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if ((opts.as ?? 'owner') === 'owner') {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  }
  if (opts.as === 'agent') headers.set('x-agent-manager-key', 'some-key');
  const req: Req = {
    method: opts.method ?? 'POST',
    url: `https://manager.test${path}`,
    headers,
    body: opts.body === undefined ? '' : JSON.stringify(opts.body),
  };
  return guarded(handler, () => {})(req, ctx);
}

const begin = async () => new URL((await call(connectYouTube, '/api/v1/assets/youtube/connect', { method: 'GET' })).headers!.location!);
async function connect() {
  await call(saveAssetStorage, '/api/v1/assets/storage', { body: { clientId: CLIENT, clientSecret: 'shh' } });
  const state = (await begin()).searchParams.get('state')!;
  return call(googleCallback, `/api/v1/assets/drive/callback?code=good&state=${state}`, { method: 'GET', as: 'nobody' });
}
const DETAILS = {
  id: ID,
  title: 'Trailer',
  description: 'Out now',
  tags: ['game', 'indie game'],
  privacy: 'unlisted',
  madeForKids: false,
  syntheticMedia: true,
};
const start = (over: Record<string, unknown> = {}) => call(startYouTubeUpload, '/api/v1/assets/youtube/upload', { body: { ...DETAILS, ...over } });
const startedAt = '2026-12-31T12:00:00.000Z';
const part = (as?: 'owner' | 'agent') => call(sendYouTubePart, '/api/v1/assets/youtube/part', { body: { id: ID, startedAt }, as });
const asset = async () => ((await call(listAssets, '/api/v1/assets', { method: 'GET' })).body as AssetsResponse).assets[0]!;
const view = async () => (await call(getYouTube, '/api/v1/assets/youtube', { method: 'GET' })).body as YouTubeView;
const errorOf = (res: { body: unknown }) => (res.body as { error: string }).error;

beforeEach(async () => {
  resetAuthState();
  resetDriveTokens();
  const clock = new Date(startedAt);
  yt = new FakeYouTube();
  vi.stubGlobal('fetch', yt.fetch);
  const media = new MemoryMediaStore();
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER }, assetMedia: media, media: new MemoryMediaStore() };
  await media.putPart(`${ID}/file`, 0, file.subarray(0, PART));
  await media.putPart(`${ID}/file`, 1, file.subarray(PART));
  await media.commitParts(`${ID}/file`, 2, 'video/mp4');
  await ctx.store.putAsset({
    id: ID,
    project: null,
    name: 'trailer',
    fileName: 'trailer.mp4',
    kind: 'video',
    contentType: 'video/mp4',
    bytes: file.length,
    category: 'Promo videos',
    tags: [],
    notes: '',
    source: { type: 'upload' },
    status: 'ready',
    by: OWNER,
    createdAt: startedAt,
    updatedAt: startedAt,
  } as Asset);
});
afterEach(() => vi.unstubAllGlobals());

describe('videos to YouTube', () => {
  it('connects a channel through the redirect address Drive uses, and leaves Drive alone', async () => {
    const res = await connect();
    expect(res.headers!.location).toBe('https://manager.test/settings?youtube=connected&channel=My+Games#youtube');
    expect(await view()).toMatchObject({ clientReady: true, connected: true, channel: { title: 'My Games' }, error: null });
    expect(JSON.stringify(await view())).not.toMatch(/shh|refresh-yt/);
    expect((await ctx.store.getAssetStorage())!.drive!.refreshToken).toBeNull();
    const to = await begin();
    expect(to.searchParams.get('redirect_uri')).toBe('https://manager.test/api/v1/assets/drive/callback');
    expect(to.searchParams.get('scope')).toContain('youtube.upload');
    expect(to.searchParams.get('scope')).not.toContain('auth/drive');
    await call(disconnectYouTube, '/api/v1/assets/youtube/disconnect', { body: {} });
    expect((await view()).connected).toBe(false);
  });

  /** Connects a second channel the way the upload dialog does. */
  async function connectSecond() {
    yt.account = '-two';
    yt.channels = [{ id: 'UC2', snippet: { title: 'Idle Flower' } }];
    const go = new URL((await call(connectYouTube, '/api/v1/assets/youtube/connect?tab=1', { method: 'GET' })).headers!.location!);
    expect(go.searchParams.get('prompt')).toContain('select_account');
    return call(googleCallback, `/api/v1/assets/drive/callback?code=good&state=${go.searchParams.get('state')}`, { method: 'GET', as: 'nobody' });
  }

  it('adds a second channel beside the first, and uploads to the one picked', async () => {
    await connect();
    const res = await connectSecond();
    expect(res.headers!.location).toBe('https://manager.test/youtube-connected?youtube=connected&channel=Idle+Flower');
    expect(await view()).toMatchObject({ channel: { id: 'UC1' }, channels: [{ id: 'UC1' }, { id: 'UC2', title: 'Idle Flower', error: null }] });
    expect(JSON.stringify(await ctx.store.getYouTube())).not.toContain('refresh-yt');

    expect((await start({ channelId: 'UCnope' })).status).toBe(409);
    expect((await start({ channelId: 'UC2' })).status).toBe(201);
    // Another default while it uploads changes nothing for it.
    await part();
    await call(defaultYouTube, '/api/v1/assets/youtube/default', { body: { channelId: 'UC2' } });
    await call(defaultYouTube, '/api/v1/assets/youtube/default', { body: { channelId: 'UC1' } });
    expect((await part()).body).toMatchObject({ done: true, asset: { youtube: [{ channel: 'Idle Flower' }] } });
    expect(new Set(yt.used)).toEqual(new Set(['-two']));

    yt.used = [];
    await start();
    expect(yt.used).toEqual(['']);
  });

  it('keeps a refused sign-in with its own channel, and connecting it again clears it in place', async () => {
    await connect();
    await connectSecond();
    yt.refuse = { status: 401, reason: 'authError' };
    await start({ channelId: 'UC2' });
    yt.refuse = null;
    expect((await view()).channels.map((c) => Boolean(c.error))).toEqual([false, true]);
    await connectSecond();
    expect((await view()).channels.map((c) => [c.id, c.error])).toEqual([['UC1', null], ['UC2', null]]);
  });

  it('makes another channel the default, disconnects one at a time, and ends only its uploads', async () => {
    await connect();
    await connectSecond();
    const set = (as?: 'agent') => call(defaultYouTube, '/api/v1/assets/youtube/default', { body: { channelId: 'UC2' }, as });
    expect((await set('agent')).status).toBeGreaterThanOrEqual(401);
    expect((await set()).body).toMatchObject({ channel: { id: 'UC2' }, channels: [{ id: 'UC2' }, { id: 'UC1' }] });
    await start({ channelId: 'UC2' });
    await call(disconnectYouTube, '/api/v1/assets/youtube/disconnect', { body: { channelId: 'UC2' } });
    expect((await view()).channels.map((c) => c.id)).toEqual(['UC1']);
    yt.used = [];
    expect(errorOf(await part())).toContain("Idle Flower isn't connected any more");
    expect(yt.used).toEqual([]);
  });

  it('goes on with an upload from before channels had ids, by its name', async () => {
    await connect();
    await start();
    const a = (await ctx.store.getAsset(ID))!;
    delete a.youtubeUpload!.channelId;
    await ctx.store.putAsset(a);
    await connectSecond();
    await call(defaultYouTube, '/api/v1/assets/youtube/default', { body: { channelId: 'UC2' } });
    yt.used = [];
    expect((await part()).status).toBe(200);
    expect(new Set(yt.used)).toEqual(new Set(['']));
  });

  it('refuses a made-up state, unticked boxes and an account without a channel', async () => {
    await connect();
    await call(disconnectYouTube, '/api/v1/assets/youtube/disconnect', { body: {} });
    const forged = await call(googleCallback, '/api/v1/assets/drive/callback?code=good&state=nope', { method: 'GET', as: 'nobody' });
    expect(forged.headers!.location).toContain('error');
    yt.scope = 'openid';
    expect((await connect()).headers!.location).toContain('youtube=error');
    yt.scope = SCOPES;
    yt.channels = [];
    expect(decodeURIComponent((await connect()).headers!.location!)).toContain('no+YouTube+channel');
    expect((await view()).connected).toBe(false);
  });

  it('uploads part by part, and keeps the video on the asset', async () => {
    await connect();
    const res = await start();
    expect(res.status).toBe(201);
    expect(yt.meta).toEqual({
      snippet: { title: 'Trailer', description: 'Out now', tags: ['game', 'indie game'] },
      status: { privacyStatus: 'unlisted', selfDeclaredMadeForKids: false, containsSyntheticMedia: true },
    });
    expect(JSON.stringify(res.body)).not.toContain('secret-session');
    expect(JSON.stringify(await asset())).not.toContain('secret-session');
    const one = (await part()).body as YouTubeUploadResponse;
    expect(one).toMatchObject({ done: false, asset: { youtubeUpload: { sent: PART } } });
    // Renamed while it uploads: the name stays.
    await call(updateAsset, '/api/v1/assets/update', { body: { id: ID, name: 'New name' } });
    const two = (await part()).body as YouTubeUploadResponse;
    expect(two.done).toBe(true);
    expect(two.asset.youtubeUpload).toBeUndefined();
    expect(two.asset).toMatchObject({
      name: 'New name',
      youtube: [{ videoId: 'vid1', title: 'Trailer', privacy: 'unlisted', channel: 'My Games', version: 1 }],
    });
    expect(yt.got.equals(file)).toBe(true);
    // The page asks again because the last answer got lost: still done, not a second video.
    expect((await part()).body).toMatchObject({ done: true });
    expect(yt.videos).toBe(1);
  });

  it('goes on after a lost answer without sending twice, the last part included', async () => {
    await connect();
    await start();
    yt.session = 'loseAnswer';
    expect((await part()).status).toBe(502);
    yt.session = 'loseAnswer';
    expect((await part()).status).toBe(502);
    expect((await part()).body).toMatchObject({ done: true });
    expect(yt.videos).toBe(1);
    expect(yt.got.equals(file)).toBe(true);
  });

  it('keeps sending the version it started with when a new file replaces it', async () => {
    await connect();
    await start();
    await part();
    const a = (await ctx.store.getAsset(ID))!;
    await ctx.assetMedia!.putPart(`${ID}/v2`, 0, Buffer.alloc(10, 9));
    await ctx.assetMedia!.commitParts(`${ID}/v2`, 1, 'video/mp4');
    const first = {
      version: 1,
      fileName: 'trailer.mp4',
      contentType: 'video/mp4',
      bytes: file.length,
      storage: 'manager' as const,
      fileKey: `${ID}/file`,
      by: OWNER,
      createdAt: startedAt,
    };
    await ctx.store.putAsset({ ...a, bytes: 10, version: 2, fileKey: `${ID}/v2`, history: [first] } as Asset);
    expect((await part()).body).toMatchObject({ done: true, asset: { version: 2, youtube: [{ version: 1 }] } });
    expect(yt.got.equals(file)).toBe(true);
    expect((await call(assetVersion, '/api/v1/assets/version', { body: { id: ID, version: 1, restore: true } })).status).toBe(200);
    expect((await asset()).youtube).toHaveLength(1);
  });

  it('ends an upload YouTube forgot, and one the owner stops', async () => {
    await connect();
    await start();
    expect((await start()).status).toBe(409);
    yt.session = 'gone';
    expect(errorOf(await part())).toContain('start it again');
    expect((await asset()).youtubeUpload).toBeUndefined();
    yt.session = 'ok';
    await start();
    expect((await call(stopYouTubeUpload, '/api/v1/assets/youtube/stop', { body: { id: ID, startedAt } })).body).toMatchObject({ done: true });
    expect((await part()).status).toBe(409);
    expect(yt.videos).toBe(0);
  });

  it('says the privacy YouTube really set', async () => {
    await connect();
    yt.privacy = 'private';
    await start({ privacy: 'public' });
    await part();
    expect((await part()).body).toMatchObject({ asset: { youtube: [{ privacy: 'private' }] } });
  });

  it("is the owner's only: agents and strangers can't publish", async () => {
    await connect();
    for (const as of ['agent', 'nobody'] as const) {
      expect((await call(startYouTubeUpload, '/api/v1/assets/youtube/upload', { body: DETAILS, as })).status).toBeGreaterThanOrEqual(401);
      expect((await call(getYouTube, '/api/v1/assets/youtube', { method: 'GET', as })).status).toBeGreaterThanOrEqual(401);
      expect((await call(connectYouTube, '/api/v1/assets/youtube/connect', { method: 'GET', as })).status).toBeGreaterThanOrEqual(401);
    }
    await start();
    expect((await part('agent')).status).toBeGreaterThanOrEqual(401);
    expect(yt.got.length).toBe(0);
  });

  it('checks the details, and explains what Google refused', async () => {
    expect((await start()).status).toBe(409); // Not connected.
    await connect();
    for (const bad of [
      { title: ' ' },
      { title: 'x'.repeat(101) },
      { description: 'a <b>' },
      { privacy: 'friends' },
      { madeForKids: undefined },
      { tags: ['x'.repeat(501)] },
    ]) {
      expect((await start(bad)).status).toBe(400);
    }
    expect(youtubeTagsLength(['game', 'indie game'])).toBe(17);
    yt.refuse = { status: 403, reason: 'accessNotConfigured' };
    expect(errorOf(await start())).toContain('YouTube Data API v3');
    yt.refuse = { status: 401, reason: 'authError' };
    expect(errorOf(await start())).toContain('Connect YouTube again');
    expect((await view()).error).toContain('refused the sign-in');
    await ctx.store.putAsset({ ...(await ctx.store.getAsset(ID))!, kind: 'image' });
    expect((await start()).status).toBe(400);
  });
});

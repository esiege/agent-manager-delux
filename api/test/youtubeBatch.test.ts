import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  YOUTUBE_BATCH,
  batchTitle,
  batchVideoType,
  nextYoutubeDay,
  youtubeDay,
  type YouTubeBatchesView,
} from '@agent-manager-delux/shared';
import { hashSecret, newKeySecret, resetAuthState } from '../src/auth';
import { resetDriveTokens } from '../src/drive';
import { saveAssetStorage } from '../src/handlers/assetStorage';
import { connectYouTube, getYouTube, googleCallback } from '../src/handlers/youtube';
import {
  askYouTubeScan,
  controlYouTubeBatch,
  startYouTubeBatch,
  youtubeBatches,
  youtubePcBegin,
  youtubePcNext,
  youtubePcReport,
  youtubePcScan,
  youtubeTest,
  youtubeWorkFor,
} from '../src/handlers/youtubeBatch';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { isSealed, seal, unseal } from '../src/secretBox';
import { MemoryStore } from '../src/store/memory';
import { listVideos, runYouTube, youtubeTiming } from '../../reporter/src/youtube';
import type { Config } from '../../reporter/src/config';

const OWNER = 'owner@example.com';
const PC = 'grokkenberg';
const BASE = 'https://www.googleapis.com/auth/youtube';
const PART = YOUTUBE_BATCH.partBytes;

/** YouTube's side: sign-in, the channel's list, resumable uploads and playlists. */
class FakeYouTube {
  scope = `openid ${BASE}.upload ${BASE}.readonly ${BASE}.force-ssl`;
  videos: { id: string; title: string; fileName?: string; privacy: string }[] = [];
  sessions = new Map<string, { title: string; privacy: string; description: string; total: number; got: number; id?: string }>();
  inPlaylist: string[] = [];
  starts = 0;
  locked = false;
  /** Runs before each part; may answer in YouTube's place. */
  onPart: ((s: { title: string; got: number }) => Response | void) | null = null;
  startError: { status: number; reason: string } | null = null;

  fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const h = new Headers(init.headers);
    const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers });
    const refuse = (status: number, reason: string) => json({ error: { message: reason, errors: [{ reason }] } }, status);
    if (url.host === 'oauth2.googleapis.com')
      return new URLSearchParams(String(init.body)).get('grant_type') === 'refresh_token'
        ? json({ access_token: 'access-secret', expires_in: 3600 })
        : json({ refresh_token: 'refresh-secret', scope: this.scope });
    if (url.pathname === '/session') {
      const s = this.sessions.get(url.searchParams.get('id')!);
      if (!s) return new Response('', { status: 404 });
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(h.get('content-range')!);
      if (m) {
        expect(h.get('authorization')).toBeNull();
        const other = this.onPart?.(s);
        if (other) return other;
        expect(Number(m[1])).toBe(s.got);
        s.got = Number(m[2]) + 1;
      }
      if (s.got < s.total) return new Response(null, { status: 308, headers: s.got ? { range: `bytes=0-${s.got - 1}` } : {} });
      if (!s.id) {
        s.id = `video-${this.videos.length + 1}`;
        this.videos.unshift({ id: s.id, title: s.title, privacy: this.locked ? 'private' : s.privacy });
      }
      return json({ id: s.id, status: { privacyStatus: s.privacy } }, 201);
    }
    expect(h.get('authorization')).toBe('Bearer access-secret');
    if (url.pathname.startsWith('/upload/')) {
      if (this.startError) return refuse(this.startError.status, this.startError.reason);
      this.starts++;
      const b = JSON.parse(String(init.body)) as { snippet: { title: string; description: string }; status: { privacyStatus: string } };
      const id = `s${this.starts}`;
      this.sessions.set(id, {
        title: b.snippet.title,
        description: b.snippet.description,
        privacy: b.status.privacyStatus,
        total: Number(h.get('x-upload-content-length')),
        got: 0,
      });
      return json({}, 200, { location: `https://www.googleapis.com/session?id=${id}` });
    }
    const what = url.pathname.split('/').pop();
    if (what === 'channels') return json({ items: [{ id: 'UCme', snippet: { title: 'My Channel' } }] });
    if (what === 'playlistItems' && init.method === 'POST') {
      this.inPlaylist.push((JSON.parse(String(init.body)) as { snippet: { resourceId: { videoId: string } } }).snippet.resourceId.videoId);
      return json({});
    }
    if (what === 'playlistItems') {
      expect(url.searchParams.get('playlistId')).toBe('UUme');
      return json({ items: this.videos.map((v) => ({ snippet: { title: v.title }, contentDetails: { videoId: v.id } })) });
    }
    if (what === 'videos') {
      const ids = url.searchParams.get('id')!.split(',');
      return json({
        items: this.videos
          .filter((v) => ids.includes(v.id))
          .map((v) => ({ id: v.id, fileDetails: { fileName: v.fileName }, status: { privacyStatus: v.privacy } })),
      });
    }
    if (what === 'playlists') return json({ id: 'PLnew12345' });
    throw new Error(`Fake YouTube has no ${url}`);
  };
}

let ctx: Ctx;
let yt: FakeYouTube;
let clock: Date;
let folder: string;
let home: string;
let config: Config;

function call(handler: Handler, path: string, body?: unknown, as: 'owner' | 'pc' | 'nobody' = 'owner') {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (as === 'owner') {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  }
  if (as === 'pc') headers.set('x-agent-manager-key', config.key);
  const req: Req = {
    method: body === undefined ? 'GET' : 'POST',
    url: `https://manager.test${path}`,
    headers,
    body: body === undefined ? '' : JSON.stringify(body),
  };
  return guarded(handler, () => {})(req, ctx);
}

const PC_ROUTES: Record<string, Handler> = { next: youtubePcNext, scan: youtubePcScan, begin: youtubePcBegin, report: youtubePcReport };
const said: string[] = [];

function file(name: string, bytes = 1000) {
  const at = join(folder, name);
  mkdirSync(join(at, '..'), { recursive: true });
  writeFileSync(at, Buffer.alloc(bytes, 7));
  utimesSync(at, new Date('2026-12-01'), new Date('2026-12-01'));
}
const view = async () => (await call(youtubeBatches, '/')).body as YouTubeBatchesView;
const items = async () => (await view()).batches[0]!.items;
const errorOf = (r: { body: unknown }) => (r.body as { error: string }).error;
async function connect(playlists = '1') {
  await call(saveAssetStorage, '/', { clientId: '1-a.apps.googleusercontent.com', clientSecret: 'shh' });
  const go = await call(connectYouTube, `/api?playlists=${playlists}`);
  const state = new URL(go.headers!.location!).searchParams.get('state')!;
  await call(googleCallback, `/api?code=good&state=${state}`, undefined, 'nobody');
}
async function scanned() {
  expect((await call(askYouTubeScan, '/', { machine: PC, folder })).status).toBe(200);
  await runYouTube(config);
  return (await view()).scan!;
}
async function start(over: Record<string, unknown> = {}) {
  const scan = (await view()).scan!;
  return call(startYouTubeBatch, '/', {
    scan: scan.id,
    paths: scan.files.map((f) => f.path),
    description: 'All of it',
    tags: ['ost'],
    privacy: 'private',
    madeForKids: false,
    syntheticMedia: false,
    playlist: null,
    ...over,
  });
}
const confirmTest = () => call(youtubeTest, '/', { ok: true });

beforeEach(async () => {
  resetAuthState();
  resetDriveTokens();
  clock = new Date('2026-12-31T20:00:00Z');
  folder = mkdtempSync(join(tmpdir(), 'yt-files-'));
  home = mkdtempSync(join(tmpdir(), 'yt-home-'));
  mkdirSync(join(home, 'sessions'));
  process.env.AGENT_MANAGER_HOME = home;
  yt = new FakeYouTube();
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } } as Ctx;
  const { id, secret } = newKeySecret();
  await ctx.store.putKey({ id, name: PC, hash: hashSecret(secret), createdAt: clock.toISOString(), lastUsedAt: null, revokedAt: null });
  config = { url: 'https://manager.test', key: secret, machine: PC, messages: true };
  await ctx.store.putMachine({
    machine: PC,
    kind: 'claude-code',
    beatAt: clock.toISOString(),
    agentctl: { sha256: 'x', autoUpdate: true, messages: true },
  } as never);
  said.length = 0;
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.host !== 'manager.test') return yt.fetch(input, init);
    clock = new Date(clock.getTime() + 200);
    const res = await call(PC_ROUTES[url.pathname.split('/').pop()!]!, url.pathname, JSON.parse(String(init.body)), 'pc');
    said.push(JSON.stringify(res.body));
    return new Response(JSON.stringify(res.body), { status: res.status });
  });
  // Time passes only when the uploader waits. The registry isn't touched off Windows.
  youtubeTiming.now = () => clock.getTime();
  let waits = 0;
  youtubeTiming.wait = async (ms) => {
    clock = new Date(clock.getTime() + ms);
    // One that would wait for ever hangs here, so its test times out instead of spinning.
    if (++waits > 1000) await new Promise(() => {});
  };
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.AGENT_MANAGER_HOME;
  rmSync(folder, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('the rules', () => {
  it('knows a finished video from a leftover, and titles it by its file', () => {
    for (const ok of ['a.mp4', 'b/Track 01.MKV', 'x.webm']) expect(batchVideoType(ok)).toBeTruthy();
    for (const no of ['a.mp4.part', 'a.part', 'a.mp4.part-Frag3', 'a.f137.mp4.ytdl', 'a.temp.mp4', 'a.txt', '.hidden.mp4', 'a'])
      expect(batchVideoType(no)).toBeNull();
    expect(batchTitle('disc 1/03 - Swamp <Night>.mp4')).toBe('03 - Swamp Night');
    expect(batchTitle(`${'x'.repeat(150)}.mp4`)).toHaveLength(100);
  });

  it("turns YouTube's day at midnight Pacific time, across both clock changes", () => {
    expect(youtubeDay(new Date('2027-01-01T07:59:00Z'))).toBe('2026-12-31');
    expect(nextYoutubeDay(new Date('2027-01-01T07:59:00Z')).toISOString()).toBe('2027-01-01T08:05:00.000Z');
    for (const d of ['2026-11-01T08:00:00Z', '2027-03-14T09:00:00Z']) {
      const next = nextYoutubeDay(new Date(d));
      expect(youtubeDay(next)).not.toBe(youtubeDay(new Date(d)));
      expect(next.getTime() - Date.parse(d)).toBeLessThan(26 * 3_600_000);
    }
  });

  it('seals what it stores, and opens it only with the same key and purpose', () => {
    const env = { SECRET_KEY: Buffer.alloc(32, 1).toString('base64') };
    const sealed = seal(env, 'a', 'token');
    expect(sealed).not.toContain('token');
    expect(unseal(env, 'a', sealed)).toBe('token');
    expect(unseal(env, 'b', sealed)).toBeNull();
    expect(unseal({ SECRET_KEY: Buffer.alloc(32, 2).toString('base64') }, 'a', sealed)).toBeNull();
    expect(() => seal({ WEBSITE_SITE_NAME: 'x' }, 'a', 't')).toThrow(/SECRET_KEY/);
  });
});

describe('a batch', () => {
  it('goes from a folder to the channel, skipping leftovers and what is there already', async () => {
    file('01 Swamp.mp4', PART + 500);
    file('02 Bog.mp4');
    file('03 Old.mp4');
    file('04 Renamed.mp4');
    file('disc 2/05 Fen.webm');
    file('06 Half.mp4.part');
    file('07 Busy.mp4');
    file('07 Busy.mp4.part');
    file('cover.png');
    yt.videos = [
      { id: 'old-one', title: '03 old', privacy: 'public' },
      { id: 'old-two', title: 'A nicer title', fileName: '04 Renamed.mp4', privacy: 'public' },
    ];
    await connect();
    const scan = await scanned();
    expect(scan).toMatchObject({ status: 'done', ignored: 4, channelChecked: true });
    expect(scan.files.map((f) => [f.path, f.skip?.videoId])).toEqual([
      ['01 Swamp.mp4', undefined],
      ['02 Bog.mp4', undefined],
      ['03 Old.mp4', 'old-one'],
      ['04 Renamed.mp4', 'old-two'],
      ['disc 2/05 Fen.webm', undefined],
    ]);
    await confirmTest();
    expect((await start({ privacy: 'unlisted', playlist: { create: 'The OST' } })).status).toBe(201);
    expect((await view()).scan!.files.filter((f) => f.skip?.why === 'queued')).toHaveLength(3);
    await runYouTube(config);
    const b = (await view()).batches[0]!;
    expect(b.state).toBe('finished');
    expect(b.items.map((i) => [i.title, i.status, i.privacy])).toEqual([
      ['01 Swamp', 'done', 'unlisted'],
      ['02 Bog', 'done', 'unlisted'],
      ['05 Fen', 'done', 'unlisted'],
    ]);
    expect([...yt.sessions.values()].every((s) => s.description === 'All of it')).toBe(true);
    expect(yt.inPlaylist).toEqual(b.items.map((i) => i.videoId));
    expect((await view()).today.count).toBe(3);
    // Nothing left to pick the second time.
    await scanned();
    expect(errorOf(await start())).toContain('not on YouTube yet');
    expect(await youtubeWorkFor(ctx, PC)).toBe(false);
  });

  it('waits for the owner to confirm the test, and starts only for the owner', async () => {
    file('a.mp4');
    await connect();
    await scanned();
    expect(errorOf(await start())).toContain("didn't lock it to private");
    for (const h of [youtubeTest, startYouTubeBatch, controlYouTubeBatch, askYouTubeScan]) {
      expect((await call(h, '/', { ok: true }, 'pc')).status).toBe(401);
      expect((await call(h, '/', { ok: true }, 'nobody')).status).toBe(401);
    }
    expect((await call(youtubePcNext, '/', { machine: PC }, 'nobody')).status).toBe(401);
    await runYouTube(config);
    expect(yt.starts).toBe(0);
    await confirmTest();
    expect((await start()).status).toBe(201);
    expect((await view()).batches[0]!.settings.privacy).toBe('private');
  });

  it('keeps the sign-in encrypted, and gives it to neither the PC nor the page', async () => {
    file('a.mp4');
    await connect();
    const stored = await ctx.store.getYouTube();
    expect(isSealed(stored!.refreshToken!)).toBe(true);
    // One saved before this is encrypted the first time it's read.
    await ctx.store.putYouTube({ ...stored!, refreshToken: 'refresh-secret' });
    await call(getYouTube, '/');
    expect(JSON.stringify(await ctx.store.getYouTube())).not.toContain('refresh-secret');
    await scanned();
    await confirmTest();
    await start();
    yt.onPart = () => {
      yt.onPart = null;
      void call(controlYouTubeBatch, '/', { id: 'x', action: 'pause' });
    };
    await runYouTube(config);
    expect(said.join()).not.toMatch(/refresh-secret|access-secret|shh/);
    expect(JSON.stringify(await view())).not.toMatch(/secret|session\?id/);
  });

  it('goes on where it was after a restart, a lost answer and a forgotten upload', async () => {
    file('a.mp4', PART * 2 + 5);
    await connect();
    await scanned();
    await confirmTest();
    await start();
    // The PC goes off after the first part.
    yt.onPart = (s) => {
      if (s.got > 0) throw Object.assign(new Error('power cut'), { off: true });
    };
    const id = (await view()).batches[0]!.id;
    const passes = youtubeTiming.wait;
    youtubeTiming.wait = async (ms) => {
      clock = new Date(clock.getTime() + ms);
      await call(controlYouTubeBatch, '/', { id, action: 'pause' });
      if (ms >= 60_000) await call(controlYouTubeBatch, '/', { id, action: 'stop' });
    };
    const beforeStop = structuredClone(await ctx.store.getYouTubeDoc('batches'));
    await runYouTube(config);
    expect([...yt.sessions.values()][0]!.got).toBe(PART);
    // Back on: the same upload, from the second part.
    await ctx.store.putYouTubeDoc('batches', beforeStop);
    youtubeTiming.wait = passes;
    yt.onPart = null;
    await runYouTube(config);
    expect(yt.starts).toBe(1);
    expect(await items()).toMatchObject([{ status: 'done' }]);

    // YouTube forgot the upload: once more from the start.
    file('b.mp4', PART + 1);
    await scanned();
    await start();
    yt.onPart = (s) => {
      if (s.got === PART) {
        yt.onPart = null;
        yt.sessions.clear();
        return new Response('', { status: 404 });
      }
    };
    await runYouTube(config);
    expect(yt.starts).toBe(3);
    expect(await items()).toMatchObject([{ title: 'b', status: 'done' }]);
    expect(yt.videos).toHaveLength(2);
  });

  it('stays under the day limit, and goes on the next day', async () => {
    for (let i = 0; i < 4; i++) file(`v${i}.mp4`);
    await connect();
    await scanned();
    await confirmTest();
    await start();
    await ctx.store.putYouTubeDoc('day', { day: youtubeDay(clock), count: YOUTUBE_BATCH.perDay - 2, until: null, why: null });
    const days: number[] = [];
    const wait = youtubeTiming.wait;
    youtubeTiming.wait = async (ms) => {
      days.push(yt.starts);
      await wait(ms);
    };
    await runYouTube(config);
    expect(days[0]).toBe(2);
    expect((await items()).every((i) => i.status === 'done')).toBe(true);
    expect((await view()).today).toMatchObject({ count: 2 });
    expect(youtubeDay(clock)).toBe('2027-01-01');
  });

  it('pauses for the day when YouTube says so, and goes on after', async () => {
    file('a.mp4');
    await connect();
    await scanned();
    await confirmTest();
    await start();
    yt.startError = { status: 403, reason: 'quotaExceeded' };
    const wait = youtubeTiming.wait;
    let tries = 0;
    youtubeTiming.wait = async (ms) => {
      if (tries++ === 0) expect((await view()).today).toMatchObject({ waitUntil: '2027-01-01T08:05:00.000Z' });
      await wait(ms);
      if (youtubeDay(clock) === '2027-01-01') yt.startError = null;
    };
    await runYouTube(config);
    expect(clock.getTime()).toBeGreaterThanOrEqual(Date.parse('2027-01-01T08:05:00Z'));
    expect(await items()).toMatchObject([{ status: 'done' }]);
  });

  it('pauses when uploads get locked to private, or keep failing', async () => {
    for (let i = 0; i < 5; i++) file(`v${i}.mp4`);
    await connect();
    await scanned();
    await confirmTest();
    await start({ privacy: 'unlisted' });
    const stopOnWait = async () => {
      const b = (await view()).batches[0]!;
      await call(controlYouTubeBatch, '/', { id: b.id, action: 'stop' });
    };
    yt.locked = true;
    let why: string | null = null;
    youtubeTiming.wait = async () => {
      why = (await view()).batches[0]!.why;
      await stopOnWait();
    };
    await runYouTube(config);
    expect(why).toContain('private although you chose unlisted');
    expect(yt.starts).toBe(1);

    yt.locked = false;
    await scanned();
    await start();
    yt.onPart = () => new Response(JSON.stringify({ error: { message: 'bad file' } }), { status: 400 });
    await runYouTube(config);
    expect(why).toContain('3 videos in a row failed');
    expect(yt.starts).toBe(4);
  });

  it('leaves a file that changed, and tries failed ones again when asked', async () => {
    file('a.mp4');
    file('b.mp4');
    await connect();
    await scanned();
    await confirmTest();
    await start();
    writeFileSync(join(folder, 'a.mp4'), 'changed');
    yt.onPart = () => new Response('{}', { status: 400 });
    await runYouTube(config);
    expect((await items()).map((i) => i.status)).toEqual(['failed', 'failed']);
    file('a.mp4');
    yt.onPart = null;
    clock = new Date(clock.getTime() + 1000);
    const b = (await view()).batches[0]!;
    await call(controlYouTubeBatch, '/', { id: b.id, action: 'retry' });
    await runYouTube(config);
    expect((await items()).map((i) => i.status)).toEqual(['done', 'done']);
  });

  it('needs messages on, reads only the folder, and sends files only to YouTube', async () => {
    file('a.mp4');
    await connect();
    await call(askYouTubeScan, '/', { machine: PC, folder });
    await runYouTube({ ...config, messages: false });
    expect((await view()).scan!.status).toBe('asked');
    expect(youtubeTiming.isUpload('https://www.googleapis.com/upload/x')).toBe(true);
    for (const bad of ['https://evil.test/googleapis.com/', 'http://www.googleapis.com/x', 'https://googleapis.com.evil.test/'])
      expect(youtubeTiming.isUpload(bad)).toBe(false);
    await expect(listVideos(join(folder, 'nope'))).rejects.toThrow();
    expect((await call(askYouTubeScan, '/', { machine: PC, folder: 'relative' })).status).toBe(400);
  });
});

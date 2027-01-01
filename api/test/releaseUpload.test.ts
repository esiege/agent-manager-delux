import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  RELEASE_UPLOAD,
  releaseUploadQuiet,
  type Release,
  type ReleaseCreateResponse,
  type ReleasesResponse,
  type ReleaseUploadPcResponse,
} from '@agent-manager-delux/shared';
import { hashSecret, newKeySecret, resetAuthState } from '../src/auth';
import { resetDriveTokens } from '../src/drive';
import { report } from '../src/handlers/ingest';
import { createRelease, deleteRelease, listReleases } from '../src/handlers/releases';
import { releaseUploadPc, setReleaseUpload } from '../src/handlers/releaseUpload';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';
import type { Config } from '../../reporter/src/config';
import { releaseUploadDeps, sendReleaseFiles } from '../../reporter/src/releaseUpload';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';
const PART = 256;

/** Drive's side: folders, resumable uploads and file sizes. */
class FakeDrive {
  folders: { id: string; name: string; parent: string }[] = [];
  sessions = new Map<string, { total: number; got: number; parent: string; id?: string }>();
  free = 1e9;
  parts = 0;
  /** Runs before each part; may answer in Drive's place. */
  onPart: ((got: number, cancelled: AbortSignal) => Response | void | Promise<Response | void>) | null = null;

  fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const h = new Headers(init.headers);
    const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers });
    if (url.host === 'manager.test') {
      const req: Req = { method: 'POST', url: String(url), headers: new Headers({ ...Object.fromEntries(h), host: 'manager.test' }), body: String(init.body ?? '') };
      const res = await guarded(releaseUploadPc, () => {})(req, ctx);
      return json(res.body, res.status);
    }
    if (url.host === 'oauth2.googleapis.com') return json({ access_token: 'access', expires_in: 3600 });
    if (url.pathname.startsWith('/session/')) {
      // The address is all it takes: the sign-in must not be there.
      expect(h.get('authorization')).toBeNull();
      const s = this.sessions.get(url.pathname);
      if (!s) return json({}, 404);
      const more = () => new Response(null, { status: 308, headers: s.got ? { range: `bytes=0-${s.got - 1}` } : {} });
      if (s.id) return json({ id: s.id });
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(h.get('content-range')!);
      if (!m) return more();
      const instead = await this.onPart?.(s.got, init.signal!);
      if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (instead) return instead;
      expect([Number(m[1]), Number(m[3])]).toEqual([s.got, s.total]);
      this.parts++;
      s.got = Number(m[2]) + 1;
      if (s.got < s.total) return more();
      s.id = `drivefile-${this.sessions.size}`;
      return json({ id: s.id });
    }
    expect(h.get('authorization')).toBe('Bearer access');
    if (url.pathname === '/upload/drive/v3/files') {
      const path = `/session/${this.sessions.size + 1}`;
      this.sessions.set(path, { total: Number(h.get('x-upload-content-length')), got: 0, parent: (JSON.parse(String(init.body)) as { parents: string[] }).parents[0]! });
      return json({}, 200, { location: `https://www.googleapis.com${path}` });
    }
    if (url.pathname === '/drive/v3/about') return json({ storageQuota: { limit: String(this.free), usage: '0' } });
    if (url.pathname === '/drive/v3/files' && init.method === 'POST') {
      const b = JSON.parse(String(init.body)) as { name: string; parents: string[] };
      this.folders.push({ id: `folder-${this.folders.length}`, name: b.name, parent: b.parents[0]! });
      return json({ id: this.folders.at(-1)!.id });
    }
    if (url.pathname === '/drive/v3/files') {
      const q = url.searchParams.get('q')!;
      return json({ files: this.folders.filter((f) => q.includes(`name = '${f.name}'`) && q.includes(`'${f.parent}' in parents`)) });
    }
    const s = [...this.sessions.values()].find((x) => x.id === url.pathname.split('/').pop());
    return s ? json({ size: String(s.total) }) : json({}, 404);
  };
}

let clock: Date;
let ctx: Ctx;
let key: string;
let drive: FakeDrive;
let home: string;
let zip: string;

function call(handler: Handler, method: string, path: string, opts: { body?: unknown; key?: string; owner?: boolean } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  return guarded(handler, () => {})(req, ctx);
}

const announce = async (body: Record<string, unknown> = {}) => {
  const res = await call(createRelease, 'POST', '/api/v1/releases', { key, body: { agentId: SESSION, version: 'v1', upload: { fileName: 'game.zip', bytes: 1000 }, ...body } });
  return { status: res.status, body: res.body as ReleaseCreateResponse & { error?: unknown } };
};
const listed = async (): Promise<Release> => ((await call(listReleases, 'GET', '/api/v1/releases', { owner: true })).body as ReleasesResponse).releases[0]!;
const pc = async (body: Record<string, unknown>) => (await call(releaseUploadPc, 'POST', '/api/v1/releases/upload/pc', { key, body })).body as ReleaseUploadPcResponse;
const owner = (r: Release, want: string, opts: { owner?: boolean; key?: string } = { owner: true }) =>
  call(setReleaseUpload, 'POST', '/api/v1/releases/upload', { ...opts, body: { id: r.id, run: r.upload!.run, want } });
/** What --upload leaves on the PC. */
const keep = (r: Release) => {
  const s = statSync(zip);
  mkdirSync(join(home, 'release-uploads'), { recursive: true });
  writeFileSync(join(home, 'release-uploads', `${r.id}.json`), JSON.stringify({ id: r.id, run: r.upload!.run, path: zip, bytes: s.size, modifiedAt: s.mtime.toISOString() }));
};
const left = () => readdirSync(join(home, 'release-uploads'));
const run = () => sendReleaseFiles({ url: 'https://manager.test', key, machine: 'pc' } as Config);
const later = (ms: number) => void (clock = new Date(clock.getTime() + ms));

beforeEach(async () => {
  resetAuthState();
  resetDriveTokens();
  clock = new Date('2027-01-01T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  const { id, secret } = newKeySecret();
  key = secret;
  await ctx.store.putKey({ id, name: 'pc', hash: hashSecret(secret), prefix: 'x', createdAt: clock.toISOString(), lastUsedAt: null, revokedAt: null } as never);
  await ctx.store.putAssetStorage({ use: 'manager', drive: { clientId: 'c', clientSecret: 's', refreshToken: 'r', folderId: 'top' } } as never);
  drive = new FakeDrive();
  vi.stubGlobal('fetch', drive.fetch);
  expect((await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, name: 'Game', kind: 'claude-code', machine: 'pc', project: 'Vanworld', state: 'working' } })).status).toBeLessThan(300);
  home = mkdtempSync(join(tmpdir(), 'release-upload-'));
  vi.stubEnv('AGENT_MANAGER_HOME', home);
  zip = join(home, 'game.zip');
  writeFileSync(zip, Buffer.alloc(1000, 7));
  releaseUploadDeps.partBytes = PART;
  releaseUploadDeps.sayEveryMs = 5;
  releaseUploadDeps.wait = async () => {};
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe('a release with a file to upload', () => {
  it('is announced at once, linking to its page here, and never shows the address', async () => {
    const { status, body } = await announce();
    expect(status).toBe(201);
    expect(body.stored.url).toBe(body.releaseUrl);
    expect((await listed()).upload).toMatchObject({ state: 'waiting', fileName: 'game.zip', bytes: 1000, sent: 0, isRelease: true });
    const { id, upload } = body.stored;
    expect((await pc({ id, run: upload!.run, do: 'begin' })).address).toContain('/session/1');
    expect(JSON.stringify(await listed())).not.toContain('/session/');
  });

  it('is refused without Google Drive, and nothing is kept', async () => {
    await ctx.store.putAssetStorage({ use: 'manager' } as never);
    expect((await announce()).status).toBe(409);
    expect(await ctx.store.listReleases(5)).toEqual([]);
    expect((await announce({ upload: undefined, url: 'https://example.com/v1' })).status).toBe(201);
  });

  it('turns away a path or an empty file', async () => {
    expect((await announce({ upload: { fileName: 'C:\\build\\game.zip', bytes: 5 } })).status).toBe(400);
    expect((await announce({ upload: { fileName: 'game.zip', bytes: 0 } })).status).toBe(400);
  });

  it('goes to Drive in parts, and the release then links to it', async () => {
    const r = (await announce()).body.stored;
    keep(r);
    await run();
    expect(drive.parts).toBe(4);
    const done = await listed();
    expect(done.upload).toMatchObject({ state: 'done', sent: 1000 });
    expect(done.url).toBe('https://drive.google.com/file/d/drivefile-1/view');
    expect(drive.folders.map((f) => f.name)).toEqual(['Vanworld', 'Releases', 'v1']);
    expect(left()).toEqual([]);
  });

  it('keeps a link of its own', async () => {
    const r = (await announce({ url: 'https://example.com/v1' })).body.stored;
    keep(r);
    await run();
    const done = await listed();
    expect(done.url).toBe('https://example.com/v1');
    expect(done.upload!.url).toContain('drive.google.com');
  });

  it('keeps its upload, and the link it gets, when its notes are corrected', async () => {
    const r = (await announce()).body.stored;
    await announce({ upload: undefined, notes: 'Snow' });
    keep(r);
    await run();
    await announce({ upload: undefined, notes: 'More snow' });
    expect(await listed()).toMatchObject({ notes: 'More snow', url: 'https://drive.google.com/file/d/drivefile-1/view', upload: { state: 'done' } });
  });

  it('stops in the middle of a part when cancelled, and goes on from there later', async () => {
    const r = (await announce()).body.stored;
    keep(r);
    drive.onPart = async (got, cancelled) => {
      if (got < 2 * PART) return;
      expect((await owner(await listed(), 'stop')).status).toBe(200);
      later(1000);
      // The part hangs until the PC hears of it.
      await new Promise((done) => cancelled.addEventListener('abort', done));
    };
    await run();
    expect((await listed()).upload).toMatchObject({ state: 'cancelled', sent: 2 * PART });
    expect(left()).toEqual([`${r.id}.json`]);
    // Not on its own.
    drive.onPart = null;
    await run();
    expect(drive.parts).toBe(2);

    later(60 * 60_000);
    await owner(await listed(), 'go');
    const waiting = (await listed()).upload!;
    expect(waiting.state).toBe('waiting');
    expect(releaseUploadQuiet(waiting, clock)).toBe(false);
    await run();
    expect((await listed()).upload!.state).toBe('done');
    expect(drive.parts).toBe(4);
    expect(drive.sessions.size).toBe(1);
  });

  it("waits out Drive's limit on requests without sending the file again", async () => {
    keep((await announce()).body.stored);
    let times = 0;
    drive.onPart = () => (times++ < 3 ? new Response(JSON.stringify({ error: { message: 'Slow down', errors: [{ reason: 'userRateLimitExceeded' }] } }), { status: 403 }) : undefined);
    await run();
    expect((await listed()).upload!.state).toBe('done');
    expect(drive.parts).toBe(4);
  });

  it('starts over when Drive dropped what it had', async () => {
    const r = (await announce()).body.stored;
    keep(r);
    await pc({ id: r.id, run: r.upload!.run, do: 'begin' });
    drive.sessions.get('/session/1')!.got = PART;
    const real = drive.fetch;
    vi.stubGlobal('fetch', async (i: string | URL, init?: RequestInit) => (String(i).endsWith('/session/1') ? new Response('{}', { status: 404 }) : real(i, init)));
    await run();
    expect((await listed()).upload!.state).toBe('done');
  });

  it('says why it failed, and can be tried again', async () => {
    const r = (await announce()).body.stored;
    keep(r);
    drive.free = 10;
    await run();
    expect((await listed()).upload).toMatchObject({ state: 'failed', note: expect.stringContaining('room') });
    drive.free = 1e9;
    later(1000);
    await owner(await listed(), 'go');
    await run();
    expect((await listed()).upload!.state).toBe('done');
  });

  it("doesn't send a file that changed since", async () => {
    keep((await announce()).body.stored);
    writeFileSync(zip, Buffer.alloc(900, 1));
    await run();
    expect((await listed()).upload).toMatchObject({ state: 'failed', note: expect.stringContaining('changed') });
    expect(drive.parts).toBe(0);
  });

  it('forgets one whose release was deleted or given another file', async () => {
    const r = (await announce()).body.stored;
    const again = (await announce()).body.stored;
    expect(again.id).toBe(r.id);
    expect(await pc({ id: r.id, run: r.upload!.run, do: 'ask' })).toEqual({ go: false, gone: true });
    keep(again);
    await call(deleteRelease, 'POST', '/api/v1/releases/delete', { owner: true, body: { id: r.id } });
    await run();
    expect(left()).toEqual([]);
    expect(drive.parts).toBe(0);
  });

  it('only the owner cancels, and a done one stays done', async () => {
    const r = (await announce()).body.stored;
    expect((await owner(r, 'stop', { key })).status).toBeGreaterThanOrEqual(401);
    keep(r);
    await run();
    expect((await owner(r, 'stop')).status).toBe(409);
  });

  it('counts only the time it was uploading, and shows a PC that went quiet', async () => {
    const r = (await announce()).body.stored;
    const ref = { id: r.id, run: r.upload!.run };
    later(10 * 60_000);
    await pc({ ...ref, do: 'begin' });
    later(60_000);
    await pc({ ...ref, do: 'report', sent: 300, bytesPerSecond: 5 });
    expect((await listed()).upload).toMatchObject({ state: 'uploading', activeMs: 60_000, sent: 300, bytesPerSecond: 5 });
    later(RELEASE_UPLOAD.quietMs + 1);
    expect(releaseUploadQuiet((await listed()).upload!, clock)).toBe(true);
  });
});

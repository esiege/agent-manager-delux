import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASSET_LIMITS, OWNER_WRITE_HEADER, type Asset, type AssetMoveResponse, type AssetsResponse, type AssetStorageView, type AssetWriteResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { resetDriveTokens } from '../src/drive';
import { addAssetPart, assetFile, assetFolder, createAsset, deleteAsset, finishAsset, listAssets, moveAsset, updateAsset } from '../src/handlers/assets';
import { connectDrive, driveCallback, getAssetStorage, saveAssetStorage, syncDriveNow } from '../src/handlers/assetStorage';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryMediaStore } from '../src/store/media';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const CLIENT = '123-abc.apps.googleusercontent.com';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** Just enough of Google's token endpoint and the Drive v3 API. */
class FakeDrive {
  files = new Map<string, { id: string; name: string; mimeType: string; parents: string[]; bytes: Buffer; trashed: boolean }>();
  sessions = new Map<string, { name: string; mimeType: string; parent: string; total: number; got: Buffer[] }>();
  next = 1;
  refreshCalls = 0;

  add(name: string, mimeType: string, parent: string, bytes = Buffer.alloc(0)) {
    const id = `f${this.next++}`;
    this.files.set(id, { id, name, mimeType, parents: [parent], bytes, trashed: false });
    return id;
  }
  live() {
    return [...this.files.values()].filter((f) => !f.trashed);
  }
  folderNamed(name: string) {
    return this.live().find((f) => f.name === name && f.mimeType === FOLDER_MIME)!;
  }

  fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...extra } });
    if (url.host === 'oauth2.googleapis.com') {
      const form = new URLSearchParams(String(init.body));
      if (form.get('grant_type') === 'refresh_token') {
        this.refreshCalls++;
        return json({ access_token: 'access', expires_in: 3600 });
      }
      const payload = Buffer.from(JSON.stringify({ email: 'me@gmail.com' })).toString('base64url');
      return form.get('code') === 'good' ? json({ refresh_token: 'refresh', id_token: `x.${payload}.y` }) : json({ error: 'invalid_grant' }, 400);
    }
    if (url.host === 'upload.fake') {
      const s = this.sessions.get(url.pathname)!;
      s.got.push(Buffer.from(init.body as Uint8Array));
      const have = s.got.reduce((n, b) => n + b.length, 0);
      if (have < s.total) return new Response(null, { status: 308 });
      return json({ id: this.add(s.name, s.mimeType, s.parent, Buffer.concat(s.got)) });
    }
    expect(headers.get('authorization')).toBe('Bearer access');
    if (url.pathname === '/upload/drive/v3/files') {
      const meta = JSON.parse(String(init.body)) as { name: string; parents: string[] };
      const path = `/session/${this.next++}`;
      this.sessions.set(path, { name: meta.name, mimeType: headers.get('x-upload-content-type')!, parent: meta.parents[0]!, total: Number(headers.get('x-upload-content-length')), got: [] });
      return json({}, 200, { location: `https://upload.fake${path}` });
    }
    if (url.pathname === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q')!;
      const parent = /'([^']+)' in parents/.exec(q)![1]!;
      const named = /name = '([^']+)'/.exec(q)?.[1];
      const found = this.live().filter((f) => (f.parents.includes(parent) || (parent === 'root' && f.parents.includes('root'))) && (!named || (f.name === named && f.mimeType === FOLDER_MIME)));
      return json({ files: found.map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: String(f.bytes.length), createdTime: '2026-12-15T00:00:00Z' })) });
    }
    if (url.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(String(init.body)) as { name: string; mimeType: string; parents?: string[] };
      return json({ id: this.add(meta.name, meta.mimeType, meta.parents?.[0] ?? 'root') });
    }
    const id = url.pathname.split('/').pop()!;
    const f = this.files.get(id);
    if (!f) return json({ error: { message: 'not found' } }, 404);
    if (method === 'GET' && url.searchParams.get('alt') === 'media') {
      const m = /bytes=(\d+)-(\d+)/.exec(headers.get('range') ?? '');
      if (!m) return new Response(new Uint8Array(f.bytes));
      const part = f.bytes.subarray(Number(m[1]), Number(m[2]) + 1);
      return new Response(new Uint8Array(part), { status: 206, headers: { 'content-range': `bytes ${m[1]}-${Number(m[1]) + part.length - 1}/${f.bytes.length}` } });
    }
    if (method === 'GET') return json({ trashed: f.trashed, parents: f.parents });
    if (method === 'PATCH') {
      if (url.searchParams.get('addParents')) f.parents = [url.searchParams.get('addParents')!];
      else if ((JSON.parse(String(init.body)) as { trashed?: boolean }).trashed) f.trashed = true;
      return json({ id });
    }
    throw new Error(`Fake Drive has no ${method} ${url}`);
  };
}

let ctx: Ctx;
let drive: FakeDrive;

function call(handler: Handler, path: string, opts: { body?: unknown; raw?: Buffer; method?: string; range?: string; signedOut?: boolean } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (!opts.signedOut) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  }
  if (opts.range) headers.set('range', opts.range);
  const req: Req = { method: opts.method ?? 'POST', url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body), raw: opts.raw };
  return guarded(handler, () => {})(req, ctx);
}

async function connect() {
  await call(saveAssetStorage, '/api/v1/assets/storage', { body: { clientId: CLIENT, clientSecret: 'shh' } });
  const go = await call(connectDrive, '/api/v1/assets/drive/connect', { method: 'GET' });
  const state = new URL(go.headers!.location!).searchParams.get('state')!;
  lastState = state;
  // Google's redirect back arrives without the manager's sign-in cookie.
  return call(driveCallback, `/api/v1/assets/drive/callback?code=good&state=${state}`, { method: 'GET', signedOut: true });
}
let lastState = '';

async function upload(bytes: Buffer, body: Record<string, unknown>): Promise<Asset> {
  const made = await call(createAsset, '/api/v1/assets', { body: { bytes: bytes.length, ...body } });
  expect(made.status).toBe(201);
  const { asset, parts } = made.body as AssetWriteResponse & { parts: number };
  for (let i = 0; i < parts; i++) {
    const res = await call(addAssetPart, `/api/v1/assets/part?id=${asset.id}&part=${i}`, { raw: bytes.subarray(i * ASSET_LIMITS.partBytes, (i + 1) * ASSET_LIMITS.partBytes) });
    expect(res.status).toBe(200);
  }
  return ((await call(finishAsset, '/api/v1/assets/done', { body: { id: asset.id } })).body as AssetWriteResponse).asset;
}

const listed = async () => (await call(listAssets, '/api/v1/assets', { method: 'GET' })).body as AssetsResponse;
const storage = async () => (await call(getAssetStorage, '/api/v1/assets/storage', { method: 'GET' })).body as AssetStorageView;

beforeEach(() => {
  resetAuthState();
  resetDriveTokens();
  const clock = new Date('2026-12-15T12:00:00Z');
  drive = new FakeDrive();
  vi.stubGlobal('fetch', drive.fetch);
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER }, assetMedia: new MemoryMediaStore(), media: new MemoryMediaStore() };
});
afterEach(() => vi.unstubAllGlobals());

describe('assets in Google Drive', () => {
  it('signs in to Google, makes the folder, and never shows the secret', async () => {
    const back = await connect();
    expect(back.headers!.location).toBe('https://manager.test/settings?drive=connected#asset-storage');
    const view = await storage();
    expect(view.drive).toMatchObject({ clientId: CLIENT, hasSecret: true, connected: true, email: 'me@gmail.com' });
    expect(view.redirectUri).toBe('https://manager.test/api/v1/assets/drive/callback');
    expect(JSON.stringify(view)).not.toMatch(/shh|refresh/);
    expect(drive.folderNamed('Agent Manager Delux assets').parents).toEqual(['root']);
    // A stale or forged answer from Google is refused.
    const forged = await call(driveCallback, '/api/v1/assets/drive/callback?code=good&state=nope', { method: 'GET' });
    expect(forged.headers!.location).toContain('drive=error');
    // The state works once.
    const replay = await call(driveCallback, `/api/v1/assets/drive/callback?code=good&state=${lastState}`, { method: 'GET', signedOut: true });
    expect(replay.headers!.location).toContain('drive=error');
  });

  it('puts new files in Drive, in a folder per category, and serves, moves and trashes them there', async () => {
    await connect();
    expect((await call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'drive' } })).status).toBe(200);
    const bytes = Buffer.alloc(ASSET_LIMITS.partBytes + 500, 3);
    const asset = await upload(bytes, { fileName: 'theme.mp3', contentType: 'audio/mpeg', duration: 60 });
    expect(asset).toMatchObject({ storage: 'drive', status: 'ready', category: 'Music' });
    const file = drive.files.get(asset.driveFileId!)!;
    expect(file.bytes.equals(bytes)).toBe(true);
    expect(file.parents).toEqual([drive.folderNamed('Music').id]);
    expect(JSON.stringify((await listed()).assets)).not.toContain('upload.fake');

    const part = await call(assetFile, `/api/v1/assets/file?id=${asset.id}`, { method: 'GET', range: 'bytes=5-9' });
    expect(part.status).toBe(206);
    expect(part.bytes!.length).toBe(5);

    await call(updateAsset, '/api/v1/assets/update', { body: { id: asset.id, category: 'Boss music' } });
    expect(file.parents).toEqual([drive.folderNamed('Boss music').id]);
    await call(deleteAsset, '/api/v1/assets/delete', { body: { id: asset.id } });
    expect(file.trashed).toBe(true);
  });

  it('makes, renames and deletes folders, in Drive too', async () => {
    await connect();
    await call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'drive' } });
    const folder = async (body: Record<string, unknown>) => call(assetFolder, '/api/v1/assets/folder', { body });
    // A new folder is kept while empty, and made in Drive.
    expect((await folder({ name: 'boss themes' })).body).toMatchObject({ name: 'Boss themes' });
    expect((await listed()).folders).toEqual(['Boss themes']);
    expect(drive.folderNamed('Boss themes')).toBeTruthy();
    // A case-only difference finds the same folder.
    expect((await folder({ name: 'BOSS THEMES' })).body).toMatchObject({ name: 'Boss themes' });

    const song = await upload(Buffer.from('song'), { fileName: 'boss.mp3', contentType: 'audio/mpeg', category: 'boss themes' });
    expect(song.category).toBe('Boss themes');
    expect(drive.files.get(song.driveFileId!)!.parents).toEqual([drive.folderNamed('Boss themes').id]);
    expect((await folder({ name: 'Boss themes', remove: true })).status).toBe(409);

    // Renaming moves the files along, and the old Drive folder goes to the trash.
    const old = drive.folderNamed('Boss themes');
    expect((await folder({ name: 'Boss themes', renameTo: 'Battle' })).status).toBe(200);
    const after = await listed();
    expect(after.folders).toEqual(['Battle']);
    expect(after.assets[0]!.category).toBe('Battle');
    expect(drive.files.get(song.driveFileId!)!.parents).toEqual([drive.folderNamed('Battle').id]);
    expect(old.trashed).toBe(true);

    // Once empty, it can be deleted.
    await call(updateAsset, '/api/v1/assets/update', { body: { id: song.id, category: 'Music' } });
    expect((await folder({ name: 'Battle', remove: true })).status).toBe(200);
    expect((await listed()).folders).toEqual(['Music']);
    expect(drive.live().some((f) => f.name === 'Battle')).toBe(false);

    // An empty subfolder made in Drive shows up too.
    drive.add('Trailers', FOLDER_MIME, drive.folderNamed('Agent Manager Delux assets').id);
    await call(syncDriveNow, '/api/v1/assets/drive/sync');
    expect((await listed()).folders).toEqual(['Music', 'Trailers']);
  });

  it('shows files dropped into the Drive folder, by subfolder, and drops ones taken out', async () => {
    await connect();
    const root = drive.folderNamed('Agent Manager Delux assets').id;
    const sfx = drive.add('Sound effects', FOLDER_MIME, root);
    const boom = drive.add('boom.wav', 'audio/wav', sfx, Buffer.from('boom'));
    drive.add('art.png', 'image/png', root, Buffer.from('png'));
    drive.add('Design doc', 'application/vnd.google-apps.document', root);
    await call(syncDriveNow, '/api/v1/assets/drive/sync');
    const res = await listed();
    expect(res.drive?.folderUrl).toBe(`https://drive.google.com/drive/folders/${root}`);
    expect(res.assets.map((a) => [a.name, a.category, a.source.type]).sort()).toEqual([
      ['art', 'Pictures', 'drive'],
      ['boom', 'Sound effects', 'drive'],
    ]);
    drive.files.get(boom)!.trashed = true;
    await call(syncDriveNow, '/api/v1/assets/drive/sync');
    expect((await listed()).assets.map((a) => a.name)).toEqual(['art']);
  });

  it('moves a file to Drive and back, a part at a time', async () => {
    const bytes = Buffer.alloc(ASSET_LIMITS.partBytes * 2 + 10, 9);
    const asset = await upload(bytes, { fileName: 'trailer.mp4', contentType: 'video/mp4' });
    expect(asset.storage).toBe('manager');
    await connect();
    await call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'drive' } });
    let steps = 0;
    let res: AssetMoveResponse;
    do {
      res = (await call(moveAsset, '/api/v1/assets/move', { body: { id: asset.id } })).body as AssetMoveResponse;
      steps++;
    } while (!res.done);
    expect(steps).toBe(3);
    expect(res.asset).toMatchObject({ storage: 'drive' });
    expect(drive.files.get(res.asset.driveFileId!)!.bytes.equals(bytes)).toBe(true);
    expect((ctx.assetMedia as MemoryMediaStore).files.size).toBe(0);
    expect((await storage()).counts).toEqual({ manager: 0, drive: 1 });

    await call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'manager' } });
    do res = (await call(moveAsset, '/api/v1/assets/move', { body: { id: asset.id } })).body as AssetMoveResponse;
    while (!res.done);
    expect(res.asset.storage).toBe('manager');
    expect((ctx.assetMedia as MemoryMediaStore).files.get(`${asset.id}/file`)!.bytes.equals(bytes)).toBe(true);
    expect(drive.files.get(asset.driveFileId ?? '')).toBeUndefined();
    expect(drive.live().filter((f) => f.mimeType !== FOLDER_MIME)).toEqual([]);
  });

  it('refuses Drive until it is connected, and says so when the sign-in stops working', async () => {
    expect((await call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'drive' } })).status).toBe(409);
    expect((await call(saveAssetStorage, '/api/v1/assets/storage', { body: { clientId: 'not-a-client' } })).status).toBe(400);
    await connect();
    await call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'drive' } });
    resetDriveTokens();
    const real = drive.fetch;
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) =>
      String(input).includes('oauth2') ? new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }), { status: 400 }) : real(input, init),
    );
    const res = await call(createAsset, '/api/v1/assets', { body: { fileName: 'a.png', contentType: 'image/png', bytes: 3 } });
    expect(res.status).toBe(409);
    expect((await storage()).drive?.error).toContain('revoked');
  });
});

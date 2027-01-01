import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASSET_LIMITS, OWNER_WRITE_HEADER, type Asset, type AssetMoveResponse, type AssetsResponse, type AssetStorageView, type AssetWriteResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { resetDriveTokens } from '../src/drive';
import { addAssetPart, assetFile, assetFolder, assetProject, assetVersion, createAsset, deleteAsset, finishAsset, listAssets, moveAsset, updateAsset } from '../src/handlers/assets';
import { connectDrive, driveCallback, getAssetStorage, saveAssetStorage, syncDriveNow } from '../src/handlers/assetStorage';
import { renameProject, stepProjectRename } from '../src/handlers/projectNames';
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
  /** Bytes Drive says are missing from every file. */
  short = 0;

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
    if (url.pathname === '/drive/v3/about') return json({ storageQuota: { limit: '1000', usage: '400' } });
    const id = url.pathname.split('/').pop()!;
    const f = this.files.get(id);
    if (!f) return json({ error: { message: 'not found' } }, 404);
    if (method === 'GET' && url.searchParams.get('alt') === 'media') {
      const m = /bytes=(\d+)-(\d+)/.exec(headers.get('range') ?? '');
      if (!m) return new Response(new Uint8Array(f.bytes));
      const part = f.bytes.subarray(Number(m[1]), Number(m[2]) + 1);
      return new Response(new Uint8Array(part), { status: 206, headers: { 'content-range': `bytes ${m[1]}-${Number(m[1]) + part.length - 1}/${f.bytes.length}` } });
    }
    if (method === 'GET') return json({ trashed: f.trashed, parents: f.parents, size: String(f.bytes.length - this.short) });
    if (method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { trashed?: boolean; name?: string };
      if (url.searchParams.get('addParents')) f.parents = [url.searchParams.get('addParents')!];
      if (body.name) f.name = body.name;
      if (body.trashed) f.trashed = true;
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

  it('makes, renames and deletes folders in a project, in Drive too', async () => {
    await connect();
    await call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'drive' } });
    const folder = async (body: Record<string, unknown>) => call(assetFolder, '/api/v1/assets/folder', { body });
    const root = drive.folderNamed('Agent Manager Delux assets').id;
    // A project is made, with its folder in Drive.
    expect((await call(assetProject, '/api/v1/assets/project', { body: { name: 'Vanworld' } })).body).toMatchObject({ name: 'Vanworld' });
    expect((await listed()).projects).toEqual(['Vanworld']);
    const game = drive.folderNamed('Vanworld');
    expect(game.parents).toEqual([root]);
    // A new folder is kept while empty, and made in the project's Drive folder.
    expect((await folder({ project: 'vanworld', name: 'boss themes' })).body).toMatchObject({ name: 'Boss themes' });
    expect((await listed()).folders).toEqual([{ project: 'Vanworld', name: 'Boss themes' }]);
    expect(drive.folderNamed('Boss themes').parents).toEqual([game.id]);
    // A case-only difference finds the same folder; the same name in Shared is another folder.
    expect((await folder({ project: 'Vanworld', name: 'BOSS THEMES' })).body).toMatchObject({ name: 'Boss themes' });

    const song = await upload(Buffer.from('song'), { fileName: 'boss.mp3', contentType: 'audio/mpeg', category: 'boss themes', project: 'VANWORLD' });
    expect(song).toMatchObject({ category: 'Boss themes', project: 'Vanworld' });
    expect(drive.files.get(song.driveFileId!)!.parents).toEqual([drive.folderNamed('Boss themes').id]);
    expect((await folder({ project: 'Vanworld', name: 'Boss themes', remove: true })).status).toBe(409);

    // Renaming moves the files along, and the old Drive folder goes to the trash.
    const old = drive.folderNamed('Boss themes');
    expect((await folder({ project: 'Vanworld', name: 'Boss themes', renameTo: 'Battle' })).status).toBe(200);
    const after = await listed();
    expect(after.folders).toEqual([{ project: 'Vanworld', name: 'Battle' }]);
    expect(after.assets[0]!.category).toBe('Battle');
    expect(drive.files.get(song.driveFileId!)!.parents).toEqual([drive.folderNamed('Battle').id]);
    expect(old.trashed).toBe(true);

    // Moved to Shared, the file goes to Drive's Shared folder; the empty folder can then be deleted.
    await call(updateAsset, '/api/v1/assets/update', { body: { id: song.id, project: null, category: 'Music' } });
    const shared = drive.folderNamed('Shared');
    expect(shared.parents).toEqual([root]);
    expect(drive.files.get(song.driveFileId!)!.parents).toEqual([drive.live().find((f) => f.name === 'Music' && f.parents[0] === shared.id)!.id]);
    expect((await folder({ project: 'Vanworld', name: 'Battle', remove: true })).status).toBe(200);
    expect((await listed()).folders).toEqual([{ project: null, name: 'Music' }]);
    expect(drive.live().some((f) => f.name === 'Battle')).toBe(false);

    // A project folder and a folder in it, made in Drive, show up too.
    const made = drive.add('Shroom', FOLDER_MIME, root);
    drive.add('Trailers', FOLDER_MIME, made);
    await call(syncDriveNow, '/api/v1/assets/drive/sync');
    const synced = await listed();
    expect(synced.projects).toEqual(['Shroom', 'Vanworld']);
    expect(synced.folders).toEqual([{ project: null, name: 'Music' }, { project: 'Shroom', name: 'Trailers' }]);
  });

  it('shows files dropped into the Drive folder, by project and folder, and drops ones taken out', async () => {
    await connect();
    const root = drive.folderNamed('Agent Manager Delux assets').id;
    const game = drive.add('Vanworld', FOLDER_MIME, root);
    const sfx = drive.add('Sound effects', FOLDER_MIME, game);
    const boom = drive.add('boom.wav', 'audio/wav', sfx, Buffer.from('boom'));
    const shared = drive.add('Shared', FOLDER_MIME, root);
    drive.add('logo.png', 'image/png', shared, Buffer.from('png'));
    drive.add('art.png', 'image/png', root, Buffer.from('png'));
    drive.add('Design doc', 'application/vnd.google-apps.document', root);
    await call(syncDriveNow, '/api/v1/assets/drive/sync');
    const res = await listed();
    expect(res.drive?.folderUrl).toBe(`https://drive.google.com/drive/folders/${root}`);
    expect(res.assets.map((a) => [a.name, a.project, a.category, a.source.type]).sort()).toEqual([
      ['art', null, 'Pictures', 'drive'],
      ['boom', 'Vanworld', 'Sound effects', 'drive'],
      ['logo', null, 'Pictures', 'drive'],
    ]);
    drive.files.get(boom)!.trashed = true;
    await call(syncDriveNow, '/api/v1/assets/drive/sync');
    expect((await listed()).assets.map((a) => a.name).sort()).toEqual(['art', 'logo']);
  });

  it('moves files kept in Drive before project folders into them, once', async () => {
    await connect();
    await call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'drive' } });
    const song = await upload(Buffer.from('song'), { fileName: 'theme.mp3', contentType: 'audio/mpeg', project: 'Vanworld', category: 'Music' });
    const art = await upload(Buffer.from('art'), { fileName: 'art.png', contentType: 'image/png' });
    // Put them back where they sat before: Drive folder / category / file, and mark the layout old.
    const root = drive.folderNamed('Agent Manager Delux assets').id;
    const oldMusic = drive.add('Music', FOLDER_MIME, root);
    const oldPictures = drive.add('Pictures', FOLDER_MIME, root);
    drive.files.get(song.driveFileId!)!.parents = [oldMusic];
    drive.files.get(art.driveFileId!)!.parents = [oldPictures];
    const rec = (await ctx.store.getAssetStorage())!;
    await ctx.store.putAssetStorage({ ...rec, driveLayout: undefined });

    await call(syncDriveNow, '/api/v1/assets/drive/sync');
    const game = drive.live().find((f) => f.name === 'Vanworld' && f.parents[0] === root)!;
    const shared = drive.live().find((f) => f.name === 'Shared' && f.parents[0] === root)!;
    const inside = (id: string) => drive.files.get(drive.files.get(id)!.parents[0]!)!;
    expect(inside(song.driveFileId!)).toMatchObject({ name: 'Music', parents: [game.id] });
    expect(inside(art.driveFileId!)).toMatchObject({ name: 'Pictures', parents: [shared.id] });
    expect(drive.files.get(oldMusic)!.trashed).toBe(true);
    expect(drive.files.get(oldPictures)!.trashed).toBe(true);
    // Nothing became a project by mistake, and the assets kept their places.
    const res = await listed();
    expect(res.projects).toEqual(['Vanworld']);
    expect(res.assets.map((a) => [a.name, a.project, a.category]).sort()).toEqual([
      ['art', null, 'Pictures'],
      ['theme', 'Vanworld', 'Music'],
    ]);
    expect((await ctx.store.getAssetStorage())!.driveLayout).toBe(2);
  });

  it("keeps a replaced file in its folder's Versions folder in Drive, and swaps it back on restore", async () => {
    await connect();
    await call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'drive' } });
    const first = await upload(Buffer.from('old'), { fileName: 'hero.png', contentType: 'image/png', project: 'Vanworld', category: 'Sprites' });
    const second = await upload(Buffer.from('new!'), { fileName: 'hero.png', contentType: 'image/png', project: 'Vanworld', category: 'Sprites' });
    expect(second).toMatchObject({ id: first.id, version: 2 });
    const sprites = drive.folderNamed('Sprites').id;
    const versions = drive.folderNamed('Versions');
    expect(versions.parents).toEqual([sprites]);
    expect(drive.files.get(first.driveFileId!)).toMatchObject({ name: 'hero (v1).png', parents: [versions.id] });
    expect(drive.files.get(second.driveFileId!)).toMatchObject({ name: 'hero.png', parents: [sprites] });
    // Reading Drive doesn't turn the earlier version into an asset of its own.
    await call(syncDriveNow, '/api/v1/assets/drive/sync');
    expect((await listed()).assets.filter((a) => a.status === 'ready')).toHaveLength(1);

    await call(assetVersion, '/api/v1/assets/version', { body: { id: first.id, version: 1, restore: true } });
    expect(drive.files.get(first.driveFileId!)).toMatchObject({ name: 'hero.png', parents: [sprites] });
    expect(drive.files.get(second.driveFileId!)).toMatchObject({ name: 'hero (v2).png', parents: [versions.id] });
    // A new folder takes the file and its earlier versions along.
    await call(updateAsset, '/api/v1/assets/update', { body: { id: first.id, category: 'Heroes' } });
    expect(drive.files.get(second.driveFileId!)!.parents).toEqual([drive.live().find((f) => f.name === 'Versions' && f.parents[0] === drive.folderNamed('Heroes').id)!.id]);
    await call(deleteAsset, '/api/v1/assets/delete', { body: { id: first.id } });
    expect(drive.files.get(first.driveFileId!)!.trashed && drive.files.get(second.driveFileId!)!.trashed).toBe(true);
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
    expect((ctx.assetMedia as MemoryMediaStore).files.get(`${asset.id}/v1`)!.bytes.equals(bytes)).toBe(true);
    expect(drive.files.get(asset.driveFileId ?? '')).toBeUndefined();
    expect(drive.live().filter((f) => f.mimeType !== FOLDER_MIME)).toEqual([]);
  });

  const move = async (id: string) => {
    let res: AssetMoveResponse;
    do {
      const r = await call(moveAsset, '/api/v1/assets/move', { body: { id } });
      expect(r.status).toBe(200);
      res = r.body as AssetMoveResponse;
    } while (!res.done);
    return res.asset;
  };
  const azure = () => (ctx.assetMedia as MemoryMediaStore).files;
  const toDrive = () => call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'drive' } });

  it('moves earlier versions along, each to its Versions folder, and back', async () => {
    await connect();
    const first = await upload(Buffer.from('one'), { fileName: 'art.png', contentType: 'image/png', category: 'Art' });
    await upload(Buffer.from('two!'), { fileName: 'art.png', contentType: 'image/png', category: 'Art' });
    await toDrive();
    const moved = await move(first.id);
    expect(moved).toMatchObject({ storage: 'drive', version: 2, history: [{ version: 1, storage: 'drive' }] });
    expect(azure().size).toBe(0);
    const old = drive.files.get(moved.history![0]!.driveFileId!)!;
    expect(old).toMatchObject({ name: 'art (v1).png', parents: [drive.folderNamed('Versions').id] });
    expect(old.bytes.toString()).toBe('one');
    // Reading the folder changes nothing: no copies, nothing lost.
    await call(syncDriveNow, '/api/v1/assets/drive/sync');
    expect((await listed()).assets).toHaveLength(1);

    await call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'manager' } });
    const home = await move(first.id);
    expect(home).toMatchObject({ storage: 'manager', history: [{ version: 1, storage: 'manager' }] });
    expect([...azure().values()].map((f) => f.bytes.toString()).sort()).toEqual(['one', 'two!']);
  });

  it("keeps the Azure copy when Drive doesn't have every byte, and works on the next try", async () => {
    await connect();
    const a = await upload(Buffer.from('music'), { fileName: 'a.mp3', contentType: 'audio/mpeg', category: 'Music' });
    await toDrive();
    drive.short = 1;
    expect((await call(moveAsset, '/api/v1/assets/move', { body: { id: a.id } })).status).toBe(502);
    expect(azure().size).toBe(1);
    expect((await listed()).assets[0]).toMatchObject({ storage: 'manager' });
    expect(drive.live().filter((f) => f.mimeType !== FOLDER_MIME)).toEqual([]);
    drive.short = 0;
    expect(await move(a.id)).toMatchObject({ storage: 'drive' });
    expect(azure().size).toBe(0);
  });

  it('starts a file over when its Drive session has ended', async () => {
    await connect();
    const bytes = Buffer.alloc(ASSET_LIMITS.partBytes + 5, 7);
    const a = await upload(bytes, { fileName: 'long.mp4', contentType: 'video/mp4', category: 'Clips' });
    await toDrive();
    await call(moveAsset, '/api/v1/assets/move', { body: { id: a.id } });
    const real = drive.fetch;
    vi.stubGlobal('fetch', async (i: string | URL, init?: RequestInit) => (String(i).includes('upload.fake') ? new Response('gone', { status: 410 }) : real(i, init)));
    expect((await call(moveAsset, '/api/v1/assets/move', { body: { id: a.id } })).status).toBe(502);
    vi.stubGlobal('fetch', real);
    const moved = await move(a.id);
    expect(drive.files.get(moved.driveFileId!)!.bytes.equals(bytes)).toBe(true);
  });

  it('keeps an edit made while the file goes over, in Drive too', async () => {
    await connect();
    const a = await upload(Buffer.alloc(ASSET_LIMITS.partBytes + 5, 7), { fileName: 'long.mp4', contentType: 'video/mp4', category: 'Clips' });
    await toDrive();
    await call(moveAsset, '/api/v1/assets/move', { body: { id: a.id } });
    await call(updateAsset, '/api/v1/assets/update', { body: { id: a.id, category: 'Trailers', notes: 'final' } });
    const moved = await move(a.id);
    expect(moved).toMatchObject({ category: 'Trailers', notes: 'final' });
    expect(drive.files.get(moved.driveFileId!)!.parents).toEqual([drive.folderNamed('Trailers').id]);
  });

  it('reading the Drive folder during a move neither loses nor doubles a file', async () => {
    await connect();
    const a = await upload(Buffer.from('one'), { fileName: 'a.png', contentType: 'image/png', category: 'Art', notes: 'keep me' });
    await toDrive();
    // The move lands after the folder is read and before the sync acts on it.
    const real = drive.fetch;
    let once = true;
    vi.stubGlobal('fetch', async (i: string | URL, init?: RequestInit) => {
      const res = await real(i, init);
      if (once && String(i).includes('in+parents') && !String(i).includes('name+%3D')) {
        once = false;
        await move(a.id);
      }
      return res;
    });
    await call(syncDriveNow, '/api/v1/assets/drive/sync');
    expect(once).toBe(false);
    vi.stubGlobal('fetch', real);
    const now = (await listed()).assets;
    expect(now).toHaveLength(1);
    expect(now[0]).toMatchObject({ id: a.id, notes: 'keep me', storage: 'drive' });
  });

  it("takes a renamed project's folder along, and moves its files into the other's when two become one", async () => {
    await connect();
    await call(saveAssetStorage, '/api/v1/assets/storage', { body: { use: 'drive' } });
    const file = { fileName: 'a.png', contentType: 'image/png', category: 'Art' };
    const mine = await upload(Buffer.from('one'), { ...file, project: 'Old' });
    const folder = drive.folderNamed('Old').id;
    const rename = async (from: string, to: string) => {
      const go = (body: object, path = '') => call(path ? stepProjectRename : renameProject, `/api/v1/projects/names${path}`, { body });
      expect((await go({ from, to, merge: true })).status).toBe(200);
      const now = ctx.now();
      for (let i = 1; i < 9; i++) {
        ctx.now = () => new Date(now.getTime() + i * 5000);
        if (!((await go({}, '/step')).body as { job: unknown }).job) return;
      }
      throw new Error('never ended');
    };
    await rename('Old', 'New');
    expect(drive.files.get(folder)).toMatchObject({ name: 'New', trashed: false });
    expect((await listed()).assets).toMatchObject([{ id: mine.id, project: 'New' }]);

    await upload(Buffer.from('two'), { ...file, project: 'Game', fileName: 'b.png' });
    await rename('New', 'Game');
    expect(drive.files.get(folder)!.trashed).toBe(true);
    const art = drive.live().filter((f) => f.name === 'Art');
    expect(art).toHaveLength(1);
    expect(drive.live().filter((f) => f.parents[0] === art[0]!.id).map((f) => f.name).sort()).toEqual(['a.png', 'b.png']);
    await call(syncDriveNow, '/api/v1/assets/drive/sync');
    expect((await listed()).assets.map((a) => a.project)).toEqual(['Game', 'Game']);
  });

  it('says how much room the Google account has', async () => {
    await connect();
    expect((await storage()).drive?.freeBytes).toBe(600);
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

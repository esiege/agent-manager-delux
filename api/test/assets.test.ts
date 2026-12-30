import { beforeEach, describe, expect, it } from 'vitest';
import { ASSET_LIMITS, OWNER_WRITE_HEADER, type Asset, type AssetsResponse, type AssetWriteResponse, type CreateKeyResponse, type Feedback, assetDownloadName } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { addAssetPart, assetFile, assetFromFeedback, assetVersion, createAsset, deleteAsset, finishAsset, listAssets, updateAsset } from '../src/handlers/assets';
import { createKey } from '../src/handlers/keys';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryMediaStore } from '../src/store/media';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
let ctx: Ctx;
let files: MemoryMediaStore;
let key: string;

function call(handler: Handler, path: string, opts: { body?: unknown; raw?: Buffer; key?: string; owner?: boolean; method?: string; range?: string; fetch?: { dest: string; mode: string } } = {}) {
  const headers = new Headers({ host: 'manager.test' });
  if (opts.fetch) {
    headers.set('sec-fetch-dest', opts.fetch.dest);
    headers.set('sec-fetch-mode', opts.fetch.mode);
  }
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  }
  if (opts.range) headers.set('range', opts.range);
  const req: Req = { method: opts.method ?? 'POST', url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body), raw: opts.raw };
  return guarded(handler, () => {})(req, ctx);
}

async function upload(bytes: Buffer, body: Record<string, unknown>): Promise<Asset> {
  const made = await call(createAsset, '/api/v1/assets', { owner: true, body: { bytes: bytes.length, ...body } });
  expect(made.status).toBe(201);
  const { asset, parts } = made.body as AssetWriteResponse & { parts: number };
  for (let i = 0; i < parts; i++) {
    const part = bytes.subarray(i * ASSET_LIMITS.partBytes, (i + 1) * ASSET_LIMITS.partBytes);
    expect((await call(addAssetPart, `/api/v1/assets/part?id=${asset.id}&part=${i}`, { owner: true, raw: part })).status).toBe(200);
  }
  const done = await call(finishAsset, '/api/v1/assets/done', { owner: true, body: { id: asset.id } });
  expect(done.status).toBe(200);
  return (done.body as AssetWriteResponse).asset;
}

const listed = async (auth: { owner?: boolean; key?: string } = { owner: true }) => ((await call(listAssets, '/api/v1/assets', { ...auth, method: 'GET' })).body as AssetsResponse).assets;

beforeEach(async () => {
  resetAuthState();
  const clock = new Date('2026-12-15T12:00:00Z');
  files = new MemoryMediaStore();
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER }, assetMedia: files, media: new MemoryMediaStore() };
  key = ((await call(createKey, '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } })).body as CreateKeyResponse).secret;
});

describe('assets', () => {
  it('takes a file in parts, files it under a category, and serves it back', async () => {
    const bytes = Buffer.alloc(ASSET_LIMITS.partBytes + 1000, 7);
    const asset = await upload(bytes, { fileName: 'Boss theme.mp3', contentType: 'audio/mpeg', duration: 95 });
    expect(asset).toMatchObject({ name: 'Boss theme', kind: 'audio', category: 'Music', status: 'ready', by: OWNER });
    expect(files.files.get(`${asset.id}/file`)!.bytes.equals(bytes)).toBe(true);

    const part = await call(assetFile, `/api/v1/assets/file?id=${asset.id}`, { owner: true, method: 'GET', range: 'bytes=10-19' });
    expect(part.status).toBe(206);
    expect(part.bytes!.length).toBe(10);
    expect(part.headers!['content-range']).toBe(`bytes 10-19/${bytes.length}`);
    // Asked for whole, a big file comes a part at a time.
    const whole = await call(assetFile, `/api/v1/assets/file?id=${asset.id}`, { owner: true, method: 'GET' });
    expect(whole.status).toBe(206);
    expect(whole.bytes!.length).toBe(8 * 1024 * 1024);
  });

  it('sends pictures and players in a page, and agents, to Azure storage, but serves a tab or a fetch itself', async () => {
    // Chrome shows "Dangerous site" for a tab opened at a signed Azure storage address.
    ctx.assetMedia = Object.assign(files, { readUrl: () => 'https://blob.test/signed' });
    const asset = await upload(Buffer.from('png bytes'), { fileName: 'art.png', contentType: 'image/png' });
    const get = (extra: object) => call(assetFile, `/api/v1/assets/file?id=${asset.id}`, { owner: true, method: 'GET', ...extra });
    expect((await get({ fetch: { dest: 'image', mode: 'no-cors' } })).headers!.location).toBe('https://blob.test/signed');
    expect((await get({ fetch: { dest: 'video', mode: 'no-cors' } })).status).toBe(302);
    // The browser doesn't keep the redirect, so the link opened in a tab later still asks the manager.
    expect((await get({ fetch: { dest: 'image', mode: 'no-cors' } })).headers!['cache-control']).toBe('no-store');
    expect((await get({ key })).headers!.location).toBe('https://blob.test/signed');
    const tab = await get({ fetch: { dest: 'document', mode: 'navigate' } });
    expect(tab.status).toBe(200);
    expect(tab.bytes!.toString()).toBe('png bytes');
    const fetched = await get({ fetch: { dest: 'empty', mode: 'cors' }, range: 'bytes=0-2' });
    expect(fetched.status).toBe(206);
    expect(fetched.bytes!.toString()).toBe('png');
    // A copied link (link=1) is never sent to storage in a browser; an agent with it still is.
    const link = (extra: object) => call(assetFile, `/api/v1/assets/file?id=${asset.id}&link=1`, { owner: true, method: 'GET', ...extra });
    expect((await link({ fetch: { dest: 'image', mode: 'no-cors' } })).status).toBe(200);
    expect((await link({ fetch: { dest: 'document', mode: 'navigate' } })).status).toBe(200);
    expect((await link({ key })).status).toBe(302);
  });

  it('guesses sound effects from length and keeps one spelling of a category', async () => {
    const sfx = await upload(Buffer.from('boom'), { fileName: 'boom.wav', contentType: 'audio/wav', duration: 1.2 });
    expect(sfx.category).toBe('Sound effects');
    const other = await upload(Buffer.from('zap'), { fileName: 'zap.wav', contentType: 'audio/wav', category: 'sound effects' });
    expect(other.category).toBe('Sound effects');
    const moved = await call(updateAsset, '/api/v1/assets/update', { owner: true, body: { id: other.id, category: 'ui sounds', tags: ['menu', 'menu', ' click '] } });
    expect((moved.body as AssetWriteResponse).asset).toMatchObject({ category: 'Ui sounds', tags: ['menu', 'click'] });
  });

  it('refuses a part of the wrong size and an upload missing a part', async () => {
    const made = await call(createAsset, '/api/v1/assets', { owner: true, body: { fileName: 'a.png', contentType: 'image/png', bytes: 10 } });
    const { asset } = made.body as AssetWriteResponse;
    expect((await call(addAssetPart, `/api/v1/assets/part?id=${asset.id}&part=0`, { owner: true, raw: Buffer.alloc(9) })).status).toBe(400);
    expect((await call(finishAsset, '/api/v1/assets/done', { owner: true, body: { id: asset.id } })).status).toBe(409);
    expect((await listed())[0]!.status).toBe('uploading');
  });

  it('lets agents list and download with a key, and delete removes the file', async () => {
    const asset = await upload(Buffer.from('<svg/>'), { fileName: 'logo.svg', contentType: 'image/svg+xml' });
    expect((await listed({ key })).map((a) => a.id)).toEqual([asset.id]);
    const file = await call(assetFile, `/api/v1/assets/file?id=${asset.id}`, { key, method: 'GET' });
    // An SVG could run script: it always downloads.
    expect(file.headers!['content-disposition']).toContain('attachment');
    expect((await call(listAssets, '/api/v1/assets', { method: 'GET' })).status).toBe(401);
    await call(deleteAsset, '/api/v1/assets/delete', { owner: true, body: { id: asset.id } });
    expect(await listed()).toEqual([]);
    expect(files.files.size).toBe(0);
  });

  it("downloads under the asset's name, not the file's", async () => {
    const asset = await upload(Buffer.from('png'), { fileName: 'ChatGPT Image 3.png', contentType: 'image/png' });
    await call(updateAsset, '/api/v1/assets/update', { owner: true, body: { id: asset.id, name: 'Hero: día 1' } });
    const file = await call(assetFile, `/api/v1/assets/file?id=${asset.id}&download=1`, { owner: true, method: 'GET', range: 'bytes=0-2' });
    expect(file.headers!['content-disposition']).toBe(`attachment; filename*=UTF-8''${encodeURIComponent('Hero- día 1.png')}`);

    const named = (name: string, fileName = 'a.png', contentType = 'image/png') => assetDownloadName({ name, fileName, contentType });
    expect(named('hero.PNG')).toBe('hero.png');
    expect(named('v1.5 logo')).toBe('v1.5 logo.png');
    expect(named('Is it good?.')).toBe('Is it good-.png');
    expect(named('Dash', 'image-12345678', 'image/jpeg')).toBe('Dash.jpg');
    expect(named('...')).toBe('a.png');
    expect(named('cut \ud83d')).toBe('cut.png');
  });

  it('keeps a feedback clip as an asset, once', async () => {
    const f = { id: 'fb-1', title: 'Is the dash readable?', history: [], media: [{ id: 'm1', contentType: 'video/mp4', kind: 'video', bytes: 5, name: 'dash.mp4', at: '' }], captions: { 'dash.mp4': 'Dash at full speed' } } as unknown as Feedback;
    await ctx.store.putFeedback(f);
    await ctx.media!.put('fb-1/m1', Buffer.from('video'), 'video/mp4');
    const res = await call(assetFromFeedback, '/api/v1/assets/from-feedback', { owner: true, body: { feedbackId: 'fb-1', mediaId: 'm1', category: 'Promo' } });
    expect(res.status).toBe(201);
    const asset = (res.body as AssetWriteResponse).asset;
    expect(asset).toMatchObject({ name: 'Dash at full speed', category: 'Promo', kind: 'video', source: { type: 'feedback', feedbackId: 'fb-1' } });
    expect(files.files.get(`${asset.id}/file`)!.bytes.toString()).toBe('video');
    const again = await call(assetFromFeedback, '/api/v1/assets/from-feedback', { owner: true, body: { feedbackId: 'fb-1', mediaId: 'm1' } });
    expect((again.body as AssetWriteResponse).asset.id).toBe(asset.id);
  });

  it('keeps a file of the same name in the same folder as a new version, and restores or deletes earlier ones', async () => {
    const first = await upload(Buffer.from('v1 art'), { fileName: 'hero.png', contentType: 'image/png', project: 'Vanworld', category: 'Sprites', tags: ['hero'] });
    // Same name, same project and folder (in other case): a new version of the same asset.
    const second = await upload(Buffer.from('v2 art!'), { fileName: 'Hero.png', contentType: 'image/png', project: 'vanworld', category: 'sprites' });
    expect(second.id).toBe(first.id);
    expect(second).toMatchObject({ version: 2, bytes: 7, tags: ['hero'], history: [{ version: 1, bytes: 6, fileName: 'hero.png' }] });
    expect(JSON.stringify(second)).not.toContain('fileKey');
    // Elsewhere, the same name is another asset.
    const other = await upload(Buffer.from('x'), { fileName: 'hero.png', contentType: 'image/png', project: 'Vanworld', category: 'Concepts' });
    expect(other.id).not.toBe(first.id);
    // Named outright, any file is a new version, with its own name.
    const third = await upload(Buffer.from('v3'), { fileName: 'hero-final.png', contentType: 'image/png', replaces: first.id });
    expect(third).toMatchObject({ id: first.id, version: 3, fileName: 'hero-final.png', category: 'Sprites' });
    expect((await listed()).filter((a) => a.id === first.id || a.id === other.id)).toHaveLength(2);

    const get = (q: string) => call(assetFile, `/api/v1/assets/file?id=${first.id}${q}`, { owner: true, method: 'GET', fetch: { dest: 'document', mode: 'navigate' } });
    expect((await get('')).bytes!.toString()).toBe('v3');
    expect((await get('')).headers!['cache-control']).toBe('private, no-cache');
    expect((await get('&version=1')).bytes!.toString()).toBe('v1 art');
    expect((await get('&version=1')).headers!['cache-control']).toContain('immutable');
    expect((await get('&version=9')).status).toBe(404);

    const version = (body: object) => call(assetVersion, '/api/v1/assets/version', { owner: true, body: { id: first.id, ...body } });
    const restored = (await version({ version: 1, restore: true })).body as AssetWriteResponse;
    expect(restored.asset).toMatchObject({ version: 1, fileName: 'hero.png', bytes: 6 });
    expect(restored.asset.history!.map((v) => v.version)).toEqual([3, 2]);
    expect((await get('')).bytes!.toString()).toBe('v1 art');
    // The next upload is version 4, whichever is current.
    expect((await upload(Buffer.from('v4'), { fileName: 'hero.png', contentType: 'image/png', project: 'Vanworld', category: 'Sprites' })).version).toBe(4);

    const v2 = files.files.size;
    expect((await version({ version: 2, remove: true })).status).toBe(200);
    expect(files.files.size).toBe(v2 - 1);
    expect((await version({ version: 2, restore: true })).status).toBe(404);
    // Deleting the asset takes every version's file along.
    await call(deleteAsset, '/api/v1/assets/delete', { owner: true, body: { id: first.id } });
    expect([...files.files.keys()].filter((k) => !k.startsWith(other.id))).toEqual([]);
  });
});

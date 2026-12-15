// The Assets tab (shared/src/assets.ts): music, sound effects, pictures and videos for a game
// project. The owner and agents (with a machine key) list, add and download them. Files go up in
// parts, so a long video fits under the hosting's request cap, and come down straight from
// storage through a short-lived signed address, so they stream and seek without passing through here.

import { randomUUID } from 'node:crypto';
import {
  ASSET_LIMITS,
  assetInline,
  assetKind,
  cleanCategory,
  defaultAssetCategory,
  type Asset,
  type AssetsResponse,
  type AssetWriteResponse,
  type Feedback,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, query, readJson, type Ctx, type Handler, type Req, type Res } from '../http';
import { BlobMediaStore, type MediaStore } from '../store/media';
import { fileName as cleanFileName, parseRange } from './feedback';

const MAX_BODY = 16 * 1024;
const ID = /^[0-9a-f-]{36}$/;
/** How long a signed address to a file works. */
const READ_SECONDS = 2 * 3600;
/** Served through the API (off Azure): at most this much per answer, so a big video never sits in memory whole. */
const SERVE_CHUNK = 8 * 1024 * 1024;

function store(ctx: Ctx): MediaStore {
  if (!ctx.assetMedia) throw new HttpError(503, "Asset storage isn't set up on this Agent Manager Delux (no BLOB_ACCOUNT)");
  return ctx.assetMedia;
}

const fileOf = (id: string) => `${id}/file`;
const partsOf = (bytes: number) => Math.max(1, Math.ceil(bytes / ASSET_LIMITS.partBytes));

/** The signed-in owner (a change from the site) or a machine key; answers who, for `by`. */
async function writer(req: Req, ctx: Ctx): Promise<string> {
  if (req.headers.get('x-agent-manager-key')) return (await requireKey(req, ctx)).name;
  return requireOwnerWrite(req, ctx).login;
}

function assetId(value: unknown): string {
  if (typeof value !== 'string' || !ID.test(value)) throw new HttpError(400, 'id must be an asset id');
  return value;
}

async function mustGet(ctx: Ctx, id: string): Promise<Asset> {
  const found = await ctx.store.getAsset(id);
  if (!found) throw new HttpError(404, `No asset with id ${id}`);
  return found;
}

function obj(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'Send a JSON object');
  return body as Record<string, unknown>;
}

function text(b: Record<string, unknown>, name: string, max: number): string | undefined {
  const v = b[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new HttpError(400, `${name} must be text`);
  const t = v.trim();
  if (t.length > max) throw new HttpError(400, `${name} is longer than ${max} characters`);
  return t;
}

function project(b: Record<string, unknown>): string | null | undefined {
  if (b.project === null) return null;
  const p = text(b, 'project', ASSET_LIMITS.projectLength);
  return p === undefined ? undefined : p || null;
}

function tags(b: Record<string, unknown>): string[] | undefined {
  if (b.tags === undefined) return undefined;
  if (!Array.isArray(b.tags) || b.tags.some((t) => typeof t !== 'string')) throw new HttpError(400, 'tags must be a list of text');
  const list = [...new Set((b.tags as string[]).map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean))];
  if (list.length > ASSET_LIMITS.tags) throw new HttpError(400, `An asset has at most ${ASSET_LIMITS.tags} tags`);
  if (list.some((t) => t.length > ASSET_LIMITS.tagLength)) throw new HttpError(400, `A tag is at most ${ASSET_LIMITS.tagLength} characters`);
  return list;
}

function duration(b: Record<string, unknown>): number | undefined {
  const v = b.duration;
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new HttpError(400, 'duration must be seconds');
  return Math.round(v * 10) / 10;
}

/** The category as written, or the spelling of one already in use that differs only in case. */
async function category(ctx: Ctx, value: string | undefined, fallback: string): Promise<string> {
  const clean = cleanCategory(value ?? '') || fallback;
  const existing = (await ctx.store.listAssets()).find((a) => a.category.toLowerCase() === clean.toLowerCase());
  return existing?.category ?? clean;
}

async function roomForOne(ctx: Ctx) {
  if ((await ctx.store.listAssets()).length >= ASSET_LIMITS.count) throw new HttpError(409, `The manager holds at most ${ASSET_LIMITS.count} assets; delete some first`);
}

/** GET /api/v1/assets: every asset, for the owner or a machine key. */
export const listAssets: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const assets = (await ctx.store.listAssets()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const res: AssetsResponse = {
    now: ctx.now().toISOString(),
    assets,
    storage: !ctx.assetMedia ? null : ctx.assetMedia instanceof BlobMediaStore ? 'azure' : 'folder',
  };
  return ok(res);
};

/**
 * POST /api/v1/assets {fileName, contentType, bytes, name?, category?, project?, tags?, notes?, duration?}:
 * starts an upload. Send the file in parts of ASSET_LIMITS.partBytes to /assets/part, then /assets/done.
 */
export const createAsset: Handler = async (req, ctx) => {
  const by = await writer(req, ctx);
  store(ctx);
  const b = obj(readJson(req, MAX_BODY));
  const fileName = cleanFileName(text(b, 'fileName', ASSET_LIMITS.nameLength) ?? null);
  if (!fileName) throw new HttpError(400, "fileName is required: the file's name");
  const contentType = (text(b, 'contentType', 120) || 'application/octet-stream').toLowerCase();
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(contentType)) throw new HttpError(400, 'contentType must be a type such as audio/mpeg');
  const bytes = b.bytes;
  if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes <= 0) throw new HttpError(400, "bytes must be the file's size");
  if (bytes > ASSET_LIMITS.bytes) throw new HttpError(413, `The file is ${bytes} bytes; the limit is ${ASSET_LIMITS.bytes / 1024 ** 3} GB`);
  await roomForOne(ctx);
  const kind = assetKind(contentType);
  const seconds = duration(b);
  const now = ctx.now().toISOString();
  const asset: Asset = {
    id: randomUUID(),
    project: project(b) ?? null,
    name: text(b, 'name', ASSET_LIMITS.nameLength) || fileName.replace(/\.[A-Za-z0-9]+$/, ''),
    fileName,
    kind,
    contentType,
    bytes,
    category: await category(ctx, text(b, 'category', ASSET_LIMITS.categoryLength), defaultAssetCategory(kind, seconds)),
    tags: tags(b) ?? [],
    notes: text(b, 'notes', ASSET_LIMITS.notesLength) ?? '',
    source: { type: 'upload' },
    status: 'uploading',
    ...(seconds !== undefined ? { duration: seconds } : {}),
    by,
    createdAt: now,
    updatedAt: now,
  };
  await ctx.store.putAsset(asset);
  const res: AssetWriteResponse & { parts: number; partBytes: number } = { asset, parts: partsOf(bytes), partBytes: ASSET_LIMITS.partBytes };
  return ok(res, 201);
};

/** POST /api/v1/assets/part?id=&part=<0, 1, 2...>: one part of the file, as the body. */
export const addAssetPart: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const q = query(req);
  const asset = await mustGet(ctx, assetId(q.get('id')));
  if (asset.status !== 'uploading') throw new HttpError(409, 'That asset is uploaded already');
  const index = Number(q.get('part'));
  const parts = partsOf(asset.bytes);
  if (!Number.isInteger(index) || index < 0 || index >= parts) throw new HttpError(400, `part must be 0 to ${parts - 1}`);
  const bytes = req.raw ?? Buffer.from(req.body, 'utf8');
  const expected = index === parts - 1 ? asset.bytes - index * ASSET_LIMITS.partBytes : ASSET_LIMITS.partBytes;
  if (bytes.length !== expected) throw new HttpError(400, `Part ${index} must be ${expected} bytes; it was ${bytes.length}`);
  await store(ctx).putPart(fileOf(asset.id), index, bytes);
  return ok({ ok: true, part: index, parts });
};

/** POST /api/v1/assets/done {id}: every part is there; joins them and the asset shows. */
export const finishAsset: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const asset = await mustGet(ctx, assetId(obj(readJson(req, MAX_BODY)).id));
  if (asset.status === 'ready') return ok({ asset } satisfies AssetWriteResponse);
  let size: number;
  try {
    size = await store(ctx).commitParts(fileOf(asset.id), partsOf(asset.bytes), asset.contentType);
  } catch (e) {
    throw new HttpError(409, `The upload isn't complete: ${(e as Error).message}`);
  }
  if (size !== asset.bytes) throw new HttpError(409, `The parts add up to ${size} bytes, not ${asset.bytes}; send them again`);
  const next: Asset = { ...asset, status: 'ready', updatedAt: ctx.now().toISOString() };
  await ctx.store.putAsset(next);
  return ok({ asset: next } satisfies AssetWriteResponse);
};

/** POST /api/v1/assets/update {id, name?, category?, project?, tags?, notes?, duration?} */
export const updateAsset: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const b = obj(readJson(req, MAX_BODY));
  const asset = await mustGet(ctx, assetId(b.id));
  const name = text(b, 'name', ASSET_LIMITS.nameLength);
  if (name === '') throw new HttpError(400, "name can't be empty");
  const cat = text(b, 'category', ASSET_LIMITS.categoryLength);
  const p = project(b);
  const t = tags(b);
  const notes = text(b, 'notes', ASSET_LIMITS.notesLength);
  const seconds = duration(b);
  const next: Asset = {
    ...asset,
    ...(name !== undefined ? { name } : {}),
    ...(cat !== undefined ? { category: await category(ctx, cat, asset.category) } : {}),
    ...(p !== undefined ? { project: p } : {}),
    ...(t !== undefined ? { tags: t } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(seconds !== undefined ? { duration: seconds } : {}),
    updatedAt: ctx.now().toISOString(),
  };
  await ctx.store.putAsset(next);
  return ok({ asset: next } satisfies AssetWriteResponse);
};

/** POST /api/v1/assets/delete {id}: the asset and its file. */
export const deleteAsset: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const id = assetId(obj(readJson(req, MAX_BODY)).id);
  await mustGet(ctx, id);
  await store(ctx).delete(fileOf(id));
  await ctx.store.deleteAsset(id);
  return ok({ ok: true });
};

/**
 * POST /api/v1/assets/from-feedback {feedbackId, mediaId, category?, name?, project?}: keeps a
 * feedback request's file (a recorded clip, a screenshot) as an asset, so it outlives the request.
 */
export const assetFromFeedback: Handler = async (req, ctx) => {
  const by = await writer(req, ctx);
  const b = obj(readJson(req, MAX_BODY));
  const feedbackId = text(b, 'feedbackId', 80);
  const mediaId = text(b, 'mediaId', 80);
  if (!feedbackId || !mediaId) throw new HttpError(400, 'feedbackId and mediaId are required');
  const f: Feedback | null = await ctx.store.getFeedback(feedbackId);
  const m = f && [...f.media, ...(f.answerMedia ?? [])].find((x) => x.id === mediaId);
  if (!f || !m) throw new HttpError(404, 'No such feedback file');
  const kept = (await ctx.store.listAssets()).find((a) => a.source.type === 'feedback' && a.source.mediaId === mediaId);
  if (kept) return ok({ asset: kept } satisfies AssetWriteResponse);
  if (!ctx.media) throw new HttpError(503, "Feedback files aren't set up here");
  const file = await ctx.media.get(`${f.id}/${m.id}`);
  if (!file) throw new HttpError(404, 'The file is gone: it may have aged out');
  await roomForOne(ctx);
  const kind = assetKind(m.contentType);
  const now = ctx.now().toISOString();
  const caption = m.name ? f.captions?.[m.name] : undefined;
  const asset: Asset = {
    id: randomUUID(),
    project: project(b) ?? f.project ?? null,
    name: text(b, 'name', ASSET_LIMITS.nameLength) || caption?.slice(0, ASSET_LIMITS.nameLength) || m.name?.replace(/\.[A-Za-z0-9]+$/, '') || f.title.slice(0, ASSET_LIMITS.nameLength),
    fileName: m.name ?? `${m.kind}-${m.id.slice(0, 8)}`,
    kind,
    contentType: m.contentType,
    bytes: file.size,
    category: await category(ctx, text(b, 'category', ASSET_LIMITS.categoryLength), defaultAssetCategory(kind)),
    tags: [],
    notes: '',
    source: { type: 'feedback', feedbackId: f.id, mediaId: m.id, title: f.title },
    status: 'ready',
    by,
    createdAt: now,
    updatedAt: now,
  };
  await store(ctx).put(fileOf(asset.id), file.bytes, asset.contentType);
  await ctx.store.putAsset(asset);
  return ok({ asset } satisfies AssetWriteResponse, 201);
};

/**
 * GET /api/v1/assets/file?id=&download=1: the file. From Azure storage the answer is a redirect to
 * a signed address there; off Azure it's served from here, a part at a time, with Range support.
 */
export const assetFile: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const q = query(req);
  const asset = await mustGet(ctx, assetId(q.get('id')));
  if (asset.status !== 'ready') throw new HttpError(409, "That asset's upload hasn't finished");
  const download = q.get('download') === '1' || !assetInline(asset.contentType);
  const s = store(ctx);
  const url = s.readUrl(fileOf(asset.id), { contentType: asset.contentType, download: download ? asset.fileName : undefined, seconds: READ_SECONDS });
  if (url) return { status: 302, body: null, headers: { location: url, 'cache-control': 'private, max-age=1800' } };
  return serveLocal(req, s, asset, download);
};

async function serveLocal(req: Req, s: MediaStore, asset: Asset, download: boolean): Promise<Res> {
  const asked = parseRange(req.headers.get('range'), asset.bytes);
  const range = asked ? { start: asked.start, end: Math.min(asked.end, asked.start + SERVE_CHUNK - 1) } : asset.bytes > SERVE_CHUNK ? null : undefined;
  if (range === null && !download) {
    // A big file asked for whole, to show: answer its start, as a part, so players page through it.
    return serveLocal({ ...req, headers: new Headers({ range: 'bytes=0-' }) }, s, asset, download);
  }
  const file = await s.get(fileOf(asset.id), range ?? undefined);
  if (!file) throw new HttpError(404, 'The file is gone');
  const headers: Record<string, string> = {
    'content-type': asset.contentType,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=86400, immutable',
    'content-security-policy': "default-src 'none'; sandbox",
    'content-disposition': download ? `attachment; filename*=UTF-8''${encodeURIComponent(asset.fileName)}` : 'inline',
    'x-content-type-options': 'nosniff',
  };
  if (range) headers['content-range'] = `bytes ${range.start}-${range.start + file.bytes.length - 1}/${file.size}`;
  return { status: range ? 206 : 200, body: null, bytes: file.bytes, headers };
}

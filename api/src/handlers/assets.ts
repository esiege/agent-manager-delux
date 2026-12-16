// The Assets tab (shared/src/assets.ts): music, sound effects, pictures and videos for a game
// project. The owner and agents (with a machine key) list, add and download them. Files go up in
// parts, so a long video fits under the hosting's request cap and time limit. Each file is in the
// manager's own storage or in Google Drive (assetStorage.ts): new ones go where Settings says, and
// POST /assets/move carries one across, a part at a time. From the manager's Azure storage a file
// comes down straight from there through a short-lived signed address, so it streams and seeks
// without passing through here; from Drive (or a folder off Azure) it's served from here, a part at a time.

import { randomUUID } from 'node:crypto';
import {
  ASSET_LIMITS,
  ASSET_SHARED_FOLDER,
  assetInline,
  assetKind,
  cleanCategory,
  defaultAssetCategory,
  type Asset,
  type AssetFolder,
  type AssetFolderResponse,
  type AssetProjectResponse,
  type AssetMoveResponse,
  type AssetsResponse,
  type AssetStorage,
  type AssetWriteResponse,
  type Feedback,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, query, readJson, type Ctx, type Handler, type Req, type Res } from '../http';
import { BlobMediaStore, type MediaFile, type MediaRange, type MediaStore } from '../store/media';
import type { AssetStorageRecord } from '../store/types';
import { assetProjects, categoryFolder, driveFor, driveSummary, loadStorage, mustDrive, projectFolder, sameProject, storageOf, syncDrive, withDrive } from './assetStorage';
import { fileName as cleanFileName, parseRange } from './feedback';

const MAX_BODY = 16 * 1024;
const ID = /^[0-9a-f-]{36}$/;
/** How long a signed address to a file works. */
const READ_SECONDS = 2 * 3600;
/** Served through the API: at most this much per answer, so a big video never sits in memory whole. */
const SERVE_CHUNK = 8 * 1024 * 1024;
/** Opened in a tab (a picture, a short clip), a file up to this size comes in one answer. */
const WHOLE_BYTES = 32 * 1024 * 1024;

/** An asset as stored: with the Drive upload session its parts go to, which never leaves the API. */
type Stored = Asset & { driveSession?: string };

function out(a: Stored): Asset {
  const { driveSession: _session, ...rest } = a;
  return rest;
}

function manager(ctx: Ctx): MediaStore {
  if (!ctx.assetMedia) throw new HttpError(503, "The manager's asset storage isn't set up here (no BLOB_ACCOUNT); use Google Drive in Settings");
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

async function mustGet(ctx: Ctx, id: string): Promise<Stored> {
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

const fold = (s: string) => s.trim().toLowerCase();
const folderKey = (project: string | null, name: string) => `${fold(project ?? '')}/${fold(name)}`;

/** Every folder (category) in every project: the ones files are in, and the empty ones kept; A to Z. */
async function allFolders(ctx: Ctx, rec?: AssetStorageRecord): Promise<AssetFolder[]> {
  const kept = (rec ?? (await loadStorage(ctx))).projectFolders ?? [];
  const used = (await ctx.store.listAssets()).map((a) => ({ project: a.project, name: a.category }));
  const out = new Map<string, AssetFolder>();
  for (const f of [...used, ...kept]) if (!out.has(folderKey(f.project, f.name))) out.set(folderKey(f.project, f.name), f);
  return [...out.values()].sort((a, b) => (a.project ?? '').localeCompare(b.project ?? '') || a.name.localeCompare(b.name));
}

/** The project as the manager spells it (the Tasks tab's, or one already in use); null stays Shared. */
async function projectName(ctx: Ctx, rec: AssetStorageRecord, value: string | null): Promise<string | null> {
  if (!value) return null;
  return (await assetProjects(ctx, rec)).find((p) => sameProject(p, value)) ?? value;
}

/** The category as written, or the spelling of one already in that project that differs only in case. */
async function category(ctx: Ctx, project: string | null, value: string | undefined, fallback: string): Promise<string> {
  const clean = cleanCategory(value ?? '') || fallback;
  return (await allFolders(ctx)).find((f) => sameProject(f.project, project) && fold(f.name) === fold(clean))?.name ?? clean;
}

async function roomForOne(ctx: Ctx) {
  if ((await ctx.store.listAssets()).length >= ASSET_LIMITS.count) throw new HttpError(409, `The manager holds at most ${ASSET_LIMITS.count} assets; delete some first`);
}

/** Where new files go now: Drive when Settings says so, else the manager's storage (which must be there). */
function target(ctx: Ctx, rec: AssetStorageRecord): AssetStorage {
  if (rec.use === 'drive') {
    mustDrive(rec);
    return 'drive';
  }
  manager(ctx);
  return 'manager';
}

/** Starts a Drive upload of the asset's file into its category's folder. */
async function driveSession(ctx: Ctx, rec: AssetStorageRecord, a: Asset): Promise<string> {
  const drive = mustDrive(rec);
  return withDrive(ctx, async () => drive.client.startUpload(a.fileName, a.contentType, a.bytes, await categoryFolder(drive, a.project, a.category)));
}

/** Reads a range of the asset's file from wherever it is. */
async function read(ctx: Ctx, rec: AssetStorageRecord, a: Asset, range?: MediaRange): Promise<MediaFile | null> {
  if (storageOf(a) === 'drive') {
    const drive = mustDrive(rec);
    return withDrive(ctx, () => drive.client.get(a.driveFileId!, range));
  }
  return manager(ctx).get(fileOf(a.id), range);
}

/** Removes the asset's file from wherever it is: Drive files go to Drive's trash. */
async function removeFile(ctx: Ctx, rec: AssetStorageRecord, a: Asset): Promise<void> {
  if (storageOf(a) === 'drive') {
    const drive = driveFor(rec);
    // Not connected: the file stays in Drive, and comes back if Drive is connected again.
    if (drive && a.driveFileId) await withDrive(ctx, () => drive.client.trash(a.driveFileId!));
    return;
  }
  if (ctx.assetMedia) await ctx.assetMedia.delete(fileOf(a.id));
}

/** GET /api/v1/assets: every asset, for the owner or a machine key; the Drive folder is read first (once a minute). */
export const listAssets: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const rec = await loadStorage(ctx);
  await syncDrive(ctx, rec, false);
  const assets = ((await ctx.store.listAssets()) as Stored[]).map(out).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const res: AssetsResponse = {
    now: ctx.now().toISOString(),
    assets,
    storage: rec.use === 'drive' && driveFor(rec) ? 'drive' : !ctx.assetMedia ? null : ctx.assetMedia instanceof BlobMediaStore ? 'azure' : 'folder',
    drive: driveSummary(rec),
    folders: await allFolders(ctx, rec),
    projects: await assetProjects(ctx, rec),
  };
  return ok(res);
};

/** POST /api/v1/assets/project {name}: makes a project on the Assets tab (in Drive, its folder). */
export const assetProject: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const b = obj(readJson(req, MAX_BODY));
  const asked = (text(b, 'name', ASSET_LIMITS.projectLength) ?? '').replace(/\s+/g, ' ');
  if (!asked) throw new HttpError(400, 'Name the project');
  if (fold(asked) === fold(ASSET_SHARED_FOLDER)) throw new HttpError(400, `"${ASSET_SHARED_FOLDER}" is for files of no project: pick another name`);
  const rec = await loadStorage(ctx);
  const name = (await projectName(ctx, rec, asked))!;
  rec.projects = [...(rec.projects ?? []).filter((p) => !sameProject(p, name)), name].sort((x, y) => x.localeCompare(y)).slice(0, 200);
  const drive = driveFor(rec);
  if (drive) await withDrive(ctx, () => projectFolder(drive, name));
  await ctx.store.putAssetStorage(rec);
  return ok({ projects: await assetProjects(ctx, rec), name } satisfies AssetProjectResponse);
};

/**
 * POST /api/v1/assets/folder {project?, name, renameTo?, remove?}: in a project (null: Shared), makes
 * a folder (kept while empty; in Drive, a folder in the project's), renames one with its files, or
 * deletes an empty one.
 */
export const assetFolder: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const b = obj(readJson(req, MAX_BODY));
  const asked = cleanCategory(text(b, 'name', ASSET_LIMITS.categoryLength) ?? '');
  if (!asked) throw new HttpError(400, 'Name the folder');
  const rec = await loadStorage(ctx);
  const proj = await projectName(ctx, rec, project(b) ?? null);
  const inProject = (await allFolders(ctx, rec)).filter((f) => sameProject(f.project, proj)).map((f) => f.name);
  const existing = inProject.find((f) => fold(f) === fold(asked));
  const drive = driveFor(rec);
  const others = (rec.projectFolders ?? []).filter((f) => !(sameProject(f.project, proj) && existing && fold(f.name) === fold(existing)));
  const keep = async (list: AssetFolder[]) => {
    rec.projectFolders = list.slice(0, 2000);
    await ctx.store.putAssetStorage(rec);
  };
  const filesIn = async (name: string) => ((await ctx.store.listAssets()) as Stored[]).filter((a) => sameProject(a.project, proj) && a.category === name);
  const reply = async (name: string | null) => ok({ folders: await allFolders(ctx, rec), name } satisfies AssetFolderResponse);

  if (b.remove === true) {
    if (!existing) throw new HttpError(404, 'No such folder');
    if ((await filesIn(existing)).length) throw new HttpError(409, 'Move or delete its files first: only an empty folder can be deleted');
    if (drive) {
      await withDrive(ctx, async () => {
        const id = await drive.client.findFolder(existing, await projectFolder(drive, proj));
        if (id && (await drive.client.isEmpty(id))) await drive.client.trash(id);
      });
    }
    await keep(others);
    return reply(null);
  }

  if (typeof b.renameTo === 'string') {
    if (!existing) throw new HttpError(404, 'No such folder');
    const to = cleanCategory(b.renameTo);
    if (!to) throw new HttpError(400, 'Name the folder');
    // Into a folder that's already there (other than by case): the two become one.
    const target = inProject.find((f) => fold(f) === fold(to) && fold(f) !== fold(existing)) ?? to;
    const stamp = ctx.now().toISOString();
    for (const a of await filesIn(existing)) {
      if (drive && storageOf(a) === 'drive' && a.driveFileId) {
        await withDrive(ctx, async () => drive.client.moveTo(a.driveFileId!, await categoryFolder(drive, proj, target)));
      }
      await ctx.store.putAsset({ ...a, category: target, updatedAt: stamp });
    }
    if (drive) {
      await withDrive(ctx, async () => {
        await categoryFolder(drive, proj, target);
        const old = await drive.client.findFolder(existing, await projectFolder(drive, proj));
        if (old && existing !== target && (await drive.client.isEmpty(old))) await drive.client.trash(old);
      });
    }
    await keep([...others, { project: proj, name: target }]);
    return reply(target);
  }

  const name = existing ?? asked;
  if (!existing && (rec.projectFolders ?? []).length >= 2000) throw new HttpError(409, 'That is too many folders');
  if (drive) await withDrive(ctx, async () => categoryFolder(drive, proj, name));
  await keep([...others, { project: proj, name }]);
  return reply(name);
};
/**
 * POST /api/v1/assets {fileName, contentType, bytes, name?, category?, project?, tags?, notes?, duration?}:
 * starts an upload. Send the file in parts of ASSET_LIMITS.partBytes to /assets/part, in order, then /assets/done.
 */
export const createAsset: Handler = async (req, ctx) => {
  const by = await writer(req, ctx);
  const rec = await loadStorage(ctx);
  const storage = target(ctx, rec);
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
  const proj = await projectName(ctx, await loadStorage(ctx), project(b) ?? null);
  const asset: Stored = {
    id: randomUUID(),
    project: proj,
    name: text(b, 'name', ASSET_LIMITS.nameLength) || fileName.replace(/\.[A-Za-z0-9]+$/, ''),
    fileName,
    kind,
    contentType,
    bytes,
    category: await category(ctx, proj, text(b, 'category', ASSET_LIMITS.categoryLength), defaultAssetCategory(kind, seconds)),
    tags: tags(b) ?? [],
    notes: text(b, 'notes', ASSET_LIMITS.notesLength) ?? '',
    source: { type: 'upload' },
    status: 'uploading',
    ...(seconds !== undefined ? { duration: seconds } : {}),
    storage,
    by,
    createdAt: now,
    updatedAt: now,
  };
  if (storage === 'drive') asset.driveSession = await driveSession(ctx, rec, asset);
  await ctx.store.putAsset(asset);
  const res: AssetWriteResponse & { parts: number; partBytes: number } = { asset: out(asset), parts: partsOf(bytes), partBytes: ASSET_LIMITS.partBytes };
  return ok(res, 201);
};

/** POST /api/v1/assets/part?id=&part=<0, 1, 2...>: one part of the file, as the body. Parts go in order. */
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
  if (storageOf(asset) === 'drive') {
    if (!asset.driveSession) throw new HttpError(409, 'That upload has no Drive session; start it again');
    const drive = mustDrive(await loadStorage(ctx));
    const fileId = await withDrive(ctx, () => drive.client.putChunk(asset.driveSession!, index * ASSET_LIMITS.partBytes, bytes, asset.bytes));
    if (fileId) await ctx.store.putAsset({ ...asset, driveFileId: fileId });
  } else {
    await manager(ctx).putPart(fileOf(asset.id), index, bytes);
  }
  return ok({ ok: true, part: index, parts });
};

/** POST /api/v1/assets/done {id}: every part is there; the asset shows. */
export const finishAsset: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const asset = await mustGet(ctx, assetId(obj(readJson(req, MAX_BODY)).id));
  if (asset.status === 'ready') return ok({ asset: out(asset) } satisfies AssetWriteResponse);
  if (storageOf(asset) === 'drive') {
    if (!asset.driveFileId) throw new HttpError(409, "The upload isn't complete: Google Drive hasn't had the last part");
  } else {
    let size: number;
    try {
      size = await manager(ctx).commitParts(fileOf(asset.id), partsOf(asset.bytes), asset.contentType);
    } catch (e) {
      throw new HttpError(409, `The upload isn't complete: ${(e as Error).message}`);
    }
    if (size !== asset.bytes) throw new HttpError(409, `The parts add up to ${size} bytes, not ${asset.bytes}; send them again`);
  }
  const next: Stored = { ...out(asset), status: 'ready', updatedAt: ctx.now().toISOString() };
  await ctx.store.putAsset(next);
  return ok({ asset: out(next) } satisfies AssetWriteResponse);
};

/** POST /api/v1/assets/update {id, name?, category?, project?, tags?, notes?, duration?}: a new category moves a Drive file to its folder. */
export const updateAsset: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const b = obj(readJson(req, MAX_BODY));
  const asset = await mustGet(ctx, assetId(b.id));
  const name = text(b, 'name', ASSET_LIMITS.nameLength);
  if (name === '') throw new HttpError(400, "name can't be empty");
  const cat = text(b, 'category', ASSET_LIMITS.categoryLength);
  const rec = await loadStorage(ctx);
  const asked = project(b);
  const p = asked === undefined ? undefined : await projectName(ctx, rec, asked);
  const proj = p === undefined ? asset.project : p;
  const t = tags(b);
  const notes = text(b, 'notes', ASSET_LIMITS.notesLength);
  const seconds = duration(b);
  const next: Stored = {
    ...asset,
    ...(name !== undefined ? { name } : {}),
    ...(cat !== undefined || p !== undefined ? { category: await category(ctx, proj, cat ?? asset.category, asset.category) } : {}),
    ...(p !== undefined ? { project: p } : {}),
    ...(t !== undefined ? { tags: t } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(seconds !== undefined ? { duration: seconds } : {}),
    updatedAt: ctx.now().toISOString(),
  };
  const moved = next.category !== asset.category || !sameProject(next.project, asset.project);
  const drive = storageOf(asset) === 'drive' && asset.driveFileId && moved ? driveFor(rec) : null;
  if (drive) await withDrive(ctx, async () => drive.client.moveTo(asset.driveFileId!, await categoryFolder(drive, next.project, next.category)));
  await ctx.store.putAsset(next);
  return ok({ asset: out(next) } satisfies AssetWriteResponse);
};

/** POST /api/v1/assets/delete {id}: the asset and its file (a Drive file goes to Drive's trash). */
export const deleteAsset: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const id = assetId(obj(readJson(req, MAX_BODY)).id);
  const asset = await mustGet(ctx, id);
  await removeFile(ctx, await loadStorage(ctx), asset);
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
  if (kept) return ok({ asset: out(kept) } satisfies AssetWriteResponse);
  if (!ctx.media) throw new HttpError(503, "Feedback files aren't set up here");
  const rec = await loadStorage(ctx);
  const storage = target(ctx, rec);
  const file = await ctx.media.get(`${f.id}/${m.id}`);
  if (!file) throw new HttpError(404, 'The file is gone: it may have aged out');
  await roomForOne(ctx);
  const kind = assetKind(m.contentType);
  const now = ctx.now().toISOString();
  const caption = m.name ? f.captions?.[m.name] : undefined;
  const proj = await projectName(ctx, rec, project(b) ?? f.project ?? null);
  const asset: Stored = {
    id: randomUUID(),
    project: proj,
    name: text(b, 'name', ASSET_LIMITS.nameLength) || caption?.slice(0, ASSET_LIMITS.nameLength) || m.name?.replace(/\.[A-Za-z0-9]+$/, '') || f.title.slice(0, ASSET_LIMITS.nameLength),
    fileName: m.name ?? `${m.kind}-${m.id.slice(0, 8)}`,
    kind,
    contentType: m.contentType,
    bytes: file.size,
    category: await category(ctx, proj, text(b, 'category', ASSET_LIMITS.categoryLength), defaultAssetCategory(kind)),
    tags: [],
    notes: '',
    source: { type: 'feedback', feedbackId: f.id, mediaId: m.id, title: f.title },
    status: 'ready',
    storage,
    by,
    createdAt: now,
    updatedAt: now,
  };
  if (storage === 'drive') {
    // Feedback files are at most 25 MB: one part.
    const session = await driveSession(ctx, rec, asset);
    const drive = mustDrive(rec);
    const fileId = await withDrive(ctx, () => drive.client.putChunk(session, 0, file.bytes, file.size));
    if (!fileId) throw new HttpError(502, 'Google Drive didn\'t finish the upload');
    asset.driveFileId = fileId;
  } else {
    await manager(ctx).put(fileOf(asset.id), file.bytes, asset.contentType);
  }
  await ctx.store.putAsset(asset);
  return ok({ asset: out(asset) } satisfies AssetWriteResponse, 201);
};

/**
 * POST /api/v1/assets/move {id}: carries one part of the asset's file to the storage Settings
 * picks (manager or Drive). Call it again until `done`; the old copy goes once the new one is whole.
 */
export const moveAsset: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const asset = await mustGet(ctx, assetId(obj(readJson(req, MAX_BODY)).id));
  if (asset.status !== 'ready') throw new HttpError(409, "That asset's upload hasn't finished");
  const rec = await loadStorage(ctx);
  const to = target(ctx, rec);
  const from = storageOf(asset);
  if (from === to) {
    const settled: Stored = { ...out(asset), moving: undefined };
    if (asset.moving) await ctx.store.putAsset(settled);
    return ok({ asset: out(settled), done: true } satisfies AssetMoveResponse);
  }
  // A move toward the other storage (Settings changed mid-way), or a Drive session lost: start over.
  let sent = asset.moving?.to === to ? asset.moving.sent : 0;
  if (to === 'drive' && !asset.driveSession) sent = 0;
  const end = Math.min(asset.bytes, sent + ASSET_LIMITS.partBytes);
  const chunk = await read(ctx, rec, asset, { start: sent, end: end - 1 });
  if (!chunk) throw new HttpError(404, "The file is gone from where it was kept; delete the asset");
  if (chunk.bytes.length !== end - sent) throw new HttpError(502, `Read ${chunk.bytes.length} bytes of the file, not ${end - sent}; try again`);
  let next: Stored;
  if (to === 'drive') {
    const session = sent === 0 ? await driveSession(ctx, rec, asset) : asset.driveSession!;
    const drive = mustDrive(rec);
    const fileId = await withDrive(ctx, () => drive.client.putChunk(session, sent, chunk.bytes, asset.bytes));
    if (fileId) {
      await removeFile(ctx, rec, asset);
      next = { ...out(asset), storage: 'drive', driveFileId: fileId, moving: undefined };
    } else {
      next = { ...asset, driveSession: session, moving: { to, sent: end } };
    }
  } else {
    const store = manager(ctx);
    await store.putPart(fileOf(asset.id), sent / ASSET_LIMITS.partBytes, chunk.bytes);
    if (end === asset.bytes) {
      const size = await store.commitParts(fileOf(asset.id), partsOf(asset.bytes), asset.contentType);
      if (size !== asset.bytes) throw new HttpError(502, `The moved file is ${size} bytes, not ${asset.bytes}; move it again`);
      await removeFile(ctx, rec, asset);
      next = { ...out(asset), storage: 'manager', driveFileId: undefined, moving: undefined };
    } else {
      next = { ...out(asset), moving: { to, sent: end } };
    }
  }
  next.updatedAt = ctx.now().toISOString();
  await ctx.store.putAsset(next);
  return ok({ asset: out(next), done: !next.moving } satisfies AssetMoveResponse);
};

/**
 * GET /api/v1/assets/file?id=&download=1: the file. For a picture or player in a page, or an agent,
 * a file in Azure storage is a redirect to a signed address there. Otherwise it's served from here,
 * a part at a time, with Range support; a big Drive file downloaded in the browser goes to Drive's own download.
 */
export const assetFile: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const q = query(req);
  const asset = await mustGet(ctx, assetId(q.get('id')));
  if (asset.status !== 'ready') throw new HttpError(409, "That asset's upload hasn't finished");
  const download = q.get('download') === '1' || !assetInline(asset.contentType);
  const rec = await loadStorage(ctx);
  // Chrome calls a tab opened at a signed storage address a dangerous site. So only pictures and
  // players in a page, and agents (no browser), go to Azure storage; a tab or a fetch is served here.
  const dest = req.headers.get('sec-fetch-dest');
  const embedded = dest === 'image' || dest === 'video' || dest === 'audio' || dest === 'track';
  const browser = Boolean(req.headers.get('sec-fetch-mode'));
  // A copied link (link=1) opened in a browser is never sent to storage, whatever it asks for.
  const linked = q.get('link') === '1' && browser;
  const signed =
    storageOf(asset) === 'manager' ? manager(ctx).readUrl(fileOf(asset.id), { contentType: asset.contentType, download: download ? asset.fileName : undefined, seconds: READ_SECONDS }) : null;
  // Not kept by the browser: a kept redirect from a picture would send the same link, opened in a
  // tab later, to the storage address that Chrome calls a dangerous site.
  if (signed && !linked && (embedded || !browser)) {
    return { status: 302, body: null, headers: { location: signed, 'cache-control': 'no-store', vary: 'sec-fetch-dest, sec-fetch-mode' } };
  }
  const asked = Boolean(req.headers.get('range'));
  if (storageOf(asset) === 'drive' && download && !asked && browser && asset.bytes > SERVE_CHUNK) {
    return { status: 302, body: null, headers: { location: `https://drive.google.com/uc?${new URLSearchParams({ export: 'download', id: asset.driveFileId! }).toString()}` } };
  }
  // In a tab, a file up to WHOLE_BYTES comes whole; off Azure (no signed address), so does a browser download.
  const whole = browser && !asked && (asset.bytes <= WHOLE_BYTES || (download && storageOf(asset) === 'manager' && !signed));
  return serve(req, (range) => read(ctx, rec, asset, range), asset, download, whole);
};

async function serve(req: Req, get: (range?: MediaRange) => Promise<MediaFile | null>, asset: Asset, download: boolean, whole: boolean): Promise<Res> {
  const asked = parseRange(req.headers.get('range'), asset.bytes);
  // A big file asked for whole comes as its first part: players and agentctl ask for the rest.
  const range = asked
    ? { start: asked.start, end: Math.min(asked.end, asked.start + SERVE_CHUNK - 1) }
    : asset.bytes > SERVE_CHUNK && !whole
      ? { start: 0, end: SERVE_CHUNK - 1 }
      : undefined;
  const file = await get(range);
  if (!file) throw new HttpError(404, 'The file is gone');
  const headers: Record<string, string> = {
    'content-type': asset.contentType,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=86400, immutable',
    vary: 'sec-fetch-dest, sec-fetch-mode',
    'content-security-policy': "default-src 'none'; sandbox",
    'content-disposition': download ? `attachment; filename*=UTF-8''${encodeURIComponent(asset.fileName)}` : 'inline',
    'x-content-type-options': 'nosniff',
  };
  if (range) headers['content-range'] = `bytes ${range.start}-${range.start + file.bytes.length - 1}/${file.size}`;
  return { status: range ? 206 : 200, body: null, bytes: file.bytes, headers };
}

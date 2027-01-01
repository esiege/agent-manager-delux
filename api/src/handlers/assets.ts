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
  ASSET_VERSIONS_FOLDER,
  ASSET_VERSIONS_KEPT,
  assetDownloadName,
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
  type AssetVersion,
  type AssetWriteResponse,
  type Feedback,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, query, readJson, type Ctx, type Handler, type Req, type Res } from '../http';
import { BlobMediaStore, type MediaFile, type MediaRange, type MediaStore } from '../store/media';
import type { AssetStorageRecord } from '../store/types';
import {
  assetProjects,
  categoryFolder,
  driveFor,
  driveSummary,
  loadStorage,
  mustDrive,
  projectFolder,
  sameProject,
  storageOf,
  syncDrive,
  withDrive,
  type ConnectedDrive,
} from './assetStorage';
import { fileName as cleanFileName, parseRange } from './feedback';

const MAX_BODY = 16 * 1024;
const ID = /^[0-9a-f-]{36}$/;
/** How long a signed address to a file works. */
const READ_SECONDS = 2 * 3600;
/** Served through the API: at most this much per answer, so a big video never sits in memory whole. */
const SERVE_CHUNK = 8 * 1024 * 1024;
/** Opened in a tab (a picture, a short clip), a file up to this size comes in one answer. */
const WHOLE_BYTES = 32 * 1024 * 1024;

/**
 * An asset as stored: with the Drive upload session its parts go to, and where its current file is
 * in the manager's storage (left out: `<id>/file`), and its YouTube upload session, which never leave the API.
 */
export type Stored = Asset & { driveSession?: string; fileKey?: string; youtubeSession?: string };

export function out(a: Stored): Asset {
  const { driveSession: _session, fileKey: _key, youtubeSession: _youtube, ...rest } = a;
  return rest.history ? { ...rest, history: rest.history.map(({ fileKey: _k, ...v }) => v) } : rest;
}

/** The asset to store again without its Drive upload session (where its files are stays). */
function settled(a: Stored): Stored {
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

export function assetId(value: unknown): string {
  if (typeof value !== 'string' || !ID.test(value)) throw new HttpError(400, 'id must be an asset id');
  return value;
}

export async function mustGet(ctx: Ctx, id: string): Promise<Stored> {
  const found = await ctx.store.getAsset(id);
  if (!found) throw new HttpError(404, `No asset with id ${id}`);
  return found;
}

export function obj(body: unknown): Record<string, unknown> {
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

/** Where one file is: an asset's current file, or one of its earlier versions. */
interface FileAt {
  storage: AssetStorage;
  driveFileId?: string;
  /** In the manager's storage. */
  key: string;
}

/** The asset's current file: in the manager's storage at `fileKey`, or (from before versions) at `<id>/file`. */
const currentFile = (a: Stored): FileAt => ({ storage: storageOf(a), driveFileId: a.driveFileId, key: a.fileKey ?? fileOf(a.id) });
const versionFile = (v: AssetVersion): FileAt => ({ storage: v.storage, driveFileId: v.driveFileId, key: v.fileKey ?? '' });

/** Reads a range of a file from wherever it is. */
async function read(ctx: Ctx, rec: AssetStorageRecord, f: FileAt, range?: MediaRange): Promise<MediaFile | null> {
  if (f.storage === 'drive') {
    const drive = mustDrive(rec);
    return withDrive(ctx, () => drive.client.get(f.driveFileId!, range));
  }
  return manager(ctx).get(f.key, range);
}

/** Bytes of one version of the asset's file, wherever that version is now; null when it's gone. */
export async function readVersion(ctx: Ctx, rec: AssetStorageRecord, a: Stored, version: number, range: MediaRange): Promise<MediaFile | null> {
  if (version === (a.version ?? 1)) return read(ctx, rec, currentFile(a), range);
  const older = a.history?.find((v) => v.version === version);
  return older ? read(ctx, rec, versionFile(older), range) : null;
}

/** Removes a file from wherever it is: Drive files go to Drive's trash. */
async function removeFile(ctx: Ctx, rec: AssetStorageRecord, f: FileAt): Promise<void> {
  if (f.storage === 'drive') {
    const drive = driveFor(rec);
    // Not connected: the file stays in Drive, and comes back if Drive is connected again.
    if (drive && f.driveFileId) await withDrive(ctx, () => drive.client.trash(f.driveFileId!));
    return;
  }
  if (ctx.assetMedia && f.key) await ctx.assetMedia.delete(f.key);
}

/** "art.png", version 2: "art (v2).png", its name in Drive's Versions folder. */
const versionName = (fileName: string, version: number) => {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? `${fileName.slice(0, dot)} (v${version})${fileName.slice(dot)}` : `${fileName} (v${version})`;
};

/** The Versions folder inside an asset's folder in Drive. */
async function versionsFolder(drive: ConnectedDrive, project: string | null, category: string): Promise<string> {
  return drive.client.folder(ASSET_VERSIONS_FOLDER, await categoryFolder(drive, project, category));
}

/** The asset's current file as an earlier version, for its history. */
function asVersion(a: Stored): AssetVersion {
  const storage = storageOf(a);
  return {
    version: a.version ?? 1,
    fileName: a.fileName,
    contentType: a.contentType,
    bytes: a.bytes,
    ...(a.duration !== undefined ? { duration: a.duration } : {}),
    storage,
    ...(a.driveFileId ? { driveFileId: a.driveFileId } : {}),
    ...(storage === 'manager' ? { fileKey: a.fileKey ?? fileOf(a.id) } : {}),
    by: a.versionBy ?? a.by,
    createdAt: a.versionAt ?? a.createdAt,
  };
}

/** The asset with `v` as its current file. */
function withFile(a: Stored, v: AssetVersion): Stored {
  const { duration: _d, driveFileId: _f, fileKey: _k, driveSession: _s, moving: _m, ...rest } = a;
  return {
    ...rest,
    fileName: v.fileName,
    contentType: v.contentType,
    kind: assetKind(v.contentType),
    bytes: v.bytes,
    ...(v.duration !== undefined ? { duration: v.duration } : {}),
    storage: v.storage,
    ...(v.driveFileId ? { driveFileId: v.driveFileId } : {}),
    ...(v.fileKey ? { fileKey: v.fileKey } : {}),
    version: v.version,
    versionBy: v.by,
    versionAt: v.createdAt,
  };
}

/**
 * In Drive, puts the asset's current file in its folder (named as on the tab) and its earlier
 * versions in that folder's Versions folder, as "name (vN).ext". Not connected: left as they are.
 */
export async function placeInDrive(ctx: Ctx, rec: AssetStorageRecord, a: Stored): Promise<void> {
  const drive = driveFor(rec);
  const old = (a.history ?? []).filter((v) => v.storage === 'drive' && v.driveFileId);
  if (!drive || (!(storageOf(a) === 'drive' && a.driveFileId) && !old.length)) return;
  await withDrive(ctx, async () => {
    if (storageOf(a) === 'drive' && a.driveFileId) await drive.client.moveTo(a.driveFileId, await categoryFolder(drive, a.project, a.category), a.fileName);
    if (old.length) {
      const into = await versionsFolder(drive, a.project, a.category);
      for (const v of old) await drive.client.moveTo(v.driveFileId!, into, versionName(v.fileName, v.version));
    }
  });
}

/**
 * The upload `next` becomes the asset's new current file; the one it had goes to its history (the
 * oldest past ASSET_VERSIONS_KEPT goes for good). The asset keeps its id, so its links still work.
 */
async function replaceFile(ctx: Ctx, rec: AssetStorageRecord, target: Stored, next: Stored): Promise<Stored> {
  const history = [asVersion(target), ...(target.history ?? [])];
  for (const gone of history.splice(ASSET_VERSIONS_KEPT)) await removeFile(ctx, rec, versionFile(gone));
  const storage = storageOf(next);
  const now = ctx.now().toISOString();
  const merged: Stored = {
    ...withFile(target, {
      version: Math.max(...history.map((v) => v.version)) + 1,
      fileName: next.fileName,
      contentType: next.contentType,
      bytes: next.bytes,
      ...(next.duration !== undefined ? { duration: next.duration } : {}),
      storage,
      ...(next.driveFileId ? { driveFileId: next.driveFileId } : {}),
      ...(storage === 'manager' ? { fileKey: fileOf(next.id) } : {}),
      by: next.by,
      createdAt: now,
    }),
    history,
    updatedAt: now,
  };
  await placeInDrive(ctx, rec, merged);
  return merged;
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
      const next: Stored = { ...a, category: target, updatedAt: stamp };
      // In Drive, the file and its earlier versions go along.
      await placeInDrive(ctx, rec, next);
      await ctx.store.putAsset(next);
    }
    if (drive) {
      await withDrive(ctx, async () => {
        await categoryFolder(drive, proj, target);
        const old = await drive.client.findFolder(existing, await projectFolder(drive, proj));
        if (old && existing !== target) {
          // Its Versions folder, emptied by the move, goes first.
          const kept = await drive.client.findFolder(ASSET_VERSIONS_FOLDER, old);
          if (kept && (await drive.client.isEmpty(kept))) await drive.client.trash(kept);
          if (await drive.client.isEmpty(old)) await drive.client.trash(old);
        }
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
  const kind = assetKind(contentType);
  const seconds = duration(b);
  const now = ctx.now().toISOString();
  // A new version of an asset: the one named, or one with the same file name in the same project and folder.
  const asked = text(b, 'replaces', 40);
  let replaces: Stored | undefined;
  let proj: string | null;
  let cat: string;
  if (asked) {
    replaces = await mustGet(ctx, assetId(asked));
    if (replaces.status !== 'ready') throw new HttpError(409, "That asset's upload hasn't finished");
    proj = replaces.project;
    cat = replaces.category;
  } else {
    proj = await projectName(ctx, rec, project(b) ?? null);
    cat = await category(ctx, proj, text(b, 'category', ASSET_LIMITS.categoryLength), defaultAssetCategory(kind, seconds));
    replaces = ((await ctx.store.listAssets()) as Stored[]).find(
      (a) => a.status === 'ready' && sameProject(a.project, proj) && fold(a.category) === fold(cat) && fold(a.fileName) === fold(fileName),
    );
  }
  if (!replaces) await roomForOne(ctx);
  const asset: Stored = {
    id: randomUUID(),
    project: proj,
    name: replaces?.name ?? (text(b, 'name', ASSET_LIMITS.nameLength) || fileName.replace(/\.[A-Za-z0-9]+$/, '')),
    fileName,
    kind,
    contentType,
    bytes,
    category: cat,
    tags: tags(b) ?? [],
    notes: text(b, 'notes', ASSET_LIMITS.notesLength) ?? '',
    source: { type: 'upload' },
    status: 'uploading',
    ...(seconds !== undefined ? { duration: seconds } : {}),
    storage,
    by,
    createdAt: now,
    updatedAt: now,
    ...(replaces ? { replaces: replaces.id } : {}),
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
  const { replaces: id, ...rest } = settled(asset);
  const target = id ? ((await ctx.store.getAsset(id)) as Stored | null) : null;
  if (target?.status === 'ready') {
    // A new version: the asset it replaces takes this file, and keeps the one it had in its history.
    const merged = await replaceFile(ctx, await loadStorage(ctx), target, asset);
    await ctx.store.putAsset(merged);
    await ctx.store.deleteAsset(asset.id);
    return ok({ asset: out(merged) } satisfies AssetWriteResponse);
  }
  // A new asset (or the one it was to replace is gone meanwhile).
  const next: Stored = { ...rest, status: 'ready', updatedAt: ctx.now().toISOString() };
  await ctx.store.putAsset(next);
  return ok({ asset: out(next) } satisfies AssetWriteResponse);
};

/**
 * POST /api/v1/assets/version {id, version, restore?, remove?}: makes an earlier version the
 * current file again (the current one goes to the history), or deletes it for good.
 */
export const assetVersion: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const b = obj(readJson(req, MAX_BODY));
  const asset = await mustGet(ctx, assetId(b.id));
  const entry = (asset.history ?? []).find((v) => v.version === b.version);
  if (!entry) throw new HttpError(404, 'That asset has no such version');
  const rec = await loadStorage(ctx);
  const rest = (asset.history ?? []).filter((v) => v !== entry);
  const now = ctx.now().toISOString();
  let next: Stored;
  if (b.remove === true) {
    await removeFile(ctx, rec, versionFile(entry));
    next = { ...asset, history: rest, updatedAt: now };
  } else if (b.restore === true) {
    if (asset.moving) throw new HttpError(409, 'The file is moving to the other storage: restore once that is done');
    next = { ...withFile(asset, entry), history: [asVersion(asset), ...rest].sort((x, y) => y.version - x.version), updatedAt: now };
    await placeInDrive(ctx, rec, next);
  } else {
    throw new HttpError(400, 'Send restore: true or remove: true');
  }
  if (!next.history?.length) delete next.history;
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
  // In Drive, the file and its earlier versions go to the new folder.
  if (moved) await placeInDrive(ctx, rec, next);
  await ctx.store.putAsset(next);
  return ok({ asset: out(next) } satisfies AssetWriteResponse);
};

/** POST /api/v1/assets/delete {id}: the asset and its file (a Drive file goes to Drive's trash). */
export const deleteAsset: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const id = assetId(obj(readJson(req, MAX_BODY)).id);
  const asset = await mustGet(ctx, id);
  const rec = await loadStorage(ctx);
  // Its earlier versions go too.
  for (const f of [currentFile(asset), ...(asset.history ?? []).map(versionFile)]) await removeFile(ctx, rec, f);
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

/** The next of an asset's files that isn't in `to`: the current one, then its earlier versions. */
function nextToMove(a: Stored, to: AssetStorage): AssetVersion | null {
  const all = [asVersion(a), ...(a.history ?? [])];
  return all.find((v) => v.storage !== to) ?? null;
}

/** The asset with that version's file (its current one, or one in its history) at a new place. */
function placed(a: Stored, version: number, at: Pick<AssetVersion, 'storage' | 'driveFileId' | 'fileKey'>): Stored {
  if (version === (a.version ?? 1)) return { ...a, driveFileId: undefined, fileKey: undefined, ...at };
  return { ...a, history: a.history?.map((v) => (v.version === version ? { ...v, driveFileId: undefined, fileKey: undefined, ...at } : v)) };
}

/**
 * POST /api/v1/assets/move {id}: carries one part of the asset's file to the storage Settings picks
 * (manager or Drive), then of its earlier versions. Call it again until `done`. An old copy goes
 * only once the new one is whole and saved as the asset's file.
 */
export const moveAsset: Handler = async (req, ctx) => {
  await writer(req, ctx);
  const id = assetId(obj(readJson(req, MAX_BODY)).id);
  const asset = await mustGet(ctx, id);
  if (asset.status !== 'ready') throw new HttpError(409, "That asset's upload hasn't finished");
  const rec = await loadStorage(ctx);
  const to = target(ctx, rec);
  const file = nextToMove(asset, to);
  if (!file) {
    const still: Stored = { ...settled(asset), moving: undefined };
    if (asset.moving) await ctx.store.putAsset(still);
    return ok({ asset: out(still), done: true } satisfies AssetMoveResponse);
  }
  const current = file.version === (asset.version ?? 1);
  const mark = (sent: number) => ({ to, sent, ...(current ? {} : { version: file.version }) });
  // A move of another file or toward the other storage (Settings changed mid-way), or a Drive session lost: start over.
  let sent = asset.moving?.to === to && asset.moving.version === (current ? undefined : file.version) ? asset.moving.sent : 0;
  if (to === 'drive' && !asset.driveSession) sent = 0;
  const end = Math.min(file.bytes, sent + ASSET_LIMITS.partBytes);
  const chunk = await read(ctx, rec, versionFile(file), { start: sent, end: end - 1 });
  if (!chunk) throw new HttpError(404, current ? 'The file is gone from where it was kept; delete the asset' : `Version ${file.version}'s file is gone from where it was kept; delete that version`);
  if (chunk.bytes.length !== end - sent) throw new HttpError(502, `Read ${chunk.bytes.length} bytes of the file, not ${end - sent}; try again`);

  /** The asset as it is now: the person may have edited, replaced or deleted it while the part went over. */
  const latest = async (): Promise<Stored | null> => {
    const now = await ctx.store.getAsset(id);
    const still = now && [asVersion(now), ...((now as Stored).history ?? [])].find((v) => v.version === file.version);
    return still && still.storage === file.storage && still.driveFileId === file.driveFileId && still.fileKey === file.fileKey ? now : null;
  };
  const save = async (next: Stored) => {
    next.updatedAt = ctx.now().toISOString();
    await ctx.store.putAsset(next);
    return ok({ asset: out(next), done: !next.moving && !nextToMove(next, to) } satisfies AssetMoveResponse);
  };
  const CHANGED = 'The asset changed while its file was moving; move it again';

  if (to === 'manager') {
    const store = manager(ctx);
    // Its own place per version, so it never lands on another version's file.
    const key = `${id}/v${file.version}`;
    await store.putPart(key, sent / ASSET_LIMITS.partBytes, chunk.bytes);
    const now = await latest();
    if (!now) throw new HttpError(409, CHANGED);
    if (end < file.bytes) return save({ ...settled(now), moving: mark(end) });
    const size = await store.commitParts(key, partsOf(file.bytes), file.contentType);
    if (size !== file.bytes) throw new HttpError(502, `The moved file is ${size} bytes, not ${file.bytes}; move it again`);
    // Out of the Drive folder before it's saved as here, or a read of the folder would take it for a new file.
    await removeFile(ctx, rec, versionFile(file));
    return save({ ...placed(settled(now), file.version, { storage: 'manager', fileKey: key }), moving: undefined });
  }

  const drive = mustDrive(rec);
  let session = asset.driveSession;
  if (sent === 0) {
    session = await withDrive(ctx, async () =>
      current
        ? drive.client.startUpload(file.fileName, file.contentType, file.bytes, await categoryFolder(drive, asset.project, asset.category))
        : drive.client.startUpload(versionName(file.fileName, file.version), file.contentType, file.bytes, await versionsFolder(drive, asset.project, asset.category)),
    );
    // Marked before the file can show in Drive, so a read of the folder knows whose it is.
    const now = await latest();
    if (!now) throw new HttpError(409, CHANGED);
    await ctx.store.putAsset({ ...now, driveSession: session, moving: mark(0) } as Stored);
  }
  let fileId: string | null;
  try {
    fileId = await withDrive(ctx, () => drive.client.putChunk(session!, sent, chunk.bytes, file.bytes));
  } catch (e) {
    // The session may be over: the next try starts the file again.
    const now = await latest();
    if (now) await ctx.store.putAsset({ ...settled(now), moving: undefined } as Stored);
    throw e;
  }
  const now = await latest();
  if (!fileId) {
    if (!now) throw new HttpError(409, CHANGED);
    return save({ ...now, driveSession: session, moving: mark(end) });
  }
  // Azure keeps no trash: its copy goes only when Drive has every byte and the asset points there.
  const size = await withDrive(ctx, () => drive.client.size(fileId));
  if (!now || size !== file.bytes) {
    await withDrive(ctx, () => drive.client.trash(fileId));
    if (now) await ctx.store.putAsset({ ...settled(now), moving: undefined } as Stored);
    throw now ? new HttpError(502, `Google Drive has ${size ?? 0} bytes of the file, not ${file.bytes}; move it again`) : new HttpError(409, CHANGED);
  }
  const next: Stored = { ...placed(settled(now), file.version, { storage: 'drive', driveFileId: fileId }), moving: undefined };
  const res = await save(next);
  await removeFile(ctx, rec, versionFile(file));
  // Put in another folder on the tab while it went over: there in Drive too.
  if (sent > 0 || now.category !== asset.category || !sameProject(now.project, asset.project)) await placeInDrive(ctx, rec, next);
  return res;
};

/**
 * GET /api/v1/assets/file?id=&download=1&version=: the file (an earlier version's with `version`). For a picture or player in a page, or an agent,
 * a file in Azure storage is a redirect to a signed address there. Otherwise it's served from here,
 * a part at a time, with Range support; a big Drive file downloaded in the browser goes to Drive's own download.
 */
export const assetFile: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const q = query(req);
  const found = await mustGet(ctx, assetId(q.get('id')));
  if (found.status !== 'ready') throw new HttpError(409, "That asset's upload hasn't finished");
  // A version asked for: the current one, or one from its history. Without one: always the latest.
  const pinned = q.get('version') ? Number(q.get('version')) : null;
  const older = pinned !== null && pinned !== (found.version ?? 1) ? found.history?.find((v) => v.version === pinned) : undefined;
  if (pinned !== null && pinned !== (found.version ?? 1) && !older) throw new HttpError(404, 'That asset has no such version');
  const asset = older ? withFile(found, older) : found;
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
    storageOf(asset) === 'manager' ? manager(ctx).readUrl(currentFile(asset).key, { contentType: asset.contentType, download: download ? assetDownloadName(asset) : undefined, seconds: READ_SECONDS }) : null;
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
  return serve(req, (range) => read(ctx, rec, currentFile(asset), range), asset, download, whole, pinned !== null);
};

async function serve(req: Req, get: (range?: MediaRange) => Promise<MediaFile | null>, asset: Asset, download: boolean, whole: boolean, pinned: boolean): Promise<Res> {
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
    // One version's file never changes; the latest can be replaced by a new version any time.
    'cache-control': pinned ? 'private, max-age=86400, immutable' : 'private, no-cache',
    vary: 'sec-fetch-dest, sec-fetch-mode',
    'content-security-policy': "default-src 'none'; sandbox",
    'content-disposition': download ? `attachment; filename*=UTF-8''${encodeURIComponent(assetDownloadName(asset))}` : 'inline',
    'x-content-type-options': 'nosniff',
  };
  if (range) headers['content-range'] = `bytes ${range.start}-${range.start + file.bytes.length - 1}/${file.size}`;
  return { status: range ? 206 : 200, body: null, bytes: file.bytes, headers };
}

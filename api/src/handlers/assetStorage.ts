// Where the Assets tab's files go (shared/src/assets.ts): the manager's own storage, or a Google
// Drive folder the person connects in Settings. That Drive folder holds a folder per project (Shared
// for files of no project), each with a folder per category; files the person drops in there in Drive
// show up on the tab (syncDrive).

import { randomBytes, randomUUID } from 'node:crypto';
import {
  ASSET_SHARED_FOLDER,
  DRIVE_FOLDER_NAME,
  assetKind,
  defaultAssetCategory,
  projectNameLookup,
  type Asset,
  type AssetStorage,
  type AssetStorageInput,
  type AssetStorageView,
} from '@agent-manager-delux/shared';
import { requireOwner, requireOwnerWrite } from '../auth';
import { DriveClient, DriveError, driveAuthUrl, driveExchange } from '../drive';
import { HttpError, ok, publicOrigin, query, readJson, type Ctx, type Handler, type Req } from '../http';
import type { AssetStorageRecord } from '../store/types';
import { projectRules } from './projectNames';

const MAX_BODY = 8 * 1024;
/** How long a Google sign-in may take. */
const STATE_MINUTES = 15;
/** The Assets tab reads the Drive folder again at most this often. */
const SYNC_EVERY_MS = 60_000;

export const DEFAULT_STORAGE: AssetStorageRecord = { use: 'manager', drive: null };

export async function loadStorage(ctx: Ctx): Promise<AssetStorageRecord> {
  const rec = (await ctx.store.getAssetStorage()) ?? structuredClone(DEFAULT_STORAGE);
  // Folders kept before folders had projects were Shared's.
  if (rec.folders) {
    rec.projectFolders = [...(rec.projectFolders ?? []), ...rec.folders.map((name) => ({ project: null, name }))];
    delete rec.folders;
  }
  return rec;
}

const fold = (s: string) => s.trim().toLowerCase();
/** The same project (null: Shared), whatever the case. */
export const sameProject = (a: string | null | undefined, b: string | null | undefined) => fold(a ?? '') === fold(b ?? '');

/** Every project there is: the Tasks tab's, ones with assets, and ones kept here; A to Z, one spelling each. */
export async function assetProjects(ctx: Ctx, rec: AssetStorageRecord): Promise<string[]> {
  const names = new Map<string, string>();
  for (const p of await ctx.store.listTaskProjects()) if (p.project.trim()) names.set(fold(p.project), p.project.trim());
  for (const p of rec.projects ?? []) if (!names.has(fold(p))) names.set(fold(p), p);
  for (const a of await ctx.store.listAssets()) if (a.project && !names.has(fold(a.project))) names.set(fold(a.project), a.project);
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

export const storageOf = (a: Asset): AssetStorage => a.storage ?? 'manager';

export interface ConnectedDrive {
  client: DriveClient;
  folderId: string;
}

/** The connected Drive, or null when there's none. */
export function driveFor(rec: AssetStorageRecord): ConnectedDrive | null {
  const d = rec.drive;
  if (!d?.refreshToken || !d.folderId) return null;
  return { client: new DriveClient({ clientId: d.clientId, clientSecret: d.clientSecret, refreshToken: d.refreshToken }), folderId: d.folderId };
}

/** The connected Drive, or a 409 that says to connect it. */
export function mustDrive(rec: AssetStorageRecord): ConnectedDrive {
  const drive = driveFor(rec);
  if (!drive) throw new HttpError(409, 'Google Drive isn\'t connected: connect it in Settings, under "Asset storage"');
  return drive;
}

/** Runs a Drive call; a failed sign-in is saved on the settings (Settings shows it) and answers 409. */
export async function withDrive<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof DriveError)) throw e;
    const rec = await loadStorage(ctx);
    if (rec.drive) await ctx.store.putAssetStorage({ ...rec, drive: { ...rec.drive, error: e.message } });
    throw new HttpError(e.signIn ? 409 : 502, e.signIn ? `${e.message}. Connect Google Drive again in Settings.` : e.message);
  }
}

/** A project's folder in the Drive folder (Shared for none), made when it's new. */
export function projectFolder(drive: ConnectedDrive, project: string | null): Promise<string> {
  return drive.client.folder(project ?? ASSET_SHARED_FOLDER, drive.folderId);
}

/** A category's folder in its project's folder, made when it's new. */
export async function categoryFolder(drive: ConnectedDrive, project: string | null, category: string): Promise<string> {
  return drive.client.folder(category, await projectFolder(drive, project));
}

/** How long one call may spend putting Drive files in project folders before it carries on next time. */
const LAYOUT_BUDGET_MS = 20_000;

/**
 * Files put in Drive before projects had folders sit at Drive folder / category / file. This moves
 * each into its project's folder (Shared for none), then trashes the old category folders once
 * empty. Answers true when that's done; a long one finishes over several calls.
 */
async function projectLayout(ctx: Ctx, rec: AssetStorageRecord, drive: ConnectedDrive): Promise<boolean> {
  if (rec.driveLayout === 2 || !rec.drive) return true;
  const started = Date.now();
  const assets = (await ctx.store.listAssets()).filter((a) => storageOf(a) === 'drive' && a.driveFileId && a.status === 'ready' && !a.moving);
  // Where each one is now: moved ones are under a project folder, so their category's folder isn't at the top.
  const top = await drive.client.tree(drive.folderId);
  const where = new Map(top.files.map((f) => [f.id, f.path]));
  const projects = new Set([ASSET_SHARED_FOLDER, ...(await assetProjects(ctx, rec))].map(fold));
  for (const a of assets) {
    const path = where.get(a.driveFileId!);
    if (path && path.length === 2 && sameProject(path[0], a.project ?? ASSET_SHARED_FOLDER)) continue;
    if (Date.now() - started > LAYOUT_BUDGET_MS) return false;
    await drive.client.moveTo(a.driveFileId!, await categoryFolder(drive, a.project, a.category));
  }
  // The old category folders, now empty (a project's folder stays).
  for (const f of top.folders) {
    if (f.path.length !== 1 || projects.has(fold(f.path[0]!))) continue;
    if (await drive.client.isEmpty(f.id)) await drive.client.trash(f.id);
  }
  rec.driveLayout = 2;
  await ctx.store.putAssetStorage(rec);
  return true;
}

export function googleRedirectUri(req: Req, ctx: Ctx): string {
  return `${publicOrigin(req, ctx.env)}/api/v1/assets/drive/callback`;
}

function folderUrl(id: string) {
  return `https://drive.google.com/drive/folders/${id}`;
}

export function driveSummary(rec: AssetStorageRecord) {
  const d = rec.drive;
  return d?.refreshToken && d.folderId ? { folderUrl: folderUrl(d.folderId), email: d.email, syncedAt: d.syncedAt, error: d.error } : null;
}

async function view(req: Req, ctx: Ctx, rec: AssetStorageRecord): Promise<AssetStorageView> {
  const d = rec.drive;
  // Best effort: Settings still shows when Google doesn't answer.
  const [assets, freeBytes] = await Promise.all([ctx.store.listAssets(), driveFor(rec)?.client.freeBytes().catch(() => null) ?? null]);
  return {
    use: rec.use,
    managerAvailable: Boolean(ctx.assetMedia),
    drive: d
      ? {
          clientId: d.clientId,
          hasSecret: Boolean(d.clientSecret),
          connected: Boolean(d.refreshToken && d.folderId),
          email: d.email,
          folderUrl: d.folderId ? folderUrl(d.folderId) : null,
          connectedAt: d.connectedAt,
          syncedAt: d.syncedAt,
          error: d.error,
          freeBytes,
        }
      : null,
    redirectUri: googleRedirectUri(req, ctx),
    counts: {
      manager: assets.filter((a) => storageOf(a) === 'manager').length,
      drive: assets.filter((a) => storageOf(a) === 'drive').length,
    },
  };
}

/** GET /api/v1/assets/storage: where files go and the Drive connection, without its secrets. */
export const getAssetStorage: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  return ok(await view(req, ctx, await loadStorage(ctx)));
};

/** POST /api/v1/assets/storage {use?, clientId?, clientSecret?, disconnect?} */
export const saveAssetStorage: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const b = readJson(req, MAX_BODY) as AssetStorageInput;
  if (typeof b !== 'object' || b === null) throw new HttpError(400, 'Send a JSON object');
  const rec = await loadStorage(ctx);
  if (b.clientId !== undefined || b.clientSecret !== undefined) {
    const clientId = typeof b.clientId === 'string' ? b.clientId.trim() : (rec.drive?.clientId ?? '');
    const secret = typeof b.clientSecret === 'string' ? b.clientSecret.trim() : '';
    if (clientId && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
      throw new HttpError(400, 'The client ID ends in .apps.googleusercontent.com: copy it from Google Cloud, APIs & Services, Credentials');
    }
    if (secret.length > 200) throw new HttpError(400, 'That client secret is too long');
    const changed = clientId !== rec.drive?.clientId;
    rec.drive = {
      clientId,
      clientSecret: secret || rec.drive?.clientSecret || '',
      // A different client can't use the old sign-in.
      refreshToken: changed ? null : (rec.drive?.refreshToken ?? null),
      email: changed ? null : (rec.drive?.email ?? null),
      folderId: rec.drive?.folderId ?? null,
      connectedAt: changed ? null : (rec.drive?.connectedAt ?? null),
      syncedAt: rec.drive?.syncedAt ?? null,
      error: null,
      state: null,
    };
  }
  if (b.disconnect && rec.drive) {
    rec.drive = { ...rec.drive, refreshToken: null, email: null, connectedAt: null, error: null, state: null };
    if (rec.use === 'drive') rec.use = 'manager';
  }
  if (b.use !== undefined) {
    if (b.use !== 'manager' && b.use !== 'drive') throw new HttpError(400, 'use must be manager or drive');
    if (b.use === 'drive') mustDrive(rec);
    if (b.use === 'manager' && !ctx.assetMedia) throw new HttpError(409, "The manager's own storage isn't set up here (no BLOB_ACCOUNT)");
    rec.use = b.use;
  }
  await ctx.store.putAssetStorage(rec);
  return ok(await view(req, ctx, rec));
};

/** GET /api/v1/assets/drive/connect: sends the browser to Google to allow Drive. */
export const connectDrive: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const rec = await loadStorage(ctx);
  if (!rec.drive?.clientId || !rec.drive.clientSecret) throw new HttpError(409, 'Save the OAuth client ID and secret in Settings first');
  const value = randomBytes(24).toString('base64url');
  rec.drive.state = { value, expiresAt: new Date(ctx.now().getTime() + STATE_MINUTES * 60_000).toISOString() };
  await ctx.store.putAssetStorage(rec);
  return { status: 302, body: null, headers: { location: driveAuthUrl(rec.drive.clientId, googleRedirectUri(req, ctx), value) } };
};

const back = (req: Req, ctx: Ctx, outcome: string, why?: string) => ({
  status: 302,
  body: null,
  headers: { location: `${publicOrigin(req, ctx.env)}/settings?${new URLSearchParams({ drive: outcome, ...(why ? { why: why.slice(0, 300) } : {}) }).toString()}#asset-storage` },
});

/**
 * GET /api/v1/assets/drive/callback?code=&state=: where Google sends the browser back. The sign-in
 * cookie doesn't come along on that cross-site redirect, so the one-time state (made by the owner's
 * connect call, 15 minutes, used once) is what proves the owner started it.
 */
export const driveCallback: Handler = async (req, ctx) => {
  const q = query(req);
  const rec = await loadStorage(ctx);
  const d = rec.drive;
  const state = q.get('state');
  if (!d?.state || !state || d.state.value !== state || d.state.expiresAt < ctx.now().toISOString()) {
    return back(req, ctx, 'error', 'That sign-in was out of date; press Connect Google Drive again');
  }
  d.state = null;
  await ctx.store.putAssetStorage(rec);
  if (q.get('error')) return back(req, ctx, 'error', q.get('error') === 'access_denied' ? 'You said no on the Google page' : q.get('error')!);
  try {
    const { refreshToken, email } = await driveExchange(d.clientId, d.clientSecret, q.get('code') ?? '', googleRedirectUri(req, ctx));
    const client = new DriveClient({ clientId: d.clientId, clientSecret: d.clientSecret, refreshToken });
    // The folder from before, if it's still there; else a new one at the top of the Drive.
    const folderId = d.folderId && (await client.exists(d.folderId)) ? d.folderId : await client.folder(DRIVE_FOLDER_NAME, null);
    rec.drive = { ...d, refreshToken, email, folderId, connectedAt: ctx.now().toISOString(), syncedAt: null, error: null, state: null };
    await ctx.store.putAssetStorage(rec);
    await syncDrive(ctx, rec);
    return back(req, ctx, 'connected');
  } catch (e) {
    return back(req, ctx, 'error', (e as Error).message);
  }
};

/**
 * Brings the Drive folder's files onto the tab. The Drive folder holds a folder per project (Shared
 * for files of no project), and each holds a folder per category. A new file becomes an asset, a
 * moved one changes project or category, and one gone from Drive leaves the tab. At most once a
 * minute unless forced; a failure is kept on the settings and leaves the assets as they were.
 */
export async function syncDrive(ctx: Ctx, rec: AssetStorageRecord, force = true): Promise<void> {
  const drive = driveFor(rec);
  if (!drive || !rec.drive) return;
  const now = ctx.now();
  if (!force && rec.drive.syncedAt && now.getTime() - Date.parse(rec.drive.syncedAt) < SYNC_EVERY_MS) return;
  let tree: Awaited<ReturnType<DriveClient['tree']>>;
  // The assets before and after the folder is read: files move in and out of Drive meanwhile (a move
  // of everything takes an hour), and one that did must not look new, or gone.
  const before = await ctx.store.listAssets();
  try {
    // Files from before project folders move into them first; reading waits until that's done.
    if (!(await projectLayout(ctx, rec, drive))) return;
    tree = await drive.client.tree(drive.folderId);
  } catch (e) {
    rec.drive = { ...rec.drive, syncedAt: now.toISOString(), error: (e as Error).message };
    await ctx.store.putAssetStorage(rec);
    return;
  }
  const known = await assetProjects(ctx, rec);
  const renamed = projectNameLookup(await projectRules(ctx));
  // A project's folder name as the manager spells it (a renamed project's old folder is the new one's); Shared (and a file at the top) is no project.
  const projectOf = (name: string | undefined): string | null =>
    name === undefined || fold(name) === fold(ASSET_SHARED_FOLDER) ? null : (renamed(name) ?? known.find((p) => sameProject(p, name)) ?? name);
  const assets = await ctx.store.listAssets();
  const byFile = new Map(assets.filter((a) => a.driveFileId).map((a) => [a.driveFileId!, a]));
  const seen = new Set<string>();
  const hadBefore = new Map(before.filter((a) => a.driveFileId).map((a) => [a.id, a.driveFileId!]));
  const filesBefore = new Set(hadBefore.values());
  const stamp = now.toISOString();
  // A file whose upload or move is finishing right now gets its asset from that call, not here.
  const arriving = new Set([...before, ...assets].filter((a) => a.status === 'uploading' || a.moving).map((a) => a.fileName));
  // Earlier versions of assets (in each folder's Versions folder) are part of their asset, wherever they are.
  const versions = new Set(assets.flatMap((a) => (a.history ?? []).map((v) => v.driveFileId).filter(Boolean)));
  for (const f of tree.files) {
    seen.add(f.id);
    if (versions.has(f.id)) continue;
    if (!byFile.has(f.id) && (arriving.has(f.name) || filesBefore.has(f.id))) continue;
    const project = projectOf(f.path[0]);
    const category = f.path[1] ?? null;
    const had = byFile.get(f.id);
    if (had) {
      // Moved to another folder in Drive: another project or category here.
      if (had.moving) continue;
      const nextCategory = category ?? had.category;
      if (!sameProject(had.project, project) || nextCategory !== had.category) {
        await ctx.store.putAsset({ ...had, project, category: nextCategory, updatedAt: stamp });
      }
      continue;
    }
    const contentType = f.mimeType || 'application/octet-stream';
    const kind = assetKind(contentType);
    const asset: Asset = {
      id: randomUUID(),
      project,
      name: f.name.replace(/\.[A-Za-z0-9]+$/, '') || f.name,
      fileName: f.name,
      kind,
      contentType,
      bytes: f.size,
      category: category ?? defaultAssetCategory(kind, f.duration),
      tags: [],
      notes: '',
      source: { type: 'drive' },
      status: 'ready',
      ...(f.duration !== undefined ? { duration: Math.round(f.duration * 10) / 10 } : {}),
      storage: 'drive',
      driveFileId: f.id,
      by: 'Google Drive',
      createdAt: f.createdTime || stamp,
      updatedAt: stamp,
    };
    await ctx.store.putAsset(asset);
  }
  // Taken out of the folder (or trashed) in Drive: gone from the tab too. Not ones mid-move.
  for (const a of assets) {
    if (storageOf(a) === 'drive' && a.status === 'ready' && a.driveFileId && !a.moving && hadBefore.get(a.id) === a.driveFileId && !seen.has(a.driveFileId)) await ctx.store.deleteAsset(a.id);
  }
  // Its project folders and their folders show here too, empty ones included.
  const projects = new Map((rec.projects ?? []).map((p) => [fold(p), p]));
  const folders = new Map((rec.projectFolders ?? []).map((f) => [`${fold(f.project ?? '')}/${fold(f.name)}`, f]));
  for (const f of tree.folders) {
    const project = projectOf(f.path[0]);
    if (project && !projects.has(fold(project))) projects.set(fold(project), project);
    const name = f.path[1];
    if (name && !folders.has(`${fold(project ?? '')}/${fold(name)}`)) folders.set(`${fold(project ?? '')}/${fold(name)}`, { project, name });
  }
  rec.projects = [...projects.values()].sort((a, b) => a.localeCompare(b)).slice(0, 200);
  rec.projectFolders = [...folders.values()].slice(0, 2000);
  rec.drive = { ...rec.drive, syncedAt: stamp, error: null };
  await ctx.store.putAssetStorage(rec);
}
/** POST /api/v1/assets/drive/sync: reads the Drive folder now. */
export const syncDriveNow: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const rec = await loadStorage(ctx);
  mustDrive(rec);
  await syncDrive(ctx, rec, true);
  return ok(await view(req, ctx, rec));
};

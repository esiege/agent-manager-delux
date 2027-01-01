// A release's file going to Google Drive from the PC that announced it (shared/src/releaseUpload.ts).
// Two documents for each: what the PC says of it, and what the owner said (cancel, upload again), so
// a report never undoes a cancel. The release itself holds it as announced, then as it ended.
// Files go to <Drive folder>/<project>/Releases/<version>, a level deeper than the Assets tab
// reads: they aren't assets, and moving those to Azure leaves these links working.

import { randomUUID } from 'node:crypto';
import {
  RELEASE_UPLOAD,
  maskSecrets,
  releaseUploadActive,
  releaseUploadNow,
  type Release,
  type ReleaseUpload,
  type ReleaseUploadInput,
  type ReleaseUploadPcResponse,
  type ReleaseUploadSaid,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
import { categoryFolder, driveFor, loadStorage, mustDrive, withDrive } from './assetStorage';

/** As stored: with the address its bytes go to, which only its PC is given. */
type Stored = ReleaseUpload & { address?: string };

const docOf = (kind: 'file' | 'said', id: string) => `release-${kind}-${id}`;
const getStored = (ctx: Ctx, id: string) => ctx.store.getSteamDoc<Stored>(docOf('file', id));
const getSaid = (ctx: Ctx, id: string) => ctx.store.getSteamDoc<ReleaseUploadSaid>(docOf('said', id));
const putStored = (ctx: Ctx, id: string, doc: Stored) => ctx.store.putSteamDoc(docOf('file', id), doc);

function out(doc: Stored, said: ReleaseUploadSaid | null): ReleaseUpload {
  const { address: _address, ...rest } = doc;
  return releaseUploadNow(rest, said);
}

/** Turns away a release with a file when there's no Drive to put it in, before anything is kept. */
export async function needDrive(ctx: Ctx): Promise<void> {
  if (!driveFor(await loadStorage(ctx)))
    throw new HttpError(409, "--upload needs Google Drive, which isn't connected (the person does that in Settings, under Asset storage). Upload the file yourself and give its link with --url");
}

export function newUpload(ctx: Ctx, input: ReleaseUploadInput, isRelease: boolean): ReleaseUpload {
  const at = ctx.now().toISOString();
  return {
    run: randomUUID(),
    state: 'waiting',
    fileName: maskSecrets(input.fileName),
    bytes: input.bytes,
    sent: 0,
    bytesPerSecond: null,
    activeMs: 0,
    note: null,
    isRelease,
    createdAt: at,
    updatedAt: at,
  };
}

/** Before the release is stored with it. */
export const startUpload = (ctx: Ctx, id: string, upload: ReleaseUpload) => putStored(ctx, id, upload);

/** Releases with their uploads as they are now: only those not done yet are looked up. */
export async function withUploads<T extends Release>(ctx: Ctx, releases: T[]): Promise<T[]> {
  return Promise.all(
    releases.map(async (r) => {
      if (!r.upload || r.upload.state === 'done') return r;
      const [doc, said] = await Promise.all([getStored(ctx, r.id), getSaid(ctx, r.id)]);
      if (!doc || doc.run !== r.upload.run) return r;
      const upload = { ...out(doc, said), isRelease: r.upload.isRelease };
      // A correction sent as it finished can have put the stand-in link back.
      return { ...r, upload, ...(upload.isRelease && upload.url ? { url: upload.url } : {}) };
    }),
  );
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? maskSecrets(v.trim()).slice(0, max) : null);

function read(raw: unknown): Record<string, unknown> & { id: string; run: string } {
  const b = raw as Record<string, unknown> | null;
  if (!b || typeof b !== 'object') throw new HttpError(400, 'Send a JSON object');
  if (typeof b.id !== 'string' || !/^[0-9a-f]{32}$/.test(b.id)) throw new HttpError(400, 'id is required: the release');
  if (typeof b.run !== 'string' || !/^[0-9a-f-]{36}$/.test(b.run)) throw new HttpError(400, 'run is required: the upload');
  return b as Record<string, unknown> & { id: string; run: string };
}

/** POST /api/v1/releases/upload {"id","run","want"}: the owner cancels an upload, or starts it again. */
export const setReleaseUpload: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const b = read(readJson(req, 4096));
  if (b.want !== 'stop' && b.want !== 'go') throw new HttpError(400, 'want must be stop or go');
  const [release, doc, before] = await Promise.all([ctx.store.getRelease(b.id), getStored(ctx, b.id), getSaid(ctx, b.id)]);
  if (!release || !doc || doc.run !== b.run) throw new HttpError(404, 'That upload is gone: reload the page');
  const now = out(doc, before);
  if (now.state === 'done') throw new HttpError(409, "It's uploaded already");
  // Pressed twice, or in two tabs.
  if (releaseUploadActive(now) === (b.want === 'go')) return ok({ upload: now });
  const said: ReleaseUploadSaid = { run: b.run, want: b.want, at: ctx.now().toISOString() };
  await ctx.store.putSteamDoc(docOf('said', b.id), said);
  return ok({ upload: out(doc, said) });
};

/** POST /api/v1/releases/upload/pc: the PC asks whether to go on, gets the address, and says how far it is. */
export const releaseUploadPc: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const b = read(readJson(req, 4096));
  const answer = (a: ReleaseUploadPcResponse) => ok(a);
  const [release, doc, said] = await Promise.all([ctx.store.getRelease(b.id), getStored(ctx, b.id), getSaid(ctx, b.id)]);
  if (!release || !doc || doc.run !== b.run || doc.state === 'done') return answer({ go: false, gone: true });
  const go = releaseUploadActive(out(doc, said));
  const at = ctx.now();
  const stamp = at.toISOString();
  // Time since the last word counts as uploading, unless it was away.
  const since = Math.max(0, at.getTime() - Date.parse(doc.updatedAt));
  const activeMs = doc.activeMs + (doc.state === 'uploading' && since < RELEASE_UPLOAD.quietMs ? since : 0);

  switch (b.do) {
    case 'ask':
      return answer({ go });
    case 'begin': {
      if (!go) return answer({ go });
      let address = b.restart === true ? undefined : doc.address;
      let sent = doc.sent;
      if (!address) {
        const drive = mustDrive(await loadStorage(ctx));
        address = await withDrive(ctx, async () => {
          const free = await drive.client.freeBytes();
          if (free !== null && free < doc.bytes) return undefined;
          const folder = await drive.client.folder(release.version, await categoryFolder(drive, release.project, 'Releases'));
          return drive.client.startUpload(doc.fileName, 'application/octet-stream', doc.bytes, folder);
        });
        sent = 0;
        if (!address) {
          await putStored(ctx, b.id, { ...doc, state: 'failed', note: "Google Drive hasn't room for it: make some, then upload again", bytesPerSecond: null, updatedAt: stamp });
          return answer({ go: false });
        }
      }
      await putStored(ctx, b.id, { ...doc, address, sent, state: 'uploading', note: null, bytesPerSecond: null, updatedAt: stamp });
      return answer({ go: true, address });
    }
    case 'report': {
      if (typeof b.sent !== 'number' || !Number.isSafeInteger(b.sent) || b.sent < 0 || b.sent > doc.bytes) throw new HttpError(400, 'sent must be the bytes Drive has');
      const speed = typeof b.bytesPerSecond === 'number' && Number.isFinite(b.bytesPerSecond) && b.bytesPerSecond > 0 ? Math.round(b.bytesPerSecond) : null;
      await putStored(ctx, b.id, { ...doc, state: 'uploading', sent: b.sent, bytesPerSecond: speed, note: text(b.note, RELEASE_UPLOAD.noteLength), updatedAt: stamp, activeMs });
      return answer({ go });
    }
    case 'failed':
      await putStored(ctx, b.id, { ...doc, state: 'failed', bytesPerSecond: null, note: text(b.error, RELEASE_UPLOAD.noteLength) ?? 'The upload failed', updatedAt: stamp, activeMs });
      return answer({ go: false });
    case 'done': {
      const fileId = b.fileId;
      if (typeof fileId !== 'string' || !/^[\w-]{10,200}$/.test(fileId)) throw new HttpError(400, 'fileId must be the Drive file');
      const drive = mustDrive(await loadStorage(ctx));
      const size = await withDrive(ctx, () => drive.client.size(fileId));
      if (size !== doc.bytes) {
        const { address: _dropped, ...rest } = doc;
        await putStored(ctx, b.id, { ...rest, state: 'failed', sent: 0, bytesPerSecond: null, note: "Google Drive's copy isn't the whole file: upload it again", updatedAt: stamp, activeMs });
        return answer({ go: false });
      }
      const { address: _used, ...rest } = doc;
      const url = `https://drive.google.com/file/d/${fileId}/view`;
      const done: ReleaseUpload = { ...rest, state: 'done', sent: doc.bytes, bytesPerSecond: null, note: null, updatedAt: stamp, activeMs, url, isRelease: release.upload?.isRelease ?? doc.isRelease };
      // The release first: if the document isn't written, the PC says it again and both are.
      await ctx.store.putRelease({ ...release, upload: done, ...(done.isRelease ? { url } : {}) });
      await putStored(ctx, b.id, done);
      return answer({ go: false, gone: true });
    }
    default:
      throw new HttpError(400, 'do must be ask, begin, report, done or failed');
  }
};

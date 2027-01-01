// Batches of videos from a PC's folder to YouTube (shared/src/youtubeBatch.ts). The owner's calls
// look in a folder, start, pause and stop. The PC's calls (machine key) ask what's next and say how
// it went; they can't start a batch or change what it does. Each part of the state has one writer,
// so a progress report never undoes a pause: the batches are the owner's, their items the PC's.

import { randomUUID } from 'node:crypto';
import {
  YOUTUBE_BATCH,
  YOUTUBE_PRIVACIES,
  batchTitle,
  batchVideoType,
  checkYouTubeBatch,
  maskSecrets,
  nextYoutubeDay,
  youtubeDay,
  type YouTubeBatch,
  type YouTubeBatchItem,
  type YouTubeBatchesView,
  type YouTubePcBegin,
  type YouTubePcWork,
  type YouTubePrivacy,
  type YouTubeScan,
  type YouTubeScanFile,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
import { seal, unseal } from '../secretBox';
import { YouTubeError } from '../youtube';
import { obj } from './assets';
import { cantStart } from './loopDrafts';
import { confirmYouTubeTest, connectedYouTube, loadYouTube, noteYouTubeSignIn, withYouTube, youtubeAccount, type WhichChannel } from './youtube';
import { countUpload, readDay, stopForToday } from './youtubeDay';

const KEPT = 20;
const LEDGER_MAX = 5000;
const SESSION = 'youtube-upload';
/** A PC that says nothing for this long may have lost its order to look in a folder. */
const SCAN_WAIT_MS = 10 * 60_000;

type Items = { items: (YouTubeBatchItem & { session?: string })[]; seenAt: string | null };
/** Every video a batch uploaded: what "already uploaded" goes by after the batch itself is gone. */
type Uploaded = { name: string; bytes: number; videoId: string };

const fold = (s: string) => s.trim().toLowerCase();
const fileName = (path: string) => path.split('/').pop()!;
const batchesOf = async (ctx: Ctx) => (await ctx.store.getYouTubeDoc<YouTubeBatch[]>('batches')) ?? [];
const itemsOf = async (ctx: Ctx, id: string): Promise<Items> => (await ctx.store.getYouTubeDoc<Items>(`items-${id}`)) ?? { items: [], seenAt: null };
const putItems = (ctx: Ctx, id: string, items: Items) => ctx.store.putYouTubeDoc(`items-${id}`, items);
const ledger = async (ctx: Ctx) => (await ctx.store.getYouTubeDoc<Uploaded[]>('uploaded')) ?? [];

async function edit(ctx: Ctx, id: string, change: (b: YouTubeBatch) => YouTubeBatch): Promise<void> {
  const all = await batchesOf(ctx);
  await ctx.store.putYouTubeDoc(
    'batches',
    all.map((b) => (b.id === id ? change(b) : b)),
  );
}
const pause = (ctx: Ctx, id: string, why: string) => edit(ctx, id, (b) => (b.state === 'running' ? { ...b, state: 'paused', why } : b));

// ---- The owner ----

async function view(ctx: Ctx): Promise<YouTubeBatchesView> {
  const [{ storage, rec }, batches, scan, day, machines] = await Promise.all([
    loadYouTube(ctx),
    batchesOf(ctx),
    ctx.store.getYouTubeDoc<YouTubeScan>('scan'),
    readDay(ctx),
    ctx.store.listMachines(),
  ]);
  const now = ctx.now();
  // As it is now: some may have gone into a batch since the list was read.
  if (scan?.files.length) scan.files = await markKnown(ctx, scan.machine, scan.folder, scan.files);
  const late = scan?.status === 'asked' && now.getTime() - Date.parse(scan.askedAt) > SCAN_WAIT_MS;
  return {
    now: now.toISOString(),
    connected: Boolean(storage.drive?.clientSecret && rec.refreshToken && rec.channel),
    channel: rec.channel?.title ?? null,
    playlistsAllowed: Boolean(rec.playlists),
    testConfirmedAt: rec.testConfirmedAt ?? null,
    machines: machines
      .filter((m) => m.kind === 'claude-code')
      .sort((a, b) => a.machine.localeCompare(b.machine))
      .map((m) => ({ machine: m.machine, why: cantStart(m.machine, m, now) })),
    scan: scan && late ? { ...scan, status: 'failed', error: `${scan.machine} didn't answer in 10 minutes: is it on, with an up-to-date agentctl?` } : scan,
    batches: await Promise.all(
      batches.map(async (b) => {
        const { items, seenAt } = await itemsOf(ctx, b.id);
        return { ...b, seenAt, items: items.map(({ session: _s, ...i }) => i) };
      }),
    ),
    today: { count: day.count, most: YOUTUBE_BATCH.perDay, waitUntil: day.until, why: day.why },
  };
}

/** GET /api/v1/youtube/batches */
export const youtubeBatches: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  return ok(await view(ctx));
};

/** GET /api/v1/youtube/playlists: the channel's playlists, to put a batch in. */
export const youtubePlaylists: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const { client } = await connectedYouTube(ctx);
  return ok({ playlists: await withYouTube(ctx, () => client.playlists()) });
};

/** POST /api/v1/youtube/test {ok}: the owner says whether a single test video could be made more than private. */
export const youtubeTest: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  await confirmYouTubeTest(ctx, obj(readJson(req, 1024)).ok === true);
  return ok(await view(ctx));
};

/** POST /api/v1/youtube/scan {machine, folder}: has a PC list the videos in a folder. */
export const askYouTubeScan: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const b = obj(readJson(req, 4096));
  const folder = typeof b.folder === 'string' ? b.folder.trim().replace(/^"|"$/g, '') : '';
  if (!/^([A-Za-z]:[\\/]|\\\\|\/)/.test(folder) || folder.length > 500) throw new HttpError(400, 'Give the whole path of the folder, such as D:\\Videos');
  const known = (await ctx.store.listMachines()).find((m) => m.kind === 'claude-code' && m.machine === b.machine);
  const why = cantStart(String(b.machine), known, ctx.now());
  if (why) throw new HttpError(409, why);
  const scan: YouTubeScan = {
    id: randomUUID().slice(0, 12),
    machine: known!.machine,
    folder,
    askedAt: ctx.now().toISOString(),
    status: 'asked',
    error: null,
    doneAt: null,
    files: [],
    ignored: 0,
    channelChecked: false,
  };
  await ctx.store.putYouTubeDoc('scan', scan);
  return ok(await view(ctx));
};

/** POST /api/v1/youtube/batches: starts one, from the files a PC listed. */
export const startYouTubeBatch: Handler = async (req, ctx) => {
  const by = requireOwnerWrite(req, ctx).login;
  const b = obj(readJson(req, 1024 * 1024));
  const { rec } = await loadYouTube(ctx);
  const { client, channel } = await connectedYouTube(ctx);
  if (!rec.testConfirmedAt) throw new HttpError(409, "First upload one video on its own, and confirm here that YouTube didn't lock it to private");
  for (const k of ['description', 'privacy']) if (typeof b[k] !== 'string') throw new HttpError(400, `${k} must be text`);
  for (const k of ['madeForKids', 'syntheticMedia']) if (typeof b[k] !== 'boolean') throw new HttpError(400, `${k} must be true or false`);
  for (const k of ['tags', 'paths'])
    if (!Array.isArray(b[k]) || (b[k] as unknown[]).some((t) => typeof t !== 'string')) throw new HttpError(400, `${k} must be a list of text`);
  const shared = {
    description: (b.description as string).trim(),
    tags: [...new Set((b.tags as string[]).map((t) => t.trim()).filter(Boolean))],
    privacy: b.privacy as YouTubePrivacy,
    madeForKids: b.madeForKids as boolean,
    syntheticMedia: b.syntheticMedia as boolean,
  };
  const wrong = checkYouTubeBatch(shared);
  if (wrong) throw new HttpError(400, wrong);
  const scan = await ctx.store.getYouTubeDoc<YouTubeScan>('scan');
  if (!scan || scan.id !== b.scan || scan.status !== 'done') throw new HttpError(409, 'That list of files is gone: look in the folder again');
  if (ctx.now().getTime() - Date.parse(scan.doneAt!) > YOUTUBE_BATCH.scanHours * 3_600_000)
    throw new HttpError(409, 'That list of files is hours old: look in the folder again');
  const wanted = new Set(b.paths as string[]);
  // Checked again: another batch may have started since the list was read.
  const files = (await markKnown(ctx, scan.machine, scan.folder, scan.files)).filter((f) => wanted.has(f.path) && !f.skip);
  if (!files.length) throw new HttpError(400, 'Pick at least one video that is not on YouTube yet');

  let playlist: YouTubeBatch['settings']['playlist'] = null;
  if (b.playlist) {
    if (!rec.playlists) throw new HttpError(409, "The YouTube sign-in doesn't cover playlists yet: press Allow playlists first");
    const p = obj(b.playlist);
    if (typeof p.create === 'string') {
      const title = p.create.trim();
      if (!title || title.length > 150 || /[<>]/.test(title)) throw new HttpError(400, 'Name the new playlist, in at most 150 characters and without < or >');
      playlist = await withYouTube(ctx, () => client.createPlaylist(title, shared.privacy));
    } else if (typeof p.id === 'string' && /^[\w-]{5,100}$/.test(p.id) && typeof p.title === 'string') playlist = { id: p.id, title: p.title.slice(0, 150) };
    else throw new HttpError(400, 'Pick a playlist, or name a new one');
  }
  const batch: YouTubeBatch = {
    id: randomUUID().slice(0, 12),
    machine: scan.machine,
    folder: scan.folder,
    by,
    createdAt: ctx.now().toISOString(),
    state: 'running',
    why: null,
    settings: { ...shared, playlist },
    channel: channel.title,
    channelId: channel.id,
    count: files.length,
    bytes: files.reduce((n, f) => n + f.bytes, 0),
  };
  await putItems(ctx, batch.id, {
    seenAt: null,
    items: files.map((f, n) => ({ n, path: f.path, bytes: f.bytes, modifiedAt: f.modifiedAt, title: batchTitle(f.path), status: 'queued', sent: 0, at: null })),
  });
  const all = [batch, ...(await batchesOf(ctx))];
  // Only finished ones leave the list.
  const keep = all.filter((x, i) => i < KEPT || x.state === 'running' || x.state === 'paused');
  await ctx.store.putYouTubeDoc('batches', keep);
  for (const gone of all.filter((x) => !keep.includes(x))) await ctx.store.deleteYouTubeDoc(`items-${gone.id}`);
  return ok(await view(ctx), 201);
};

/** POST /api/v1/youtube/batches/control {id, action} */
export const controlYouTubeBatch: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const b = obj(readJson(req, 1024));
  const batch = (await batchesOf(ctx)).find((x) => x.id === b.id);
  if (!batch) throw new HttpError(404, 'No such batch');
  const over = batch.state === 'stopped' || batch.state === 'finished';
  if (b.action === 'pause' && batch.state === 'running') await edit(ctx, batch.id, (x) => ({ ...x, state: 'paused', why: null }));
  else if (b.action === 'resume' && batch.state === 'paused')
    await edit(ctx, batch.id, (x) => ({ ...x, state: 'running', why: null, retryAt: ctx.now().toISOString() }));
  else if (b.action === 'stop' && !over) await edit(ctx, batch.id, (x) => ({ ...x, state: 'stopped', why: null }));
  else if (b.action === 'retry' && batch.state !== 'stopped')
    await edit(ctx, batch.id, (x) => ({ ...x, state: 'running', why: null, retryAt: ctx.now().toISOString() }));
  else if (!['pause', 'resume', 'stop', 'retry'].includes(String(b.action))) throw new HttpError(400, 'action must be pause, resume, stop or retry');
  return ok(await view(ctx));
};

// ---- What's uploaded already ----

/** Marks the files the manager uploaded, or has in a batch: by name and size, so a moved folder counts too. */
async function markKnown(ctx: Ctx, machine: string, folder: string, files: YouTubeScanFile[]): Promise<YouTubeScanFile[]> {
  const key = (name: string, bytes: number) => `${fold(name)}|${bytes}`;
  const done = new Map((await ledger(ctx)).map((u) => [key(u.name, u.bytes), u.videoId]));
  for (const a of await ctx.store.listAssets()) {
    for (const v of a.youtube ?? []) {
      const file = v.version === (a.version ?? 1) ? a : a.history?.find((h) => h.version === v.version);
      if (file) done.set(key(file.fileName, file.bytes), v.videoId);
    }
  }
  const waiting = new Set<string>();
  for (const b of await batchesOf(ctx)) {
    if (b.state !== 'running' && b.state !== 'paused') continue;
    if (b.machine !== machine || fold(b.folder) !== fold(folder)) continue;
    for (const i of (await itemsOf(ctx, b.id)).items) if (i.status !== 'done') waiting.add(fold(i.path));
  }
  return files.map((f) => {
    if (f.skip?.why === 'uploaded') return f;
    const videoId = done.get(key(fileName(f.path), f.bytes));
    const { skip: _old, ...rest } = f;
    return videoId ? { ...rest, skip: { why: 'uploaded', videoId } } : waiting.has(fold(f.path)) ? { ...rest, skip: { why: 'queued' } } : rest;
  });
}

/** Also marks what the channel has under the same file name or title, however it got there. */
async function markOnChannel(ctx: Ctx, files: YouTubeScanFile[], which: WhichChannel = {}): Promise<{ files: YouTubeScanFile[]; checked: boolean }> {
  try {
    const { client, channel } = await connectedYouTube(ctx, which);
    const { videos, whole } = await client.uploads(channel.id);
    const has = new Map<string, string>();
    for (const v of videos) for (const name of [v.title, v.fileName ? batchTitle(v.fileName) : '']) if (name) has.set(fold(name), v.videoId);
    return {
      checked: whole,
      files: files.map((f) => {
        const videoId = has.get(fold(batchTitle(f.path)));
        return f.skip || !videoId ? f : { ...f, skip: { why: 'uploaded', videoId } };
      }),
    };
  } catch (e) {
    if (e instanceof HttpError || e instanceof YouTubeError) return { files, checked: false };
    throw e;
  }
}

// ---- The PC ----

function pc(b: Record<string, unknown>): string {
  if (typeof b.machine !== 'string' || !b.machine) throw new HttpError(400, 'machine is required');
  return b.machine;
}

/** For a heartbeat: whether this PC has a folder to look in or a batch to upload. */
export async function youtubeWorkFor(ctx: Ctx, machine: string): Promise<boolean> {
  try {
    const scan = await ctx.store.getYouTubeDoc<YouTubeScan>('scan');
    if (scan?.machine === machine && scan.status === 'asked' && ctx.now().getTime() - Date.parse(scan.askedAt) < SCAN_WAIT_MS) return true;
    return (await batchesOf(ctx)).some((b) => b.machine === machine && (b.state === 'running' || b.state === 'paused'));
  } catch (e) {
    console.error(`Reading the YouTube queue failed: ${(e as Error).message}`);
    return false;
  }
}

/** POST /api/v1/youtube/pc/next {machine} */
export const youtubePcNext: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const machine = pc(obj(readJson(req, 1024)));
  const say = (work: YouTubePcWork) => ok(work);
  const now = ctx.now();
  const scan = await ctx.store.getYouTubeDoc<YouTubeScan>('scan');
  if (scan?.machine === machine && scan.status === 'asked' && now.getTime() - Date.parse(scan.askedAt) < SCAN_WAIT_MS)
    return say({ do: 'scan', id: scan.id, folder: scan.folder });

  const mine = (await batchesOf(ctx)).filter((b) => b.machine === machine).reverse();
  const batch = mine.find((b) => b.state === 'running');
  if (!batch) return say(mine.some((b) => b.state === 'paused') ? { do: 'wait', seconds: 60 } : { do: 'nothing' });
  const doc = await itemsOf(ctx, batch.id);
  doc.seenAt = now.toISOString();
  const again = (i: YouTubeBatchItem) => Boolean(batch.retryAt && i.at && i.at <= batch.retryAt);
  for (const i of doc.items) {
    if (i.status === 'failed' && again(i)) {
      i.status = 'queued';
      delete i.error;
    }
  }
  // A video that missed its playlist gets another try, one per call.
  const missed = batch.settings.playlist && doc.items.find((i) => i.playlistError && again(i));
  if (missed) {
    await addToPlaylist(ctx, batch, missed);
    missed.at = now.toISOString();
    await putItems(ctx, batch.id, doc);
    return say({ do: 'again' });
  }
  const next = doc.items.find((i) => i.status === 'uploading') ?? doc.items.find((i) => i.status === 'queued');
  await putItems(ctx, batch.id, doc);
  if (!next) {
    await edit(ctx, batch.id, (b) => (b.state === 'running' && b.retryAt === batch.retryAt ? { ...b, state: 'finished' } : b));
    return say({ do: 'again' });
  }
  // One under way goes on; a new one waits for a day with room, and for a working sign-in.
  if (!next.session) {
    const day = await readDay(ctx);
    if (day.until || day.count >= YOUTUBE_BATCH.perDay) return say({ do: 'wait', seconds: 300 });
    const account = youtubeAccount((await loadYouTube(ctx)).rec, batch);
    if (!account || account.error) return say({ do: 'wait', seconds: 300 });
  }
  return say({ do: 'upload', batch: batch.id, folder: batch.folder, item: { n: next.n, path: next.path, bytes: next.bytes, modifiedAt: next.modifiedAt } });
};

/** POST /api/v1/youtube/pc/scan {machine, id, files, ignored} or {machine, id, error} */
export const youtubePcScan: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const b = obj(readJson(req, 1024 * 1024));
  const scan = await ctx.store.getYouTubeDoc<YouTubeScan>('scan');
  if (!scan || scan.id !== b.id || scan.machine !== pc(b) || scan.status !== 'asked') throw new HttpError(409, 'Nobody asked for that folder any more');
  const doneAt = ctx.now().toISOString();
  let next: YouTubeScan;
  if (typeof b.error === 'string') next = { ...scan, status: 'failed', error: maskSecrets(b.error.slice(0, 300)), doneAt };
  else {
    if (!Array.isArray(b.files)) throw new HttpError(400, 'files must be a list');
    const files = (b.files as Record<string, unknown>[])
      .slice(0, YOUTUBE_BATCH.files)
      .filter(
        (f) => typeof f?.path === 'string' && typeof f.bytes === 'number' && f.bytes > 0 && typeof f.modifiedAt === 'string' && batchVideoType(f.path) !== null,
      )
      .map((f): YouTubeScanFile => ({ path: f.path as string, bytes: f.bytes as number, modifiedAt: f.modifiedAt as string }));
    const marked = await markOnChannel(ctx, await markKnown(ctx, scan.machine, scan.folder, files));
    next = { ...scan, status: 'done', doneAt, files: marked.files, ignored: typeof b.ignored === 'number' ? b.ignored : 0, channelChecked: marked.checked };
  }
  // Asked for another folder meanwhile: this answer is out of date.
  if ((await ctx.store.getYouTubeDoc<YouTubeScan>('scan'))?.id === scan.id) await ctx.store.putYouTubeDoc('scan', next);
  return ok({ ok: true });
};

/** The running batch and the item a PC names. */
async function current(ctx: Ctx, b: Record<string, unknown>) {
  const machine = pc(b);
  const batch = (await batchesOf(ctx)).find((x) => x.id === b.batch && x.machine === machine);
  if (!batch) throw new HttpError(404, 'No such batch on this PC');
  const doc = await itemsOf(ctx, batch.id);
  const item = doc.items.find((i) => i.n === b.n);
  if (!item) throw new HttpError(404, 'No such video in the batch');
  return { batch, doc, item };
}

/**
 * POST /api/v1/youtube/pc/begin {machine, batch, n, restart?}: the address one file's parts go to,
 * good for that upload only. The same one again after a restart; a new one with `restart`, when
 * YouTube has forgotten it.
 */
export const youtubePcBegin: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const b = obj(readJson(req, 1024));
  const { batch, doc, item } = await current(ctx, b);
  const answer = (a: YouTubePcBegin) => ok(a);
  if (batch.state !== 'running' || item.status === 'done' || item.status === 'skipped') return answer({ skip: true });
  const old = item.session && b.restart !== true ? unseal(ctx.env, SESSION, item.session) : null;
  if (old) return answer({ upload: old });
  const at = ctx.now().toISOString();
  let [known] = await markKnown(ctx, '', '', [{ path: item.path, bytes: item.bytes, modifiedAt: item.modifiedAt }]);
  // YouTube forgot the upload: it may have finished, with the answer lost.
  if (b.restart === true) [known] = (await markOnChannel(ctx, [known!], batch)).files;
  if (known!.skip?.videoId) {
    Object.assign(item, { status: 'skipped', videoId: known!.skip.videoId, at });
    delete item.session;
    await putItems(ctx, batch.id, doc);
    return answer({ skip: true });
  }
  const day = await readDay(ctx);
  if (day.until || day.count >= YOUTUBE_BATCH.perDay) return answer({ skip: true });
  const { client } = await connectedYouTube(ctx, batch);
  const { playlist: _p, ...details } = batch.settings;
  try {
    // Counted first: an upload that fails to start may still count at YouTube.
    await countUpload(ctx);
    const upload = await client.start({ ...details, title: item.title }, item.bytes, batchVideoType(item.path) ?? 'video/mp4');
    Object.assign(item, { status: 'uploading', sent: 0, at, session: seal(ctx.env, SESSION, upload) });
    doc.seenAt = at;
    await putItems(ctx, batch.id, doc);
    return answer({ upload });
  } catch (e) {
    if (!(e instanceof YouTubeError)) throw e;
    if (e.kind === 'limit') await stopForToday(ctx, e.message);
    else if (e.kind === 'signIn') await noteYouTubeSignIn(ctx, e.message, batch);
    else if (e.kind === 'setup') await pause(ctx, batch.id, e.message);
    else if (e.kind === 'refused') await fail(ctx, batch, doc, item, e.message);
    else throw new HttpError(502, e.message);
    return answer({ skip: true });
  }
};

async function fail(ctx: Ctx, batch: YouTubeBatch, doc: Items, item: Items['items'][number], error: string): Promise<void> {
  Object.assign(item, { status: 'failed', error: maskSecrets(error).slice(0, 300), at: ctx.now().toISOString() });
  delete item.session;
  await putItems(ctx, batch.id, doc);
  const ended = doc.items
    .filter((i) => i.at && ['done', 'failed'].includes(i.status) && (!batch.retryAt || i.at > batch.retryAt))
    .sort((a, b) => b.at!.localeCompare(a.at!) || b.n - a.n);
  const last = ended.slice(0, YOUTUBE_BATCH.failuresInARow);
  if (last.length === YOUTUBE_BATCH.failuresInARow && last.every((i) => i.status === 'failed'))
    await pause(ctx, batch.id, `${last.length} videos in a row failed. The last one: ${item.error}`);
}

async function addToPlaylist(ctx: Ctx, batch: YouTubeBatch, item: YouTubeBatchItem): Promise<void> {
  try {
    const { client } = await connectedYouTube(ctx, batch);
    await client.addToPlaylist(batch.settings.playlist!.id, item.videoId!);
    delete item.playlistError;
  } catch (e) {
    item.playlistError = (e as Error).message.slice(0, 300);
  }
}

/** POST /api/v1/youtube/pc/report: progress, a finished video or a failure. Answers whether to go on. */
export const youtubePcReport: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const b = obj(readJson(req, 4096));
  const { batch, doc, item } = await current(ctx, b);
  const at = ctx.now().toISOString();
  doc.seenAt = at;
  if (b.done) {
    const d = obj(b.done);
    if (typeof d.videoId !== 'string' || !/^[\w-]{6,20}$/.test(d.videoId)) throw new HttpError(400, 'done needs the videoId');
    // Said twice when the first answer got lost.
    if (item.status === 'done') return ok({ go: batch.state === 'running' });
    // As YouTube has it now; right after an upload it may not list the video yet.
    const now = await connectedYouTube(ctx, batch)
      .then(({ client }) => client.privacyOf(d.videoId as string))
      .catch(() => null);
    const privacy = now ?? YOUTUBE_PRIVACIES.find((p) => p === d.privacy) ?? null;
    Object.assign(item, { status: 'done', sent: item.bytes, at, videoId: d.videoId, ...(privacy ? { privacy } : {}) });
    delete item.session;
    delete item.error;
    // Saved before the playlist: a crash there must not upload the video again.
    await putItems(ctx, batch.id, doc);
    await ctx.store.putYouTubeDoc(
      'uploaded',
      [{ name: fileName(item.path), bytes: item.bytes, videoId: d.videoId }, ...(await ledger(ctx))].slice(0, LEDGER_MAX),
    );
    if (batch.settings.playlist) {
      await addToPlaylist(ctx, batch, item);
      await putItems(ctx, batch.id, doc);
    }
    if (privacy === 'private' && batch.settings.privacy !== 'private')
      await pause(ctx, batch.id, `YouTube made "${item.title}" private although you chose ${batch.settings.privacy}: it may be locking this app's uploads`);
  } else if (b.failed) {
    const f = obj(b.failed);
    const error = typeof f.error === 'string' && f.error ? f.error : 'It failed, with no reason given';
    if (f.kind === 'limit') {
      item.status = 'queued';
      delete item.session;
      await putItems(ctx, batch.id, doc);
      await stopForToday(ctx, 'YouTube says no more uploads today');
    } else {
      await fail(ctx, batch, doc, item, error);
      if (f.kind === 'all') await pause(ctx, batch.id, item.error!);
    }
  } else {
    if (typeof b.sent !== 'number' || !(b.sent >= 0 && b.sent <= item.bytes)) throw new HttpError(400, 'sent must be bytes of the file');
    if (item.status === 'uploading') Object.assign(item, { sent: b.sent, at });
    await putItems(ctx, batch.id, doc);
  }
  return ok({ go: (await batchesOf(ctx)).find((x) => x.id === batch.id)?.state === 'running' });
};

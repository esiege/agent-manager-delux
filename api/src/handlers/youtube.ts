// Uploading a video from the Assets tab to the owner's YouTube channel (shared/src/youtube.ts).
// The Google client is the one saved for Drive; the sign-in is its own, so connecting or
// disconnecting YouTube never touches Drive. Every change here is the owner's only.

import { randomBytes } from 'node:crypto';
import {
  ASSET_LIMITS,
  YOUTUBE_BATCH,
  checkYouTubeDetails,
  type AssetYouTubeVideo,
  type YouTubeUploadInput,
  type YouTubeUploadResponse,
  type YouTubeView,
} from '@agent-manager-delux/shared';
import { requireOwner, requireOwnerWrite } from '../auth';
import { driveExchange } from '../drive';
import { HttpError, ok, publicOrigin, query, readJson, type Ctx, type Handler, type Req } from '../http';
import type { AssetStorageRecord, YouTubeAccount, YouTubeRecord } from '../store/types';
import { isSealed, seal, unseal } from '../secretBox';
import { YouTubeClient, YouTubeError, youtubeAuthUrl, youtubePlaylistsGiven, youtubeScopesGiven, type UploadProgress } from '../youtube';
import { driveCallback, googleRedirectUri, loadStorage } from './assetStorage';
import { countUpload, readDay } from './youtubeDay';
import { assetId, mustGet, obj, out, readVersion, type Stored } from './assets';

const MAX_BODY = 32 * 1024;
const STATE_MINUTES = 15;
/** What the sign-in is sealed as. */
const SIGN_IN = 'youtube-sign-in';

const EMPTY: Omit<YouTubeRecord, 'clientId'> = { refreshToken: null, email: null, channel: null, connectedAt: null, error: null, others: [], state: null };

/** The connected channels, the default one first. */
function accounts(rec: YouTubeRecord): YouTubeAccount[] {
  const { channel, refreshToken, email, connectedAt, error } = rec;
  const main = channel && refreshToken ? [{ channel, refreshToken, playlists: Boolean(rec.playlists), email, connectedAt, error }] : [];
  return [...main, ...(rec.others ?? [])];
}

/** The record with these channels; the first is the default. */
function withAccounts(rec: YouTubeRecord, [main, ...others]: YouTubeAccount[]): YouTubeRecord {
  const { clientId, state, testConfirmedAt } = rec;
  return { clientId, ...EMPTY, ...main, others, state, testConfirmedAt: testConfirmedAt ?? null };
}

/** Which channel: by its id, or by its name for what was started before ids were kept. Neither: the default one. */
export interface WhichChannel {
  channelId?: string;
  channel?: string;
}
export function youtubeAccount(rec: YouTubeRecord, which: WhichChannel = {}): YouTubeAccount | undefined {
  const all = accounts(rec);
  if (which.channelId) return all.find((a) => a.channel.id === which.channelId);
  return which.channel ? all.find((a) => a.channel.title === which.channel) : all[0];
}

/** The saved connection, its sign-in still sealed; one made with another Google client no longer counts. */
export async function loadYouTube(ctx: Ctx): Promise<{ storage: AssetStorageRecord; rec: YouTubeRecord }> {
  const storage = await loadStorage(ctx);
  const clientId = storage.drive?.clientId ?? '';
  const saved = await ctx.store.getYouTube();
  if (saved?.clientId !== clientId) return { storage, rec: { clientId, ...EMPTY } };
  // Saved before sign-ins were encrypted.
  if (saved.refreshToken && !isSealed(saved.refreshToken)) {
    saved.refreshToken = seal(ctx.env, SIGN_IN, saved.refreshToken);
    await ctx.store.putYouTube(saved);
  }
  return { storage, rec: saved };
}

const clientReady = (s: AssetStorageRecord) => Boolean(s.drive?.clientId && s.drive.clientSecret);

function view(storage: AssetStorageRecord, rec: YouTubeRecord): YouTubeView {
  return {
    channels: clientReady(storage)
      ? accounts(rec).map((a) => ({ ...a.channel, email: a.email, connectedAt: a.connectedAt, playlists: a.playlists, error: a.error }))
      : [],
    clientReady: clientReady(storage),
    connected: Boolean(clientReady(storage) && rec.refreshToken && rec.channel),
    channel: rec.channel,
    email: rec.email,
    connectedAt: rec.connectedAt,
    playlists: Boolean(rec.playlists),
    error: rec.error,
  };
}

/** GET /api/v1/assets/youtube: the connected channels, without its secrets. */
export const getYouTube: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const { storage, rec } = await loadYouTube(ctx);
  return ok(view(storage, rec));
};

/** POST /api/v1/assets/youtube/disconnect {channelId?}: forgets a channel's sign-in (the default one's). Videos stay on YouTube. */
export const disconnectYouTube: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const id = channelId(obj(readJson(req, MAX_BODY)));
  const { storage, rec } = await loadYouTube(ctx);
  const gone = youtubeAccount(rec, { channelId: id });
  // Not revoked at Google: that would end the Drive sign-in of the same client too.
  const left = accounts(rec).filter((a) => a !== gone && a.channel.id !== gone?.channel.id);
  const next: YouTubeRecord = left.length ? withAccounts(rec, left) : { clientId: rec.clientId, ...EMPTY };
  await putChannels(ctx, rec, next);
  return ok(view(storage, next));
};

/** POST /api/v1/assets/youtube/default {channelId}: the channel uploads go to unless another is picked. */
export const defaultYouTube: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const id = channelId(obj(readJson(req, MAX_BODY)));
  if (!id) throw new HttpError(400, 'channelId is required');
  const { storage, rec } = await loadYouTube(ctx);
  const main = youtubeAccount(rec, { channelId: id });
  if (!main) throw new HttpError(404, "That channel isn't connected");
  const next = withAccounts(rec, [main, ...accounts(rec).filter((a) => a.channel.id !== id)]);
  await putChannels(ctx, rec, next);
  return ok(view(storage, next));
};

function channelId(b: Record<string, unknown>): string | undefined {
  if (b.channelId === undefined) return undefined;
  if (typeof b.channelId !== 'string' || !b.channelId) throw new HttpError(400, 'channelId must be text');
  return b.channelId;
}

/** Saves the channels. With another default, a batch's list of files is dropped: it was compared with the old one's videos. */
async function putChannels(ctx: Ctx, before: YouTubeRecord, next: YouTubeRecord): Promise<void> {
  await ctx.store.putYouTube(next);
  if (before.channel && before.channel.id !== next.channel?.id) await ctx.store.deleteYouTubeDoc('scan');
}

/**
 * GET /api/v1/assets/youtube/connect?playlists=1&tab=1: sends the browser to Google to pick a
 * channel, and to allow playlists when asked for. A channel that's new here is added to the others.
 * `tab`: from the upload dialog, in a tab of its own, which ends on a page that says to close it.
 */
export const connectYouTube: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const { storage, rec } = await loadYouTube(ctx);
  if (!clientReady(storage)) throw new HttpError(409, 'Save the OAuth client ID and secret in Settings first');
  const value = randomBytes(24).toString('base64url');
  const q = query(req);
  const tab = q.get('tab') === '1';
  await ctx.store.putYouTube({ ...rec, state: { value, expiresAt: new Date(ctx.now().getTime() + STATE_MINUTES * 60_000).toISOString(), tab } });
  return {
    status: 302,
    body: null,
    headers: { location: youtubeAuthUrl(rec.clientId, googleRedirectUri(req, ctx), value, q.get('playlists') === '1' || (!tab && Boolean(rec.playlists))) },
  };
};

const backTo = (req: Req, ctx: Ctx, tab: boolean, outcome: string, more: Record<string, string>) => ({
  status: 302,
  body: null,
  headers: {
    location: `${publicOrigin(req, ctx.env)}${tab ? '/youtube-connected' : '/settings'}?${new URLSearchParams({ youtube: outcome, ...more }).toString()}${tab ? '' : '#youtube'}`,
  },
});

/**
 * GET /api/v1/assets/drive/callback: where Google sends the browser back, for YouTube and Drive
 * alike, so the Google client needs one redirect address. The one-time state (see driveCallback)
 * says which of the two it was; anything that isn't YouTube's goes on to Drive's.
 */
export const googleCallback: Handler = async (req, ctx) => {
  const q = query(req);
  const { storage, rec } = await loadYouTube(ctx);
  const state = q.get('state');
  if (!state || rec.state?.value !== state) return driveCallback(req, ctx);
  const tab = Boolean(rec.state.tab);
  const late = rec.state.expiresAt < ctx.now().toISOString();
  const failed = (why: string) => backTo(req, ctx, tab, 'error', { why: why.slice(0, 300) });
  await ctx.store.putYouTube({ ...rec, state: null });
  if (late) return failed('That sign-in was out of date; press Connect YouTube again');
  if (q.get('error')) return failed(q.get('error') === 'access_denied' ? 'You said no on the Google page' : q.get('error')!);
  try {
    const { clientId, clientSecret } = storage.drive!;
    const { refreshToken, email, scope } = await driveExchange(clientId, clientSecret, q.get('code') ?? '', googleRedirectUri(req, ctx));
    if (!youtubeScopesGiven(scope)) return failed("Google's page has a box for each thing it asks: connect again and tick both YouTube ones");
    const channel = await new YouTubeClient({ clientId, clientSecret, refreshToken }).channel();
    if (!channel) return failed('This Google account has no YouTube channel yet: make one on YouTube first');
    const account: YouTubeAccount = {
      channel,
      refreshToken: seal(ctx.env, SIGN_IN, refreshToken),
      playlists: youtubePlaylistsGiven(scope),
      email,
      connectedAt: ctx.now().toISOString(),
      error: null,
    };
    // Read again: Google took a while to answer. A channel that's here already keeps its place.
    const now = (await loadYouTube(ctx)).rec;
    const all = accounts(now);
    const known = all.some((a) => a.channel.id === channel.id);
    await ctx.store.putYouTube(withAccounts(now, known ? all.map((a) => (a.channel.id === channel.id ? account : a)) : [...all, account]));
    return backTo(req, ctx, tab, 'connected', { channel: channel.title });
  } catch (e) {
    return failed((e as Error).message);
  }
};

/** Keeps that YouTube refused a channel's sign-in, for Settings to show. */
export async function noteYouTubeSignIn(ctx: Ctx, error: string, which: WhichChannel = {}): Promise<void> {
  const { rec } = await loadYouTube(ctx);
  const refused = youtubeAccount(rec, which)?.channel.id;
  await ctx.store.putYouTube(
    withAccounts(
      rec,
      accounts(rec).map((a) => (a.channel.id === refused ? { ...a, error } : a)),
    ),
  );
}

export async function confirmYouTubeTest(ctx: Ctx, yes: boolean): Promise<void> {
  const { rec } = await loadYouTube(ctx);
  await ctx.store.putYouTube({ ...rec, testConfirmedAt: yes ? ctx.now().toISOString() : null });
}

export async function connectedYouTube(ctx: Ctx, which: WhichChannel = {}) {
  const { storage, rec } = await loadYouTube(ctx);
  const account = clientReady(storage) ? youtubeAccount(rec, which) : undefined;
  if (!account) {
    const named = which.channelId || which.channel;
    throw new HttpError(
      409,
      named ? `${which.channel ?? 'That channel'} isn't connected any more: connect it again in Settings` : "YouTube isn't connected: connect it in Settings",
    );
  }
  const { clientId, clientSecret } = storage.drive!;
  const refreshToken = unseal(ctx.env, SIGN_IN, account.refreshToken);
  if (!refreshToken) throw new HttpError(409, "The saved YouTube sign-in can't be read any more: connect YouTube again in Settings");
  return { storage, channel: account.channel, client: new YouTubeClient({ clientId, clientSecret, refreshToken }) };
}

/** Runs a YouTube call; a failed sign-in is kept for Settings to show. */
export async function withYouTube<T>(ctx: Ctx, fn: () => Promise<T>, which: WhichChannel = {}): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof YouTubeError)) throw e;
    if (e.kind === 'signIn') {
      await noteYouTubeSignIn(ctx, e.message, which);
      throw new HttpError(409, `${e.message}. Connect YouTube again in Settings.`);
    }
    throw new HttpError(e.kind === 'other' ? 502 : 409, e.message);
  }
}

/**
 * Saves only the YouTube side of an asset. Read again first: a part takes seconds, and the owner
 * may have renamed or moved the asset meanwhile.
 */
async function save(ctx: Ctx, id: string, change: (a: Stored) => Partial<Stored>): Promise<Stored> {
  const now = await mustGet(ctx, id);
  const next = { ...now, ...change(now) };
  await ctx.store.putAsset(next);
  return next;
}
const ENDED: Partial<Stored> = { youtubeUpload: undefined, youtubeSession: undefined };

function input(b: Record<string, unknown>): YouTubeUploadInput {
  for (const k of ['title', 'description', 'privacy']) if (typeof b[k] !== 'string') throw new HttpError(400, `${k} must be text`);
  if (!Array.isArray(b.tags) || b.tags.some((t) => typeof t !== 'string')) throw new HttpError(400, 'tags must be a list of text');
  for (const k of ['madeForKids', 'syntheticMedia']) if (typeof b[k] !== 'boolean') throw new HttpError(400, `${k} must be true or false`);
  const d = {
    id: assetId(b.id),
    title: (b.title as string).trim(),
    description: (b.description as string).trim(),
    tags: [...new Set((b.tags as string[]).map((t) => t.trim()).filter(Boolean))],
    privacy: b.privacy as YouTubeUploadInput['privacy'],
    madeForKids: b.madeForKids as boolean,
    syntheticMedia: b.syntheticMedia as boolean,
  };
  const wrong = checkYouTubeDetails(d);
  if (wrong) throw new HttpError(400, wrong);
  return d;
}

/** POST /api/v1/assets/youtube/upload: starts an upload of the asset's current file. */
export const startYouTubeUpload: Handler = async (req, ctx) => {
  const by = requireOwnerWrite(req, ctx).login;
  const b = obj(readJson(req, MAX_BODY));
  const d = input(b);
  const asset = await mustGet(ctx, d.id);
  if (asset.kind !== 'video') throw new HttpError(400, 'Only videos go to YouTube');
  if (asset.status !== 'ready') throw new HttpError(409, "That asset's upload hasn't finished");
  if (asset.youtubeUpload) throw new HttpError(409, 'This video is already on its way to YouTube: resume or stop that upload first');
  const { client, channel } = await connectedYouTube(ctx, { channelId: channelId(b) });
  if ((await readDay(ctx)).count >= YOUTUBE_BATCH.mostPerDay) throw new HttpError(409, "Today's uploads to YouTube are used up (99 a day); try again tomorrow");
  await countUpload(ctx);
  const session = await withYouTube(ctx, () => client.start(d, asset.bytes, asset.contentType), { channelId: channel.id });
  const next = await save(ctx, asset.id, () => ({
    youtubeSession: session,
    youtubeUpload: {
      title: d.title,
      privacy: d.privacy,
      channel: channel.title,
      channelId: channel.id,
      version: asset.version ?? 1,
      bytes: asset.bytes,
      sent: 0,
      by,
      startedAt: ctx.now().toISOString(),
    },
  }));
  return ok({ asset: out(next), done: false } satisfies YouTubeUploadResponse, 201);
};

/**
 * POST /api/v1/assets/youtube/part {id, startedAt}: sends the next part; call it until `done`. It
 * asks YouTube what it has first, so an upload goes on after a lost answer, a reload or a day.
 */
export const sendYouTubePart: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const b = obj(readJson(req, MAX_BODY));
  const asset = await mustGet(ctx, assetId(b.id));
  const up = asset.youtubeUpload;
  const session = asset.youtubeSession;
  if (!up || !session || up.startedAt !== b.startedAt) {
    // Its last answer got lost: it's done.
    if (asset.youtube?.some((v) => v.startedAt === b.startedAt)) return ok({ asset: out(asset), done: true } satisfies YouTubeUploadResponse);
    throw new HttpError(409, 'That upload to YouTube was stopped');
  }
  const { client, storage } = await connectedYouTube(ctx, up);
  let at: UploadProgress;
  try {
    at = await client.status(session, up.bytes);
    if ('sent' in at) {
      const { sent } = at;
      const end = Math.min(up.bytes, sent + ASSET_LIMITS.partBytes);
      const chunk = await readVersion(ctx, storage, asset, up.version, { start: sent, end: end - 1 });
      if (!chunk) throw new HttpError(409, 'The version of the file being uploaded is gone; stop this upload and start again');
      if (chunk.bytes.length !== end - sent) throw new HttpError(502, `Read ${chunk.bytes.length} bytes of the file, not ${end - sent}; try again`);
      at = await client.put(session, sent, chunk.bytes, up.bytes);
    }
  } catch (e) {
    if (e instanceof YouTubeError && e.kind === 'gone') {
      await save(ctx, asset.id, () => ENDED);
      throw new HttpError(409, 'YouTube no longer has this upload; start it again');
    }
    return withYouTube(ctx, () => Promise.reject(e as Error), up);
  }
  if ('sent' in at) {
    const { sent } = at;
    const next = await save(ctx, asset.id, (a) => (a.youtubeUpload?.startedAt === up.startedAt ? { youtubeUpload: { ...a.youtubeUpload, sent } } : {}));
    return ok({ asset: out(next), done: false } satisfies YouTubeUploadResponse);
  }
  const { videoId, privacy } = at.video;
  const video: AssetYouTubeVideo = {
    videoId,
    title: up.title,
    privacy: privacy ?? up.privacy,
    channel: up.channel,
    version: up.version,
    by: up.by,
    at: ctx.now().toISOString(),
    startedAt: up.startedAt,
  };
  const next = await save(ctx, asset.id, (a) => ({
    ...(a.youtubeUpload?.startedAt === up.startedAt ? ENDED : {}),
    youtube: [video, ...(a.youtube ?? []).filter((v) => v.videoId !== videoId)],
  }));
  return ok({ asset: out(next), done: true } satisfies YouTubeUploadResponse);
};

/** POST /api/v1/assets/youtube/stop {id, startedAt}: gives up an unfinished upload. Nothing shows on the channel. */
export const stopYouTubeUpload: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const b = obj(readJson(req, MAX_BODY));
  const next = await save(ctx, assetId(b.id), (a) => (a.youtubeUpload?.startedAt === b.startedAt ? ENDED : {}));
  return ok({ asset: out(next), done: !next.youtubeUpload } satisfies YouTubeUploadResponse);
};

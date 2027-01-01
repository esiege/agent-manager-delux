// YouTube for the Assets tab (shared/src/youtube.ts): the OAuth sign-in and resumable uploads, a
// part at a time. Plain REST (https://developers.google.com/youtube/v3/docs), like drive.ts.

import { YOUTUBE_PRIVACIES, type YouTubeDetails, type YouTubePrivacy } from '@agent-manager-delux/shared';
import { DriveError, forgetGoogleToken, googleAccessToken, googleAuthUrl, type DriveCredentials } from './drive';

const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos';
const API = 'https://www.googleapis.com/youtube/v3';
const CHANNELS = `${API}/channels`;
const TIMEOUT_MS = 30_000;

const UPLOAD_SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
const READ_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
/** Google has no narrower permission for playlists: this one could also change videos, which the code never does. */
const PLAYLIST_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
/** Upload videos, and read which channel it is. Not enough to change or delete anything. */
export const YOUTUBE_SCOPES = ['openid', 'email', UPLOAD_SCOPE, READ_SCOPE];

export class YouTubeError extends Error {
  constructor(
    message: string,
    /**
     * signIn: connect again. gone: YouTube no longer knows this upload. limit: no more today.
     * setup: wrong for every video until the owner changes something. refused: trying again won't help.
     */
    readonly kind: 'signIn' | 'gone' | 'limit' | 'setup' | 'refused' | 'other' = 'other',
  ) {
    super(message);
  }
}

/** Google's page; it asks which account each time, since another channel may be another account's. */
export const youtubeAuthUrl = (clientId: string, redirectUri: string, state: string, playlists: boolean) =>
  googleAuthUrl(clientId, redirectUri, state, playlists ? [...YOUTUBE_SCOPES, PLAYLIST_SCOPE] : YOUTUBE_SCOPES, false, 'select_account consent');

export const youtubePlaylistsGiven = (scope: string) => scope.split(' ').includes(PLAYLIST_SCOPE);

/** The boxes on Google's page can be unticked one by one. */
export const youtubeScopesGiven = (scope: string) => [UPLOAD_SCOPE, READ_SCOPE].every((s) => scope.split(' ').includes(s));

const WHY: Record<string, string> = {
  accessNotConfigured: "The YouTube Data API v3 isn't turned on in your Google Cloud project. Turn it on, wait a few minutes, and try again",
  quotaExceeded: "Today's YouTube uploads for your Google Cloud project are used up; try again tomorrow",
  uploadLimitExceeded: 'YouTube says this channel has uploaded as many videos as it may for now; try again tomorrow',
  youtubeSignupRequired: 'This Google account has no YouTube channel yet: make one on YouTube first',
  forbidden: "YouTube doesn't allow this channel to upload that",
};

export interface UploadedVideo {
  videoId: string;
  privacy: YouTubePrivacy | null;
}
const KIND: Record<string, YouTubeError['kind']> = {
  quotaExceeded: 'limit',
  uploadLimitExceeded: 'limit',
  accessNotConfigured: 'setup',
  youtubeSignupRequired: 'setup',
};

export interface ChannelVideo {
  videoId: string;
  title: string;
  fileName: string | null;
}
/** How long reading the channel's list may take: the hosting ends a call at 45 seconds. */
const LIST_BUDGET_MS = 25_000;

/** Where an upload is: bytes YouTube has, or the finished video. */
export type UploadProgress = { sent: number } | { video: UploadedVideo };

export class YouTubeClient {
  constructor(private readonly creds: DriveCredentials) {}

  private async call(url: string, init: { method?: string; headers?: Record<string, string>; body?: string | Buffer }): Promise<Response> {
    let token: string;
    try {
      token = await googleAccessToken(this.creds);
    } catch (e) {
      if (e instanceof DriveError) throw new YouTubeError(e.message, e.signIn ? 'signIn' : 'other');
      throw e;
    }
    // A 308 here means "send more", not a redirect.
    const res = await fetch(url, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${token}`, ...init.headers },
      body: init.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((e: Error) => {
      throw new YouTubeError(`Couldn't reach YouTube: ${e.name === 'TimeoutError' ? 'it took too long' : 'the connection failed'}`);
    });
    if (res.ok || res.status === 308) return res;
    const text = await res.text().catch(() => '');
    let why = `${res.status}`;
    let reason = '';
    try {
      const error = (JSON.parse(text) as { error?: { message?: string; errors?: { reason?: string }[] } }).error;
      why = error?.message?.replace(/<[^>]*>/g, '') ?? why;
      reason = error?.errors?.[0]?.reason ?? '';
    } catch {
      // Not JSON.
    }
    if (res.status === 401) {
      forgetGoogleToken(this.creds);
      throw new YouTubeError(`YouTube refused the sign-in: ${why}`, 'signIn');
    }
    const refused = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
    throw new YouTubeError(
      WHY[reason] ?? `YouTube answered ${res.status}: ${why}`.slice(0, 300),
      KIND[reason] ?? (res.status === 404 || res.status === 410 ? 'gone' : refused ? 'refused' : 'other'),
    );
  }

  /** The channel picked on Google's page, or null when the account has none. */
  async channel(): Promise<{ id: string; title: string } | null> {
    const res = await this.call(`${CHANNELS}?${new URLSearchParams({ part: 'snippet', mine: 'true' }).toString()}`, {});
    const first = ((await res.json()) as { items?: { id: string; snippet?: { title?: string } }[] }).items?.[0];
    return first ? { id: first.id, title: first.snippet?.title ?? 'Your channel' } : null;
  }

  private async get<T>(what: string, params: Record<string, string>): Promise<T> {
    return (await (await this.call(`${API}/${what}?${new URLSearchParams(params).toString()}`, {})).json()) as T;
  }

  private async post<T>(what: string, part: string, body: unknown): Promise<T> {
    const res = await this.call(`${API}/${what}?${new URLSearchParams({ part }).toString()}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(body),
    });
    return (await res.json()) as T;
  }

  /** The channel's videos, newest first; `whole` is false when the time ran out before the end. */
  async uploads(channelId: string): Promise<{ videos: ChannelVideo[]; whole: boolean }> {
    const end = Date.now() + LIST_BUDGET_MS;
    const videos: ChannelVideo[] = [];
    // A channel's uploads are a playlist with its id, UU in place of UC.
    const playlistId = channelId.replace(/^UC/, 'UU');
    let pageToken = '';
    do {
      if (Date.now() > end) return { videos, whole: false };
      const page = await this.get<{ nextPageToken?: string; items?: { snippet?: { title?: string }; contentDetails?: { videoId?: string } }[] }>(
        'playlistItems',
        {
          part: 'snippet,contentDetails',
          playlistId,
          maxResults: '50',
          ...(pageToken ? { pageToken } : {}),
        },
      ).catch((e: Error) => {
        // A channel with no videos has no such playlist yet.
        if (e instanceof YouTubeError && e.kind === 'gone' && !pageToken) return {} as { nextPageToken?: string; items?: never[] };
        throw e;
      });
      const found = (page.items ?? []).flatMap((i) =>
        i.contentDetails?.videoId ? [{ videoId: i.contentDetails.videoId, title: i.snippet?.title ?? '' }] : [],
      );
      // The file's name catches videos renamed since. Only the owner gets it; without it, titles do.
      const files = found.length
        ? await this.get<{ items?: { id: string; fileDetails?: { fileName?: string } }[] }>('videos', {
            part: 'fileDetails',
            id: found.map((v) => v.videoId).join(','),
            maxResults: '50',
          }).catch(() => ({ items: [] }))
        : { items: [] };
      const names = new Map((files.items ?? []).map((v) => [v.id, v.fileDetails?.fileName ?? null]));
      videos.push(...found.map((v) => ({ ...v, fileName: names.get(v.videoId) ?? null })));
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    return { videos, whole: true };
  }

  /** Who can watch a video now, or null when YouTube doesn't list it (yet). */
  async privacyOf(videoId: string): Promise<YouTubePrivacy | null> {
    const { items } = await this.get<{ items?: { status?: { privacyStatus?: string } }[] }>('videos', { part: 'status', id: videoId });
    return YOUTUBE_PRIVACIES.find((p) => p === items?.[0]?.status?.privacyStatus) ?? null;
  }

  async playlists(): Promise<{ id: string; title: string }[]> {
    const out: { id: string; title: string }[] = [];
    let pageToken = '';
    do {
      const page = await this.get<{ nextPageToken?: string; items?: { id: string; snippet?: { title?: string } }[] }>('playlists', {
        part: 'snippet',
        mine: 'true',
        maxResults: '50',
        ...(pageToken ? { pageToken } : {}),
      });
      out.push(...(page.items ?? []).map((p) => ({ id: p.id, title: p.snippet?.title ?? p.id })));
      pageToken = page.nextPageToken ?? '';
    } while (pageToken && out.length < 500);
    return out;
  }

  async createPlaylist(title: string, privacy: YouTubePrivacy): Promise<{ id: string; title: string }> {
    const { id } = await this.post<{ id: string }>('playlists', 'snippet,status', { snippet: { title }, status: { privacyStatus: privacy } });
    return { id, title };
  }

  async addToPlaylist(playlistId: string, videoId: string): Promise<void> {
    await this.post('playlistItems', 'snippet', { snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } });
  }

  /** Starts an upload; answers the address its parts go to. */
  async start(d: YouTubeDetails, bytes: number, contentType: string): Promise<string> {
    const res = await this.call(`${UPLOAD}?${new URLSearchParams({ uploadType: 'resumable', part: 'snippet,status' }).toString()}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(bytes), 'x-upload-content-type': contentType },
      body: JSON.stringify({
        snippet: { title: d.title, description: d.description, ...(d.tags.length ? { tags: d.tags } : {}) },
        // Privacy always goes along: YouTube's default is public.
        status: { privacyStatus: d.privacy, selfDeclaredMadeForKids: d.madeForKids, containsSyntheticMedia: d.syntheticMedia },
      }),
    });
    const session = res.headers.get('location');
    if (!session) throw new YouTubeError('YouTube started no upload; try again');
    return session;
  }

  private async progress(res: Response): Promise<UploadProgress> {
    if (res.status === 308) {
      const last = /bytes=0-(\d+)/.exec(res.headers.get('range') ?? '')?.[1];
      return { sent: last === undefined ? 0 : Number(last) + 1 };
    }
    const v = (await res.json().catch(() => ({}))) as { id?: string; status?: { privacyStatus?: string } };
    if (!v.id) throw new YouTubeError("YouTube finished the upload but didn't say which video it is; look in YouTube Studio");
    const privacy = YOUTUBE_PRIVACIES.find((p) => p === v.status?.privacyStatus) ?? null;
    return { video: { videoId: v.id, privacy } };
  }

  /** What YouTube has of an upload. */
  async status(session: string, total: number): Promise<UploadProgress> {
    return this.progress(await this.call(session, { method: 'PUT', headers: { 'content-length': '0', 'content-range': `bytes */${total}` } }));
  }

  async put(session: string, start: number, bytes: Buffer, total: number): Promise<UploadProgress> {
    return this.progress(
      await this.call(session, {
        method: 'PUT',
        headers: { 'content-length': String(bytes.length), 'content-range': `bytes ${start}-${start + bytes.length - 1}/${total}` },
        body: bytes,
      }),
    );
  }
}

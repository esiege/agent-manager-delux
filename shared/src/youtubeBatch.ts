// Many videos to YouTube at once, from a folder on one of the owner's PCs. The owner has a PC look
// in a folder, picks videos, and starts a batch with one description, tags and so on for all; each
// title is its file's name. The PC sends the files straight to YouTube (agentctl youtube run), so
// nothing goes through the manager's storage and no page has to stay open. The manager keeps the
// queue and the sign-in: a PC only gets the address of the one upload it is doing.

import { YOUTUBE_LIMITS, checkYouTubeDetails, type YouTubePrivacy } from './youtube';

export const YOUTUBE_BATCH = {
  /** Videos a batch starts per day (Pacific time, when YouTube's day turns): under YouTube's 100. */
  perDay: 95,
  /** Every upload of the day, single ones from the Assets tab included. */
  mostPerDay: 99,
  files: 2000,
  /** A list of files older than this is read again before a batch starts. */
  scanHours: 6,
  /** This many failures in a row pause the batch: it's likely the same problem for all. */
  failuresInARow: 3,
  partBytes: 8 * 1024 * 1024,
} as const;

const TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  ts: 'video/mp2t',
  mts: 'video/mp2t',
  m2ts: 'video/mp2t',
  '3gp': 'video/3gpp',
  ogv: 'video/ogg',
};
const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** The type of a finished video file by its name, or null: not a video, or a download's leftover (.part, .temp). */
export function batchVideoType(path: string): string | null {
  const name = baseName(path);
  if (name.startsWith('.') || /\.(part|temp|tmp|ytdl|crdownload|download)(\.|-|$)/i.test(name)) return null;
  return TYPES[name.split('.').pop()!.toLowerCase()] ?? null;
}

/** A video's title: its file's name, without the ending and what YouTube doesn't take. */
export function batchTitle(path: string): string {
  const name = baseName(path);
  const title = name
    .replace(/\.[A-Za-z0-9]+$/, '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...(title || name)].slice(0, YOUTUBE_LIMITS.titleLength).join('').slice(0, YOUTUBE_LIMITS.titleLength).trim();
}

export interface YouTubeScanFile {
  /** Inside the folder, with forward slashes. */
  path: string;
  bytes: number;
  modifiedAt: string;
  /** Left out of a batch: it's on YouTube, or in a batch, already. */
  skip?: { why: 'uploaded' | 'queued'; videoId?: string };
}

export interface YouTubeScan {
  id: string;
  machine: string;
  folder: string;
  askedAt: string;
  status: 'asked' | 'done' | 'failed';
  error: string | null;
  doneAt: string | null;
  files: YouTubeScanFile[];
  /** Files that aren't finished videos, .part files among them. */
  ignored: number;
  /** False: the channel's own list couldn't be read to the end, so only what the manager uploaded was compared. */
  channelChecked: boolean;
}

/** What every video of a batch gets. */
export interface YouTubeBatchSettings {
  description: string;
  tags: string[];
  privacy: YouTubePrivacy;
  madeForKids: boolean;
  syntheticMedia: boolean;
  playlist: { id: string; title: string } | null;
}

export type YouTubeBatchState = 'running' | 'paused' | 'stopped' | 'finished';

export interface YouTubeBatch {
  id: string;
  machine: string;
  folder: string;
  by: string;
  createdAt: string;
  state: YouTubeBatchState;
  /** Why it was paused, when the manager did it. */
  why: string | null;
  settings: YouTubeBatchSettings;
  channel: string;
  /** Missing on batches from before there could be several channels. */
  channelId?: string;
  count: number;
  bytes: number;
  /** Failed videos from before this are tried again. */
  retryAt?: string;
}

export type YouTubeBatchItemStatus = 'queued' | 'uploading' | 'done' | 'skipped' | 'failed';

export interface YouTubeBatchItem {
  /** Its place in the batch. */
  n: number;
  path: string;
  bytes: number;
  modifiedAt: string;
  title: string;
  status: YouTubeBatchItemStatus;
  sent: number;
  at: string | null;
  error?: string;
  videoId?: string;
  privacy?: YouTubePrivacy;
  /** Uploaded, but it couldn't be added to the playlist. */
  playlistError?: string;
}

export interface YouTubeBatchView extends YouTubeBatch {
  items: YouTubeBatchItem[];
  /** When its PC last said something about it. */
  seenAt: string | null;
}

/** GET /api/v1/youtube/batches */
export interface YouTubeBatchesView {
  now: string;
  connected: boolean;
  channel: string | null;
  /** The sign-in may add videos to playlists. */
  playlistsAllowed: boolean;
  /** When the owner said a single test video wasn't locked to private; batches wait for it. */
  testConfirmedAt: string | null;
  machines: { machine: string; why: string | null }[];
  scan: YouTubeScan | null;
  batches: YouTubeBatchView[];
  today: { count: number; most: number; waitUntil: string | null; why: string | null };
}

/** POST /api/v1/youtube/batches */
export interface YouTubeBatchInput extends Omit<YouTubeBatchSettings, 'playlist'> {
  scan: string;
  paths: string[];
  /** An existing playlist, or a new one by name. */
  playlist: { id: string; title: string } | { create: string } | null;
}

/** POST /api/v1/youtube/batches/control */
export interface YouTubeBatchControl {
  id: string;
  action: 'pause' | 'resume' | 'stop' | 'retry';
}

/** What's wrong with a batch's settings, in a sentence, or null. */
export const checkYouTubeBatch = (s: Omit<YouTubeBatchSettings, 'playlist'>): string | null => checkYouTubeDetails({ ...s, title: 'x' });

// ---- Between the manager and the PC (machine key) ----

/** POST /api/v1/youtube/pc/next {machine}: what the PC does next. */
export type YouTubePcWork =
  | { do: 'scan'; id: string; folder: string }
  | { do: 'upload'; batch: string; folder: string; item: Pick<YouTubeBatchItem, 'n' | 'path' | 'bytes' | 'modifiedAt'> }
  /** Ask again after this many seconds: paused, or the day's uploads are used up. */
  | { do: 'wait'; seconds: number }
  | { do: 'again' }
  | { do: 'nothing' };

/** POST /api/v1/youtube/pc/begin {machine, batch, n, restart?}: where this one file's parts go. */
export type YouTubePcBegin = { upload: string } | { skip: true };

/** POST /api/v1/youtube/pc/report */
export interface YouTubePcReport {
  machine: string;
  batch: string;
  n: number;
  sent?: number;
  done?: { videoId: string; privacy: string | null };
  /** `limit`: YouTube's daily limit. `all`: it would go wrong for every video. */
  failed?: { error: string; kind: 'file' | 'limit' | 'all' };
}

// ---- YouTube's day ----

const pacific = (d: Date) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return { day: `${p.year}-${p.month}-${p.day}`, seconds: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second) };
};

/** The day it is for YouTube's limits, which turn at midnight Pacific time. */
export const youtubeDay = (d: Date) => pacific(d).day;

/** Five minutes into YouTube's next day. */
export function nextYoutubeDay(d: Date): Date {
  const { day, seconds } = pacific(d);
  let at = new Date(d.getTime() + (86_400 - seconds + 300) * 1000);
  // The day the clocks go back has 25 hours.
  while (youtubeDay(at) === day) at = new Date(at.getTime() + 3_600_000);
  return at;
}

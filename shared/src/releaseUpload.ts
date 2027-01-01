// A release's file (a game build's zip) going to Google Drive after the release is announced:
// agentctl release "<version>" --upload <file>. The release is on the Releases tab at once, and a
// process of its own on that PC sends the file straight to Drive, through an address the manager
// gives for that one file. The owner can cancel it there and start it again later: Drive keeps what
// it has for about a week, so it goes on where it was.
//
// The PC's reports and the owner's word are kept apart (api/src/handlers/releaseUpload.ts), so a
// report on its way never undoes a cancel. Which file it is stays on the PC: the manager knows its
// name and size, never its path.

export const RELEASE_UPLOAD = {
  nameLength: 200,
  noteLength: 300,
  /** Drive takes parts in multiples of 256 KB. */
  partBytes: 32 * 1024 * 1024,
  /** How often the PC says how far it is, and hears of a cancel. */
  sayEveryMs: 5000,
  /** No word for this long while uploading: the PC is off, asleep or offline. */
  quietMs: 3 * 60_000,
} as const;

/** 'waiting': for its PC to start it, or start it again. */
export type ReleaseUploadState = 'waiting' | 'uploading' | 'cancelled' | 'failed' | 'done';

export interface ReleaseUpload {
  /** This upload: a new file for the same release is another one. */
  run: string;
  state: ReleaseUploadState;
  fileName: string;
  bytes: number;
  /** Bytes Drive has. */
  sent: number;
  /** Lately; null before it's known. */
  bytesPerSecond: number | null;
  /** The time it spent uploading, waits and cancels left out. */
  activeMs: number;
  /** What holds it up now ("Google Drive answered 429, trying again"), or why it failed. */
  note: string | null;
  /** The release had no link of its own: it links to this file once that's up. */
  isRelease: boolean;
  createdAt: string;
  updatedAt: string;
  /** In Drive, once it's done. */
  url?: string;
}

/** The owner's word on an upload. */
export interface ReleaseUploadSaid {
  run: string;
  want: 'stop' | 'go';
  at: string;
}

/** With a release as it's announced: the file to come. */
export interface ReleaseUploadInput {
  fileName: string;
  bytes: number;
}

/** POST /api/v1/releases/upload, by the owner. */
export interface ReleaseUploadOwnerInput {
  id: string;
  run: string;
  want: 'stop' | 'go';
}

/** POST /api/v1/releases/upload/pc, by the PC sending the file. */
export type ReleaseUploadPcInput = { id: string; run: string } & (
  | { do: 'ask' }
  /** `restart`: Drive dropped the last address. */
  | { do: 'begin'; restart?: boolean }
  | { do: 'report'; sent: number; bytesPerSecond?: number | null; note?: string | null }
  | { do: 'done'; fileId: string }
  | { do: 'failed'; error: string }
);

/** `go` false: stop for now. `gone`: for good, the release or this upload of it is no more, or is done. */
export interface ReleaseUploadPcResponse {
  go: boolean;
  gone?: boolean;
  /** For begin: where the file goes. Anyone with it can send that one file, so it's never logged. */
  address?: string;
}

/** How it stands: what the PC last said, under what the owner said since. */
export function releaseUploadNow(u: ReleaseUpload, said: ReleaseUploadSaid | null): ReleaseUpload {
  if (!said || said.run !== u.run || u.state === 'done') return u;
  if (said.want === 'stop') return { ...u, state: 'cancelled', bytesPerSecond: null, note: null };
  // Started again, and its PC hasn't taken it up yet.
  return said.at >= u.updatedAt ? { ...u, state: 'waiting', bytesPerSecond: null, note: null, updatedAt: said.at } : u;
}

export const releaseUploadActive = (u: Pick<ReleaseUpload, 'state'> | null | undefined): boolean => u?.state === 'waiting' || u?.state === 'uploading';

/** Nothing heard from its PC for a while, though it should be at it. */
export const releaseUploadQuiet = (u: ReleaseUpload, now: Date): boolean => releaseUploadActive(u) && now.getTime() - Date.parse(u.updatedAt) > RELEASE_UPLOAD.quietMs;

/** Whole percents: 100 only once it's done. */
export const releaseUploadPercent = (u: Pick<ReleaseUpload, 'state' | 'sent' | 'bytes'>): number =>
  u.state === 'done' ? 100 : Math.min(99, Math.floor((u.sent / Math.max(1, u.bytes)) * 100));

/** Milliseconds left at its speed lately; null when that isn't known. */
export const releaseUploadLeftMs = (u: ReleaseUpload): number | null =>
  u.state === 'uploading' && u.bytesPerSecond ? ((u.bytes - u.sent) / u.bytesPerSecond) * 1000 : null;

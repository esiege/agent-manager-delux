// Uploading a batch of videos from this PC to YouTube (shared/src/youtubeBatch.ts): agentctl youtube
// run, with no window. The heartbeat starts it when the manager has a folder to list or a batch for
// this PC, and it asks what's next until there's nothing left. The YouTube sign-in never comes here:
// for each file the manager gives an address that takes that one upload. It isn't logged either.
// YouTube keeps what it has of a file, so an upload goes on where it was after a restart.

import { execFileSync, spawn } from 'node:child_process';
import { closeSync, openSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  YOUTUBE_BATCH,
  batchVideoType,
  type YouTubePcBegin,
  type YouTubePcReport,
  type YouTubePcWork,
  type YouTubeScanFile,
} from '@agent-manager-delux/shared';
import type { Config } from './config';
import { logLine, readJsonFile } from './files';
import { paths } from './paths';
import { isAlive } from './proc';
import { SendError, post } from './send';

const PART_WAIT_MS = 10 * 60_000;
const SAY_EVERY_MS = 30_000;
/** A file changed this recently may still be being written. */
const SETTLED_MS = 60_000;
const RETRY_MOST_MS = 5 * 60_000;

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const youtubeTiming = { wait, now: () => Date.now(), isUpload: (u: string) => /^https:\/\/([\w-]+\.)*googleapis\.com\//.test(u) };

// ---- One at a time on this PC ----

const lockFile = () => join(paths.sessions(), '..', 'youtube.lock');

export function youtubeRunning(): boolean {
  const pid = readJsonFile<number>(lockFile());
  return typeof pid === 'number' && isAlive(pid);
}

function takeLock(): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockFile(), 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch {
      if (youtubeRunning()) return false;
      try {
        unlinkSync(lockFile());
      } catch {
        return false;
      }
    }
  }
  return false;
}

/** The heartbeat's part: starts the uploader unless it's running. Needs messages on, as anything the owner starts here from the site. */
export function startYouTube(config: Config): void {
  if (!config.messages || youtubeRunning()) return;
  spawn(process.execPath, [process.argv[1] ?? paths.script(), 'youtube', 'run'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

// ---- After a restart of the PC ----

const RUN_ONCE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce';
const RUN_NAME = 'AgentManagerYouTube';

/**
 * While a batch isn't done, Windows starts the heartbeat at the next sign-in, which starts this
 * again. Windows removes the entry as it uses it, and the end of the batch does too.
 */
function atSignIn(on: boolean): void {
  if (process.platform !== 'win32') return;
  const command = `conhost.exe --headless "${process.execPath}" "${process.argv[1] ?? paths.script()}" daemon`;
  try {
    // Windows takes at most 260 characters here.
    if (on && command.length <= 260)
      execFileSync('reg', ['add', RUN_ONCE, '/v', RUN_NAME, '/d', command, '/f'], { windowsHide: true, stdio: 'ignore', timeout: 10_000 });
    if (!on) execFileSync('reg', ['delete', RUN_ONCE, '/v', RUN_NAME, '/f'], { windowsHide: true, stdio: 'ignore', timeout: 10_000 });
  } catch {
    // Taking out what isn't there fails; without it, the next session's heartbeat goes on with the batch.
  }
}

// ---- The folder ----

/** The finished videos in a folder and the folders in it, and how many other files there were. */
export async function listVideos(folder: string, now = Date.now()): Promise<{ files: YouTubeScanFile[]; ignored: number }> {
  const files: YouTubeScanFile[] = [];
  let ignored = 0;
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    const names = new Set(entries.map((e) => e.name.toLowerCase()));
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      if (e.isDirectory()) {
        await walk(join(dir, e.name), `${prefix}${e.name}/`);
        continue;
      }
      if (!e.isFile()) continue;
      const s = batchVideoType(e.name) && !names.has(`${e.name.toLowerCase()}.part`) ? await stat(join(dir, e.name)) : null;
      if (!s || s.size === 0 || now - s.mtimeMs < SETTLED_MS || files.length >= YOUTUBE_BATCH.files) ignored++;
      else files.push({ path: prefix + e.name, bytes: s.size, modifiedAt: s.mtime.toISOString() });
    }
  };
  await walk(folder, '');
  return { files, ignored };
}

async function scan(config: Config, work: Extract<YouTubePcWork, { do: 'scan' }>): Promise<void> {
  let body: object;
  try {
    body = await listVideos(work.folder);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    body = { error: code === 'ENOENT' ? `${config.machine} has no folder ${work.folder}` : `Couldn't read the folder: ${code ?? (e as Error).message}` };
  }
  // The manager also reads the channel's list before it answers.
  await post(config, '/youtube/pc/scan', { machine: config.machine, id: work.id, ...body }, 60_000);
}

// ---- One video ----

type Answer =
  | { sent: number }
  | { video: { videoId: string; privacy: string | null } }
  | { gone: true }
  | { later: string }
  | { failed: NonNullable<YouTubePcReport['failed']> };

/** Sends bytes of a file, or none to ask how far it is. */
async function put(upload: string, range: string, bytes: Buffer | null): Promise<Answer> {
  let res: Response;
  try {
    res = await fetch(upload, {
      method: 'PUT',
      headers: { 'content-range': range, ...(bytes ? {} : { 'content-length': '0' }) },
      body: bytes ? new Uint8Array(bytes) : undefined,
      redirect: 'manual', // A 308 here means "send more".
      signal: AbortSignal.timeout(PART_WAIT_MS),
    });
  } catch {
    // The error's text could hold the address.
    return { later: "couldn't reach YouTube" };
  }
  if (res.status === 308) {
    const last = /bytes=0-(\d+)/.exec(res.headers.get('range') ?? '')?.[1];
    return { sent: last === undefined ? 0 : Number(last) + 1 };
  }
  const body = (await res.json().catch(() => ({}))) as {
    id?: string;
    status?: { privacyStatus?: string };
    error?: { message?: string; errors?: { reason?: string }[] };
  };
  if (res.ok)
    return body.id
      ? { video: { videoId: body.id, privacy: body.status?.privacyStatus ?? null } }
      : { failed: { kind: 'all', error: "YouTube took the video but didn't say which it is: look in YouTube Studio before trying again" } };
  if (res.status === 404 || res.status === 410) return { gone: true };
  if (res.status >= 500 || res.status === 408 || res.status === 429) return { later: `YouTube answered ${res.status}` };
  const reason = body.error?.errors?.[0]?.reason ?? '';
  const error = `YouTube answered ${res.status}: ${(body.error?.message ?? 'no reason given').replace(/<[^>]*>|https?:\S+/g, '')}`.slice(0, 300);
  return {
    failed: {
      error,
      kind: reason === 'quotaExceeded' || reason === 'uploadLimitExceeded' ? 'limit' : res.status === 401 || res.status === 403 ? 'all' : 'file',
    },
  };
}

async function upload(config: Config, work: Extract<YouTubePcWork, { do: 'upload' }>): Promise<void> {
  const { item } = work;
  const ref = { machine: config.machine, batch: work.batch, n: item.n };
  const say = (r: Partial<YouTubePcReport>) => post<{ go: boolean }>(config, '/youtube/pc/report', { ...ref, ...r }, 60_000);
  if (item.path.split(/[\\/]/).includes('..') || !batchVideoType(item.path))
    return void (await say({ failed: { kind: 'file', error: "That isn't a video in the folder" } }));

  const file = await open(join(work.folder, item.path), 'r').catch(() => null);
  if (!file) return void (await say({ failed: { kind: 'file', error: 'The file is gone from the folder' } }));
  try {
    const changed = async () => {
      const s = await file.stat();
      return s.size !== item.bytes || s.mtime.toISOString() !== item.modifiedAt;
    };
    const total = item.bytes;
    let address: string | null = null;
    let sent: number | null = null;
    let restart = false;
    let tries = 0;
    let said = 0;
    for (;;) {
      if (await changed())
        return void (await say({ failed: { kind: 'file', error: 'The file changed since the folder was listed: look in the folder again' } }));
      if (!address) {
        const begun: YouTubePcBegin = await post<YouTubePcBegin>(config, '/youtube/pc/begin', { ...ref, ...(restart ? { restart } : {}) }, 60_000);
        if ('skip' in begun) return;
        if (!youtubeTiming.isUpload(begun.upload)) return void (await say({ failed: { kind: 'all', error: "The upload address isn't YouTube's" } }));
        address = begun.upload;
        sent = null;
      }
      let answer: Answer;
      if (sent === null) answer = await put(address, `bytes */${total}`, null);
      else {
        const part = Buffer.alloc(Math.min(YOUTUBE_BATCH.partBytes, total - sent));
        const { bytesRead } = await file.read(part, 0, part.length, sent);
        if (bytesRead !== part.length) return void (await say({ failed: { kind: 'file', error: "The file couldn't be read to its end" } }));
        answer = await put(address, `bytes ${sent}-${sent + part.length - 1}/${total}`, part);
      }
      if ('video' in answer) return void (await keepSaying(() => say({ done: (answer as Extract<Answer, { video: unknown }>).video })));
      if ('failed' in answer) return void (await say({ failed: answer.failed }));
      if ('gone' in answer) {
        if (restart) return void (await say({ failed: { kind: 'file', error: 'YouTube dropped this upload twice' } }));
        restart = true;
        address = null;
        continue;
      }
      if ('later' in answer) {
        logLine(`youtube: ${answer.later}, trying again`);
        await youtubeTiming.wait(Math.min(RETRY_MOST_MS, 5000 * 2 ** tries++));
        // It may have got some of the part: ask.
        sent = null;
      } else {
        sent = answer.sent;
        tries = 0;
      }
      if (youtubeTiming.now() - said > SAY_EVERY_MS) {
        said = youtubeTiming.now();
        // Paused or stopped: what YouTube has stays there for when it goes on.
        const { go } = await say({ sent: sent ?? 0 }).catch((e: Error) => {
          if (e instanceof SendError && e.status && e.status < 500 && e.status !== 429) throw e;
          return { go: true };
        });
        if (!go) return;
      }
    }
  } finally {
    await file.close();
  }
}

/** The one report that mustn't get lost: which video it became. */
async function keepSaying(say: () => Promise<unknown>): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      await say();
      return;
    } catch (e) {
      // Not said: the next run asks YouTube about the upload and hears of the video again.
      if (tries >= 8 || (e instanceof SendError && e.status && e.status < 500 && e.status !== 429)) throw e;
      await youtubeTiming.wait(Math.min(RETRY_MOST_MS, 5000 * 2 ** tries));
    }
  }
}

/** Does what the manager has for this PC until there's nothing left. */
export async function runYouTube(config: Config): Promise<void> {
  if (!config.messages || !takeLock()) return;
  const release = () => {
    try {
      unlinkSync(lockFile());
    } catch {
      // Already gone.
    }
  };
  process.once('exit', release);
  const script = process.argv[1] ?? paths.script();
  const version = () => {
    try {
      return statSync(script).mtimeMs;
    } catch {
      return 0;
    }
  };
  const started = version();
  let registered = false;
  try {
    // An updated agentctl takes over between videos: the heartbeat starts it.
    while (version() === started) {
      try {
        const work = await post<YouTubePcWork>(config, '/youtube/pc/next', { machine: config.machine }, 60_000);
        if (work.do === 'nothing') return atSignIn(false);
        if ((work.do === 'upload' || work.do === 'wait') && !registered) {
          atSignIn(true);
          registered = true;
        }
        if (work.do === 'scan') await scan(config, work);
        else if (work.do === 'upload') await upload(config, work);
        else if (work.do === 'wait') await youtubeTiming.wait(Math.min(600, Math.max(5, work.seconds)) * 1000);
      } catch (e) {
        logLine(`youtube: ${(e as Error).message}`);
        if (e instanceof SendError && e.status === 401) return;
        await youtubeTiming.wait(60_000);
      }
    }
  } finally {
    process.removeListener('exit', release);
    release();
  }
}

// Sending a release's file to Google Drive after it's announced (shared/src/releaseUpload.ts):
// agentctl release "<version>" --upload <file> keeps which file it is here and starts
// `agentctl release send-files`, with no window, which sends what's waiting, one file at a time.
// The heartbeat starts it again when one is left: after a restart, or when the owner cancelled one
// on the Releases tab and wants it uploaded after all. Only files named here are ever sent: the
// manager can't ask for another one.
//
// The Google sign-in never comes here: the manager gives an address that takes that one file. It
// isn't logged. Drive keeps what it has for about a week, so an upload goes on where it was.

import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readdirSync, rmSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { RELEASE_UPLOAD, type ReleaseUploadInput, type ReleaseUploadPcInput, type ReleaseUploadPcResponse } from '@agent-manager-delux/shared';
import { UsageError } from './args';
import type { Config } from './config';
import { logLine, readJsonFile, writeJsonFile } from './files';
import { paths } from './paths';
import { isAlive } from './proc';
import { SendError, post } from './send';

const PART_WAIT_MS = 30 * 60_000;
const RETRY_MOST_MS = 2 * 60_000;
/** The speed shown is over about this long. */
const SPEED_OVER_MS = 60_000;

export const releaseUploadDeps = {
  wait: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  isDrive: (u: string) => /^https:\/\/([\w-]+\.)*googleapis\.com\//.test(u),
  partBytes: RELEASE_UPLOAD.partBytes as number,
  sayEveryMs: RELEASE_UPLOAD.sayEveryMs as number,
};

/** A file to send, as kept on this PC. */
interface Kept {
  id: string;
  run: string;
  path: string;
  bytes: number;
  modifiedAt: string;
}

const folder = () => join(paths.sessions(), '..', 'release-uploads');
const keptFile = (id: string) => join(folder(), `${id}.json`);
const lockFile = () => join(folder(), 'sending.lock');

function kept(): Kept[] {
  try {
    return readdirSync(folder())
      .filter((f) => f.endsWith('.json'))
      .flatMap((f) => readJsonFile<Kept>(join(folder(), f)) ?? []);
  } catch {
    return [];
  }
}

// ---- With the release ----

export function uploadFileArg(value: string): { path: string; input: ReleaseUploadInput; modifiedAt: string } {
  const path = resolve(value);
  const s = statSync(path, { throwIfNoEntry: false });
  if (!s?.isFile()) throw new UsageError(`--upload takes a file: there's none at ${path} (zip a folder first)`);
  if (!s.size) throw new UsageError(`${path} is empty`);
  return { path, input: { fileName: basename(path), bytes: s.size }, modifiedAt: s.mtime.toISOString() };
}

/** Keeps the file for the release's upload and starts sending it. */
export function keepUpload(id: string, run: string, file: ReturnType<typeof uploadFileArg>): void {
  mkdirSync(folder(), { recursive: true });
  writeJsonFile(keptFile(id), { id, run, path: file.path, bytes: file.input.bytes, modifiedAt: file.modifiedAt } satisfies Kept);
  startSending();
}

function startSending(): void {
  if (sending()) return;
  spawn(process.execPath, [process.argv[1] ?? paths.script(), 'release', 'send-files'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

// ---- One at a time on this PC ----

function sending(): boolean {
  const pid = readJsonFile<number>(lockFile());
  return typeof pid === 'number' && isAlive(pid);
}

function takeLock(): boolean {
  mkdirSync(folder(), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockFile(), 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch {
      if (sending()) return false;
      rmSync(lockFile(), { force: true });
    }
  }
  return false;
}

const call = (config: Config, body: ReleaseUploadPcInput) => post<ReleaseUploadPcResponse>(config, '/releases/upload/pc', body, 60_000);
const refused = (e: unknown) => e instanceof SendError && e.status !== undefined && e.status < 500 && e.status !== 429 && e.status !== 408;

/** Whether this file should be sent now; one that's done or whose release is gone is forgotten. */
async function wanted(config: Config, k: Kept): Promise<boolean> {
  const { go, gone } = await call(config, { id: k.id, run: k.run, do: 'ask' });
  // Unless a new file was named for the release meanwhile.
  if (gone && readJsonFile<Kept>(keptFile(k.id))?.run === k.run) rmSync(keptFile(k.id), { force: true });
  return go;
}

/** The heartbeat's part: starts sending again when a file waits. Answers whether one is being sent. */
export async function resumeUploads(config: Config): Promise<boolean> {
  const files = kept();
  if (!files.length) return false;
  if (sending()) return true;
  for (const k of files) {
    if (!(await wanted(config, k))) continue;
    startSending();
    return true;
  }
  return false;
}

// ---- One file ----

type Answer = { sent: number } | { fileId: string } | { gone: true } | { later: string } | { failed: string } | { stopped: true };

/** Sends bytes of the file, or none to ask how far it is. */
async function put(address: string, range: string, bytes: Buffer | null, stop: AbortSignal): Promise<Answer> {
  let res: Response;
  try {
    res = await fetch(address, {
      method: 'PUT',
      headers: { 'content-range': range, ...(bytes ? {} : { 'content-length': '0' }) },
      body: bytes ? new Uint8Array(bytes) : undefined,
      redirect: 'manual', // A 308 here means "send more".
      signal: AbortSignal.any([stop, AbortSignal.timeout(PART_WAIT_MS)]),
    });
  } catch {
    // The error's text could hold the address.
    return stop.aborted ? { stopped: true } : { later: "Couldn't reach Google Drive" };
  }
  if (res.status === 308) {
    const last = /bytes=0-(\d+)/.exec(res.headers.get('range') ?? '')?.[1];
    return { sent: last === undefined ? 0 : Number(last) + 1 };
  }
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string; errors?: { reason?: string }[] } };
  if (res.ok) return body.id ? { fileId: body.id } : { failed: "Google Drive took the file but didn't say which it is: look in Drive before uploading again" };
  if (res.status === 404 || res.status === 410) return { gone: true };
  const reason = body.error?.errors?.[0]?.reason ?? '';
  // Too many requests in a minute comes as a 403 too: waiting is all it takes, the file isn't sent again.
  if (res.status >= 500 || res.status === 408 || res.status === 429 || /rateLimit/i.test(reason)) return { later: `Google Drive answered ${res.status}` };
  return { failed: `Google Drive answered ${res.status}: ${(body.error?.message ?? 'no reason given').replace(/<[^>]*>|https?:\S+/g, '')}`.slice(0, RELEASE_UPLOAD.noteLength) };
}

async function sendFile(config: Config, k: Kept): Promise<void> {
  const ref = { id: k.id, run: k.run };
  const { wait, isDrive, partBytes, sayEveryMs } = releaseUploadDeps;
  const fail = (error: string) => insist(() => call(config, { ...ref, do: 'failed', error }));
  const file = await open(k.path, 'r').catch(() => null);
  if (!file) return void (await fail("The file isn't on the PC any more"));

  const stop = new AbortController();
  let sent: number | null = null;
  let note: string | null = null;
  /** Where it was at each moment lately, for its speed. */
  let marks: { at: number; sent: number }[] = [];
  const speed = (): number | null => {
    const now = Date.now();
    while (marks.length > 2 && now - marks[1]!.at > SPEED_OVER_MS) marks.shift();
    const [first, last] = [marks[0], marks.at(-1)];
    return first && last && last.at - first.at > 1000 && last.sent > first.sent ? ((last.sent - first.sent) / (last.at - first.at)) * 1000 : null;
  };
  // Beside the sending, so a cancel cuts a part short rather than waiting for its end.
  let saying = false;
  const say = async () => {
    if (saying || sent === null || stop.signal.aborted) return;
    saying = true;
    try {
      if (!(await call(config, { ...ref, do: 'report', sent, bytesPerSecond: speed(), note })).go) stop.abort();
    } catch (e) {
      // Offline for a moment: the file may still get through.
      if (refused(e)) stop.abort();
    } finally {
      saying = false;
    }
  };
  let timer: NodeJS.Timeout | undefined;
  /** No report may land after the last word. */
  const quiet = async () => {
    clearInterval(timer);
    while (saying) await new Promise((r) => setTimeout(r, 20));
  };
  try {
    let address: string | null = null;
    let restarted = false;
    let tries = 0;
    timer = setInterval(() => void say(), sayEveryMs);
    while (!stop.signal.aborted) {
      const s = await file.stat();
      if (s.size !== k.bytes || s.mtime.toISOString() !== k.modifiedAt) {
        await quiet();
        return void (await fail('The file changed since the release was announced: announce it again with the new one'));
      }
      if (!address) {
        const begun = await call(config, { ...ref, do: 'begin', ...(restarted ? { restart: true } : {}) });
        if (!begun.go || !begun.address) return;
        if (!isDrive(begun.address)) {
          await quiet();
          return void (await fail("The upload address isn't Google Drive's"));
        }
        address = begun.address;
        sent = null;
        marks = [];
      }
      let answer: Answer;
      if (sent === null) answer = await put(address, `bytes */${k.bytes}`, null, stop.signal);
      else {
        const part = Buffer.alloc(Math.min(partBytes, k.bytes - sent));
        const { bytesRead } = await file.read(part, 0, part.length, sent);
        if (bytesRead !== part.length) {
          await quiet();
          return void (await fail("The file couldn't be read to its end"));
        }
        answer = await put(address, `bytes ${sent}-${sent + part.length - 1}/${k.bytes}`, part, stop.signal);
      }
      if ('stopped' in answer) return;
      if ('fileId' in answer) {
        await quiet();
        const { fileId } = answer;
        await insist(() => call(config, { ...ref, do: 'done', fileId }));
        return;
      }
      if ('failed' in answer) {
        await quiet();
        return void (await fail(answer.failed));
      }
      if ('gone' in answer) {
        if (restarted) {
          await quiet();
          return void (await fail('Google Drive dropped this upload twice'));
        }
        restarted = true;
        address = null;
      } else if ('later' in answer) {
        note = `${answer.later}, trying again`;
        logLine(`release upload: ${note}`);
        await wait(Math.min(RETRY_MOST_MS, 5000 * 2 ** tries++));
        // It may have got some of the part: ask.
        sent = null;
        marks = [];
      } else {
        sent = answer.sent;
        note = null;
        tries = 0;
        marks.push({ at: Date.now(), sent });
      }
    }
  } finally {
    await quiet();
    await file.close();
  }
}

/** The words that mustn't get lost: that it's up, or why not. */
async function insist(say: () => Promise<unknown>): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      await say();
      return;
    } catch (e) {
      // Not said: the next time asks Drive about the upload and hears of the file again.
      if (tries >= 8 || refused(e)) throw e;
      await releaseUploadDeps.wait(Math.min(RETRY_MOST_MS, 5000 * 2 ** tries));
    }
  }
}

/** `agentctl release send-files`: sends what waits, until nothing does. */
export async function sendReleaseFiles(config: Config): Promise<void> {
  if (!takeLock()) return;
  const unlock = () => {
    try {
      unlinkSync(lockFile());
    } catch {
      // Already gone.
    }
  };
  process.once('exit', unlock);
  try {
    // One that stopped on an error is left to the heartbeat, a minute later.
    const left = new Set<string>();
    for (;;) {
      const next = kept().find((k) => !left.has(k.run));
      if (!next) return;
      left.add(next.run);
      try {
        if (!(await wanted(config, next))) continue;
        await sendFile(config, next);
        // Done or gone: forgets it.
        await wanted(config, next);
      } catch (e) {
        logLine(`release upload: ${(e as Error).message}`);
      }
    }
  } finally {
    process.removeListener('exit', unlock);
    unlock();
  }
}

// The task folders this PC imported (agentctl tasks import), and what it last sent of each task, so
// agentctl tasks sync sends only what changed since. `loop end` and `done` start a sync in the
// background for the session's repo, so a loop's tasks reach the Tasks tab without the agent spending
// a turn (or tokens) on it. One file per folder, so syncs of different folders never race; a lock
// file keeps two syncs of one folder from running at once.

import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readJsonFile, writeJsonFile } from './files';
import { paths } from './paths';
import { projectsNow } from './projectNames';
import { isAlive } from './proc';
import type { ScannedTask } from './tasks';

export interface TaskFolder {
  folder: string;
  /** The repo it's in: sources are relative to it. */
  base: string;
  project: string;
  skip: string[];
  /** What was last sent of each task, by source: a hash of it. */
  sent: Record<string, string>;
  syncedAt: string;
}

/** A sync still holding the lock after this long is taken to have died. */
const STALE_LOCK_MS = 10 * 60_000;

const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const fileId = (folder: string) => createHash('sha1').update(process.platform === 'win32' ? folder.toLowerCase() : folder).digest('hex').slice(0, 16);
const fileOf = (folder: string) => join(paths.taskFolders(), `${fileId(folder)}.json`);

/** A hash of what's sent of a task: the same task scanned again gives the same hash. */
export const taskHash = (t: ScannedTask): string => createHash('sha1').update(JSON.stringify(t)).digest('base64').slice(0, 12);

export function readTaskFolder(folder: string): TaskFolder | null {
  return projectsNow(readJsonFile<TaskFolder>(fileOf(resolve(folder))));
}

/** Every folder this PC imported; with `repo`, those in that repo. */
export function taskFolders(repo?: string): TaskFolder[] {
  const dir = paths.taskFolders();
  if (!existsSync(dir)) return [];
  const all = projectsNow(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .flatMap((f) => readJsonFile<TaskFolder>(join(dir, f)) ?? []),
  );
  return repo ? all.filter((t) => same(resolve(t.base), resolve(repo))) : all;
}

/** Remembers the folder and what was sent of these tasks (on top of what was sent before). */
export function rememberTaskFolder(entry: Omit<TaskFolder, 'sent' | 'syncedAt'>, sentNow: ScannedTask[], at: string): void {
  const folder = resolve(entry.folder);
  const before = readTaskFolder(folder);
  const sent = { ...(before?.sent ?? {}) };
  for (const t of sentNow) sent[t.source] = taskHash(t);
  writeJsonFile(fileOf(folder), { ...entry, folder, sent, syncedAt: at } satisfies TaskFolder);
}

/** The tasks that changed since they were last sent. */
export function changedTasks(entry: TaskFolder | null, scanned: ScannedTask[]): ScannedTask[] {
  if (!entry) return scanned;
  return scanned.filter((t) => entry.sent[t.source] !== taskHash(t));
}

/** Takes the folder's sync lock; false when another sync of it is running. */
export function lockTaskFolder(folder: string): boolean {
  mkdirSync(paths.taskFolders(), { recursive: true });
  const lock = `${fileOf(resolve(folder))}.lock`;
  for (let tries = 0; tries < 2; tries++) {
    try {
      const fd = openSync(lock, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch {
      try {
        const pid = Number(readFileSync(lock, 'utf8'));
        const old = Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS;
        if (!old && pid && isAlive(pid)) return false;
        unlinkSync(lock);
      } catch {
        return false;
      }
    }
  }
  return false;
}

export function unlockTaskFolder(folder: string): void {
  try {
    unlinkSync(`${fileOf(resolve(folder))}.lock`);
  } catch {
    // Already gone.
  }
}

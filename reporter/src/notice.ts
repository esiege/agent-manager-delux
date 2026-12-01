// After a self-update ("Auto-update all PCs"), nobody has read update.md on this PC: the agents
// here don't know what changed. So the update leaves a note, and agentctl prints it once in each
// session, with the next thing that session reports, for a week.

import { spawnSync } from 'node:child_process';
import { readJsonFile, writeJsonFile } from './files';
import { paths } from './paths';

export interface UpdateNotice {
  /** The instructions version this PC had before the update, or null when it couldn't be told. */
  from: number | null;
  to: number;
  at: string;
}

/** How long the note is shown after the update. */
export const NOTICE_MS = 7 * 24 * 3_600_000;

/** The instructions version in what `agentctl version` prints. */
export function parseVersion(out: string): number | null {
  const m = /instructions version (\d+)/.exec(out);
  return m ? Number(m[1]) : null;
}

/** The instructions version of an agentctl.js file, asked of the file itself. */
export function versionOf(file: string): number | null {
  try {
    const run = spawnSync(process.execPath, [file, 'version'], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
    return run.status === 0 ? parseVersion(run.stdout) : null;
  } catch {
    return null;
  }
}

/**
 * The note an update from `from` to `to` leaves, or null when the instructions didn't change.
 * A note still showing keeps its older `from`: sessions that haven't seen it missed both updates.
 */
export function noticeAfterUpdate(from: number | null, to: number, existing: UpdateNotice | null, now: Date): UpdateNotice | null {
  if (from !== null && from >= to) return null;
  const live = existing && noticeDue(existing, undefined, now) ? existing : null;
  const oldest = live && (live.from === null || (from !== null && live.from < from)) ? live.from : from;
  return { from: oldest, to, at: now.toISOString() };
}

/** Whether a session that last saw the note written at `seen` should be shown this one. */
export function noticeDue(notice: UpdateNotice, seen: string | undefined, now: Date): boolean {
  return seen !== notice.at && now.getTime() - Date.parse(notice.at) < NOTICE_MS;
}

export function noticeText(notice: UpdateNotice, url: string): string {
  const since = notice.from === null ? 'an older version' : `version ${notice.from}`;
  return `
Note from Agent Manager Delux: agentctl on this PC was updated on ${notice.at.slice(0, 10)}, from instructions ${since} to version ${notice.to}.
What you know about reporting to it is out of date. Before your next piece of work, reread the instructions:
  - fetch ${url}/update.md and read what's new since ${since}, and the parts of ${url}/instructions.md it points to;
  - do what applies to this project: if it runs loops that don't report to the Loops tab yet, make them ("Running a loop");
  - make the Agent Manager Delux section of CLAUDE.md match step 5 of update.md.
This note shows once in each session.`;
}

export function readNotice(): UpdateNotice | null {
  return readJsonFile<UpdateNotice>(paths.notice());
}

export function writeNotice(notice: UpdateNotice) {
  writeJsonFile(paths.notice(), notice);
}

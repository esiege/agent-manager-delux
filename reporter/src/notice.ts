// After a self-update ("Update all PCs" (or Auto-update)), nobody has read update.md on this PC: the agents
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
    const run = spawnSync(process.execPath, [file, 'version'], { encoding: 'utf8', timeout: 120_000, windowsHide: true });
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

/** The update log at the top of instructions.md, built into agentctl (build.mjs). */
declare const __UPDATE_LOG__: string | undefined;
export const BUILT_UPDATE_LOG = typeof __UPDATE_LOG__ === 'string' ? __UPDATE_LOG__ : '';

export interface UpdateEntry {
  version: number;
  date: string;
  /** Its lines, as Markdown. */
  text: string;
}

/** The entries of the update log ("### Version 16 · 2026-12-02" and its lines), newest first as written. */
export function parseUpdateLog(markdown: string): UpdateEntry[] {
  const entries: UpdateEntry[] = [];
  let current: { version: number; date: string; lines: string[] } | null = null;
  const flush = () => {
    if (current) entries.push({ version: current.version, date: current.date, text: current.lines.join('\n').trim() });
  };
  for (const line of markdown.split(/\r?\n/)) {
    const head = /^### Version (\d+)\s*·\s*(\S+)/.exec(line);
    if (head) {
      flush();
      current = { version: Number(head[1]), date: head[2]!, lines: [] };
    } else if (line.startsWith('<!-- end of update log') || /^## /.test(line)) {
      if (current) break;
    } else if (current) {
      current.lines.push(line);
    }
  }
  flush();
  return entries;
}

/** The note shows this many versions' entries at most; older ones are in the log. */
const NOTICE_ENTRIES = 4;

export function noticeText(notice: UpdateNotice, url: string, log = BUILT_UPDATE_LOG): string {
  const since = notice.from === null ? 'an older version' : `version ${notice.from}`;
  const fresh = parseUpdateLog(log).filter((e) => e.version <= notice.to && (notice.from === null || e.version > notice.from));
  const head = `
Note from Agent Manager Delux: agentctl on this PC was updated on ${notice.at.slice(0, 10)}, from instructions ${since} to version ${notice.to}.`;
  const tail = `Then make the Agent Manager Delux section of CLAUDE.md match step 5 of ${url}/update.md.
This note shows once in each session.`;
  if (fresh.length === 0) {
    return `${head}
What you know about reporting to it is out of date. Before your next piece of work, read "What's new" at the top of ${url}/instructions.md, from the top down to ${since}, and do what applies to this project.
${tail}`;
  }
  const shown = fresh.slice(0, NOTICE_ENTRIES);
  const body = shown.map((e) => `## Version ${e.version} · ${e.date}\n${e.text.replaceAll('$MANAGER_URL', url)}`).join('\n\n');
  const more = fresh.length > shown.length ? `\n\nOlder changes since ${since} are under "What's new" at the top of ${url}/instructions.md.` : '';
  return `${head} What changed (newest first). Before your next piece of work, do what applies to this project:

${body}${more}

${tail}`;
}

export function readNotice(): UpdateNotice | null {
  return readJsonFile<UpdateNotice>(paths.notice());
}

export function writeNotice(notice: UpdateNotice) {
  writeJsonFile(paths.notice(), notice);
}

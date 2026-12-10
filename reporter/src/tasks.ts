// agentctl tasks import: reads a folder of task files into tasks for the manager (shared/src/tasks.ts).
//
// What counts as a task:
// - In a status folder (todo, in-progress, blocked, done, backlog...: anything taskStatusOf knows),
//   every Markdown file and every folder holding one. The folder gives the status.
// - Elsewhere, Markdown files and folders named like a story: story-..., bug-..., task-..., STORY_08_...
//   Their status comes from a "Status:" line in the file, or they're New.
// A "Status:" line that says Blocked or Retired wins over the folder (a ToDo story marked Blocked).
// Each task's source is its path from the repo, without the status folder, so a file that moved from
// todo/ to done/ is still the same task when the folder is imported again.
// Keys: an id at the start of the heading or the name ("Story AC-01: ...", "O-008-...", "1763-...").
// Numbers become T-<n>. Ids that more than one task has (story 08 of every sprint) are left out, and
// the manager gives those tasks the next free T-<n>, matched again later by their source.
// Dates (for the Tasks tab's metrics) come from git: a task was added when its file was first
// committed (in any status folder), and finished when it got to the done folder, or, for a "Status:"
// line, when its file was last committed. A file git doesn't know goes by its own times. A finished
// task also gets the commit that finished it, so the Tasks tab links to it.
// Loops: a task's "Loop: boss" line names the loop it's for; else the latest dated note naming one
// ("- 2026-12-04 09:10 (Boss loop [57ab1e]): ...") says which loop last worked it.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { TASK_KEY, TASK_LIMITS, normalizeTaskKey, numberedTaskKey, taskPointsOf, taskPriorityOf, taskStatusOf, type TaskPoints, type TaskPriority, type TaskStatus, type WorkType } from '@agent-manager-delux/shared';

export interface ScannedTask {
  key?: string;
  title: string;
  body: string | null;
  status: TaskStatus;
  type: WorkType | null;
  group: string | null;
  source: string;
  /** With `dates`: when its file was first committed, and for one Done or Dropped, when it was finished. */
  createdAt?: string;
  doneAt?: string;
  /** The loop its file names ("Loop: boss"), or the one its latest dated note names. */
  loop?: string;
  /** What its "Priority:" line says, when it isn't Normal. */
  priority?: TaskPriority;
  /** What its "Effort:" (or "Points:", "Story points:", "Estimate:") line says. */
  points?: TaskPoints;
  /** With `dates`, for one Done or Dropped: the commit that finished it, and its web link (agentctl adds it). */
  commit?: string;
  commitUrl?: string;
}

export interface ScanResult {
  tasks: ScannedTask[];
  /** What was left out, and why. */
  notes: string[];
}

const STORY_WORD = /^(story|stories|bug|task|feature|spike|chore|epic)(?=[-_ ]|\d)/i;
const SKIPPED_DIRS = new Set(['node_modules', '.git', 'bin', 'obj', 'dist', 'build']);
const NOT_TASKS = /^(readme|index|template|story-template|_.*)\.md$/i;
/** The file in a task's folder that describes it, in order of preference. */
const MAIN_DOCS = ['story.md', 'task.md', 'readme.md', 'index.md'];

const isMarkdown = (name: string) => /\.md$/i.test(name);

/** The status a folder name stands for ("ToDo", "in-progress", "Done"), or null. */
export const folderStatus = (name: string): TaskStatus | null => taskStatusOf(name);

/** The status a "Status:" line in the file gives ("**Status**: ✅ Complete" → done), or null. */
export function statusFromDoc(text: string): TaskStatus | null {
  const line = /^[ \t]*(?:[-*>][ \t]*)?\*{0,2}status\*{0,2}[ \t]*:\*{0,2}[ \t]*(.+)$/im.exec(text)?.[1];
  if (!line) return null;
  const words = line
    .replace(/[^A-Za-z0-9' -]+/g, ' ')
    .trim()
    .split(/\s+/);
  for (const n of [2, 1]) {
    const status = taskStatusOf(words.slice(0, n).join('-'));
    if (status) return status;
  }
  return null;
}

/**
 * The loop a task file names: its "Loop:" line ("Loop: boss"), else the loop the latest dated note
 * names ("- 2026-12-04 09:10 (Boss loop [57ab1e]): closed"). Null when none does.
 */
export function loopFromDoc(text: string): string | null {
  const line = /^[ \t]*(?:[-*>][ \t]*)?\*{0,2}loop\*{0,2}[ \t]*:\*{0,2}[ \t]*([^\n]+)$/im.exec(text)?.[1];
  const named = line?.replace(/[`*_]+/g, '').trim();
  if (named) return named.slice(0, TASK_LIMITS.loopLength);
  let latest: { at: string; loop: string } | null = null;
  for (const m of text.matchAll(/^[ \t]*(?:[-*][ \t]*)?\**(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?)[^(\n]{0,40}\(([^()[\]\n]{1,40}?\bloop)\b[^()\n]*\)/gim)) {
    const at = m[1]!.replace('T', ' ');
    if (!latest || at >= latest.at) latest = { at, loop: m[2]!.trim() };
  }
  return latest?.loop ?? null;
}

/** The effort points a task file's "Effort: 3" line gives ("Points: 5", "**Story points:** 8", "Estimate: M"), or null. */
export function pointsFromDoc(text: string): TaskPoints | null {
  const line = /^[ \t]*(?:[-*>][ \t]*)?\*{0,2}(?:effort(?:[ \t]+points)?|story[ \t]+points|points|estimate|size)\*{0,2}[ \t]*:\*{0,2}[ \t]*([^\n]+)$/im.exec(text)?.[1];
  const word = line?.replace(/[`*_()[\]]+/g, ' ').trim();
  return word ? (taskPointsOf(word) ?? taskPointsOf(word.split(/[\s,;]+/)[0] ?? '')) : null;
}

/** The priority a task file's "Priority:" line names ("Priority: high", "**Priority:** P1"), or null. */
export function priorityFromDoc(text: string): TaskPriority | null {
  const line = /^[ \t]*(?:[-*>][ \t]*)?\*{0,2}priority\*{0,2}[ \t]*:\*{0,2}[ \t]*([^\n]+)$/im.exec(text)?.[1];
  const word = line?.replace(/[`*_()[\]]+/g, ' ').trim();
  return word ? (taskPriorityOf(word) ?? taskPriorityOf(word.split(/[\s,.;]+/)[0] ?? '')) : null;
}

/**
 * An id at the start of a name or heading: a key ("AC-01", "O-008") or a number ("08", "1763").
 * `loose` also takes letters run into digits ("AC01") and bare numbers: for file names, and for
 * headings only after a story word ("Story 08: ..."), so "2026 roadmap" isn't task 2026.
 */
function leadingId(text: string, loose: boolean): { id: string; numeric: boolean; rest: string } | null {
  const key = /^#?([A-Za-z][A-Za-z0-9]{0,15}-\d{1,6})(?=$|[\s:._–—-])[\s:._–—-]*/.exec(text);
  // "AUDIT-2026-10-09" is a date, not task 2026.
  const dated = key && /^-\d{2}-\d{2}/.test(text.slice(key[1]!.length + (text.startsWith('#') ? 1 : 0)));
  if (key && !dated && TASK_KEY.test(key[1]!)) return { id: normalizeTaskKey(key[1]!), numeric: false, rest: text.slice(key[0].length) };
  if (!loose || /^\d{4}-\d{2}-\d{2}/.test(text)) return null;
  // "AC01" in "STORY_AC01_ACCESS".
  const parts = /^([A-Za-z]{1,6})_?(\d{1,6})(?=$|[\s:._–—-])[\s:._–—-]*/.exec(text);
  if (parts && !/^(sprint|v|part|step|phase)$/i.test(parts[1]!)) {
    return { id: normalizeTaskKey(`${parts[1]}-${parts[2]}`), numeric: false, rest: text.slice(parts[0].length) };
  }
  const number = /^#?(\d{1,6})(?=$|[\s:._–—-])[\s:._–—-]*/.exec(text);
  if (number) return { id: number[1]!, numeric: true, rest: text.slice(number[0].length) };
  return null;
}

/** A name or heading without its story word and id: "STORY_08_RECORD_ITEM_VIEW" → id 08, "RECORD_ITEM_VIEW". */
function splitName(name: string, heading = false): { word: string | null; id: ReturnType<typeof leadingId>; rest: string } {
  const stem = heading ? name : name.replace(/\.md$/i, '');
  const word = STORY_WORD.exec(stem)?.[1] ?? null;
  const afterWord = word ? stem.slice(word.length).replace(/^[-_ ]+/, '') : stem;
  const id = leadingId(afterWord, !heading || word !== null);
  return { word, id, rest: id ? id.rest : afterWord };
}

/** "RECORD_ITEM_VIEW_WIRING" → "Record item view wiring"; "agent-access" → "Agent access". */
export function wordsOf(name: string): string {
  const words = name.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const shouting = words === words.toUpperCase();
  const text = shouting ? words.toLowerCase() : words;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "SPRINT_24_WRITING_SCENE_WIZARD" → "Sprint 24: Writing scene wizard"; "sprint-06" → "Sprint 6". */
export function groupName(dir: string): string {
  const sprint = /^sprint[-_ ]?(\d+)[-_ ]*(.*)$/i.exec(dir);
  if (sprint) return `Sprint ${Number(sprint[1])}${sprint[2] ? `: ${wordsOf(sprint[2]).toLowerCase().replace(/^./, (c) => c.toUpperCase())}` : ''}`;
  return wordsOf(dir);
}

/** The first heading and the text after it. */
function headingOf(text: string): { heading: string | null; body: string } {
  const m = /^[ \t]*#{1,3}[ \t]+(.+?)[ \t#]*$/m.exec(text);
  if (!m || text.slice(0, m.index).trim()) return { heading: null, body: text.trim() };
  return { heading: m[1]!.trim(), body: text.slice(m.index + m[0].length).trim() };
}

const typeOf = (word: string | null): WorkType | null => (!word ? null : /^bug/i.test(word) ? 'bugfix' : /^(story|stories|feature|epic)$/i.test(word) ? 'feature' : null);

/** The file that describes a task kept as a folder, or null when it has none. */
function mainDoc(dir: string): string | null {
  const files = readdirSync(dir).filter(isMarkdown);
  if (!files.length) return null;
  const lower = new Map(files.map((f) => [f.toLowerCase(), f]));
  for (const name of [...MAIN_DOCS, `${basename(dir).toLowerCase()}.md`]) {
    const hit = lower.get(name);
    if (hit) return join(dir, hit);
  }
  return join(dir, files.sort()[0]!);
}

interface Found {
  /** The task's file or folder. */
  path: string;
  /** The Markdown that describes it. */
  doc: string;
  status: TaskStatus | null;
  /** Folders between the imported one and the task, status folders left out. */
  trail: string[];
}

function walk(dir: string, trail: string[], status: TaskStatus | null, skip: Set<string>, found: Found[]) {
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return;
  }
  for (const name of entries) {
    if (skip.has(name.toLowerCase()) || name.startsWith('.')) continue;
    const path = join(dir, name);
    let isDir: boolean;
    try {
      isDir = statSync(path).isDirectory();
    } catch {
      continue;
    }
    if (isDir) {
      if (SKIPPED_DIRS.has(name.toLowerCase())) continue;
      const own = folderStatus(name);
      if (own && status === null) {
        walk(path, trail, own, skip, found);
        continue;
      }
      // A folder in a status folder, or named like a story, is one task.
      if (status !== null || STORY_WORD.test(name)) {
        const doc = mainDoc(path);
        if (doc) found.push({ path, doc, status, trail });
        else if (status !== null) walk(path, [...trail, name], status, skip, found);
        continue;
      }
      walk(path, [...trail, name], null, skip, found);
    } else if (isMarkdown(name) && !NOT_TASKS.test(name) && (status !== null || STORY_WORD.test(name))) {
      found.push({ path, doc: path, status, trail });
    }
  }
}

/** A task's source: its path from the repo without the status folders, so it stays the same when its file moves. */
const sourceOf = (parts: readonly string[]) => parts.filter((part, i) => i === parts.length - 1 || folderStatus(part) === null).join('/');

interface Span {
  first: string;
  last: string;
  /** The commits behind them, when git gave them. */
  firstSha?: string;
  lastSha?: string;
}

export interface GitDates {
  /** By path from the repo, folders too (a folder's span covers the files in it). */
  byPath: Map<string, Span>;
  /** The same by source: a file in todo/ and later in done/ is one. */
  bySource: Map<string, Span>;
}

function widen(map: Map<string, Span>, key: string, at: string, sha: string) {
  const span = map.get(key);
  if (!span) map.set(key, { first: at, last: at, ...(sha ? { firstSha: sha, lastSha: sha } : {}) });
  else {
    // git log lists newest first: on a tie the older commit is the first one, and the newer stays the last.
    if (at <= span.first) Object.assign(span, { first: at, firstSha: sha || undefined });
    if (at > span.last) Object.assign(span, { last: at, lastSha: sha || undefined });
  }
}

/** When each file under `folder` was first and last committed, from one git log; null when git can't say. */
export function gitDates(base: string, folder: string): GitDates | null {
  let out: string;
  try {
    out = execFileSync('git', ['-C', base, '-c', 'core.quotepath=off', 'log', '--format=%x01%aI %H', '--name-only', '--no-renames', '--', relative(base, folder) || '.'], {
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
      timeout: 120_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
  const dates: GitDates = { byPath: new Map(), bySource: new Map() };
  let at = '';
  let sha = '';
  for (const raw of out.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('\x01')) {
      const [when = '', id = ''] = line.slice(1).split(' ');
      const ms = Date.parse(when);
      at = Number.isNaN(ms) ? '' : new Date(ms).toISOString();
      sha = /^[0-9a-f]{40,64}$/.test(id) ? id : '';
      continue;
    }
    if (!line || !at) continue;
    const parts = line.split('/');
    for (let i = parts.length; i > 0; i--) {
      widen(dates.byPath, parts.slice(0, i).join('/'), at, sha);
      widen(dates.bySource, sourceOf(parts.slice(0, i)), at, sha);
    }
  }
  return dates;
}

/** A file's own times, for one git doesn't know: made (or last changed, where that's earlier) and last changed. */
function fileTimes(path: string): Span | null {
  try {
    const st = statSync(path);
    const changed = st.mtimeMs;
    const made = st.birthtimeMs > 0 ? Math.min(st.birthtimeMs, changed) : changed;
    return { first: new Date(made).toISOString(), last: new Date(changed).toISOString() };
  } catch {
    return null;
  }
}

/**
 * The tasks in `folder`. `base` is what sources are relative to (the repo); `skip` names files or
 * folders to leave out. With `dates`, each task says when it was added and finished (see the top).
 */
export function scanTaskFolder(folder: string, base: string, skip: readonly string[] = [], options: { dates?: boolean } = {}): ScanResult {
  const notes: string[] = [];
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`No folder at ${folder}`);
  const found: Found[] = [];
  // The folder itself can be a status folder (import Tasks/todo) or hold them (import Tasks).
  walk(folder, [], folderStatus(basename(folder)), new Set(skip.map((s) => s.toLowerCase())), found);
  const history = options.dates ? gitDates(base, folder) : null;

  const drafts = found.map((f) => {
    const text = readFileSync(f.doc, 'utf8').replace(/^﻿/, '');
    const { heading, body } = headingOf(text);
    const name = splitName(basename(f.path));
    const fromHeading = heading ? splitName(heading, true) : null;
    const headingId = fromHeading?.id ?? null;
    const id = headingId ?? name.id;
    // "# 1824: Spiral tower" in 1824-spiral-tower.md: the number is the key, not part of the title.
    const sameNumber = !headingId && heading && name.id?.numeric ? /^#?(\d{1,6})[ \t]*[:.–—-][ \t]*/.exec(heading) : null;
    const headingText = sameNumber && Number(sameNumber[1]) === Number(name.id!.id) ? heading!.slice(sameNumber[0].length) : heading;
    const title = (headingId ? fromHeading!.rest : (headingText ?? '')).trim() || wordsOf(name.rest || basename(f.path, '.md'));
    const docStatus = statusFromDoc(text);
    // The folder is the board; a file that says it's blocked or retired says more.
    const status: TaskStatus = docStatus === 'blocked' || docStatus === 'dropped' ? docStatus : (f.status ?? docStatus ?? 'new');
    let cut = body;
    const rel = relative(base, f.path).split(/[\\/]/);
    // The status folder is left out of the source: the task stays the same when its file moves.
    const source = sourceOf(rel);
    if (cut.length > TASK_LIMITS.bodyLength) cut = `${cut.slice(0, TASK_LIMITS.bodyLength - 200).trimEnd()}\n\n…(cut here: the rest is in ${source})`;
    // The folder right under the imported one: the sprint, not a "Backend" folder inside it.
    const group = f.trail.length ? groupName(f.trail[0]!) : null;
    const loop = loopFromDoc(text);
    const priority = priorityFromDoc(text);
    const points = pointsFromDoc(text);
    const draft = {
      id,
      title: title.slice(0, TASK_LIMITS.titleLength),
      body: cut || null,
      status,
      type: typeOf(name.word ?? fromHeading?.word ?? null),
      group,
      source,
      ...(loop ? { loop } : {}),
      ...(priority && priority !== 'normal' ? { priority } : {}),
      ...(points ? { points } : {}),
    };
    if (!options.dates) return draft;
    const own = history?.byPath.get(rel.join('/'));
    const times = own ? null : fileTimes(f.doc);
    const createdAt = history?.bySource.get(source)?.first ?? times?.first;
    let doneAt: string | undefined;
    let commit: string | undefined;
    if (status === 'done' || status === 'dropped') {
      // In a done folder: when it got there. Done by its status line: when the file last changed.
      const byFolder = f.status === status;
      doneAt = own ? (byFolder ? own.first : own.last) : times?.last;
      commit = own ? (byFolder ? own.firstSha : own.lastSha) : undefined;
    }
    return { ...draft, ...(createdAt ? { createdAt } : {}), ...(doneAt ? { doneAt } : {}), ...(commit ? { commit } : {}) };
  });

  // Tasks without a key are numbered in this order: Sprint 2 before Sprint 10.
  drafts.sort((a, b) => a.source.localeCompare(b.source, undefined, { numeric: true, sensitivity: 'base' }));

  // An id that more than one task has isn't a key. When numbers repeat (story 08 of every sprint),
  // the numbers count within their folder, so none of them is a key: those tasks get T-<n>.
  const count = new Map<string, number>();
  const keyOf = (id: NonNullable<(typeof drafts)[number]['id']>) => (id.numeric ? numberedTaskKey(id.id) : id.id);
  for (const d of drafts) if (d.id) count.set(keyOf(d.id), (count.get(keyOf(d.id)) ?? 0) + 1);
  const shared = [...count].filter(([, n]) => n > 1).map(([k]) => k);
  // Numbers that repeat from folder to folder (story 1 of every sprint) count within their folder,
  // so none is a key. A few repeated by accident (two files given the same next number) lose only
  // their own keys: the rest of the numbers are still the tasks' keys.
  const numbered = drafts.filter((d) => d.id?.numeric);
  const repeated = numbered.filter((d) => count.get(keyOf(d.id!))! > 1).length;
  const numbersRepeat = repeated > 0 && repeated * 5 > numbered.length;
  if (numbersRepeat) notes.push('Task numbers repeat from folder to folder (story 1 of every sprint), so they are not used as keys: those tasks get the next free T-<n>');
  const sharedKeys = shared.filter((k) => !/^T-\d+$/.test(k) || !numbersRepeat);
  if (sharedKeys.length && !numbersRepeat) notes.push(`${sharedKeys.length} id${sharedKeys.length === 1 ? ' is' : 's are'} used by more than one task (${sharedKeys.slice(0, 5).join(', ')}${sharedKeys.length > 5 ? ', …' : ''}): those tasks get the next free T-<n> instead`);

  const tasks = drafts.map(({ id, ...rest }): ScannedTask => {
    const key = id && count.get(keyOf(id)) === 1 && !(id.numeric && numbersRepeat) ? keyOf(id) : undefined;
    return key ? { key, ...rest } : rest;
  });
  return { tasks, notes };
}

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

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { TASK_KEY, TASK_LIMITS, normalizeTaskKey, numberedTaskKey, taskStatusOf, type TaskStatus, type WorkType } from '@agent-manager-delux/shared';

export interface ScannedTask {
  key?: string;
  title: string;
  body: string | null;
  status: TaskStatus;
  type: WorkType | null;
  group: string | null;
  source: string;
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

/**
 * The tasks in `folder`. `base` is what sources are relative to (the repo); `skip` names files or
 * folders to leave out.
 */
export function scanTaskFolder(folder: string, base: string, skip: readonly string[] = []): ScanResult {
  const notes: string[] = [];
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`No folder at ${folder}`);
  const found: Found[] = [];
  // The folder itself can be a status folder (import Tasks/todo) or hold them (import Tasks).
  walk(folder, [], folderStatus(basename(folder)), new Set(skip.map((s) => s.toLowerCase())), found);

  const drafts = found.map((f) => {
    const text = readFileSync(f.doc, 'utf8').replace(/^﻿/, '');
    const { heading, body } = headingOf(text);
    const name = splitName(basename(f.path));
    const fromHeading = heading ? splitName(heading, true) : null;
    const headingId = fromHeading?.id ?? null;
    const id = headingId ?? name.id;
    const title = (headingId ? fromHeading!.rest : (heading ?? '')).trim() || wordsOf(name.rest || basename(f.path, '.md'));
    const docStatus = statusFromDoc(text);
    // The folder is the board; a file that says it's blocked or retired says more.
    const status: TaskStatus = docStatus === 'blocked' || docStatus === 'dropped' ? docStatus : (f.status ?? docStatus ?? 'new');
    let cut = body;
    const rel = relative(base, f.path).split(/[\\/]/);
    // The status folder is left out of the source: the task stays the same when its file moves.
    const source = rel.filter((part, i) => i === rel.length - 1 || folderStatus(part) === null).join('/');
    if (cut.length > TASK_LIMITS.bodyLength) cut = `${cut.slice(0, TASK_LIMITS.bodyLength - 200).trimEnd()}\n\n…(cut here: the rest is in ${source})`;
    // The folder right under the imported one: the sprint, not a "Backend" folder inside it.
    const group = f.trail.length ? groupName(f.trail[0]!) : null;
    return { id, title: title.slice(0, TASK_LIMITS.titleLength), body: cut || null, status, type: typeOf(name.word ?? fromHeading?.word ?? null), group, source };
  });

  // Tasks without a key are numbered in this order: Sprint 2 before Sprint 10.
  drafts.sort((a, b) => a.source.localeCompare(b.source, undefined, { numeric: true, sensitivity: 'base' }));

  // An id that more than one task has isn't a key. When numbers repeat (story 08 of every sprint),
  // the numbers count within their folder, so none of them is a key: those tasks get T-<n>.
  const count = new Map<string, number>();
  const keyOf = (id: NonNullable<(typeof drafts)[number]['id']>) => (id.numeric ? numberedTaskKey(id.id) : id.id);
  for (const d of drafts) if (d.id) count.set(keyOf(d.id), (count.get(keyOf(d.id)) ?? 0) + 1);
  const shared = [...count].filter(([, n]) => n > 1).map(([k]) => k);
  const numbersRepeat = drafts.some((d) => d.id?.numeric && count.get(keyOf(d.id))! > 1);
  if (numbersRepeat) notes.push('Task numbers repeat from folder to folder (story 1 of every sprint), so they are not used as keys: those tasks get the next free T-<n>');
  const sharedKeys = shared.filter((k) => !/^T-\d+$/.test(k) || !numbersRepeat);
  if (sharedKeys.length && !numbersRepeat) notes.push(`${sharedKeys.length} id${sharedKeys.length === 1 ? ' is' : 's are'} used by more than one task (${sharedKeys.slice(0, 5).join(', ')}${sharedKeys.length > 5 ? ', …' : ''}): those tasks get the next free T-<n> instead`);

  const tasks = drafts.map(({ id, ...rest }): ScannedTask => {
    const key = id && count.get(keyOf(id)) === 1 && !(id.numeric && numbersRepeat) ? keyOf(id) : undefined;
    return key ? { key, ...rest } : rest;
  });
  return { tasks, notes };
}

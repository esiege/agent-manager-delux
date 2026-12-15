// A task's commits: every commit whose subject names the task, so its page shows what changed, not
// only the last commit. The PC reads them from git (agentctl tasks sync, after each commit or run's
// end), job commits included, and sends them to POST /tasks/commits; the task page lists them, the
// ones that change more than notes marked.

import { normalizeTaskKey, taskKeysIn } from './tasks';

export const TASK_COMMIT_LIMITS = {
  /** Commits kept on one task; the oldest drop off. */
  kept: 300,
  /** Files listed for one commit (its totals count them all). */
  files: 40,
  subjectLength: 300,
  pathLength: 300,
  /** Commits sent in one POST /tasks/commits. */
  sent: 200,
  /** Days a PC's first read of a repo goes back. */
  firstDays: 7,
  /** Commits a PC reads at once. */
  read: 3000,
} as const;

/** One file a commit changed: lines added and taken out (null for a binary file). */
export interface TaskCommitFile {
  path: string;
  added: number | null;
  removed: number | null;
}

export interface TaskCommit {
  sha: string;
  /** When it was made (the author's time). */
  at: string;
  subject: string;
  url?: string | null;
  /** The first TASK_COMMIT_LIMITS.files files, the most changed first. */
  files: TaskCommitFile[];
  /** Every file it changed, and its lines: more than files lists when it changed many. */
  fileCount: number;
  added: number;
  removed: number;
  /** It changed something besides notes (Markdown, text, a docs or tasks folder): code, config, content, scripts. */
  code: boolean;
}

/** A commit as the PC sends it, with the tasks its subject names. */
export interface TaskCommitInput extends TaskCommit {
  keys: string[];
}

/** POST /api/v1/tasks/commits. */
export interface TaskCommitsInput {
  project: string;
  commits: TaskCommitInput[];
}

export interface TaskCommitsResponse {
  ok: true;
  project: string;
  /** The tasks that got a commit they didn't have. */
  updated: string[];
  /** Keys named by commits that aren't tasks of the project. */
  unknown: string[];
}

/** One task's commits, kept apart from the task so saving a task never drops them. */
export interface TaskCommitsDoc {
  /** The task's id. */
  id: string;
  project: string;
  key: string;
  commits: TaskCommit[];
  updatedAt: string;
}

/** Notes, not changes to what the project makes: Markdown and text files, and anything in a docs or tasks folder. */
export function isNotesPath(path: string): boolean {
  const p = path.replace(/\\/g, '/').toLowerCase();
  if (/\.(md|markdown|txt|rst|adoc)$/.test(p)) return true;
  return p.split('/').slice(0, -1).some((part) => part === 'docs' || part === 'doc' || part === 'tasks' || part === 'notes');
}

/** Whether a commit changed more than notes: give it every file it changed. */
export const changesCode = (files: readonly Pick<TaskCommitFile, 'path'>[]): boolean => files.some((f) => !isNotesPath(f.path));

/**
 * The tasks a commit's subject names: what taskKeysIn finds ("T-12: ...", "Task 1763"), and every
 * other key in it with the same letters as one of those, or T- ("T-2745 done: ...; T-2723 cloud rays").
 */
export function commitTaskKeys(subject: string): string[] {
  const keys = new Set(taskKeysIn(subject));
  const prefixes = new Set(['T', ...[...keys].map((k) => k.slice(0, k.lastIndexOf('-')))]);
  for (const m of subject.matchAll(/(?<![A-Za-z0-9-])([A-Za-z][A-Za-z0-9]{0,15})-(\d{1,6})(?![A-Za-z0-9])/g)) {
    if (prefixes.has(m[1]!.toUpperCase())) keys.add(normalizeTaskKey(`${m[1]}-${m[2]}`));
  }
  return [...keys].slice(0, 10);
}

/** A task's commits with `added` in: one per commit (the newer copy wins), newest first, at most TASK_COMMIT_LIMITS.kept. */
export function mergeTaskCommits(had: readonly TaskCommit[], added: readonly TaskCommit[]): TaskCommit[] {
  const bySha = new Map(had.map((c) => [c.sha, c]));
  for (const c of added) bySha.set(c.sha, c);
  return [...bySha.values()].sort((a, b) => b.at.localeCompare(a.at) || a.sha.localeCompare(b.sha)).slice(0, TASK_COMMIT_LIMITS.kept);
}

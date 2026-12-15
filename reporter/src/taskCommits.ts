// The commits that name tasks, read from git for agentctl tasks sync: every one since the last read
// (a job's commits too, not only those a session reported), with the files each changed, so a task's
// page shows all its work. What was read last is kept per repo next to the task folders.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { TASK_COMMIT_LIMITS, changesCode, commitTaskKeys, type TaskCommitFile, type TaskCommitInput } from '@agent-manager-delux/shared';
import { readJsonFile, writeJsonFile } from './files';
import { commitWebUrl } from './git';
import { paths } from './paths';

interface CommitsState {
  repo: string;
  /** HEAD when it was last read: the next read starts after it. */
  head: string;
  readAt: string;
}

const stateFile = (repo: string) =>
  join(paths.taskFolders(), `${createHash('sha1').update(process.platform === 'win32' ? resolve(repo).toLowerCase() : resolve(repo)).digest('hex').slice(0, 16)}.commits`);

export const readCommitsState = (repo: string): CommitsState | null => readJsonFile<CommitsState>(stateFile(repo));
export const writeCommitsState = (repo: string, head: string, at: string): void => writeJsonFile(stateFile(repo), { repo: resolve(repo), head, readAt: at } satisfies CommitsState);

function git(repo: string, args: string[]): string {
  return execFileSync('git', ['-C', repo, '-c', 'core.quotepath=off', ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout: 120_000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

/**
 * Parses `git log --format=%x01%H%x09%aI%x09%s --numstat`: the commits whose subject names a task,
 * each with its files (the most changed first, at most TASK_COMMIT_LIMITS.files) and totals.
 */
export function parseTaskCommits(out: string, remote: string | null): TaskCommitInput[] {
  const commits: TaskCommitInput[] = [];
  let current: { sha: string; at: string; subject: string; keys: string[]; files: TaskCommitFile[] } | null = null;
  const finish = () => {
    if (!current || !current.keys.length) return;
    const { files, ...rest } = current;
    const lines = (f: TaskCommitFile) => (f.added ?? 0) + (f.removed ?? 0);
    const url = remote ? commitWebUrl(remote, rest.sha) : null;
    commits.push({
      ...rest,
      ...(url ? { url } : {}),
      files: [...files].sort((a, b) => lines(b) - lines(a)).slice(0, TASK_COMMIT_LIMITS.files),
      fileCount: files.length,
      added: files.reduce((n, f) => n + (f.added ?? 0), 0),
      removed: files.reduce((n, f) => n + (f.removed ?? 0), 0),
      code: changesCode(files),
    });
  };
  for (const raw of out.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('\x01')) {
      finish();
      const [sha = '', when = '', ...subject] = line.slice(1).split('\t');
      const ms = Date.parse(when);
      const text = subject.join('\t').slice(0, TASK_COMMIT_LIMITS.subjectLength);
      current = /^[0-9a-f]{40,64}$/.test(sha) && !Number.isNaN(ms) ? { sha, at: new Date(ms).toISOString(), subject: text, keys: commitTaskKeys(text), files: [] } : null;
      continue;
    }
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (!m || !current) continue;
    current.files.push({ path: m[3]!.slice(0, TASK_COMMIT_LIMITS.pathLength), added: m[1] === '-' ? null : Number(m[1]), removed: m[2] === '-' ? null : Number(m[2]) });
  }
  finish();
  return commits;
}

/**
 * The commits on HEAD's line since `since` (HEAD at the last read) that name tasks; with no `since`
 * (or one git no longer has), those of the last `days` days. Null when git can't say.
 */
export function readTaskCommits(repo: string, since: string | null, days: number = TASK_COMMIT_LIMITS.firstDays): { head: string; commits: TaskCommitInput[] } | null {
  let head: string;
  try {
    head = git(repo, ['rev-parse', 'HEAD']).trim();
  } catch {
    return null;
  }
  if (since === head) return { head, commits: [] };
  let remote: string | null = null;
  try {
    remote = git(repo, ['remote', 'get-url', 'origin']).trim() || null;
  } catch {
    // No origin: no links.
  }
  const format = ['log', '--no-merges', '--no-renames', `-n${TASK_COMMIT_LIMITS.read}`, '--format=%x01%H%x09%aI%x09%s', '--numstat'];
  const read = (range: string[]) => parseTaskCommits(git(repo, [...format, ...range]), remote);
  try {
    if (since) {
      try {
        return { head, commits: read([`${since}..HEAD`]) };
      } catch {
        // The last read's HEAD is gone (rewritten): read by days instead.
      }
    }
    return { head, commits: read([`--since=${days}.days`, 'HEAD']) };
  } catch {
    return null;
  }
}

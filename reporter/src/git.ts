// Reads the project folder, branch and HEAD straight from .git, without starting git (hooks
// must stay fast). commitInfo() does start git, and is only used when work is reported finished.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { projectNow } from './projectNames';

/** The repo root above `cwd`, or null outside a repo. */
export function findRepoRoot(cwd: string): string | null {
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The repo's git folder. Handles worktrees, where .git is a file pointing at it. */
function gitDirOf(repoRoot: string): string | null {
  let gitDir = join(repoRoot, '.git');
  if (statSync(gitDir).isFile()) {
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, 'utf8'))?.[1]?.trim();
    if (!pointer) return null;
    gitDir = isAbsolute(pointer) ? pointer : resolve(repoRoot, pointer);
  }
  return gitDir;
}

/** The current branch, a short commit id when detached, or null. */
export function readBranch(repoRoot: string): string | null {
  try {
    const gitDir = gitDirOf(repoRoot);
    if (!gitDir) return null;
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head)?.[1];
    return ref ?? (/^[0-9a-f]{7,}$/.test(head) ? head.slice(0, 7) : null);
  } catch {
    return null;
  }
}

/** The project name: the repo folder's name, or the working folder's name outside a repo; or what it was renamed to. */
export function projectName(cwd: string): string {
  return projectNow(basename(findRepoRoot(cwd) ?? resolve(cwd)) || cwd);
}

/**
 * The project a folder belongs to for sure: its repo's main folder, also from a worktree or a copy
 * git made of it. Null when the folder is gone or in no repo.
 */
export function repoProject(cwd: string): string | null {
  try {
    if (!existsSync(cwd)) return null;
    const root = findRepoRoot(cwd);
    const gitDir = root && gitDirOf(root);
    if (!root || !gitDir) return null;
    const shared = join(gitDir, 'commondir');
    if (!existsSync(shared)) return projectNow(basename(root)) || null;
    const common = resolve(gitDir, readFileSync(shared, 'utf8').trim());
    return projectNow(basename(basename(common) === '.git' ? dirname(common) : root)) || null;
  } catch {
    return null;
  }
}

/** The commit HEAD points at, or null (no commits yet, or not readable). */
export function readHead(repoRoot: string): string | null {
  try {
    const gitDir = gitDirOf(repoRoot);
    if (!gitDir) return null;
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
    if (!ref) return /^[0-9a-f]{40,64}$/.test(head) ? head : null;
    // A worktree keeps its own HEAD but shares refs with the main repo.
    const common = existsSync(join(gitDir, 'commondir'))
      ? resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim())
      : gitDir;
    for (const dir of [gitDir, common]) {
      const file = join(dir, ref);
      if (existsSync(file)) return readFileSync(file, 'utf8').trim() || null;
    }
    const packed = join(common, 'packed-refs');
    if (!existsSync(packed)) return null;
    const line = readFileSync(packed, 'utf8')
      .split('\n')
      .find((l) => l.endsWith(` ${ref}`));
    return line?.split(' ')[0] ?? null;
  } catch {
    return null;
  }
}

export interface CommitInfo {
  sha: string;
  subject: string;
  branch: string | null;
  /** A web link to the commit when the remote is on a known host. */
  url: string | null;
  /** Whether a remote branch has it yet. */
  pushed: boolean;
}

function git(repoRoot: string, args: string[]): string {
  return execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

/** The repo's origin remote, or null when it has none. */
export function originUrl(repoRoot: string): string | null {
  try {
    return git(repoRoot, ['remote', 'get-url', 'origin']) || null;
  } catch {
    return null;
  }
}

/** The full id of a commit the repo has, from a short one or a ref; null when it has none. */
export function resolveCommit(repoRoot: string, ref: string): string | null {
  try {
    return git(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) || null;
  } catch {
    return null;
  }
}

/** The web page of a commit on GitHub, GitLab, Bitbucket or Azure DevOps, from the remote's URL. */
export function commitWebUrl(remote: string, sha: string): string | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)([^/:]+)[/:](.+?)(?:\.git)?\/?$/.exec(remote.trim());
  if (!m) return null;
  const [, host, path] = m as unknown as [string, string, string];
  if (host === 'github.com') return `https://github.com/${path}/commit/${sha}`;
  if (host.includes('gitlab')) return `https://${host}/${path}/-/commit/${sha}`;
  if (host === 'bitbucket.org') return `https://bitbucket.org/${path}/commits/${sha}`;
  if (host === 'dev.azure.com' || host.endsWith('visualstudio.com')) {
    const ado = /^(?:v3\/)?([^/]+)\/([^/]+)\/(?:_git\/)?([^/]+)$/.exec(path);
    return ado ? `https://dev.azure.com/${ado[1]}/${ado[2]}/_git/${ado[3]}/commit/${sha}` : null;
  }
  return null;
}

/** The web address of a file at a commit, less its path, on GitHub, GitLab or Bitbucket: add "path#L12-L30". */
export function fileWebBase(remote: string, sha: string): string | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)([^/:]+)[/:](.+?)(?:\.git)?\/?$/.exec(remote.trim());
  if (!m) return null;
  const [, host, path] = m as unknown as [string, string, string];
  if (host === 'github.com') return `https://github.com/${path}/blob/${sha}/`;
  if (host.includes('gitlab')) return `https://${host}/${path}/-/blob/${sha}/`;
  if (host === 'bitbucket.org') return `https://bitbucket.org/${path}/src/${sha}/`;
  return null;
}

/** The repo's HEAD, where its files are on the web, and its latest commits one a line. Nulls when git isn't there. */
export function repoSummary(repoRoot: string, commits = 30): { sha: string | null; fileBase: string | null; log: string | null } {
  const sha = readHead(repoRoot);
  let fileBase: string | null = null;
  let log: string | null = null;
  try {
    if (sha) fileBase = fileWebBase(git(repoRoot, ['remote', 'get-url', 'origin']), sha);
  } catch {
    // No origin remote.
  }
  try {
    log = git(repoRoot, ['log', `-n${commits}`, '--date=format:%m-%d %H:%M', '--format=%h %ad %s']) || null;
  } catch {
    // No git, or no commits.
  }
  return { sha, fileBase, log };
}

/** What a report of finished work says about a commit. Null when git isn't there or fails. */
export function commitInfo(repoRoot: string, sha: string): CommitInfo | null {
  try {
    const subject = git(repoRoot, ['log', '-1', '--format=%s', sha]);
    let url: string | null = null;
    try {
      url = commitWebUrl(git(repoRoot, ['remote', 'get-url', 'origin']), sha);
    } catch {
      // No origin remote.
    }
    let pushed = false;
    try {
      pushed = git(repoRoot, ['branch', '-r', '--contains', sha]) !== '';
    } catch {
      // Unknown: treat as not pushed.
    }
    return { sha, subject, branch: readBranch(repoRoot), url, pushed };
  } catch {
    return null;
  }
}

/**
 * The full id of the newest of `ids` (short commit ids, newest first) this repo has. One since
 * rebased onto HEAD's line (a pull) is found there by its subject. A commit already there at
 * `since` (HEAD when the request began) is older work merely shown, and skipped. Null when none is.
 */
export function resolveOwnCommit(repoRoot: string, ids: string[], since?: string): string | null {
  for (const id of ids) {
    let sha: string;
    try {
      sha = git(repoRoot, ['rev-parse', '--verify', '--quiet', `${id}^{commit}`]);
    } catch {
      continue;
    }
    if (!sha) continue;
    if (since) {
      try {
        git(repoRoot, ['merge-base', '--is-ancestor', sha, since]);
        continue;
      } catch {
        // Made since the request began.
      }
    }
    try {
      git(repoRoot, ['merge-base', '--is-ancestor', sha, 'HEAD']);
      return sha;
    } catch {
      // Not on HEAD's line: rebased, or on another branch.
    }
    try {
      const subject = git(repoRoot, ['log', '-1', '--format=%s', sha]);
      const copy = git(repoRoot, ['log', '-n200', '--format=%H%x09%s', 'HEAD'])
        .split('\n')
        .find((l) => l.slice(l.indexOf('\t') + 1) === subject);
      if (copy) return copy.slice(0, copy.indexOf('\t'));
    } catch {
      // Keep the commit as printed.
    }
    return sha;
  }
  return null;
}

/**
 * The commit a request made, by the `ids` its own git printed; null when none of them is one. HEAD
 * is never the answer instead: in a checkout shared with other agents it's often their commit, and
 * the report would move their task to this session's loop (T-205).
 */
export function ownCommitInfo(repoRoot: string, ids: string[], since?: string): CommitInfo | null {
  const sha = resolveOwnCommit(repoRoot, ids, since);
  return sha ? commitInfo(repoRoot, sha) : null;
}

/** True when the working tree has changes that aren't committed. Null when git can't tell. */
export function hasUncommittedChanges(repoRoot: string): boolean | null {
  try {
    return git(repoRoot, ['status', '--porcelain']) !== '';
  } catch {
    return null;
  }
}

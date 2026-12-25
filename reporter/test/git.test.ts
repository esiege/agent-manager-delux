import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownCommitInfo } from '../src/git';

let root: string;
const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
function commit(subject: string): string {
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', subject);
  return git('rev-parse', 'HEAD');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'am-own-commit-'));
  git('init', '-q');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('ownCommitInfo', () => {
  it("finds the request's own commit under another loop's newer one", () => {
    const since = commit('Before');
    const mine = commit('T-1: mine');
    commit('T-2: theirs');
    expect(ownCommitInfo(root, [mine.slice(0, 7)], since)).toMatchObject({ sha: mine, subject: 'T-1: mine' });
  });

  it("names none when the request printed none, or only older ones, rather than another loop's newest", () => {
    const since = commit('Before');
    commit('T-2: theirs');
    expect(ownCommitInfo(root, [], since)).toBeNull();
    expect(ownCommitInfo(root, [since.slice(0, 7)], since)).toBeNull();
  });
});

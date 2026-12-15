import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commitTaskKeys, isNotesPath } from '@agent-manager-delux/shared';
import { readTaskCommits } from '../src/taskCommits';

let root: string;
const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
function commit(subject: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', subject);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'am-commits-'));
  git('init', '-q');
  git('remote', 'add', 'origin', 'https://github.com/o/r.git');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('commits that name tasks', () => {
  it('finds the keys a subject names', () => {
    expect(commitTaskKeys('T-2745 done: package profiles; T-2723 cloud rays -44%')).toEqual(['T-2745', 'T-2723']);
    expect(commitTaskKeys('Task 2723 filed: late lag')).toEqual(['T-2723']);
    expect(commitTaskKeys('O-8: one call; also UTF-8 text')).toEqual(['O-8']);
    expect(commitTaskKeys('Optimize C-crateexports: the food bone')).toEqual([]);
  });

  it('tells notes from changes', () => {
    expect(isNotesPath('Docs/perf/OPTIMIZE_LOOP.md')).toBe(true);
    expect(isNotesPath('Tasks/in-progress/x.json')).toBe(true);
    expect(isNotesPath('Source/VwPickup.cpp')).toBe(false);
    expect(isNotesPath('Scripts/opt_job_lib.sh')).toBe(false);
  });

  it('reads every commit naming a task since the last read, with its files, and marks the ones that change code', () => {
    commit('T-1: notes', { 'Docs/a.md': 'a\nb\n' });
    commit('no task here', { 'x.txt': 'x' });
    const first = readTaskCommits(root, null)!;
    expect(first.commits.map((c) => [c.subject, c.code, c.keys])).toEqual([['T-1: notes', false, ['T-1']]]);
    expect(first.commits[0]).toMatchObject({ fileCount: 1, added: 2, removed: 0, url: expect.stringContaining('https://github.com/o/r/commit/') });

    commit('T-1: the fix', { 'Source/a.cpp': 'int a;\n', 'Docs/a.md': 'a\n' });
    const next = readTaskCommits(root, first.head)!;
    expect(next.commits).toHaveLength(1);
    expect(next.commits[0]).toMatchObject({ subject: 'T-1: the fix', code: true, fileCount: 2, added: 1, removed: 1 });
    expect(next.commits[0]!.files.map((f) => f.path)).toEqual(['Docs/a.md', 'Source/a.cpp']);
    expect(readTaskCommits(root, next.head)!.commits).toEqual([]);
  });
});

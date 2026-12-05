import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changedTasks, lockTaskFolder, readTaskFolder, rememberTaskFolder, taskFolders, unlockTaskFolder } from '../src/taskSync';
import type { ScannedTask } from '../src/tasks';

let home: string;
const task = (source: string, title: string, status: ScannedTask['status'] = 'new'): ScannedTask => ({ title, body: null, status, type: null, group: null, source });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'am-sync-'));
  process.env.AGENT_MANAGER_HOME = home;
});
afterEach(() => {
  delete process.env.AGENT_MANAGER_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe('task sync', () => {
  it('remembers an imported folder by repo, and finds only the tasks that changed since', () => {
    const repo = join(home, 'repo');
    const folder = join(repo, 'Tasks');
    const a = task('Tasks/1-a.md', 'A');
    const b = task('Tasks/2-b.md', 'B');
    expect(changedTasks(null, [a, b])).toEqual([a, b]);
    rememberTaskFolder({ folder, base: repo, project: 'Vanworld', skip: [] }, [a, b], '2026-12-04T12:00:00.000Z');
    expect(taskFolders(repo).map((f) => f.project)).toEqual(['Vanworld']);
    expect(taskFolders(join(home, 'other'))).toEqual([]);

    const done = task('Tasks/2-b.md', 'B', 'done');
    const c = task('Tasks/3-c.md', 'C');
    expect(changedTasks(readTaskFolder(folder), [a, done, c])).toEqual([done, c]);
    // What a sync sent is remembered on top of the rest.
    rememberTaskFolder({ folder, base: repo, project: 'Vanworld', skip: [] }, [done], '2026-12-04T13:00:00.000Z');
    expect(changedTasks(readTaskFolder(folder), [a, done, c])).toEqual([c]);
  });

  it('lets one sync of a folder run at a time', () => {
    const folder = join(home, 'repo', 'Tasks');
    expect(lockTaskFolder(folder)).toBe(true);
    expect(lockTaskFolder(folder)).toBe(false);
    unlockTaskFolder(folder);
    expect(lockTaskFolder(folder)).toBe(true);
    unlockTaskFolder(folder);
  });
});

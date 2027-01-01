import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { projectName, repoProject } from '../src/git';
import { keepProjectNames, projectNow } from '../src/projectNames';
import { listSessions, readSession, writeSession, type SessionRecord } from '../src/sessions';

let root: string;
const before = process.env.AGENT_MANAGER_HOME;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'am-names-'));
  process.env.AGENT_MANAGER_HOME = join(root, 'home');
  mkdirSync(join(root, 'old-game', '.git'), { recursive: true });
});
afterEach(() => {
  if (before === undefined) delete process.env.AGENT_MANAGER_HOME;
  else process.env.AGENT_MANAGER_HOME = before;
  rmSync(root, { recursive: true, force: true });
});

it('goes by what the heartbeat said renamed projects are called', () => {
  const folder = join(root, 'old-game');
  const s: SessionRecord = { sessionId: 's1', agentId: 'pc/claude/s1', name: 'old-game-3f2a', project: 'old-game', cwd: folder, pid: 1, startedAt: '2026-12-20T00:00:00Z', endedAt: null, details: {} };
  writeSession(s);
  expect(projectName(folder)).toBe('old-game');
  keepProjectNames(undefined); // An older manager says nothing.
  keepProjectNames([{ from: 'Old-Game', to: 'The Game' }]);
  expect(projectNow('OLD-GAME')).toBe('The Game');
  expect(projectName(folder)).toBe('The Game');
  expect(repoProject(folder)).toBe('The Game');
  expect(readSession('s1')).toMatchObject({ project: 'The Game', name: 'The Game-3f2a', cwd: folder });
  expect(listSessions().map((x) => x.project)).toEqual(['The Game']);
  keepProjectNames([]);
  expect(readSession('s1')).toEqual(s);
});

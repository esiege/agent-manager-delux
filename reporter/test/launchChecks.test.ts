import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LoopResumeOrder } from '@agent-manager-delux/shared';
import type { Config } from '../src/config';
import { forgetLaunch, launchDeps, newLoopScript, resumeLoops, resumeScript, startLoops, startTasks } from '../src/resume';
import { writeSession, type SessionRecord } from '../src/sessions';

const SID = '5d0c2f8e-7a41-4c1e-9b7e-2f4f3c1d9a10';
const real = { ...launchDeps };

describe('what a launch needs, checked before a restart ends anything', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'agentctl-launch-checks-'));
    process.env.AGENT_MANAGER_HOME = home;
  });
  afterEach(() => {
    Object.assign(launchDeps, real);
    delete process.env.AGENT_MANAGER_HOME;
    rmSync(home, { recursive: true, force: true });
  });

  const config: Config = { url: 'http://127.0.0.1:9', key: 'k', machine: 'pc', messages: true };
  const quiet = () => ({ runGoing: false, helpers: 0, transcriptStillMs: 10 * 60_000 });
  const run = async (order: LoopResumeOrder, surface: string) => {
    const session: SessionRecord = { sessionId: SID, agentId: `pc/claude/${SID}`, name: 'Bot loop', project: 'game', cwd: home, pid: 4242, startedAt: '2026-12-09T10:00:00.000Z', endedAt: null, details: { surface } };
    writeSession(session);
    const opened: string[] = [];
    const ended: (number | null)[] = [];
    await resumeLoops(config, [order], async (c) => void opened.push(c.args.join(' ')), 0, async (pid) => (ended.push(pid), null), quiet);
    const log = readFileSync(join(home, 'reporter.log'), 'utf8');
    return { opened, ended, log };
  };
  const order: LoopResumeOrder = { loop: 'l1', agentId: `pc/claude/${SID}`, name: 'Bot loop', cadenceSeconds: 1200, restart: true };

  it.runIf(process.platform === 'win32')("leaves the session running when this PC doesn't have the plan's token", async () => {
    Object.assign(launchDeps, { hasToken: () => false, claude: () => 'C:\\claude\\claude.exe' });
    const { opened, ended, log } = await run({ ...order, subscription: 'jls' }, 'terminal');
    expect(ended).toEqual([]);
    expect(opened).toEqual([]);
    expect(log).toContain('pc has no token for the subscription jls');
  });

  it.runIf(process.platform === 'win32')("leaves the session running when Claude Code can't be found for its console", async () => {
    Object.assign(launchDeps, { hasToken: () => true, claude: () => null });
    const { opened, ended, log } = await run({ ...order, subscription: 'jls' }, 'vscode');
    expect(ended).toEqual([]);
    expect(opened).toEqual([]);
    expect(log).toContain("Claude Code wasn't found on pc");
  });

  it.runIf(process.platform === 'win32')('restarts onto the plan, with the found Claude Code on the PATH of its window', async () => {
    Object.assign(launchDeps, { hasToken: () => true, claude: () => 'C:\\Users\\me\\.vscode\\extensions\\anthropic.claude-code-2.1.340\\resources\\native-binary\\claude.exe' });
    const { opened, ended } = await run({ ...order, subscription: 'jls' }, 'vscode');
    expect(ended).toEqual([4242]);
    expect(opened).toHaveLength(1);
    const script = readdirSync(join(home, 'resume')).find((n) => /^l1-\w+\.cmd$/.test(n))!;
    const text = readFileSync(join(home, 'resume', script), 'utf8');
    expect(text).toContain('set "PATH=C:\\Users\\me\\.vscode\\extensions\\anthropic.claude-code-2.1.340\\resources\\native-binary;%PATH%"');
    expect(text.indexOf('set "PATH=')).toBeLessThan(text.indexOf('call claude --resume'));
  });

  it.runIf(process.platform === 'win32')("starts a new loop on its order's plan, not main, and not at all without that plan's token", async () => {
    const sessions: SessionRecord[] = [{ sessionId: SID, agentId: `pc/claude/${SID}`, name: 'x', project: 'game', cwd: home, pid: 1, startedAt: '2026-12-09T10:00:00.000Z', endedAt: null, details: {} }];
    const newOrder = { draft: 'd1', project: 'game', name: 'Boss loop', cadenceSeconds: 1200, subscription: 'jls' };
    const opened: string[] = [];
    Object.assign(launchDeps, { hasToken: () => false, claude: () => 'C:\\claude\\claude.exe', setUpCli: () => true });
    await startLoops(config, [newOrder], async (c) => void opened.push(c.args.join(' ')), 0, sessions);
    expect(opened).toEqual([]);
    expect(readFileSync(join(home, 'reporter.log'), 'utf8')).toContain('pc has no token for the subscription jls');
    Object.assign(launchDeps, { hasToken: () => true });
    await startLoops(config, [newOrder], async (c) => void opened.push(c.args.join(' ')), 0, sessions);
    expect(opened).toHaveLength(1);
    expect(readFileSync(join(home, 'resume', 'new-d1.cmd'), 'utf8')).toContain('set "AGENT_MANAGER_SUBSCRIPTION=jls"');
  });

  it.runIf(process.platform === 'win32')('opens a session of its own for a task, once however often the order comes, and nothing for a bad key', async () => {
    const sessions: SessionRecord[] = [{ sessionId: SID, agentId: `pc/claude/${SID}`, name: 'x', project: 'game', cwd: home, pid: 1, startedAt: '2026-12-09T10:00:00.000Z', endedAt: null, details: {} }];
    const opened: string[] = [];
    Object.assign(launchDeps, { hasToken: () => true, claude: () => 'C:\\claude\\claude.exe', setUpCli: () => true });
    const start = (key: string, id: string) => startTasks(config, [{ start: id, project: 'game', key, runSettings: { model: 'opus', effort: 'high' } }], async (c) => void opened.push(c.args.join(' ')), 0, sessions);
    await start('T-1" & calc', 'bad1');
    expect(opened).toEqual([]);
    await start('T-12', 's1');
    await start('T-12', 's1');
    expect(opened).toHaveLength(1);
    const text = readFileSync(join(home, 'resume', 'task-s1.cmd'), 'utf8');
    expect(text).toContain('title Task T-12');
    expect(text).toContain('--model opus --effort high');
    expect(text).toContain('"Work on task T-12 of the project game,');
    expect(text).not.toContain('/loop');
  });

  it.runIf(process.platform === 'win32')('restarts in a new session, in a console even from VS Code, closing the old one', async () => {
    Object.assign(launchDeps, { hasToken: () => true, claude: () => 'C:\\claude\\claude.exe', setUpCli: () => true });
    const { opened, ended, log } = await run({ ...order, fresh: true, force: true }, 'vscode');
    expect(ended).toEqual([4242]);
    expect(opened).toHaveLength(1);
    const script = readdirSync(join(home, 'resume')).find((n) => /^l1-\w+\.cmd$/.test(n))!;
    const text = readFileSync(join(home, 'resume', script), 'utf8');
    expect(text).toContain('"/loop 20m Run the Agent Manager loop named Bot loop.');
    expect(text).not.toContain('--resume');
    expect(log).toContain('opened a new session for Bot loop');
  });

  it("deletes only launch scripts of its own", () => {
    const dir = join(home, 'resume');
    mkdirSync(dir);
    for (const f of [join(dir, 'a.cmd'), join(dir, 'a.exit'), join(home, 'b.cmd')]) writeFileSync(f, '');
    forgetLaunch(join(dir, 'a.exit'), dir);
    forgetLaunch(join(home, 'b.cmd'), dir);
    forgetLaunch(undefined, dir);
    expect(existsSync(join(dir, 'a.exit')) && existsSync(join(home, 'b.cmd')) && existsSync(join(dir, 'a.cmd'))).toBe(true);
    forgetLaunch(join(dir, 'a.cmd'), dir);
    expect(existsSync(join(dir, 'a.cmd'))).toBe(false);
  });

  // Run for real: the stand-in claude deletes the script, as a restart does before it ends the session.
  it.runIf(process.platform === 'win32')('closes the window when its script is gone, without the pause for a failure', () => {
    const file = join(home, 'w.cmd');
    const done = join(home, 'w.exit');
    writeFileSync(join(home, 'claude.cmd'), '@echo off\r\ndel "%AGENT_MANAGER_LAUNCH%"\r\nexit /b 1\r\n');
    writeFileSync(file, newLoopScript(home, 'go', done, []));
    // /k, as the start command runs it: the window stays unless the script itself exits.
    const r = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/k', file], { env: { ...process.env, PATH: `${home};${process.env.PATH}` }, input: 'echo STILL-OPEN\r\nexit\r\n', encoding: 'utf8', timeout: 10_000 });
    expect(existsSync(file)).toBe(false);
    expect(existsSync(done)).toBe(false);
    expect(r.stdout).not.toContain('STILL-OPEN');
  });

  it.runIf(process.platform === 'win32')('needs no Claude Code of its own for a main session that goes back to VS Code', async () => {
    Object.assign(launchDeps, { hasToken: () => false, claude: () => null });
    const { ended, opened } = await run(order, 'vscode');
    expect(ended).toEqual([4242]);
    expect(opened).toHaveLength(1);
  });
});

describe('launch scripts', () => {
  it('put the found Claude Code on the PATH only when given one', () => {
    expect(resumeScript({ sessionId: SID, cwd: 'C:\\r' }, 'go', 'd', [])).not.toContain('set "PATH=');
    expect(resumeScript({ sessionId: SID, cwd: 'C:\\r' }, 'go', 'd', [], [], 'main', 'C:\\x"%y')).toContain('set "PATH=C:\\xy;%PATH%"');
    expect(newLoopScript('C:\\r', 'go', 'd', [], [], 'main', 'C:\\bin')).toContain('set "PATH=C:\\bin;%PATH%"\r\ncall claude "go"');
  });
});

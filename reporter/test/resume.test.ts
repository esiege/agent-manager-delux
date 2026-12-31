import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LoopResumeOrder } from '@agent-manager-delux/shared';
import type { Config } from '../src/config';
import { isAlive } from '../src/proc';
import {
  clearOldLaunches,
  endClaude,
  forgottenSession,
  launchFiles,
  resumeCommand,
  resumeLoops,
  resumePrompt,
  resumeScript,
  safeLoopName,
  sessionBusy,
  goneSessions,
  helperLive,
  helperTranscript,
  transcriptCwd,
  vscodeLink,
  vscodeResumeScript,
  type EndDeps,
} from '../src/resume';
import { listSessions, pruneSessions, readSession, writeContext, writeSession, type SessionRecord } from '../src/sessions';

const SID = '91439573-c024-4665-8b04-85ac233e290c';

describe('restart', () => {
  it('waits for a quiet moment between runs', () => {
    expect(sessionBusy({ runGoing: false, helpers: 0, transcriptStillMs: 5 * 60_000 })).toBeNull();
    expect(sessionBusy({ runGoing: false, helpers: 0, transcriptStillMs: null })).toBeNull();
    expect(sessionBusy({ runGoing: true, helpers: 0, transcriptStillMs: 5 * 60_000 })).toMatch(/run is going/);
    expect(sessionBusy({ runGoing: false, helpers: 1, transcriptStillMs: 5 * 60_000 })).toMatch(/helper/);
    expect(sessionBusy({ runGoing: false, helpers: 0, transcriptStillMs: 30_000 })).toMatch(/transcript/);
    // Which helper, and since when: a record left from one that never said it stopped shows its age.
    expect(sessionBusy({ runGoing: false, helpers: 1, oldestHelper: { type: 'Explore', startedAt: '2026-12-09T14:02:10.000Z' }, transcriptStillMs: null })).toBe(
      'a helper agent is working (Explore, since 14:02 UTC)',
    );
    expect(sessionBusy({ runGoing: false, helpers: 2, oldestHelper: { type: 'general-purpose', startedAt: '2026-12-09T09:05:00.000Z' }, transcriptStillMs: null })).toBe(
      '2 helper agents are working, the oldest (general-purpose, since 09:05 UTC)',
    );
  });

  it("doesn't wait for helpers whose records outlived them", () => {
    expect(helperTranscript('C:/u/.claude/projects/p/abc.jsonl', 'a2c5bf33')).toBe(join('C:/u/.claude/projects/p/abc', 'subagents', 'agent-a2c5bf33.jsonl'));
    const now = Date.parse('2026-12-09T21:13:00Z');
    const sub = { startedAt: '2026-12-09T18:50:00Z' };
    // Its transcript changed a minute ago: working, however long since it started.
    expect(helperLive(sub, now - 60_000, now)).toBe(true);
    // Still for 20 minutes: its stop never came.
    expect(helperLive(sub, now - 20 * 60_000, now)).toBe(false);
    // No transcript: it goes by when it started.
    expect(helperLive(sub, null, now)).toBe(false);
    expect(helperLive({ startedAt: '2026-12-09T20:30:00Z' }, null, now)).toBe(true);
  });

  const deps = (procs: Record<number, string>, opts: { dies?: boolean } = {}) => {
    const alive = new Set(Object.keys(procs).map(Number));
    const killed: number[] = [];
    const d: EndDeps = {
      table: () => new Map(Object.entries(procs).map(([pid, name]) => [Number(pid), { pid: Number(pid), ppid: 1, name }])),
      alive: (pid) => alive.has(pid),
      kill: (pid) => {
        killed.push(pid);
        if (opts.dies !== false) alive.delete(pid);
      },
      wait: async () => undefined,
      self: 99,
    };
    return { d, killed };
  };

  it("ends only the session's Claude Code process", async () => {
    const { d, killed } = deps({ 10: 'claude.exe', 11: 'node.exe', 12: 'Code.exe', 99: 'node.exe' });
    expect(await endClaude(10, d)).toBeNull();
    expect(await endClaude(11, d)).toBeNull();
    expect(killed).toEqual([10, 11]);
    // A PID reused by something else (after a reboot), or by this heartbeat: left alone, and the session is gone.
    expect(await endClaude(12, d)).toBeNull();
    expect(await endClaude(99, d)).toBeNull();
    expect(killed).toEqual([10, 11]);
    // Already gone: nothing to do. No PID on record: can't.
    expect(await endClaude(10, d)).toBeNull();
    expect(await endClaude(null, d)).toMatch(/no process on record/);
  });

  it('takes a PID reused after a reboot as a session gone, even by another Claude Code', async () => {
    const seen = Date.parse('2026-12-24T07:33:42Z');
    const table = new Map([
      [10, { pid: 10, ppid: 1, name: 'claude.exe', startedAt: seen + 3 * 3_600_000 }],
      [11, { pid: 11, ppid: 1, name: 'claude.exe', startedAt: seen - 2_000 }],
      [12, { pid: 12, ppid: 1, name: 'Wispr Flow.exe', startedAt: seen + 3 * 3_600_000 }],
    ]);
    const { d, killed } = deps({ 10: 'claude.exe', 11: 'claude.exe', 12: 'Wispr Flow.exe' });
    const real = { ...d, table: () => table };
    expect(await endClaude(10, real, seen)).toBeNull();
    expect(await endClaude(12, real, seen)).toBeNull();
    expect(killed).toEqual([]);
    expect(await endClaude(11, real, seen)).toBeNull();
    expect(killed).toEqual([11]);

    const record = (pid: number | null, endedAt: string | null = null): SessionRecord => ({ sessionId: `s${pid}`, agentId: `pc/claude/s${pid}`, name: 'Loop', project: 'game', cwd: '.', pid, pidAt: new Date(seen).toISOString(), startedAt: '', endedAt, details: {} });
    expect(goneSessions([record(10), record(11), record(12), record(13), record(null)], table).map((s) => s.pid)).toEqual([10, 12]);
    expect(goneSessions([record(12, 'ended')], table)).toEqual([]);
  });

  it("says so when the process won't end", async () => {
    const { d } = deps({ 10: 'claude.exe' }, { dies: false });
    expect(await endClaude(10, d)).toMatch(/didn't end/);
  });

  // The whole order, on a PC with messages on: nothing reaches the network but the acks, which fail quietly.
  it.runIf(process.platform === 'win32')('ends an open session only when asked to restart it and it is quiet, then reopens it with the settings', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentctl-restart-'));
    process.env.AGENT_MANAGER_HOME = home;
    try {
      const session: SessionRecord = { sessionId: SID, agentId: `pc/claude/${SID}`, name: 'Level loop', project: 'game', cwd: home, pid: 4242, startedAt: '2026-12-04T10:00:00.000Z', endedAt: null, details: { surface: 'vscode' } };
      writeSession(session);
      const config: Config = { url: 'http://127.0.0.1:9', key: 'k', machine: 'pc', messages: true };
      const order: LoopResumeOrder = { loop: 'l1', agentId: session.agentId, name: 'Level loop', cadenceSeconds: 1200, runSettings: { model: 'claude-opus-5-5', effort: 'max' } };
      const opened: string[] = [];
      const open = async (command: { args: string[] }) => void opened.push(command.args.join(' '));
      const ended: (number | null)[] = [];
      const end = async (pid: number | null) => (ended.push(pid), null);
      const quiet = () => ({ runGoing: false, helpers: 0, transcriptStillMs: 10 * 60_000 });

      // A plain resume of an open session: refused, nothing ended.
      await resumeLoops(config, [order], open, 0, end, quiet);
      // A restart mid-run: it waits, and nothing is ended.
      await resumeLoops(config, [{ ...order, restart: true }], open, 0, end, () => ({ ...quiet(), runGoing: true }));
      expect(ended).toEqual([]);
      expect(opened).toEqual([]);

      // Quiet: its process is ended, the session marked so, and it reopens in a console with the loop's model and effort.
      await resumeLoops(config, [{ ...order, restart: true }], open, 0, end, quiet);
      expect(ended).toEqual([4242]);
      expect(readSession(SID)?.endedAt).toEqual(expect.any(String));
      expect(opened).toHaveLength(1);
      expect(opened[0]).toContain('start "Loop"');
      const script = readdirSync(join(home, 'resume')).find((n) => /^l1-\w+\.cmd$/.test(n))!;
      expect(readFileSync(join(home, 'resume', script), 'utf8')).toContain(`call claude --resume ${SID} --model claude-opus-5-5 --effort max --no-chrome "/loop 20m`);
    } finally {
      delete process.env.AGENT_MANAGER_HOME;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("names each launch's files its own, and clears the loop's older ones", () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentctl-launch-'));
    try {
      const a = launchFiles(dir, 'l1', 'aaa');
      expect(a).toEqual({ key: 'l1-aaa', script: join(dir, 'l1-aaa.cmd'), done: join(dir, 'l1-aaa.exit') });
      for (const name of ['l1.cmd', 'l1.exit', 'l1.settings.json', 'l1-old.cmd', 'l1-old.exit', 'l1-aaa.cmd', 'l1-aaa.settings.json', 'l10-x.cmd', 'l2.cmd', 'new-l1.cmd']) {
        writeFileSync(join(dir, name), '');
      }
      clearOldLaunches(dir, 'l1', a.key);
      expect(readdirSync(dir).sort()).toEqual(['l1-aaa.cmd', 'l1-aaa.settings.json', 'l10-x.cmd', 'l2.cmd', 'new-l1.cmd']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // What went wrong before: a restart rewrote the script the ended session's window was still
  // running, with a shorter command line (Sonnet to Opus). That window read on into the new script
  // and wrote "ECHO is off." into the exit file, so a restart that worked was reported as failed.
  it.runIf(process.platform === 'win32')("restarts a session it opened itself without taking the old window's end for the new one's", async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentctl-relaunch-'));
    const bin = join(home, 'bin');
    mkdirSync(bin);
    // A stand-in claude: writes its PID in the session's folder, then stays, as a session does.
    writeFileSync(join(bin, 'claude.cmd'), `@echo off\r\nnode -e "require('fs').writeFileSync('claude.pid', String(process.pid)); setTimeout(() => {}, 60000)"\r\n`);
    const path = process.env.PATH;
    process.env.AGENT_MANAGER_HOME = home;
    process.env.PATH = `${bin};${path}`;
    const windows: ChildProcess[] = [];
    const scripts: string[] = [];
    const ended = (w: ChildProcess) => (w.exitCode === null ? new Promise((r) => w.once('exit', r)) : null);
    const pidFile = join(home, 'claude.pid');
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const nextPid = async (not: number | null) => {
      for (let i = 0; i < 100; i++) {
        const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : null;
        if (pid && pid !== not) return pid;
        await wait(100);
      }
      throw new Error('the stand-in claude never started');
    };
    let last: number | null = null;
    try {
      const session: SessionRecord = { sessionId: SID, agentId: `pc/claude/${SID}`, name: 'Boss loop', project: 'game', cwd: home, pid: null, startedAt: '2026-12-09T18:00:00.000Z', endedAt: '2026-12-09T18:10:00.000Z', details: {} };
      writeSession(session);
      const config: Config = { url: 'http://127.0.0.1:9', key: 'k', machine: 'pc', messages: true };
      const order: LoopResumeOrder = { loop: 'l1', agentId: session.agentId, name: 'Boss loop', cadenceSeconds: 1800, runSettings: { model: 'claude-sonnet-5-5', effort: 'medium' } };
      // Its window, hidden: cmd runs the script the start command names.
      const open = async (command: { args: string[] }) => {
        const script = /"([^"]+\.cmd)"$/.exec(command.args[0]!)![1]!;
        scripts.push(script);
        windows.push(spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', script], { cwd: home, stdio: 'ignore', windowsHide: true }));
      };
      const quiet = () => ({ runGoing: false, helpers: 0, transcriptStillMs: null });
      const end = (pid: number | null) =>
        endClaude(pid, { table: () => new Map([[pid!, { pid: pid!, ppid: 0, name: 'node.exe' }]]), alive: isAlive, kill: (p) => process.kill(p), wait, self: process.pid });

      // Resumed on Sonnet, from the manager's own script.
      await resumeLoops(config, [order], open, 1000, end, quiet);
      const first = await nextPid(null);
      last = first;
      writeSession({ ...session, pid: first, endedAt: null });

      // Restarted on Opus: the first session's window ends, and the new one opens and stays.
      await resumeLoops(config, [{ ...order, restart: true, runSettings: { model: 'claude-opus-5-5', effort: 'medium' } }], open, 3000, end, quiet);
      last = await nextPid(first);
      // However slow the PC, the old window has read its script to the end before the checks.
      await ended(windows[0]!);
      expect(scripts).toHaveLength(2);
      expect(existsSync(scripts[1]!.replace(/\.cmd$/, '.exit'))).toBe(false);
      const log = readFileSync(join(home, 'reporter.log'), 'utf8');
      expect(log).not.toMatch(/ended at once/);
      expect(log.match(/resume: reopened/g)).toHaveLength(2);
      // The script the new window got, not any in the folder: Windows won't delete the old one while its
      // window reads it, and then it stays until the next launch.
      expect(readFileSync(scripts[1]!, 'utf8')).toContain('--model claude-opus-5-5 --effort medium');
    } finally {
      if (last && isAlive(last)) process.kill(last);
      await Promise.all(windows.map(ended));
      process.env.PATH = path;
      delete process.env.AGENT_MANAGER_HOME;
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('resume', () => {
  it('builds the prompt from a safe loop name', () => {
    expect(safeLoopName('Opt "loop" & rm -rf %PATH% ^x')).toBe('Opt loop rm -rf PATH x');
    const prompt = resumePrompt({ name: 'Optimize loop', cadenceSeconds: 1800 });
    expect(prompt).toMatch(/^\/loop 30m Carry on the Agent Manager loop named Optimize loop/);
    expect(prompt).not.toMatch(/["%^&|<>]/);
  });

  it('clears the session variables it inherited, and opens a window only on Windows', () => {
    const script = resumeScript({ sessionId: SID, cwd: 'C:\\repos\\game' }, '/loop 30m go', 'C:\\x\\done', ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'PATH', 'CLAUDE_SETTINGS_PATH'])!;
    expect(script).toContain('set CLAUDECODE=\r\n');
    expect(script).toContain('set CLAUDE_CODE_SESSION_ID=\r\n');
    expect(script).not.toContain('set PATH=');
    expect(script).not.toContain('set CLAUDE_SETTINGS_PATH=');
    expect(script).toContain(`call claude --resume ${SID} "/loop 30m go"`);
    expect(resumeScript({ sessionId: 'x & calc', cwd: 'C:\\' }, 'p', 'd', [])).toBeNull();
    // The loop's own model and so on go on the command line.
    expect(resumeScript({ sessionId: SID, cwd: 'C:\\r' }, 'go', 'd', [], ['--model', 'sonnet', '--effort', 'low'])).toContain(`call claude --resume ${SID} --model sonnet --effort low "go"`);
    expect(resumeCommand('C:\\a\\b.cmd', 'win32')?.args[0]).toBe('/d /c start "Loop" "C:\\a\\b.cmd"');
    expect(resumeCommand('/a/b', 'linux')).toBeNull();
  });

  it('reopens a VS Code session through the extension link, in a hidden script', () => {
    expect(vscodeLink(SID, '/loop 30m go on')).toBe(`vscode://anthropic.claude-code/open?session=${SID}&prompt=%2Floop%2030m%20go%20on`);
    const script = vscodeResumeScript({ sessionId: SID, cwd: 'C:\\repos\\game' }, '/loop 30m go', 'C:\\x\\done', ['CLAUDECODE'])!;
    expect(script).toContain('set CLAUDECODE=\r\n');
    expect(script).toContain('call code "C:\\repos\\game"');
    // Percent signs doubled for the batch file.
    expect(script).toContain(`start "" "vscode://anthropic.claude-code/open?session=${SID}&prompt=%%2Floop%%2030m%%20go"`);
    expect(script).not.toContain('claude --resume');
    expect(vscodeResumeScript({ sessionId: 'x & calc', cwd: 'C:\\' }, 'p', 'd', [])).toBeNull();
    expect(resumeCommand('C:\\a\\b.cmd', 'win32', true)).toMatchObject({ args: ['/d /c "C:\\a\\b.cmd"'], hidden: true });
  });

  // The script run for real, with a stand-in claude that records what it got.
  it.runIf(process.platform === 'win32')('runs claude without the parent session markers and records its exit code', () => {
    const dir = mkdtempSync(join(tmpdir(), 'am-resume-'));
    writeFileSync(join(dir, 'claude.cmd'), `@echo off\r\n(set CLAUDE & echo ARGS %*) > "${dir}\\seen.txt" 2>&1\r\nexit /b 3\r\n`);
    const done = join(dir, 'done.txt');
    const script = resumeScript({ sessionId: SID, cwd: dir }, '/loop 30m go', done, ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID'])!;
    // Without the pause, so the test doesn't wait on a key.
    writeFileSync(join(dir, 'r.cmd'), script.replace(/^if not .*$/m, ''));
    spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', join(dir, 'r.cmd')], {
      env: { ...process.env, PATH: `${dir};${process.env.PATH}`, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'parent' },
    });
    const seen = readFileSync(join(dir, 'seen.txt'), 'utf8');
    expect(seen).not.toContain('CLAUDECODE=');
    expect(seen).not.toContain('CLAUDE_CODE_SESSION_ID=');
    expect(seen).toContain(`ARGS --resume ${SID} "/loop 30m go"`);
    expect(existsSync(done) && readFileSync(done, 'utf8').trim()).toBe('3');
  });
});

describe('a session no longer on record', () => {
  it('takes its folder from the start of its transcript', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentctl-transcript-'));
    try {
      const file = join(dir, `${SID}.jsonl`);
      const cwd = 'C:\\repos\\game';
      writeFileSync(file, ['{"type":"summary","summary":"x"}', 'not json', JSON.stringify({ type: 'user', cwd, sessionId: SID }), ''].join('\n'));
      expect(transcriptCwd(file)).toBe(cwd);
      expect(transcriptCwd(join(dir, 'gone.jsonl'))).toBeNull();
      const order = { agentId: `pc/claude/${SID}`, name: 'Dev loop' };
      expect(forgottenSession(order, () => file)).toMatchObject({ sessionId: SID, agentId: order.agentId, cwd, pid: null, endedAt: expect.any(String) });
      // Its conversation gone too, or an id that isn't one: nothing to reopen.
      expect(forgottenSession(order, () => null)).toBeNull();
      expect(forgottenSession({ ...order, agentId: 'pc/claude/x & calc' }, () => file)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === 'win32')('reopens it from its transcript, but never restarts one it has no record of', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentctl-forgotten-'));
    process.env.AGENT_MANAGER_HOME = home;
    try {
      const transcript = join(home, `${SID}.jsonl`);
      writeFileSync(transcript, `{"type":"user","cwd":${JSON.stringify(home)}}\n`);
      const config: Config = { url: 'http://127.0.0.1:9', key: 'k', machine: 'pc', messages: true };
      const order: LoopResumeOrder = { loop: 'l1', agentId: `pc/claude/${SID}`, name: 'Dev loop', cadenceSeconds: 1200, runSettings: null };
      const opened: string[] = [];
      const open = async (command: { args: string[] }) => void opened.push(command.args.join(' '));
      const quiet = () => ({ runGoing: false, helpers: 0, transcriptStillMs: null });
      const end = async () => null;
      await resumeLoops(config, [{ ...order, restart: true }], open, 0, end, quiet, () => transcript);
      expect(opened).toEqual([]);
      await resumeLoops(config, [order], open, 0, end, quiet, () => transcript);
      expect(opened).toHaveLength(1);
      const script = readdirSync(join(home, 'resume')).find((n) => n.endsWith('.cmd'))!;
      const text = readFileSync(join(home, 'resume', script), 'utf8');
      expect(text).toContain(`cd /d "${home}"`);
      expect(text).toContain(`call claude --resume ${SID} --no-chrome "/loop 20m`);
    } finally {
      delete process.env.AGENT_MANAGER_HOME;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps a session that ran a loop for 30 days after it ended, others for the days given', () => {
    const home = mkdtempSync(join(tmpdir(), 'agentctl-prune-'));
    process.env.AGENT_MANAGER_HOME = home;
    try {
      const now = Date.parse('2026-12-09T18:00:00.000Z');
      const ended = (days: number) => new Date(now - days * 86_400_000).toISOString();
      const record = (id: string, endedAt: string | null): SessionRecord => ({ sessionId: id, agentId: `pc/claude/${id}`, name: id, project: 'game', cwd: home, pid: null, startedAt: ended(40), endedAt, details: {} });
      writeSession(record('plain-session-3d', ended(3)));
      writeSession(record('loop-session-3d', ended(3)));
      writeContext('loop-session-3d', { loopRan: { id: 'l1', name: 'Dev loop', every: null, at: ended(3) } });
      writeSession(record('loop-session-31d', ended(31)));
      writeContext('loop-session-31d', { loopRan: { id: 'l1', name: 'Dev loop', every: null, at: ended(31) } });
      writeSession(record('open-session-01', null));
      pruneSessions(2, 30, now);
      expect(listSessions().map((s) => s.sessionId).sort()).toEqual(['loop-session-3d', 'open-session-01']);
    } finally {
      delete process.env.AGENT_MANAGER_HOME;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

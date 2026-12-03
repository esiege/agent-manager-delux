import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resumeCommand, resumePrompt, resumeScript, safeLoopName, vscodeLink, vscodeResumeScript } from '../src/resume';

const SID = '91439573-c024-4665-8b04-85ac233e290c';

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

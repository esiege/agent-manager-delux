import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { limitsFrom, statusLineText, subscriptionFromEnv } from '../src/limits';
import { NO_TOKEN_EXIT, orderSubscription, resumeScript, subscriptionLines } from '../src/resume';
import { hasAgentctlStatusLine, withAgentctlStatusLine } from '../src/settings';

const SID = '91439573-c024-4665-8b04-85ac233e290c';

describe('launching on a subscription', () => {
  it('opens on the order’s subscription, else main', () => {
    expect(orderSubscription({ subscription: 'second' })).toBe('second');
    expect(orderSubscription({ subscription: null })).toBe('main');
    expect(orderSubscription({})).toBe('main');
    expect(orderSubscription({ subscription: 'x & calc' })).toBe('main');
  });

  it('runs main on the PC’s own sign-in, clearing any token', () => {
    expect(subscriptionLines('main', 'd')).toEqual(['set "AGENT_MANAGER_SUBSCRIPTION=main"', 'set "CLAUDE_CODE_OAUTH_TOKEN="']);
  });

  it('reads another’s token from its user variable, never holding it', () => {
    const lines = subscriptionLines('second-ultra', 'C:\\d.txt').join('\n');
    expect(lines).toContain('reg query HKCU\\Environment /v CLAUDE_SUB_SECOND_ULTRA');
    expect(lines).toContain('set "AGENT_MANAGER_SUBSCRIPTION=second-ultra"');
    expect(lines).toContain(`echo ${NO_TOKEN_EXIT}`);
  });

  // The script run for real, with a stand-in claude that records the token it got.
  it.runIf(process.platform === 'win32')('hands claude the token, and stops without one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'am-sub-'));
    writeFileSync(join(dir, 'claude.cmd'), `@echo off\r\n(echo TOKEN=%CLAUDE_CODE_OAUTH_TOKEN% & echo SUB=%AGENT_MANAGER_SUBSCRIPTION%) > "${dir}\\seen.txt"\r\nexit /b 0\r\n`);
    const run = (env: Record<string, string>) => {
      const done = join(dir, `done-${Object.keys(env).length}.txt`);
      const script = resumeScript({ sessionId: SID, cwd: dir }, 'go', done, [], [], 'am-test-sub')!;
      writeFileSync(join(dir, 'r.cmd'), script.replace(/ & pause/g, '').replace(/^if not "%CODE%".*$/m, ''));
      spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', join(dir, 'r.cmd')], { env: { ...process.env, PATH: `${dir};${process.env.PATH}`, CLAUDE_CODE_OAUTH_TOKEN: 'inherited', ...env } });
      return done;
    };
    const done = run({ CLAUDE_SUB_AM_TEST_SUB: 'tok-123' });
    const seen = readFileSync(join(dir, 'seen.txt'), 'utf8');
    expect(seen).toContain('TOKEN=tok-123');
    expect(seen).toContain('SUB=am-test-sub');
    expect(readFileSync(done, 'utf8').trim()).toBe('0');

    // No variable: it doesn't fall back to the inherited token or the PC's sign-in.
    writeFileSync(join(dir, 'seen.txt'), '');
    const missing = run({});
    expect(readFileSync(join(dir, 'seen.txt'), 'utf8')).toBe('');
    expect(existsSync(missing) && readFileSync(missing, 'utf8').trim()).toBe(NO_TOKEN_EXIT);
  });
});

describe('status line', () => {
  const input = {
    session_id: SID,
    model: { display_name: 'Opus 5.5' },
    rate_limits: { five_hour: { used_percentage: 23.4, resets_at: 1_900_000_000 }, seven_day: { used_percentage: 41.2, resets_at: 1_900_500_000 } },
  };

  it('shows the model and the subscription’s use', () => {
    expect(statusLineText(input, 'main')).toBe('Opus 5.5 · 5h 23% · week 41%');
    expect(statusLineText(input, 'second')).toBe('Opus 5.5 · second · 5h 23% · week 41%');
    expect(statusLineText({ model: { display_name: 'Opus 5.5' } }, 'main')).toBe('Opus 5.5');
  });

  it('reads the limits as times', () => {
    expect(limitsFrom(input)).toEqual({
      fiveHour: { usedPercent: 23.4, resetsAt: new Date(1_900_000_000_000).toISOString() },
      sevenDay: { usedPercent: 41.2, resetsAt: new Date(1_900_500_000_000).toISOString() },
    });
    expect(limitsFrom({ rate_limits: {} })).toBeNull();
  });

  it('knows its subscription only from what the manager set', () => {
    expect(subscriptionFromEnv({ AGENT_MANAGER_SUBSCRIPTION: 'second' })).toBe('second');
    expect(subscriptionFromEnv({ AGENT_MANAGER_SUBSCRIPTION: 'Bad Id' })).toBe('main');
    expect(subscriptionFromEnv({})).toBe('main');
  });

  it('is added only where there is none of the person’s own, and removed again', () => {
    const added = withAgentctlStatusLine({}, 'C:\\node.exe', 'C:\\am\\agentctl.js', true);
    expect(added.statusLine).toEqual({ type: 'command', command: '"C:\\node.exe" "C:\\am\\agentctl.js" statusline' });
    expect(hasAgentctlStatusLine(added)).toBe(true);
    const own = { statusLine: { type: 'command', command: 'my-line.sh' } };
    expect(withAgentctlStatusLine(own, 'n', 's', true)).toBe(own);
    expect(withAgentctlStatusLine(own, 'n', 's', false)).toBe(own);
    expect(withAgentctlStatusLine(added, 'n', 's', false)).toEqual({});
  });
});

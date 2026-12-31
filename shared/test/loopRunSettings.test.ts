import { describe, expect, it } from 'vitest';
import { checkLoopRunSettings, describeLoopRunSettings, subLimitsNotice, loopLaunchArgs, loopSettingsFile } from '../src/loopRunSettings';

describe('loop run settings', () => {
  it('keeps what is set and drops what is not', () => {
    expect(checkLoopRunSettings({ model: 'sonnet', effort: null, fastMode: false, compactAt: 200_000 })).toEqual({ ok: true, value: { model: 'sonnet', fastMode: false, compactAt: 200_000 } });
    expect(checkLoopRunSettings({ model: '', effort: null })).toEqual({ ok: true, value: null });
  });
  it('refuses what a command line or Claude Code would not take', () => {
    expect(checkLoopRunSettings({ model: 'opus & del' }).ok).toBe(false);
    expect(checkLoopRunSettings({ effort: 'huge' }).ok).toBe(false);
    expect(checkLoopRunSettings({ compactAt: 50_000 }).ok).toBe(false);
    expect(checkLoopRunSettings({ hooks: {} }).ok).toBe(false);
  });
  it('gives the flags, with fast mode and compact-at in the settings file', () => {
    const s = { model: 'claude-sonnet-5-5', effort: 'low' as const, fastMode: true, compactAt: 300_000 };
    expect(loopSettingsFile(s)).toEqual({ fastMode: true, autoCompactWindow: 300_000 });
    expect(loopLaunchArgs(s, 'C:/a/x.settings.json')).toEqual(['--model', 'claude-sonnet-5-5', '--effort', 'low', '--settings', '"C:/a/x.settings.json"']);
    expect(loopLaunchArgs({ model: 'opus' }, null)).toEqual(['--model', 'opus']);
    expect(describeLoopRunSettings(s)).toBe('Sonnet 5.5 · low effort · fast · compacts at 300K');
  });

  it('gives balanced its own limit during a run, unless the loop has one', () => {
    expect(checkLoopRunSettings({ compact: 'balanced' })).toEqual({ ok: true, value: { compact: 'balanced' } });
    expect(checkLoopRunSettings({ compact: 'often' }).ok).toBe(false);
    expect(loopSettingsFile({ compact: 'balanced' })).toEqual({ autoCompactWindow: 200_000 });
    expect(loopSettingsFile({ compact: 'balanced', compactAt: 300_000 })).toEqual({ autoCompactWindow: 300_000 });
    expect(loopSettingsFile({ compact: 'light' })).toBeNull();
    expect(describeLoopRunSettings({ compact: 'fresh' })).toBe('fresh session each run');
  });

  it('gives sub-agents a limit of their own, safe in a batch file', () => {
    expect(checkLoopRunSettings({ compactSubsAt: 200_000 })).toEqual({ ok: true, value: { compactSubsAt: 200_000 } });
    expect(checkLoopRunSettings({ compactSubsAt: 50_000 }).ok).toBe(false);
    expect(loopLaunchArgs({ model: 'opus' }, null)).not.toContain('--agents');
    const args = loopLaunchArgs({ compactSubsAt: 200_000 }, null);
    expect(args[0]).toBe('--agents');
    expect(args[1]).not.toMatch(/[%^&|<>\r\n]/);
    const agents = JSON.parse(args[1]!.slice(1, -1).replace(/\\"/g, '"'));
    expect(agents['general-purpose']).toMatchObject({ autoCompactWindow: 200_000 });
    expect(agents['general-purpose'].tools).toBeUndefined();
    expect(describeLoopRunSettings({ compactSubsAt: 200_000 })).toBe('sub-agents at 200K');
  });

  it('limits how many sub-agents run and how long each gets', () => {
    const s = { subsAtOnce: 3, subCalls: 100 };
    expect(checkLoopRunSettings(s)).toEqual({ ok: true, value: s });
    for (const bad of [{ subsAtOnce: 0 }, { subsAtOnce: 2.5 }, { subCalls: 5 }, { subCalls: '100' }]) expect(checkLoopRunSettings(bad).ok).toBe(false);
    expect(describeLoopRunSettings(s)).toBe('3 sub-agents at once · 100 calls each');
    const file = loopSettingsFile(s, { node: 'C:/node.exe', script: 'C:/a b/agentctl.js' })!;
    expect(file.env).toEqual({ CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3' });
    expect(file.hooks).toMatchObject({ PostToolUse: [{ hooks: [{ command: 'C:/node.exe', args: ['C:/a b/agentctl.js', 'sub-calls', '100'] }] }] });
    expect(loopSettingsFile({ subsAtOnce: 3 })!.hooks).toBeUndefined();
    expect(subLimitsNotice(s)).toMatch(/at most 3 at once.*about 100 tool calls/);
    expect(subLimitsNotice({ model: 'opus' })).toBeNull();
  });
});

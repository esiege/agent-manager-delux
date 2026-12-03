import { describe, expect, it } from 'vitest';
import { checkProjectSettingValues, mergeProjectSettings } from '../src';

describe('project settings', () => {
  it('takes only known settings, in range, and drops cleared ones', () => {
    expect(checkProjectSettingValues({ autoCompactWindow: 150_000, model: 'sonnet', fastMode: false, effortLevel: null })).toEqual({ ok: true, values: { autoCompactWindow: 150_000, model: 'sonnet', fastMode: false } });
    expect(checkProjectSettingValues({ autoCompactWindow: 50_000 }).ok).toBe(false);
    expect(checkProjectSettingValues({ effortLevel: 'max' }).ok).toBe(false);
    expect(checkProjectSettingValues({ permissions: { allow: [] } }).ok).toBe(false);
    expect(checkProjectSettingValues({ model: 'sonnet; rm -rf' }).ok).toBe(false);
  });

  it("puts values into a settings file, keeps the rest, and takes out the manager's old keys", () => {
    const file = { permissions: { allow: ['Bash(npm test)'] }, model: 'opus', env: { MY_VAR: '1', CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '50' } };
    const merged = mergeProjectSettings(file, { autoCompactWindow: 150_000, CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: 120_000 }, ['model', 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE']);
    expect(merged).toEqual({
      permissions: { allow: ['Bash(npm test)'] },
      autoCompactWindow: 150_000,
      env: { MY_VAR: '1', CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '120000' },
    });
    expect(mergeProjectSettings({ env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '50' } }, {}, ['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'])).toEqual({});
  });
});

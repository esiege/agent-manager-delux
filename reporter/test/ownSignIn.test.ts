import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { claudeJsonPath, signInFingerprint } from '../src/ownSignIn';

describe('ownSignIn', () => {
  it("fingerprints the account, never sending its ids, and none when signed out", () => {
    const a = signInFingerprint(JSON.stringify({ oauthAccount: { accountUuid: 'acc-1', organizationUuid: 'org-1', emailAddress: 'x@y.z' } }));
    expect(a).toMatch(/^[a-f0-9]{16}$/);
    expect(a).not.toContain('acc');
    expect(signInFingerprint(JSON.stringify({ oauthAccount: { accountUuid: 'acc-1', organizationUuid: 'org-1' } }))).toBe(a);
    expect(signInFingerprint(JSON.stringify({ oauthAccount: { accountUuid: 'acc-2', organizationUuid: 'org-1' } }))).not.toBe(a);
    expect(signInFingerprint(JSON.stringify({ projects: {} }))).toBeNull();
    expect(signInFingerprint('not json')).toBeNull();
  });

  it('reads from CLAUDE_CONFIG_DIR when set', () => {
    expect(claudeJsonPath({ CLAUDE_CONFIG_DIR: '/cfg' }, '/home')).toBe(join('/cfg', '.claude.json'));
    expect(claudeJsonPath({}, '/home')).toBe(join('/home', '.claude.json'));
  });
});

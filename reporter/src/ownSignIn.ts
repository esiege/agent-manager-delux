// Which account this PC's own Claude Code sign-in (/login) is: a fingerprint of its account and
// organization ids, never the ids themselves, a name or an email. The manager counts sessions with
// no account set (AGENT_MANAGER_SUBSCRIPTION) as main; a PC signed in to another plan would put
// that plan's limits on main's row. With each PC's fingerprint, the manager sees which one differs.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where Claude Code keeps its account: ~/.claude.json, or in CLAUDE_CONFIG_DIR when that's set. */
export function claudeJsonPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const dir = env.CLAUDE_CONFIG_DIR?.trim();
  return dir ? join(dir, '.claude.json') : join(home, '.claude.json');
}

/** The fingerprint of the account in Claude Code's file, or null when it has none (signed out, or no file). */
export function signInFingerprint(raw: string): string | null {
  try {
    const account = (JSON.parse(raw) as { oauthAccount?: { accountUuid?: unknown; organizationUuid?: unknown } }).oauthAccount;
    const id = typeof account?.accountUuid === 'string' ? account.accountUuid : '';
    if (!id) return null;
    const org = typeof account?.organizationUuid === 'string' ? account.organizationUuid : '';
    return createHash('sha256').update(`agent-manager-sign-in:${id}/${org}`).digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

/** This PC's own sign-in, as a fingerprint, or null when it can't be read. */
export function ownSignIn(path = claudeJsonPath()): string | null {
  try {
    return signInFingerprint(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

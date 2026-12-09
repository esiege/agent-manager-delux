// A Windows user variable as it is saved now (`setx NAME value`), not as this process inherited it:
// the daemon may have started before the owner saved a token or key. Elsewhere, and when the
// registry has none, the process's own environment.

import { execFileSync } from 'node:child_process';

/** The value of user variable `name`, or null when there is none. Never logged. */
export function readUserVariable(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) return null;
  if (platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', name], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
      const value = registryValue(out, name);
      if (value) return value;
    } catch {
      // Not saved there (reg exits 1), or reg couldn't run: the environment may still have it.
    }
  }
  const value = env[name]?.trim();
  return value ? value : null;
}

/** The value in `reg query`'s output for `name`, or null. */
export function registryValue(out: string, name: string): string | null {
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s+(\S+)\s+REG_(?:EXPAND_)?SZ\s+(.*)$/.exec(line);
    if (m && m[1]!.toLowerCase() === name.toLowerCase()) return m[2]!.trim() || null;
  }
  return null;
}

/** `reg query` of all the user's variables, or null when it can't run. */
function queryUserEnvironment(): string | null {
  try {
    return execFileSync('reg', ['query', 'HKCU\\Environment'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
  } catch {
    return null;
  }
}

/**
 * The names of the accounts' tokens and keys saved on this PC (user variables CLAUDE_SUB_* with a
 * value), never the values: the Subscriptions tab shows which PCs each account is ready on. On
 * Windows as saved now, in the registry; elsewhere, this process's environment.
 */
export function savedAccountVariables(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, query: () => string | null = queryUserEnvironment): string[] {
  const names = new Set<string>();
  if (platform === 'win32') {
    for (const line of (query() ?? '').split(/\r?\n/)) {
      // Windows doesn't mind a name's case: setx claude_sub_x counts too.
      const m = /^\s+(CLAUDE_SUB_[A-Z0-9_]+)\s+REG_(?:EXPAND_)?SZ\s+\S/i.exec(line);
      if (m) names.add(m[1]!.toUpperCase());
    }
  } else {
    for (const [name, value] of Object.entries(env)) if (/^CLAUDE_SUB_[A-Za-z0-9_]+$/.test(name) && value?.trim()) names.add(name.toUpperCase());
  }
  return [...names].sort().slice(0, 20);
}

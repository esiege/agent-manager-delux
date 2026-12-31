// Encrypts sign-ins before they're stored, so the database (or a copy of it) alone gives nobody
// access. The key is the SECRET_KEY setting, which scripts/deploy.ps1 makes. Off Azure without one,
// it's a file next to the local store.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HttpError } from './http';
import { inAzure } from './store';

type Env = Record<string, string | undefined>;
const PREFIX = 'v1.';
/** Without a store file (tests) the key lives as long as the process. */
const passing = randomBytes(32);

function keyOf(env: Env): Buffer {
  if (env.SECRET_KEY) {
    const key = Buffer.from(env.SECRET_KEY, 'base64');
    if (key.length === 32) return key;
    throw new HttpError(503, 'The SECRET_KEY setting must be 32 bytes in base64: remove it and run scripts/deploy.ps1');
  }
  if (inAzure(env)) throw new HttpError(503, 'Sign-ins are only stored encrypted, and the SECRET_KEY setting is missing: run scripts/deploy.ps1 -SkipInfra');
  if (!env.LOCAL_STORE_PATH) return passing;
  const file = join(dirname(env.LOCAL_STORE_PATH), 'secret.key');
  try {
    return Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
  } catch {
    const key = randomBytes(32);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, key.toString('base64'), { mode: 0o600, flag: 'wx' });
    return key;
  }
}

/** `what` is bound in: a value sealed as one thing doesn't open as another. */
export function seal(env: Env, what: string, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyOf(env), iv);
  c.setAAD(Buffer.from(what));
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}

export const isSealed = (v: string) => v.startsWith(PREFIX);

/** The text, or null when it was sealed with another key (or changed since). */
export function unseal(env: Env, what: string, sealed: string): string | null {
  const key = keyOf(env);
  try {
    const raw = Buffer.from(sealed.slice(PREFIX.length), 'base64url');
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(what));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

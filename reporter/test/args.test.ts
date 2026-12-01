import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseArgs, SWITCHES } from '../src/args';

describe('parseArgs', () => {
  it('reads positional words, flags with a value, repeated flags and switches', () => {
    const args = parseArgs(['done', 'Fixed it', '--check', 'a', '--check=b', '--uncommitted', '--note', 'x']);
    expect(args.positional).toEqual(['done', 'Fixed it']);
    expect(args.flags).toMatchObject({ uncommitted: 'true', note: 'x', check: 'b' });
    expect(args.lists.check).toEqual(['a', 'b']);
  });

  it('refuses a flag that needs a value and has none', () => {
    expect(() => parseArgs(['release', 'v1', '--url'])).toThrow('--url needs a value');
  });

  it('takes the install a self-update runs', () => {
    expect(parseArgs(['install', '--after-update']).flags).toEqual({ 'after-update': 'true' });
    expect(parseArgs(['install', '--no-auto-update', '--allow-messages']).flags).toEqual({ 'no-auto-update': 'true', 'allow-messages': 'true' });
  });

  it('knows every flag the commands read as a switch', () => {
    // A flag read as `'name' in flags` and then never by its value takes no value.
    const dir = join(__dirname, '../src');
    const source = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && f !== 'args.ts')
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .join('\n');
    const read = [...source.matchAll(/'([a-z-]+)' in flags/g)].map((m) => m[1]!);
    const valued = new Set([...source.matchAll(/flags(?:\.([a-z]+)\b|\['([a-z-]+)'\])/g)].map((m) => m[1] ?? m[2]));
    const missing = [...new Set(read)].filter((name) => !valued.has(name) && !SWITCHES.has(name));
    expect(missing).toEqual([]);
  });
});

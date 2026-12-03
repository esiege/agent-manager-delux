import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeMachineName } from '../src/config';

describe('the machine-name file games read', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'am-name-'));
    process.env.AGENT_MANAGER_HOME = join(dir, 'home');
  });
  afterEach(() => {
    delete process.env.AGENT_MANAGER_HOME;
    rmSync(dir, { recursive: true, force: true });
  });

  it('holds only the name, and follows a rename', () => {
    const file = join(dir, 'home', 'machine-name');
    writeMachineName('studio-pc');
    expect(readFileSync(file, 'utf8')).toBe('studio-pc\n');
    const written = statSync(file).mtimeMs;
    writeMachineName('studio-pc');
    expect(statSync(file).mtimeMs).toBe(written);
    writeMachineName('laptop');
    expect(readFileSync(file, 'utf8')).toBe('laptop\n');
  });
});

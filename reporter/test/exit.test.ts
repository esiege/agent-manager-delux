import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentctl-exit-'));
  buildSync({ entryPoints: [join(__dirname, '../src/exit.ts')], outfile: join(dir, 'exit.cjs'), format: 'cjs', platform: 'node', logLevel: 'error' });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (script: string) => {
  const from = Date.now();
  const r = spawnSync(process.execPath, ['-e', `const { endWith } = require('./exit.cjs'); ${script}`], { cwd: dir, encoding: 'utf8', timeout: 15_000 });
  return { code: r.status, out: r.stdout.trim(), ms: Date.now() - from };
};

describe('how agentctl ends', () => {
  it('lets what is closing finish, and ends with its code', () => {
    // process.exit would cut this off before it printed.
    expect(run(`setTimeout(() => console.log('closed'), 50); endWith(6, 10_000);`)).toMatchObject({ code: 6, out: 'closed' });
  });

  it("isn't kept running by something left open", () => {
    const r = run(`setInterval(() => {}, 1000); endWith(4, 200);`);
    expect(r.code).toBe(4);
    expect(r.ms).toBeLessThan(10_000);
  });
});

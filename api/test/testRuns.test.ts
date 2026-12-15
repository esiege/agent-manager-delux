import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type TestRunsResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { addTestRuns, listTestRuns } from '../src/handlers/testRuns';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
let clock: Date;
let ctx: Ctx;
let key: string;

function call(handler: Handler, method: string, path: string, opts: { body?: unknown; key?: string; owner?: boolean } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    if (method === 'POST') headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  return guarded(handler, () => {})(req, ctx);
}

const run = (id: string, outcome: 'passed' | 'failed', extra: Record<string, unknown> = {}) => ({
  id,
  command: 'npx vitest run',
  runner: 'vitest',
  outcome,
  passed: 10,
  failed: outcome === 'failed' ? 1 : 0,
  skipped: 0,
  durationMs: 2000,
  failures: outcome === 'failed' ? ['a > b'] : [],
  excerpt: outcome === 'failed' ? 'Tests  1 failed | 10 passed (11)' : null,
  at: clock.toISOString(),
  ...extra,
});

const list = async () => ((await call(listTestRuns, 'GET', '/api/v1/tests?days=7', { owner: true })).body as TestRunsResponse).runs;

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-15T20:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
});

describe('the Tests tab', () => {
  it('keeps the runs a report carries, once each, with who ran them', async () => {
    const body = { agentId: 'pc/claude/s1', kind: 'claude-code', machine: 'pc', project: 'Game', story: 'T-1: tests', tests: [run('t1', 'failed')] };
    expect((await call(report, 'POST', '/api/v1/report', { key, body })).status).toBe(200);
    // The same run read again (a compaction's report) is kept once.
    await call(report, 'POST', '/api/v1/report', { key, body: { ...body, tests: [run('t1', 'failed'), run('t2', 'passed')] } });
    const runs = await list();
    expect(runs.map((r) => r.id).sort()).toEqual(['t1', 't2']);
    expect(runs.find((r) => r.id === 't1')).toMatchObject({ project: 'Game', story: 'T-1: tests', machine: 'pc', agentId: 'pc/claude/s1', outcome: 'failed', failures: ['a > b'] });
  });

  it('drops a run it cannot read without failing the report', async () => {
    const res = await call(report, 'POST', '/api/v1/report', { key, body: { agentId: 'pc/claude/s1', kind: 'claude-code', machine: 'pc', tests: [{ id: 'x' }] } });
    expect(res.status).toBe(200);
    expect(await list()).toEqual([]);
  });

  it('takes a run a script reports', async () => {
    const res = await call(addTestRuns, 'POST', '/api/v1/tests', { key, body: { machine: 'pc', project: 'Game', tests: [run('s1', 'passed')] } });
    expect(res.status).toBe(200);
    expect(await list()).toEqual([expect.objectContaining({ id: 's1', agentId: 'script/pc', project: 'Game' })]);
  });
});

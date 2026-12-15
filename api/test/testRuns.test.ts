import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, testCaseId, type CreateKeyResponse, type TestCaseResponse, type TestCasesResponse, type TestDescribeResponse, type TestRunsResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { chatCloud } from '../src/handlers/chat';
import { addTestCatalog, addTestLog, addTestRuns, describeTests, listTestCases, listTestRuns, setTestDescriptions, testCase, testLog } from '../src/handlers/testRuns';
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

describe('logs and the catalog', () => {
  const cases = async () => ((await call(listTestCases, 'GET', '/api/v1/tests/cases?project=Game', { owner: true })).body as TestCasesResponse).cases;
  const file = (tests: { name: string; line: number; source: string }[]) => ({ file: 'test/a.test.ts', language: 'ts', tests });

  it('keeps a run\'s output', async () => {
    await call(addTestLog, 'POST', '/api/v1/tests/log', { key, body: { id: 'r1', log: 'Tests  3 passed (3)' } });
    expect((await call(testLog, 'GET', '/api/v1/tests/log?id=r1', { owner: true })).body).toEqual({ id: 'r1', log: 'Tests  3 passed (3)' });
    expect((await call(testLog, 'GET', '/api/v1/tests/log?id=nope', { owner: true })).status).toBe(404);
  });

  it('lists tests without their code, keeps descriptions and drops removed ones', async () => {
    await call(addTestCatalog, 'POST', '/api/v1/tests/catalog', { key, body: { project: 'Game', files: [file([{ name: 'a > b', line: 2, source: 'it(1)' }, { name: 'a > c', line: 5, source: 'it(2)' }])], allFiles: ['test/a.test.ts'] } });
    const listed = await cases();
    expect(listed.map((c) => c.name)).toEqual(['a > b', 'a > c']);
    expect(listed[0]!.source).toBeUndefined();
    const id = testCaseId('Game', 'test/a.test.ts', 'a > b');
    expect(((await call(testCase, 'GET', `/api/v1/tests/case?id=${id}`, { owner: true })).body as TestCaseResponse).case.source).toBe('it(1)');

    await call(setTestDescriptions, 'POST', '/api/v1/tests/descriptions', { key, body: { descriptions: [{ id, description: 'Checks b.' }], by: 'Task loop' } });
    // The code changes and c goes: b keeps its description, marked stale.
    await call(addTestCatalog, 'POST', '/api/v1/tests/catalog', { key, body: { project: 'Game', files: [file([{ name: 'a > b', line: 2, source: 'it(1, 2)' }])], allFiles: ['test/a.test.ts'] } });
    const after = await cases();
    expect(after).toEqual([expect.objectContaining({ id, description: 'Checks b.', describedBy: 'Task loop', descriptionStale: true })]);

    // A file no longer in the repo goes.
    await call(addTestCatalog, 'POST', '/api/v1/tests/catalog', { key, body: { project: 'Game', files: [], allFiles: [] } });
    expect(await cases()).toEqual([]);
  });

  it('has Claude describe tests on the Chat tab\'s key', async () => {
    await call(addTestCatalog, 'POST', '/api/v1/tests/catalog', { key, body: { project: 'Game', files: [file([{ name: 'a > b', line: 2, source: 'it(1)' }])] } });
    const id = testCaseId('Game', 'test/a.test.ts', 'a > b');
    expect((await call(describeTests, 'POST', '/api/v1/tests/describe', { owner: true, body: { ids: [id] } })).status).toBe(409);
    ctx.env.ANTHROPIC_API_KEY = 'sk-test';
    const ask = chatCloud.ask;
    let prompt = '';
    chatCloud.ask = async (_key, p) => {
      prompt = p;
      return { text: '```json\n' + JSON.stringify({ [id]: 'Checks that b works.' }) + '\n```', failed: null };
    };
    try {
      const res = (await call(describeTests, 'POST', '/api/v1/tests/describe', { owner: true, body: { ids: [id] } })).body as TestDescribeResponse;
      expect(res.described).toEqual([expect.objectContaining({ id, description: 'Checks that b works.', describedBy: 'Claude' })]);
      expect(prompt).toContain('it(1)');
    } finally {
      chatCloud.ask = ask;
    }
  });
});

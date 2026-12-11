import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type LoopRunResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { endLoopRun, runLoopNow, startLoopRun, updateLoop } from '../src/handlers/loops';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/boss';
let clock: Date;
let ctx: Ctx;
let key: string;

function call(handler: Handler, path: string, opts: { body?: unknown; key?: string; owner?: boolean } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method: 'POST', url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  return guarded(handler, () => {})(req, ctx);
}

const runNow = (id: string) => call(runLoopNow, '/api/v1/loops/run-now', { owner: true, body: { id } });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-11T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } })).body as CreateKeyResponse).secret;
  await call(report, '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Boss-1', project: 'TVW', state: 'working', turn: 'start' } });
});

describe('run now', () => {
  it('asks the waiting loop\'s session to run, and refuses while a run is going or it is paused', async () => {
    const loop = ((await call(startLoopRun, '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Boss loop' } })).body as LoopRunResponse).stored;
    expect((await runNow(loop.id)).status).toBe(409);
    expect((await call(endLoopRun, '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: loop.id, note: 'did a thing', status: 'Build' } })).status).toBe(200);
    const res = await runNow(loop.id);
    expect(res.status).toBe(200);
    expect((res.body as { delivery: string }).delivery).toContain('run it now');
    await call(updateLoop, '/api/v1/loops/update', { owner: true, body: { id: loop.id, paused: true } });
    expect((await runNow(loop.id)).status).toBe(409);
  });
});

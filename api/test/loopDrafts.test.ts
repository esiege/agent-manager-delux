import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type HeartbeatResponse, type LoopDraftResponse, type LoopDraftsResponse, type LoopRunResponse, type LoopsResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { listLoopDrafts, loopStartAck, saveLoopDraft } from '../src/handlers/loopDrafts';
import { listLoops, startLoopRun } from '../src/handlers/loops';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';
const SHA = 'a'.repeat(64);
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
const tick = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));
const beat = async (messages?: boolean) =>
  (await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: SHA, autoUpdate: true, ...(messages === undefined ? {} : { messages }) } } })).body as HeartbeatResponse;
const drafts = async () => (await call(listLoopDrafts, 'GET', '/api/v1/loops/new', { owner: true })).body as LoopDraftsResponse;
const make = (body: Record<string, unknown>) =>
  call(saveLoopDraft, 'POST', '/api/v1/loops/new', { owner: true, body: { name: 'Boss loop', project: 'Game', instructions: 'Polish one boss a run.', cadenceSeconds: 1200, ...body } });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-03T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaver', project: 'Game', state: 'working' } });
});

describe('new loops', () => {
  it('says which PCs can start one, and why not', async () => {
    await beat();
    expect((await drafts()).projects[0]!.machines[0]).toMatchObject({ machine: 'pc', canStart: false, why: expect.stringContaining('older agentctl') });
    await beat(false);
    expect((await drafts()).projects[0]!.machines[0]!.why).toContain('Messages are off');
    await beat(true);
    expect((await drafts()).projects[0]!.machines[0]).toMatchObject({ canStart: true, why: null });
  });

  it('keeps the draft, and the first run with its name takes its instructions', async () => {
    expect((await make({ name: 'Bad "name"' })).status).toBe(400);
    const res = (await make({})).body as LoopDraftResponse;
    expect(res.prompt).toContain('/loop 20m');
    expect(res.prompt).toContain('named Boss loop');
    const run = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'boss loop', cadenceSeconds: 1200 } })).body as LoopRunResponse;
    expect(run.ok).toBe(true);
    const loop = ((await call(listLoops, 'GET', '/api/v1/loops', { owner: true })).body as LoopsResponse).loops[0]!;
    expect(loop.instructions).toBe('Polish one boss a run.');
    expect(loop.instructionsBy).toBe('owner');
    // The owner picked its cadence when they made it: its agent's --every can't change it.
    expect(loop).toMatchObject({ cadenceSeconds: 1200, cadenceBy: 'owner' });
    expect((await drafts()).drafts[0]).toMatchObject({ usedAt: clock.toISOString(), loopId: loop.id });
    // A loop with that name is there now.
    expect((await make({})).status).toBe(409);
  });

  it('hands a start to the PC, again after a while, and records what it says', async () => {
    await beat(true);
    const { draft } = (await make({ machine: 'pc' })).body as LoopDraftResponse;
    expect((await beat(true)).newLoops).toEqual([{ draft: draft.id, project: 'Game', name: 'Boss loop', cadenceSeconds: 1200, runSettings: null }]);
    expect((await beat(true)).newLoops).toBeUndefined();
    tick(4);
    expect((await beat(true)).newLoops).toHaveLength(1);
    await call(loopStartAck, 'POST', '/api/v1/loops/new-ack', { key, body: { draft: draft.id, machine: 'pc', status: 'failed', reason: 'No folder' } });
    expect((await drafts()).drafts[0]!.start).toMatchObject({ status: 'failed', reason: 'No folder' });
    expect((await beat(true)).newLoops).toBeUndefined();
  });

  it('gives up on a PC that never answers', async () => {
    await make({ machine: 'pc' });
    tick(11);
    expect((await drafts()).drafts[0]!.start).toMatchObject({ status: 'failed', reason: expect.stringContaining("didn't pick it up") });
  });
});

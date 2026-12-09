import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type HeartbeatResponse, type SignInRequest, type SubscriptionsResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { askSignIn, listSubscriptions, saveSubscriptions, signInAck } from '../src/handlers/subscriptions';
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
const beat = async (messages = true, tokens?: unknown) =>
  (await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: SHA, autoUpdate: true, messages }, ...(tokens ? { tokens } : {}) } })).body as HeartbeatResponse;
const list = async () => (await call(listSubscriptions, 'GET', '/api/v1/subscriptions', { owner: true })).body as SubscriptionsResponse;
const ask = (body: unknown) => call(askSignIn, 'POST', '/api/v1/subscriptions/sign-in', { owner: true, body });
const ack = (body: Record<string, unknown>) => call(signInAck, 'POST', '/api/v1/subscriptions/sign-in-ack', { key, body: { machine: 'pc', ...body } });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-09T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaver', project: 'Game', state: 'working' } });
  await call(saveSubscriptions, 'POST', '/api/v1/subscriptions', {
    owner: true,
    body: {
      subscriptions: [
        { id: 'main', name: 'Main account' },
        { id: 'second', name: 'Second Ultra' },
        { id: 'credits', name: 'API credits', apiKey: true },
      ],
      failover: true,
      switchAt: 95,
    },
  });
});

describe('signing an account in from the Subscriptions tab', () => {
  it('lists the PCs, and asks only of one that takes messages', async () => {
    await beat(false);
    expect((await list()).machines).toEqual([expect.objectContaining({ machine: 'pc', canSignIn: false, why: expect.stringContaining('Messages are off'), tokens: null })]);
    expect((await ask({ subscription: 'second', machine: 'pc' })).status).toBe(409);
    await beat(true);
    expect((await list()).machines).toEqual([expect.objectContaining({ machine: 'pc', canSignIn: true, why: null })]);
    // Not main, not an API key, not an account that isn't there.
    expect((await ask({ subscription: 'main', machine: 'pc' })).status).toBe(400);
    expect((await ask({ subscription: 'credits', machine: 'pc' })).status).toBe(400);
    expect((await ask({ subscription: 'third', machine: 'pc' })).status).toBe(404);
    expect((await ask({ subscription: 'second', machine: 'other-pc' })).status).toBe(409);
    expect((await ask({ subscription: 'second', machine: 'PC' })).status).toBe(200);
    expect((await list()).signIns).toEqual([expect.objectContaining({ subscription: 'second', machine: 'pc', status: 'asked', by: OWNER })]);
  });

  it('hands the order to the PC once, again after a while, and keeps what the PC and its window say', async () => {
    await beat();
    await ask({ subscription: 'second', machine: 'pc' });
    const orders = (await beat()).signIns!;
    expect(orders).toEqual([{ id: expect.any(String), subscription: 'second', name: 'Second Ultra' }]);
    const id = orders[0]!.id;
    expect((await beat()).signIns).toBeUndefined();
    tick(4);
    expect((await beat()).signIns?.map((o) => o.id)).toEqual([id]);

    expect((await call(signInAck, 'POST', '/api/v1/subscriptions/sign-in-ack', { key, body: { id, machine: 'other', status: 'opened' } })).status).toBe(404);
    expect((await ack({ id, status: 'opened' })).status).toBe(200);
    expect((await list()).signIns![0]).toMatchObject({ status: 'opened', reason: null });
    // An opened one isn't handed out again.
    tick(10);
    expect((await beat()).signIns).toBeUndefined();
    expect((await ack({ id, status: 'saved' })).status).toBe(200);
    // A late "opened" doesn't undo it.
    await ack({ id, status: 'opened' });
    expect((await list()).signIns![0]).toMatchObject({ status: 'saved', at: clock.toISOString() });
  });

  it('fails one the PC never picked up, or whose window saved nothing', async () => {
    await beat();
    await ask({ subscription: 'second', machine: 'pc' });
    tick(11);
    expect((await list()).signIns![0]).toMatchObject({ status: 'failed', reason: expect.stringContaining("didn't pick it up") });

    // Asking again once the PC is back.
    expect((await ask({ subscription: 'second', machine: 'pc' })).status).toBe(409);
    expect((await beat()).signIns).toBeUndefined();
    await ask({ subscription: 'second', machine: 'pc' });
    // The new ask replaces the failed one for that account on that PC.
    expect((await list()).signIns).toHaveLength(1);
    const id = (await beat()).signIns![0]!.id;
    await ack({ id, status: 'opened' });
    tick(31);
    const got = (await list()).signIns![0] as SignInRequest;
    expect(got).toMatchObject({ status: 'failed', reason: expect.stringContaining('saved no token') });
  });

  it("shows which accounts each PC has saved, by name only", async () => {
    await beat(true, ['CLAUDE_SUB_SECOND', 'not a variable', 'CLAUDE_SUB_SECOND']);
    expect((await list()).machines![0]).toMatchObject({ machine: 'pc', tokens: ['CLAUDE_SUB_SECOND'] });
    // A beat from an older agentctl says nothing: not known.
    await beat(true);
    expect((await list()).machines![0]!.tokens).toBeNull();
  });

  it('keeps the reason a window gives', async () => {
    await beat();
    await ask({ subscription: 'second', machine: 'pc' });
    const id = (await beat()).signIns![0]!.id;
    await ack({ id, status: 'failed', reason: 'Claude Code’s sign-in ended with code 1 on pc, and no token was saved' });
    expect((await list()).signIns![0]).toMatchObject({ status: 'failed', reason: expect.stringContaining('code 1') });
  });

  it("drops an order whose account was removed before the PC got it", async () => {
    await beat();
    await ask({ subscription: 'second', machine: 'pc' });
    await call(saveSubscriptions, 'POST', '/api/v1/subscriptions', { owner: true, body: { subscriptions: [{ id: 'main', name: 'Main account' }], failover: true, switchAt: 95 } });
    expect((await beat()).signIns).toBeUndefined();
    expect((await list()).signIns![0]).toMatchObject({ status: 'failed', reason: expect.stringContaining('removed') });
  });
});

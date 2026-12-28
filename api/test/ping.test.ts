import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type HeartbeatResponse, type SubscriptionsResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { askPing, askSignIn, listSubscriptions, pingResult, saveSubscriptions, signInAck } from '../src/handlers/subscriptions';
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
const beat = async (tokens: string[] = []) =>
  (await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: SHA, autoUpdate: true, messages: true }, tokens } })).body as HeartbeatResponse;
const list = async () => (await call(listSubscriptions, 'GET', '/api/v1/subscriptions', { owner: true })).body as SubscriptionsResponse;
const result = (body: Record<string, unknown>) => call(pingResult, 'POST', '/api/v1/subscriptions/ping-result', { key, body: { machine: 'pc', ...body } });
const WEEK = { usedPercent: 0, resetsAt: '2026-12-11T11:00:00.000Z' };
const FIVE = { usedPercent: 1, resetsAt: '2026-12-09T22:20:00.000Z' };

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-09T18:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaver', project: 'Game', state: 'working' } });
  await call(saveSubscriptions, 'POST', '/api/v1/subscriptions', {
    owner: true,
    body: { subscriptions: [{ id: 'main', name: 'Main account' }, { id: 'jls', name: 'JLS' }, { id: 'credits', name: 'Credits', apiKey: true }], failover: true, switchAt: 95 },
  });
});

describe('pinging an account for its limits', () => {
  it('pings a plan with no readings on a PC that has its token, keeps what it found, and not again for a while', async () => {
    // Main is this PC's own sign-in; JLS's token isn't here yet.
    expect((await beat()).pings).toEqual([{ id: expect.any(String), subscription: 'main' }]);
    const orders = (await beat(['CLAUDE_SUB_JLS'])).pings!;
    expect(orders).toEqual([{ id: expect.any(String), subscription: 'jls' }]);
    expect((await list()).pings).toEqual(expect.arrayContaining([expect.objectContaining({ subscription: 'jls', machine: 'pc', status: 'asked', by: 'manager' })]));

    expect((await result({ id: orders[0]!.id, fiveHour: FIVE, sevenDay: WEEK })).status).toBe(200);
    const after = await list();
    expect(after.usage).toEqual([expect.objectContaining({ subscription: 'jls', machine: 'pc', agentId: 'pc/ping', sevenDay: WEEK, fiveHour: FIVE })]);
    expect(after.pings!.find((p) => p.subscription === 'jls')).toMatchObject({ status: 'done' });
    // JLS's week resets Friday, before main's: loops would go there now.
    tick(1);
    expect((await beat(['CLAUDE_SUB_JLS'])).pings).toBeUndefined();
    // Hours later with no reading since: again.
    tick(6 * 60);
    expect((await beat(['CLAUDE_SUB_JLS'])).pings?.map((p) => p.subscription)).toEqual(expect.arrayContaining(['jls']));
  });

  const beatWith = async (extra: Record<string, unknown>) =>
    (await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: SHA, autoUpdate: true, messages: true }, tokens: [], ...extra } })).body as HeartbeatResponse;

  it('pings main at once after a limit stop no reading explains, once, and not when its week is full', async () => {
    const reading = (o: Record<string, unknown>) => ({ subscriptions: [{ subscription: 'main', agentId: SESSION, at: clock.toISOString(), ...o }] });
    expect((await beatWith(reading({ sevenDay: WEEK }))).pings).toBeUndefined();
    tick(1);
    const id = (await beatWith(reading({ hitLimitAt: clock.toISOString() }))).pings?.[0]?.id;
    expect(id).toBeTruthy();
    tick(1);
    expect((await beatWith({})).pings).toBeUndefined();
    await result({ id, fiveHour: FIVE, sevenDay: WEEK });
    tick(4);
    expect((await beatWith({})).pings).toBeUndefined();
    // Its week is full: the stop is explained, so there's nothing to check.
    expect((await beatWith(reading({ hitLimitAt: clock.toISOString(), sevenDay: { ...WEEK, usedPercent: 100 } }))).pings).toBeUndefined();
  });

  it('pings main again at once when the PC signs in to another account, whatever the one before showed', async () => {
    const full = { subscription: 'main', agentId: SESSION, at: clock.toISOString(), sevenDay: { ...WEEK, usedPercent: 100 }, hitLimitAt: clock.toISOString() };
    expect((await beatWith({ signIn: 'a'.repeat(16), subscriptions: [full] })).pings).toBeUndefined();
    tick(1);
    const id = (await beatWith({ signIn: 'b'.repeat(16) })).pings?.[0]?.id;
    expect(id).toBeTruthy();
    await result({ id, fiveHour: FIVE, sevenDay: WEEK });
    expect((await list()).usage).toEqual([expect.objectContaining({ subscription: 'main', sevenDay: WEEK })]);
    tick(1);
    expect((await beatWith({ signIn: 'b'.repeat(16) })).pings).toBeUndefined();
  });

  it('keeps why a ping failed', async () => {
    const id = (await beat(['CLAUDE_SUB_JLS'])).pings!.find((p) => p.subscription === 'jls')!.id;
    expect((await call(pingResult, 'POST', '/api/v1/subscriptions/ping-result', { key, body: { id, machine: 'other' } })).status).toBe(404);
    await result({ id, failed: 'Claude Code was not found on this PC' });
    expect((await list()).pings!.find((p) => p.subscription === 'jls')).toMatchObject({ status: 'failed', reason: 'Claude Code was not found on this PC' });
    // No limits in the answer: failed too, nothing kept.
    const again = (await call(askPing, 'POST', '/api/v1/subscriptions/ping', { owner: true, body: { subscription: 'jls' } })).body as { ping: { id: string } };
    await result({ id: again.ping.id });
    expect((await list()).pings!.find((p) => p.subscription === 'jls')).toMatchObject({ status: 'failed', reason: expect.stringContaining('no limits') });
    expect((await list()).usage).toEqual([]);
  });

  it('pings an account right after its sign-in saves the token', async () => {
    await beat();
    await call(askSignIn, 'POST', '/api/v1/subscriptions/sign-in', { owner: true, body: { subscription: 'jls', machine: 'pc' } });
    const signIn = (await beat()).signIns![0]!;
    await call(signInAck, 'POST', '/api/v1/subscriptions/sign-in-ack', { key, body: { id: signIn.id, machine: 'pc', status: 'saved' } });
    // Its heartbeat may not list the token yet: the ping goes anyway.
    expect((await beat()).pings).toEqual([{ id: expect.any(String), subscription: 'jls' }]);
  });

  it('checks now on a PC that has the account, or says none can', async () => {
    await beat();
    expect((await call(askPing, 'POST', '/api/v1/subscriptions/ping', { owner: true, body: { subscription: 'credits' } })).status).toBe(404);
    expect((await call(askPing, 'POST', '/api/v1/subscriptions/ping', { owner: true, body: { subscription: 'jls' } })).status).toBe(409);
    await beat(['CLAUDE_SUB_JLS']);
    expect((await call(askPing, 'POST', '/api/v1/subscriptions/ping', { owner: true, body: { subscription: 'jls' } })).status).toBe(200);
  });

  it('keeps the priority when a save leaves it out', async () => {
    const save = (extra: Record<string, unknown>) =>
      call(saveSubscriptions, 'POST', '/api/v1/subscriptions', { owner: true, body: { subscriptions: [{ id: 'main', name: 'Main account' }], failover: true, switchAt: 95, ...extra } });
    await save({ priority: 'least-used' });
    await save({});
    expect((await list()).settings.priority).toBe('least-used');
  });
});

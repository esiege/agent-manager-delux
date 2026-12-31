import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type AgentMessage, type CreateKeyResponse, type HeartbeatResponse, type Loop, type LoopRunResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { endLoopRun, setAllLoops, startLoopRun, updateLoop } from '../src/handlers/loops';
import { ackMessage } from '../src/handlers/messages';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/boss';
let clock: Date;
let ctx: Ctx;
let key: string;
let id: string;

async function call<T>(handler: Handler, body: unknown, owner = false): Promise<T> {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  } else headers.set('x-agent-manager-key', key);
  const req: Req = { method: 'POST', url: 'https://manager.test/api/v1/x', headers, body: JSON.stringify(body) };
  const res = await guarded(handler, () => {})(req, ctx);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as T;
}

const tick = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));
const send = (state: string, more = {}) => call(report, { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Boss-1', project: 'TVW', state, ...more });
const beat = (messages = true, agentIds = [SESSION]) => call<HeartbeatResponse>(heartbeat, { machine: 'pc', kind: 'claude-code', agentIds, stopped: [], agentctl: { sha256: 'a'.repeat(64), node: 'v24.0.0', platform: 'win32', messages } });
const run = () => call<LoopRunResponse>(startLoopRun, { agentId: SESSION, name: 'Boss loop', cadenceSeconds: 300 });
const end = async () => {
  await call(endLoopRun, { agentId: SESSION, loop: id, note: 'Paused', idle: true });
  await send('idle');
};
const set = (paused: boolean) => call<{ loop: Loop; delivery?: string }>(updateLoop, { id, paused }, true);
const messages = async (): Promise<AgentMessage[]> => (await ctx.store.listMessages('pc', { limit: 50 })).filter((m) => m.text.includes('resumed your loop'));
const loop = async () => (await ctx.store.getLoop(id))!;

/** Paused, and its session heard so at a run. */
async function pausedRun() {
  await set(true);
  tick(5);
  await send('working', { turn: 'start' });
  const res = await run();
  await end();
  return res;
}

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-28T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = (await call<CreateKeyResponse>(createKey, { name: 'pc-studio' }, true)).secret;
  await send('working', { turn: 'start' });
  await beat();
  id = (await run()).stored.id;
  await end();
});

describe('resuming a paused loop', () => {
  it('has a paused loop stop its schedule, and messages its session when it is resumed', async () => {
    expect((await pausedRun()).resumeMessage).toBe(true);
    // Hours later, with no run in between.
    for (let i = 0; i < 3; i++) {
      tick(5);
      await beat();
    }
    const res = await set(false);
    expect(res.delivery).toContain('asked to run it now');
    const [m, ...more] = await messages();
    expect(more).toEqual([]);
    expect(m!.agentId).toBe(SESSION);
    expect(m!.text).toContain('agentctl loop run "Boss loop" --every 5m');
    expect(m!.text).toContain('make it again');

    await call(ackMessage, { machine: 'pc', id: m!.id, status: 'delivered' });
    await send('working', { turn: 'start' });
    const next = await run();
    expect(next.resumeMessage).toBeUndefined();
    expect(next.cadenceLate).toBeUndefined();
    expect((await loop()).resumeWait).toBeNull();
    await end();
    tick(30);
    expect((await beat()).resume).toBeUndefined();
  });

  it('keeps the check every 30 minutes where messages are off', async () => {
    await beat(false);
    expect((await pausedRun()).resumeMessage).toBeUndefined();
    expect((await set(false)).delivery).toContain('at its next run');
    expect(await messages()).toEqual([]);
    expect((await beat(false)).resume).toBeUndefined();
  });

  it('reopens a session that ended while it was paused', async () => {
    await pausedRun();
    await send('stopped');
    expect((await set(false)).delivery).toContain('reopened on pc');
    expect((await loop()).resume).toMatchObject({ status: null, agentId: SESSION });
    expect(await messages()).toEqual([]);
  });

  it('reopens the session when the message never arrives, or does nothing', async () => {
    await pausedRun();
    await set(false);
    expect((await beat()).resume).toBeUndefined();
    tick(11); // the message expired
    await send('idle');
    expect((await beat()).resume).toEqual([expect.objectContaining({ restart: true })]);
    expect((await loop()).resumeWait).toBeNull();
  });

  it('leaves a session at work on the message alone, and reopens one that ignored it', async () => {
    await pausedRun();
    await set(false);
    await call(ackMessage, { machine: 'pc', id: (await messages())[0]!.id, status: 'delivered' });
    tick(11);
    await send('working', { turn: 'start' });
    expect((await beat()).resume).toBeUndefined();
    await send('idle');
    expect((await beat()).resume).toHaveLength(1);
  });

  it('sends nothing for a loop paused again before it ran, nor one that was never paused', async () => {
    await set(false);
    expect(await messages()).toEqual([]);
    await pausedRun();
    await set(false);
    await set(true);
    tick(11);
    await send('idle');
    expect((await beat()).resume).toBeUndefined();
  });

  it('keeps a cadence set during the pause for the message', async () => {
    await pausedRun();
    await call(updateLoop, { id, cadenceSeconds: 1800 }, true);
    expect(await ctx.store.listMessages('pc', { limit: 50 })).toEqual([]);
    await set(false);
    expect((await messages())[0]!.text).toContain('--every 30m');
  });

  it('messages each with Resume all', async () => {
    await pausedRun();
    await call(setAllLoops, { ids: [id], paused: false }, true);
    expect(await messages()).toHaveLength(1);
  });
});

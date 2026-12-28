import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type HeartbeatResponse, type Loop, type LoopRunResponse, type LoopRunSettings } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { askLoopRestart } from '../src/handlers/loopContext';
import { endLoopRun, resumeLoopAck, startLoopRun, updateLoop } from '../src/handlers/loops';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/boss';
let clock: Date;
let ctx: Ctx;
let key: string;
let id: string;

async function call<T>(handler: Handler, body: unknown, owner = false, refused = false): Promise<T> {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  } else headers.set('x-agent-manager-key', key);
  const req: Req = { method: 'POST', url: 'https://manager.test/api/v1/x', headers, body: JSON.stringify(body) };
  const res = await guarded(handler, () => {})(req, ctx);
  if (!refused) expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return (refused ? res.status : res.body) as T;
}

const tick = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));
const send = (state: string, more = {}) => call(report, { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Boss-1', project: 'TVW', state, ...more });
const beat = (messages = true, agentIds = [SESSION]) => call<HeartbeatResponse>(heartbeat, { machine: 'pc', kind: 'claude-code', agentIds, stopped: [], agentctl: { sha256: 'a'.repeat(64), node: 'v24.0.0', platform: 'win32', messages } });
const run = () => call<LoopRunResponse>(startLoopRun, { agentId: SESSION, name: 'Boss loop', cadenceSeconds: 300 });
const end = async (context: number) => {
  await call(endLoopRun, { agentId: SESSION, loop: id, note: 'x', status: 'Build' });
  await send('idle', { turn: 'end', context, loop: id });
};
const settings = (runSettings: LoopRunSettings | null) => call(updateLoop, { id, runSettings }, true);
const loop = async (): Promise<Loop> => (await ctx.store.getLoop(id))!;
const opened = () => call(resumeLoopAck, { loop: id, machine: 'pc', status: 'opened' });
const cycle = async (context: number) => {
  await send('working', { turn: 'start' });
  await run();
  await end(context);
};

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-28T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = (await call<CreateKeyResponse>(createKey, { name: 'pc-studio' }, true)).secret;
  await send('working', { turn: 'start' });
  id = (await call<LoopRunResponse>(startLoopRun, { agentId: SESSION, name: 'Boss loop', cadenceSeconds: 1800 })).stored.id;
  await end(160_000);
});

describe("keeping a loop's conversation short", () => {
  it('compacts one over the size before its next run is due, keeping its session', async () => {
    expect((await loop()).context).toMatchObject({ tokens: 160_000, agentId: SESSION });
    tick(27);
    expect((await beat()).resume).toBeUndefined(); // off
    await settings({ compact: 'light' });
    expect((await beat()).resume).toBeUndefined(); // under 250K
    await settings({ compact: 'balanced' });
    const [order] = (await beat()).resume!;
    expect(order).toMatchObject({ loop: id, restart: true, compact: true, runSettings: { compact: 'balanced' } });
    expect(order!.fresh).toBeUndefined();
    await opened();

    // The reopened session tells of it, twice: once is kept, and nothing more is asked.
    const compactions = [{ at: clock.toISOString(), from: 160_000, to: 30_000 }];
    await send('working', { compactions, context: 30_000 });
    await send('idle', { compactions, context: 30_000 });
    expect(await loop()).toMatchObject({ compactions, context: { tokens: 30_000 } });
    tick(27);
    await send('idle');
    expect((await beat()).resume).toBeUndefined();
  });

  it('waits until its next run is nearly due', async () => {
    await settings({ compact: 'balanced' });
    tick(10);
    await send('idle');
    expect((await beat()).resume).toBeUndefined();
    tick(17);
    await send('idle');
    expect((await beat()).resume).toHaveLength(1);
  });

  it("doesn't ask at every run when compacting doesn't happen", async () => {
    await settings({ compact: 'balanced' });
    tick(27);
    await send('idle');
    expect((await beat()).resume).toHaveLength(1);
    await opened();
    await cycle(170_000);
    tick(27);
    await send('idle');
    expect((await beat()).resume).toBeUndefined();
  });

  it('starts every run in a new session with fresh, and leaves a paused loop alone', async () => {
    await settings({ compact: 'fresh' });
    await call(updateLoop, { id, paused: true }, true);
    tick(27);
    await send('idle');
    expect((await beat()).resume).toBeUndefined();
    await ctx.store.putLoop({ ...(await loop()), paused: false });
    const [order] = (await beat()).resume!;
    expect(order).toMatchObject({ restart: true, fresh: true });
    expect(order!.compact).toBeUndefined();
    // The new session hasn't run it yet: not asked again.
    await opened();
    expect((await beat()).resume).toBeUndefined();
  });

  it("keeps a sub-agent's compactions apart, and not its size", async () => {
    await call(report, { agentId: `${SESSION}/a1`, parentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Explore', project: 'TVW', state: 'stopped', context: 9000, compactions: [{ at: clock.toISOString(), from: 368_000, to: 33_000 }, { at: 'x', from: 1 }] });
    expect(await loop()).toMatchObject({ context: { tokens: 160_000 }, compactions: [{ from: 368_000, to: 33_000, sub: true }] });
  });

  it("gives a loop the fresh session its agent asks for, once an hour, and nobody else's", async () => {
    await call(askLoopRestart, { agentId: SESSION, loop: id });
    expect((await loop()).resume).toMatchObject({ fresh: true, restart: true, by: 'its agent' });
    tick(1);
    await send('idle');
    expect((await beat()).resume).toEqual([expect.objectContaining({ fresh: true })]);
    await opened();
    expect(await call(askLoopRestart, { agentId: SESSION, loop: id }, false, true)).toBe(409);
    expect(await call(askLoopRestart, { agentId: 'pc/claude/other', loop: id }, false, true)).toBe(403);
  });
});

describe("a loop's sub-agents", () => {
  const breakdown = (calls: number) => [{ model: 'claude-opus-5-5', effort: null, requests: calls, bands: [], sources: [
    { source: 'tool:Read:.ts', calls: calls - 1, written: 1, added: 1, reread: 0, largest: 1 },
    { source: 'tool:Bash:git', calls: 1, written: 1, added: 1, reread: 0, largest: 1 },
    { source: 'reply', calls: 9, written: 1, added: 1, reread: 0, largest: 1 },
  ] }];
  const stop = (sub: string, calls: number) => call(report, { agentId: `${SESSION}/${sub}`, parentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'general-purpose', project: 'TVW', state: 'stopped', loop: id, breakdown: breakdown(calls), usage: [{ model: 'claude-opus-5-5', input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }] });

  it('are kept with the tool calls each made, once each', async () => {
    await stop('a', 40);
    await stop('b', 130);
    await stop('a', 55);
    expect((await loop()).subAgents).toEqual([
      { id: `${SESSION}/a`, name: 'general-purpose', at: expect.any(String), calls: 55 },
      { id: `${SESSION}/b`, name: 'general-purpose', at: expect.any(String), calls: 130 },
    ]);
  });
});

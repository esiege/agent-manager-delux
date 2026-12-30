import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, loopQueues, queueCandidates, queuedTasks, urgentTasksFor, type CreateKeyResponse, type HeartbeatResponse, type Task, type TaskStartResponse, type TaskStartsResponse, type TaskWriteResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { setLoopQueue, startLoopRun } from '../src/handlers/loops';
import { askTaskStart, taskStartAck, taskStarts } from '../src/handlers/taskStart';
import { saveTask } from '../src/handlers/tasks';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';
const SHA = 'a'.repeat(64);
let clock: Date;
let ctx: Ctx;
let key: string;
let id: string;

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
const beat = async (messages = true) =>
  (await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: SHA, autoUpdate: true, messages } } })).body as HeartbeatResponse;
const save = async (body: Record<string, unknown>) => ((await call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body: { project: 'Game', key: 'T-1', ...body } })).body as TaskWriteResponse).stored;
const start = (body: Record<string, unknown> = {}) => call(askTaskStart, 'POST', '/api/v1/tasks/start', { owner: true, body: { id, ...body } });
const latest = async () => (await call(taskStarts, 'GET', `/api/v1/tasks/start?id=${id}`, { owner: true })).body as TaskStartsResponse;
const ack = (s: string, status: string, reason?: string) => call(taskStartAck, 'POST', '/api/v1/tasks/start-ack', { key, body: { start: s, machine: 'pc', status, reason } });
const task = async () => (await ctx.store.getTask(id)) as Task;
const says = (story: string) => call(report, 'POST', '/api/v1/report', { key, body: { agentId: 'pc/claude/s2', kind: 'claude-code', machine: 'pc', name: 'Otter', project: 'Game', state: 'working', story } });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-30T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaver', project: 'Game', state: 'working' } });
  id = (await save({ title: 'Fix the door', loop: 'Boss loop', priority: 'high' })).id;
});

describe('Start task', () => {
  it('is the owner\'s only, and says why no PC can', async () => {
    await beat(false);
    expect((await call(askTaskStart, 'POST', '/api/v1/tasks/start', { key, body: { id } })).status).toBeGreaterThanOrEqual(401);
    expect((await start()).status).toBe(409);
    expect((await latest()).machines).toMatchObject([{ machine: 'pc', canStart: false, why: expect.stringContaining('Messages are off') }]);
    expect((await task()).status).toBe('new');
    await beat();
    expect((await start({ machine: 'other' })).status).toBe(409);
    await save({ status: 'done' });
    expect((await start()).status).toBe(409);
  });

  it('hands the PC the order, once at a time, at the level the person picked', async () => {
    await beat();
    await save({ level: 'heavy' });
    const res = (await start()).body as TaskStartResponse;
    expect(res.task).toMatchObject({ status: 'doing', ownSession: { start: res.start.id, machine: 'pc' } });
    expect((await start()).status).toBe(409);
    expect((await beat()).taskStarts).toEqual([{ start: res.start.id, project: 'Game', key: 'T-1', runSettings: { model: 'opus', effort: 'high' }, subscription: 'main' }]);
    expect((await beat()).taskStarts).toBeUndefined();
    tick(4);
    expect((await beat()).taskStarts).toHaveLength(1);
    await ack(res.start.id, 'opened');
    tick(20);
    expect((await beat()).taskStarts).toBeUndefined();
    expect((await latest()).start).toMatchObject({ status: 'opened' });
    // Edits keep it in its own session; New again gives it back to the loops.
    expect((await save({ note: 'half done' })).ownSession).toBeDefined();
    expect((await save({ status: 'new' })).ownSession).toBeUndefined();
  });

  it('keeps every loop off it while it is in its own session', async () => {
    await beat();
    await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Boss loop', cadenceSeconds: 1200 } });
    const boss = (await ctx.store.listLoops(10))[0]!;
    const seen = async () => {
      const t = [await task()];
      return [queuedTasks([{ key: 'T-1' }], t).length, queueCandidates(boss, t, new Set(), clock.getTime()).length, urgentTasksFor(boss, t, [boss]).mine.length, loopQueues([boss], t).byLoop.get('Boss loop')!.doing + loopQueues([boss], t).byLoop.get('Boss loop')!.new];
    };
    expect(await seen()).toEqual([1, 1, 1, 1]);
    await start();
    expect(await seen()).toEqual([0, 0, 0, 0]);
    expect((await call(setLoopQueue, 'POST', '/api/v1/loops/queue', { owner: true, body: { loop: boss.id, keys: ['T-1'] } })).status).toBe(409);
  });

  it('goes back to what it was when the session cannot open', async () => {
    await beat();
    const first = ((await start()).body as TaskStartResponse).start;
    await beat();
    await ack(first.id, 'failed', 'No folder');
    expect(await task()).toMatchObject({ status: 'new', loop: 'Boss loop' });
    expect((await task()).ownSession).toBeUndefined();
    expect((await latest()).start).toMatchObject({ status: 'failed', reason: 'No folder' });
    // No word from the PC in ten minutes counts as failed too.
    await start();
    tick(11);
    expect((await latest()).start).toMatchObject({ status: 'failed', reason: expect.stringContaining("didn't pick it up") });
    expect((await task()).status).toBe('new');
  });

  it('stays with the session it had when a second start fails', async () => {
    await beat();
    const first = ((await start()).body as TaskStartResponse).start;
    await beat();
    await ack(first.id, 'opened');
    const second = ((await start()).body as TaskStartResponse).start;
    await beat();
    await ack(second.id, 'failed', 'No folder');
    expect(await task()).toMatchObject({ status: 'doing', ownSession: { start: first.id } });
  });

  it("runs past the person's own cap without asking, and never on an account that is used up", async () => {
    const use = (usedPercent: number) =>
      ctx.store.putSubscriptionUsage(['main', 'second'].map((subscription) => ({ subscription, at: clock.toISOString(), machine: 'pc', fiveHour: null, sevenDay: { usedPercent, resetsAt: '2027-01-03T09:00:00.000Z' } })) as never);
    await ctx.store.putSubscriptions({ subscriptions: [{ id: 'main', name: 'Main account' }, { id: 'second', name: 'Second' }], failover: true, switchAt: 80, reviewsOn: null, updatedAt: null, updatedBy: null });
    await beat();
    await use(85);
    // Second isn't signed in on this PC, so it isn't offered.
    expect((await latest()).machines[0]).toMatchObject({ canStart: true, capped: { room: { id: 'main', cap: 80, used: 85 } } });
    expect(((await start()).body as TaskStartResponse).start).toMatchObject({ pastCap: true });
    expect((await beat()).taskStarts).toMatchObject([{ key: 'T-1', subscription: 'main' }]);
    await ack((await latest()).start!.id, 'opened');
    // Under the cap when they pressed it, over it by the PC's next heartbeat: it starts all the same.
    await use(70);
    expect(((await start()).body as TaskStartResponse).start.pastCap).toBeUndefined();
    await use(85);
    expect((await beat()).taskStarts).toHaveLength(1);
    expect((await latest()).start).toMatchObject({ status: 'asked', pastCap: true });
    await ack((await latest()).start!.id, 'opened');
    await use(100);
    expect((await latest()).machines[0]).toMatchObject({ canStart: false, why: expect.stringContaining('used up its limit') });
    expect((await start()).status).toBe(409);
  });

  it('counts as opened when a session took the task up but the PC never said so', async () => {
    await beat();
    await start();
    await beat();
    tick(1);
    await says('T-1: Fix the door');
    tick(11);
    expect((await latest()).start).toMatchObject({ status: 'opened' });
    expect((await task()).ownSession).toBeDefined();
  });

  it('opens nothing for a task the person took back first', async () => {
    await beat();
    await start();
    await save({ status: 'new' });
    expect((await beat()).taskStarts).toBeUndefined();
    expect((await latest()).start).toMatchObject({ status: 'failed' });
    expect((await task()).status).toBe('new');
  });
});

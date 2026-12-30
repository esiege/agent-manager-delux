import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type AgentMessage, type CreateKeyResponse, type HeartbeatResponse, type Loop, type LoopRunResponse, type Task } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { agentCommentOnLoop, endLoopRun, loopJob, runLoopNow, setAllLoops, startLoopRun, updateLoop } from '../src/handlers/loops';
import { taskId } from '../src/handlers/tasks';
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
const beat = (messages = true) => call<HeartbeatResponse>(heartbeat, { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], stopped: [], agentctl: { sha256: 'a'.repeat(64), node: 'v24.0.0', platform: 'win32', messages } });
const messages = async (): Promise<AgentMessage[]> => ctx.store.listMessages('pc', { limit: 50 });
const loop = async () => (await ctx.store.getLoop(id))!;
const note = (res: LoopRunResponse, start: string) => res.warnings.find((w) => w.startsWith(start));

/** One run, `after` minutes on: idle unless it says what it did. */
async function run(after = 5, did?: string, more = {}): Promise<LoopRunResponse> {
  tick(after);
  await send('working', { turn: 'start' });
  const res = await call<LoopRunResponse>(startLoopRun, { agentId: SESSION, name: 'Boss loop', cadenceSeconds: 300, ...more });
  id = res.stored.id;
  tick(1);
  await call(endLoopRun, { agentId: SESSION, loop: id, note: did ?? 'nothing new', idle: !did, ...(did ? { status: 'Code' } : {}) });
  await send('idle');
  return res;
}
async function runs(n: number): Promise<LoopRunResponse> {
  let last: LoopRunResponse;
  for (let i = 0; i < n; i++) last = await run();
  return last!;
}
const putTask = (k: string, more: Partial<Task> = {}) => {
  const at = clock.toISOString();
  return ctx.store.putTask({ id: taskId('TVW', k), project: 'TVW', key: k, title: 'A task', body: '', status: 'new', loop: 'Boss loop', createdAt: at, updatedAt: at, history: [], ...more } as unknown as Task);
};

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-28T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = (await call<CreateKeyResponse>(createKey, { name: 'pc-studio' }, true)).secret;
  await send('working', { turn: 'start' });
  await beat();
});

describe('a loop with nothing to do', () => {
  it('slows down after three idle runs, and goes back to its cadence after one with work', async () => {
    expect(note(await runs(3), 'SLOWED')).toBeUndefined();
    const slowed = await run();
    expect(note(slowed, 'SLOWED')).toContain('make one for every 10 min');
    expect(slowed.stored.idleSlow).toMatchObject({ seconds: 600, runs: 3 });
    // The longer wait on --every isn't taken for its cadence, and coming later isn't late.
    const next = await run(10, 'fixed a bug', { cadenceSeconds: 600 });
    expect(note(next, 'SLOWED')).toContain('every 20 min');
    expect(next.stored.cadenceSeconds).toBe(300);
    expect(next.cadenceLate).toBeUndefined();
    expect((await loop()).idleSlow).toMatchObject({ over: true });
    const back = await run();
    expect(note(back, 'BACK TO ITS CADENCE')).toContain('every 5 min');
    expect(back.stored.idleSlow).toBeNull();
    expect(note(await run(), 'BACK')).toBeUndefined();
  });

  it('stops after eight, and a comment starts it again', async () => {
    expect((await runs(8)).idleStopped).toBeUndefined();
    const res = await run();
    expect(res).toMatchObject({ idleStopped: true, resumeMessage: true });
    expect(res.stored.instructions).toContain('Cancel the schedule');
    expect((await loop()).idleStop).toMatchObject({ runs: 8 });
    // Its own instructions stay as they were.
    expect((await loop()).instructions).toBeNull();
    tick(60);
    await beat();
    expect(await messages()).toEqual([]);
    await call(agentCommentOnLoop, { agentId: SESSION, loop: id, text: 'Look at the boss room' });
    await beat();
    await beat();
    const [m, ...more] = await messages();
    expect(more).toEqual([]);
    expect(m!.text).toContain('a comment is waiting');
    expect(m!.text).toContain('make it again, for every 5 min');
    const again = await run();
    expect(again.idleStopped).toBeUndefined();
    expect(again.comments).toHaveLength(1);
    // The count starts over.
    expect(note(await runs(2), 'SLOWED')).toBeUndefined();
    expect(note(await run(), 'SLOWED')).toBeDefined();
  });

  it('is started again by a task given to it', async () => {
    await runs(9);
    await putTask('T-1', { loop: 'Other loop' });
    tick(11);
    await beat();
    expect(await messages()).toEqual([]);
    await putTask('T-2');
    tick(11);
    await beat();
    expect((await messages())[0]!.text).toContain('T-2 is its to do');
  });

  it('is started again when the task its own one depends on is done', async () => {
    await putTask('T-1', { loop: 'Other loop' });
    await putTask('T-2', { dependsOn: ['T-1'] });
    await runs(9);
    expect((await loop()).idleStop).toBeTruthy();
    tick(11);
    await putTask('T-1', { loop: 'Other loop', status: 'done', doneAt: clock.toISOString() });
    await beat();
    expect((await messages())[0]!.text).toContain('T-2 is its to do');
  });

  it('only slows down with a task it could work, a job going, or no way to message it', async () => {
    await putTask('T-1');
    expect(note(await runs(10), 'SLOWED')).toContain('2 hours');
    await putTask('T-1', { status: 'blocked' });
    await call(loopJob, { loop: id, name: 'Tests', state: 'running' });
    expect((await run()).idleStopped).toBeUndefined();
    const job = (await loop()).jobs![0]!;
    tick(1);
    await call(loopJob, { job: job.id, state: 'done' });
    // The job ended since its last run: that run has something to look at.
    expect((await run()).idleStopped).toBeUndefined();
    await beat(false);
    expect((await run()).idleStopped).toBeUndefined();
    await beat(true);
    expect((await run()).idleStopped).toBe(true);
  });

  it('asks a slowed loop to run once there is new work, not before its cadence is up', async () => {
    await putTask('T-1', { status: 'blocked' });
    await runs(5);
    tick(1);
    await putTask('T-1');
    await beat();
    expect(await messages()).toEqual([]);
    tick(11);
    await beat();
    await beat();
    expect((await messages()).map((m) => m.text)).toEqual([expect.stringContaining('T-1 is its to do')]);
  });

  it('never stops a lead, and slows it to half an hour at most', async () => {
    await run();
    await call(updateLoop, { id, lead: true }, true);
    const res = await runs(12);
    expect(res.idleStopped).toBeUndefined();
    expect(res.stored.idleSlow).toMatchObject({ seconds: 1800 });
  });

  it('can be turned off for a loop, which starts a stopped one again', async () => {
    await runs(9);
    expect((await loop()).idleStop).toBeTruthy();
    await call(updateLoop, { id, idleSettings: { off: true } }, true);
    expect((await loop()).idleStop).toBeNull();
    expect((await messages())[0]!.text).toContain('make it again');
    const res = await runs(12);
    expect(res.idleStopped).toBeUndefined();
    expect(note(res, 'SLOWED')).toBeUndefined();
  });

  it('can be set for all loops, keeping each one\'s numbers', async () => {
    await run();
    await call(updateLoop, { id, idleSettings: { slowAfter: 2, stopAfter: 4 } }, true);
    expect((await call<{ changed: number }>(setAllLoops, { ids: [id], idleStop: false }, true)).changed).toBe(1);
    expect((await loop()).idleSettings).toEqual({ slowAfter: 2, stopAfter: 4, off: true });
    await call(setAllLoops, { ids: [id], idleStop: true }, true);
    expect((await loop()).idleSettings).toEqual({ slowAfter: 2, stopAfter: 4 });
    expect((await call<{ changed: number }>(setAllLoops, { ids: [id], idleStop: true }, true)).changed).toBe(0);
    await runs(3);
    expect((await run()).idleStopped).toBe(true);
  });

  it('runs a stopped loop when the person asks: Run now, or --wake in its session', async () => {
    await runs(9);
    expect((await run(5, undefined, { wake: true })).idleStopped).toBeUndefined();
    await runs(8);
    expect((await loop()).idleStop).toBeTruthy();
    await call(runLoopNow, { id }, true);
    expect((await loop()).idleStop).toBeNull();
    expect((await messages())[0]!.text).toContain('make it again');
    expect((await run()).idleStopped).toBeUndefined();
  });

  it('tells a loop that keeps coming back early with nothing to do', async () => {
    await run(5, undefined, { cadenceSeconds: 1800 });
    await call(updateLoop, { id, idleSettings: { slowAfter: 20, stopAfter: 30 } }, true);
    await run(1, undefined, { cadenceSeconds: 1800 });
    await run(1, undefined, { cadenceSeconds: 1800 });
    expect(note(await run(1, undefined, { cadenceSeconds: 1800 }), 'EARLY')).toContain('keep one schedule for every 30 min');
  });

  it('resumes a loop paused while it was stopped', async () => {
    await runs(9);
    await call(updateLoop, { id, paused: true }, true);
    tick(30);
    await call(agentCommentOnLoop, { agentId: SESSION, loop: id, text: 'hello' });
    await beat();
    expect(await messages()).toEqual([]);
    await call(updateLoop, { id, paused: false }, true);
    expect(await messages()).toHaveLength(1);
    expect(await loop()).toMatchObject({ idleStop: null, resumeWait: { sentAt: expect.any(String) } });
  });
});

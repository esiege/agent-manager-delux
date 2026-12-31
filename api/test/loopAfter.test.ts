import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type Loop, type LoopRunResponse, type LoopsResponse, type TokenUsage } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { saveTask } from '../src/handlers/tasks';
import { createKey } from '../src/handlers/keys';
import { listLoops, startLoopRun, setLoopStatus } from '../src/handlers/loops';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';
const OTHER = 'pc/claude/s2';

let clock: Date;
let ctx: Ctx;
let store: MemoryStore;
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
const tokens = (output: number): TokenUsage[] => [{ model: 'claude-sonnet-5-5', input: 0, output, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 }];
const send = (body: Record<string, unknown>, agentId = SESSION) =>
  call(report, 'POST', '/api/v1/report', { key, body: { agentId, kind: 'claude-code', machine: 'pc', ...body } });
const sub = (usage: TokenUsage[], extra: Record<string, unknown> = {}, session = SESSION, id = 'helper') =>
  send({ parentId: session, name: 'helper', usage, state: 'stopped', ...extra }, `${session}/${id}`);
const run = async (agentId = SESSION) =>
  (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId, name: 'Bot loop', cadenceSeconds: 1200 } })).body as LoopRunResponse;
const loops = async () => ((await call(listLoops, 'GET', '/api/v1/loops', { owner: true })).body as LoopsResponse).loops;
const output = (usage: TokenUsage[] | undefined) => (usage ?? []).reduce((sum, u) => sum + u.output, 0);

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-07T12:00:00Z');
  store = new MemoryStore(undefined, () => clock);
  ctx = { store, now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
  await send({ name: 'Bot', project: 'Vanworld', state: 'working', turn: 'start', parentId: null });
});

describe("what a loop's runs use after their requests", () => {
  it('counts its session between runs and its sub-agents that finish after the run, on the run and its day', async () => {
    const { stored } = await run();
    tick(5);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(100) });
    tick(3);
    await send({ state: 'idle', turn: 'end', usage: tokens(200) }); // woke for a job that ended
    tick(1);
    await sub(tokens(300)); // a background sub-agent, done after the run
    let [loop] = await loops();
    expect(output(loop!.runs[0]!.usage)).toBe(100);
    expect(output(loop!.runs[0]!.after)).toBe(500);
    expect(loop!.days?.['2026-12-07']).toMatchObject({ tokens: 100, afterTokens: 500 });

    // The next run's follow-ups are its own.
    tick(11);
    await run();
    tick(5);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(10) });
    tick(1);
    await send({ state: 'idle', usage: tokens(40) });
    [loop] = await loops();
    expect(output(loop!.runs[0]!.after)).toBe(40);
    expect(output(loop!.runs[1]!.after)).toBe(500);
  });

  it("stops when its session has gone on to other work, or another session runs the loop", async () => {
    const { stored } = await run();
    tick(5);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(100) });
    // Hours later, past three cadences and the three hours a loop's session is given.
    tick(4 * 60);
    await send({ state: 'idle', turn: 'end', usage: tokens(999) });
    expect((await loops())[0]!.runs[0]!.after).toBeUndefined();

    // Another session takes the loop over: the first one's work is no longer the loop's.
    await send({ name: 'Bot 2', project: 'Vanworld', state: 'working', turn: 'start', parentId: null }, OTHER);
    await run(OTHER);
    tick(5);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(10) }, OTHER);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(10) });
    tick(1);
    await send({ state: 'idle', usage: tokens(77) });
    await sub(tokens(5), {}, OTHER);
    const [loop] = await loops();
    expect(output(loop!.runs[0]!.after)).toBe(5);
  });

  it("recounts a loop's kept runs and days once, from the reports kept, for loops counted before", async () => {
    const { stored } = await run();
    tick(5);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(100) });
    tick(3);
    await send({ state: 'idle', turn: 'end', usage: tokens(200) });
    tick(1);
    await sub(tokens(300));
    // Twice at once: one report sent twice.
    await sub(tokens(300));
    // As a loop counted before the manager kept these: none of it on the run, never recounted.
    const before = (await store.getLoop(stored.id))!;
    const { afterCountedAt: _at, ...rest } = before;
    const old: Loop = {
      ...rest,
      runs: before.runs.map(({ after: _after, ...r }) => r),
      days: Object.fromEntries(Object.entries(before.days ?? {}).map(([k, { afterTokens: _t, ...d }]) => [k, d])),
    };
    await store.putLoop(old);

    let [loop] = await loops();
    expect(output(loop!.runs[0]!.after)).toBe(500);
    expect(loop!.days?.['2026-12-07']?.afterTokens).toBe(500);
    expect(loop!.afterCountedAt).toBe(clock.toISOString());
    // Once: listed again, it's counted as reports come in, not recounted.
    tick(1);
    await send({ state: 'idle', usage: tokens(7) });
    [loop] = await loops();
    expect(output(loop!.runs[0]!.after)).toBe(507);
    expect(loop!.afterCountedAt).not.toBe(clock.toISOString());
  });

  it('marks the session of a loop it recounts, so its work between runs counts before its next run', async () => {
    const { stored } = await run();
    tick(5);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(100) });
    // From before the manager kept which loop a session ran.
    const { loopRan: _ran, ...agent } = (await store.getAgent(SESSION))!;
    await store.putAgent(agent);
    const { afterCountedAt: _at, ...old } = (await store.getLoop(stored.id))!;
    await store.putLoop(old);
    await loops();
    tick(2);
    await send({ state: 'idle', usage: tokens(60) });
    expect(output((await loops())[0]!.runs[0]!.after)).toBe(60);
  });

  it("doesn't count a sub-agent's tokens twice when it finished in the run", async () => {
    const { stored } = await run();
    tick(2);
    await sub(tokens(300), { loop: stored.id });
    tick(3);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(100) });
    const [loop] = await loops();
    expect(output(loop!.runs[0]!.usage)).toBe(400);
    expect(loop!.runs[0]!.after).toBeUndefined();
  });

  it("keeps a run's sub-agents and the work finished after its request, by its session and its sub-agents", async () => {
    const opus = (output: number): TokenUsage[] => [{ model: 'claude-opus-5-5', input: 0, output, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 }];
    const { stored } = await run();
    tick(1);
    // One started and finished in the run: its reports carry the loop.
    await send({ parentId: SESSION, name: 'scout', state: 'working', loop: stored.id }, `${SESSION}/scout`);
    tick(3);
    await send({ parentId: SESSION, name: 'scout', state: 'stopped', loop: stored.id, usage: tokens(100) }, `${SESSION}/scout`);
    tick(1);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(50), result: { title: 'Scouted', summary: 'Done.' } });
    // One in the background, finished after the run's request ended.
    await send({ parentId: SESSION, name: 'builder', state: 'working' }, `${SESSION}/builder`);
    tick(10);
    await send({ parentId: SESSION, name: 'builder', state: 'stopped', usage: opus(300) }, `${SESSION}/builder`);
    // The session, woken when it finished, reports the work.
    tick(1);
    await send({ state: 'idle', turn: 'end', usage: tokens(20), result: { title: 'Built it', summary: 'Done.' } });
    const [loop] = await loops();
    const r = loop!.runs[0]!;
    expect(r.subagents).toMatchObject({ count: 2, seconds: 13 * 60 });
    expect(r.subagents!.usage.map((u) => [u.model, u.output]).sort()).toEqual([
      ['claude-opus-5-5', 300],
      ['claude-sonnet-5-5', 100],
    ]);
    expect(r).toMatchObject({ results: 2, afterResults: 1 });
    expect(loop!.results.map((x) => x.title)).toEqual(['Built it', 'Scouted']);
    // A stopped sub-agent that says so again isn't counted twice.
    await send({ parentId: SESSION, name: 'builder', state: 'stopped' }, `${SESSION}/builder`);
    expect((await loops())[0]!.runs[0]!.subagents!.count).toBe(2);
  });

  it("recounts its kept runs' sub-agents and the work finished after their requests once, for loops counted before", async () => {
    const { stored } = await run();
    tick(2);
    await sub(tokens(100), { loop: stored.id });
    tick(3);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(50) });
    tick(5);
    await sub(tokens(300), { name: 'later' }, SESSION, 'later');
    await send({ state: 'idle', result: { title: 'Built it', summary: 'Done.' } });
    await send({ state: 'idle', result: { title: 'Built it', summary: 'Done.' } }, OTHER);
    // As a loop counted before the manager kept these.
    const before = (await store.getLoop(stored.id))!;
    const { subCountedAt: _at, ...rest } = before;
    await store.putLoop({ ...rest, runs: before.runs.map(({ subagents: _s, afterResults: a, ...r }) => ({ ...r, results: r.results - (a ?? 0) })) });
    const [loop] = await loops();
    expect(loop!.runs[0]!.subagents).toEqual({ count: 2, usage: [expect.objectContaining({ output: 400 })] });
    expect(loop!.runs[0]).toMatchObject({ results: 1, afterResults: 1 });
    expect(loop!.subCountedAt).toBe(clock.toISOString());
  });

  it("keeps what Agent Manager Delux's own text added to a run, in its requests and after them", async () => {
    const manager = (instructions: number, loopRun: number) => ({
      model: 'claude-sonnet-5-5',
      requests: 2,
      sources: [
        { source: 'instructions', calls: 0, written: 0, added: 0, reread: instructions },
        ...(loopRun ? [{ source: 'loop run', calls: 1, written: 20, added: loopRun, reread: 0, extraRequests: 1, extraTokens: 900 }] : []),
      ],
    });
    const { stored } = await run();
    tick(5);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(1000), managerUsage: manager(30, 50) });
    tick(2);
    await send({ state: 'idle', usage: tokens(400), managerUsage: manager(10, 0) });
    tick(1);
    await sub(tokens(100), { managerUsage: manager(5, 0) });
    const [loop] = await loops();
    // New tokens and cache reads apart: the section is all cache reads, the extra request's too.
    expect(loop!.runs[0]!.managerNew).toEqual({ 'loop run': 70 });
    expect(loop!.runs[0]!.managerReads).toEqual({ instructions: 45, 'loop run': 900 });
    expect(loop!.runs[0]!.manager).toBeUndefined();
    expect(loop!.runs[0]!.managerRequests).toBe(900);
  });
});

describe('a helper that works on after its loop ended its turn', () => {
  const status = (loop: string, name: string) => call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop, status: name } });
  const helper = (state: string, id = 'helper') => send({ parentId: SESSION, name: id, state }, `${SESSION}/${id}`);

  it('has the time it names counted on that run, until the last helper finishes', async () => {
    const { stored } = await run();
    await helper('working');
    await helper('working', 'second');
    tick(2);
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    expect((await status(stored.id, 'Build')).status).toBe(200);
    tick(5);
    // The PC's heartbeat lists the helpers too, so one that's quiet isn't taken for lost.
    await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION, `${SESSION}/helper`, `${SESSION}/second`] } });
    await helper('stopped', 'second');
    tick(5);
    await status(stored.id, 'Tests');
    tick(4);
    await helper('stopped');
    tick(60);
    const [loop] = await loops();
    expect(loop!.status).toBeNull();
    expect(loop!.runs[0]!.statusSeconds).toMatchObject({ Build: 600, Tests: 240 });
  });

  it('keeps that time on its own run when the next one starts first', async () => {
    const { stored } = await run();
    await helper('working');
    tick(2);
    await send({ loop: stored.id, state: 'idle', turn: 'end', loopEnd: { note: 'Handed it over', idle: false } });
    await status(stored.id, 'Build');
    tick(30);
    await send({ state: 'working', turn: 'start' });
    await run();
    const [loop] = await loops();
    expect(loop!.runs).toHaveLength(2);
    expect(loop!.runs[1]!.statusSeconds).toMatchObject({ Build: 1800 });
  });

  it('has the tasks it finishes shown as the run\'s work, each once', async () => {
    const { stored } = await run();
    tick(2);
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    tick(30);
    const done = (key_: string) => call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, key: key_, title: 'Softer rain', status: 'done', loop: stored.name } });
    expect((await done('T-7')).status).toBe(201);
    await done('T-7');
    let [loop] = await loops();
    expect(loop!.runs[0]).toMatchObject({ results: 1, afterResults: 1 });
    expect(loop!.results[0]!.title).toBe('T-7: Softer rain');
    // The report of its commit is the same work.
    await send({ state: 'idle', result: { title: 'T-7: The rain is softer', summary: 'Done.' } });
    [loop] = await loops();
    expect(loop!.runs[0]).toMatchObject({ results: 1, afterResults: 1 });
    expect(loop!.results.map((r) => r.title)).toEqual(['T-7: The rain is softer']);
  });
});

describe('a session that dies in the middle of a run', () => {
  const beat = (machine: string, agentIds: string[]) => call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine, kind: 'claude-code', agentIds } });

  it('has its run closed at its last report once its PC says it is gone', async () => {
    const { stored } = await run();
    tick(5);
    await send({ loop: stored.id, state: 'working', activity: 'Running tests' });
    // A long command, or a helper at work: the session is alive, however quiet.
    tick(90);
    await beat('pc', [SESSION]);
    expect((await loops())[0]!.runs[0]!.endedAt).toBeNull();
    tick(9 * 60);
    await beat('pc', []);
    const [loop] = await loops();
    expect(loop!.runs[0]!.endedAt).toBe('2026-12-07T12:05:00.000Z');
    expect(loop!.days?.['2026-12-07']?.runSeconds).toBe(300);
  });

  it('has its run closed after half an hour without a sign of its PC', async () => {
    const { stored } = await run();
    tick(5);
    await send({ loop: stored.id, state: 'working' });
    tick(20);
    await beat('other-pc', []);
    expect((await loops())[0]!.runs[0]!.endedAt).toBeNull();
    tick(15);
    await beat('other-pc', []);
    expect((await loops())[0]!.runs[0]!.endedAt).toBe('2026-12-07T12:05:00.000Z');
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type JevResponse, type TasksResponse, type UnestimatedTasksResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat } from '../src/handlers/ingest';
import { addJevRuns, jevReport, saveJevSettings } from '../src/handlers/jev';
import { createKey } from '../src/handlers/keys';
import { saveTaskPoints, unestimatedTasks } from '../src/handlers/taskPoints';
import { listTasks, saveTask, taskItem } from '../src/handlers/tasks';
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

const beat = (jev?: boolean) =>
  call(heartbeat, 'POST', '/api/v1/heartbeat', {
    key,
    body: {
      machine: 'pc',
      kind: 'claude-code',
      agentIds: [],
      agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: true },
      ...(jev === undefined ? {} : { jev }),
    },
  });
const flip = (fn: string, on: unknown) => call(saveJevSettings, 'POST', '/api/v1/jev/settings', { owner: true, body: { fn, on } });
const report = async (days = 30) => (await call(jevReport, 'GET', `/api/v1/jev?days=${days}`, { owner: true })).body as JevResponse;
const run = (extra: Record<string, unknown> = {}) => ({
  fn: 'points',
  by: 'claude',
  project: 'Game',
  model: 'sonnet',
  asked: 4,
  decided: 4,
  tokens: 2000,
  seconds: 9,
  confidence: null,
  ...extra,
});
const send = (...runs: unknown[]) => call(addJevRuns, 'POST', '/api/v1/jev/runs', { key, body: { machine: 'pc', runs } });
const task = (t: string) => call(saveTask, 'POST', '/api/v1/tasks', { key, body: { project: 'Game', title: t, body: 'x'.repeat(900) } });
const waiting = async () => (await call(unestimatedTasks, 'GET', '/api/v1/tasks/unestimated?project=Game', { key })).body as UnestimatedTasksResponse;

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-28T20:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
});

describe("Reporting's Jev tab", () => {
  it('keeps the switches locked until a PC has a key; turning one off always works', async () => {
    await beat(false);
    expect((await flip('points', true)).status).toBe(409);
    expect((await flip('points', false)).status).toBe(200);
    await beat(true);
    expect((await flip('points', true)).status).toBe(200);
    expect(await report()).toMatchObject({ machines: ['pc'], settings: { points: true, levels: false, updatedBy: OWNER } });
    await beat(false);
    expect((await report()).machines).toEqual([]);
    expect((await flip('reviews', true)).status).toBe(400);
    expect((await flip('points', 'yes')).status).toBe(400);
  });

  it('is for the owner to read and switch, and for PCs to send runs', async () => {
    expect((await call(jevReport, 'GET', '/api/v1/jev', { key })).status).not.toBe(200);
    expect((await call(saveJevSettings, 'POST', '/api/v1/jev/settings', { key, body: { fn: 'points', on: false } })).status).not.toBe(200);
    expect((await call(addJevRuns, 'POST', '/api/v1/jev/runs', { body: { machine: 'pc', runs: [run()] } })).status).not.toBe(200);
  });

  it("keeps runs, drops ones that don't read, and averages what Claude uses for a decision", async () => {
    await send(
      run(),
      run({ asked: 6, decided: 6, tokens: 1000 }),
      run({ by: 'jev', model: 'jev-1.14.0', asked: 3, decided: 2, tokens: 900, confidence: 0.8 }),
      run({ fn: 'x' }),
      run({ decided: 9 }),
    );
    const r = await report();
    expect(r.runs).toHaveLength(3);
    expect(r.claudeTokensPer).toEqual({ points: 300, levels: null });
    clock = new Date('2027-01-07T20:00:00Z');
    // Out of the days asked for, but still in the average.
    expect(await report(7)).toMatchObject({ runs: [], claudeTokensPer: { points: 300 } });
  });

  it('tells the estimator which functions Jev has, with more of each description, only while one is on', async () => {
    await task('Fix the lift');
    const off = await waiting();
    expect(off.jev).toBeUndefined();
    expect(off.tasks[0]!.excerpt!.length).toBe(241);
    await beat(true);
    await flip('levels', true);
    const on = await waiting();
    expect(on.jev).toEqual({ points: false, levels: true });
    expect(on.tasks[0]!.excerpt!.length).toBe(900);
  });

  it("uses a level Jev gave only while it has task levels, and keeps it through a task's edits", async () => {
    await task('Fix the lift');
    const k = (await waiting()).tasks[0]!.key;
    await beat(true);
    await flip('levels', true);
    await call(saveTaskPoints, 'POST', '/api/v1/tasks/points', { key, body: { project: 'Game', points: { [k]: 2 }, levels: { [k]: 'heavy' }, guessed: true } });
    await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { project: 'Game', key: k, note: 'Looked at it' } });
    const level = async () => ((await call(listTasks, 'GET', '/api/v1/tasks', { owner: true })).body as TasksResponse).tasks[0]!.jevLevel;
    const item = async () =>
      ((await call(taskItem, 'GET', `/api/v1/tasks/item?project=Game&key=${k}`, { key })).body as { task: { jevLevel?: string } }).task.jevLevel;
    expect([await level(), await item()]).toEqual(['heavy', 'heavy']);
    await flip('levels', false);
    expect([await level(), await item()]).toEqual([undefined, undefined]);
    await flip('levels', true);
    expect(await level()).toBe('heavy');
  });
});

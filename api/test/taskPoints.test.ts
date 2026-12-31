import { beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  type CreateKeyResponse,
  type HeartbeatResponse,
  type TaskPointsResponse,
  type TaskProjectResponse,
  type TasksResponse,
  type TaskWriteResponse,
  type UnestimatedTasksResponse,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { importTasks, listTasks, saveTask } from '../src/handlers/tasks';
import { askTaskEstimate, saveTaskPoints, taskEstimateDone, unestimatedTasks } from '../src/handlers/taskPoints';
import { taskProject } from '../src/handlers/taskProjects';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';
const PROJECT = 'Twisted Vanworld';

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

const save = async (body: Record<string, unknown>) => ((await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, ...body } })).body as TaskWriteResponse).stored;
const list = async () => ((await call(listTasks, 'GET', '/api/v1/tasks', { owner: true })).body as TasksResponse).tasks;
const unestimated = async () =>
  (await call(unestimatedTasks, 'GET', `/api/v1/tasks/unestimated?project=${encodeURIComponent(PROJECT)}`, { key })).body as UnestimatedTasksResponse;
const guess = async (points: Record<string, unknown>) =>
  (await call(saveTaskPoints, 'POST', '/api/v1/tasks/points', { key, body: { project: PROJECT, points, guessed: true } })).body as TaskPointsResponse;
const estimateState = async () =>
  ((await call(taskProject, 'GET', `/api/v1/tasks/project?project=${encodeURIComponent(PROJECT)}`, { owner: true })).body as TaskProjectResponse).project.estimate;
const beat = async () =>
  ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: true } } }))
    .body as HeartbeatResponse).taskEstimates;

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-04T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  const res = await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } });
  key = (res.body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', {
    key,
    body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaverlogger', project: PROJECT, state: 'idle' },
  });
});

describe('effort points', () => {
  it('keeps the points a task is given, on the scale (another number goes up a step), and lists them', async () => {
    const a = await save({ title: 'Snow on the roofs', points: 3 });
    expect(a.points).toBe(3);
    expect((await save({ key: a.key, points: '4' })).points).toBe(5);
    expect((await save({ key: a.key, note: 'Shader first' })).points).toBe(5);
    expect((await list()).find((t) => t.key === a.key)!.points).toBe(5);
    expect((await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, key: a.key, points: 'lots' } })).status).toBe(400);
    expect((await save({ key: a.key, points: null })).points).toBeUndefined();
  });

  it('tells an agent that raises the effort a lot to say so, and not on a small step', async () => {
    const a = await save({ title: 'Another background', points: 3 });
    const edit = async (points: number) => ((await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, key: a.key, points } })).body as { warnings: string[] }).warnings.join();
    expect(await edit(5)).not.toContain('effort went');
    expect(await edit(21)).toContain('effort went from 5 to 21');
  });

  it('gives the estimator the tasks with no points, open ones first, with examples; guesses never replace points someone set', async () => {
    await save({ title: 'Sized by a person', points: 8 });
    const done = await save({ title: 'Old work', body: 'It took **all** week.', status: 'done' });
    const open = await save({ title: 'New work' });
    await save({ title: 'Gone', status: 'dropped' });
    const job = await unestimated();
    expect(job.tasks.map((t) => t.key)).toEqual([open.key, done.key]);
    expect(job.tasks[1]!.excerpt).toBe('It took **all** week.');
    expect(job.remaining).toBe(2);
    expect(job.examples).toEqual([{ key: 'T-1', title: 'Sized by a person', type: null, points: 8 }]);

    const res = await guess({ [open.key]: 2, [done.key]: 13, 'T-1': 1, 'T-99': 3 });
    expect(res.set.sort()).toEqual([open.key, done.key].sort());
    expect(res.skipped.sort()).toEqual(['T-1', 'T-99']);
    expect(res.remaining).toBe(0);
    const tasks = await list();
    expect(tasks.find((t) => t.key === 'T-1')).toMatchObject({ points: 8 });
    expect(tasks.find((t) => t.key === open.key)).toMatchObject({ points: 2, pointsGuessed: true });
    // Someone sets it: no longer a guess.
    const set = await save({ key: open.key, points: 2 });
    expect(set.pointsGuessed).toBeUndefined();
  });

  it('orders an estimate from a PC with a session of the project, once new tasks without points have settled', async () => {
    await save({ title: 'No points yet' });
    expect((await estimateState())?.wantedAt).toBe('2026-12-04T12:00:00.000Z');
    // Too soon: more may come.
    expect(await beat()).toBeUndefined();
    clock = new Date('2026-12-04T12:11:00Z');
    expect(await beat()).toEqual([{ project: PROJECT }]);
    // Sent: not again for a while.
    expect(await beat()).toBeUndefined();
    await call(saveTaskPoints, 'POST', '/api/v1/tasks/points', { key, body: { project: PROJECT, points: { 'T-1': 3 }, guessed: true } });
    await call(taskEstimateDone, 'POST', '/api/v1/tasks/estimate-done', { key, body: { project: PROJECT, set: 1 } });
    expect(await estimateState()).toMatchObject({ wantedAt: null, set: 1, failed: null });
    clock = new Date('2026-12-04T13:00:00Z');
    expect(await beat()).toBeUndefined();
  });

  it('lets the owner ask at once, and says when every task has points already', async () => {
    const imported = (await call(importTasks, 'POST', '/api/v1/tasks/import', {
      key,
      body: { project: PROJECT, tasks: [{ key: 'T-5', title: 'From a file', points: 5 }, { key: 'T-6', title: 'From another' }] },
    })).body;
    expect(imported).toMatchObject({ created: ['T-5', 'T-6'] });
    const asked = await call(askTaskEstimate, 'POST', '/api/v1/tasks/estimate', { owner: true, body: { project: PROJECT } });
    expect(asked.body).toMatchObject({ remaining: 1 });
    expect(await beat()).toEqual([{ project: PROJECT }]);
    await guess({ 'T-6': 1 });
    expect((await call(askTaskEstimate, 'POST', '/api/v1/tasks/estimate', { owner: true, body: { project: PROJECT } })).status).toBe(409);
  });
});

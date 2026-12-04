import { beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  type CreateKeyResponse,
  type TaskDetailResponse,
  type TaskImportResponse,
  type TasksResponse,
  type TaskWriteResponse,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { deleteTask, importTasks, listTasks, saveTask, taskItem } from '../src/handlers/tasks';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';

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

const save = (body: Record<string, unknown>) => call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, ...body } });
const list = async (path = '/api/v1/tasks') => (await call(listTasks, 'GET', path, { owner: true })).body as TasksResponse;
const item = async (project: string, taskKey: string) =>
  ((await call(taskItem, 'GET', `/api/v1/tasks/item?project=${encodeURIComponent(project)}&key=${taskKey}`, { owner: true })).body as TaskDetailResponse).task;
const story = (text: string) =>
  call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', story: text } });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-04T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  const res = await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } });
  key = (res.body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', {
    key,
    body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaverlogger', project: 'Twisted Vanworld', state: 'idle' },
  });
});

describe('tasks', () => {
  it("adds tasks to the agent's project with the next free key, and lists them without bodies", async () => {
    const first = await save({ title: 'Snow on the roofs', body: '## Why\nIt is winter.', type: 'feature' });
    expect(first.status).toBe(201);
    const a = first.body as TaskWriteResponse;
    expect(a.created).toBe(true);
    expect(a.stored).toMatchObject({ project: 'Twisted Vanworld', key: 'T-1', status: 'new', bodyChars: 20, agentName: 'Beaverlogger', keyName: 'pc-studio' });
    expect(a.stored.history).toEqual([{ at: '2026-12-04T12:00:00.000Z', status: 'new', by: 'Beaverlogger' }]);
    expect(a.taskUrl).toBe('https://manager.test/tasks?project=Twisted+Vanworld&task=T-1');

    const b = (await save({ title: 'Beaverlogger gets gold teeth' })).body as TaskWriteResponse;
    expect(b.stored.key).toBe('T-2');

    const { tasks } = await list();
    expect(tasks.map((t) => t.key).sort()).toEqual(['T-1', 'T-2']);
    expect(tasks[0]).not.toHaveProperty('body');
    expect(tasks[0]).not.toHaveProperty('history');
    expect((await item('twisted vanworld', 't-1')).body).toBe('## Why\nIt is winter.');
  });

  it('changes the task with the same key instead of adding another, and refuses a taken key with create', async () => {
    await save({ key: 'o-008', title: 'One call for AnalyzeVision' });
    const res = await save({ key: 'O-008', status: 'In progress', note: 'Measuring first' });
    expect(res.status).toBe(200);
    const changed = (res.body as TaskWriteResponse).stored;
    expect(changed).toMatchObject({ key: 'O-008', title: 'One call for AnalyzeVision', status: 'doing', startedAt: '2026-12-04T12:00:00.000Z', note: 'Measuring first' });
    expect(changed.history.map((s) => s.status)).toEqual(['new', 'doing']);
    expect((await list()).tasks).toHaveLength(1);

    const taken = await save({ key: 'O-008', title: 'Something else', create: true });
    expect(taken.status).toBe(409);
    expect((taken.body as { error: string }).error).toContain('already has O-008');
  });

  it('notes when a task finished, and clears it when it goes back', async () => {
    await save({ key: 'AC-01', title: 'Agent access' });
    clock = new Date('2026-12-05T09:00:00Z');
    const done = ((await save({ key: 'AC-01', status: 'done' })).body as TaskWriteResponse).stored;
    expect(done.doneAt).toBe('2026-12-05T09:00:00.000Z');
    const reopened = ((await save({ key: 'AC-01', status: 'new', note: 'The test failed on the phone' })).body as TaskWriteResponse).stored;
    expect(reopened.doneAt).toBeNull();
    expect(reopened.history.at(-1)).toMatchObject({ status: 'new', by: 'Beaverlogger', note: 'The test failed on the phone' });
  });

  it('refuses a new task without a title or a project, and a key that is not a key', async () => {
    expect((await save({ key: 'T-9' })).status).toBe(400);
    expect((await save({ key: 'not a key', title: 'x' })).status).toBe(400);
    const res = await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { title: 'Orphan' } });
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toContain('project is required');
  });

  it('imports a folder of tasks, then matches them again by key and by source', async () => {
    const tasks = [
      { source: 'scrum/SPRINT_24/Done/STORY_01.md', title: 'Scenes list', status: 'Done', group: 'Sprint 24' },
      { source: 'scrum/SPRINT_24/ToDo/STORY_08.md', title: 'Record item view', status: 'ToDo', group: 'Sprint 24' },
      { key: 'O-008', title: 'AnalyzeVision in one call', status: 'doing' },
    ];
    const first = (await call(importTasks, 'POST', '/api/v1/tasks/import', { key, body: { project: 'GMA', agentId: SESSION, tasks } })).body as TaskImportResponse;
    expect(first.created).toEqual(['T-1', 'T-2', 'O-008']);
    const again = (await call(importTasks, 'POST', '/api/v1/tasks/import', { key, body: { project: 'gma', tasks } })).body as TaskImportResponse;
    expect(again).toMatchObject({ project: 'GMA', created: [], updated: [], unchanged: ['T-1', 'T-2', 'O-008'] });

    // The file moved from ToDo to Done: its source changed, so it is found by key this time.
    const moved = (await call(importTasks, 'POST', '/api/v1/tasks/import', {
      key,
      body: { project: 'GMA', tasks: [{ key: 'T-2', source: 'scrum/SPRINT_24/Done/STORY_08.md', title: 'Record item view', status: 'done' }] },
    })).body as TaskImportResponse;
    expect(moved.updated).toEqual(['T-2']);
    expect((await item('GMA', 'T-2')).status).toBe('done');
    expect((await list('/api/v1/tasks?project=gma&status=done')).tasks.map((t) => t.key).sort()).toEqual(['T-1', 'T-2']);
  });

  it('gives a task without a key one no later task in the import names', async () => {
    const res = (await call(importTasks, 'POST', '/api/v1/tasks/import', {
      key,
      body: { project: 'TwistedVanworld', tasks: [{ source: 'Tasks/notes.md', title: 'No number' }, { key: 'T-1', title: 'Task one' }, { key: 'T-2', title: 'Task two', status: 'blocked' }] },
    })).body as TaskImportResponse;
    expect(res.created).toEqual(['T-3', 'T-1', 'T-2']);
    expect(res.warnings).toEqual([]);
    expect((await item('TwistedVanworld', 'T-2')).status).toBe('blocked');
  });

  it('puts a New task In progress when a session starts a story with its key', async () => {
    await save({ key: 'O-008', title: 'AnalyzeVision in one call' });
    await save({ key: 'O-009', title: 'Cache the story files', status: 'done' });
    clock = new Date('2026-12-04T13:00:00Z');
    await story('O-008: one call for AnalyzeVision');
    expect(await item('Twisted Vanworld', 'O-008')).toMatchObject({ status: 'doing', startedAt: '2026-12-04T13:00:00.000Z', agentName: 'Beaverlogger' });
    // A finished task stays finished.
    await story('O-009 follow-up');
    expect((await item('Twisted Vanworld', 'O-009')).status).toBe('done');
  });

  it('lets the owner add, move and delete tasks; a machine key cannot delete', async () => {
    const res = await call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body: { project: 'Twisted Vanworld', title: 'Owner idea' } });
    const added = (res.body as TaskWriteResponse).stored;
    expect(added).toMatchObject({ key: 'T-1', keyName: null, agentName: null });
    expect(added.history[0]!.by).toBe('owner');

    const denied = await call(deleteTask, 'POST', '/api/v1/tasks/delete', { key, body: { id: added.id } });
    expect(denied.status).toBe(401);
    expect((await call(deleteTask, 'POST', '/api/v1/tasks/delete', { owner: true, body: { id: added.id } })).status).toBe(200);
    expect((await list()).tasks).toHaveLength(0);
  });
});

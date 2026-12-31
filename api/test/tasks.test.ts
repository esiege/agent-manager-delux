import { beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  type CreateKeyResponse,
  type HeartbeatResponse,
  type LoopRunResponse,
  type Task,
  type TaskCommentResponse,
  type TaskCommitsResponse,
  type TaskDetailResponse,
  type TaskImportResponse,
  type TaskMediaResponse,
  type TaskMoveResponse,
  type TaskProject,
  type TaskProjectCommentResponse,
  type TaskProjectResponse,
  type TaskReview,
  type TaskReviewJob,
  type TasksResponse,
  type TaskWriteResponse,
  type WriteResponse,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { startLoopRun } from '../src/handlers/loops';
import { addTaskCommits, addTaskMedia, commentOnTask, deleteTask, importTasks, moveTask, listTasks, rateTask, saveTask, taskItem, taskMedia } from '../src/handlers/tasks';
import { actOnTaskReviewSuggestion, answerTaskReview, askTaskReview, cancelTaskReview, commentOnProject, replyOnProject, taskProject, taskReviewJob, taskReviewLaunchAck } from '../src/handlers/taskProjects';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryMediaStore } from '../src/store/media';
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

describe('what a task ran at', () => {
  const at = (effort: string) => ({ model: 'claude-opus-5-6', effort });
  const send = (body: Record<string, unknown>) => {
    clock = new Date(clock.getTime() + 60_000);
    return call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', ...body } });
  };
  const engines = async (k: string) => (await list()).tasks.find((t) => t.key === k)!.engines;

  it('keeps each model and effort on the tasks a request named, not on ones done before it', async () => {
    for (const title of ['Snow', 'Ice', 'Fog']) await save({ title });
    await send({ state: 'working', turn: 'start', prompt: 'go' });
    await send({ story: 'T-1: Snow', storySet: true });
    await send({ story: 'T-2: Ice', storySet: true });
    await send({ state: 'idle', turn: 'end', engine: at('medium') });
    expect([await engines('T-1'), await engines('T-2'), await engines('T-3')]).toEqual([[at('medium')], [at('medium')], undefined]);

    // The next request, still under T-2's story, finishes T-3: only what it named counts.
    await send({ state: 'working', turn: 'start', prompt: 'more' });
    await send({ result: { title: 'T-3: Fog rolls in', summary: 'Done' } });
    await send({ state: 'idle', turn: 'end', engine: at('max') });
    expect([await engines('T-2'), await engines('T-3')]).toEqual([[at('medium')], [at('max')]]);

    // One that names nothing goes by the story, unless that task was done by then.
    await send({ state: 'working', turn: 'start', prompt: 'polish' });
    await send({ state: 'idle', turn: 'end', engine: at('max') });
    expect(await engines('T-2')).toEqual([at('medium'), at('max')]);
    await save({ key: 'T-2', status: 'done', note: 'Shipped' });
    await send({ state: 'working', turn: 'start', prompt: 'a question' });
    await send({ state: 'idle', turn: 'end', engine: at('low') });
    expect(await engines('T-2')).toEqual([at('medium'), at('max')]);
  });
});

describe("a task's level", () => {
  const task = async () => (await list()).tasks[0]!;

  it("is the person's to pick, and later changes keep it", async () => {
    await save({ title: 'Snow', points: 8 });
    const res = await save({ key: 'T-1', level: 'light', note: 'x' });
    expect((res.body as TaskWriteResponse).warnings.join()).toContain("person's to pick");
    expect((await task()).level).toBeUndefined();
    await call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body: { project: 'Twisted Vanworld', key: 'T-1', level: 'light' } });
    await save({ key: 'T-1', points: 13, status: 'doing' });
    expect((await task()).level).toBe('light');
    await call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body: { project: 'Twisted Vanworld', key: 'T-1', level: null } });
    expect((await task()).level).toBeUndefined();
  });

  it('knows how often it came back after being done, and what its sub-agents ran at', async () => {
    await save({ title: 'Snow', points: 3 });
    for (const status of ['doing', 'done', 'doing', 'done', 'new']) await save({ key: 'T-1', status });
    expect((await task()).reopens).toBe(2);
    const send = (body: Record<string, unknown>) => call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', ...body } });
    await send({ state: 'working', story: 'T-1: Snow', storySet: true });
    const breakdown = [{ model: 'claude-opus-5-6', effort: 'high', requests: 1, bands: [], sources: [{ source: 'tool:Read:.ts', calls: 1, written: 1, added: 1, reread: 0, largest: 1 }] }];
    for (const id of ['a', 'b']) await send({ agentId: `${SESSION}/${id}`, parentId: SESSION, name: 'task-heavy', state: 'stopped', breakdown, usage: [{ model: 'claude-opus-5-6', input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }] });
    expect((await task()).ranAt).toEqual([{ agent: 'task-heavy', model: 'claude-opus-5-6', effort: 'high' }]);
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
    expect(a.taskUrl).toBe('https://manager.test/tasks/task?project=Twisted+Vanworld&key=T-1');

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

  it('puts a task on hold only with a reason, kept as its note and in its history', async () => {
    await save({ key: 'H-1', title: 'Snow particles' });
    const bare = await save({ key: 'H-1', status: 'hold' });
    expect(bare.status).toBe(400);
    expect((bare.body as { error: string }).error).toContain('reason');
    const held = ((await save({ key: 'H-1', status: 'on hold', note: 'Waiting for the new art pass' })).body as TaskWriteResponse).stored;
    expect(held).toMatchObject({ status: 'hold', note: 'Waiting for the new art pass' });
    expect(held.history.at(-1)).toMatchObject({ status: 'hold', note: 'Waiting for the new art pass' });
    // Already on hold: other changes need no reason again.
    expect((await save({ key: 'H-1', priority: 'high' })).status).toBe(200);
    expect(((await save({ key: 'H-1', status: 'new' })).body as TaskWriteResponse).stored.status).toBe('new');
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

  it("dates imported tasks from their files, keeping the dates it saw itself", async () => {
    const importOf = async (tasks: Record<string, unknown>[]) =>
      (await call(importTasks, 'POST', '/api/v1/tasks/import', { key, body: { project: 'TwistedVanworld', agentId: SESSION, tasks } })).body as TaskImportResponse;
    // The first import, from an agentctl that sent no dates.
    await importOf([
      { key: 'T-1', title: 'Boss attacks', status: 'done' },
      { key: 'T-2', title: 'Magrader dens', status: 'new' },
      { key: 'T-3', title: 'Replay clips', status: 'doing' },
    ]);
    expect((await list()).tasks.find((t) => t.key === 'T-1')).toMatchObject({ importedDone: true, doneAt: '2026-12-04T12:00:00.000Z' });

    // Run again with the files' dates: the done one gets its finish, every one its earlier start.
    clock = new Date('2026-12-04T14:00:00Z');
    await call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body: { project: 'TwistedVanworld', key: 'T-3', status: 'done' } });
    const dated = await importOf([
      { key: 'T-1', title: 'Boss attacks', status: 'done', createdAt: '2026-10-01T09:00:00Z', doneAt: '2026-10-03T10:00:00Z' },
      { key: 'T-2', title: 'Magrader dens', status: 'new', createdAt: '2026-11-20T09:00:00Z', doneAt: '2026-11-21T09:00:00Z' },
      { key: 'T-3', title: 'Replay clips', status: 'done', createdAt: '2026-11-01T09:00:00Z', doneAt: '2026-11-02T09:00:00Z' },
      // New, already done; and one whose date is in the future, which is no date.
      { key: 'T-4', title: 'Title screen', status: 'done', createdAt: '2026-09-01T09:00:00Z', doneAt: '2026-09-01T09:00:00Z' },
      { key: 'T-5', title: 'Smoke', status: 'dropped', doneAt: '2027-01-01T00:00:00Z' },
    ]);
    expect(dated).toMatchObject({ created: ['T-4', 'T-5'], updated: ['T-1', 'T-2', 'T-3'] });
    const t1 = await item('TwistedVanworld', 'T-1');
    expect(t1).toMatchObject({ createdAt: '2026-10-01T09:00:00.000Z', doneAt: '2026-10-03T10:00:00.000Z', importedDone: false });
    expect(t1.history.at(-1)!.at).toBe('2026-10-03T10:00:00.000Z');
    expect(await item('TwistedVanworld', 'T-2')).toMatchObject({ createdAt: '2026-11-20T09:00:00.000Z', doneAt: null, status: 'new' });
    // You finished T-3 here: your date stays.
    expect(await item('TwistedVanworld', 'T-3')).toMatchObject({ createdAt: '2026-11-01T09:00:00.000Z', doneAt: '2026-12-04T14:00:00.000Z' });
    expect((await item('TwistedVanworld', 'T-3')).importedDone).toBeUndefined();
    expect(await item('TwistedVanworld', 'T-4')).toMatchObject({ createdAt: '2026-09-01T09:00:00.000Z', doneAt: '2026-09-01T09:00:00.000Z', importedDone: false });
    expect(await item('TwistedVanworld', 'T-5')).toMatchObject({ doneAt: '2026-12-04T14:00:00.000Z', importedDone: true });

    // Once dated, the same dates again change nothing.
    const again = await importOf([{ key: 'T-1', title: 'Boss attacks', status: 'done', createdAt: '2026-10-01T09:00:00Z', doneAt: '2026-10-03T10:00:00Z' }]);
    expect(again.unchanged).toEqual(['T-1']);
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

  it('keeps the loop and commit a task is sent with, and drops a link that named another commit', async () => {
    const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const done = (await save({ key: 'T-5', title: 'Spiral tower', status: 'done', loop: 'Level loop', commit: sha.toUpperCase(), commitUrl: `https://github.com/o/r/commit/${sha}` }))
      .body as TaskWriteResponse;
    expect(done.stored).toMatchObject({ loop: 'Level loop', commit: sha, commitUrl: `https://github.com/o/r/commit/${sha}` });
    expect((await list()).tasks[0]).toMatchObject({ loop: 'Level loop', commit: sha });
    // Sent again as it is: unchanged. A note leaves the loop and commit as they were.
    expect((await save({ key: 'T-5', note: 'Tour filmed' })).body).toMatchObject({ stored: { loop: 'Level loop', commit: sha } });
    // Another commit without its link: the old link named the old commit.
    const next = (await save({ key: 'T-5', commit: 'abcdef1' })).body as TaskWriteResponse;
    expect(next.stored.commit).toBe('abcdef1');
    expect(next.stored.commitUrl).toBeUndefined();
    expect((await save({ key: 'T-5', loop: null })).body).not.toHaveProperty('stored.loop');
    expect((await save({ key: 'T-5', commit: 'not-a-sha' })).status).toBe(400);
    expect((await save({ key: 'T-5', commitUrl: 'javascript:alert(1)' })).status).toBe(400);
  });

  it("links a reported commit to the task its subject or story starts with, and the loop whose run it was", async () => {
    await save({ key: 'T-1763', title: 'Boss arena lights' });
    await save({ key: 'T-1800', title: 'Spiral tower' });
    const run = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Task loop' } })).body as LoopRunResponse;
    // The story starts the task, and names the loop on it.
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', story: 'Task 1763: arena lights', loop: run.stored.id } });
    expect(await item('Twisted Vanworld', 'T-1763')).toMatchObject({ status: 'doing', loop: 'Task loop' });
    // The commit's subject names another task: that one gets the commit.
    const result = { title: 'T-1800: half the spiral, a clean top', summary: 'Done.', commit: 'c0ffee1234', commitUrl: 'https://github.com/o/r/commit/c0ffee1234' };
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', loop: run.stored.id, result } });
    expect(await item('Twisted Vanworld', 'T-1800')).toMatchObject({ status: 'new', loop: 'Task loop', commit: 'c0ffee1234', commitUrl: result.commitUrl });
    // A subject with no key: the story's task gets it. From a session that runs no loop, no loop is named.
    await save({ key: 'T-1900', title: 'Fog' });
    await call(report, 'POST', '/api/v1/report', {
      key,
      body: { agentId: 'pc/claude/other', kind: 'claude-code', machine: 'pc', name: 'Other', project: 'Twisted Vanworld', story: 'T-1900: fog', result: { title: 'Thicker fog', summary: 'Done.', commit: 'beef123' } },
    });
    const fog = await item('Twisted Vanworld', 'T-1900');
    expect(fog).toMatchObject({ commit: 'beef123' });
    expect(fog.loop).toBeUndefined();
    // The loop's session after its run (woken by a job it started, say): its work still counts for the loop.
    await save({ key: 'T-1950', title: 'Rain' });
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', result: { title: 'T-1950: rain', summary: 'Done.', commit: 'feed123' } } });
    expect(await item('Twisted Vanworld', 'T-1950')).toMatchObject({ commit: 'feed123', loop: 'Task loop' });
    // A title naming several tasks links each.
    await call(report, 'POST', '/api/v1/report', {
      key,
      body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', loop: run.stored.id, result: { title: 'Boss tasks 1763 and 1900 done: films judged', summary: 'Done.', commit: 'abc1234' } },
    });
    expect(await item('Twisted Vanworld', 'T-1763')).toMatchObject({ commit: 'abc1234', loop: 'Task loop' });
    expect(await item('Twisted Vanworld', 'T-1900')).toMatchObject({ commit: 'abc1234', loop: 'Task loop' });
  });

  it("moves a file's task to the key its number gives, and one holding that key out of the way", async () => {
    const imp = (tasks: unknown[], test = false) =>
      call(importTasks, 'POST', '/api/v1/tasks/import', { key, body: { project: 'Twisted Vanworld', agentId: SESSION, tasks, ...(test ? { test } : {}) } });
    // Imported when numbers weren't keys: file 1824 got T-1, file 1 got T-2.
    await imp([
      { title: 'Spiral tower', source: 'Tasks/1824-spiral-tower.md' },
      { title: 'First task', source: 'Tasks/1-first.md', status: 'done' },
    ]);
    await call(commentOnTask, 'POST', '/api/v1/tasks/comment', { owner: true, body: { project: 'Twisted Vanworld', key: 'T-1', text: 'Half the spiral?' } });
    // A dry run moves nothing.
    expect((await imp([{ key: 'T-1', title: 'First task', source: 'Tasks/1-first.md', status: 'done' }], true)).body).toMatchObject({ rekeyed: ['T-1 → T-3', 'T-2 → T-1'] });
    expect((await list()).tasks.map((t) => `${t.key} ${t.title}`).sort()).toEqual(['T-1 Spiral tower', 'T-2 First task']);

    const res = (await imp([
      { key: 'T-1', title: 'First task', source: 'Tasks/1-first.md', status: 'done' },
      { key: 'T-1824', title: 'Spiral tower', source: 'Tasks/1824-spiral-tower.md' },
    ])).body as TaskImportResponse;
    expect(res.rekeyed).toEqual(['T-1 → T-1825', 'T-2 → T-1', 'T-1825 → T-1824']);
    expect((await list()).tasks.map((t) => `${t.key} ${t.title}`).sort()).toEqual(['T-1 First task', 'T-1824 Spiral tower']);
    // The comment went with its task.
    expect((await item('Twisted Vanworld', 'T-1824')).comments?.[0]?.text).toBe('Half the spiral?');
  });

  it('gives tasks added at the same moment a number each', async () => {
    const add = (title: string) => call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body: { project: 'Busy', title } });
    const made = await Promise.all(['One', 'Two', 'Three'].map(add));
    expect(new Set(made.map((r) => (r.body as TaskWriteResponse).stored.key)).size).toBe(3);
    for (const r of made) {
      const { stored } = r.body as TaskWriteResponse;
      expect((await item('Busy', stored.key)).title).toBe(stored.title);
    }
  });

  it('never writes a file over another task that has its number', async () => {
    const project = 'Twisted Vanworld';
    const imp = async (task: Record<string, unknown>) => (await call(importTasks, 'POST', '/api/v1/tasks/import', { key, body: { project, tasks: [task] } })).body as TaskImportResponse;
    const add = (k: string, title: string) => call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body: { project, key: k, title, body: 'Mine' } });
    await add('T-23', 'Friends test 2: friend-only STEAM JOIN, test commands off');
    await add('T-24', 'Too many stars up there');
    await add('T-25', 'Fewer stars in the sky');

    // Only the number is the same: the task here stays, the file's gets a free key, and keeps it.
    const file = { key: 'T-23', source: 'Tasks/23-steam-action-screenshots.md', title: 'Steam action screenshots: boss fights and combat' };
    const first = await imp(file);
    expect(first).toMatchObject({ created: ['T-26'], updated: [] });
    expect(first.warnings.join()).toContain('T-23 is "Friends test 2');
    expect(await item(project, 'T-23')).toMatchObject({ title: 'Friends test 2: friend-only STEAM JOIN, test commands off', body: 'Mine', source: null });
    expect((await imp({ ...file, status: 'done' })).updated).toEqual(['T-26']);
    expect(await imp({ ...file, source: 'Tasks/done/23-steam-action-screenshots.md', status: 'done' })).toMatchObject({ created: [], updated: ['T-26'] });

    // A file named with the whole key, or with a title alike, is the task's own.
    expect((await imp({ key: 'T-24', source: 'Tasks/T-24-calmer-night.md', title: 'A calmer night' })).updated).toEqual(['T-24']);
    expect((await imp({ key: 'T-25', source: 'Tasks/25-fewer-stars.md', title: 'Fewer stars' })).updated).toEqual(['T-25']);

    // A new file whose number a file's task was given: that task moves, and the new one gets its number.
    const later = await imp({ key: 'T-26', source: 'Tasks/26-louder-horn.md', title: 'A louder horn' });
    expect(later).toMatchObject({ created: ['T-26'], rekeyed: ['T-26 → T-27'] });
    expect((await item(project, 'T-27')).title).toContain('Steam action screenshots');
  });

  it('keeps a priority: words for it are taken, Normal is not stored, and an edit without one keeps it', async () => {
    const a = (await save({ title: 'Ice on the lake', priority: 'Extra high' })).body as TaskWriteResponse;
    expect(a.stored.priority).toBe('extra-high');
    expect((await save({ key: a.stored.key, note: 'Shader first' })).status).toBe(200);
    expect((await list()).tasks.find((t) => t.key === a.stored.key)!.priority).toBe('extra-high');
    expect(((await save({ key: a.stored.key, priority: 'normal' })).body as TaskWriteResponse).stored.priority).toBeUndefined();
    expect(((await save({ key: a.stored.key, priority: 'P1' })).body as TaskWriteResponse).stored.priority).toBe('high');
    expect((await save({ key: a.stored.key, priority: 'soonish' })).status).toBe(400);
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

describe("a task's commits", () => {
  const commit = (sha: string, at: string, subject: string, keys: string[], paths: string[]) => ({
    sha: sha.padEnd(40, '0'),
    at,
    subject,
    url: `https://github.com/o/r/commit/${sha.padEnd(40, '0')}`,
    keys,
    files: paths.map((path) => ({ path, added: 3, removed: 1 })),
    fileCount: paths.length,
    added: 3 * paths.length,
    removed: paths.length,
    code: paths.some((p) => !p.endsWith('.md')),
  });
  const send = (commits: unknown[], project = 'twisted vanworld') => call(addTaskCommits, 'POST', '/api/v1/tasks/commits', { key, body: { project, commits } });
  const commitsOf = async (taskKey: string) =>
    ((await call(taskItem, 'GET', `/api/v1/tasks/item?project=Twisted%20Vanworld&key=${taskKey}`, { owner: true })).body as TaskDetailResponse).commits ?? [];

  it('keeps every commit that names a task, newest first, once each, and leaves out keys that are no tasks', async () => {
    await save({ key: 'T-1888', title: 'Cannon gate' });
    await save({ key: 'T-2723', title: 'Late lag' });
    const notes = commit('a1', '2026-12-14T18:29:00Z', 'T-1888: C-towerfill kept', ['T-1888'], ['Docs/perf/OPTIMIZE_LOOP.md']);
    const code = commit('b2', '2026-12-14T17:55:00Z', 'T-1888: the dens fill on the tower', ['T-1888'], ['Source/VwClunkSpawner.cpp', 'Config/Dens.ini']);
    const both = commit('c3', '2026-12-14T19:00:00Z', 'T-2745 done; T-2723 cloud rays', ['T-2745', 'T-2723'], ['Docs/x.md']);
    const res = (await send([notes, code, both])).body as TaskCommitsResponse;
    expect(res).toMatchObject({ project: 'Twisted Vanworld', updated: ['T-1888', 'T-2723'], unknown: ['T-2745'] });

    const kept = await commitsOf('T-1888');
    expect(kept.map((c) => [c.subject, c.code])).toEqual([
      ['T-1888: C-towerfill kept', false],
      ['T-1888: the dens fill on the tower', true],
    ]);
    expect(kept[1]!.files.map((f) => f.path)).toEqual(['Source/VwClunkSpawner.cpp', 'Config/Dens.ini']);
    expect(kept[0]).not.toHaveProperty('keys');

    // Sent again (a second sync): nothing changes.
    expect(((await send([code])).body as TaskCommitsResponse).updated).toEqual([]);
    // Saving the task keeps them.
    await save({ key: 'T-1888', status: 'doing' });
    expect(await commitsOf('T-1888')).toHaveLength(2);
    expect(await commitsOf('T-2723')).toHaveLength(1);
  });

  it('needs a machine key and checks what it gets', async () => {
    expect((await call(addTaskCommits, 'POST', '/api/v1/tasks/commits', { body: { project: 'x', commits: [] } })).status).toBe(401);
    expect((await send([{ sha: 'nope', at: '2026-12-14T00:00:00Z', keys: [], files: [] }])).status).toBe(400);
  });
});

describe('comments on tasks', () => {
  const comment = (body: Record<string, unknown>, as: 'owner' | 'agent' = 'owner') =>
    as === 'owner'
      ? call(commentOnTask, 'POST', '/api/v1/tasks/comment', { owner: true, body })
      : call(commentOnTask, 'POST', '/api/v1/tasks/comment', { key, body: { agentId: SESSION, ...body } });
  const messagesOn = (on: boolean) =>
    call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: on } } });
  const pending = () => ctx.store.listMessages('pc', { status: 'pending', limit: 50 });

  it("posts the person's comment into the session on the task, and the agent's reply answers it", async () => {
    await messagesOn(true);
    await save({ key: 'O-8', title: 'One call for AnalyzeVision' });
    await story('O-8: one call');
    const res = await comment({ project: 'twisted vanworld', key: 'o-8', text: 'Can it batch the frames too?' });
    expect(res.status).toBe(201);
    const sent = res.body as TaskCommentResponse;
    expect(sent.delivery).toBe('Sent to Beaverlogger on pc');
    expect(sent.comment).toMatchObject({ from: OWNER, byAgent: false, sentTo: SESSION, deliveredAt: '2026-12-04T12:00:00.000Z', answeredAt: null });
    expect(sent.task).toMatchObject({ commentCount: 1, openComments: 1 });
    const [message] = await pending();
    expect(message!.agentId).toBe(SESSION);
    expect(message!.text).toContain('Can it batch the frames too?');
    expect(message!.text).toContain('agentctl tasks reply O-8 "<your answer>" --game "Twisted Vanworld"');

    const summary = (await list()).tasks[0]!;
    expect(summary).toMatchObject({ commentCount: 1, openComments: 1 });
    expect(summary).not.toHaveProperty('comments');

    clock = new Date('2026-12-04T12:05:00Z');
    const reply = (await comment({ key: 'O-8', text: 'Yes: batched in groups of 8.' }, 'agent')).body as TaskCommentResponse;
    expect(reply.delivery).toBe("Answered the person's comment");
    expect(reply.task).toMatchObject({ commentCount: 2, openComments: 0 });
    expect(reply.task.comments!.map((c) => [c.from, c.byAgent, c.answeredBy])).toEqual([
      [OWNER, false, 'Beaverlogger'],
      ['Beaverlogger', true, null],
    ]);
  });

  it('keeps a comment no session can take, and hands it over when a session starts on the task', async () => {
    await messagesOn(false);
    await save({ key: 'O-9', title: 'Snow on the roofs' });
    const waits = (await comment({ project: 'Twisted Vanworld', key: 'O-9', text: 'Make it wetter' })).body as TaskCommentResponse;
    expect(waits.delivery).toMatch(/^Waits for an agent \(Beaverlogger: pc doesn't take messages/);
    expect(waits.comment.deliveredAt).toBeNull();
    expect(await pending()).toHaveLength(0);
    // Picking that session yourself says why it can't.
    expect((await comment({ project: 'Twisted Vanworld', key: 'O-9', text: 'Now?', to: SESSION })).status).toBe(409);

    // Edits and imports keep the comments.
    await save({ key: 'O-9', title: 'Snow on every roof' });
    await call(importTasks, 'POST', '/api/v1/tasks/import', { key, body: { agentId: SESSION, project: 'Twisted Vanworld', tasks: [{ key: 'O-9', title: 'Snow on every roof', status: 'doing' }] } });
    expect((await item('Twisted Vanworld', 'O-9')).comments).toHaveLength(1);

    await messagesOn(true);
    clock = new Date('2026-12-04T13:00:00Z');
    await story('O-9: wetter snow');
    const [message] = await pending();
    expect(message!.text).toContain('Make it wetter');
    expect((await item('Twisted Vanworld', 'O-9')).comments![0]).toMatchObject({ sentTo: SESSION, sentToName: 'Beaverlogger', deliveredAt: '2026-12-04T13:00:00.000Z' });
    // Handed over once.
    await story('O-9 again');
    expect(await pending()).toHaveLength(1);
  });

  it("sends a comment's pictures with it, and refuses one the task doesn't have", async () => {
    await messagesOn(true);
    await save({ key: 'O-12', title: 'Ice' });
    await story('O-12: ice');
    ctx.media = new MemoryMediaStore();
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https', 'content-type': 'image/png', [OWNER_WRITE_HEADER]: '1' });
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    const url = 'https://manager.test/api/v1/tasks/media?project=Twisted%20Vanworld&key=O-12&name=shot.png';
    const up = (await guarded(addTaskMedia, () => {})({ method: 'POST', url, headers, body: '', raw: png }, ctx)).body as TaskMediaResponse;

    const res = (await comment({ project: 'Twisted Vanworld', key: 'O-12', text: '', media: [up.stored.id] })).body as TaskCommentResponse;
    expect(res.comment.media).toEqual([up.stored.id]);
    const [message] = await ctx.store.listMessages('pc', { status: 'pending', limit: 50 });
    expect(message!.text).toContain(`${up.stored.id.slice(0, 8)}-shot.png`);
    expect((await comment({ project: 'Twisted Vanworld', key: 'O-12', text: 'x', media: ['00000000-0000-0000-0000-000000000000'] })).status).toBe(400);
  });

  it('refuses an empty comment, a missing task, and a machine key posting as the person', async () => {
    await save({ key: 'O-10', title: 'Gold teeth' });
    expect((await comment({ project: 'Twisted Vanworld', key: 'O-10', text: '  ' })).status).toBe(400);
    expect((await comment({ project: 'Twisted Vanworld', key: 'O-11', text: 'Hi' })).status).toBe(404);
    expect((await comment({ key: 'O-10', text: 'Hi', to: SESSION }, 'agent')).body).toMatchObject({ delivery: 'Added to the task' });
  });
});

describe("a project's comments and reviews", () => {
  const owner = (handler: Handler, path: string, body: unknown) => call(handler, 'POST', path, { owner: true, body });
  const messagesOn = (on: boolean) =>
    call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: on } } });
  const beat = async () => ((await messagesOn(true)).body as HeartbeatResponse).taskReviews;
  const pending = () => ctx.store.listMessages('pc', { status: 'pending', limit: 50 });
  const project = async (brief = false) =>
    ((await call(taskProject, 'GET', `/api/v1/tasks/project?project=twisted%20vanworld${brief ? '&brief=1' : ''}`, { owner: true })).body as TaskProjectResponse).project;

  it("posts the person's comment into a running session of the project, keeps one no session can take for the next story, and takes the answer by its id", async () => {
    await messagesOn(true);
    const res = await owner(commentOnProject, '/api/v1/tasks/project-comment', { project: 'twisted vanworld', text: 'Close out the snow tasks first' });
    expect(res.status).toBe(201);
    const sent = res.body as TaskProjectCommentResponse;
    expect(sent.delivery).toBe('Sent to Beaverlogger on pc');
    expect(sent.project.project).toBe('Twisted Vanworld');
    const [message] = await pending();
    expect(message!.text).toContain('Close out the snow tasks first');
    expect(message!.text).toContain(`agentctl tasks answer ${sent.comment.id} "<your answer>" --game "Twisted Vanworld"`);

    // Messages off: it waits, and the next story of a session of the project gets it.
    await messagesOn(false);
    const waits = (await owner(commentOnProject, '/api/v1/tasks/project-comment', { project: 'Twisted Vanworld', text: 'And the roofs' })).body as TaskProjectCommentResponse;
    expect(waits.delivery).toMatch(/^Waits for a session \(Beaverlogger: pc doesn't take messages/);
    await messagesOn(true);
    await story('Snow pass');
    expect((await project()).comments[1]).toMatchObject({ sentTo: SESSION, deliveredAt: '2026-12-04T12:00:00.000Z' });

    const reply = (body: Record<string, unknown>) => call(replyOnProject, 'POST', '/api/v1/tasks/project-reply', { key, body: { agentId: SESSION, ...body } });
    expect((await reply({ comment: 'nope', text: 'x' })).status).toBe(400);
    expect((await reply({ comment: 'abcdef12', text: 'x' })).status).toBe(404);
    clock = new Date('2026-12-04T12:05:00Z');
    expect((await reply({ comment: sent.comment.id, text: 'Done: T-1 and T-2 closed.' })).status).toBe(200);
    expect((await project()).comments[0]).toMatchObject({ reply: 'Done: T-1 and T-2 closed.', repliedBy: 'Beaverlogger', repliedAt: '2026-12-04T12:05:00.000Z' });
  });

  it('reviews a project: findings from its tasks, an order for the PC of its latest session, the answer kept out of the brief view, and suggestions asked of its agent', async () => {
    await messagesOn(true);
    await save({ title: 'Snow on the roofs', status: 'In progress' });
    await save({ title: 'Ice on the lake', status: 'blocked', note: 'Waiting on the shader' });
    clock = new Date('2026-12-09T12:00:00Z');
    await messagesOn(true);
    expect((await owner(askTaskReview, '/api/v1/tasks/review', { project: 'Nowhere', questions: [] })).status).toBe(409);
    expect((await owner(askTaskReview, '/api/v1/tasks/review', { project: 'Twisted Vanworld', questions: ['nope'] })).status).toBe(400);
    const asked = await owner(askTaskReview, '/api/v1/tasks/review', { project: 'twisted vanworld', questions: ['delays'], extra: 'Why is the lake stuck?' });
    expect(asked.status).toBe(201);
    const { review } = asked.body as { review: TaskReview };
    expect(review.findings.map((f) => f.id)).toEqual(['none-closed', 'stuck', 'blocked']);
    expect(review.questions.at(-1)).toBe('Why is the lake stuck?');
    expect(review.metrics).toMatchObject({ open: 2, doing: 1, blocked: 1, stuck: 1, done7: 0 });
    expect(review.facts).toContain('T-2 · Ice on the lake · Waiting on the shader');
    expect(review).toMatchObject({ machine: 'pc', agentId: SESSION, launch: { sentAt: null, status: null } });
    expect((await owner(askTaskReview, '/api/v1/tasks/review', { project: 'Twisted Vanworld', questions: [] })).status).toBe(409);

    // The PC's heartbeat gets the order once; the reviewer starts, gets its job and answers.
    expect(await beat()).toEqual([{ project: 'Twisted Vanworld', review: review.id, agentId: SESSION }]);
    expect(await beat()).toBeUndefined();
    await call(taskReviewLaunchAck, 'POST', '/api/v1/tasks/review-launch', { key, body: { project: 'Twisted Vanworld', review: review.id, machine: 'pc', status: 'started' } });
    const job = (await call(taskReviewJob, 'GET', `/api/v1/tasks/review-job?project=Twisted%20Vanworld&review=${review.id}`, { key })).body as TaskReviewJob;
    expect(job.prompt).toContain('You are reviewing the tasks of Twisted Vanworld');
    expect(job.prompt).toContain('Why is the lake stuck?');
    const answer = (body: Record<string, unknown>) => call(answerTaskReview, 'POST', '/api/v1/tasks/review-answer', { key, body: { project: 'Twisted Vanworld', review: review.id, ...body } });
    expect((await answer({ answer: { working: [] } })).status).toBe(400);
    const res = await answer({
      answer: {
        summary: 'The lake waits on a shader no task covers.',
        issues: [{ text: 'No task for the shader', severity: 'high' }],
        suggestions: [
          { text: 'Add a task for the ice shader', kind: 'task', tasks: ['T-2'], effort: 'small' },
          { text: 'Drop the old snow ideas', kind: 'nonsense' },
        ],
        answers: [{ question: 'Why is the lake stuck?', answer: 'The shader.' }],
      },
      cost: { usd: 0.2, seconds: 300 },
    });
    expect(res.status).toBe(200);
    expect((res.body as WriteResponse<TaskReview>).stored.answer!.suggestions[0]).toMatchObject({ kind: 'task', tasks: ['T-2'] });
    expect((res.body as WriteResponse<TaskReview>).stored.answer!.suggestions[1]!.kind).toBeUndefined();

    expect((await project(true)).reviews[0]).toMatchObject({ id: review.id, facts: '', answer: null, undecided: 2 });
    expect((await project()).reviews[0]!.answer!.summary).toBe('The lake waits on a shader no task covers.');

    // Do it: a comment on the project names the review; its answer says it's done.
    const act = (index: number, action: string) => owner(actOnTaskReviewSuggestion, '/api/v1/tasks/review-suggestion', { project: 'Twisted Vanworld', review: review.id, index, action });
    const done = (await act(0, 'do')).body as { project: TaskProject; delivery: string };
    expect(done.delivery).toBe('Sent to Beaverlogger on pc');
    const s = done.project.reviews[0]!.answer!.suggestions[0]!;
    expect(s.state).toBe('asked');
    const comment = done.project.comments.find((c) => c.id === s.commentId)!;
    expect(comment.review).toBe(review.id);
    expect(comment.text).toContain('Tasks: T-2');
    expect((await act(0, 'do')).status).toBe(409);
    await act(1, 'skip');
    expect((await project(true)).reviews[0]!.undecided).toBe(0);

    expect((await owner(cancelTaskReview, '/api/v1/tasks/review-cancel', { project: 'Twisted Vanworld', review: review.id })).status).toBe(200);
    expect((await project()).reviews).toEqual([]);
  });

  it('lists every open task for a related-work review, and links a relate suggestion at once', async () => {
    await messagesOn(true);
    for (const title of ['Road mesh', 'Road decals', 'Road collision']) await save({ title });
    const { review } = (await owner(askTaskReview, '/api/v1/tasks/review', { project: 'Twisted Vanworld', questions: ['related'] })).body as { review: TaskReview };
    expect(review.facts).toContain('Every open task, for finding related ones');
    expect(review.facts).toContain('T-3 · Road collision');
    await call(taskReviewLaunchAck, 'POST', '/api/v1/tasks/review-launch', { key, body: { project: 'Twisted Vanworld', review: review.id, machine: 'pc', status: 'started' } });
    await call(answerTaskReview, 'POST', '/api/v1/tasks/review-answer', {
      key,
      body: { project: 'Twisted Vanworld', review: review.id, answer: { summary: 'Road work.', suggestions: [{ text: 'Link the road tasks', kind: 'relate', tasks: ['T-1', 'T-2', 'T-3'] }] } },
    });
    const act = (action: string) => owner(actOnTaskReviewSuggestion, '/api/v1/tasks/review-suggestion', { project: 'Twisted Vanworld', review: review.id, index: 0, action });
    const linked = (await act('do')).body as { project: TaskProject; delivery: string };
    expect(linked.delivery).toBe('T-1 is related to T-2, T-3');
    expect(linked.project.reviews[0]!.answer!.suggestions[0]!.state).toBe('linked');
    expect(linked.project.comments).toEqual([]);
    expect((await item('Twisted Vanworld', 'T-3')).related).toEqual(['T-1']);
    expect((await act('do')).status).toBe(409);
  });

  it('fails a review its PC never starts', async () => {
    await messagesOn(true);
    await save({ title: 'Snow on the roofs' });
    const { review } = (await owner(askTaskReview, '/api/v1/tasks/review', { project: 'Twisted Vanworld', questions: [] })).body as { review: TaskReview };
    clock = new Date('2026-12-04T12:11:00Z');
    expect(await beat()).toBeUndefined();
    expect((await project()).reviews[0]).toMatchObject({ id: review.id, failed: expect.stringContaining("pc didn't start a reviewer in 10 minutes") });
    // Another can be asked now.
    expect((await owner(askTaskReview, '/api/v1/tasks/review', { project: 'Twisted Vanworld', questions: [] })).status).toBe(201);
  });
});

describe('task pictures', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)]);
  const upload = (path: string, bytes = PNG, contentType = 'image/png', owner = true) => {
    const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https', 'content-type': contentType });
    if (owner) {
      headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
      headers.set(OWNER_WRITE_HEADER, '1');
    } else headers.set('x-agent-manager-key', key);
    const req: Req = { method: 'POST', url: `https://manager.test${path}`, headers, body: '', raw: bytes };
    return guarded(addTaskMedia, () => {})(req, ctx);
  };

  it('keeps pictures the owner attaches, serves them to the owner and agents, keeps them on a save and drops them with the task', async () => {
    const media = new MemoryMediaStore();
    ctx = { ...ctx, media };
    const created = ((await save({ title: 'Listed on the Epic store' })).body as TaskWriteResponse).stored;

    clock = new Date('2026-12-04T12:05:00Z');
    const res = await upload('/api/v1/tasks/media?project=Twisted%20Vanworld&key=T-1&name=store.png');
    expect(res.status).toBe(201);
    const { task, stored } = res.body as TaskMediaResponse;
    expect(stored).toMatchObject({ contentType: 'image/png', kind: 'image', bytes: PNG.length, name: 'store.png' });
    expect(task.media).toEqual([stored]);
    expect(task.updatedAt).toBe('2026-12-04T12:05:00.000Z');
    expect(media.files.has(`${created.id}/${stored.id}`)).toBe(true);

    // Not in lists; on the task.
    expect((await list()).tasks[0]).not.toHaveProperty('media');
    expect((await list()).tasks[0]?.mediaCount).toBe(1);
    expect((await item('Twisted Vanworld', 'T-1')).media).toEqual([stored]);

    const served = await call(taskMedia, 'GET', `/api/v1/tasks/media?project=Twisted%20Vanworld&key=T-1&media=${stored.id}`, { key });
    expect(served.status).toBe(200);
    expect(served.bytes).toEqual(PNG);
    expect(served.headers?.['content-type']).toBe('image/png');
    expect((await call(taskMedia, 'GET', '/api/v1/tasks/media?project=Twisted%20Vanworld&key=T-1&media=nope', { owner: true })).status).toBe(404);

    // A later save keeps them.
    await save({ key: 'T-1', status: 'doing' });
    expect((await item('Twisted Vanworld', 'T-1')).media).toEqual([stored]);

    // Only the owner attaches, and only what looks like a picture or clip.
    expect((await upload('/api/v1/tasks/media?project=Twisted%20Vanworld&key=T-1', PNG, 'image/png', false)).status).toBe(401);
    expect((await upload('/api/v1/tasks/media?project=Twisted%20Vanworld&key=T-1', Buffer.from('hello'), 'text/plain')).status).toBe(415);
    expect((await upload('/api/v1/tasks/media?project=Twisted%20Vanworld&key=T-9')).status).toBe(404);

    await call(deleteTask, 'POST', '/api/v1/tasks/delete', { owner: true, body: { id: created.id } });
    expect(media.files.size).toBe(0);
  });

  it('moves a task to another project with its pictures, keeping its key when free, else the next T-<n>', async () => {
    const media = new MemoryMediaStore();
    ctx = { ...ctx, media };
    const move = (body: unknown, owner = true) => call(moveTask, 'POST', '/api/v1/tasks/move', owner ? { owner, body } : { key, body });
    const created = ((await save({ title: 'Wrong board', relate: [] })).body as TaskWriteResponse).stored;
    await save({ key: 'T-2', title: 'Its friend', relate: ['T-1'] });
    const { stored } = (await upload('/api/v1/tasks/media?project=Twisted%20Vanworld&key=T-1&name=shot.png')).body as TaskMediaResponse;
    await save({ project: 'Shroomancer', title: 'Already there' });

    expect((await move({ id: created.id, project: 'Shroomancer' }, false)).status).toBe(401);
    expect((await move({ id: created.id })).status).toBe(400);
    expect((await move({ id: 'f'.repeat(32), project: 'Shroomancer' })).status).toBe(404);

    clock = new Date('2026-12-04T13:00:00Z');
    const res = (await move({ id: created.id, project: 'Shroomancer' })).body as TaskMoveResponse;
    expect(res.rekeyed).toBe(true);
    expect(res.task).toMatchObject({ project: 'Shroomancer', key: 'T-2', title: 'Wrong board', related: [] });
    expect(res.task.history.at(-1)).toMatchObject({ by: 'owner', note: 'Moved from Twisted Vanworld (was T-1)' });
    expect(res.warnings.join()).toContain('T-2');
    expect(media.files.has(`${res.task.id}/${stored.id}`)).toBe(true);
    expect(media.files.has(`${created.id}/${stored.id}`)).toBe(false);
    expect((await item('Shroomancer', 'T-2')).media).toEqual([stored]);
    expect((await call(taskItem, 'GET', '/api/v1/tasks/item?project=Twisted%20Vanworld&key=T-1', { owner: true })).status).toBe(404);
    expect((await item('Twisted Vanworld', 'T-2')).related ?? []).toEqual([]);

    // Back again: T-2 is taken there, so it takes T-3; then to a project where T-3 is free, it keeps it.
    const back = (await move({ id: res.task.id, project: 'Twisted Vanworld' })).body as TaskMoveResponse;
    expect(back).toMatchObject({ rekeyed: true, task: { key: 'T-3' } });
    const kept = (await move({ id: back.task.id, project: 'Other' })).body as TaskMoveResponse;
    expect(kept).toMatchObject({ rekeyed: false, task: { project: 'Other', key: 'T-3' } });
  });
});

describe('related tasks', () => {
  it('links tasks both ways, unlinks them, and refuses keys that are no tasks', async () => {
    for (const title of ['Road mesh', 'Road decals', 'Road collision', 'Menu music']) await save({ title });
    const linked = (await save({ key: 'T-1', relate: ['T-2', 't-3', 'T-99'] })).body as TaskWriteResponse;
    expect(linked.stored.related).toEqual(['T-2', 'T-3']);
    expect(linked.warnings.join()).toContain('T-99');
    expect((await item('Twisted Vanworld', 'T-2')).related).toEqual(['T-1']);
    expect((await item('Twisted Vanworld', 'T-3')).related).toEqual(['T-1']);

    await save({ key: 'T-3', unrelate: ['T-1'] });
    expect((await item('Twisted Vanworld', 'T-1')).related).toEqual(['T-2']);
    expect((await item('Twisted Vanworld', 'T-3')).related).toBeUndefined();

    // A task's own key is never one of its relations.
    expect(((await save({ key: 'T-4', relate: ['T-4'] })).body as TaskWriteResponse).stored.related).toBeUndefined();
  });

  it('lets go of a deleted task', async () => {
    await save({ title: 'A' });
    await save({ title: 'B', relate: ['T-1'] });
    const b = await item('Twisted Vanworld', 'T-2');
    await call(deleteTask, 'POST', '/api/v1/tasks/delete', { owner: true, body: { id: b.id } });
    expect((await item('Twisted Vanworld', 'T-1')).related).toBeUndefined();
  });

  it('tells a session starting on a task its open related tasks, followed link by link', async () => {
    for (const title of ['Road mesh', 'Road decals', 'Road collision', 'Old road']) await save({ title });
    await save({ key: 'T-1', relate: ['T-2', 'T-4'] });
    await save({ key: 'T-2', relate: ['T-3'] });
    await save({ key: 'T-4', status: 'done' });
    const res = (await story('T-1: Road mesh')).body as { relatedNote?: string };
    expect(res.relatedNote).toContain('RELATED');
    expect(res.relatedNote).toContain('T-2');
    expect(res.relatedNote).toContain('T-3');
    expect(res.relatedNote).not.toContain('T-4');
  });

  it('relates tasks in an import, both ways, to ones later in the same import', async () => {
    const res = await call(importTasks, 'POST', '/api/v1/tasks/import', {
      key,
      body: { project: 'Twisted Vanworld', tasks: [{ key: 'R-1', title: 'One', relate: ['R-2'] }, { key: 'R-2', title: 'Two' }] },
    });
    expect((res.body as TaskImportResponse).created).toEqual(['R-1', 'R-2']);
    expect((await item('Twisted Vanworld', 'R-2')).related).toEqual(['R-1']);
  });
});

describe('look-alike tasks', () => {
  it('names open tasks that look like a new one, not ones it is already related to', async () => {
    await save({ title: 'Road decals flicker at night' });
    await save({ title: 'Road collision lets the van fall through' });
    await save({ title: 'Menu music loops too early' });
    const added = (await save({ title: 'Road decals stretch on slopes' })).body as TaskWriteResponse;
    expect(added.similar?.map((s) => s.key)).toEqual(expect.arrayContaining(['T-1']));
    expect(added.similar?.map((s) => s.key)).not.toContain('T-3');
    const linked = (await save({ title: 'Road decals fade on slopes', relate: ['T-1'] })).body as TaskWriteResponse;
    expect(linked.similar?.map((s) => s.key) ?? []).not.toContain('T-1');
    // A change to a task names none.
    expect(((await save({ key: 'T-1', note: 'x' })).body as TaskWriteResponse).similar).toBeUndefined();
  });
});

describe('rating a finished task', () => {
  it('keeps the score through later changes, takes it back, and turns away the rest', async () => {
    const save = async (body: Record<string, unknown>) => ((await call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body: { project: 'Rated', key: 'R-1', ...body } })).body as TaskWriteResponse).stored;
    const { id } = await save({ title: 'A level', status: 'doing' });
    const rate = (result: unknown, as: { owner?: boolean; key?: string } = { owner: true }) => call(rateTask, 'POST', '/api/v1/tasks/rate', { ...as, body: { id, result } });
    expect((await rate(4)).status).toBe(409);
    await save({ status: 'done' });
    for (const bad of [6, -1, 2.5, '4', undefined]) expect((await rate(bad)).status).toBe(400);
    expect((await rate(4, {})).status).toBeGreaterThanOrEqual(401);
    expect((await rate(0)).body).toMatchObject({ task: { rating: { result: 0 } } });
    expect(await save({ title: 'A better level' })).toMatchObject({ rating: { result: 0 } });
    expect((await rate('cant-tell')).body).toMatchObject({ task: { rating: { result: null } } });
    expect(((await rate(null)).body as { task: Task }).task.rating).toBeUndefined();
  });
});

describe('tasks that depend on others', () => {
  const VAN = 'Twisted Vanworld';
  const stored = async (body: Record<string, unknown>) => ((await save(body)).body as TaskWriteResponse).stored;

  it('keeps what a task depends on, on that task only, and takes it off', async () => {
    for (const title of ['Road mesh', 'Road decals', 'Road sounds']) await save({ title });
    const res = (await save({ key: 'T-3', depend: ['T-1', 't-2', 'T-99'] })).body as TaskWriteResponse;
    expect(res.stored.dependsOn).toEqual(['T-1', 'T-2']);
    expect(res.warnings.join()).toContain('T-99');
    expect((await item(VAN, 'T-1')).dependsOn).toBeUndefined();
    // Other changes keep it, and lists carry it.
    await save({ key: 'T-3', note: 'x' });
    expect((await list()).tasks.find((t) => t.key === 'T-3')!.dependsOn).toEqual(['T-1', 'T-2']);
    expect((await stored({ key: 'T-3', undepend: ['T-1'] })).dependsOn).toEqual(['T-2']);
    expect((await stored({ title: 'New one', depend: ['T-1'] })).dependsOn).toEqual(['T-1']);
  });

  it('refuses a circle, and a task depending on itself', async () => {
    await save({ title: 'A' });
    await save({ title: 'B', depend: ['T-1'] });
    await save({ title: 'C', depend: ['T-2'] });
    const res = await save({ key: 'T-1', depend: ['T-3'] });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('T-1 → T-3 → T-2 → T-1');
    expect((await save({ key: 'T-1', depend: ['T-1'] })).status).toBe(409);
    expect((await item(VAN, 'T-1')).dependsOn).toBeUndefined();
  });

  it('leaves a waiting task New when its story starts, until the other is done', async () => {
    await save({ title: 'Mesh' });
    await save({ title: 'Decals', depend: ['T-1'] });
    const note = ((await story('T-2: Decals')).body as { relatedNote?: string }).relatedNote;
    expect(note).toContain('DEPENDS');
    expect(note).toContain('T-1');
    expect((await item(VAN, 'T-2')).status).toBe('new');
    expect(((await save({ key: 'T-2', status: 'doing' })).body as TaskWriteResponse).warnings.join()).toContain('depends on T-1');
    await save({ key: 'T-2', status: 'new' });
    await save({ key: 'T-1', status: 'done' });
    await story('Something else');
    expect(((await story('T-2: Decals')).body as { relatedNote?: string }).relatedNote).toBeUndefined();
    expect((await item(VAN, 'T-2')).status).toBe('doing');
  });

  it('lets go of a task that is deleted or moved to another project', async () => {
    for (const title of ['A', 'B']) await save({ title });
    await save({ title: 'C', depend: ['T-1', 'T-2'] });
    await call(deleteTask, 'POST', '/api/v1/tasks/delete', { owner: true, body: { id: (await item(VAN, 'T-1')).id } });
    expect((await item(VAN, 'T-3')).dependsOn).toEqual(['T-2']);
    const moved = (await call(moveTask, 'POST', '/api/v1/tasks/move', { owner: true, body: { id: (await item(VAN, 'T-3')).id, project: 'Shroomancer' } })).body as TaskMoveResponse;
    expect(moved.task.dependsOn).toBeUndefined();
    expect(moved.warnings.join()).toContain('T-2');
  });

  it('takes dependencies in an import, on tasks later in it too, but no circle', async () => {
    const tasks = [{ key: 'R-1', title: 'One', depend: ['R-2'] }, { key: 'R-2', title: 'Two', depend: ['R-1'] }];
    const res = (await call(importTasks, 'POST', '/api/v1/tasks/import', { key, body: { project: VAN, tasks } })).body as TaskImportResponse;
    expect(res.created).toEqual(['R-1', 'R-2']);
    expect(res.warnings.join()).toContain('circle');
    expect((await item(VAN, 'R-1')).dependsOn).toEqual(['R-2']);
    expect((await item(VAN, 'R-2')).dependsOn).toBeUndefined();
  });
});

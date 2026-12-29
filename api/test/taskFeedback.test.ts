import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, taskFeedbackWhy, type CreateKeyResponse, type FeedbackCreateResponse, type TaskDetailResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { createFeedback } from '../src/handlers/feedback';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { saveTask, taskItem } from '../src/handlers/tasks';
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

async function ask(title: string, more: Record<string, unknown> = {}) {
  clock = new Date(clock.getTime() + 60_000);
  const res = await call(createFeedback, 'POST', '/api/v1/feedback', { key, body: { agentId: SESSION, title, ...more } });
  expect(res.status).toBeLessThan(300);
  return (res.body as FeedbackCreateResponse).stored;
}
const save = (body: Record<string, unknown>) => call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, project: PROJECT, ...body } });
const detail = async (taskKey: string, as: { owner?: boolean; key?: string } = { owner: true }) =>
  (await call(taskItem, 'GET', `/api/v1/tasks/item?project=${encodeURIComponent(PROJECT)}&key=${taskKey}`, as)).body as TaskDetailResponse;

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-28T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  const res = await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } });
  key = (res.body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaverlogger', project: PROJECT, state: 'idle' } });
});

describe("a task's feedback", () => {
  it('gives the requests that name it, hold it, were filed as it or are cited by it, newest first', async () => {
    const cited = await ask('Which clunk?');
    await save({ key: 'T-1', title: 'New clunk', body: `Asked before (Feedback ${cited.id})` });
    await save({ key: 'T-12', title: 'Another' });
    const named = await ask('T-1: does the clunk sound right?');
    const holds = await ask('Pick a pitch', { task: 'T-1' });
    const filed = await ask('A louder clunk');
    await ctx.store.putFeedback({ ...filed, status: 'filed', tasks: [{ project: 'twisted vanworld', key: 'T-1', title: 'New clunk', at: filed.createdAt }] });
    await ask('T-12: and this one?');
    await ask('Nothing to do with it');

    const got = (await detail('T-1')).feedback!;
    expect(got.map((g) => [g.feedback.id, g.why])).toEqual([
      [filed.id, 'filed'],
      [holds.id, 'waiting'],
      [named.id, 'named'],
      [cited.id, 'cited'],
    ]);
  });

  it('is left out when there is none, and for agents', async () => {
    await save({ key: 'T-2', title: 'Quiet' });
    expect((await detail('T-2')).feedback).toBeUndefined();
    await ask('T-2: ok?');
    expect((await detail('T-2')).feedback).toHaveLength(1);
    expect((await detail('T-2', { key })).feedback).toBeUndefined();
  });

  it('still opens the task when the feedback cannot be read', async () => {
    await save({ key: 'T-3', title: 'Sturdy' });
    ctx.store.listFeedbackAbout = async () => {
      throw new Error('down');
    };
    expect((await detail('T-3')).task.key).toBe('T-3');
  });

  it('matches the whole key, in the same project', () => {
    const f = { id: 'x', project: PROJECT, title: '', body: null as string | null };
    const why = (title: string, project = PROJECT) => taskFeedbackWhy({ ...f, title, project }, { project: PROJECT, key: 'T-1' });
    expect(why('Look at t-1.')).toBe('named');
    expect(why('T-12: hm')).toBeNull();
    expect(why('PT-1: hm')).toBeNull();
    expect(why('T-1: hm', 'Other')).toBeNull();
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type AgentDetailResponse, type CreateKeyResponse, type InboxResponse, type LiveResponse, type SendMessageResponse, type TaskCommentResponse, type TaskProjectCommentResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { liveOf, reportLive } from '../src/handlers/live';
import { commentOnLoop, listLoops, replyLoopComment, startLoopRun } from '../src/handlers/loops';
import { ackMessage, inbox, sendMessage } from '../src/handlers/messages';
import { agent } from '../src/handlers/read';
import { commentOnProject, replyOnProject } from '../src/handlers/taskProjects';
import { commentOnTask, saveTask } from '../src/handlers/tasks';
import { MemoryMediaStore } from '../src/store/media';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';
const PROJECT = 'Twisted Vanworld';
let clock: Date;
let ctx: Ctx;
let key: string;

async function call<T>(handler: Handler, method: string, path: string, opts: { body?: unknown; key?: string; owner?: boolean } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    if (method === 'POST') headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  const res = await guarded(handler, () => {})(req, ctx);
  return { status: res.status, body: res.body as T };
}
const live = async (id: string) => (await call<LiveResponse>(liveOf, 'GET', `/api/v1/messages/live?id=${id}`, { owner: true })).body;
const tell = async (id: string, more: Record<string, unknown> = {}) =>
  (await call<{ ok: boolean }>(reportLive, 'POST', '/api/v1/messages/live', { key, body: { id, machine: 'pc', text: 'On it', doing: 'Editing app.ts', steps: [{ n: 0, kind: 'tool', title: 'Editing app.ts', detail: '', brief: true }], ...more } })).body.ok;
const deliver = (id: string, status = 'delivered') => call(ackMessage, 'POST', '/api/v1/inbox/ack', { key, body: { id, machine: 'pc', status, ...(status === 'failed' ? { reason: 'Window closed' } : {}) } });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-15T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER }, media: new MemoryMediaStore() };
  key = (await call<CreateKeyResponse>(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body.secret;
  await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaver', project: PROJECT, state: 'working', story: 'T-1: UI' } });
  await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: true } } });
  await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, title: 'Inventory UI', status: 'doing' } });
});

describe('live replies', () => {
  it('shows what the session does with a comment on a task until it answers, with the tags in the answer', async () => {
    const { comment } = (await call<TaskCommentResponse>(commentOnTask, 'POST', '/api/v1/tasks/comment', { owner: true, body: { project: PROJECT, key: 'T-1', text: 'Blue?' } })).body;
    const id = comment.messageId!;
    const [m] = (await call<InboxResponse>(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body.messages;
    expect(m).toMatchObject({ id, live: true });
    expect(m!.text).toContain('[[task:T-12]]');
    await deliver(id);
    expect(await live(id)).toMatchObject({ live: true, read: false });
    expect(await tell(id)).toBe(true);
    expect(await live(id)).toMatchObject({ live: true, read: true, text: 'On it', doing: 'Editing app.ts', steps: [{ brief: true, result: null }] });

    const answer = (await call<TaskCommentResponse>(commentOnTask, 'POST', '/api/v1/tasks/comment', { key, body: { agentId: SESSION, project: PROJECT, key: 'T-1', text: 'Done in [[task:T-1]], not [[task:T-99]]' } })).body;
    expect(answer.comment.refs).toMatchObject([{ kind: 'task', id: 'T-1', detail: 'Inventory UI' }]);
    expect(await live(id)).toMatchObject({ live: false, text: '' });
    expect(await tell(id)).toBe(false);
  });

  it('does the same for a comment on a loop and on a project', async () => {
    await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Dev', every: '1h', cadenceSeconds: 3600 } });
    const loop = (await call<{ loops: { id: string }[] }>(listLoops, 'GET', '/api/v1/loops', { owner: true })).body.loops[0]!;
    const onLoop = (await call<{ comment: { id: string; messageId: string } }>(commentOnLoop, 'POST', '/api/v1/loops/comment', { owner: true, body: { id: loop.id, text: 'How is it?' } })).body.comment;
    expect(await tell(onLoop.messageId)).toBe(true);
    const replied = await call<{ stored: { comments: { refs?: unknown[] }[] } }>(replyLoopComment, 'POST', '/api/v1/loops/reply', { key, body: { agentId: SESSION, loop: loop.id, comment: onLoop.id, text: 'See [[task:T-1]]' } });
    expect(replied.body.stored.comments[0]!.refs).toHaveLength(1);
    expect((await live(onLoop.messageId)).live).toBe(false);

    const onProject = (await call<TaskProjectCommentResponse>(commentOnProject, 'POST', '/api/v1/tasks/project-comment', { owner: true, body: { project: PROJECT, text: 'Where are we?' } })).body.comment;
    expect(await tell(onProject.messageId!)).toBe(true);
    await call(replyOnProject, 'POST', '/api/v1/tasks/project-reply', { key, body: { agentId: SESSION, comment: onProject.id, text: 'Nearly there' } });
    expect((await live(onProject.messageId!)).live).toBe(false);
  });

  it('keeps what a session said to a message from its page', async () => {
    const { message } = (await call<SendMessageResponse>(sendMessage, 'POST', '/api/v1/messages', { owner: true, body: { agentId: SESSION, text: 'What now?' } })).body;
    await deliver(message.id);
    await tell(message.id);
    expect(await tell(message.id, { text: 'Working on [[task:T-1]]', done: true })).toBe(false);
    const { messages } = (await call<AgentDetailResponse>(agent, 'GET', `/api/v1/agent?id=${encodeURIComponent(SESSION)}`, { owner: true })).body;
    expect(messages![0]).toMatchObject({ live: false, answer: 'Working on [[task:T-1]]', answerRefs: [{ id: 'T-1' }] });
  });

  it('says why a message never got there, stops after a while, and turns others away', async () => {
    const { message } = (await call<SendMessageResponse>(sendMessage, 'POST', '/api/v1/messages', { owner: true, body: { agentId: SESSION, text: 'Hi' } })).body;
    expect((await call(liveOf, 'GET', `/api/v1/messages/live?id=${message.id}`)).status).toBe(401);
    expect((await call(reportLive, 'POST', '/api/v1/messages/live', { owner: true, body: { id: message.id, machine: 'pc' } })).status).toBe(401);
    expect((await call(reportLive, 'POST', '/api/v1/messages/live', { key, body: { id: 'nope', machine: 'pc' } })).status).toBe(404);
    const second = (await call<SendMessageResponse>(sendMessage, 'POST', '/api/v1/messages', { owner: true, body: { agentId: SESSION, text: 'Hi again' } })).body.message;
    await deliver(second.id, 'failed');
    expect(await live(second.id)).toMatchObject({ live: false, failed: 'Window closed' });
    await deliver(message.id);
    await tell(message.id);
    expect((await live(message.id)).live).toBe(true);
    clock = new Date(clock.getTime() + 31 * 60_000);
    expect((await live(message.id)).live).toBe(false);
  });
});

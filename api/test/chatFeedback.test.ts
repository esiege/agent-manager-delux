import { beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  feedbackStatusLabel,
  type ChatAskResponse,
  type ChatFeedbackResponse,
  type ChatJob,
  type ChatResponse,
  type ChatUnreadResponse,
  type CreateKeyResponse,
  type Feedback,
  type FeedbackMedia,
  type InboxResponse,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { askChat, chatFeedback, chatJob, chatMedia, deleteChat, listChats, unreadChats } from '../src/handlers/chat';
import { addFeedbackMedia, createFeedback, respondFeedback } from '../src/handlers/feedback';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { inbox } from '../src/handlers/messages';
import { saveTask } from '../src/handlers/tasks';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryMediaStore } from '../src/store/media';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';
const PROJECT = 'Twisted Vanworld';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('picture bytes')]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom clip bytes')]);

let clock: Date;
let ctx: Ctx;
let key: string;

function call(handler: Handler, method: string, path: string, opts: { body?: unknown; key?: string; owner?: boolean; raw?: Buffer; type?: string } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.type) headers.set('content-type', opts.type);
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    if (method === 'POST') headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body), ...(opts.raw ? { raw: opts.raw } : {}) };
  return guarded(handler, () => {})(req, ctx);
}

const project = encodeURIComponent(PROJECT);
const create = async (body: Record<string, unknown> = {}) =>
  ((await call(createFeedback, 'POST', '/api/v1/feedback', { key, body: { agentId: SESSION, title: 'New Clunk: Beaverlogger', body: 'It **chews** logs.', ...body } })).body as { stored: Feedback }).stored;
const attach = async (id: string, name: string, type: string, raw: Buffer) =>
  ((await call(addFeedbackMedia, 'POST', `/api/v1/feedback/media?id=${id}&name=${name}`, { key, raw, type })).body as { stored: FeedbackMedia }).stored;
const move = (id: string) => call(chatFeedback, 'POST', '/api/v1/chat/feedback', { owner: true, body: { id } });
const chats = async () => ((await call(listChats, 'GET', `/api/v1/chat?project=${project}`, { owner: true })).body as ChatResponse).threads;
const messages = async () => ((await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc', chat: true } })).body as InboxResponse).messages;

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-15T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER }, media: new MemoryMediaStore() };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } })).body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaver', project: PROJECT, state: 'working' } });
  await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: true } } });
});

describe('Chat about it', () => {
  it('drops the request into a new chat with its files, asks nothing, and closes it on the Feedback tab', async () => {
    const f = await create({ questions: [{ prompt: 'Which one?', options: [{ label: 'Big teeth', media: 'a.png' }, 'Small teeth'], recommended: 'Big teeth' }] });
    const png = await attach(f.id, 'a.png', 'image/png', PNG);
    await attach(f.id, 'walk.mp4', 'video/mp4', MP4);

    const res = await move(f.id);
    expect(res.status).toBe(201);
    const { thread, feedback } = res.body as ChatFeedbackResponse;
    expect(thread).toMatchObject({ title: 'New Clunk: Beaverlogger', pending: null, failed: null });
    expect(thread.messages).toHaveLength(1);
    const [m] = thread.messages;
    expect(m).toMatchObject({ role: 'agent', text: '### New Clunk: Beaverlogger\n\nIt **chews** logs.', feedback: { id: f.id, agentName: 'Beaver' }, captions: { 'a.png': 'Big teeth' } });
    expect(m!.text).not.toContain('Which one?');
    expect(m!.media!.map((x) => x.kind)).toEqual(['image', 'video']);
    // Copies, under the chat: they outlive the request.
    expect(m!.media![0]!.id).not.toBe(png.id);
    const clip = await call(chatMedia, 'GET', `/api/v1/chat/media?project=${project}&media=${m!.media![1]!.id}`, { owner: true });
    expect(Buffer.compare(clip.bytes!, MP4)).toBe(0);

    expect(await messages()).toEqual([]);
    expect(((await call(unreadChats, 'GET', '/api/v1/chat/unread', { owner: true })).body as ChatUnreadResponse).projects[PROJECT]).toBeUndefined();
    expect(feedback).toMatchObject({ status: 'closed', response: null, chat: { project: PROJECT, thread: thread.id, moved: true } });
    expect(feedbackStatusLabel(feedback)).toBe('Moved to chat');
    expect((await move(f.id)).status).toBe(409);
  });

  it('gives the first question the request, what it asked and its pictures', async () => {
    const f = await create({ questions: [{ prompt: 'Which one?', options: ['Big teeth', 'Small teeth'], recommended: 'Big teeth' }] });
    await attach(f.id, 'a.png', 'image/png', PNG);
    await attach(f.id, 'walk.mp4', 'video/mp4', MP4);
    const { thread } = (await move(f.id)).body as ChatFeedbackResponse;
    const asked = await call(askChat, 'POST', '/api/v1/chat', { owner: true, body: { project: PROJECT, thread: thread.id, text: 'Why teeth?' } });
    expect((asked.body as ChatAskResponse).thread.messages.map((m) => m.role)).toEqual(['agent', 'user']);
    expect(await messages()).toHaveLength(1);

    const job = (await call(chatJob, 'GET', `/api/v1/chat/job?project=${project}&thread=${thread.id}&machine=pc`, { key })).body as ChatJob;
    expect(job.prompt).toContain('It **chews** logs.');
    expect(job.prompt).toContain('- Which one? Choices: Big teeth [recommended by the agent]; Small teeth');
    expect(job.prompt).toContain('walk.mp4 (video)');
    expect(job.prompt).not.toContain('The person sent');
    expect(job.prompt).toContain("## The person's question\nWhy teeth?");
    expect(job.pictures).toEqual([expect.objectContaining({ id: thread.messages[0]!.media![0]!.id, about: 'on the feedback request' })]);
    expect((await call(chatMedia, 'GET', `/api/v1${job.pictures![0]!.path}`, { key })).status).toBe(200);
  });

  it('keeps a request that work waits on open', async () => {
    await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, title: 'Teeth', key: 'T-1', status: 'doing' } });
    const f = await create({ task: 'T-1' });
    expect(f.holds).toMatchObject({ key: 'T-1' });
    const first = (await move(f.id)).body as ChatFeedbackResponse;
    expect(first.feedback).toMatchObject({ status: 'open', chat: { moved: false } });
    // Again: the same chat.
    const again = (await move(f.id)).body as ChatFeedbackResponse;
    expect(again.thread.id).toBe(first.thread.id);
    expect(await chats()).toHaveLength(1);
  });

  it('goes back to its chat after Undo, and makes a new one when that was deleted', async () => {
    const f = await create();
    const { thread } = (await move(f.id)).body as ChatFeedbackResponse;
    const undo = async () => ((await call(respondFeedback, 'POST', '/api/v1/feedback/respond', { owner: true, body: { id: f.id, action: 'reopen' } })).body as { feedback: Feedback }).feedback;
    expect(await undo()).toMatchObject({ status: 'open', chat: { moved: false } });
    expect(((await move(f.id)).body as ChatFeedbackResponse).thread.id).toBe(thread.id);
    await undo();
    await call(deleteChat, 'POST', '/api/v1/chat/delete', { owner: true, body: { project: PROJECT, thread: thread.id } });
    expect(((await move(f.id)).body as ChatFeedbackResponse).thread.id).not.toBe(thread.id);
  });

  it('is the owner’s, and needs a request', async () => {
    const f = await create();
    expect((await call(chatFeedback, 'POST', '/api/v1/chat/feedback', { key, body: { id: f.id } })).status).toBeGreaterThanOrEqual(401);
    expect((await move('nope')).status).toBe(404);
  });
});

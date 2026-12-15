import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type ChatAskResponse, type ChatJob, type ChatResponse, type CreateKeyResponse, type InboxResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { answerChat, answerCloud, askChat, chatCloud, chatJob, deleteChat, listChats, setChatKey } from '../src/handlers/chat';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { ackMessage, inbox } from '../src/handlers/messages';
import { saveTask } from '../src/handlers/tasks';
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

const ask = (body: Record<string, unknown>) => call(askChat, 'POST', '/api/v1/chat', { owner: true, body: { project: PROJECT, ...body } });
const chats = async () => (await call(listChats, 'GET', `/api/v1/chat?project=${encodeURIComponent(PROJECT)}`, { owner: true })).body as ChatResponse;
const collect = async (chat: boolean) => ((await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc', ...(chat ? { chat: true } : {}) } })).body as InboxResponse).messages;
const messagesOn = () =>
  call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: true } } });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-15T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } })).body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', {
    key,
    body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaverlogger', project: PROJECT, state: 'working', story: 'T-1: UI story' },
  });
  await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, title: 'Inventory UI', status: 'doing' } });
});

describe('chat', () => {
  it('needs a PC that takes messages', async () => {
    expect((await ask({ text: 'Where is the UI story at?' })).status).toBe(409);
  });

  it('sends a question to the PC, which answers with tags the manager knows', async () => {
    await messagesOn();
    const asked = await ask({ text: 'Where is the UI story at?' });
    expect(asked.status).toBe(201);
    const { thread } = asked.body as ChatAskResponse;
    expect(thread).toMatchObject({ title: 'Where is the UI story at?', pending: { machine: 'pc', agentId: SESSION, startedAt: null } });
    expect((await ask({ thread: thread.id, text: 'And?' })).status).toBe(409);

    // An older agentctl never sees it; one that answers chats does, and starts a session.
    expect(await collect(false)).toEqual([]);
    const [m] = await collect(true);
    expect(m!.chat).toEqual({ project: PROJECT, thread: thread.id, question: thread.pending!.question });
    await call(ackMessage, 'POST', '/api/v1/inbox/ack', { key, body: { id: m!.id, machine: 'pc', status: 'delivered' } });
    expect((await chats()).threads[0]!.pending!.startedAt).toBe(clock.toISOString());

    const job = (await call(chatJob, 'GET', `/api/v1/chat/job?project=${encodeURIComponent(PROJECT)}&thread=${thread.id}&machine=pc`, { key })).body as ChatJob;
    expect(job.resume).toBeNull();
    expect(job.prompt).toContain('[[task:T-1]] Inventory UI');
    expect(job.prompt).toContain(`[[agent:${SESSION}]] "Beaverlogger" on pc: working`);
    expect(job.prompt).toContain("## The person's question\nWhere is the UI story at?");

    const answered = await call(answerChat, 'POST', '/api/v1/chat/answer', {
      key,
      body: { project: PROJECT, thread: thread.id, question: thread.pending!.question, machine: 'pc', text: `[[task:T-1]] is in progress with [[agent:${SESSION}]]; [[task:T-99]] isn't real.`, sessionId: 'abcd1234-ef', seconds: 40 },
    });
    expect(answered.status).toBe(200);
    const after = (await chats()).threads[0]!;
    expect(after.pending).toBeNull();
    expect(after.messages[1]!.refs).toEqual([
      { kind: 'task', id: 'T-1', label: 'T-1', status: 'In progress', detail: 'Inventory UI' },
      { kind: 'agent', id: SESSION, label: 'Beaverlogger', status: 'working', detail: 'T-1: UI story' },
    ]);
    expect(after).toMatchObject({ sessionId: 'abcd1234-ef', machine: 'pc' });

    // A follow-up on the same PC resumes that session, with only the state and the question.
    const again = (await ask({ thread: thread.id, text: 'Who is on it?' })).body as ChatAskResponse;
    const next = (await call(chatJob, 'GET', `/api/v1/chat/job?project=${encodeURIComponent(PROJECT)}&thread=${thread.id}&machine=pc`, { key })).body as ChatJob;
    expect(next.resume).toBe('abcd1234-ef');
    expect(next.prompt).not.toContain('## Rules');
    expect(next.prompt).toContain("## The person's next question\nWho is on it?");
    expect(again.thread.messages).toHaveLength(3);

    expect((await call(deleteChat, 'POST', '/api/v1/chat/delete', { owner: true, body: { project: PROJECT, thread: thread.id } })).status).toBe(200);
    expect((await chats()).threads).toEqual([]);
  });

  it('fails a question no PC picks up in time', async () => {
    await messagesOn();
    await ask({ text: 'Anyone there?' });
    clock = new Date(clock.getTime() + 6 * 60_000);
    const [t] = (await chats()).threads;
    expect(t!.pending).toBeNull();
    expect(t!.failed).toContain("didn't pick the question up");
  });

  describe('in the cloud', () => {
    const KEY = 'sk-ant-api03-' + 'x'.repeat(40) + 'WXYZ';
    let prompts: string[];
    const realAsk = chatCloud.ask;
    beforeEach(() => {
      prompts = [];
      chatCloud.ask = async (_key, prompt) => {
        prompts.push(prompt);
        return { text: `[[task:T-1]] is in progress with [[agent:${SESSION}]].`, failed: null };
      };
    });
    afterEach(() => {
      chatCloud.ask = realAsk;
    });
    const setKey = (k: string) => call(setChatKey, 'POST', '/api/v1/chat/key', { owner: true, body: { key: k } });
    const cloud = (thread: string) => call(answerCloud, 'POST', '/api/v1/chat/cloud', { owner: true, body: { project: PROJECT, thread } });

    it('needs a key, which is kept but never sent back', async () => {
      expect((await ask({ text: 'Hi?', where: 'cloud' })).status).toBe(409);
      expect((await setKey('not a key')).status).toBe(400);
      expect((await setKey(KEY)).status).toBe(200);
      const list = await chats();
      expect(list.cloud).toEqual({ ready: true, hint: 'WXYZ', from: 'tab' });
      expect(JSON.stringify(list)).not.toContain(KEY);
      await setKey('');
      expect((await chats()).cloud).toEqual({ ready: false, hint: null, from: null });
      ctx.env.ANTHROPIC_API_KEY = KEY;
      expect((await chats()).cloud).toMatchObject({ ready: true, from: 'site' });
    });

    it('answers in the cloud when no PC can, with tags, and not on a PC only', async () => {
      await setKey(KEY);
      expect((await ask({ text: 'Where is the UI story at?', where: 'pc' })).status).toBe(409);
      const asked = await ask({ text: 'Where is the UI story at?' });
      expect(asked.status).toBe(201);
      const res = asked.body as ChatAskResponse;
      expect(res.cloud).toBe(true);
      expect(res.thread.pending).toMatchObject({ cloud: true, machine: 'cloud', startedAt: null });
      expect(await collect(true)).toEqual([]);

      expect((await cloud(res.thread.id)).status).toBe(200);
      expect(prompts[0]).toContain('You run in the cloud');
      expect(prompts[0]).toContain('[[task:T-1]] Inventory UI');
      expect(prompts[0]).not.toContain('Read, Grep, Glob');
      const t = (await chats()).threads[0]!;
      expect(t.pending).toBeNull();
      expect(t.messages[1]).toMatchObject({ role: 'agent', machine: 'cloud' });
      expect(t.messages[1]!.refs!.map((r) => r.kind)).toEqual(['task', 'agent']);
      expect((await cloud(res.thread.id)).status).toBe(409);
    });

    it('goes to the PC first when one can answer, unless the cloud is picked', async () => {
      await setKey(KEY);
      await messagesOn();
      expect(((await ask({ text: 'Hi?' })).body as ChatAskResponse).thread.pending).toMatchObject({ machine: 'pc' });
      const picked = (await ask({ text: 'Hi again?', where: 'cloud' })).body as ChatAskResponse;
      expect(picked.cloud).toBe(true);
    });

    it('shows why the cloud failed, and fails a question nobody had answered', async () => {
      await setKey(KEY);
      chatCloud.ask = async () => ({ text: null, failed: 'The cloud answered 529: overloaded' });
      const first = (await ask({ text: 'One?' })).body as ChatAskResponse;
      await cloud(first.thread.id);
      expect((await chats()).threads[0]!.failed).toContain('529');
      const second = (await ask({ text: 'Two?' })).body as ChatAskResponse;
      clock = new Date(clock.getTime() + 4 * 60_000);
      expect((await chats()).threads.find((t) => t.id === second.thread.id)!.failed).toContain('no answer');
    });
  });
});

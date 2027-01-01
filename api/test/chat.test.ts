import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type ChatAskResponse, type ChatChange, type ChatStopResponse, type ChatTaskChange, type ChatJob, type ChatThread, type ChatResponse, type CreateKeyResponse, type InboxResponse, type ChatChangeResponse, type ChatMediaResponse, type ChatPartialResponse, type ChatUnreadResponse, type FeedbackMedia, type TaskMediaResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { actOnChatChange, addChatMedia, answerChat, answerCloud, askChat, chatCloud, chatJob, chatMedia, chatPartial, chatPartialText, chatText, deleteChat, editChat, listChats, nameChat, seenChat, sendQueuedChat, setChatKey, setChatSettings, stopChat, unqueueChat, unreadChats } from '../src/handlers/chat';
import { startLoopRun, updateLoop } from '../src/handlers/loops';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { ackMessage, inbox } from '../src/handlers/messages';
import { addTaskMedia, projectTasks, saveTask } from '../src/handlers/tasks';
import { MemoryMediaStore } from '../src/store/media';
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

const projectTasksOf = async () => {
  const list = await projectTasks(ctx, PROJECT);
  return Promise.all(list.map(async (t) => (await ctx.store.getTask(t.id))!));
};
const ask = (body: Record<string, unknown>) => call(askChat, 'POST', '/api/v1/chat', { owner: true, body: { project: PROJECT, ...body } });
const chats = async () => (await call(listChats, 'GET', `/api/v1/chat?project=${encodeURIComponent(PROJECT)}`, { owner: true })).body as ChatResponse;
const collect = async (chat: boolean) => ((await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc', ...(chat ? { chat: true } : {}) } })).body as InboxResponse).messages;
const messagesOn = () =>
  call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: true } } });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-15T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER }, media: new MemoryMediaStore() };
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

    // An older agentctl never sees it; one that answers chats does, and starts a session.
    expect(await collect(false)).toEqual([]);
    const [m] = await collect(true);
    expect(m!.chat).toEqual({ project: PROJECT, thread: thread.id, question: thread.pending!.question });
    await call(ackMessage, 'POST', '/api/v1/inbox/ack', { key, body: { id: m!.id, machine: 'pc', status: 'delivered' } });
    expect((await chats()).threads[0]!.pending!.startedAt).toBe(clock.toISOString());

    const job = (await call(chatJob, 'GET', `/api/v1/chat/job?project=${encodeURIComponent(PROJECT)}&thread=${thread.id}&machine=pc`, { key })).body as ChatJob;
    expect(job.resume).toBeNull();
    expect(job.prompt).toContain('say to press Start task');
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
    expect(next.prompt).toContain('say to press Start task');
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

  describe('long messages', () => {
    const transcript = (chars: number) => `${'word '.repeat(chars / 5 - 2)}THE END`;
    const jobOf = async (t: ChatThread, more = '') =>
      (await call(chatJob, 'GET', `/api/v1/chat/job?project=${encodeURIComponent(PROJECT)}&thread=${t.id}&machine=pc${more}`, { key })).body as ChatJob;
    const textOf = (id: string) => call(chatText, 'GET', `/api/v1/chat/text?${new URLSearchParams({ project: PROJECT, id })}`, { owner: true });
    beforeEach(() => messagesOn());

    it('keeps the start in the thread, and gives the session all of it', async () => {
      const long = transcript(200_000);
      const { thread } = (await ask({ text: long })).body as ChatAskResponse;
      const m = thread.messages[0]!;
      expect(m.text.length).toBeLessThan(2000);
      expect(m.long!.chars).toBe(long.length);
      expect((await textOf(m.long!.id)).body).toEqual({ text: long });
      expect((await jobOf(thread, '&files=1')).prompt).toContain(long);
      await call(deleteChat, 'POST', '/api/v1/chat/delete', { owner: true, body: { project: PROJECT, thread: thread.id } });
      expect((await textOf(m.long!.id)).status).toBe(404);
    });

    it('gives a very long one as a file, or in the prompt to an agentctl that saves none', async () => {
      const long = transcript(1_500_000);
      const { thread } = (await ask({ text: long })).body as ChatAskResponse;
      const job = await jobOf(thread, '&files=1');
      expect(job.texts).toHaveLength(1);
      expect(job.prompt).toContain(job.texts![0]!.name);
      expect(job.prompt).not.toContain('THE END');
      const old = await jobOf(thread);
      expect(old.texts).toBeUndefined();
      expect(old.prompt).toContain(long);
    });

    it('cuts nothing from the queue: joined when it goes out, whole when it comes back', async () => {
      const { thread: t } = (await ask({ text: 'One?' })).body as ChatAskResponse;
      const [a, b] = [`A ${transcript(50_000)}`, `B ${transcript(60_000)}`];
      await ask({ thread: t.id, text: a });
      await ask({ thread: t.id, text: b });
      await call(answerChat, 'POST', '/api/v1/chat/answer', { key, body: { project: PROJECT, thread: t.id, question: t.pending!.question, machine: 'pc', text: 'Yes.' } });
      const next = (await chats()).threads[0]!;
      expect((await textOf(next.messages.at(-1)!.long!.id)).body).toEqual({ text: `${a}\n\n${b}` });

      await ask({ thread: t.id, text: a });
      const back = (await call(stopChat, 'POST', '/api/v1/chat/stop', { owner: true, body: { project: PROJECT, thread: t.id } })).body as ChatStopResponse;
      expect(back.queued).toEqual([a]);
    });

    it('refuses one past the limit, rather than cutting it', async () => {
      expect((await ask({ text: 'x'.repeat(2_000_001) })).status).toBe(400);
    });
  });

  describe('queue, stop and edit', () => {
    const answer = (thread: string, question: string, text: string) =>
      call(answerChat, 'POST', '/api/v1/chat/answer', { key, body: { project: PROJECT, thread, question, machine: 'pc', text, sessionId: 'abcd1234-ef' } });
    const first = async () => {
      await messagesOn();
      return ((await ask({ text: 'One?' })).body as ChatAskResponse).thread;
    };

    it('queues what is sent while it thinks, and sends it all as the next question', async () => {
      const t = await first();
      const q1 = await ask({ thread: t.id, text: 'Two?' });
      expect(q1.status).toBe(201);
      expect((q1.body as ChatAskResponse).queued).toBe(true);
      const t3 = ((await ask({ thread: t.id, text: 'Three?' })).body as ChatAskResponse).thread;
      expect(t3.queue!.map((q) => q.text)).toEqual(['Two?', 'Three?']);
      const t2 = ((await call(unqueueChat, 'POST', '/api/v1/chat/unqueue', { owner: true, body: { project: PROJECT, thread: t.id, id: t3.queue![1]!.id } })).body as { thread: ChatThread }).thread;
      expect(t2.queue!.map((q) => q.text)).toEqual(['Two?']);
      await ask({ thread: t.id, text: 'Four?' });

      const after = ((await answer(t.id, t.pending!.question, 'One.')).body as { thread: ChatThread }).thread;
      expect(after.messages.map((m) => m.text)).toEqual(['One?', 'One.', 'Two?\n\nFour?']);
      expect(after.queue).toEqual([]);
      expect(after.pending).toMatchObject({ question: after.messages[2]!.id, machine: 'pc' });
      // Its own inbox message goes out, and the PC session resumes.
      const [, next] = await collect(true);
      expect(next!.chat!.question).toBe(after.messages[2]!.id);
      const job = (await call(chatJob, 'GET', `/api/v1/chat/job?project=${encodeURIComponent(PROJECT)}&thread=${t.id}&machine=pc`, { key })).body as ChatJob;
      expect(job.resume).toBe('abcd1234-ef');
      expect(job.prompt).toContain("## The person's next question\nTwo?\n\nFour?");
    });

    const queued = (handler: Handler, thread: string, id: string) => call(handler, 'POST', '/api/v1/chat/queued', { owner: true, body: { project: PROJECT, thread, id } });

    it('keeps a message out of the queue when it is taken out while the answer is being saved', async () => {
      const t = await first();
      const q = ((await ask({ thread: t.id, text: 'Two?' })).body as ChatAskResponse).thread.queue![0]!;
      // The answer has read the chat, and is still being put together when the person takes the message out.
      const read = ctx.store.getChatSettings.bind(ctx.store);
      let out = 0;
      ctx.store.getChatSettings = async () => {
        if (!out) out = (await queued(unqueueChat, t.id, q.id)).status;
        return read();
      };
      const after = ((await answer(t.id, t.pending!.question, 'One.')).body as { thread: ChatThread }).thread;
      expect(out).toBe(200);
      expect(after.messages.map((m) => m.text)).toEqual(['One?', 'One.']);
      expect(after).toMatchObject({ pending: null, queue: [] });
      expect((await queued(unqueueChat, t.id, q.id)).status).toBe(409);
    });

    it('sends the queue once when the chat changes just before the save', async () => {
      const t = await first();
      const two = ((await ask({ thread: t.id, text: 'Two?' })).body as ChatAskResponse).thread.queue![0]!;
      await ask({ thread: t.id, text: 'Three?' });
      const update = ctx.store.updateTaskProject.bind(ctx.store);
      ctx.store.updateTaskProject = async (id, change) => {
        ctx.store.updateTaskProject = update;
        await queued(unqueueChat, t.id, two.id);
        return update(id, change);
      };
      const after = ((await answer(t.id, t.pending!.question, 'One.')).body as { thread: ChatThread }).thread;
      expect(after.messages.map((m) => m.text)).toEqual(['One?', 'One.', 'Three?']);
      expect((await collect(true)).filter((m) => m.chat!.question === after.messages[2]!.id)).toHaveLength(1);
    });

    it('sends a queued message now: it joins the question waiting, and the rest stay queued', async () => {
      const t = await first();
      await ask({ thread: t.id, text: 'Two?' });
      const q = ((await ask({ thread: t.id, text: 'Three?' })).body as ChatAskResponse).thread.queue!;
      const res = await queued(sendQueuedChat, t.id, q[1]!.id);
      expect(res.status).toBe(201);
      const now = (res.body as ChatAskResponse).thread;
      expect(now.messages.map((m) => m.text)).toEqual(['One?', 'Three?']);
      expect(now.queue!.map((x) => x.text)).toEqual(['Two?']);
      expect(now.pending).toMatchObject({ question: now.messages[1]!.id, also: [t.pending!.question] });
      // The first question's inbox message is called off: only the joined one goes out.
      expect((await collect(true)).map((m) => m.chat!.question)).toEqual([now.pending!.question]);
      expect((await answer(t.id, t.pending!.question, 'Late.')).status).toBe(409);
      expect((await queued(sendQueuedChat, t.id, q[1]!.id)).status).toBe(409);
      const after = ((await answer(t.id, now.pending!.question, 'Both.')).body as { thread: ChatThread }).thread;
      expect(after.messages.map((m) => m.text)).toEqual(['One?', 'Three?', 'Both.', 'Two?']);
    });

    it('stops a question: the queue comes back and a late answer is dropped', async () => {
      const t = await first();
      await ask({ thread: t.id, text: 'Two?' });
      const res = (await call(stopChat, 'POST', '/api/v1/chat/stop', { owner: true, body: { project: PROJECT, thread: t.id } })).body as ChatStopResponse;
      expect(res.queued).toEqual(['Two?']);
      expect(res.thread).toMatchObject({ pending: null, failed: 'Stopped', queue: [] });
      // Not picked up yet: its inbox message is called off.
      expect(await collect(true)).toEqual([]);
      expect((await answer(t.id, t.pending!.question, 'Late.')).status).toBe(409);
      expect((await chats()).threads[0]!.messages).toHaveLength(1);
    });

    it('edits a question: the chat goes back to it and asks again in a fresh session', async () => {
      const t = await first();
      await answer(t.id, t.pending!.question, 'One.');
      const two = ((await ask({ thread: t.id, text: 'Two?' })).body as ChatAskResponse).thread;
      await answer(t.id, two.pending!.question, 'Two.');
      const edited = await call(editChat, 'POST', '/api/v1/chat/edit', { owner: true, body: { project: PROJECT, thread: t.id, message: t.messages[0]!.id, text: 'One, really?' } });
      expect(edited.status).toBe(200);
      const e = (edited.body as ChatAskResponse).thread;
      expect(e.messages.map((m) => m.text)).toEqual(['One, really?']);
      expect(e).toMatchObject({ title: 'One, really?', sessionId: null, pending: { question: e.messages[0]!.id } });
      const job = (await call(chatJob, 'GET', `/api/v1/chat/job?project=${encodeURIComponent(PROJECT)}&thread=${t.id}&machine=pc`, { key })).body as ChatJob;
      expect(job.resume).toBeNull();
      expect(job.prompt).not.toContain('Two.');
      // A question that isn't one, or an answer, can't be edited.
      expect((await call(editChat, 'POST', '/api/v1/chat/edit', { owner: true, body: { project: PROJECT, thread: t.id, message: 'nope', text: 'x' } })).status).toBe(404);
    });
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

    describe('changing loop instructions', () => {
      let loopId: string;
      let reply: string;
      beforeEach(async () => {
        await setKey(KEY);
        loopId = ((await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Dev loop', cadenceSeconds: 1800, instructions: 'Work the queue.\nRun the tests.' } })).body as { stored: { id: string } }).stored.id;
        reply = '';
        chatCloud.ask = async (_key, prompt) => {
          prompts.push(prompt);
          return { text: reply, failed: null };
        };
      });
      const settings = (capabilities: Record<string, unknown>) => call(setChatSettings, 'POST', '/api/v1/chat/settings', { owner: true, body: { capabilities } });
      const askAndAnswer = async (text: string) => {
        const { thread } = (await ask({ text, where: 'cloud' })).body as ChatAskResponse;
        return ((await cloud(thread.id)).body as { thread: ChatThread }).thread;
      };
      const block = (loop: string) => `I added a lint step to [[loop:${loopId}]].\n\n[[change:loop-instructions:${loop}]]\nWork the queue.\nRun the tests.\nRun the linter.\n[[/change]]`;

      it('is off at first: no instructions in the prompt, and blocks stay text', async () => {
        expect((await chats()).settings).toEqual({ capabilities: {}, updatedAt: null, updatedBy: null });
        reply = block(loopId);
        const t = await askAndAnswer('Add a lint step to the dev loop');
        expect(prompts[0]).not.toContain('Loop instructions in force');
        expect(prompts[0]).not.toContain('[[change:loop-instructions');
        expect(t.messages[1]!.changes).toBeUndefined();
      });

      it('proposes a change the person applies, and the loop gets it', async () => {
        expect((await settings({ nope: true })).status).toBe(400);
        expect((await settings({ 'loop-instructions': true })).status).toBe(200);
        expect((await chats()).settings!.capabilities).toEqual({ 'loop-instructions': true });
        reply = block('Dev loop');
        const t = await askAndAnswer('Add a lint step to the dev loop');
        expect(prompts[0]).toContain('[[change:loop-instructions:<loop id>]]');
        expect(prompts[0]).toContain(`#### [[loop:${loopId}]] "Dev loop", revision 1\nWork the queue.\nRun the tests.`);
        const answer = t.messages[1]!;
        expect(answer.text).toBe(`I added a lint step to [[loop:${loopId}]].`);
        expect(answer.changes).toEqual([
          expect.objectContaining({ kind: 'loop-instructions', loop: loopId, loopName: 'Dev loop', before: 'Work the queue.\nRun the tests.', baseRev: 1, status: 'proposed', text: 'Work the queue.\nRun the tests.\nRun the linter.' }),
        ]);
        const change = (action: string) => call(actOnChatChange, 'POST', '/api/v1/chat/change', { owner: true, body: { project: PROJECT, thread: t.id, message: answer.id, change: answer.changes![0]!.id, action } });
        const applied = await change('apply');
        expect(applied.status).toBe(200);
        expect((applied.body as { change: ChatChange }).change).toMatchObject({ status: 'applied', doneBy: OWNER });
        const loop = (await ctx.store.getLoop(loopId))!;
        expect(loop).toMatchObject({ instructions: 'Work the queue.\nRun the tests.\nRun the linter.', instructionsRev: 2, instructionsBy: 'owner' });
        expect((await change('dismiss')).status).toBe(409);

        // A follow-up's prompt says what became of it.
        reply = 'Done.';
        await cloud(((await ask({ thread: t.id, text: 'Thanks', where: 'cloud' })).body as ChatAskResponse).thread.id);
        expect(prompts.at(-1)).toContain(`(You proposed new instructions for [[loop:${loopId}]]: applied.)`);
      });

      it("won't apply over instructions changed since", async () => {
        await settings({ 'loop-instructions': true });
        reply = block(loopId);
        const t = await askAndAnswer('Add a lint step');
        await call(updateLoop, 'POST', '/api/v1/loops/update', { owner: true, body: { id: loopId, instructions: 'Something else.' } });
        const res = await call(actOnChatChange, 'POST', '/api/v1/chat/change', { owner: true, body: { project: PROJECT, thread: t.id, message: t.messages[1]!.id, change: t.messages[1]!.changes![0]!.id, action: 'apply' } });
        expect(res.status).toBe(409);
        expect((await ctx.store.getLoop(loopId))!.instructions).toBe('Something else.');
      });

      it('drops a change for a loop it doesn\'t know', async () => {
        await settings({ 'loop-instructions': true });
        reply = block('No such loop');
        const t = await askAndAnswer('Add a lint step');
        expect(t.messages[1]!.changes).toBeUndefined();
        expect(t.messages[1]!.text).toContain("a loop the manager doesn't know");
      });

      it('says how to turn it on when it is off', async () => {
        reply = 'Turn it on.';
        await askAndAnswer('Change the dev loop');
        expect(prompts[0]).toContain('turn on "Change loops’ instructions" in Settings');
        expect(prompts[0]).toContain('turn on "Add and edit tasks" in Settings');
      });
    });

    describe('adding and editing tasks', () => {
      beforeEach(async () => {
        await setKey(KEY);
        chatCloud.ask = async (_key, prompt) => {
          prompts.push(prompt);
          return { text: reply, failed: null };
        };
      });
      let reply = '';
      const askAndAnswer = async (text: string) => {
        const { thread } = (await ask({ text, where: 'cloud' })).body as ChatAskResponse;
        return ((await cloud(thread.id)).body as { thread: ChatThread }).thread;
      };
      const act = (t: ChatThread, action = 'apply', i = 0) =>
        call(actOnChatChange, 'POST', '/api/v1/chat/change', { owner: true, body: { project: PROJECT, thread: t.id, message: t.messages[1]!.id, change: t.messages[1]!.changes![i]!.id, action } });

      const tasksOn = () => call(setChatSettings, 'POST', '/api/v1/chat/settings', { owner: true, body: { capabilities: { tasks: true } } });
      const autoOn = () => call(setChatSettings, 'POST', '/api/v1/chat/settings', { owner: true, body: { capabilities: { tasks: true }, autoTasks: true } });
      const block = (kind: string, json: unknown) => `[[change:${kind}]]\n${JSON.stringify(json)}\n[[/change]]`;

      it('with Auto-approve tasks on, adds a task and changes one as the answer comes, with nothing to click', async () => {
        await autoOn();
        reply = [
          'Two changes.',
          block('task', { title: 'Lint the build', body: 'Run the linter.', priority: 'high', points: 3, bogus: 1 }),
          block('task', { key: 't-1', status: 'blocked', note: 'Waits on art', bodyAppend: 'Art comes Friday.', title: 'Inventory UI' }),
        ].join('\n');
        const t = await askAndAnswer('Add a lint task and block T-1');
        expect(prompts[0]).toContain('[[change:task]]');
        expect(prompts[0]).toContain('nothing for the person to click');
        expect(t.messages[1]!.text).toBe('Two changes.');
        const [add, edit] = t.messages[1]!.changes as ChatTaskChange[];
        expect(add).toMatchObject({ kind: 'task', status: 'applied', auto: true, created: 'T-2', fields: { title: 'Lint the build', body: 'Run the linter.', priority: 'high', points: 3 } });
        // The title it has already isn't a change.
        expect(edit).toMatchObject({ key: 'T-1', status: 'applied', auto: true, fields: { status: 'blocked', note: 'Waits on art', bodyAppend: 'Art comes Friday.' }, before: { status: 'doing', note: null } });
        const tasks = await projectTasksOf();
        expect(tasks.find((x) => x.key === 'T-2')).toMatchObject({ title: 'Lint the build', priority: 'high', points: 3, status: 'new' });
        expect(tasks.find((x) => x.key === 'T-1')).toMatchObject({ status: 'blocked', note: 'Waits on art', body: 'Art comes Friday.' });
        expect((await act(t)).status).toBe(409);
      });

      it('says the effort rules, and offers cheaper ways that a press puts in the task', async () => {
        await autoOn();
        reply = [
          'That is a 21.',
          block('task', { title: 'Record every area again', body: 'All of them.', points: 21 }),
          block('saving', { task: 'Record every area again', title: 'Use the screenshots', idea: 'No new recordings.', points: 5 }),
          block('saving', { task: 'record every area again', title: 'Only the first area', idea: 'One recording.', points: 8 }),
          block('saving', { task: 'T-99', title: 'Unknown', idea: 'x', points: 1 }),
        ].join('\n');
        const t = await askAndAnswer('Just use another background');
        expect(prompts[0]).toContain("Never raise a task's effort without saying so");
        expect(prompts[0]).toContain('[[change:saving]]');
        expect(t.messages[1]!.text).toContain("doesn't know (T-99)");
        expect(t.messages[1]!.changes).toHaveLength(3);
        expect(t.messages[1]!.changes![1]).toMatchObject({ kind: 'saving', key: 'T-2', from: 21, to: 5, status: 'proposed' });

        const res = await act(t, 'apply', 1);
        expect(res.status).toBe(200);
        expect((res.body as ChatChangeResponse).thread.messages[1]!.changes!.map((c) => c.status)).toEqual(['applied', 'applied', 'dismissed']);
        const task = (await projectTasksOf()).find((x) => x.key === 'T-2')!;
        expect(task.points).toBe(5);
        expect(task.body).toContain('All of them.');
        expect(task.body).toContain('Use the screenshots');
      });

      it('keeps a new task off the board until it is approved, and then it can be started', async () => {
        await tasksOn();
        reply = [
          block('task', { title: 'Lint the build', points: 8 }),
          block('saving', { task: 'Lint the build', title: 'Only the web', idea: 'Less.', points: 3 }),
          block('task', { key: 'T-1', note: 'Soon' }),
        ].join('\n');
        const t = await askAndAnswer('Add a lint task');
        expect(prompts[0]).toContain('presses Approve');
        expect(prompts[0]).not.toContain('nothing for the person to click');
        expect(prompts[0]).not.toContain('turned on "Auto-approve tasks"');
        // Changes to a task there already don't wait.
        expect(t.messages[1]!.changes!.map((c) => c.status)).toEqual(['proposed', 'applied', 'proposed']);
        expect(await projectTasksOf()).toHaveLength(1);

        await messagesOn();
        const approved = (await act(t, 'apply')).body as ChatChangeResponse;
        expect(approved.change).toMatchObject({ status: 'applied', created: 'T-2', doneBy: OWNER });
        expect(approved.change).not.toHaveProperty('started');
        expect(approved.thread.messages[1]!.changes![2]).toMatchObject({ kind: 'saving', key: 'T-2', status: 'proposed' });
        expect((await chats()).taskStatus!['T-2']).toBe('new');
        expect((await act(t, 'apply')).status).toBe(409);

        expect(((await act(t, 'start')).body as ChatChangeResponse).change).toMatchObject({ started: 'pc' });
        expect((await chats()).taskStatus!['T-2']).toBe('doing');
      });

      it('approves and starts a task, and says each card task\'s status', async () => {
        await autoOn();
        reply = [
          block('task', { title: 'Lint the build', points: 8 }),
          block('saving', { task: 'Lint the build', title: 'Only the web', idea: 'Less.', points: 3 }),
          block('task', { key: 'T-1', note: 'Soon' }),
        ].join('\n');
        const t = await askAndAnswer('Add a lint task');
        expect((await chats()).taskStatus).toEqual({ 'T-1': 'doing', 'T-2': 'new' });
        expect((await act(t, 'begin')).status).toBe(400);

        // No PC can: the plan is approved all the same, and it says why it didn't start.
        ctx.store.listMachines = async () => [];
        const none = (await act(t, 'start', 2)).body as ChatChangeResponse;
        expect(none.notStarted).toBeTruthy();
        expect(none.change).toMatchObject({ kind: 'saving', status: 'applied' });
        expect((await chats()).taskStatus!['T-2']).toBe('new');
        delete (ctx.store as Partial<typeof ctx.store>).listMachines;

        // A task the chat added by itself is only started, and each of its cards says so.
        await messagesOn();
        const res = (await act(t, 'start')).body as ChatChangeResponse;
        expect(res.notStarted).toBeUndefined();
        expect(res.change).toMatchObject({ status: 'applied', auto: true, created: 'T-2', started: 'pc' });
        expect(res.thread.messages[1]!.changes!.map((c) => c.started ?? null)).toEqual(['pc', null, 'pc']);
        expect((await ctx.store.getTaskStarts())[0]).toMatchObject({ key: 'T-2', machine: 'pc', status: 'asked', by: OWNER });
        expect((await projectTasksOf()).find((x) => x.key === 'T-2')).toMatchObject({ status: 'doing', points: 3 });
        expect((await chats()).taskStatus!['T-2']).toBe('doing');
        expect(((await act(t, 'start')).body as ChatChangeResponse).notStarted).toContain('in progress already');
        // One somebody is on already is left alone.
        expect(((await act(t, 'start', 1)).body as ChatChangeResponse).notStarted).toContain('in progress already');
      });

      it('says which running loop has a card\'s task in its queue, and not one that is paused or gone', async () => {
        await autoOn();
        const { id } = ((await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Dev loop', cadenceSeconds: 1800 } })).body as { stored: { id: string } }).stored;
        reply = [block('task', { title: 'Lint the build', loop: 'Dev loop' }), block('task', { title: 'Free for anyone' })].join('\n');
        await askAndAnswer('Add two tasks');
        // Assigned to it is not enough: a loop can own many tasks it won't get to soon.
        expect((await chats()).taskLoop).toEqual({});
        const unqueued = (await ctx.store.getLoop(id))!;
        await ctx.store.putLoop({ ...unqueued, queue: [{ key: 'T-2', at: clock.toISOString(), by: 'owner' }] });
        expect((await chats()).taskLoop).toEqual({ 'T-2': 'Dev loop' });
        // Between runs it still has it; paused, it doesn't.
        const loop = (await ctx.store.getLoop(id))!;
        const ended = { ...loop, runs: loop.runs.map((r) => ({ ...r, endedAt: clock.toISOString() })) };
        await ctx.store.putLoop(ended);
        expect((await chats()).taskLoop).toEqual({ 'T-2': 'Dev loop' });
        await ctx.store.putLoop({ ...ended, paused: true });
        expect((await chats()).taskLoop).toEqual({});
        await ctx.store.putLoop({ ...ended, agentId: 'pc/claude/gone' });
        expect((await chats()).taskLoop).toEqual({});
      });

      it("won't take a cheaper way once the task's effort changed, or one that isn't cheaper", async () => {
        await tasksOn();
        await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, key: 'T-1', points: 3 } });
        // The same answer raises it first: the saving counts from there.
        reply = [block('task', { key: 'T-1', points: 13 }), block('saving', { task: 'T-1', title: 'Smaller', idea: 'Less.', points: 5 }), block('saving', { task: 'T-1', title: 'Same', idea: 'No.', points: 13 })].join('\n');
        const t = await askAndAnswer('Make it for every level');
        expect(t.messages[1]!.changes).toHaveLength(2);
        expect(t.messages[1]!.changes![1]).toMatchObject({ from: 13, to: 5 });
        await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, key: 'T-1', points: 8 } });
        expect((await act(t, 'apply', 1)).status).toBe(409);
        // Apply all is never for these.
        const all = await call(actOnChatChange, 'POST', '/api/v1/chat/change', { owner: true, body: { project: PROJECT, thread: t.id, message: t.messages[1]!.id, change: '*', action: 'apply' } });
        expect((all.body as ChatChangeResponse).done).toEqual([]);
      });

      it('with Auto-approve tasks on, is asked to add tasks unprompted', async () => {
        // Tasks capability off: the switch alone turns it on.
        expect((await call(setChatSettings, 'POST', '/api/v1/chat/settings', { owner: true, body: { autoTasks: 'yes' } })).status).toBe(400);
        const set = await call(setChatSettings, 'POST', '/api/v1/chat/settings', { owner: true, body: { autoTasks: true } });
        expect((set.body as { settings: { autoTasks?: boolean } }).settings.autoTasks).toBe(true);
        reply = `Added one.\n${block('task', { title: 'Fix the save bug' })}`;
        const t = await askAndAnswer('The save button loses my work sometimes');
        expect(prompts[0]).toContain('Auto-approve tasks');
        expect(prompts[0]).toContain('without waiting to be asked');
        expect(t.messages[1]!.changes![0]).toMatchObject({ status: 'applied', auto: true, created: 'T-2' });
        // Off again: no tasks at all, as the capability is off.
        await call(setChatSettings, 'POST', '/api/v1/chat/settings', { owner: true, body: { autoTasks: false } });
        reply = block('task', { title: 'X' });
        const off = await askAndAnswer('Add X');
        expect(off.messages[1]!.changes).toBeUndefined();
      });

      it('reads no task blocks while it is off', async () => {
        reply = '[[change:task]]\n{"title": "X"}\n[[/change]]';
        const t = await askAndAnswer('Add X');
        expect(t.messages[1]!.changes).toBeUndefined();
      });
    });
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

  describe('pictures', () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('picture bytes')]);
    const ownerHeaders = (type: string) => {
      const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https', 'content-type': type, 'x-agent-manager-write': '1' });
      headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
      headers.set(OWNER_WRITE_HEADER, '1');
      return headers;
    };
    const upload = async (type = 'image/png', bytes = png) =>
      guarded(addChatMedia, () => {})({ method: 'POST', url: `https://manager.test/api/v1/chat/media?project=${encodeURIComponent(PROJECT)}&name=shot.png`, headers: ownerHeaders(type), body: '', raw: bytes }, ctx);

    it('sends a picture with a question, and the PC session is told where to fetch it', async () => {
      await messagesOn();
      const up = await upload();
      expect(up.status).toBe(201);
      const { stored } = up.body as ChatMediaResponse;
      // Its size is read from the store, not taken from the page.
      const asked = await ask({ text: '', media: [{ ...stored, bytes: 1 }] });
      expect(asked.status).toBe(201);
      const { thread } = asked.body as ChatAskResponse;
      expect(thread.title).toBe('A picture');
      expect(thread.messages[0]!.media).toEqual([expect.objectContaining({ id: stored.id, bytes: png.length, kind: 'image' })]);

      const job = (await call(chatJob, 'GET', `/api/v1/chat/job?project=${encodeURIComponent(PROJECT)}&thread=${thread.id}&machine=pc`, { key })).body as ChatJob;
      expect(job.prompt).toContain('(The person sent a picture with this');
      expect(job.pictures).toEqual([expect.objectContaining({ id: stored.id, about: 'sent with the question', path: expect.stringContaining('/chat/media?') })]);
      const served = await call(chatMedia, 'GET', `/api/v1${job.pictures![0]!.path}`, { key });
      expect(served.status).toBe(200);
      expect(Buffer.compare(served.bytes!, png)).toBe(0);
    });

    it('refuses what is not a picture, and pictures never uploaded', async () => {
      expect((await upload('video/mp4')).status).toBe(415);
      await messagesOn();
      const fake: FeedbackMedia = { id: '00000000-0000-4000-8000-000000000000', contentType: 'image/png', kind: 'image', bytes: 3, name: null, at: '' };
      expect((await ask({ text: 'Look', media: [fake] })).status).toBe(404);
    });

    it('gives the session the description and pictures of the tasks a question names', async () => {
      await messagesOn();
      const headers = ownerHeaders('image/png');
      const url = `https://manager.test/api/v1/tasks/media?project=${encodeURIComponent(PROJECT)}&key=T-1&name=ref.png`;
      const up = (await guarded(addTaskMedia, () => {})({ method: 'POST', url, headers, body: '', raw: png }, ctx)).body as TaskMediaResponse;
      const { thread } = (await ask({ text: 'What is different in the pictures on T-1?' })).body as ChatAskResponse;
      const job = (await call(chatJob, 'GET', `/api/v1/chat/job?project=${encodeURIComponent(PROJECT)}&thread=${thread.id}&machine=pc`, { key })).body as ChatJob;
      expect(job.prompt).toContain('## The tasks this question is about');
      expect(job.prompt).toContain('### [[task:T-1]] Inventory UI');
      expect(job.pictures).toEqual([expect.objectContaining({ id: up.stored.id, about: 'on T-1', path: expect.stringContaining('/tasks/media?') })]);
    });

    it('sends the pictures to the cloud as images', async () => {
      const realAsk = chatCloud.ask;
      const seen: number[] = [];
      chatCloud.ask = async (_key, _prompt, _long, pictures = []) => {
        seen.push(pictures.length);
        return { text: 'A screenshot.', failed: null };
      };
      try {
        await call(setChatKey, 'POST', '/api/v1/chat/key', { owner: true, body: { key: `sk-ant-${'a'.repeat(30)}` } });
        const { stored } = (await upload()).body as ChatMediaResponse;
        const { thread } = (await ask({ text: 'What is this?', media: [stored], where: 'cloud' })).body as ChatAskResponse;
        await call(answerCloud, 'POST', '/api/v1/chat/cloud', { owner: true, body: { project: PROJECT, thread: thread.id } });
        expect(seen).toEqual([1]);
      } finally {
        chatCloud.ask = realAsk;
      }
    });
  });

  describe('sending async while an answer is coming', () => {
    const job = async (thread: string, question?: string) =>
      (await call(chatJob, 'GET', `/api/v1/chat/job?${new URLSearchParams({ project: PROJECT, thread, machine: 'pc', ...(question ? { question } : {}) })}`, { key })).body as ChatJob;
    const answer = (thread: string, question: string, text: string, sessionId: string) =>
      call(answerChat, 'POST', '/api/v1/chat/answer', { key, body: { project: PROJECT, thread, question, machine: 'pc', text, sessionId } });

    it('joins the question waiting: one answer covers every message, and the one under way is dropped', async () => {
      await messagesOn();
      const first = ((await ask({ text: 'First?' })).body as ChatAskResponse).thread;
      await answer(first.id, first.pending!.question, 'One.', 'sess-aaaa1');
      const t = ((await ask({ thread: first.id, text: 'Second?' })).body as ChatAskResponse).thread;
      const q2 = t.pending!.question;
      // Before a PC took it: only the latest goes out, and it still resumes the session.
      const joined = ((await ask({ thread: t.id, text: 'Third?', send: 'now' })).body as ChatAskResponse).thread;
      const q3 = joined.pending!.question;
      expect(joined.queue ?? []).toEqual([]);
      expect(joined.pending!.also).toEqual([q2]);
      const taken = (await collect(true)).filter((m) => [q2, q3].includes(m.chat!.question));
      expect(taken.map((m) => m.chat!.question)).toEqual([q3]);
      expect((await job(t.id, q3)).resume).toBe('sess-aaaa1');
      await call(ackMessage, 'POST', '/api/v1/inbox/ack', { key, body: { id: taken[0]!.id, machine: 'pc', status: 'delivered' } });

      // Once a session is at work: a fresh one gets all three, as one question.
      const now = ((await ask({ thread: t.id, text: 'Fourth?', send: 'now' })).body as ChatAskResponse).thread;
      const q4 = now.pending!.question;
      expect(now.pending!.also).toEqual([q2, q3]);
      const j = await job(t.id, q4);
      expect(j.resume).toBeNull();
      expect(j.prompt).toContain("## The person's question\nSecond?\n\nThird?\n\nFourth?");
      expect(j.prompt).not.toContain('Person: Second?');
      expect(j.prompt).toContain('Person: First?');

      // The session at work is told to stop, and its answer is refused.
      const late = await call(chatPartial, 'POST', '/api/v1/chat/partial', { key, body: { project: PROJECT, thread: t.id, question: q3, text: 'Thr' } });
      expect(late.body).toEqual({ ok: false });
      expect((await answer(t.id, q3, 'Three.', 'sess-cccc3')).status).toBe(409);
      expect((await answer(t.id, q4, 'All of them.', 'sess-dddd4')).status).toBe(200);
      const after = (await chats()).threads.find((x) => x.id === t.id)!;
      expect(after.messages.map((m) => m.text)).toEqual(['First?', 'One.', 'Second?', 'Third?', 'Fourth?', 'All of them.']);
      expect(after.pending).toBeNull();
      expect(after.sessionId).toBe('sess-dddd4');
    });

    it('keeps the earlier messages when the latest is edited while they wait', async () => {
      await messagesOn();
      const t = ((await ask({ text: 'First?' })).body as ChatAskResponse).thread;
      const now = ((await ask({ thread: t.id, text: 'Secnd?', send: 'now' })).body as ChatAskResponse).thread;
      const edited = ((await call(editChat, 'POST', '/api/v1/chat/edit', { owner: true, body: { project: PROJECT, thread: t.id, message: now.pending!.question, text: 'Second?' } })).body as ChatAskResponse).thread;
      expect((await job(t.id, edited.pending!.question)).prompt).toContain("## The person's question\nFirst?\n\nSecond?");
    });

    it('queues by default, and stop calls off what is waiting', async () => {
      await messagesOn();
      const t = ((await ask({ text: 'First?' })).body as ChatAskResponse).thread;
      expect(((await ask({ thread: t.id, text: 'Queued' })).body as ChatAskResponse).queued).toBe(true);
      await ask({ thread: t.id, text: 'Now', send: 'now' });
      const stoppedRes = (await call(stopChat, 'POST', '/api/v1/chat/stop', { owner: true, body: { project: PROJECT, thread: t.id } })).body as ChatStopResponse;
      expect(stoppedRes.thread.pending).toBeNull();
      expect(stoppedRes.thread.alongside).toEqual([]);
      expect(stoppedRes.queued).toEqual(['Queued']);
    });
  });

  describe('the answer so far', () => {
    const KEY = 'sk-ant-api03-' + 'x'.repeat(40) + 'WXYZ';
    const partial = async (thread: string, question: string) =>
      ((await call(chatPartialText, 'GET', `/api/v1/chat/partial?${new URLSearchParams({ project: PROJECT, thread, question })}`, { owner: true })).body as ChatPartialResponse).text;

    it('shows what a PC has written while it writes, and goes when the answer comes', async () => {
      await messagesOn();
      const t = ((await ask({ text: 'Where is it at?' })).body as ChatAskResponse).thread;
      const q = t.pending!.question;
      expect(await partial(t.id, q)).toBe('');
      const sent = await call(chatPartial, 'POST', '/api/v1/chat/partial', { key, body: { project: PROJECT, thread: t.id, question: q, text: 'It is half' } });
      expect(sent.body).toEqual({ ok: true });
      expect(await partial(t.id, q)).toBe('It is half');
      await call(chatPartial, 'POST', '/api/v1/chat/partial', { key, body: { project: PROJECT, thread: t.id, question: q, text: '', doing: 'Reading plan.md' } });
      expect((await call(chatPartialText, 'GET', `/api/v1/chat/partial?${new URLSearchParams({ project: PROJECT, thread: t.id, question: q })}`, { owner: true })).body).toEqual({ text: '', doing: 'Reading plan.md', steps: [] });
      // Only a machine key sends it; the page only reads it.
      expect((await call(chatPartial, 'POST', '/api/v1/chat/partial', { body: { project: PROJECT, thread: t.id, question: q, text: 'x' } })).status).toBe(401);
      await call(answerChat, 'POST', '/api/v1/chat/answer', { key, body: { project: PROJECT, thread: t.id, question: q, machine: 'pc', text: 'It is half done.' } });
      expect(await partial(t.id, q)).toBe('');
      // A late one, after the answer, is dropped.
      expect((await call(chatPartial, 'POST', '/api/v1/chat/partial', { key, body: { project: PROJECT, thread: t.id, question: q, text: 'late' } })).body).toEqual({ ok: false });
    });

    it('streams a cloud answer as it comes', async () => {
      const realAsk = chatCloud.ask;
      let seen = '';
      let thread = '';
      let question = '';
      chatCloud.ask = async (_key, _prompt, _long, _pictures, onText) => {
        onText?.('Half', [{ n: 0, kind: 'thinking', title: 'Thinking', detail: 'Looking at it' }]);
        await new Promise((r) => setTimeout(r, 50));
        seen = await partial(thread, question);
        onText?.('Half and the rest', []);
        return { text: 'Half and the rest.', failed: null };
      };
      try {
        await call(setChatKey, 'POST', '/api/v1/chat/key', { owner: true, body: { key: KEY } });
        const t = ((await ask({ text: 'Hi?', where: 'cloud' })).body as ChatAskResponse).thread;
        thread = t.id;
        question = t.pending!.question;
        await call(answerCloud, 'POST', '/api/v1/chat/cloud', { owner: true, body: { project: PROJECT, thread: t.id } });
        expect(seen).toBe('Half');
        expect(await partial(t.id, question)).toBe('');
        expect((await chats()).threads[0]!.messages.at(-1)!.text).toBe('Half and the rest.');
      } finally {
        chatCloud.ask = realAsk;
      }
    });
  });

  describe('renaming', () => {
    const rename = (thread: string, where?: string) => call(nameChat, 'POST', '/api/v1/chat/name', { owner: true, body: { project: PROJECT, thread, ...(where ? { where } : {}) } });
    const named = (thread: string, question: string, body: Record<string, unknown>) =>
      call(answerChat, 'POST', '/api/v1/chat/answer', { key, body: { project: PROJECT, thread, question, machine: 'pc', ...body } });
    const first = async () => (await chats()).threads[0]!;

    it('has a PC read the whole chat and name it, with a question still waiting', async () => {
      await messagesOn();
      const long = `Goal: ${'word '.repeat(4000)}THE END`;
      const t = ((await ask({ text: long })).body as ChatAskResponse).thread;
      await collect(true);
      const before = await first();
      expect((await rename(t.id)).status).toBe(200);
      const naming = (await first()).naming!;
      expect(naming.machine).toBe('pc');
      // Pressed again, it's still the one.
      await rename(t.id);
      const orders = (await collect(true)).filter((m) => m.chat!.question === naming.id);
      expect(orders).toHaveLength(1);
      await call(ackMessage, 'POST', '/api/v1/inbox/ack', { key, body: { id: orders[0]!.id, machine: 'pc', status: 'delivered' } });

      const job = (await call(chatJob, 'GET', `/api/v1/chat/job?${new URLSearchParams({ project: PROJECT, thread: t.id, question: naming.id, machine: 'pc', files: '1' })}`, { key })).body as ChatJob;
      expect(job.resume).toBeNull();
      expect(job.prompt).toContain('THE END');
      // agentctl ends a session whose text so far isn't wanted.
      expect((await call(chatPartial, 'POST', '/api/v1/chat/partial', { key, body: { project: PROJECT, thread: t.id, question: naming.id, text: 'Fri' } })).body).toEqual({ ok: true });
      expect((await named(t.id, naming.id, { text: '**"Friends test 2 on Steam."**', sessionId: 'abcd1234-ef' })).status).toBe(200);
      expect(await first()).toEqual({ ...before, title: 'Friends test 2 on Steam', naming: null, nameFailed: null });
    });

    it('keeps the old name when none comes, and says why', async () => {
      await messagesOn();
      const t = ((await ask({ text: 'Where is it at?' })).body as ChatAskResponse).thread;
      await rename(t.id);
      await named(t.id, (await first()).naming!.id, { failed: 'Out of room' });
      expect(await first()).toMatchObject({ title: 'Where is it at?', naming: null, nameFailed: 'Out of room', failed: null });
      await rename(t.id);
      const order = (await collect(true)).find((m) => m.chat!.question.startsWith('name-') && m.chat!.question !== t.pending!.question)!;
      expect(order).toBeTruthy();
      clock = new Date(clock.getTime() + 6 * 60_000);
      expect((await first()).nameFailed).toContain('gave no name');
    });

    it('names it in the cloud when no PC can, and needs one or the other', async () => {
      await messagesOn();
      const t = ((await ask({ text: 'Where is it at?' })).body as ChatAskResponse).thread;
      expect((await rename(t.id, 'cloud')).status).toBe(409);
      const realAsk = chatCloud.ask;
      try {
        chatCloud.ask = async () => ({ text: 'UI story progress', failed: null });
        ctx.env.ANTHROPIC_API_KEY = 'sk-ant-test';
        expect(((await rename(t.id, 'cloud')).body as { thread: ChatThread }).thread).toMatchObject({ title: 'UI story progress', naming: null });
      } finally {
        chatCloud.ask = realAsk;
      }
      expect((await call(nameChat, 'POST', '/api/v1/chat/name', { key, body: { project: PROJECT, thread: t.id } })).status).toBeGreaterThanOrEqual(401);
    });
  });

  it('counts an answer unread until the person reads the chat', async () => {
    await messagesOn();
    const unread = async () => (await call(unreadChats, 'GET', '/api/v1/chat/unread', { owner: true })).body as ChatUnreadResponse;
    const t = ((await ask({ text: 'Where is it at?' })).body as ChatAskResponse).thread;
    expect(await unread()).toEqual({ count: 0, projects: {} });
    clock = new Date(clock.getTime() + 30_000);
    await call(answerChat, 'POST', '/api/v1/chat/answer', { key, body: { project: PROJECT, thread: t.id, question: t.pending!.question, machine: 'pc', text: 'Halfway.' } });
    expect(await unread()).toEqual({ count: 1, projects: { [PROJECT]: 1 } });
    clock = new Date(clock.getTime() + 30_000);
    expect((await call(seenChat, 'POST', '/api/v1/chat/seen', { owner: true, body: { project: PROJECT, thread: t.id } })).status).toBe(200);
    expect(await unread()).toEqual({ count: 0, projects: {} });
  });
});

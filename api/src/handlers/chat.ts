// The Chat tab (shared/src/chat.ts): the person asks a project's agent anything. A question goes into
// the inbox of a PC with a session of the project, as a message carrying `chat`; that PC's agentctl
// picks it up within seconds, starts a fresh read-only session in the project's folder (agentctl
// chat-run), gets the prompt here (the manager's state of the project and the question) and posts
// the answer back. Threads live on the project's document, beside its comments and reviews.
// Or, when the person picks it or no PC can answer, in the cloud: the page asks POST /chat/cloud
// right after, which asks Claude on the API key set on the Chat tab (it can't read the project's files).

import { randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import {
  CHAT_CAPABILITIES,
  CHAT_CLOUD,
  CHAT_LIMITS,
  CHAT_SETTINGS_DEFAULT,
  CHAT_WHERE,
  chatChanges,
  chatChangesIn,
  chatFacts,
  chatLoopInstructions,
  chatRefs,
  chatTitle,
  effectiveState,
  isRunning,
  maskSecrets,
  type Agent,
  type AgentMessage,
  type ChatAnswerInput,
  type ChatAskInput,
  type ChatAskResponse,
  type ChatCapability,
  type ChatChange,
  type ChatChangeInput,
  type ChatSettings,
  type ChatCloud,
  type ChatWhere,
  type ChatJob,
  type ChatMessage,
  type ChatResponse,
  type ChatState,
  type ChatThread,
  type TaskProject,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, query, readJson, type Ctx, type Handler } from '../http';
import { withInstructions } from './loops';
import { reviewsKeyFor } from './subscriptions';
import { projectOf } from './taskProjects';
import { projectTasks } from './tasks';

const MAX_BODY = 32 * 1024;
const ANSWER_MAX_BODY = 192 * 1024;
/** Sessions seen within this long count as the project's, for the state and for picking a PC. */
const SESSION_DAYS = 7;
/** A project's document stays well under Cosmos DB's 2 MB a document: old threads go first. */
const MAX_CHAT_CHARS = 900_000;

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

function str(body: Record<string, unknown>, name: string, max: number, required = true): string {
  const v = body[name];
  if (v === undefined || v === null || v === '') {
    if (required) throw new HttpError(400, `${name} is required`);
    return '';
  }
  if (typeof v !== 'string') throw new HttpError(400, `${name} must be a string`);
  if (v.length > max) throw new HttpError(400, `${name} is longer than ${max} characters`);
  return v.trim();
}

/** What the manager knows of the project now. */
export async function chatState(ctx: Ctx, project: string): Promise<ChatState> {
  const now = ctx.now().getTime();
  const since = new Date(now - SESSION_DAYS * 86_400_000).toISOString();
  const [agents, loops, tasks, feedback] = await Promise.all([
    ctx.store.listAgentsSeenSince(since),
    ctx.store.listLoops(500),
    projectTasks(ctx, project),
    ctx.store.listFeedback(new Date(now - 30 * 86_400_000).toISOString()),
  ]);
  const mine = <T extends { project?: string | null }>(x: T) => fold(x.project) === fold(project);
  return {
    project,
    agents: agents.filter((a) => mine(a) && !a.parentId && !a.hiddenAt),
    loops: loops.filter(mine),
    tasks,
    feedback: feedback.filter(mine),
  };
}

/** Projects there are to chat with: those with sessions seen lately, then those with tasks. */
async function chatProjects(ctx: Ctx): Promise<string[]> {
  const since = new Date(ctx.now().getTime() - 30 * 86_400_000).toISOString();
  const seen = (await ctx.store.listAgentsSeenSince(since)).filter((a) => a.project && !a.hiddenAt).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  const names = new Map<string, string>();
  for (const a of seen) if (!names.has(fold(a.project))) names.set(fold(a.project), a.project!.trim());
  for (const p of await ctx.store.listTaskProjects()) if (!names.has(fold(p.project))) names.set(fold(p.project), p.project);
  return [...names.values()];
}

/** A question still waiting past its time has failed: the PC is off, or its agentctl too old. */
function settle(thread: ChatThread, now: number): ChatThread {
  const p = thread.pending;
  if (!p) return thread;
  if (p.cloud) {
    if (now - Date.parse(p.askedAt) <= CHAT_LIMITS.cloudMs) return thread;
    return { ...thread, pending: null, failed: `The cloud gave no answer in ${CHAT_LIMITS.cloudMs / 60_000} minutes: ask again` };
  }
  if (!p.startedAt && now - Date.parse(p.askedAt) > CHAT_LIMITS.pickUpMs) {
    return { ...thread, pending: null, failed: `${p.machine} didn't pick the question up in ${CHAT_LIMITS.pickUpMs / 60_000} minutes: it may be off, or its agentctl may need an update (agentctl install --allow-messages)` };
  }
  if (p.startedAt && now - Date.parse(p.startedAt) > CHAT_LIMITS.answerMs) {
    return { ...thread, pending: null, failed: `The session on ${p.machine} started and gave no answer in ${CHAT_LIMITS.answerMs / 60_000} minutes` };
  }
  return thread;
}

/** Keeps the latest threads and messages, and the document small. */
function keep(threads: ChatThread[]): ChatThread[] {
  const out = threads.slice(0, CHAT_LIMITS.threadsKept).map((t) => ({ ...t, messages: t.messages.slice(-CHAT_LIMITS.messagesKept) }));
  while (out.length > 1 && JSON.stringify(out).length > MAX_CHAT_CHARS) out.pop();
  return out;
}

const withThread = (p: TaskProject, thread: ChatThread): TaskProject => ({
  ...p,
  chats: keep([thread, ...(p.chats ?? []).filter((t) => t.id !== thread.id)]),
  updatedAt: thread.updatedAt,
});

function threadOr404(p: TaskProject, id: string): ChatThread {
  const t = (p.chats ?? []).find((x) => x.id === id);
  if (!t) throw new HttpError(404, `No chat ${id} in ${p.project}`);
  return t;
}

/** The session whose PC answers: a running one of the project on a PC that takes messages, else the latest seen there. */
async function answerer(ctx: Ctx, project: string, prefer: string | null): Promise<Agent | null> {
  const now = ctx.now();
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const seen = (await ctx.store.listAgentsSeenSince(since))
    .filter((a) => a.kind === 'claude-code' && !a.parentId && fold(a.project) === fold(project))
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  if (!seen.length) return null;
  const pcs = await ctx.store.listMachines();
  const takes = (a: Agent) => pcs.some((m) => m.machine === a.machine && m.kind === a.kind && m.agentctl.messages);
  const running = (a: Agent) => isRunning(effectiveState(a, now.getTime()));
  return (
    seen.find((a) => a.machine === prefer && takes(a) && running(a)) ??
    seen.find((a) => takes(a) && running(a)) ??
    seen.find(takes) ??
    null
  );
}

// ---- Settings: the capabilities turned on ----

export async function chatSettings(ctx: Ctx): Promise<ChatSettings> {
  return (await ctx.store.getChatSettings()) ?? CHAT_SETTINGS_DEFAULT;
}

const can = (s: ChatSettings, c: ChatCapability) => s.capabilities[c] === true;

/** POST /api/v1/chat/settings {"capabilities":{...}}: turns capabilities on or off. */
export const setChatSettings: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const given = raw.capabilities;
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new HttpError(400, 'capabilities is required');
  const current = await chatSettings(ctx);
  const capabilities = { ...current.capabilities };
  for (const [k, v] of Object.entries(given as Record<string, unknown>)) {
    if (!CHAT_CAPABILITIES.includes(k as ChatCapability)) throw new HttpError(400, `No capability ${k}`);
    if (typeof v !== 'boolean') throw new HttpError(400, `${k} must be true or false`);
    capabilities[k as ChatCapability] = v;
  }
  const settings: ChatSettings = { capabilities, updatedAt: ctx.now().toISOString(), updatedBy: owner.login };
  await ctx.store.putChatSettings(settings);
  return ok({ settings });
};

/** The state, in Markdown, for the prompt: with each loop's whole instructions when the chat may change them. */
async function promptFacts(ctx: Ctx, project: string, settings: ChatSettings, at: number): Promise<string> {
  const state = await chatState(ctx, project);
  const facts = chatFacts(state, at);
  return maskSecrets(can(settings, 'loop-instructions') ? `${facts}\n\n${chatLoopInstructions(state)}` : facts);
}

/** An answer's text and the changes it proposes (only those the settings allow), its tags resolved. */
async function answerMessage(ctx: Ctx, project: string, raw: string, extra: Pick<ChatMessage, 'machine' | 'seconds'>): Promise<ChatMessage> {
  const settings = await chatSettings(ctx);
  const state = await chatState(ctx, project);
  const parsed = can(settings, 'loop-instructions') ? chatChangesIn(maskSecrets(raw)) : { text: maskSecrets(raw), changes: [] };
  const changes = chatChanges(parsed.changes, state, () => randomUUID().slice(0, 8));
  const text = (parsed.text || (changes.length ? 'Here is the change.' : '')).slice(0, CHAT_LIMITS.answerLength);
  const refs = chatRefs(text, state, ctx.now().getTime());
  return { id: randomUUID().slice(0, 8), role: 'agent', text, at: ctx.now().toISOString(), ...extra, ...(refs.length ? { refs } : {}), ...(changes.length ? { changes } : {}) };
}

/** POST /api/v1/chat/change {"project","thread","message","change","action"}: the person applies or dismisses a proposed change. */
export const actOnChatChange: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const input: ChatChangeInput = {
    project: str(raw, 'project', 200),
    thread: str(raw, 'thread', 64),
    message: str(raw, 'message', 64),
    change: str(raw, 'change', 64),
    action: raw.action === 'apply' || raw.action === 'dismiss' ? raw.action : (() => { throw new HttpError(400, 'action must be apply or dismiss'); })(),
  };
  const found = await projectOf(ctx, input.project);
  const thread = threadOr404(found, input.thread);
  const message = thread.messages.find((m) => m.id === input.message);
  const change = message?.changes?.find((c) => c.id === input.change);
  if (!message || !change) throw new HttpError(404, 'No such change in this chat');
  if (change.status !== 'proposed') throw new HttpError(409, `This change was ${change.status} already`);
  const at = ctx.now().toISOString();
  if (input.action === 'apply') {
    const loop = await ctx.store.getLoop(change.loop);
    if (!loop) throw new HttpError(404, `The loop ${change.loopName} is gone`);
    if (loop.instructionsRev !== change.baseRev) {
      throw new HttpError(409, `${change.loopName}'s instructions changed since this was written (revision ${change.baseRev}, now ${loop.instructionsRev}): ask for the change again`);
    }
    await ctx.store.putLoop({ ...withInstructions(loop, change.text, 'owner', at), updatedAt: at });
  }
  const done: ChatChange = { ...change, status: input.action === 'apply' ? 'applied' : 'dismissed', doneAt: at, doneBy: owner.login };
  const next: ChatThread = {
    ...thread,
    messages: thread.messages.map((m) => (m.id === message.id ? { ...m, changes: m.changes!.map((c) => (c.id === change.id ? done : c)) } : m)),
  };
  await ctx.store.putTaskProject(withThread(found, next));
  return ok({ thread: next, change: done });
};

// ---- The cloud ----

/** The API key cloud answers run on: the Chat tab's, else the site's ANTHROPIC_API_KEY. */
async function cloudKey(ctx: Ctx): Promise<{ key: string; from: 'tab' | 'site' } | null> {
  const record = await ctx.store.getChatKey();
  if (record?.key) return { key: record.key, from: 'tab' };
  const site = ctx.env.ANTHROPIC_API_KEY?.trim();
  return site ? { key: site, from: 'site' } : null;
}

async function cloudInfo(ctx: Ctx): Promise<ChatCloud> {
  const k = await cloudKey(ctx);
  return { ready: !!k, hint: k ? k.key.slice(-4) : null, from: k?.from ?? null };
}

/** Within Static Web Apps' 45 seconds a request. */
const CLOUD_TIMEOUT_MS = 40_000;

export interface CloudReply {
  text: string | null;
  /** Why there's no text. */
  failed: string | null;
}

/** Asks Claude; tests swap `ask` out. */
export const chatCloud = {
  async ask(key: string, prompt: string, long = false): Promise<CloudReply> {
    const client = new Anthropic({ apiKey: key, timeout: CLOUD_TIMEOUT_MS, maxRetries: 0 });
    try {
      const res = await client.beta.messages.create({
        model: 'claude-opus-5-5',
        // A change carries a loop's whole instructions.
        max_tokens: long ? 16_000 : 4000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low' },
        messages: [{ role: 'user', content: prompt }],
      });
      if (res.stop_reason === 'refusal') return { text: null, failed: 'Claude declined to answer this one' };
      const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim();
      return text ? { text, failed: null } : { text: null, failed: 'The cloud answered with no text' };
    } catch (e) {
      if (e instanceof Anthropic.APIConnectionTimeoutError) return { text: null, failed: `The cloud took longer than ${CLOUD_TIMEOUT_MS / 1000} seconds: ask something shorter, or on a PC` };
      if (e instanceof Anthropic.AuthenticationError) return { text: null, failed: "The cloud's API key was refused: set a new one on the Chat tab" };
      if (e instanceof Anthropic.APIError) return { text: null, failed: `The cloud answered ${e.status ?? 'with an error'}: ${(e.message || '').slice(0, 300)}` };
      return { text: null, failed: `The cloud couldn't be reached: ${(e as Error).message.slice(0, 300)}` };
    }
  },
};

/** GET /api/v1/chat?project=: the project's threads; with no project, only the projects. */
export const listChats: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const name = query(req).get('project')?.trim() || null;
  const projects = await chatProjects(ctx);
  const cloud = await cloudInfo(ctx);
  const settings = await chatSettings(ctx);
  if (!name) return ok({ project: null, threads: [], projects, cloud, settings } satisfies ChatResponse);
  const p = await projectOf(ctx, name);
  const now = ctx.now().getTime();
  const threads = (p.chats ?? []).map((t) => settle(t, now));
  return ok({ project: p.project, threads, projects, cloud, settings } satisfies ChatResponse);
};

/** POST /api/v1/chat {"project","thread"?,"text"}: the person asks; the question goes to a PC's inbox. */
export const askChat: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, MAX_BODY) ?? {}) as Record<string, unknown>;
  const input: ChatAskInput = {
    project: str(raw, 'project', 200),
    thread: str(raw, 'thread', 64, false) || undefined,
    text: str(raw, 'text', CHAT_LIMITS.questionLength),
    where: CHAT_WHERE.includes(raw.where as ChatWhere) ? (raw.where as ChatWhere) : 'auto',
  };
  const found = await projectOf(ctx, input.project);
  const now = ctx.now();
  const at = now.toISOString();
  let thread: ChatThread = input.thread
    ? settle(threadOr404(found, input.thread), now.getTime())
    : { id: randomUUID().slice(0, 8), title: chatTitle(input.text), by: owner.login, createdAt: at, updatedAt: at, messages: [], pending: null, failed: null, sessionId: null, machine: null };
  if (thread.pending) throw new HttpError(409, 'The last question in this chat is still waiting for its answer');
  const question: ChatMessage = { id: randomUUID().slice(0, 8), role: 'user', text: maskSecrets(input.text), at, by: owner.login };
  const agent = input.where === 'cloud' ? null : await answerer(ctx, found.project, thread.machine);
  if (!agent) {
    const noPc = `No PC can answer for ${found.project}: that takes a PC with a session of the project and messages on (agentctl install --allow-messages)`;
    if (input.where === 'pc') throw new HttpError(409, noPc);
    if (!(await cloudKey(ctx))) {
      throw new HttpError(409, input.where === 'cloud' ? 'The cloud needs an API key: set one in Settings on the Chat tab' : `${noPc}, and the cloud needs an API key (Settings on the Chat tab)`);
    }
    thread = {
      ...thread,
      messages: [...thread.messages, question],
      pending: { question: question.id, askedAt: at, machine: CHAT_CLOUD, agentId: '', messageId: '', startedAt: null, cloud: true },
      failed: null,
      updatedAt: at,
      sessionId: null,
      machine: null,
    };
    await ctx.store.putTaskProject(withThread(found, thread));
    const why = input.where === 'cloud' ? '' : ' (no PC with a session of the project is on)';
    return ok({ thread, delivery: `Asked in the cloud${why}: Claude answers from the manager's state, without the project's files.`, cloud: true } satisfies ChatAskResponse, 201);
  }
  const message: AgentMessage = {
    id: randomUUID(),
    agentId: agent.id,
    machine: agent.machine,
    keyName: agent.keyName,
    text: `Chat question for ${found.project}`,
    from: owner.login,
    createdAt: at,
    expiresAt: new Date(now.getTime() + CHAT_LIMITS.pickUpMs).toISOString(),
    status: 'pending',
    doneAt: null,
    reason: null,
    chat: { project: found.project, thread: thread.id, question: question.id },
  };
  // A follow-up on another PC can't resume the session that answered before.
  const samePc = thread.machine === agent.machine;
  thread = {
    ...thread,
    messages: [...thread.messages, question],
    pending: { question: question.id, askedAt: at, machine: agent.machine, agentId: agent.id, messageId: message.id, startedAt: null },
    failed: null,
    updatedAt: at,
    ...(samePc ? {} : { sessionId: null, machine: null }),
  };
  await ctx.store.putTaskProject(withThread(found, thread));
  await ctx.store.putMessage(message);
  const delivery = `Asked on ${agent.machine}: a read-only session there answers from the project's folder, usually within a minute or two.`;
  return ok({ thread, delivery } satisfies ChatAskResponse, 201);
};

/** POST /api/v1/chat/delete {"project","thread"}: the person drops a thread. */
export const deleteChat: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const found = await projectOf(ctx, str(raw, 'project', 200));
  const id = str(raw, 'thread', 64);
  threadOr404(found, id);
  await ctx.store.putTaskProject({ ...found, chats: (found.chats ?? []).filter((t) => t.id !== id), updatedAt: ctx.now().toISOString() });
  return ok({ ok: true });
};

/** POST /api/v1/chat/cloud {"project","thread"}: the page has the question waiting in the cloud answered. */
export const answerCloud: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const found = await projectOf(ctx, str(raw, 'project', 200));
  const thread = settle(threadOr404(found, str(raw, 'thread', 64)), ctx.now().getTime());
  const p = thread.pending;
  if (!p?.cloud) throw new HttpError(409, 'This chat has no question waiting in the cloud');
  if (p.startedAt) throw new HttpError(409, 'The cloud is already answering this question');
  const question = thread.messages.find((m) => m.id === p.question);
  if (!question) throw new HttpError(409, 'The question waiting is gone');
  const key = await cloudKey(ctx);
  const started = ctx.now();
  await ctx.store.putTaskProject(withThread(found, { ...thread, pending: { ...p, startedAt: started.toISOString() } }));
  let reply: CloudReply;
  if (!key) reply = { text: null, failed: 'The cloud needs an API key: set one in Settings on the Chat tab' };
  else {
    const settings = await chatSettings(ctx);
    const facts = await promptFacts(ctx, found.project, settings, started.getTime());
    reply = await chatCloud.ask(key.key, chatPrompt(found.project, thread, question, facts, false, started.toISOString(), true, settings), can(settings, 'loop-instructions'));
  }
  // The thread as it is now: the person may have deleted it meanwhile.
  const now = await projectOf(ctx, found.project);
  const current = (now.chats ?? []).find((t) => t.id === thread.id);
  if (!current || current.pending?.question !== question.id) return ok({ ok: true, thread: current ?? null });
  const at = ctx.now().toISOString();
  let next: ChatThread;
  if (reply.text) {
    const seconds = Math.round((ctx.now().getTime() - started.getTime()) / 1000);
    const answer = await answerMessage(ctx, found.project, reply.text, { machine: CHAT_CLOUD, seconds });
    next = { ...current, messages: [...current.messages, answer], pending: null, failed: null, updatedAt: at };
  } else {
    next = { ...current, pending: null, failed: maskSecrets(reply.failed ?? 'The cloud gave no answer'), updatedAt: at };
  }
  await ctx.store.putTaskProject(withThread(now, next));
  return ok({ ok: true, thread: next });
};

/** POST /api/v1/chat/key {"key"}: the API key cloud answers run on; an empty key removes it. Never sent back. */
export const setChatKey: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const key = str(raw, 'key', 400, false);
  if (key && !/^sk-ant-[A-Za-z0-9_-]{20,380}$/.test(key)) throw new HttpError(400, 'That is not an Anthropic API key (they start with sk-ant-)');
  await ctx.store.putChatKey(key ? { key, setAt: ctx.now().toISOString(), setBy: owner.login } : null);
  return ok({ cloud: await cloudInfo(ctx) });
};

/** agentctl said whether it started a session for a chat question (from POST /inbox/ack). */
export async function chatPickedUp(ctx: Ctx, m: AgentMessage): Promise<void> {
  if (!m.chat) return;
  const found = await projectOf(ctx, m.chat.project);
  const thread = (found.chats ?? []).find((t) => t.id === m.chat!.thread);
  if (!thread?.pending || thread.pending.messageId !== m.id) return;
  const at = ctx.now().toISOString();
  const next: ChatThread =
    m.status === 'delivered'
      ? { ...thread, pending: { ...thread.pending, startedAt: at } }
      : { ...thread, pending: null, failed: `${m.machine} couldn't answer: ${m.reason ?? 'no reason given'}`, updatedAt: at };
  await ctx.store.putTaskProject(withThread(found, next));
}

const RULES =
  `- Answer what was asked, from the manager's state below and, when it helps, the project's own files (plans, task files, code). ` +
  `Where neither says, say so; never guess.\n` +
  `- Be short and plain, as in a chat: a few sentences, or a short list. Markdown is fine. No preamble.\n` +
  `- Name the tasks, loops, sessions and feedback requests you mention by their tag, exactly as listed below: [[task:T-12]], ` +
  `[[loop:<id>]], [[agent:<id>]], [[feedback:<id>]]. The page shows each tag as a badge that opens it, so don't repeat its name beside it ` +
  `(a task's title may follow its tag). Use only tags listed below.\n` +
  `- Never write dollar or cent amounts or prices.\n` +
  `- You change nothing and run nothing: you can only read (Read, Grep, Glob). If asked to do something, say which agent or loop could, ` +
  `or what the person can do on the manager's tabs.`;

const CLOUD_RULES = RULES.replace(
  / and, when it helps, the project's own files \(plans, task files, code\)/,
  ' (you can\'t see the project\'s files from here; if the question needs them, say so: a PC with a session of the project can answer it)',
).replace(/You change nothing and run nothing: you can only read \(Read, Grep, Glob\)\./, 'You change nothing and run nothing.');

const LOOP_INSTRUCTIONS_RULE =
  `- You may change a loop's instructions: the person turned that on. Do it only when they ask for a change, or agree to one you suggested; ` +
  `when unsure what they want, ask first. To change them, say in a line or two what you changed, then end your answer with the loop's ` +
  `whole new instructions between two lines of their own: [[change:loop-instructions:<loop id>]] and [[/change]]. Start from the text under ` +
  `"Loop instructions in force", keep every rule that still applies, and change only what was agreed. One block per loop. The page shows ` +
  `the person the change, and it's applied only when they click Apply: so say it's ready to apply, not that it's done. ` +
  `Apart from that, the rule above, that you change nothing, holds.`;

/** The changes an earlier answer proposed, and what became of them, for the chat so far. */
const changesNote = (m: ChatMessage) =>
  (m.changes ?? []).map((c) => `\n(You proposed new instructions for [[loop:${c.loop}]]: ${c.status === 'proposed' ? 'not applied yet' : c.status}.)`).join('');

/** The rules a chat answers by: with a line for each capability turned on. */
function chatRules(cloud: boolean, settings: ChatSettings): string {
  const base = cloud ? CLOUD_RULES : RULES;
  return can(settings, 'loop-instructions') ? `${base}\n${LOOP_INSTRUCTIONS_RULE}` : base;
}

/** What the session is asked: who it is, the rules, the state now, the thread so far (new sessions only) and the question. */
export function chatPrompt(project: string, thread: ChatThread, question: ChatMessage, facts: string, resumed: boolean, at: string, cloud = false, settings: ChatSettings = CHAT_SETTINGS_DEFAULT): string {
  const state = `## The manager's state of ${project} now (${at.slice(0, 16).replace('T', ' ')} UTC)\n${facts}`;
  // A resumed session has the rules from its start: those turned on since come again.
  if (resumed) return `${can(settings, 'loop-instructions') ? `## Rules now\n${LOOP_INSTRUCTIONS_RULE}\n\n` : ''}${state}\n\n## The person's next question\n${question.text}`;
  const earlier = thread.messages.filter((m) => m.id !== question.id).slice(-12);
  const history = earlier.length
    ? `\n\n## The chat so far\n${earlier.map((m) => `${m.role === 'user' ? 'Person' : 'You'}: ${m.text}${changesNote(m)}`).join('\n\n')}`
    : '';
  return (
    `You are the agent for the project ${project}, answering its owner in a chat on the Chat tab of Agent Manager Delux: the dashboard ` +
    `where they follow the AI agents (Claude Code sessions, some running as loops) that work on their projects, the tasks those work from, ` +
    `and the questions agents ask them (feedback requests). You are none of those agents. ` +
    (cloud ? `You run in the cloud, away from the project's files.\n\n` : `You are in the project's folder.\n\n`) +
    `## Rules\n${chatRules(cloud, settings)}\n\n${state}${history}\n\n## The person's question\n${question.text}`
  );
}

/** GET /api/v1/chat/job?project=&thread=, with a machine key: what the session on the PC needs. */
export const chatJob: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const params = query(req);
  const found = await projectOf(ctx, params.get('project')?.trim() || '');
  const thread = threadOr404(found, params.get('thread') ?? '');
  const p = thread.pending;
  if (!p) throw new HttpError(409, 'This chat has no question waiting');
  const question = thread.messages.find((m) => m.id === p.question);
  if (!question) throw new HttpError(409, 'The question waiting is gone');
  const machine = params.get('machine')?.trim() || p.machine;
  // fresh=1: the session to resume couldn't be, so the PC starts a new one.
  const resume = !params.get('fresh') && thread.sessionId && thread.machine === machine ? thread.sessionId : null;
  const settings = await chatSettings(ctx);
  const facts = await promptFacts(ctx, found.project, settings, ctx.now().getTime());
  const body: ChatJob = { prompt: chatPrompt(found.project, thread, question, facts, resume !== null, ctx.now().toISOString(), false, settings), resume, apiKey: await reviewsKeyFor(ctx) };
  return ok(body);
};

/** POST /api/v1/chat/answer, with a machine key: the answer, or why there is none. */
export const answerChat: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = (readJson(req, ANSWER_MAX_BODY) ?? {}) as Record<string, unknown>;
  const input: ChatAnswerInput = {
    project: str(raw, 'project', 200),
    thread: str(raw, 'thread', 64),
    question: str(raw, 'question', 64),
    machine: str(raw, 'machine', 200),
    text: str(raw, 'text', CHAT_LIMITS.answerLength * 2 + CHAT_LIMITS.changeLength * CHAT_LIMITS.changesPerAnswer, false) || undefined,
    failed: str(raw, 'failed', 2000, false) || undefined,
    sessionId: typeof raw.sessionId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(raw.sessionId) ? raw.sessionId : null,
    seconds: typeof raw.seconds === 'number' && Number.isFinite(raw.seconds) ? Math.max(0, Math.round(raw.seconds)) : null,
  };
  if (!input.text && !input.failed) throw new HttpError(400, 'text or failed is required');
  const found = await projectOf(ctx, input.project);
  const thread = threadOr404(found, input.thread);
  // Called off, or failed by the clock meanwhile: the late answer still shows, as long as it's the latest question's.
  const last = thread.messages.filter((m) => m.role === 'user').at(-1);
  if (thread.pending?.question !== input.question && last?.id !== input.question) throw new HttpError(409, 'This is not the latest question of the chat');
  const at = ctx.now().toISOString();
  let next: ChatThread;
  if (input.text) {
    const answer = await answerMessage(ctx, found.project, input.text, { machine: input.machine, seconds: input.seconds ?? null });
    next = { ...thread, messages: [...thread.messages, answer], pending: null, failed: null, updatedAt: at, sessionId: input.sessionId ?? null, machine: input.sessionId ? input.machine : null };
  } else {
    next = { ...thread, pending: null, failed: maskSecrets(input.failed!), updatedAt: at };
  }
  await ctx.store.putTaskProject(withThread(found, next));
  return ok({ ok: true, thread: next });
};

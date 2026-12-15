// The Chat tab (shared/src/chat.ts): the person asks a project's agent anything. A question goes into
// the inbox of a PC with a session of the project, as a message carrying `chat`; that PC's agentctl
// picks it up within seconds, starts a fresh read-only session in the project's folder (agentctl
// chat-run), gets the prompt here (the manager's state of the project and the question) and posts
// the answer back. Threads live on the project's document, beside its comments and reviews.

import { randomUUID } from 'node:crypto';
import {
  CHAT_LIMITS,
  chatFacts,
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
  type ChatJob,
  type ChatMessage,
  type ChatResponse,
  type ChatState,
  type ChatThread,
  type TaskProject,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, query, readJson, type Ctx, type Handler } from '../http';
import { reviewsKeyFor } from './subscriptions';
import { projectOf } from './taskProjects';
import { projectTasks } from './tasks';

const MAX_BODY = 32 * 1024;
const ANSWER_MAX_BODY = 64 * 1024;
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

/** GET /api/v1/chat?project=: the project's threads; with no project, only the projects. */
export const listChats: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const name = query(req).get('project')?.trim() || null;
  const projects = await chatProjects(ctx);
  if (!name) return ok({ project: null, threads: [], projects } satisfies ChatResponse);
  const p = await projectOf(ctx, name);
  const now = ctx.now().getTime();
  const threads = (p.chats ?? []).map((t) => settle(t, now));
  return ok({ project: p.project, threads, projects } satisfies ChatResponse);
};

/** POST /api/v1/chat {"project","thread"?,"text"}: the person asks; the question goes to a PC's inbox. */
export const askChat: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, MAX_BODY) ?? {}) as Record<string, unknown>;
  const input: ChatAskInput = {
    project: str(raw, 'project', 200),
    thread: str(raw, 'thread', 64, false) || undefined,
    text: str(raw, 'text', CHAT_LIMITS.questionLength),
  };
  const found = await projectOf(ctx, input.project);
  const now = ctx.now();
  const at = now.toISOString();
  let thread: ChatThread = input.thread
    ? settle(threadOr404(found, input.thread), now.getTime())
    : { id: randomUUID().slice(0, 8), title: chatTitle(input.text), by: owner.login, createdAt: at, updatedAt: at, messages: [], pending: null, failed: null, sessionId: null, machine: null };
  if (thread.pending) throw new HttpError(409, 'The last question in this chat is still waiting for its answer');
  const agent = await answerer(ctx, found.project, thread.machine);
  if (!agent) {
    throw new HttpError(409, `No PC can answer for ${found.project}: a question is answered on a PC with a session of the project and messages on (agentctl install --allow-messages)`);
  }
  const question: ChatMessage = { id: randomUUID().slice(0, 8), role: 'user', text: maskSecrets(input.text), at, by: owner.login };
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

/** What the session is asked: who it is, the rules, the state now, the thread so far (new sessions only) and the question. */
export function chatPrompt(project: string, thread: ChatThread, question: ChatMessage, facts: string, resumed: boolean, at: string): string {
  const state = `## The manager's state of ${project} now (${at.slice(0, 16).replace('T', ' ')} UTC)\n${facts}`;
  if (resumed) return `${state}\n\n## The person's next question\n${question.text}`;
  const earlier = thread.messages.filter((m) => m.id !== question.id).slice(-12);
  const history = earlier.length
    ? `\n\n## The chat so far\n${earlier.map((m) => `${m.role === 'user' ? 'Person' : 'You'}: ${m.text}`).join('\n\n')}`
    : '';
  return (
    `You are the agent for the project ${project}, answering its owner in a chat on the Chat tab of Agent Manager Delux: the dashboard ` +
    `where they follow the AI agents (Claude Code sessions, some running as loops) that work on their projects, the tasks those work from, ` +
    `and the questions agents ask them (feedback requests). You are none of those agents. You are in the project's folder.\n\n` +
    `## Rules\n${RULES}\n\n${state}${history}\n\n## The person's question\n${question.text}`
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
  const facts = maskSecrets(chatFacts(await chatState(ctx, found.project), ctx.now().getTime()));
  const body: ChatJob = { prompt: chatPrompt(found.project, thread, question, facts, resume !== null, ctx.now().toISOString()), resume, apiKey: await reviewsKeyFor(ctx) };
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
    text: str(raw, 'text', CHAT_LIMITS.answerLength * 2, false) || undefined,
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
    const text = maskSecrets(input.text).slice(0, CHAT_LIMITS.answerLength);
    const refs = chatRefs(text, await chatState(ctx, found.project), ctx.now().getTime());
    const answer: ChatMessage = { id: randomUUID().slice(0, 8), role: 'agent', text, at, machine: input.machine, seconds: input.seconds ?? null, ...(refs.length ? { refs } : {}) };
    next = { ...thread, messages: [...thread.messages, answer], pending: null, failed: null, updatedAt: at, sessionId: input.sessionId ?? null, machine: input.sessionId ? input.machine : null };
  } else {
    next = { ...thread, pending: null, failed: maskSecrets(input.failed!), updatedAt: at };
  }
  await ctx.store.putTaskProject(withThread(found, next));
  return ok({ ok: true, thread: next });
};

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
  CHAT_CAPABILITY_INFO,
  CHAT_CLOUD,
  CHAT_LIMITS,
  CHAT_SETTINGS_DEFAULT,
  CHAT_STOPPED,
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
  type ChatEditInput,
  TASK_POINTS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  WORK_TYPES,
  type ChatQueued,
  type ChatTaskChange,
  type TaskInput,
  type ChatStopResponse,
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
import { addOwnerTask, applyInput, projectTasks, taskId, type Who } from './tasks';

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
  const [agents, loops, tasks, feedback, assets, assetStorage] = await Promise.all([
    ctx.store.listAgentsSeenSince(since),
    ctx.store.listLoops(500),
    projectTasks(ctx, project),
    ctx.store.listFeedback(new Date(now - 30 * 86_400_000).toISOString()),
    ctx.store.listAssets(),
    ctx.store.getAssetStorage(),
  ]);
  const mine = <T extends { project?: string | null }>(x: T) => fold(x.project) === fold(project);
  return {
    project,
    agents: agents.filter((a) => mine(a) && !a.parentId && !a.hiddenAt),
    loops: loops.filter(mine),
    tasks,
    feedback: feedback.filter(mine),
    assets: assets.filter((a) => !a.project || mine(a)).map(({ driveSession: _s, ...a }: typeof assets[number] & { driveSession?: string }) => a),
    assetStorage: assetStorage?.use ?? 'manager',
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
  const any = CHAT_CAPABILITIES.some((c) => can(settings, c));
  const parsed = any ? chatChangesIn(maskSecrets(raw)) : { text: maskSecrets(raw), changes: [] };
  const { changes, problems } = chatChanges(parsed.changes, state, settings.capabilities, () => randomUUID().slice(0, 8));
  // What couldn't be read is said, so the person knows to ask again.
  const notes = problems.map((p) => `_${p}: ask again._`).join('\n\n');
  const body = parsed.text || (changes.length ? 'Here is the change.' : '');
  const text = [body.slice(0, CHAT_LIMITS.answerLength), notes].filter(Boolean).join('\n\n');
  const refs = chatRefs(text, state, ctx.now().getTime());
  return { id: randomUUID().slice(0, 8), role: 'agent', text, at: ctx.now().toISOString(), ...extra, ...(refs.length ? { refs } : {}), ...(changes.length ? { changes } : {}) };
}

const OWNER: Who = { by: 'owner', agentId: null, agentName: null, keyName: null };

/** Makes a task change: a new task (its key is returned), or the fields changed on one, unless they changed since. */
async function applyTaskChange(ctx: Ctx, project: string, change: ChatTaskChange, at: string): Promise<string | null> {
  const { bodyAppend, ...fields } = change.fields;
  const input: TaskInput = { ...fields, priority: fields.priority, points: fields.points };
  if (!change.key) return (await addOwnerTask(ctx, project, input)).key;
  const task = await ctx.store.getTask(taskId(project, change.key));
  if (!task) throw new HttpError(404, `${change.key} is gone`);
  const now: Record<string, unknown> = { title: task.title, status: task.status, priority: task.priority ?? 'normal', group: task.group, loop: task.loop ?? null, points: task.points ?? null, type: task.type, note: task.note };
  for (const [name, was] of Object.entries(change.before ?? {})) {
    if ((now[name] ?? null) !== (was ?? null)) throw new HttpError(409, `${change.key}'s ${name} changed since this was written: ask for the change again`);
  }
  if (bodyAppend) input.body = task.body?.trim() ? `${task.body.trimEnd()}\n\n${bodyAppend}` : bodyAppend;
  await ctx.store.putTask(applyInput(task, project, task.key, input, OWNER, at));
  return null;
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
  let created: string | null = null;
  if (input.action === 'apply') {
    if (change.kind === 'loop-instructions') {
      const loop = await ctx.store.getLoop(change.loop);
      if (!loop) throw new HttpError(404, `The loop ${change.loopName} is gone`);
      if (loop.instructionsRev !== change.baseRev) {
        throw new HttpError(409, `${change.loopName}'s instructions changed since this was written (revision ${change.baseRev}, now ${loop.instructionsRev}): ask for the change again`);
      }
      await ctx.store.putLoop({ ...withInstructions(loop, change.text, 'owner', at), updatedAt: at });
    } else {
      created = await applyTaskChange(ctx, found.project, change, at);
    }
  }
  const done: ChatChange = { ...change, status: input.action === 'apply' ? 'applied' : 'dismissed', doneAt: at, doneBy: owner.login, ...(created ? { created } : {}) };
  const next: ChatThread = {
    ...thread,
    messages: thread.messages.map((m) => (m.id === message.id ? { ...m, changes: m.changes!.map((c) => (c.id === change.id ? done : c)) } : m)),
  };
  await ctx.store.putTaskProject(withThread(found, next));
  return ok({ thread: next, change: done });
};

// ---- The cloud ----

/** The API key cloud answers run on: the Chat tab's, else the site's ANTHROPIC_API_KEY. */
export async function cloudKey(ctx: Ctx): Promise<{ key: string; from: 'tab' | 'site' } | null> {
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

interface Dispatched {
  thread: ChatThread;
  delivery: string;
  cloud: boolean;
  /** The inbox message that carries it to a PC. */
  message: AgentMessage | null;
}

/**
 * Adds the question to the thread and sends it: to a PC's inbox, or to wait for the cloud (the page asks
 * POST /chat/cloud). Throws when nothing can answer it. Saves nothing: the caller does.
 */
async function dispatch(ctx: Ctx, project: string, thread: ChatThread, question: ChatMessage, where: ChatWhere): Promise<Dispatched> {
  const now = ctx.now();
  const at = now.toISOString();
  const agent = where === 'cloud' ? null : await answerer(ctx, project, thread.machine);
  if (!agent) {
    const noPc = `No PC can answer for ${project}: that takes a PC with a session of the project and messages on (agentctl install --allow-messages)`;
    if (where === 'pc') throw new HttpError(409, noPc);
    if (!(await cloudKey(ctx))) {
      throw new HttpError(409, where === 'cloud' ? 'The cloud needs an API key: set one in Settings on the Chat tab' : `${noPc}, and the cloud needs an API key (Settings on the Chat tab)`);
    }
    const why = where === 'cloud' ? '' : ' (no PC with a session of the project is on)';
    return {
      thread: {
        ...thread,
        messages: [...thread.messages, question],
        pending: { question: question.id, askedAt: at, machine: CHAT_CLOUD, agentId: '', messageId: '', startedAt: null, cloud: true },
        failed: null,
        updatedAt: at,
        sessionId: null,
        machine: null,
      },
      delivery: `Asked in the cloud${why}: Claude answers from the manager's state, without the project's files.`,
      cloud: true,
      message: null,
    };
  }
  const message: AgentMessage = {
    id: randomUUID(),
    agentId: agent.id,
    machine: agent.machine,
    keyName: agent.keyName,
    text: `Chat question for ${project}`,
    from: question.by ?? thread.by,
    createdAt: at,
    expiresAt: new Date(now.getTime() + CHAT_LIMITS.pickUpMs).toISOString(),
    status: 'pending',
    doneAt: null,
    reason: null,
    chat: { project, thread: thread.id, question: question.id },
  };
  // A follow-up on another PC can't resume the session that answered before.
  const samePc = thread.machine === agent.machine;
  return {
    thread: {
      ...thread,
      messages: [...thread.messages, question],
      pending: { question: question.id, askedAt: at, machine: agent.machine, agentId: agent.id, messageId: message.id, startedAt: null },
      failed: null,
      updatedAt: at,
      ...(samePc ? {} : { sessionId: null, machine: null }),
    },
    delivery: `Asked on ${agent.machine}: a read-only session there answers from the project's folder, usually within a minute or two.`,
    cloud: false,
    message,
  };
}

/** The queued messages as one question, the latest's "where" for all. */
function fromQueue(queue: ChatQueued[]): { question: ChatMessage; where: ChatWhere } | null {
  const last = queue.at(-1);
  if (!last) return null;
  const text = queue.map((q) => q.text).join('\n\n').slice(0, CHAT_LIMITS.questionLength * 2);
  return { question: { id: randomUUID().slice(0, 8), role: 'user', text, at: last.at, by: last.by }, where: last.where };
}

/** The thread, its question settled: with the queue sent as the next question, if it has one. Saves it. */
async function saveAndDrain(ctx: Ctx, found: TaskProject, thread: ChatThread): Promise<ChatThread> {
  const next = fromQueue(thread.pending ? [] : (thread.queue ?? []));
  if (!next) {
    await ctx.store.putTaskProject(withThread(found, thread));
    return thread;
  }
  const emptied = { ...thread, queue: [] };
  let sent: Dispatched;
  try {
    sent = await dispatch(ctx, found.project, emptied, next.question, next.where);
  } catch (e) {
    const failed = { ...emptied, messages: [...emptied.messages, next.question], failed: (e as Error).message, updatedAt: ctx.now().toISOString() };
    await ctx.store.putTaskProject(withThread(found, failed));
    return failed;
  }
  await ctx.store.putTaskProject(withThread(found, sent.thread));
  if (sent.message) await ctx.store.putMessage(sent.message);
  return sent.thread;
}

/** POST /api/v1/chat {"project","thread"?,"text"}: the person asks; the question goes to a PC's inbox, or the cloud. While one waits, it's queued. */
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
  const thread: ChatThread = input.thread
    ? settle(threadOr404(found, input.thread), now.getTime())
    : { id: randomUUID().slice(0, 8), title: chatTitle(input.text), by: owner.login, createdAt: at, updatedAt: at, messages: [], pending: null, failed: null, sessionId: null, machine: null };
  const text = maskSecrets(input.text);
  const where = input.where ?? 'auto';
  if (thread.pending) {
    const queue = thread.queue ?? [];
    if (queue.length >= CHAT_LIMITS.queued) throw new HttpError(409, `${CHAT_LIMITS.queued} messages are queued already: wait for the answer, or stop it`);
    const queued: ChatThread = { ...thread, queue: [...queue, { id: randomUUID().slice(0, 8), text, at, by: owner.login, where }], updatedAt: at };
    await ctx.store.putTaskProject(withThread(found, queued));
    return ok({ thread: queued, delivery: 'Queued: it goes out when the answer comes.', queued: true } satisfies ChatAskResponse, 201);
  }
  // Anything still queued (its question failed meanwhile) goes out with this one.
  const all = fromQueue([...(thread.queue ?? []), { id: '', text, at, by: owner.login, where }])!;
  const sent = await dispatch(ctx, found.project, { ...thread, queue: [] }, all.question, where);
  await ctx.store.putTaskProject(withThread(found, sent.thread));
  if (sent.message) await ctx.store.putMessage(sent.message);
  return ok({ thread: sent.thread, delivery: sent.delivery, ...(sent.cloud ? { cloud: true } : {}) } satisfies ChatAskResponse, 201);
};

/** The thread with its waiting question stopped: a late answer to it is dropped. */
function stopped(thread: ChatThread, at: string): ChatThread {
  if (!thread.pending) return thread;
  return { ...thread, pending: null, failed: CHAT_STOPPED, stopped: thread.pending.question, updatedAt: at };
}

/** The inbox message carrying a question no PC picked up yet is called off. */
async function callOff(ctx: Ctx, thread: ChatThread, at: string): Promise<void> {
  const p = thread.pending;
  if (!p?.messageId || p.startedAt) return;
  const m = await ctx.store.getMessage(p.machine, p.messageId);
  if (m?.status === 'pending') await ctx.store.putMessage({ ...m, status: 'failed', doneAt: at, reason: 'Stopped on the Chat tab' });
}

/** POST /api/v1/chat/stop {"project","thread"}: stops the question waiting; the queued messages come back for the input box. */
export const stopChat: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const found = await projectOf(ctx, str(raw, 'project', 200));
  const thread = threadOr404(found, str(raw, 'thread', 64));
  const at = ctx.now().toISOString();
  await callOff(ctx, thread, at);
  const queued = (thread.queue ?? []).map((q) => q.text);
  const next = { ...stopped(thread, at), queue: [] };
  await ctx.store.putTaskProject(withThread(found, next));
  return ok({ thread: next, queued } satisfies ChatStopResponse);
};

/** POST /api/v1/chat/unqueue {"project","thread","id"}: takes a queued message out. */
export const unqueueChat: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const found = await projectOf(ctx, str(raw, 'project', 200));
  const thread = threadOr404(found, str(raw, 'thread', 64));
  const id = str(raw, 'id', 64);
  const next = { ...thread, queue: (thread.queue ?? []).filter((q) => q.id !== id) };
  await ctx.store.putTaskProject(withThread(found, next));
  return ok({ thread: next });
};

/**
 * POST /api/v1/chat/edit {"project","thread","message","text","where"?}: the person rewrites a question of theirs.
 * The chat goes back to it (what came after is dropped, a question waiting is stopped) and asks it again, in a fresh session.
 */
export const editChat: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, MAX_BODY) ?? {}) as Record<string, unknown>;
  const input: ChatEditInput = {
    project: str(raw, 'project', 200),
    thread: str(raw, 'thread', 64),
    message: str(raw, 'message', 64),
    text: str(raw, 'text', CHAT_LIMITS.questionLength),
    where: CHAT_WHERE.includes(raw.where as ChatWhere) ? (raw.where as ChatWhere) : 'auto',
  };
  const found = await projectOf(ctx, input.project);
  const thread = threadOr404(found, input.thread);
  const index = thread.messages.findIndex((m) => m.id === input.message);
  if (index < 0 || thread.messages[index]!.role !== 'user') throw new HttpError(404, 'No such question in this chat');
  const at = ctx.now().toISOString();
  await callOff(ctx, thread, at);
  // The session that answered has seen what came after: the chat starts a fresh one, from the chat so far.
  const back: ChatThread = {
    ...stopped(thread, at),
    messages: thread.messages.slice(0, index),
    failed: null,
    sessionId: null,
    machine: null,
    queue: [],
    ...(index === 0 ? { title: chatTitle(input.text) } : {}),
  };
  const question: ChatMessage = { id: randomUUID().slice(0, 8), role: 'user', text: maskSecrets(input.text), at, by: owner.login };
  const sent = await dispatch(ctx, found.project, back, question, input.where ?? 'auto');
  await ctx.store.putTaskProject(withThread(found, sent.thread));
  if (sent.message) await ctx.store.putMessage(sent.message);
  return ok({ thread: sent.thread, delivery: sent.delivery, ...(sent.cloud ? { cloud: true } : {}) } satisfies ChatAskResponse);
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
  return ok({ ok: true, thread: await saveAndDrain(ctx, now, next) });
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
  await saveAndDrain(ctx, found, next);
}

const RULES =
  `- Answer what was asked, from the manager's state below and, when it helps, the project's own files (plans, task files, code). ` +
  `Where neither says, say so; never guess.\n` +
  `- Be short and plain, as in a chat: a few sentences, or a short list. Markdown is fine. No preamble.\n` +
  `- Name the tasks, loops, sessions, feedback requests and assets you mention by their tag, exactly as listed below: [[task:T-12]], ` +
  `[[loop:<id>]], [[agent:<id>]], [[feedback:<id>]], [[asset:<id>]]. The page shows each tag as a badge that opens it, so don't repeat its name beside it ` +
  `(a task's title may follow its tag); an asset's tag also shows its picture, or plays its sound or video, under your answer. ` +
  `Use only tags listed below.\n` +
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
  (m.changes ?? [])
    .map((c) => {
      const what = c.kind === 'loop-instructions' ? `new instructions for [[loop:${c.loop}]]` : c.key ? `a change to [[task:${c.key}]]` : `a new task, "${c.title}"${c.created ? ` (now [[task:${c.created}]])` : ''}`;
      return `\n(You proposed ${what}: ${c.status === 'proposed' ? 'not applied yet' : c.status}.)`;
    })
    .join('');

const TASKS_RULE =
  `- You may add and edit tasks on the Tasks tab: the person turned that on. Do it only when they ask, or agree to one you suggested. ` +
  `For each task, end your answer with a block: a line [[change:task]], one JSON object, and a line [[/change]]. ` +
  `To add a task: {"title": "...", "body": "<Markdown: what it is, and how to tell it's done>", and when known "priority" (${TASK_PRIORITIES.join(', ')}), ` +
  `"group", "loop" (a loop's name, for the loop that should work it), "points" (${TASK_POINTS.join(', ')}), "type" (${WORK_TYPES.join(', ')})}. ` +
  `To change one: {"key": "T-12", and only the fields that change: "title", "status" (${TASK_STATUSES.join(', ')}), "priority", "group", "loop", "points", "type", "note", ` +
  `or "bodyAppend": text added to its description}. You don't see task descriptions, so never replace one: add to it with bodyAppend. ` +
  `Each block is applied only when the person clicks Apply: say it's ready to apply, not that it's done.`;

/** For a capability that's off: what to say when the person asks for it. */
const OFF_RULE = (what: string, setting: string) =>
  `- If the person asks you to ${what}, say you can once they turn on "${setting}" in Settings on the Chat tab, then ask again.`;

const NO_TOOLS_RULE =
  `- Make a change only with a [[change:...]] block: don't edit files, run agentctl or try any other way, which you can't from here.`;

/** The rules a chat answers by: with a line for each capability, on or off. */
function chatRules(cloud: boolean, settings: ChatSettings): string {
  const lines = [cloud ? CLOUD_RULES : RULES];
  lines.push(can(settings, 'loop-instructions') ? LOOP_INSTRUCTIONS_RULE : OFF_RULE("change a loop's instructions", CHAT_CAPABILITY_INFO['loop-instructions'].title));
  lines.push(can(settings, 'tasks') ? TASKS_RULE : OFF_RULE('add or change tasks', CHAT_CAPABILITY_INFO.tasks.title));
  if (CHAT_CAPABILITIES.some((c) => can(settings, c))) lines.push(NO_TOOLS_RULE);
  return lines.join('\n');
}

/** The rules for the capabilities on, for a resumed session (it had the rules from its start, maybe with others on). */
function capabilityRules(settings: ChatSettings): string {
  const lines = [can(settings, 'loop-instructions') ? LOOP_INSTRUCTIONS_RULE : '', can(settings, 'tasks') ? TASKS_RULE : ''].filter(Boolean);
  return lines.length ? `## Rules now (these replace any earlier ones about changes)\n${[...lines, NO_TOOLS_RULE].join('\n')}\n\n` : '';
}

/** What the session is asked: who it is, the rules, the state now, the thread so far (new sessions only) and the question. */
export function chatPrompt(project: string, thread: ChatThread, question: ChatMessage, facts: string, resumed: boolean, at: string, cloud = false, settings: ChatSettings = CHAT_SETTINGS_DEFAULT): string {
  const state = `## The manager's state of ${project} now (${at.slice(0, 16).replace('T', ' ')} UTC)\n${facts}`;
  // A resumed session has the rules from its start: those turned on since come again.
  if (resumed) return `${capabilityRules(settings)}${state}\n\n## The person's next question\n${question.text}`;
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
  if (thread.stopped === input.question) throw new HttpError(409, 'The person stopped this question');
  const at = ctx.now().toISOString();
  let next: ChatThread;
  if (input.text) {
    const answer = await answerMessage(ctx, found.project, input.text, { machine: input.machine, seconds: input.seconds ?? null });
    next = { ...thread, messages: [...thread.messages, answer], pending: null, failed: null, updatedAt: at, sessionId: input.sessionId ?? null, machine: input.sessionId ? input.machine : null };
  } else {
    next = { ...thread, pending: null, failed: maskSecrets(input.failed!), updatedAt: at };
  }
  return ok({ ok: true, thread: await saveAndDrain(ctx, found, next) });
};

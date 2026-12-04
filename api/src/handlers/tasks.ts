// Tasks: each project's backlog (shared/src/tasks.ts). Agents add and move tasks with a machine key
// (agentctl tasks); the owner does too from the Tasks tab. A task is found by its project and key,
// or by its source for an import run again, so sending one twice changes it instead of adding another.
// Starting a story that begins with a task's key ("O-008: ...") moves a New task to In progress.

import { createHash } from 'node:crypto';
import {
  AUTO_TASK_PREFIX,
  LIMITS,
  TASK_LIMITS,
  maskSecrets,
  normalizeTaskKey,
  taskKeyNumber,
  taskKeyOf,
  validateTask,
  validateTaskImport,
  type Agent,
  type Task,
  type TaskDetailResponse,
  type TaskImportResponse,
  type TaskInput,
  type TaskStatus,
  type TaskSummary,
  type TasksResponse,
  type TaskWriteResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, fail, ok, publicOrigin, query, readJson, type Ctx, type Handler, type Req } from '../http';

/** An import carries up to TASK_LIMITS.importTasks bodies. */
const IMPORT_BYTES = 8 * 1024 * 1024;

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** One task per project and key, whatever their case. */
export function taskId(project: string, key: string): string {
  return createHash('sha256').update(`${fold(project)}\n${fold(key)}`).digest('hex').slice(0, 32);
}

export function taskPage(origin: string, project: string, key: string): string {
  return `${origin}/tasks?${new URLSearchParams({ project, task: key })}`;
}

/** Who is changing a task: an agent (with its session), a machine key alone, or the owner. */
interface Who {
  by: string;
  agentId: string | null;
  agentName: string | null;
  keyName: string | null;
}

/** The caller: the owner (signed in, from the site) or a machine key, with the session it names. */
async function caller(req: Req, ctx: Ctx, agentId: string | undefined): Promise<{ who: Who; agent: Agent | null }> {
  if (!req.headers.get('x-agent-manager-key')) {
    requireOwnerWrite(req, ctx);
    return { who: { by: 'owner', agentId: null, agentName: null, keyName: null }, agent: null };
  }
  const key = await requireKey(req, ctx);
  const agent = agentId ? await ctx.store.getAgent(agentId) : null;
  if (agentId && !agent) throw new HttpError(404, `No agent with id ${agentId}: report it first (POST /api/v1/report), or leave agentId out`);
  return {
    who: { by: agent?.name ?? key.name, agentId: agent?.id ?? null, agentName: agent?.name ?? null, keyName: key.name },
    agent,
  };
}

const mask = (v: string | null | undefined) => (v ? maskSecrets(v) : (v ?? null));

/** The project's tasks, from the list (no bodies). */
async function projectTasks(ctx: Ctx, project: string): Promise<TaskSummary[]> {
  return (await ctx.store.listTasks(TASK_LIMITS.listed)).filter((t) => fold(t.project) === fold(project));
}

/** The next free T-<n> in a project. */
function nextKey(taken: Iterable<string>): string {
  let max = 0;
  for (const key of taken) if (key.startsWith(`${AUTO_TASK_PREFIX}-`)) max = Math.max(max, taskKeyNumber(key));
  return `${AUTO_TASK_PREFIX}-${max + 1}`;
}

/** Status changes set when it started and finished, and add a step to its history. */
function withStatus(task: Task, status: TaskStatus, who: Who, note: string | null, at: string): Task {
  if (task.status === status && task.history.length) return task;
  const history = [...task.history, { at, status, by: who.by, ...(note ? { note } : {}) }].slice(-TASK_LIMITS.historyKept);
  return {
    ...task,
    status,
    history,
    startedAt: status === 'doing' ? at : task.startedAt,
    doneAt: status === 'done' || status === 'dropped' ? at : null,
  };
}

/** What a task becomes with `input` applied; fields left out keep what they were. */
function applyInput(existing: Task | null, project: string, key: string, input: TaskInput, who: Who, at: string): Task {
  const title = input.title ? maskSecrets(input.title) : existing?.title;
  if (!title) throw new HttpError(400, `title is required for a new task (${key} isn't one of ${project}'s tasks yet)`);
  const body = input.body !== undefined ? mask(input.body) : (existing?.body ?? null);
  const note = input.note !== undefined ? mask(input.note) : (existing?.note ?? null);
  const base: Task = {
    id: existing?.id ?? taskId(project, key),
    project: existing?.project ?? project,
    key: existing?.key ?? key,
    title,
    body,
    bodyChars: body?.length ?? 0,
    status: existing?.status ?? input.status ?? 'new',
    type: input.type !== undefined ? input.type : (existing?.type ?? null),
    group: input.group !== undefined ? mask(input.group) : (existing?.group ?? null),
    source: input.source !== undefined ? input.source : (existing?.source ?? null),
    note,
    agentId: who.agentId,
    agentName: who.agentName,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
    startedAt: existing?.startedAt ?? null,
    doneAt: existing?.doneAt ?? null,
    history: existing?.history ?? [],
    keyName: existing ? existing.keyName : who.keyName,
  };
  return withStatus(base, input.status ?? base.status, who, input.note ? note : null, at);
}

/** Whether a change would alter anything people see (who and when aside). */
function sameTask(a: Task, b: Task): boolean {
  const fields: (keyof Task)[] = ['title', 'body', 'status', 'type', 'group', 'source', 'note'];
  return fields.every((f) => a[f] === b[f]);
}

/** POST /api/v1/tasks: add a task, or change the one with this key. */
export const saveTask: Handler = async (req, ctx) => {
  const result = validateTask(readJson(req, LIMITS.reportBytes * 2));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const { who, agent } = await caller(req, ctx, input.agentId);
  const project = input.project ?? agent?.project ?? null;
  if (!project) return fail(400, 'project is required: the game or app the task belongs to (agentctl tasks takes --game)');

  const at = ctx.now().toISOString();
  let key = input.key;
  let existing: Task | null = null;
  if (key) existing = await ctx.store.getTask(taskId(project, key));
  else if (input.source) {
    const match = (await projectTasks(ctx, project)).find((t) => t.source === input.source);
    if (match) {
      existing = await ctx.store.getTask(match.id);
      key = match.key;
    }
  }
  if (existing && input.create) {
    return fail(409, `${project} already has ${existing.key} ("${existing.title}"): leave the key out to get the next free one, or change it without --new`);
  }
  key ??= nextKey((await projectTasks(ctx, project)).map((t) => t.key));
  const task = applyInput(existing, project, key, input, who, at);
  if (!input.test && !(existing && sameTask(existing, task))) await ctx.store.putTask(task);
  const body: TaskWriteResponse = {
    ok: true,
    test: Boolean(input.test),
    stored: existing && sameTask(existing, task) ? existing : task,
    created: !existing,
    taskUrl: taskPage(publicOrigin(req, ctx.env), task.project, task.key),
    warnings: result.warnings,
  };
  return ok(body, existing ? 200 : 201);
};

/** POST /api/v1/tasks/import: many tasks of one project, matched by key, then by source. */
export const importTasks: Handler = async (req, ctx) => {
  const result = validateTaskImport(readJson(req, IMPORT_BYTES));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const { who } = await caller(req, ctx, input.agentId);
  const at = ctx.now().toISOString();

  const known = await projectTasks(ctx, input.project);
  const project = known[0]?.project ?? input.project;
  const byKey = new Map(known.map((t) => [fold(t.key), t]));
  const bySource = new Map(known.filter((t) => t.source).map((t) => [t.source!, t]));
  // Keys the import names are taken too, so a task without one never gets a key a later one has.
  const taken = new Set([...known.map((t) => t.key), ...input.tasks.flatMap((t) => (t.key ? [t.key] : []))]);
  const response: TaskImportResponse = { ok: true, test: Boolean(input.test), project, created: [], updated: [], unchanged: [], warnings: result.warnings };
  const seen = new Set<string>();

  for (const item of input.tasks) {
    const summary = (item.key ? byKey.get(fold(item.key)) : undefined) ?? (item.source ? bySource.get(item.source) : undefined);
    const existing = summary ? await ctx.store.getTask(summary.id) : null;
    const key = existing?.key ?? item.key ?? nextKey(taken);
    if (seen.has(fold(key))) {
      response.warnings.push(`${key} was in the import twice: the first one was kept`);
      continue;
    }
    seen.add(fold(key));
    taken.add(key);
    let task: Task;
    try {
      task = applyInput(existing, project, key, item, who, at);
    } catch (e) {
      if (e instanceof HttpError) {
        response.warnings.push(`${key} was left out: ${e.message}`);
        continue;
      }
      throw e;
    }
    if (existing && sameTask(existing, task)) {
      response.unchanged.push(key);
      continue;
    }
    if (!input.test) await ctx.store.putTask(task);
    (existing ? response.updated : response.created).push(key);
  }
  return ok(response);
};

/** GET /api/v1/tasks[?project=...]: every task (or one project's), without bodies. */
export const listTasks: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const params = query(req);
  const project = params.get('project')?.trim();
  const status = params.get('status')?.trim();
  let tasks = await ctx.store.listTasks(TASK_LIMITS.listed + 1);
  const truncated = tasks.length > TASK_LIMITS.listed;
  tasks = tasks.slice(0, TASK_LIMITS.listed);
  if (project) tasks = tasks.filter((t) => fold(t.project) === fold(project));
  if (status) tasks = tasks.filter((t) => t.status === status);
  const body: TasksResponse = { tasks, truncated };
  return ok(body);
};

/** GET /api/v1/tasks/item?id=... or ?project=...&key=...: one task, with its body and history. */
export const taskItem: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const params = query(req);
  const id = params.get('id')?.trim();
  const project = params.get('project')?.trim();
  const key = params.get('key')?.trim();
  if (!id && !(project && key)) return fail(400, 'Give id, or project and key (O-008)');
  const task = await ctx.store.getTask(id ?? taskId(project!, normalizeTaskKey(key!)));
  if (!task) return fail(404, id ? `No task with id ${id}` : `${project} has no task ${normalizeTaskKey(key!)}`);
  const body: TaskDetailResponse = { task };
  return ok(body);
};

/** POST /api/v1/tasks/delete, as the owner: removes a task for good. */
export const deleteTask: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const body = readJson(req, 4096) as { id?: unknown };
  if (typeof body?.id !== 'string' || !/^[0-9a-f]{32}$/.test(body.id)) return fail(400, 'id is required: the task to delete');
  await ctx.store.deleteTask(body.id);
  return ok({ ok: true });
};

/**
 * A session started a story that begins with a task's key: a New task of its project goes to In
 * progress, named for the session. Best effort: a report never fails over it.
 */
export async function startTaskForStory(ctx: Ctx, agent: Agent, at: string): Promise<void> {
  const key = taskKeyOf(agent.story);
  if (!key || !agent.project) return;
  try {
    const task = await ctx.store.getTask(taskId(agent.project, key));
    if (!task || task.status !== 'new') return;
    const who: Who = { by: agent.name, agentId: agent.id, agentName: agent.name, keyName: agent.keyName };
    await ctx.store.putTask({ ...withStatus(task, 'doing', who, null, at), agentId: agent.id, agentName: agent.name, updatedAt: at });
  } catch {
    // The task stays where it was; the agent can move it with agentctl tasks start.
  }
}

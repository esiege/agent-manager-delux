// Start task, on a task's page (shared/src/taskStart.ts): the owner starts an open task in a session
// of its own, past the loops. The task goes to In progress marked as in its own session, so no loop
// takes it; the PC gets the order with its heartbeat, opens a session in the project's folder and
// says how that went. When it can't, the task goes back to what it was.

import { randomUUID } from 'node:crypto';
import {
  TASK_LEVEL_ENGINE,
  checkLoopRunSettings,
  isOpenStatus,
  maskSecrets,
  type Task,
  type TaskStart,
  type TaskStartMachine,
  type TaskStartOrder,
  type TaskStartResponse,
  type TaskStartsResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, query, readJson, type Ctx, type Handler } from '../http';
import { cantStart } from './loopDrafts';
import { cappedOn, subscriptionFor } from './subscriptions';
import { giveOwnSession, takeOwnSessionBack, type Who } from './tasks';

/** Starts kept, newest first. */
const STARTS_KEPT = 60;
/** An order the PC hasn't acted on goes again after this: agentctl opens no second session for it. */
const RESEND_MS = 3 * 60_000;
/** Past this with no word from the PC, starting it has failed. */
const START_WAIT_MS = 10 * 60_000;
/** PCs with a session of the project this recently are offered. */
const PROJECT_SINCE_MS = 30 * 86_400_000;

const OWNER: Who = { by: 'owner', agentId: null, agentName: null, keyName: null };
const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** Marks a start failed, and puts its task back for the loops. */
async function failStart(ctx: Ctx, start: TaskStart, reason: string): Promise<TaskStart> {
  const at = ctx.now().toISOString();
  await takeOwnSessionBack(ctx, start, OWNER, at);
  return { ...start, status: 'failed', reason, at };
}

/** The starts, with those that waited too long failed (or opened, when a session worked the task since). */
async function settledStarts(ctx: Ctx): Promise<TaskStart[]> {
  const starts = await ctx.store.getTaskStarts();
  const now = ctx.now();
  const late = (s: TaskStart) => s.status === 'asked' && now.getTime() - Date.parse(s.askedAt) >= START_WAIT_MS;
  if (!starts.some(late)) return starts;
  const out: TaskStart[] = [];
  for (const s of starts) {
    if (!late(s)) {
      out.push(s);
      continue;
    }
    const task = await ctx.store.getTask(s.taskId);
    if (task?.workedAt && task.workedAt > s.askedAt) out.push({ ...s, status: 'opened', at: now.toISOString() });
    else
      out.push(
        await failStart(
          ctx,
          s,
          s.sentAt
            ? `${s.machine} was sent it but never said it opened a session: try again. If it keeps happening, check that agentctl there is up to date, with messages on`
            : `${s.machine} didn't pick it up within 10 minutes: is it on, with a session open so its heartbeat runs?`,
        ),
      );
  }
  await ctx.store.putTaskStarts(out);
  return out;
}

/** The PCs with sessions of the project, the one that worked on it last first, and whether each can open one now. */
async function machinesFor(ctx: Ctx, project: string): Promise<TaskStartMachine[]> {
  const now = ctx.now();
  const last = new Map<string, string>();
  for (const a of await ctx.store.listAgentsSeenSince(new Date(now.getTime() - PROJECT_SINCE_MS).toISOString())) {
    if (a.kind !== 'claude-code' || a.parentId || fold(a.project) !== fold(project)) continue;
    if (a.lastReportAt > (last.get(a.machine) ?? '')) last.set(a.machine, a.lastReportAt);
  }
  const known = new Map((await ctx.store.listMachines()).filter((m) => m.kind === 'claude-code').map((m) => [m.machine, m]));
  const out: TaskStartMachine[] = [];
  for (const [machine] of [...last].sort((a, b) => b[1].localeCompare(a[1]))) {
    let why = cantStart(machine, known.get(machine), now);
    const capped = why === null ? await cappedOn(ctx, machine) : null;
    if (capped && !capped.room) why = `Every account on ${machine} has used up its limit${capped.until ? ` until ${capped.until.slice(0, 16).replace('T', ' ')} UTC` : ''}: wait for a reset, or sign another one in (Subscriptions tab)`;
    out.push({ machine, canStart: why === null, why, ...(capped?.room ? { capped } : {}) });
  }
  return out;
}

/** GET /api/v1/tasks/start?id=, as the owner: the task's latest start, and the PCs that can start it. */
export const taskStarts: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const task = await ctx.store.getTask(query(req).get('id')?.trim() ?? '');
  if (!task) throw new HttpError(404, 'No such task');
  const start = (await settledStarts(ctx)).find((s) => s.taskId === task.id) ?? null;
  const body: TaskStartsResponse = { start, machines: isOpenStatus(task.status) ? await machinesFor(ctx, task.project) : [] };
  return ok(body);
};

/** The model and effort of the level the person picked; a suggested level doesn't count. */
function runSettingsOf(task: Task) {
  if (!task.level) return null;
  const { model, effort } = TASK_LEVEL_ENGINE[task.level];
  const checked = checkLoopRunSettings({ model, effort });
  return checked.ok ? checked.value : null;
}

/** POST /api/v1/tasks/start, as the owner: starts an open task in a new session, past the loops. */
export const askTaskStart: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const task = await ctx.store.getTask(typeof raw.id === 'string' ? raw.id : '');
  if (!task) throw new HttpError(404, 'No such task');
  return ok(await startInOwnSession(ctx, task, owner.login, typeof raw.machine === 'string' ? raw.machine.trim() : ''));
};

/** Starts an open task in a new session on `wanted`, or else on the best PC that can. Throws why it can't. */
export async function startInOwnSession(ctx: Ctx, task: Task, by: string, wanted = ''): Promise<TaskStartResponse> {
  if (!isOpenStatus(task.status)) throw new HttpError(409, `${task.key} is finished: move it back to New to start it again`);
  const starts = await settledStarts(ctx);
  const going = starts.find((s) => s.taskId === task.id && s.status === 'asked');
  if (going) throw new HttpError(409, `${task.key} is being started on ${going.machine} already`);

  const machines = await machinesFor(ctx, task.project);
  const pc = wanted ? machines.find((m) => fold(m.machine) === fold(wanted)) : (machines.find((m) => m.canStart && !m.capped) ?? machines.find((m) => m.canStart) ?? machines[0]);
  if (!pc) throw new HttpError(409, `${wanted || 'No PC'} has had ${wanted ? 'no' : 'a'} session of ${task.project} in the last 30 days: open one there first, so it knows the project's folder`);
  if (pc.why) throw new HttpError(409, pc.why);
  // A cap is there to hold back loops: the person's own start goes past it, while the account has room.
  const pastCap = Boolean(pc.capped);

  const at = ctx.now().toISOString();
  const start: TaskStart = {
    id: randomUUID().slice(0, 12),
    taskId: task.id,
    project: task.project,
    key: task.key,
    machine: pc.machine,
    by,
    askedAt: at,
    sentAt: null,
    status: 'asked',
    reason: null,
    at: null,
    runSettings: runSettingsOf(task),
    ...(pastCap ? { pastCap } : {}),
    before: { status: task.status, ...(task.ownSession ? { ownSession: task.ownSession } : {}) },
  };
  const next = await giveOwnSession(ctx, task, { start: start.id, at, machine: pc.machine }, OWNER);
  await ctx.store.putTaskStarts([start, ...starts].slice(0, STARTS_KEPT));
  return { task: next, start };
}

/** For a heartbeat: the tasks this PC is to open a session for (each sent again after a few minutes until it answers). */
async function taskStartOrdersFor(ctx: Ctx, machine: string): Promise<TaskStartOrder[]> {
  const now = ctx.now();
  const due = (s: TaskStart) => s.machine === machine && s.status === 'asked' && (!s.sentAt || now.getTime() - Date.parse(s.sentAt) >= RESEND_MS);
  let starts = await settledStarts(ctx);
  if (!starts.some(due)) return [];
  // The person took it back (moved it to New, finished or deleted it) before the PC got to it.
  const kept: TaskStart[] = [];
  for (const s of starts) {
    const gone = due(s) && (await ctx.store.getTask(s.taskId))?.ownSession?.start !== s.id;
    kept.push(gone ? { ...s, status: 'failed', reason: 'The task was moved before its session opened', at: now.toISOString() } : s);
  }
  starts = kept;
  // On the best plan set up on this PC, as a new loop.
  const picked = starts.some(due) ? await subscriptionFor(ctx, machine) : null;
  // Every account at the person's cap: the one with the most room left, as a cap only holds back loops.
  const past = picked && 'error' in picked ? (await cappedOn(ctx, machine))?.room : null;
  const orders: TaskStartOrder[] = [];
  const out: TaskStart[] = [];
  for (const s of starts) {
    if (!due(s) || !picked) {
      out.push(s);
      continue;
    }
    const on = 'id' in picked ? picked.id : past?.id;
    if (on) {
      orders.push({ start: s.id, project: s.project, key: s.key, runSettings: s.runSettings, subscription: on });
      out.push({ ...s, sentAt: now.toISOString(), subscription: on, pastCap: 'error' in picked });
    } else out.push(await failStart(ctx, s, 'error' in picked ? picked.error : 'No account to run it on'));
  }
  await ctx.store.putTaskStarts(out);
  return orders;
}

/** The same, best effort: a heartbeat never fails over it. */
export async function taskStartOrdersSafe(ctx: Ctx, machine: string, test: boolean): Promise<TaskStartOrder[]> {
  if (test) return [];
  try {
    return await taskStartOrdersFor(ctx, machine);
  } catch (e) {
    console.error(`Reading the tasks to start failed: ${(e as Error).message}`);
    return [];
  }
}

/** POST /api/v1/tasks/start-ack, with a machine key: the PC opened the session, or couldn't. */
export const taskStartAck: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const status = raw.status === 'opened' || raw.status === 'failed' ? raw.status : null;
  if (typeof raw.start !== 'string' || typeof raw.machine !== 'string' || !status) throw new HttpError(400, 'start, machine and status (opened or failed) are required');
  const starts = await ctx.store.getTaskStarts();
  const start = starts.find((s) => s.id === raw.start && s.machine === raw.machine);
  if (!start) throw new HttpError(404, 'No such task to start on this PC');
  const reason = typeof raw.reason === 'string' ? maskSecrets(raw.reason.slice(0, 300)) : 'no reason given';
  const next: TaskStart = status === 'opened' ? { ...start, status, reason: null, at: ctx.now().toISOString() } : await failStart(ctx, start, reason);
  await ctx.store.putTaskStarts(starts.map((s) => (s.id === start.id ? next : s)));
  return ok({ ok: true });
};

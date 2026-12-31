// Effort points (shared/src/tasks.ts, TASK_POINTS): every task should have them, and metrics count
// them instead of tasks. A task that comes in without (an import, an older agentctl) gets guessed:
// its project's document notes it, and a while later the heartbeat of a PC with a session of the
// project gets an order to run agentctl tasks estimate there, with no window. That reads the tasks
// with no points (GET /tasks/unestimated), asks Claude Code for a guess at each from its title and
// description, sends them back (POST /tasks/points, marked as guesses) and says how it went. The
// person can also ask at once (POST /tasks/estimate) from the Tasks tab.

import {
  JEV_EXCERPT,
  TASK_ESTIMATE,
  TASK_POINTS,
  compareTaskKeys,
  validateTaskEstimateAsk,
  validateTaskEstimateDone,
  validateTaskPoints,
  type TaskEstimateOrder,
  type TaskEstimateState,
  type TaskPoints,
  type TaskPointsResponse,
  type TaskProject,
  type TaskSummary,
  type TaskToEstimate,
  type UnestimatedTasksResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { fail, ok, query, readJson, type Ctx, type Handler } from '../http';
import { projectOf } from './taskProjects';
import { caller, projectTasks } from './tasks';

/** Tasks that came in with no points wait this long, so the ones that come together are guessed together. */
const SETTLE_MS = 10 * 60_000;

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

const EMPTY: TaskEstimateState = { wantedAt: null, asked: false, sentAt: null, machine: null, doneAt: null, set: 0, failed: null };

/** Tasks that should have points and don't: every one but the dropped. */
export const needsPoints = (t: Pick<TaskSummary, 'points' | 'status'>) => !t.points && t.status !== 'dropped';

/** Open ones first (they're next), then the rest, each in key order. */
const estimateOrder = (a: TaskSummary, b: TaskSummary) => Number(a.status === 'done') - Number(b.status === 'done') || compareTaskKeys(a.key, b.key);

async function saveEstimate(ctx: Ctx, p: TaskProject, estimate: TaskEstimateState): Promise<void> {
  await ctx.store.putTaskProject({ ...p, estimate, updatedAt: ctx.now().toISOString() });
}

/**
 * Tasks of a project were saved: when one has no points, its project notes that some wait, so a PC
 * guesses them. Best effort: a save never fails over it.
 */
export async function noteUnestimated(ctx: Ctx, project: string, tasks: readonly Pick<TaskSummary, 'points' | 'status'>[]): Promise<void> {
  if (!tasks.some(needsPoints)) return;
  try {
    const p = await projectOf(ctx, project);
    if (p.estimate?.wantedAt) return;
    await saveEstimate(ctx, p, { ...EMPTY, ...p.estimate, wantedAt: ctx.now().toISOString(), failed: null });
  } catch {
    // The person can still ask from the Tasks tab.
  }
}

/** GET /api/v1/tasks/unestimated?project=X[&limit=N]: the next tasks with no points, and examples to size them by. */
export const unestimatedTasks: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const params = query(req);
  const project = params.get('project')?.trim();
  if (!project) return fail(400, 'project is required');
  const limit = Math.min(TASK_ESTIMATE.batch, Math.max(1, Number(params.get('limit')) || TASK_ESTIMATE.batch));
  const all = await projectTasks(ctx, project);
  const waiting = all.filter(needsPoints).sort(estimateOrder);
  const jev = await ctx.store.getJevSettings();
  const jevOn = Boolean(jev?.points || jev?.levels);
  const max = jevOn ? JEV_EXCERPT : TASK_ESTIMATE.excerpt;
  const tasks: TaskToEstimate[] = [];
  for (const t of waiting.slice(0, limit)) {
    const full = t.bodyChars ? await ctx.store.getTask(t.id) : null;
    const body = full?.body?.replace(/\s+/g, ' ').trim() ?? '';
    tasks.push({
      key: t.key,
      title: t.title,
      type: t.type,
      group: t.group,
      status: t.status,
      excerpt: body ? (body.length > max ? `${body.slice(0, max)}…` : body) : null,
    });
  }
  // Sized by someone, a few of each size, so the guesses match how this project sizes work.
  const sized = all.filter((t) => t.points && !t.pointsGuessed).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const perSize = Math.max(1, Math.ceil(TASK_ESTIMATE.examples / TASK_POINTS.length));
  const examples = TASK_POINTS.flatMap((size) => sized.filter((t) => t.points === size).slice(0, perSize))
    .slice(0, TASK_ESTIMATE.examples)
    .map((t) => ({ key: t.key, title: t.title, type: t.type, points: t.points as TaskPoints }));
  const body: UnestimatedTasksResponse = { project: all[0]?.project ?? project, tasks, remaining: waiting.length, examples, ...(jev && jevOn ? { jev: { points: jev.points, levels: jev.levels } } : {}) };
  return ok(body);
};

/** POST /api/v1/tasks/points: points for many tasks of a project at once. Guesses never replace points someone set. */
export const saveTaskPoints: Handler = async (req, ctx) => {
  const result = validateTaskPoints(readJson(req, 256 * 1024));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  await caller(req, ctx, input.agentId);
  const test = Boolean(input.test);
  const all = await projectTasks(ctx, input.project);
  const byKey = new Map(all.map((t) => [fold(t.key), t]));
  const at = ctx.now().toISOString();
  const set: string[] = [];
  const skipped: string[] = [];
  const levels = new Map(Object.entries(input.levels ?? {}).map(([k, l]) => [fold(k), l]));
  for (const [key, points] of Object.entries(input.points)) {
    const summary = byKey.get(fold(key));
    if (!summary || (input.guessed && summary.points && !summary.pointsGuessed)) {
      skipped.push(key);
      continue;
    }
    const task = await ctx.store.getTask(summary.id);
    if (!task) {
      skipped.push(key);
      continue;
    }
    const { pointsGuessed: _was, ...rest } = task;
    const level = levels.get(fold(key));
    if (!test) await ctx.store.putTask({ ...rest, points: points as TaskPoints, ...(input.guessed ? { pointsGuessed: true } : {}), ...(level ? { jevLevel: level } : {}), updatedAt: at });
    byKey.set(fold(key), { ...summary, points: points as TaskPoints });
    set.push(summary.key);
  }
  const remaining = [...byKey.values()].filter(needsPoints).length;
  if (!test && remaining === 0) {
    const p = await projectOf(ctx, input.project);
    if (p.estimate?.wantedAt) await saveEstimate(ctx, p, { ...p.estimate, wantedAt: null, asked: false });
  }
  const body: TaskPointsResponse = { ok: true, test, project: all[0]?.project ?? input.project, set, skipped, remaining };
  return ok(body);
};

/** POST /api/v1/tasks/estimate, as the owner: guess the points of a project's tasks that have none, at the next heartbeat. */
export const askTaskEstimate: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const result = validateTaskEstimateAsk(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const p = await projectOf(ctx, result.value.project);
  const remaining = (await projectTasks(ctx, p.project)).filter(needsPoints).length;
  if (!remaining) return fail(409, `Every task of ${p.project} has points already`);
  const at = ctx.now().toISOString();
  const estimate: TaskEstimateState = { ...EMPTY, ...p.estimate, wantedAt: p.estimate?.wantedAt ?? at, asked: true, sentAt: null, failed: null };
  await saveEstimate(ctx, p, estimate);
  return ok({ ok: true, project: p.project, remaining, estimate });
};

/** POST /api/v1/tasks/estimate-done, with a machine key: how the estimate went. */
export const taskEstimateDone: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateTaskEstimateDone(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const p = await projectOf(ctx, input.project);
  const remaining = (await projectTasks(ctx, p.project)).filter(needsPoints).length;
  const at = ctx.now().toISOString();
  // Some still wait (more came, or some failed): the next order goes out once they've settled again.
  await saveEstimate(ctx, p, { ...EMPTY, ...p.estimate, wantedAt: remaining ? at : null, asked: false, doneAt: at, set: input.set, failed: input.failed ?? null });
  return ok({ ok: true, remaining });
};

/**
 * The estimates this PC should run: projects with tasks that have no points, where one of the PC's
 * sessions is (`projects`, as its sessions name them), once they've settled or the person asked,
 * and no other PC got the order in the last while.
 */
export async function taskEstimateOrdersFor(ctx: Ctx, machine: string, projects: readonly (string | null)[], test: boolean): Promise<TaskEstimateOrder[]> {
  const here = new Set(projects.filter(Boolean).map(fold));
  if (!here.size) return [];
  const now = ctx.now().getTime();
  const orders: TaskEstimateOrder[] = [];
  for (const p of await ctx.store.listTaskProjects()) {
    const e = p.estimate;
    if (!e?.wantedAt || !here.has(fold(p.project))) continue;
    if (!e.asked && now - Date.parse(e.wantedAt) < SETTLE_MS) continue;
    if (e.sentAt && now - Date.parse(e.sentAt) < TASK_ESTIMATE.retryMinutes * 60_000) continue;
    orders.push({ project: p.project });
    if (!test) await saveEstimate(ctx, p, { ...e, sentAt: new Date(now).toISOString(), machine });
  }
  return orders;
}

/** Each heartbeat checks for estimates to run: a failure here never fails the heartbeat. */
export async function taskEstimateOrdersSafe(ctx: Ctx, machine: string, projects: readonly (string | null)[], test: boolean): Promise<TaskEstimateOrder[]> {
  try {
    return await taskEstimateOrdersFor(ctx, machine, projects, test);
  } catch {
    return [];
  }
}

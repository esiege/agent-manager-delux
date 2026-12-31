// Reporting's Jev tab (shared/src/jev.ts): which functions Jev has, and the decisions it and Claude
// made. A switch turns on only while a PC has a Jev key; what the switches change is in
// taskPoints.ts (the estimator's tasks) and withJev (the levels Jev gave).

import { randomUUID } from 'node:crypto';
import {
  JEV_BASELINE_DAYS,
  JEV_KEY,
  JEV_LIMITS,
  JEV_MAX_DAYS,
  JEV_OFF,
  claudeTokensPer,
  readJevRunsInput,
  readJevSettingsInput,
  type JevResponse,
  type JevRun,
  type JevSettings,
  type TaskSummary,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { fail, ok, query, readJson, type Ctx, type Handler } from '../http';

const DAY_MS = 86_400_000;

const machinesWithKey = async (ctx: Ctx): Promise<string[]> => [...new Set((await ctx.store.listMachines()).filter((m) => m.jev).map((m) => m.machine))].sort();

/** GET /api/v1/jev?days=N, as the owner. */
export const jevReport: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const days = Math.min(JEV_MAX_DAYS, Math.max(1, Math.ceil(Number(query(req).get('days')) || 30)));
  const now = ctx.now().getTime();
  const since = (n: number) => new Date(now - n * DAY_MS).toISOString();
  const [settings, machines, all] = await Promise.all([
    ctx.store.getJevSettings(),
    machinesWithKey(ctx),
    ctx.store.listJevRuns(since(Math.max(days, JEV_BASELINE_DAYS)), JEV_LIMITS.listed),
  ]);
  const body: JevResponse = {
    settings: settings ?? JEV_OFF,
    machines,
    runs: all.filter((r) => r.at >= since(days)),
    claudeTokensPer: claudeTokensPer(all.filter((r) => r.at >= since(JEV_BASELINE_DAYS))),
  };
  return ok(body);
};

/** POST /api/v1/jev/settings, as the owner: one function's switch. */
export const saveJevSettings: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const input = readJevSettingsInput(readJson(req, 1024));
  if (typeof input === 'string') return fail(400, input);
  if (input.on && !(await machinesWithKey(ctx)).length) return fail(409, `No PC has a Jev key yet: save one as ${JEV_KEY} on a PC first`);
  const settings: JevSettings = { ...JEV_OFF, ...(await ctx.store.getJevSettings()), [input.fn]: input.on, updatedAt: ctx.now().toISOString(), updatedBy: owner.login };
  await ctx.store.putJevSettings(settings);
  return ok({ ok: true, settings });
};

/** POST /api/v1/jev/runs, with a machine key: decisions a PC had made, by Jev or by Claude. */
export const addJevRuns: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const input = readJevRunsInput(readJson(req, 64 * 1024));
  if (typeof input === 'string') return fail(400, input);
  const at = ctx.now().toISOString();
  const runs: JevRun[] = input.runs.map((r) => ({ ...r, id: randomUUID(), at, machine: input.machine }));
  if (runs.length) await ctx.store.putJevRuns(runs);
  return ok({ ok: true, stored: runs.length });
};

/** Tasks as they read now: with the levels Jev gave while it has that function, without them while it doesn't. */
export async function withJev<T extends Pick<TaskSummary, 'jevLevel'>>(ctx: Ctx, tasks: T[]): Promise<T[]> {
  if (!tasks.some((t) => t.jevLevel)) return tasks;
  if ((await ctx.store.getJevSettings())?.levels) return tasks;
  return tasks.map((t) => {
    const { jevLevel: _off, ...rest } = t;
    return rest as T;
  });
}

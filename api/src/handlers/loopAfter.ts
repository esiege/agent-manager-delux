// What a loop's runs use after their requests: its session's work until the next run, and its
// sub-agents that finish later (the rule is shared loopAttribution.ts, as the Reporting tab's).
// Counted on the run (LoopRun.after) and its day (LoopDay.afterTokens) as reports come in, and once
// for each loop's kept runs and days from the reports kept, so old and new runs count alike.

import {
  LIMITS,
  LOOP_WINDOW_MAX_MS,
  addManagerUsage,
  loopAttribution,
  loopWindowMs,
  mergeUsage,
  totalTokens,
  type Agent,
  type Loop,
  type LoopDay,
  type LoopRun,
  type ManagerUsage,
  type TokenUsage,
} from '@agent-manager-delux/shared';
import type { Ctx } from '../http';
import { countDay } from './loops';
import { dedupeUsage } from './reporting';

const DAY_MS = 86_400_000;

const tokensOf = (usage: readonly TokenUsage[]) => usage.reduce((sum, u) => sum + totalTokens(u), 0);

/** The loop with these tokens counted after its latest run's requests (and Agent Manager Delux's part of them), and on the day. */
function addAfter(loop: Loop, usage: TokenUsage[], at: string, manager?: ManagerUsage | null): Loop {
  const [latest, ...rest] = loop.runs;
  let next: Loop = loop;
  if (latest) {
    const tally = addManagerUsage(latest.manager, manager);
    next = { ...loop, runs: [{ ...latest, after: mergeUsage(latest.after ?? [], usage), ...(tally ? { manager: tally } : {}) }, ...rest] };
  }
  const tokens = tokensOf(usage);
  if (tokens > 0) next = countDay(next, at, (d) => ({ ...d, afterTokens: (d.afterTokens ?? 0) + tokens }));
  return next;
}

/**
 * A report in a run of a loop marks its session as the loop's (Agent.loopRan), as of its latest such
 * report (reports can arrive out of order); a sub-agent's doesn't.
 */
export function loopRanAfter(existing: Agent | null, input: { loop?: string | null; parentId?: string | null }, at: string): Agent['loopRan'] {
  const kept = existing?.loopRan ?? null;
  if (!input.loop || (input.parentId ?? existing?.parentId)) return kept;
  return kept && kept.id === input.loop && kept.at > at ? kept : { id: input.loop, at };
}

/**
 * A report with tokens and no loop: from a loop's session outside a run, or from a sub-agent of
 * one that finished after its run's request. It counts for the loop the session ran last, while it
 * still runs it (loopWindowMs). `session` is the reporting agent, or its parent for a sub-agent.
 */
export async function countAfterRun(ctx: Ctx, session: Agent | null, usage: TokenUsage[] | undefined, at: string, manager?: ManagerUsage | null): Promise<Loop | null> {
  const ran = session?.loopRan;
  if (!session || !ran || !usage?.length) return null;
  const since = Date.parse(at) - Date.parse(ran.at);
  if (since > LOOP_WINDOW_MAX_MS) return null;
  const found = await ctx.store.getLoop(ran.id);
  // A loop that moved to another session doesn't count this one's other work.
  if (!found || found.agentId !== session.id || since > loopWindowMs(found.cadenceSeconds)) return null;
  const loop = addAfter(found, usage, at, manager);
  await ctx.store.putLoop(loop);
  return loop;
}

/** The kept run a report at `at` follows on from: the latest started by then. */
const runAt = (loop: Loop, at: string): LoopRun | undefined => loop.runs.find((r) => r.startedAt <= at);

/** What the recount found for one loop. */
interface Recounted {
  runs: Map<string, TokenUsage[]>;
  days: Map<string, number>;
}

/**
 * Each loop's kept runs' `after` and days' afterTokens, recounted from its sessions' reports since
 * `since` (and their sub-agents'). Pure: the reports come in.
 */
export function recountFrom(loops: readonly Loop[], reports: readonly { agentId: string; at: string; usage: TokenUsage[]; loop?: string | null }[]): Map<string, Recounted> {
  const ownerOf = loopAttribution(loops, reports);
  const byId = new Map(loops.map((l) => [l.id, l]));
  const out = new Map<string, Recounted>();
  for (const r of dedupeUsage(reports)) {
    const owner = ownerOf(r.agentId, Date.parse(r.at), r.loop);
    // A report in a run is the run's own already.
    if (!owner || owner.tagged) continue;
    const loop = byId.get(owner.loop)!;
    let c = out.get(loop.id);
    if (!c) out.set(loop.id, (c = { runs: new Map(), days: new Map() }));
    const day = r.at.slice(0, 10);
    c.days.set(day, (c.days.get(day) ?? 0) + tokensOf(r.usage));
    const run = runAt(loop, r.at);
    if (run) c.runs.set(run.id, mergeUsage(c.runs.get(run.id) ?? [], r.usage));
  }
  return out;
}

const EMPTY_DAY: LoopDay = { runs: 0, idleRuns: 0, runSeconds: 0, statusSeconds: {}, statusCounts: {} };

/** A loop with its kept runs' `after` and its days' afterTokens from `sinceDay` on set to what was recounted. */
export function withRecount(loop: Loop, found: Recounted | undefined, sinceDay: string, at: string): Loop {
  const runs = loop.runs.map((r) => {
    const { after: _old, ...rest } = r;
    const after = found?.runs.get(r.id);
    return after?.length ? { ...rest, after } : rest;
  });
  const days: Record<string, LoopDay> = {};
  for (const [key, d] of Object.entries(loop.days ?? {})) {
    if (key < sinceDay) {
      days[key] = d;
      continue;
    }
    const { afterTokens: _old, ...rest } = d;
    const tokens = found?.days.get(key);
    days[key] = tokens ? { ...rest, afterTokens: tokens } : rest;
  }
  for (const [key, tokens] of found?.days ?? []) if (!days[key] && key >= sinceDay) days[key] = { ...EMPTY_DAY, afterTokens: tokens };
  const kept = Object.keys(days).sort().slice(-LIMITS.loopDaysKept);
  return { ...loop, runs, days: Object.fromEntries(kept.map((k) => [k, days[k]!])), afterCountedAt: at };
}

/** A listing spends at most this long recounting; the loops left wait for the next one. */
const RECOUNT_BUDGET_MS = 10_000;

let recounting: Promise<Map<string, Loop>> | null = null;

async function recount(ctx: Ctx, loops: Loop[]): Promise<Map<string, Loop>> {
  const started = Date.now();
  const now = ctx.now();
  const sinceDay = new Date(now.getTime() - (LIMITS.loopDaysKept - 1) * DAY_MS).toISOString().slice(0, 10);
  const done = new Map<string, Loop>();
  for (const l of loops) {
    if (l.afterCountedAt) continue;
    if (Date.now() - started > RECOUNT_BUDGET_MS) break;
    try {
      // The reports of the sessions that ran its kept runs, and their sub-agents'. Every loop goes by
      // the rule, so a session that went on to another loop counts there.
      const sessions = [...new Set([l.agentId, ...l.runs.map((r) => r.agentId)])];
      const reports = await ctx.store.listUsageEvents(sessions, `${sinceDay}T00:00:00.000Z`);
      const found = recountFrom(loops, reports).get(l.id);
      // Read again just before the write: runs and reports may have come in meanwhile.
      const fresh = await ctx.store.getLoop(l.id);
      if (!fresh || fresh.afterCountedAt) continue;
      const next = withRecount(fresh, found, sinceDay, now.toISOString());
      await ctx.store.putLoop(next);
      done.set(next.id, next);
      // Its session counts as the loop's from now on, without waiting for its next run's reports.
      const session = next.lastRunAt ? await ctx.store.getAgent(next.agentId) : null;
      if (session && !session.loopRan) await ctx.store.putAgent({ ...session, loopRan: { id: next.id, at: next.lastRunAt! } });
    } catch {
      // Left for the next listing.
    }
  }
  return done;
}

/**
 * Loops listed for the first time since the manager counts what runs use after their requests:
 * their kept runs and days recounted once from the reports kept (a loop made since starts counted),
 * as many as RECOUNT_BUDGET_MS allows. Gives the loops as they are now. Never fails the listing.
 */
export async function recountAfter(ctx: Ctx, loops: Loop[]): Promise<Loop[]> {
  if (loops.every((l) => l.afterCountedAt)) return loops;
  recounting ??= recount(ctx, loops)
    .catch(() => new Map<string, Loop>())
    .finally(() => {
      recounting = null;
    });
  const done = await recounting;
  return loops.map((l) => done.get(l.id) ?? l);
}

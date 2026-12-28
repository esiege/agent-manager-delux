// What a loop's runs use and do after their requests: its session's work until the next run, and
// its sub-agents that finish later (the rule is shared loopAttribution.ts, as the Reporting tab's).
// Their tokens count on the run (LoopRun.after) and its day (LoopDay.afterTokens), their finished
// work on the run (LoopRun.afterResults), and the run keeps its sub-agents (LoopRun.subagents), as
// reports come in; and once for each loop's kept runs from the reports kept, so old and new runs
// count alike.

import {
  LIMITS,
  LOOP_WINDOW_MAX_MS,
  effectiveState,
  isRunning,
  loopAttribution,
  loopWindowMs,
  mergeUsage,
  taskKeyOf,
  totalTokens,
  withManagerUsage,
  type Agent,
  type Loop,
  type LoopDay,
  type LoopRun,
  type ManagerUsage,
  type RunSubagents,
  type Task,
  type TokenUsage,
  type WorkResult,
} from '@agent-manager-delux/shared';
import type { Ctx } from '../http';
import type { ResultEvent, UsageEvent } from '../store/types';
import { addResult, countDay, endHelperStatus, withSubagentOn, type SubagentReport } from './loops';
import { dedupeUsage } from './reporting';

const DAY_MS = 86_400_000;

const tokensOf = (usage: readonly TokenUsage[]) => usage.reduce((sum, u) => sum + totalTokens(u), 0);

/** The loop with these tokens counted after its latest run's requests (and Agent Manager Delux's part of them), and on the day. */
function addAfter(loop: Loop, usage: TokenUsage[], at: string, manager?: ManagerUsage | null): Loop {
  const [latest, ...rest] = loop.runs;
  let next: Loop = loop;
  if (latest) {
    next = { ...loop, runs: [withManagerUsage({ ...latest, after: mergeUsage(latest.after ?? [], usage) }, manager), ...rest] };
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

/** What a report with no loop brings to the run it follows. */
export interface AfterRunReport {
  /** The agent that sent it: the session, or one of its sub-agents. */
  agentId: string;
  usage?: TokenUsage[];
  manager?: ManagerUsage | null;
  /** Finished work it reports. */
  result?: WorkResult | null;
  /** For a sub-agent's report: whether it finished, and how long it took. */
  sub?: SubagentReport | null;
}

/**
 * A report with no loop: from a loop's session outside a run, or from a sub-agent of one after its
 * run's request ended. Its tokens, finished work and sub-agent count for the loop the session ran
 * last, while it still runs it (loopWindowMs). `session` is the reporting agent, or its parent for
 * a sub-agent. Gives the loop it counted for, or null.
 */
export async function countAfterRun(ctx: Ctx, session: Agent | null, what: AfterRunReport, at: string): Promise<Loop | null> {
  if (!session || !(what.usage?.length || what.result || what.sub?.finished)) return null;
  const found = await loopRanBy(ctx, session, at);
  if (!found) return null;
  let loop = what.usage?.length ? addAfter(found, what.usage, at, what.manager) : found;
  loop = withSubagentOn(loop, what.usage, what.sub);
  // The last helper is done: so is what it said it was doing.
  if (what.sub?.finished && loop.status) {
    const now = ctx.now().getTime();
    const others = (await ctx.store.listChildren(session.id)).some((c) => c.id !== what.agentId && isRunning(effectiveState(c, now)));
    if (!others) loop = endHelperStatus(loop, at);
  }
  if (what.result) loop = addResult(withoutTaskDone(loop, what.result), what.result, what.agentId, at, true);
  await ctx.store.putLoop(loop);
  return loop;
}

/** The loop the session ran last, while what it does at `at` still counts for it. Null when it doesn't. */
async function loopRanBy(ctx: Ctx, session: Agent, at: string): Promise<Loop | null> {
  const ran = session.loopRan;
  if (!ran) return null;
  const since = Date.parse(at) - Date.parse(ran.at);
  if (since > LOOP_WINDOW_MAX_MS) return null;
  const found = await ctx.store.getLoop(ran.id);
  // A loop that moved to another session doesn't count this one's other work.
  return found && found.agentId === session.id && since <= loopWindowMs(found.cadenceSeconds) ? found : null;
}

const sameKey = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b) && a!.toLowerCase() === b!.toLowerCase();

/** The loop without the task it counted as done on its latest run that `result` now reports: the same work, once. */
function withoutTaskDone(loop: Loop, result: WorkResult): Loop {
  const [run, ...rest] = loop.runs;
  const key = taskKeyOf(result.title);
  const same = run && loop.results.find((r) => r.task && r.at >= run.startedAt && (sameKey(r.task, key) || (r.commitUrl && r.commitUrl === result.commitUrl)));
  if (!run || !same) return loop;
  return {
    ...loop,
    results: loop.results.filter((r) => r !== same),
    resultCount: loop.resultCount - 1,
    runs: [{ ...run, results: run.results - 1, afterResults: Math.max(0, (run.afterResults ?? 0) - 1) }, ...rest],
  };
}

/**
 * A task moved to Done after its loop's run ended, by the session or a helper it left working: it
 * shows as that run's work, unless a report of it already does.
 */
export async function countTaskDone(ctx: Ctx, session: Agent, task: Task, at: string): Promise<void> {
  const loop = await loopRanBy(ctx, session, at);
  const run = loop?.runs[0];
  if (!loop || !run?.endedAt || !task.loop || task.loop.toLowerCase() !== loop.name.toLowerCase()) return;
  if (loop.results.some((r) => r.at >= run.startedAt && (sameKey(r.task ?? taskKeyOf(r.title), task.key) || (r.commitUrl && r.commitUrl === task.commitUrl)))) return;
  const work: WorkResult = { title: `${task.key}: ${task.title}`, summary: '', checks: [], prompt: null, commit: task.commit ?? null, commitUrl: task.commitUrl ?? null, branch: null, pushed: null, at };
  const counted = addResult(loop, work, session.id, at, true);
  const [done, ...others] = counted.results;
  await ctx.store.putLoop({ ...counted, results: [{ ...done!, task: task.key }, ...others], updatedAt: at });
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

/** What the recount found for one of a loop's runs: its sub-agents, and its finished work after its request. */
export interface RecountedRun {
  subagents: RunSubagents | null;
  afterResults: number;
}

/**
 * Each loop's kept runs' sub-agents (tagged with the run or not) and finished work reported after
 * their requests, recounted from the reports of its sessions and their sub-agents. Pure: the
 * reports come in. A sub-agent sends its tokens once, when it finishes: one report, one sub-agent.
 */
export function recountSubsFrom(loops: readonly Loop[], usage: readonly UsageEvent[], results: readonly ResultEvent[]): Map<string, Map<string, RecountedRun>> {
  const ownerOf = loopAttribution(loops, [...usage, ...results]);
  const byId = new Map(loops.map((l) => [l.id, l]));
  const out = new Map<string, Map<string, RecountedRun>>();
  const runOf = (loopId: string, at: string): RecountedRun | null => {
    const run = runAt(byId.get(loopId)!, at);
    if (!run) return null;
    let runs = out.get(loopId);
    if (!runs) out.set(loopId, (runs = new Map()));
    let r = runs.get(run.id);
    if (!r) runs.set(run.id, (r = { subagents: null, afterResults: 0 }));
    return r;
  };
  for (const u of dedupeUsage(usage)) {
    const owner = ownerOf(u.agentId, Date.parse(u.at), u.loop);
    const r = owner?.sub ? runOf(owner.loop, u.at) : null;
    if (!r) continue;
    const was = r.subagents ?? { count: 0, usage: [] };
    r.subagents = { count: was.count + 1, usage: mergeUsage(was.usage, u.usage) };
  }
  const seen = new Set<string>();
  for (const e of results) {
    const key = `${e.agentId} ${e.at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const owner = ownerOf(e.agentId, Date.parse(e.at), e.loop);
    // A report in a run is counted on it already.
    const r = owner && !owner.tagged ? runOf(owner.loop, e.at) : null;
    if (r) r.afterResults += 1;
  }
  return out;
}

/**
 * A loop with its kept runs' sub-agents and finished work after their requests set to what was
 * recounted. A sub-agent's time isn't in the reports: what was counted of it stays.
 */
export function withSubRecount(loop: Loop, found: Map<string, RecountedRun> | undefined, at: string): Loop {
  const runs = loop.runs.map((r) => {
    const { subagents: was, afterResults: before, ...rest } = r;
    const f = found?.get(r.id);
    const after = f?.afterResults ?? 0;
    const subagents = f?.subagents ? { ...f.subagents, ...(was?.seconds ? { seconds: was.seconds } : {}) } : null;
    return { ...rest, results: r.results - (before ?? 0) + after, ...(after ? { afterResults: after } : {}), ...(subagents ? { subagents } : {}) };
  });
  return { ...loop, runs, subCountedAt: at };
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
    if (l.afterCountedAt && l.subCountedAt) continue;
    if (Date.now() - started > RECOUNT_BUDGET_MS) break;
    try {
      // The reports of the sessions that ran its kept runs, and their sub-agents'. Every loop goes by
      // the rule, so a session that went on to another loop counts there.
      const sessions = [...new Set([l.agentId, ...l.runs.map((r) => r.agentId)])];
      const since = `${sinceDay}T00:00:00.000Z`;
      const reports = await ctx.store.listUsageEvents(sessions, since);
      const results = l.subCountedAt ? [] : await ctx.store.listResultEvents(sessions, since);
      // Read again just before the write: runs and reports may have come in meanwhile.
      const fresh = await ctx.store.getLoop(l.id);
      if (!fresh || (fresh.afterCountedAt && fresh.subCountedAt)) continue;
      let next = fresh;
      if (!fresh.afterCountedAt) next = withRecount(next, recountFrom(loops, reports).get(l.id), sinceDay, now.toISOString());
      if (!fresh.subCountedAt) next = withSubRecount(next, recountSubsFrom(loops, reports, results).get(l.id), now.toISOString());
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
  if (loops.every((l) => l.afterCountedAt && l.subCountedAt)) return loops;
  recounting ??= recount(ctx, loops)
    .catch(() => new Map<string, Loop>())
    .finally(() => {
      recounting = null;
    });
  const done = await recounting;
  return loops.map((l) => done.get(l.id) ?? l);
}

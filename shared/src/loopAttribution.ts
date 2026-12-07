// Which loop a report's tokens count for. One rule for the Reporting tab's loop costs, for what the
// manager counts on a run after its requests (LoopRun.after) as reports come in, and for the recount
// of that from the reports kept:
// - A report tagged with a loop (its run was going) is the loop's, and its agent is one of the
//   loop's sessions. Its tokens are the run's own (LoopRun.usage).
// - A loop's session's other reports are the loop's while it still runs the loop: within
//   BETWEEN_RUNS_MS of one of its runs, or three times the loop's cadence if that's longer. They
//   are its work between runs: a wake for a job that ended, a message, a compaction.
// - So are its sub-agents', tagged or not: background ones finish after the run's request ended.
// A session that once ran a loop and went on to other work doesn't charge that work to the loop.

import { CACHE_READ_FACTOR, managerCacheReads, managerNewTokens, type LoopRun, type ManagerUsage, type TokenUsage } from './contract';
import { mergeUsage } from './pricing';

/** How long after one of its runs a loop's session's other work still counts for the loop, at least. */
export const BETWEEN_RUNS_MS = 3 * 3600_000;

/** How long after one of its runs a loop's session's other work still counts for it: BETWEEN_RUNS_MS, or three cadences. */
export const loopWindowMs = (cadenceSeconds: number | null | undefined) => Math.max(BETWEEN_RUNS_MS, 3 * (cadenceSeconds ?? 0) * 1000);

/** The longest loopWindowMs worth looking back: a session's loop a few days old is someone else's past. */
export const LOOP_WINDOW_MAX_MS = 3 * 86_400_000;

/** What a run used in all: its requests' own tokens and those counted after them, per model. */
export function wholeRunUsage(run: Pick<LoopRun, 'usage' | 'after'>): TokenUsage[] {
  return run.after?.length ? mergeUsage(run.usage, run.after) : run.usage;
}

/** A run's tally of Agent Manager Delux's tokens by source, with a report's added: `of` picks new tokens or cache reads. */
function addManagerTally(
  tally: Record<string, number> | undefined,
  usage: ManagerUsage,
  of: (s: ManagerUsage['sources'][number]) => number,
): Record<string, number> | undefined {
  const out = { ...tally };
  for (const s of usage.sources) {
    const tokens = of(s);
    if (tokens > 0) out[s.source] = (out[s.source] ?? 0) + tokens;
  }
  return Object.keys(out).length ? out : tally;
}

/**
 * A run with a report's Agent Manager Delux tokens added: its new tokens and its cache reads by
 * source (LoopRun.managerNew, managerReads), and what the extra requests read again (managerRequests).
 * A run counted before cache reads were kept apart starts its tallies again: its old `manager` mixed them.
 */
export function withManagerUsage<R extends Pick<LoopRun, 'manager' | 'managerRequests' | 'managerNew' | 'managerReads'>>(run: R, usage: ManagerUsage | null | undefined): R {
  if (!usage?.sources.length) return run;
  const fresh = !run.managerNew && !run.managerReads;
  const managerNew = addManagerTally(run.managerNew, usage, managerNewTokens);
  const managerReads = addManagerTally(run.managerReads, usage, managerCacheReads);
  if (managerNew === run.managerNew && managerReads === run.managerReads) return run;
  const extra = usage.sources.reduce((sum, s) => sum + (s.extraTokens ?? 0), 0);
  const requests = (fresh ? 0 : (run.managerRequests ?? 0)) + extra;
  const { manager: _old, managerRequests: _req, ...rest } = run;
  return { ...rest, ...(managerNew ? { managerNew } : {}), ...(managerReads ? { managerReads } : {}), ...(requests > 0 ? { managerRequests: requests } : {}) } as R;
}

/** A run's Agent Manager Delux part by source, as a ballpark: new tokens and cache reads (calculated). Null where it wasn't counted apart. */
export function runManagerBySource(run: Pick<LoopRun, 'managerNew' | 'managerReads'>): Record<string, number> | null {
  if (!run.managerNew && !run.managerReads) return null;
  const out: Record<string, number> = { ...run.managerNew };
  for (const [s, t] of Object.entries(run.managerReads ?? {})) out[s] = (out[s] ?? 0) + t * CACHE_READ_FACTOR;
  return out;
}

/**
 * A run with a sub-agent's report added: its tokens, and when it `finished`, one more sub-agent and
 * the `seconds` it took.
 */
export function withSubagent<R extends Pick<LoopRun, 'subagents'>>(run: R, usage: readonly TokenUsage[], finished: boolean, seconds = 0): R {
  if (!usage.length && !finished) return run;
  const was = run.subagents ?? { count: 0, usage: [] };
  const time = (was.seconds ?? 0) + (finished ? Math.max(0, Math.round(seconds)) : 0);
  return { ...run, subagents: { count: was.count + (finished ? 1 : 0), ...(time > 0 ? { seconds: time } : {}), usage: usage.length ? mergeUsage(was.usage, [...usage]) : was.usage } };
}

/** Agent Manager Delux's part of a run as a ballpark, every source together; null where it wasn't counted apart. */
export function runManagerTokens(run: Pick<LoopRun, 'managerNew' | 'managerReads'>): number | null {
  const bySource = runManagerBySource(run);
  return bySource ? Object.values(bySource).reduce((sum, t) => sum + t, 0) : null;
}

/** Sorted lists of (time, value): the value in force at a time is the latest at or before it, else the first. */
export class Timeline<T> {
  private readonly points: { at: number; value: T }[] = [];
  private sorted = true;
  push(at: number, value: T) {
    const last = this.points[this.points.length - 1];
    if (last && at < last.at) this.sorted = false;
    this.points.push({ at, value });
  }
  /** The index of the latest point at or before t; -1 when t is before them all. */
  private index(t: number): number {
    if (!this.sorted) {
      this.points.sort((a, b) => a.at - b.at);
      this.sorted = true;
    }
    let lo = 0;
    let hi = this.points.length - 1;
    if (hi < 0 || t < this.points[0]!.at) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.points[mid]!.at <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  at(t: number): T | null {
    if (!this.points.length) return null;
    return this.points[Math.max(0, this.index(t))]!.value;
  }
  /** How far the nearest point is from a time; Infinity when there's none. */
  distance(t: number): number {
    const i = this.index(t);
    const before = i >= 0 ? t - this.points[i]!.at : Infinity;
    const next = this.points[i + 1];
    return Math.min(before, next ? next.at - t : Infinity);
  }
  get size() {
    return this.points.length;
  }
}

/** What the rule needs of a loop. */
export interface AttributedLoop {
  id: string;
  agentId: string;
  cadenceSeconds: number | null;
  lastRunAt: string | null;
  runs: readonly Pick<LoopRun, 'agentId' | 'startedAt'>[];
}

/** What the rule needs of a report. */
export interface AttributedReport {
  agentId: string;
  at: string;
  loop?: string | null;
}

export interface LoopOwner {
  loop: string;
  /** A sub-agent's report. */
  sub: boolean;
  /** Tagged with the loop: sent while a run of it was going, so counted in the run's own usage. */
  tagged: boolean;
}

/** The parent session of a sub-agent: its parentId, else its id less the last part ("<session>/<sub-agent>") when that's a loop's session. */
function parentOf(id: string, parents: ReadonlyMap<string, string | null>, sessions: ReadonlySet<string>): string | null {
  const p = parents.get(id);
  if (p) return p;
  const cut = id.lastIndexOf('/');
  const prefix = cut > 0 ? id.slice(0, cut) : null;
  return prefix && sessions.has(prefix) ? prefix : null;
}

/**
 * The loop each report counts for, by the rule at the top, from the loops and every report there is
 * to go by (tagged ones mark when a session ran a loop). `parents` gives sub-agents' sessions where
 * known; otherwise a sub-agent's id names its session.
 */
export function loopAttribution(
  loops: readonly AttributedLoop[],
  reports: readonly AttributedReport[],
  parents: ReadonlyMap<string, string | null> = new Map(),
): (agentId: string, at: number, tagged?: string | null) => LoopOwner | null {
  const byId = new Map(loops.map((l) => [l.id, l]));
  // The loop each session ran, over time: from its reports tagged with a loop, and the loops' runs.
  const sessionLoop = new Map<string, Timeline<string>>();
  const tagSession = (agentId: string, at: number, loop: string) => {
    let t = sessionLoop.get(agentId);
    if (!t) sessionLoop.set(agentId, (t = new Timeline()));
    t.push(at, loop);
  };
  for (const l of loops) {
    if (l.lastRunAt) tagSession(l.agentId, Date.parse(l.lastRunAt), l.id);
    for (const r of l.runs) tagSession(r.agentId, Date.parse(r.startedAt), l.id);
  }
  const sessions = new Set(sessionLoop.keys());
  for (const u of [...reports].sort((a, b) => a.at.localeCompare(b.at))) {
    if (u.loop && byId.has(u.loop) && !parentOf(u.agentId, parents, sessions)) {
      tagSession(u.agentId, Date.parse(u.at), u.loop);
      sessions.add(u.agentId);
    }
  }
  /** The loop a session was running at a time, if it still was. */
  const runningLoop = (session: string, at: number): string | null => {
    const t = sessionLoop.get(session);
    const loop = t?.at(at);
    return loop && t!.distance(at) <= loopWindowMs(byId.get(loop)?.cadenceSeconds) ? loop : null;
  };
  return (agentId, at, tagged) => {
    const parent = parentOf(agentId, parents, sessions);
    if (tagged && byId.has(tagged)) return { loop: tagged, sub: parent !== null, tagged: true };
    const own = sessions.has(agentId) ? runningLoop(agentId, at) : null;
    if (own) return { loop: own, sub: false, tagged: false };
    const theirs = parent ? runningLoop(parent, at) : null;
    return theirs ? { loop: theirs, sub: true, tagged: false } : null;
  };
}

// What each loop costs and gets done, by the model its session ran on, for the Reporting tab's
// Loops section. Pure, so it's testable.
//
// A loop uses more than its runs show on the Loops tab: everything its session and the sub-agents
// it starts use counts for it, in a run or between runs. From the reporting data:
// - A report tagged with a loop (its run was going) is the loop's, and its agent is one of the
//   loop's sessions.
// - A loop's session's other reports are the loop's too: between runs (it woke for a job that
//   ended, a message, a compaction, without a `loop run`).
// - A sub-agent of a loop's session is the loop's, tagged or not: background ones finish after the
//   run's request has ended.
// The model a loop ran on at a moment is its session's: the model of its session's latest reply.
// Runs, idle runs and run time come from the loop's runs (the latest kept) and, before those, its
// day totals. Tasks closed are the Tasks tab's credit (taskLoops closerOf).
//
// Weighted tokens (`cost`) are tokens weighted by API list prices, as the Plan view weighs them:
// they are shown as a share of the plan, never as money.

import {
  costOf,
  doneDateUnknown,
  LIMITS,
  totalTokens,
  type LoopRun,
  type LoopView,
  type ReportingResponse,
  type TaskSummary,
  type TokenUsage,
} from '@agent-manager-delux/shared';
import { bucketFor, bucketOf, buckets, managerCost, type Bucket } from './reporting';
import { settingLabel, switchedModel } from './loopModel';
import { closerOf, loopIndex, loopName } from './taskLoops';

/** The model of a session whose replies weren't seen. */
export const UNKNOWN_MODEL = 'unknown';

const DAY_MS = 86_400_000;

/** Tokens, and the same weighted by API list prices. */
export interface Spend {
  tokens: number;
  cost: number;
}

/** Where a loop's tokens went: its runs, its session between runs, or the sub-agents it started. */
export type SpendKind = 'runs' | 'between' | 'subagents';

/** What loops did while their session was on one model (or one loop, on all of them). */
export interface LoopStats {
  runs: number;
  idleRuns: number;
  /** Hours in runs with work to do. */
  workHours: number;
  tasks: number;
  /** Reports of finished work (agentctl done). */
  results: number;
  spend: Spend;
  byKind: Record<SpendKind, Spend>;
  /** The sub-agents' spend by the model they ran on. */
  subModels: Record<string, Spend>;
  /** The weighted tokens of cache writes: high when the context is written again and again. */
  writeCost: number;
  /** The weighted tokens by kind: where the weight goes. writes is writeCost. */
  parts: { reads: number; writes: number; output: number; input: number };
  /** The first and last report counted (ms), for how long it's been on a model in the period; null without one. */
  firstAt: number | null;
  lastAt: number | null;
  /** The manager's own weighted tokens (its CLAUDE.md section and agentctl calls), from agentctl versions that count it. */
  managerCost: number;
}

export interface ModelRow extends LoopStats {
  /** The session's model, or UNKNOWN_MODEL. */
  model: string;
  /** Loops that ran on it in the period. */
  loops: number;
}

export interface LoopRow extends LoopStats {
  loop: LoopView;
  name: string;
  project: string;
  /** The model its session is on now (its latest reply in the period), or null when it didn't run. */
  model: string | null;
  /** The same, split by the model its session was on: more than one when it changed in the period. */
  byModel: (LoopStats & { model: string })[];
  /** The share of its latest runs' weighted tokens that went on runs with nothing to do; null without runs. */
  idleShare: number | null;
  /** What its numbers say is worth a look, most costly first. */
  flags: LoopFlag[];
}

export interface LoopFlag {
  /** The kind of problem: "settings-model", "subagent-model", "subagents", "between", "idle", "writes", "nothing". */
  key: string;
  text: string;
  /** About how much of the loop's weighted tokens it's about. */
  cost: number;
  /** settings-model: the model its session runs on now, to save as its own. */
  model?: string;
}

export interface LoopBucket {
  /** The bucket's start (reporting.ts bucketOf). */
  key: string;
  /** Weighted tokens, tokens and tasks closed, by the session's model. */
  cost: Record<string, number>;
  tokens: Record<string, number>;
  tasks: Record<string, number>;
}

export interface LoopCosts {
  /** By the model the loops' sessions ran on, most weighted tokens first. */
  models: ModelRow[];
  /** Every loop that ran in the period, most weighted tokens first. */
  loops: LoopRow[];
  /** Over time, oldest first. */
  buckets: LoopBucket[];
  bucket: Bucket;
  /** All the loops together. */
  total: LoopStats;
  /** Everything every session used in the period, loops or not: loops' share is of this. */
  all: Spend;
}

export interface LoopCostOptions {
  /** null for every project. */
  project: string | null;
  /** The period: the last this many minutes. */
  minutes: number;
}

const emptySpend = (): Spend => ({ tokens: 0, cost: 0 });
const emptyStats = (): LoopStats => ({
  runs: 0,
  idleRuns: 0,
  workHours: 0,
  tasks: 0,
  results: 0,
  spend: emptySpend(),
  byKind: { runs: emptySpend(), between: emptySpend(), subagents: emptySpend() },
  subModels: {},
  writeCost: 0,
  parts: { reads: 0, writes: 0, output: 0, input: 0 },
  firstAt: null,
  lastAt: null,
  managerCost: 0,
});

const add = (to: Spend, s: Spend) => {
  to.tokens += s.tokens;
  to.cost += s.cost;
};

function spendOf(list: readonly TokenUsage[]): Spend {
  const out = emptySpend();
  for (const u of list) {
    out.tokens += totalTokens(u);
    out.cost += costOf(u) ?? 0;
  }
  return out;
}

/** The weighted tokens of its cache writes alone. */
const writeCostOf = (list: readonly TokenUsage[]) => list.reduce((sum, u) => sum + (costOf({ ...u, input: 0, output: 0, cacheRead: 0 }) ?? 0), 0);

/** The model that did most of a report's work: a session's own replies, by tokens. */
function mainModel(list: readonly TokenUsage[]): string | null {
  let best: TokenUsage | null = null;
  for (const u of list) if (!best || totalTokens(u) > totalTokens(best)) best = u;
  return best?.model ?? null;
}

/** "claude-opus-5-5[1m]" and "claude-opus-5-5" are the same model here. */
export const baseModel = (model: string) => model.replace(/\[[^\]]*\]$/, '');

/** A run's model: what its replies ran at, else what its session was on when it started. */
function runModel(run: LoopRun, fallback: string): string {
  const engine = run.engines?.[run.engines.length - 1]?.model;
  return engine ? baseModel(engine) : fallback;
}

/** Most to least capable, then the rest: the order models are listed and colored in. */
const FAMILY_ORDER = ['fable', 'mythos', 'opus', 'sonnet', 'haiku'];
export function modelRank(model: string): number {
  const i = FAMILY_ORDER.findIndex((f) => model.includes(f));
  return i < 0 ? FAMILY_ORDER.length : i;
}

/** Sorted lists of (time, value): the value in force at a time is the latest at or before it, else the first. */
class Timeline<T> {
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

/**
 * A session's reports outside a run count for its loop while it's still running the loop: within
 * this long of one of its runs, or three times the loop's cadence if that's longer. A session that
 * once ran a loop and went on to other work doesn't charge that work to the loop.
 */
export const BETWEEN_RUNS_MS = 3 * 3600_000;

/** The parent session of a sub-agent: its parentId, else its id less the last part ("<session>/<sub-agent>"). */
function parentOf(id: string, parents: Map<string, string | null>, sessions: Set<string>): string | null {
  const p = parents.get(id);
  if (p) return p;
  const cut = id.lastIndexOf('/');
  const prefix = cut > 0 ? id.slice(0, cut) : null;
  return prefix && sessions.has(prefix) ? prefix : null;
}

const pctText = (share: number) => `${Math.round(share * 100)}%`;

/** A model id as people say it, short: "Opus 5.5". */
function shortModel(model: string): string {
  const m = /(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?!\d)/i.exec(model);
  if (!m) return model;
  return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

/** What its numbers say is worth a look, in short: the kinds are explained once where they're shown. Thresholds are shares of the loop's weighted tokens. */
function flagsFor(row: Omit<LoopRow, 'flags'>, loop: LoopView): LoopFlag[] {
  const flags: LoopFlag[] = [];
  const cost = row.spend.cost;
  if (cost <= 0) return flags;
  // Sub-agents on a pricier model than the session it's on now, since it's been on it.
  const now = row.byModel.find((m) => m.model === row.model);
  if (now && now.spend.cost > 0) {
    const pricier = Object.entries(now.subModels).filter(([m]) => modelRank(m) < modelRank(now.model));
    const subCost = pricier.reduce((s, [, v]) => s + v.cost, 0);
    if (subCost / now.spend.cost >= 0.2) {
      flags.push({
        key: 'subagent-model',
        cost: subCost,
        text: `${pricier.map(([m]) => shortModel(m)).join(' and ')}: ${pctText(subCost / now.spend.cost)} of its tokens since it's been on ${shortModel(now.model)}`,
      });
    }
  }
  const switched = switchedModel(loop);
  if (switched) {
    flags.push({ key: 'settings-model', cost, text: `runs on ${shortModel(switched.running)}, its settings say ${settingLabel(switched.saved)}`, model: switched.running });
  }
  const subs = row.byKind.subagents.cost;
  if (subs / cost >= 0.6) flags.push({ key: 'subagents', cost: subs, text: `${pctText(subs / cost)} of its tokens` });
  const between = row.byKind.between.cost;
  if (between / cost >= 0.3) flags.push({ key: 'between', cost: between, text: `${pctText(between / cost)} of its tokens` });
  if (row.idleShare !== null && row.idleShare >= 0.3 && row.idleRuns > 0) {
    const every = loop.cadenceSeconds ? `, every ${loop.cadenceSeconds < 3600 ? `${Math.round(loop.cadenceSeconds / 60)} min` : `${Math.round(loop.cadenceSeconds / 3600)} h`}` : '';
    flags.push({ key: 'idle', cost: row.idleShare * row.byKind.runs.cost, text: `${row.idleRuns} of ${row.runs} runs${every}: ${pctText(row.idleShare)} of its runs' tokens` });
  }
  if (row.writeCost / cost >= 0.4) {
    const pastCache = (loop.cadenceSeconds ?? 0) > 3600;
    flags.push({ key: 'writes', cost: row.writeCost, text: `${pctText(row.writeCost / cost)} of its tokens${pastCache ? ': it runs less often than the hour the cache keeps a context' : ''}` });
  }
  if (row.tasks === 0 && row.results === 0 && row.runs - row.idleRuns > 0) {
    flags.push({ key: 'nothing', cost, text: `${row.runs - row.idleRuns} runs with work` });
  }
  return flags.sort((a, b) => b.cost - a.cost);
}

function addStats(to: LoopStats, s: LoopStats) {
  to.runs += s.runs;
  to.idleRuns += s.idleRuns;
  to.workHours += s.workHours;
  to.tasks += s.tasks;
  to.results += s.results;
  add(to.spend, s.spend);
  for (const k of ['runs', 'between', 'subagents'] as const) add(to.byKind[k], s.byKind[k]);
  for (const [m, v] of Object.entries(s.subModels)) add((to.subModels[m] ??= emptySpend()), v);
  to.writeCost += s.writeCost;
  for (const k of ['reads', 'writes', 'output', 'input'] as const) to.parts[k] += s.parts[k];
  if (s.firstAt !== null) to.firstAt = to.firstAt === null ? s.firstAt : Math.min(to.firstAt, s.firstAt);
  if (s.lastAt !== null) to.lastAt = to.lastAt === null ? s.lastAt : Math.max(to.lastAt, s.lastAt);
  to.managerCost += s.managerCost;
}

const runSeconds = (r: LoopRun) => (r.endedAt ? Math.max(0, (Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000) : 0);

export function buildLoopCosts(data: ReportingResponse, loops: readonly LoopView[], tasks: readonly TaskSummary[] | null, opts: LoopCostOptions): LoopCosts {
  const nowMs = Date.parse(data.now);
  const minutes = Math.min(opts.minutes, data.days * 1440);
  const since = nowMs - minutes * 60_000;
  const bucket = bucketFor(minutes, data.days);
  const inProject = (l: LoopView) => opts.project === null || (l.project ?? null) === opts.project;
  const byId = new Map(loops.map((l) => [l.id, l]));
  const parents = new Map(data.agents.map((a) => [a.id, a.parentId]));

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
  const sorted = [...data.usage].sort((a, b) => a.at.localeCompare(b.at));
  for (const u of sorted) {
    if (u.loop && byId.has(u.loop) && !parentOf(u.agentId, parents, sessions)) {
      tagSession(u.agentId, Date.parse(u.at), u.loop);
      sessions.add(u.agentId);
    }
  }
  const windowOf = (loop: string) => Math.max(BETWEEN_RUNS_MS, 3 * (byId.get(loop)?.cadenceSeconds ?? 0) * 1000);
  /** The loop a session was running at a time, if it still was. */
  const runningLoop = (session: string, at: number): string | null => {
    const t = sessionLoop.get(session);
    const loop = t?.at(at);
    return loop && t!.distance(at) <= windowOf(loop) ? loop : null;
  };
  /** The loop a report belongs to, and whether it was a sub-agent's. */
  const loopOf = (agentId: string, at: number, tagged: string | null | undefined): { loop: string; sub: boolean } | null => {
    const parent = parentOf(agentId, parents, sessions);
    if (tagged && byId.has(tagged)) return { loop: tagged, sub: parent !== null };
    const own = sessions.has(agentId) ? runningLoop(agentId, at) : null;
    if (own) return { loop: own, sub: false };
    const theirs = parent ? runningLoop(parent, at) : null;
    return theirs ? { loop: theirs, sub: true } : null;
  };

  // The model each loop's session was on, over time: its own replies (not its sub-agents').
  const sessionModel = new Map<string, Timeline<string>>();
  for (const u of sorted) {
    const at = Date.parse(u.at);
    const owner = loopOf(u.agentId, at, u.loop);
    if (!owner || owner.sub) continue;
    const m = mainModel(u.usage);
    if (!m) continue;
    let t = sessionModel.get(owner.loop);
    if (!t) sessionModel.set(owner.loop, (t = new Timeline()));
    t.push(at, baseModel(m));
  }
  for (const l of loops) {
    // Runs' engines fill in where no reply was seen in the window.
    if (sessionModel.get(l.id)?.size) continue;
    const t = new Timeline<string>();
    for (const r of l.runs) {
      const e = r.engines?.[r.engines.length - 1]?.model;
      if (e) t.push(Date.parse(r.startedAt), baseModel(e));
    }
    if (t.size) sessionModel.set(l.id, t);
  }
  const modelAt = (loop: string, at: number) => sessionModel.get(loop)?.at(at) ?? UNKNOWN_MODEL;

  // Per loop, per model its session was on.
  const stats = new Map<string, Map<string, LoopStats>>();
  const statsOf = (loop: string, model: string) => {
    let m = stats.get(loop);
    if (!m) stats.set(loop, (m = new Map()));
    let s = m.get(model);
    if (!s) m.set(model, (s = emptyStats()));
    return s;
  };
  const bucketKeys = buckets(nowMs, minutes, bucket);
  const bucketMap = new Map<string, LoopBucket>(bucketKeys.map((key) => [key, { key, cost: {}, tokens: {}, tasks: {} }]));

  const all = emptySpend();
  for (const u of sorted) {
    const at = Date.parse(u.at);
    if (at < since || at > nowMs) continue;
    const spend = spendOf(u.usage);
    add(all, spend);
    const owner = loopOf(u.agentId, at, u.loop);
    if (!owner) continue;
    const loop = byId.get(owner.loop)!;
    if (!inProject(loop)) continue;
    const model = modelAt(owner.loop, at);
    const s = statsOf(owner.loop, model);
    add(s.spend, spend);
    const kind: SpendKind = owner.sub ? 'subagents' : u.loop === owner.loop ? 'runs' : 'between';
    add(s.byKind[kind], spend);
    if (owner.sub) for (const t of u.usage) add((s.subModels[baseModel(t.model)] ??= emptySpend()), spendOf([t]));
    s.writeCost += writeCostOf(u.usage);
    for (const t of u.usage) {
      const cost = (part: Partial<TokenUsage>) => costOf({ model: t.model, input: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, ...part }) ?? 0;
      s.parts.reads += cost({ cacheRead: t.cacheRead });
      s.parts.writes += cost({ cacheWrite: t.cacheWrite, cacheWrite1h: t.cacheWrite1h });
      s.parts.output += cost({ output: t.output });
      s.parts.input += cost({ input: t.input });
    }
    s.firstAt = s.firstAt === null ? at : Math.min(s.firstAt, at);
    s.lastAt = s.lastAt === null ? at : Math.max(s.lastAt, at);
    if (u.manager) for (const src of u.manager.sources) s.managerCost += managerCost(u.manager.model, src);
    const b = bucketMap.get(bucketOf(at, bucket));
    if (b) {
      b.cost[model] = (b.cost[model] ?? 0) + spend.cost;
      b.tokens[model] = (b.tokens[model] ?? 0) + spend.tokens;
    }
  }

  // Finished work reported by a loop's session or its sub-agents.
  for (const r of data.results) {
    const at = Date.parse(r.at);
    if (at < since || at > nowMs) continue;
    const owner = loopOf(r.agentId, at, null);
    if (!owner || !inProject(byId.get(owner.loop)!)) continue;
    statsOf(owner.loop, modelAt(owner.loop, at)).results += 1;
  }

  // Tasks closed, as the Tasks tab credits them.
  if (tasks) {
    const idx = loopIndex(loops);
    for (const t of tasks) {
      if (t.status !== 'done' || !t.doneAt || doneDateUnknown(t)) continue;
      const at = Date.parse(t.doneAt);
      if (at < since || at > nowMs) continue;
      const closer = closerOf(t, idx, nowMs);
      if (closer.kind !== 'loop' || !inProject(closer.loop)) continue;
      const model = modelAt(closer.loop.id, at);
      statsOf(closer.loop.id, model).tasks += 1;
      const b = bucketMap.get(bucketOf(at, bucket));
      if (b) b.tasks[model] = (b.tasks[model] ?? 0) + 1;
    }
  }

  // Runs: the kept ones exactly, and before them the days' totals (time counts on the day a run ended).
  const idleCost = new Map<string, { idle: number; all: number }>();
  for (const l of loops) {
    if (!inProject(l)) continue;
    const kept = l.runs.filter((r) => r.endedAt && Date.parse(r.endedAt) >= since && Date.parse(r.endedAt) <= nowMs);
    for (const r of kept) {
      const s = statsOf(l.id, runModel(r, modelAt(l.id, Date.parse(r.startedAt))));
      s.runs += 1;
      if (r.idle) s.idleRuns += 1;
      else s.workHours += runSeconds(r) / 3600;
      const c = spendOf(r.usage).cost;
      const ic = idleCost.get(l.id) ?? { idle: 0, all: 0 };
      ic.all += c;
      if (r.idle) ic.idle += c;
      idleCost.set(l.id, ic);
    }
    // Only when older runs were dropped: then the days before the oldest kept run fill in.
    if (l.runs.length < LIMITS.loopRunsKept) continue;
    const oldest = l.runs.reduce((min, r) => Math.min(min, Date.parse(r.endedAt ?? r.startedAt)), Infinity);
    for (const [day, d] of Object.entries(l.days ?? {})) {
      const start = Date.parse(`${day}T00:00:00Z`);
      const end = start + DAY_MS;
      if (start < since || start > nowMs || start >= oldest) continue;
      // The day the oldest kept run ended in: its kept runs are counted already.
      const keptThatDay = end > oldest ? l.runs.filter((r) => r.endedAt && Date.parse(r.endedAt) >= start && Date.parse(r.endedAt) < end) : [];
      const runs = d.runs - keptThatDay.length;
      if (runs <= 0) continue;
      const idle = Math.max(0, d.idleRuns - keptThatDay.filter((r) => r.idle).length);
      const seconds = Math.max(0, d.runSeconds - keptThatDay.reduce((sum, r) => sum + runSeconds(r), 0));
      const s = statsOf(l.id, modelAt(l.id, start + DAY_MS / 2));
      s.runs += runs;
      s.idleRuns += Math.min(idle, runs);
      s.workHours += seconds / 3600;
    }
  }

  // Rows.
  const loopRows: LoopRow[] = [];
  const models = new Map<string, ModelRow>();
  const total = emptyStats();
  for (const [id, byModel] of stats) {
    const loop = byId.get(id)!;
    const row = emptyStats();
    // A loop or model with no tokens and nothing done (a run before usage was counted) says nothing.
    const split = [...byModel].map(([model, s]) => ({ model, ...s })).filter((s) => s.spend.tokens > 0 || s.tasks > 0 || s.results > 0);
    if (!split.length) continue;
    split.sort((a, b) => modelRank(a.model) - modelRank(b.model));
    for (const s of split) {
      addStats(row, s);
      let m = models.get(s.model);
      if (!m) models.set(s.model, (m = { model: s.model, loops: 0, ...emptyStats() }));
      addStats(m, s);
      m.loops += 1;
    }
    addStats(total, row);
    const latest = sessionModel.get(id)?.at(nowMs) ?? null;
    const ic = idleCost.get(id);
    const base = {
      ...row,
      loop,
      name: loopName(loop),
      project: loop.project ?? '',
      model: latest && split.some((s) => s.model === latest) ? latest : (split[split.length - 1]?.model ?? null),
      byModel: split,
      idleShare: ic && ic.all > 0 ? ic.idle / ic.all : null,
    };
    loopRows.push({ ...base, flags: flagsFor(base, loop) });
  }
  loopRows.sort((a, b) => b.spend.cost - a.spend.cost || a.name.localeCompare(b.name));
  return {
    models: [...models.values()].sort((a, b) => b.spend.cost - a.spend.cost),
    loops: loopRows,
    buckets: bucketKeys.map((k) => bucketMap.get(k)!),
    bucket,
    total,
    all,
  };
}

/** Per work run and per task: the work a loop got done for what it used. Null when there's none. */
export const perWorkRun = (s: LoopStats, value: number) => (s.runs - s.idleRuns > 0 ? value / (s.runs - s.idleRuns) : null);
export const perTask = (s: LoopStats, value: number) => (s.tasks > 0 ? value / s.tasks : null);

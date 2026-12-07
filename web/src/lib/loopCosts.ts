// What each loop uses and gets done, by the model its session ran on, for the Reporting tab's
// Loops section. Pure, so it's testable.
//
// Everything a loop's session and the sub-agents it starts use counts for the loop, in a run or
// between runs, by the rule in shared loopAttribution.ts (the Loops tab counts by it too, as
// reports come in: LoopRun.after).
// The model a loop ran on at a moment is its session's: the model of its session's latest reply.
// Its effort is its runs': a run's own, else the latest run's before that moment (the earliest kept
// run's before them all), since reports between runs don't carry one.
// Runs, idle runs and run time come from the loop's runs (the latest kept) and, before those, its
// day totals. Tasks closed are the Tasks tab's credit (taskLoops closerOf).
//
// It's about cost, so every figure is a ballpark (ballparkTokens): input, output and cache writes,
// and cache reads at CACHE_READ_FACTOR ("cache reads (calculated)"), or a share of it. The raw
// cache reads are on the Reporting tab's Cache reads subtab.

import {
  ballparkTokens,
  CACHE_READ_FACTOR,
  doneDateUnknown,
  LIMITS,
  loopAttribution,
  managerSourceTokens,
  Timeline,
  type LoopRun,
  type LoopView,
  type ReportingResponse,
  type TaskSummary,
  type TokenUsage,
} from '@agent-manager-delux/shared';
import { bucketFor, bucketOf, buckets, type Bucket } from './reporting';
import { settingLabel, switchedModel } from './loopModel';
import { closerOf, loopIndex, loopName } from './taskLoops';

/** The model of a session whose replies weren't seen. */
export const UNKNOWN_MODEL = 'unknown';

const DAY_MS = 86_400_000;

/** Tokens used, cache reads (calculated) included: ballparkTokens. */
export interface Spend {
  tokens: number;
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
  /** The tokens of cache writes: high when the context is written again and again. */
  writeTokens: number;
  /** Cache reads, raw: what writeTokens is weighed against. */
  cacheReads: number;
  /** The tokens by kind: where they go, adding up to spend. reads is cache reads (calculated); writes is writeTokens. */
  parts: { reads: number; writes: number; output: number; input: number };
  /** The first and last report counted (ms), for how long it's been on a model in the period; null without one. */
  firstAt: number | null;
  lastAt: number | null;
  /** The tokens used only because of the manager (its CLAUDE.md section and agentctl calls), cache reads (calculated) included, from agentctl versions that count it. */
  managerTokens: number;
  /**
   * Its sub-agents, from its kept runs: the runs they're counted for (all of them once the loop was
   * recounted, Loop.subCountedAt), how many they started, and their time where it was kept.
   */
  sub: { runs: number; count: number; seconds: number; timed: number };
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
  /** Its effort now, with that model: its latest run's; null when not known. */
  effort: string | null;
  /** The same, split by the model its session was on and its runs' effort: more than one when either changed in the period. */
  byModel: (LoopStats & { model: string; effort: string | null })[];
  /** The share of its latest runs' tokens that went on runs with nothing to do; null without runs. */
  idleShare: number | null;
  /** What its numbers say is worth a look, most tokens first. */
  flags: LoopFlag[];
}

export interface LoopFlag {
  /** The kind of problem: "settings-model", "subagent-model", "subagents", "between", "idle", "writes", "nothing". */
  key: string;
  text: string;
  /** About how many of the loop's tokens it's about. */
  tokens: number;
  /** settings-model: the model its session runs on now, to save as its own. */
  model?: string;
}

export interface LoopBucket {
  /** The bucket's start (reporting.ts bucketOf). */
  key: string;
  /** Tokens and tasks closed, by the session's model. */
  tokens: Record<string, number>;
  tasks: Record<string, number>;
}

export interface LoopCosts {
  /** By the model the loops' sessions ran on, most tokens first. */
  models: ModelRow[];
  /** Every loop that ran in the period, most tokens first. */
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

const emptySpend = (): Spend => ({ tokens: 0 });
const emptyStats = (): LoopStats => ({
  runs: 0,
  idleRuns: 0,
  workHours: 0,
  tasks: 0,
  results: 0,
  spend: emptySpend(),
  byKind: { runs: emptySpend(), between: emptySpend(), subagents: emptySpend() },
  subModels: {},
  writeTokens: 0,
  cacheReads: 0,
  parts: { reads: 0, writes: 0, output: 0, input: 0 },
  firstAt: null,
  lastAt: null,
  managerTokens: 0,
  sub: { runs: 0, count: 0, seconds: 0, timed: 0 },
});

const add = (to: Spend, s: Spend) => {
  to.tokens += s.tokens;
};

const ballparkOf = (list: readonly TokenUsage[]): Spend => ({ tokens: list.reduce((sum, u) => sum + ballparkTokens(u), 0) });

/** The model that did most of a report's work: a session's own replies, by tokens. */
function mainModel(list: readonly TokenUsage[]): string | null {
  let best: TokenUsage | null = null;
  for (const u of list) if (!best || ballparkTokens(u) > ballparkTokens(best)) best = u;
  return best?.model ?? null;
}

/** "claude-opus-5-5[1m]" and "claude-opus-5-5" are the same model here. */
export const baseModel = (model: string) => model.replace(/\[[^\]]*\]$/, '');

/** A run's model: what its replies ran at, else what its session was on when it started. */
function runModel(run: LoopRun, fallback: string): string {
  const engine = run.engines?.[run.engines.length - 1]?.model;
  return engine ? baseModel(engine) : fallback;
}

/** A run's effort, as its replies last ran at; null when not known. */
const runEffort = (run: LoopRun) => run.engines?.[run.engines.length - 1]?.effort ?? null;

/** Lowest to highest: the order efforts are listed in, unknown last. */
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];
const effortRank = (effort: string | null) => {
  const i = effort ? EFFORT_ORDER.indexOf(effort) : -1;
  return i < 0 ? EFFORT_ORDER.length : i;
};

/** Most to least capable, then the rest: the order models are listed and colored in. */
const FAMILY_ORDER = ['fable', 'mythos', 'opus', 'sonnet', 'haiku'];
export function modelRank(model: string): number {
  const i = FAMILY_ORDER.findIndex((f) => model.includes(f));
  return i < 0 ? FAMILY_ORDER.length : i;
}

const pctText = (share: number) => `${Math.round(share * 100)}%`;

/** A model id as people say it, short: "Opus 5.5". */
function shortModel(model: string): string {
  const m = /(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?!\d)/i.exec(model);
  if (!m) return model;
  return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

/**
 * Cache writes past this share of what a loop writes and reads in the cache are worth a look: a
 * context the cache holds is read back many times for each write, one written again and again is
 * read back little.
 */
const WRITES_SHARE = 0.15;

/** What its numbers say is worth a look, in short: the kinds are explained once where they're shown. Thresholds are shares of the loop's tokens. */
function flagsFor(row: Omit<LoopRow, 'flags'>, loop: LoopView): LoopFlag[] {
  const flags: LoopFlag[] = [];
  const tokens = row.spend.tokens;
  if (tokens <= 0) return flags;
  // Sub-agents on a bigger model than the session it's on now, since it's been on it (at any effort).
  const onNow = row.byModel.filter((m) => m.model === row.model);
  const now = onNow.length ? { model: row.model!, ...onNow.reduce((to, s) => (addStats(to, s), to), emptyStats()) } : null;
  if (now && now.spend.tokens > 0) {
    const bigger = Object.entries(now.subModels).filter(([m]) => modelRank(m) < modelRank(now.model));
    const subTokens = bigger.reduce((s, [, v]) => s + v.tokens, 0);
    if (subTokens / now.spend.tokens >= 0.2) {
      flags.push({
        key: 'subagent-model',
        tokens: subTokens,
        text: `${bigger.map(([m]) => shortModel(m)).join(' and ')}: ${pctText(subTokens / now.spend.tokens)} of its tokens since it's been on ${shortModel(now.model)}`,
      });
    }
  }
  const switched = switchedModel(loop);
  if (switched) {
    flags.push({ key: 'settings-model', tokens, text: `runs on ${shortModel(switched.running)}, its settings say ${settingLabel(switched.saved)}`, model: switched.running });
  }
  const subs = row.byKind.subagents.tokens;
  if (subs / tokens >= 0.6) flags.push({ key: 'subagents', tokens: subs, text: `${pctText(subs / tokens)} of its tokens` });
  const between = row.byKind.between.tokens;
  if (between / tokens >= 0.3) flags.push({ key: 'between', tokens: between, text: `${pctText(between / tokens)} of its tokens` });
  if (row.idleShare !== null && row.idleShare >= 0.3 && row.idleRuns > 0) {
    const every = loop.cadenceSeconds ? `, every ${loop.cadenceSeconds < 3600 ? `${Math.round(loop.cadenceSeconds / 60)} min` : `${Math.round(loop.cadenceSeconds / 3600)} h`}` : '';
    flags.push({ key: 'idle', tokens: row.idleShare * row.byKind.runs.tokens, text: `${row.idleRuns} of ${row.runs} runs${every}: ${pctText(row.idleShare)} of its runs' tokens` });
  }
  const cached = row.writeTokens + row.cacheReads;
  if (cached > 0 && row.writeTokens / cached >= WRITES_SHARE) {
    const pastCache = (loop.cadenceSeconds ?? 0) > 3600;
    flags.push({
      key: 'writes',
      tokens: row.writeTokens,
      text: `${pctText(row.writeTokens / cached)} of its cache tokens are writes${pastCache ? ': it runs less often than the hour the cache keeps a context' : ''}`,
    });
  }
  if (row.tasks === 0 && row.results === 0 && row.runs - row.idleRuns > 0) {
    flags.push({ key: 'nothing', tokens, text: `${row.runs - row.idleRuns} runs with work` });
  }
  return flags.sort((a, b) => b.tokens - a.tokens);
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
  to.writeTokens += s.writeTokens;
  to.cacheReads += s.cacheReads;
  for (const k of ['reads', 'writes', 'output', 'input'] as const) to.parts[k] += s.parts[k];
  if (s.firstAt !== null) to.firstAt = to.firstAt === null ? s.firstAt : Math.min(to.firstAt, s.firstAt);
  if (s.lastAt !== null) to.lastAt = to.lastAt === null ? s.lastAt : Math.max(to.lastAt, s.lastAt);
  to.managerTokens += s.managerTokens;
  for (const k of ['runs', 'count', 'seconds', 'timed'] as const) to.sub[k] += s.sub[k];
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
  const sorted = [...data.usage].sort((a, b) => a.at.localeCompare(b.at));
  /** The loop a report belongs to, and whether it was a sub-agent's. */
  const loopOf = loopAttribution(loops, sorted, parents);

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

  // Each loop's effort over time, from its runs: reports between runs don't carry one.
  const runEfforts = new Map<string, Timeline<string>>();
  for (const l of loops) {
    const t = new Timeline<string>();
    for (const r of l.runs) {
      const e = runEffort(r);
      if (e) t.push(Date.parse(r.startedAt), e);
    }
    if (t.size) runEfforts.set(l.id, t);
  }
  const effortAt = (loop: string, at: number) => runEfforts.get(loop)?.at(at) ?? null;

  // Per loop, per model its session was on and effort its runs ran at.
  const stats = new Map<string, Map<string, LoopStats & { model: string; effort: string | null }>>();
  const statsOf = (loop: string, model: string, effort: string | null) => {
    let m = stats.get(loop);
    if (!m) stats.set(loop, (m = new Map()));
    const key = `${model}|${effort ?? ''}`;
    let s = m.get(key);
    if (!s) m.set(key, (s = { model, effort, ...emptyStats() }));
    return s;
  };
  /** A moment's stats: the model its session was on, and its runs' effort. */
  const statsAt = (loop: string, at: number) => statsOf(loop, modelAt(loop, at), effortAt(loop, at));
  const bucketKeys = buckets(nowMs, minutes, bucket);
  const bucketMap = new Map<string, LoopBucket>(bucketKeys.map((key) => [key, { key, tokens: {}, tasks: {} }]));

  const all = emptySpend();
  for (const u of sorted) {
    const at = Date.parse(u.at);
    if (at < since || at > nowMs) continue;
    const spend = ballparkOf(u.usage);
    add(all, spend);
    const owner = loopOf(u.agentId, at, u.loop);
    if (!owner) continue;
    const loop = byId.get(owner.loop)!;
    if (!inProject(loop)) continue;
    const model = modelAt(owner.loop, at);
    const s = statsAt(owner.loop, at);
    add(s.spend, spend);
    const kind: SpendKind = owner.sub ? 'subagents' : owner.tagged ? 'runs' : 'between';
    add(s.byKind[kind], spend);
    if (owner.sub) for (const t of u.usage) add((s.subModels[baseModel(t.model)] ??= emptySpend()), ballparkOf([t]));
    for (const t of u.usage) {
      // cacheWrite counts the hour-long writes (cacheWrite1h) too.
      s.writeTokens += t.cacheWrite;
      s.cacheReads += t.cacheRead;
      s.parts.reads += t.cacheRead * CACHE_READ_FACTOR;
      s.parts.writes += t.cacheWrite;
      s.parts.output += t.output;
      s.parts.input += t.input;
    }
    s.firstAt = s.firstAt === null ? at : Math.min(s.firstAt, at);
    s.lastAt = s.lastAt === null ? at : Math.max(s.lastAt, at);
    if (u.manager) for (const src of u.manager.sources) s.managerTokens += managerSourceTokens(src);
    const b = bucketMap.get(bucketOf(at, bucket));
    if (b) b.tokens[model] = (b.tokens[model] ?? 0) + spend.tokens;
  }

  // Finished work reported by a loop's session or its sub-agents.
  for (const r of data.results) {
    const at = Date.parse(r.at);
    if (at < since || at > nowMs) continue;
    const owner = loopOf(r.agentId, at, null);
    if (!owner || !inProject(byId.get(owner.loop)!)) continue;
    statsAt(owner.loop, at).results += 1;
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
      statsAt(closer.loop.id, at).tasks += 1;
      const b = bucketMap.get(bucketOf(at, bucket));
      if (b) b.tasks[model] = (b.tasks[model] ?? 0) + 1;
    }
  }

  // Runs: the kept ones exactly, and before them the days' totals (time counts on the day a run ended).
  const idleTokens = new Map<string, { idle: number; all: number }>();
  for (const l of loops) {
    if (!inProject(l)) continue;
    const kept = l.runs.filter((r) => r.endedAt && Date.parse(r.endedAt) >= since && Date.parse(r.endedAt) <= nowMs);
    for (const r of kept) {
      const start = Date.parse(r.startedAt);
      const s = statsOf(l.id, runModel(r, modelAt(l.id, start)), runEffort(r) ?? effortAt(l.id, start));
      s.runs += 1;
      if (r.idle) s.idleRuns += 1;
      else s.workHours += runSeconds(r) / 3600;
      if (l.subCountedAt || r.subagents) {
        s.sub.runs += 1;
        s.sub.count += r.subagents?.count ?? 0;
        if (r.subagents?.seconds !== undefined) {
          s.sub.seconds += r.subagents.seconds;
          s.sub.timed += r.subagents.count;
        }
      }
      const n = ballparkOf(r.usage).tokens;
      const it = idleTokens.get(l.id) ?? { idle: 0, all: 0 };
      it.all += n;
      if (r.idle) it.idle += n;
      idleTokens.set(l.id, it);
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
      const s = statsAt(l.id, start + DAY_MS / 2);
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
    // A loop with no tokens and nothing done (runs before usage was counted) says nothing; in one
    // that does, a model or effort keeps its runs even without tokens.
    const says = (s: LoopStats) => s.spend.tokens > 0 || s.tasks > 0 || s.results > 0;
    if (![...byModel.values()].some(says)) continue;
    const split = [...byModel.values()].filter((s) => says(s) || s.runs > 0);
    split.sort((a, b) => modelRank(a.model) - modelRank(b.model) || a.model.localeCompare(b.model) || effortRank(a.effort) - effortRank(b.effort));
    for (const s of split) {
      addStats(row, s);
      let m = models.get(s.model);
      if (!m) models.set(s.model, (m = { model: s.model, loops: 0, ...emptyStats() }));
      addStats(m, s);
    }
    // A loop once a model, at however many efforts.
    for (const model of new Set(split.map((s) => s.model))) models.get(model)!.loops += 1;
    addStats(total, row);
    const latest = sessionModel.get(id)?.at(nowMs) ?? null;
    const model = latest && split.some((s) => s.model === latest) ? latest : (split[split.length - 1]?.model ?? null);
    const effort = effortAt(id, nowMs);
    const it = idleTokens.get(id);
    const base = {
      ...row,
      loop,
      name: loopName(loop),
      project: loop.project ?? '',
      model,
      effort: split.some((s) => s.model === model && s.effort === effort) ? effort : null,
      byModel: split,
      idleShare: it && it.all > 0 ? it.idle / it.all : null,
    };
    loopRows.push({ ...base, flags: flagsFor(base, loop) });
  }
  loopRows.sort((a, b) => b.spend.tokens - a.spend.tokens || a.name.localeCompare(b.name));
  return {
    models: [...models.values()].sort((a, b) => b.spend.tokens - a.spend.tokens),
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

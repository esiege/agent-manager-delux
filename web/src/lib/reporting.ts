// Adds up what GET /api/v1/reporting returns for the Reporting tab: hours of requests, finished
// work and tokens, by kind of work, project, day, model and story. Pure, so it's testable.
// cost is tokens weighted by API list prices: only the Plan view uses it, as a share of the
// plan's limit. The app never shows it as money.

import {
  costOf,
  managerSourceTokens,
  totalTokens,
  WORK_TYPE_INFO,
  workType,
  type ManagerSourceUsage,
  type ReportingAgent,
  type ReportingResponse,
  type TokenUsage,
  type WorkGroup,
  type WorkType,
  type WorkTypeSource,
} from '@agent-manager-delux/shared';

export const NO_PROJECT = '(no project)';

/**
 * A request that runs longer than this is counted as this long. Real work rarely runs past 2-3
 * hours; longer ones were left waiting, or ended only when the window closed days later.
 */
export const MAX_TURN_HOURS = 4;
const MAX_TURN_MS = MAX_TURN_HOURS * 3600_000;

export interface Filters {
  /** null for every project. */
  project: string | null;
  /**
   * null or left out for every model. Tokens are known per model; requests and finished
   * work go by the model their agent is on now.
   */
  model?: string | null;
  /**
   * The last this many minutes, when that's less than a day: the data comes by whole days, so
   * the rest is left out here. Requests count for the part of them inside the period.
   */
  minutes?: number;
}

export type Bucket = 'minute' | 'hour' | 'day' | 'week';

export interface Totals {
  hours: number;
  requests: number;
  finished: number;
  /** Requests that ended (finished, failed or cut off), the denominator for the finish rate. */
  ended: number;
  results: number;
  tokens: number;
  cost: number;
  /** Tokens of models with no known price, left out of cost. */
  unpricedTokens: number;
}

export interface TypeRow extends Totals {
  type: WorkType;
  label: string;
  group: WorkGroup;
}

export interface GroupHours {
  technical: number;
  'non-technical': number;
  other: number;
}

export interface DayRow extends GroupHours {
  /** The bucket's start: an ISO date (local time) for days and weeks, an ISO time for minutes and hours. */
  day: string;
  cost: number;
  tokens: number;
}

export interface ProjectRow extends GroupHours {
  project: string;
  hours: number;
  cost: number;
  tokens: number;
}

export interface ModelRow {
  model: string;
  tokens: number;
  cost: number | null;
}

export interface StoryRow {
  /** The story, or the session's name for its requests that had none. */
  story: string;
  /** True for a session's requests that had no story. */
  noStory: boolean;
  project: string;
  type: WorkType;
  source: WorkTypeSource;
  hours: number;
  requests: number;
  cost: number;
  tokens: number;
}

/** One source of the manager's own tokens: the CLAUDE.md section ("instructions") or an agentctl command. */
export interface ManagerRow {
  source: string;
  calls: number;
  written: number;
  added: number;
  reread: number;
  /** Requests made only to carry on after the command ran alone, and what they read beyond the manager's text. */
  extraRequests: number;
  extraTokens: number;
  tokens: number;
  /** Weighted like plan usage: written as output, added as cache writes, re-read and extra requests as cache reads. */
  cost: number;
}

export interface ManagerProjectRow {
  project: string;
  tokens: number;
  /** All the tokens of the reports that counted it, for the share. */
  sessionTokens: number;
}

export interface ManagerDayRow {
  day: string;
  instructions: number;
  commands: number;
  /** Extra requests: what the requests made only to carry on after an agentctl call read. */
  extra: number;
}

/** What Agent Manager Delux itself cost, from the reports that counted it (agentctl versions since it was added). */
export interface ManagerReport {
  /** False until a PC on an agentctl that counts it reported. */
  counted: boolean;
  tokens: number;
  cost: number;
  /** All the tokens of the reports that counted it, and their weighted tokens: shares are of these. */
  sessionTokens: number;
  sessionCost: number;
  /**
   * Uncached: what the agents wrote and agentctl printed, and the sessions' tokens not read from the
   * cache. The section's re-reads and the extra requests are all cache reads, so they're left out.
   */
  newTokens: number;
  sessionNewTokens: number;
  requests: number;
  calls: number;
  /** Requests made only because of agentctl calls that ran alone, and their tokens. */
  extraRequests: number;
  extraTokens: number;
  /** Those extra requests' tokens weighted like plan usage (cache reads, mostly): their part of `cost`. */
  extraCost: number;
  bySource: ManagerRow[];
  byProject: ManagerProjectRow[];
  byDay: ManagerDayRow[];
}

/** A source's tokens as usage, for the weighting plan usage uses. */
export function managerCost(model: string | null, s: ManagerSourceUsage): number {
  return model ? (costOf({ model, input: 0, output: s.written, cacheWrite: s.added, cacheWrite1h: 0, cacheRead: s.reread + (s.extraTokens ?? 0) }) ?? 0) : 0;
}

export interface Report {
  totals: Totals;
  byType: TypeRow[];
  byGroup: GroupHours;
  costByGroup: GroupHours;
  byDay: DayRow[];
  /** Long windows are bucketed by week and short ones by hour or minute, so the bars stay readable. */
  bucket: Bucket;
  byProject: ProjectRow[];
  byModel: ModelRow[];
  stories: StoryRow[];
  projects: string[];
  /** True when no usage arrived at all: the PCs haven't updated agentctl yet. */
  noUsage: boolean;
  /** Price-weighted tokens of the last 7 days, whatever the window: what a plan's weekly limit is set against. */
  costLast7Days: number;
  manager: ManagerReport;
}

const emptyTotals = (): Totals => ({
  hours: 0,
  requests: 0,
  finished: 0,
  ended: 0,
  results: 0,
  tokens: 0,
  cost: 0,
  unpricedTokens: 0,
});
const emptyGroups = (): GroupHours => ({ technical: 0, 'non-technical': 0, other: 0 });

function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The bucket a time falls in: its minute, hour or day, or the Monday of its week. */
export function bucketOf(ms: number, bucket: Bucket): string {
  if (bucket === 'day') return localDay(ms);
  const d = new Date(ms);
  if (bucket === 'minute' || bucket === 'hour') {
    if (bucket === 'hour') d.setMinutes(0, 0, 0);
    else d.setSeconds(0, 0);
    return d.toISOString();
  }
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return localDay(d.getTime());
}

/** The bars of a chart over time: by minute up to an hour, by hour up to a day, by week past 60 days. */
export const bucketFor = (minutes: number, days: number): Bucket => (minutes <= 60 ? 'minute' : minutes <= 1440 ? 'hour' : days > 60 ? 'week' : 'day');

const STEP_MS: Record<Bucket, number> = { minute: 60_000, hour: 3600_000, day: 86_400_000, week: 86_400_000 };

/** Every bucket of the last `minutes`, oldest first. */
export function buckets(nowMs: number, minutes: number, bucket: Bucket): string[] {
  const out: string[] = [];
  const step = STEP_MS[bucket];
  for (let i = Math.ceil((minutes * 60_000) / step) - 1; i >= 0; i--) {
    const key = bucketOf(nowMs - i * step, bucket);
    if (out[out.length - 1] !== key) out.push(key);
  }
  return out;
}

function usageCost(list: TokenUsage[]): { tokens: number; cost: number; unpriced: number } {
  let tokens = 0;
  let cost = 0;
  let unpriced = 0;
  for (const u of list) {
    const t = totalTokens(u);
    tokens += t;
    const c = costOf(u);
    if (c === null) unpriced += t;
    else cost += c;
  }
  return { tokens, cost, unpriced };
}

/** Looks agents up by id, with the project each one's work counts for. */
function lookup(list: ReportingAgent[]) {
  const agents = new Map(list.map((a) => [a.id, a]));
  /** The session a sub-agent belongs to carries its project and story. */
  const root = (id: string): ReportingAgent | undefined => {
    const a = agents.get(id);
    return a?.parentId ? (agents.get(a.parentId) ?? a) : a;
  };
  const projectOf = (id: string) => agents.get(id)?.project ?? root(id)?.project ?? NO_PROJECT;
  return { agents, root, projectOf };
}

export function buildReport(data: ReportingResponse, filters: Filters): Report {
  const nowMs = Date.parse(data.now);
  const minutes = Math.min(filters.minutes ?? Infinity, data.days * 1440);
  /** Less than the data's whole days: what's before `since` is left out here. */
  const clip = minutes < data.days * 1440;
  const since = nowMs - minutes * 60_000;
  const bucket = bucketFor(minutes, data.days);
  const { agents, root, projectOf } = lookup(data.agents);
  const sort = (agentId: string, declared: WorkType | null, texts: (string | null | undefined)[]) => {
    const r = root(agentId);
    return workType({ declared: declared ?? r?.workType ?? null, kind: r?.kind ?? 'other', texts: [...texts, r?.story] });
  };
  const keep = (agentId: string) => filters.project === null || projectOf(agentId) === filters.project;
  const model = filters.model ?? null;
  /** Session ids can carry a suffix the usage ids don't, such as "[1m]". */
  const onModel = (agentId: string) => {
    if (model === null) return true;
    const own = agents.get(agentId)?.model ?? root(agentId)?.model ?? null;
    return own !== null && own.replace(/\[.*\]$/, '') === model.replace(/\[.*\]$/, '');
  };

  const totals = emptyTotals();
  const types = new Map<WorkType, TypeRow>();
  const typeRow = (type: WorkType) => {
    let row = types.get(type);
    if (!row) types.set(type, (row = { ...emptyTotals(), type, ...WORK_TYPE_INFO[type] }));
    return row;
  };
  const byGroup = emptyGroups();
  const costByGroup = emptyGroups();
  const days = new Map<string, DayRow>(buckets(nowMs, minutes, bucket).map((day) => [day, { day, ...emptyGroups(), cost: 0, tokens: 0 }]));
  const projects = new Map<string, ProjectRow>();
  const projectRow = (project: string) => {
    let row = projects.get(project);
    if (!row) projects.set(project, (row = { project, ...emptyGroups(), hours: 0, cost: 0, tokens: 0 }));
    return row;
  };
  const models = new Map<string, ModelRow>();
  let costLast7Days = 0;
  const manager: ManagerReport = { counted: false, tokens: 0, cost: 0, sessionTokens: 0, sessionCost: 0, newTokens: 0, sessionNewTokens: 0, requests: 0, calls: 0, extraRequests: 0, extraTokens: 0, extraCost: 0, bySource: [], byProject: [], byDay: [] };
  const managerSources = new Map<string, ManagerRow>();
  const managerProjects = new Map<string, ManagerProjectRow>();
  const managerDays = new Map<string, ManagerDayRow>([...days.keys()].map((day) => [day, { day, instructions: 0, commands: 0, extra: 0 }]));
  const stories = new Map<string, StoryRow>();
  /**
   * A request's story is the one its session had when it ended. One with none stays under the
   * session's name: the session's story now may have been named long after.
   */
  const storyRow = (agentId: string, story: string | null, type: WorkType, source: WorkTypeSource) => {
    const name = story ?? root(agentId)?.name ?? agentId;
    const project = projectOf(agentId);
    const key = `${project}\u0000${story === null ? 1 : 0}\u0000${name}`;
    let row = stories.get(key);
    if (!row) stories.set(key, (row = { story: name, noStory: story === null, project, type, source, hours: 0, requests: 0, cost: 0, tokens: 0 }));
    return row;
  };
  // Tokens mostly arrive without a story: they go to the story of the session's request they came in.
  const requests = new Map<string, { start: number; story: string | null }[]>();
  for (const t of data.turns) {
    const id = root(t.agentId)?.id ?? t.agentId;
    const list = requests.get(id) ?? [];
    list.push({ start: Date.parse(t.startedAt), story: t.story });
    requests.set(id, list);
  }
  for (const list of requests.values()) list.sort((a, b) => a.start - b.start);
  const storyAt = (agentId: string, ms: number): string | null => {
    const list = requests.get(root(agentId)?.id ?? agentId);
    if (!list) return null;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]!.start <= ms) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 ? list[lo - 1]!.story : null;
  };

  for (const t of data.turns) {
    if (!keep(t.agentId) || !onModel(t.agentId)) continue;
    const agent = agents.get(t.agentId);
    const end = t.endedAt ? Date.parse(t.endedAt) : Math.min(nowMs, agent ? Date.parse(agent.lastSeen) : nowMs);
    if (clip && end <= since) continue;
    const start = clip ? Math.max(since, Date.parse(t.startedAt)) : Date.parse(t.startedAt);
    const hours = Math.min(Math.max(0, end - start), MAX_TURN_MS) / 3600_000;
    const { type, source } = sort(t.agentId, t.workType, [t.story, t.prompt]);
    const { group } = WORK_TYPE_INFO[type];
    for (const row of [totals, typeRow(type)]) {
      row.hours += hours;
      row.requests += 1;
      if (t.outcome === 'finished') row.finished += 1;
      if (t.outcome !== 'running') row.ended += 1;
    }
    byGroup[group] += hours;
    const day = days.get(bucketOf(start, bucket));
    if (day) day[group] += hours;
    const p = projectRow(projectOf(t.agentId));
    p[group] += hours;
    p.hours += hours;
    const s = storyRow(t.agentId, t.story, type, source);
    s.hours += hours;
    s.requests += 1;
  }

  for (const u of data.usage) {
    if (!keep(u.agentId)) continue;
    // The plan's limit is set against every model's cost, whatever the model filter.
    if (Date.parse(u.at) > nowMs - 7 * 86_400_000) costLast7Days += usageCost(u.usage).cost;
    if (clip && Date.parse(u.at) <= since) continue;
    const used = model === null ? u.usage : u.usage.filter((m) => m.model === model);
    if (u.manager && (model === null || u.manager.model === model)) {
      const m = u.manager;
      const session = usageCost(used);
      manager.counted = true;
      manager.sessionTokens += session.tokens;
      manager.sessionCost += session.cost;
      for (const t of used) manager.sessionNewTokens += t.input + t.output + t.cacheWrite;
      manager.requests += m.requests;
      const project = projectOf(u.agentId);
      const p = managerProjects.get(project) ?? { project, tokens: 0, sessionTokens: 0 };
      p.sessionTokens += session.tokens;
      managerProjects.set(project, p);
      const day = managerDays.get(bucketOf(Date.parse(u.at), bucket));
      for (const src of m.sources) {
        const tokens = managerSourceTokens(src);
        const cost = managerCost(m.model, src);
        const row = managerSources.get(src.source) ?? { source: src.source, calls: 0, written: 0, added: 0, reread: 0, extraRequests: 0, extraTokens: 0, tokens: 0, cost: 0 };
        const extraRequests = src.extraRequests ?? 0;
        const extraTokens = src.extraTokens ?? 0;
        row.calls += src.calls;
        row.written += src.written;
        row.added += src.added;
        row.reread += src.reread;
        row.extraRequests += extraRequests;
        row.extraTokens += extraTokens;
        row.tokens += tokens;
        row.cost += cost;
        managerSources.set(src.source, row);
        manager.tokens += tokens;
        manager.cost += cost;
        manager.calls += src.calls;
        manager.newTokens += src.written + src.added;
        manager.extraRequests += extraRequests;
        manager.extraTokens += extraTokens;
        if (extraTokens) manager.extraCost += managerCost(m.model, { source: src.source, calls: 0, written: 0, added: 0, reread: 0, extraTokens });
        p.tokens += tokens;
        if (day) {
          day.extra += extraTokens;
          day[src.source === 'instructions' ? 'instructions' : 'commands'] += tokens - extraTokens;
        }
      }
    }
    if (used.length === 0) continue;
    const { tokens, cost, unpriced } = usageCost(used);
    const { type, source } = sort(u.agentId, u.workType, [u.story]);
    const { group } = WORK_TYPE_INFO[type];
    costByGroup[group] += cost;
    for (const row of [totals, typeRow(type)]) {
      row.tokens += tokens;
      row.cost += cost;
      row.unpricedTokens += unpriced;
    }
    const day = days.get(bucketOf(Date.parse(u.at), bucket));
    if (day) {
      day.cost += cost;
      day.tokens += tokens;
    }
    const p = projectRow(projectOf(u.agentId));
    p.cost += cost;
    p.tokens += tokens;
    const s = storyRow(u.agentId, u.story ?? storyAt(u.agentId, Date.parse(u.at)), type, source);
    s.cost += cost;
    s.tokens += tokens;
    for (const m of used) {
      const row = models.get(m.model) ?? { model: m.model, tokens: 0, cost: 0 };
      row.tokens += totalTokens(m);
      const c = costOf(m);
      row.cost = c === null || row.cost === null ? null : row.cost + c;
      models.set(m.model, row);
    }
  }

  for (const r of data.results) {
    if (!keep(r.agentId) || !onModel(r.agentId) || (clip && Date.parse(r.at) <= since)) continue;
    const { type } = sort(r.agentId, r.workType, [r.title, r.story]);
    totals.results += 1;
    typeRow(type).results += 1;
  }

  return {
    totals,
    byType: [...types.values()].sort((a, b) => b.hours - a.hours || b.tokens - a.tokens),
    byGroup,
    costByGroup,
    byDay: [...days.values()],
    bucket,
    byProject: [...projects.values()].sort((a, b) => b.hours - a.hours || b.tokens - a.tokens),
    byModel: [...models.values()].sort((a, b) => b.tokens - a.tokens),
    stories: [...stories.values()].sort((a, b) => b.hours - a.hours || b.tokens - a.tokens),
    projects: [...new Set(data.agents.map((a) => projectOf(a.id)))].sort((a, b) => a.localeCompare(b)),
    noUsage: data.usage.length === 0,
    costLast7Days,
    manager: {
      ...manager,
      bySource: [...managerSources.values()].sort((a, b) => b.tokens - a.tokens),
      byProject: [...managerProjects.values()].filter((p) => p.tokens > 0).sort((a, b) => b.tokens - a.tokens),
      byDay: [...managerDays.values()],
    },
  };
}

// ---- Tokens per minute, right now ----

export interface RateFilters {
  /** null for every project. */
  project: string | null;
  /** null for every model. */
  model: string | null;
  /** The rolling period: the last this many minutes, up to the window the data covers. */
  minutes: number;
}

export interface RateSlice {
  /** When the slice starts and ends, ms. */
  from: number;
  to: number;
  in: number;
  out: number;
}

export interface Rate {
  /** Tokens sent to the models per minute: fresh input, cache writes and cache reads. */
  inPerMin: number;
  /** The part of inPerMin read from the cache. */
  cachedPerMin: number;
  outPerMin: number;
  /** Price-weighted tokens per hour at this rate, for the Plan view's burn rate; models with no known price are left out. */
  costPerHour: number;
  /** The period in RATE_SLICES equal slices, oldest first, each in tokens per minute. */
  series: RateSlice[];
  /** Agents (sub-agents included) that reported tokens in the period. */
  agents: number;
  /** Every model with tokens in the data, for the filter. */
  models: string[];
}

export const RATE_SLICES = 30;

/**
 * The average tokens in and out per minute over the last `minutes`. Tokens count when they're
 * reported, which is when a request ends: a long request lands all at once.
 */
export function buildRate(data: ReportingResponse, filters: RateFilters): Rate {
  const nowMs = Date.parse(data.now);
  const { projectOf } = lookup(data.agents);
  const periodMs = filters.minutes * 60_000;
  const from = nowMs - periodMs;
  const sliceMinutes = filters.minutes / RATE_SLICES;
  const sliceMs = periodMs / RATE_SLICES;
  const series: RateSlice[] = Array.from({ length: RATE_SLICES }, (_, i) => ({ from: from + i * sliceMs, to: from + (i + 1) * sliceMs, in: 0, out: 0 }));
  const models = new Set<string>();
  const agents = new Set<string>();
  let tokensIn = 0;
  let cached = 0;
  let tokensOut = 0;
  let cost = 0;

  for (const u of data.usage) {
    for (const m of u.usage) models.add(m.model);
    const at = Date.parse(u.at);
    if (at <= from) continue;
    if (filters.project !== null && projectOf(u.agentId) !== filters.project) continue;
    const slice = series[Math.min(RATE_SLICES - 1, Math.floor(((at - from) / periodMs) * RATE_SLICES))]!;
    for (const m of u.usage) {
      if (filters.model !== null && m.model !== filters.model) continue;
      const into = m.input + m.cacheWrite + m.cacheRead;
      tokensIn += into;
      cached += m.cacheRead;
      tokensOut += m.output;
      cost += costOf(m) ?? 0;
      slice.in += into / sliceMinutes;
      slice.out += m.output / sliceMinutes;
      agents.add(u.agentId);
    }
  }

  return {
    inPerMin: tokensIn / filters.minutes,
    cachedPerMin: cached / filters.minutes,
    outPerMin: tokensOut / filters.minutes,
    costPerHour: (cost / filters.minutes) * 60,
    series,
    agents: agents.size,
    models: [...models].sort((a, b) => a.localeCompare(b)),
  };
}

// ---- Formatting ----

export function formatHours(h: number): string {
  if (h === 0) return '0 h';
  if (h < 1) return `${Math.round(h * 60)} min`;
  return `${h < 10 ? h.toFixed(1) : Math.round(h).toLocaleString()} h`;
}

export function formatCount(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M`;
  return `${(n / 1_000_000_000).toFixed(1)}B`;
}

// Is a skill (or an MCP server) worth it? The finished requests that used it, set against the
// project's other requests in the same days: tokens, minutes, steps and tool calls per request,
// how many ended in a commit, how many the person pushed back on or cut off, how many tool calls
// and test runs failed. And the project before it was added against since (beforeAfter). Requests that call a skill can be bigger or smaller
// jobs than the rest, so it's a comparison, not proof: the numbers say what to look into.

import { REQUESTS_KEY, type ConnectorUseDay, type RequestStats } from '@agent-manager-delux/shared';

export interface Stats {
  requests: number;
  tokens: number;
  seconds: number;
  committed: number;
  testRuns: number;
  testsFailed: number;
  steps: number;
  toolCalls: number;
  toolErrors: number;
  corrected: number;
  interrupted: number;
}

const FIELDS = [
  'requests',
  'tokens',
  'seconds',
  'committed',
  'testRuns',
  'testsFailed',
  'steps',
  'toolCalls',
  'toolErrors',
  'corrected',
  'interrupted',
] as const;

export const ZERO: Stats = {
  requests: 0,
  tokens: 0,
  seconds: 0,
  committed: 0,
  testRuns: 0,
  testsFailed: 0,
  steps: 0,
  toolCalls: 0,
  toolErrors: 0,
  corrected: 0,
  interrupted: 0,
};

export function addStats(a: Stats, b: RequestStats): Stats {
  const out = { ...a };
  for (const f of FIELDS) out[f] = a[f] + (b[f] ?? 0);
  return out;
}

const minus = (a: Stats, b: Stats): Stats => {
  const out = { ...a };
  for (const f of FIELDS) out[f] = Math.max(0, a[f] - b[f]);
  return out;
};

/** Fewer requests than this on either side: too few to say. */
export const MIN_REQUESTS = 3;

export interface Effect {
  /** The requests that used it. */
  with: Stats;
  /** The other requests of the projects it was used in, the same days. */
  others: Stats;
  enough: boolean;
}

/** Stats per day-and-project of all requests: the baseline. */
export function baselines(usage: ConnectorUseDay[]): Map<string, Stats> {
  const map = new Map<string, Stats>();
  for (const d of usage) {
    if (d.key !== REQUESTS_KEY) continue;
    const k = `${d.day}|${d.project ?? ''}`;
    map.set(k, addStats(map.get(k) ?? ZERO, d));
  }
  return map;
}

/** A connector's effect, from its days (any project filter already applied) and the baselines. */
export function effectOf(days: ConnectorUseDay[], base: Map<string, Stats>): Effect {
  let withIt = ZERO;
  const own = new Map<string, Stats>();
  for (const d of days) {
    if (!d.requests && !d.interrupted) continue;
    withIt = addStats(withIt, d);
    const k = `${d.day}|${d.project ?? ''}`;
    own.set(k, addStats(own.get(k) ?? ZERO, d));
  }
  let others = ZERO;
  for (const [k, s] of own) others = addStats(others, minus(base.get(k) ?? s, s));
  return { with: withIt, others, enough: withIt.requests >= MIN_REQUESTS && others.requests >= MIN_REQUESTS };
}

export const perRequest = (s: Stats, v: number) => (s.requests ? v / s.requests : 0);
export const commitRate = (s: Stats) => (s.requests ? s.committed / s.requests : 0);
export const failRate = (s: Stats) => (s.testRuns ? s.testsFailed / s.testRuns : 0);
export const correctionRate = (s: Stats) => (s.requests ? s.corrected / s.requests : 0);
export const cutOffRate = (s: Stats) => (s.requests + s.interrupted ? s.interrupted / (s.requests + s.interrupted) : 0);
export const toolErrorRate = (s: Stats) => (s.toolCalls ? s.toolErrors / s.toolCalls : 0);

/**
 * The project's requests before it was added against those since (from `since`, a day), in the
 * projects given: did the project get better once it had it? Every request counts, not just those
 * that called it, so it shows what having it changed, and what else changed in that time too.
 */
export function beforeAfter(base: Map<string, Stats>, projects: Set<string> | null, since: string): Effect {
  let before = ZERO;
  let after = ZERO;
  for (const [k, s] of base) {
    const [day, project] = k.split('|') as [string, string];
    if (projects && !projects.has(project)) continue;
    if (day < since) before = addStats(before, s);
    else after = addStats(after, s);
  }
  return { with: after, others: before, enough: after.requests >= MIN_REQUESTS && before.requests >= MIN_REQUESTS };
}

export interface Metric {
  label: string;
  /** For the headline: "tokens", "commits". */
  short: string;
  withIt: string;
  others: string;
  /** Relative change, for tokens and minutes (-0.3: 30% fewer); points, for rates. */
  delta: number | null;
  /** Lower is better. */
  lowerBetter: boolean;
  unit: '%' | 'pts';
}

const fmtTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${Math.round(n)}`);
const pct = (n: number) => `${Math.round(n * 100)}%`;

/** Every number both sides have: an older agentctl sent no steps, a request without tests no test runs. */
export function metrics(e: Effect): Metric[] {
  const rel = (a: number, b: number) => (b > 0 ? a / b - 1 : null);
  const w = e.with;
  const o = e.others;
  const out: Metric[] = [];
  const perReq = (
    label: string,
    short: string,
    field: 'tokens' | 'seconds' | 'steps' | 'toolCalls',
    scale = 1,
    fmt: (n: number) => string = (n) => n.toFixed(1),
  ) => {
    const a = perRequest(w, w[field]) / scale;
    const b = perRequest(o, o[field]) / scale;
    out.push({ label, short, withIt: fmt(a), others: fmt(b), delta: rel(a, b), lowerBetter: true, unit: '%' });
  };
  const rate = (label: string, short: string, f: (s: Stats) => number, lowerBetter: boolean) =>
    out.push({ label, short, withIt: pct(f(w)), others: pct(f(o)), delta: f(w) - f(o), lowerBetter, unit: 'pts' });
  perReq('Tokens per request', 'tokens', 'tokens', 1, fmtTokens);
  perReq('Minutes per request', 'minutes', 'seconds', 60);
  rate('Ended in a commit', 'commits', commitRate, false);
  rate('Pushed back on next', 'pushback', correctionRate, true);
  if (w.interrupted + o.interrupted > 0) rate('Cut off before done', 'cut off', cutOffRate, true);
  if (w.steps && o.steps) perReq('Steps per request', 'steps', 'steps');
  if (w.toolCalls && o.toolCalls) {
    perReq('Tool calls per request', 'tool calls', 'toolCalls');
    rate('Tool calls that failed', 'tool errors', toolErrorRate, true);
  }
  if (w.testRuns && o.testRuns) rate('Test runs failed', 'test fails', failRate, true);
  return out;
}

/** A delta as text: "−32%", "+12 pts". */
export function deltaText(m: Metric): string {
  if (m.delta === null) return '–';
  const v = Math.round(m.delta * 100);
  const sign = v > 0 ? '+' : v < 0 ? '−' : '±';
  return `${sign}${Math.abs(v)}${m.unit === '%' ? '%' : ' pts'}`;
}

/** Whether the delta is good, bad or about the same (within 5). */
export function verdict(m: Metric): 'better' | 'worse' | 'same' {
  if (m.delta === null || Math.abs(m.delta) < 0.05) return 'same';
  return m.delta < 0 === m.lowerBetter ? 'better' : 'worse';
}

/** How far a metric moved, to rank them: relative changes and points on one scale. */
const size = (m: Metric) => (m.delta === null ? 0 : Math.abs(m.delta));

/** One line: the headline of an effect, leading with the two numbers that moved most. */
export function headline(e: Effect, tooFew = 'too few to tell'): { text: string; tone: 'better' | 'worse' | 'same' | 'unknown' } {
  if (!e.enough)
    return {
      text: e.with.requests ? `${e.with.requests} request${e.with.requests === 1 ? '' : 's'}: ${tooFew}` : 'No finished requests yet',
      tone: 'unknown',
    };
  const ms = metrics(e);
  const score = ms.reduce((n, m) => n + (verdict(m) === 'better' ? 1 : verdict(m) === 'worse' ? -1 : 0), 0);
  const moved = ms.filter((m) => verdict(m) !== 'same').sort((a, b) => size(b) - size(a));
  if (!moved.length) return { text: 'About the same as the rest', tone: 'same' };
  const text = moved
    .slice(0, 2)
    .map((m) => `${deltaText(m)} ${m.short}`)
    .join(' · ');
  return { text, tone: score > 0 ? 'better' : score < 0 ? 'worse' : 'same' };
}

// Is a skill (or an MCP server) worth it? The finished requests that used it, set against the
// project's other requests in the same days: tokens and minutes per request, how many ended in a
// commit, how many of their test runs failed. Requests that call a skill can be bigger or smaller
// jobs than the rest, so it's a comparison, not proof: the numbers say what to look into.

import { REQUESTS_KEY, type ConnectorUseDay, type RequestStats } from '@agent-manager-delux/shared';

export interface Stats {
  requests: number;
  tokens: number;
  seconds: number;
  committed: number;
  testRuns: number;
  testsFailed: number;
}

export const ZERO: Stats = { requests: 0, tokens: 0, seconds: 0, committed: 0, testRuns: 0, testsFailed: 0 };

export function addStats(a: Stats, b: RequestStats): Stats {
  return {
    requests: a.requests + (b.requests ?? 0),
    tokens: a.tokens + (b.tokens ?? 0),
    seconds: a.seconds + (b.seconds ?? 0),
    committed: a.committed + (b.committed ?? 0),
    testRuns: a.testRuns + (b.testRuns ?? 0),
    testsFailed: a.testsFailed + (b.testsFailed ?? 0),
  };
}

const minus = (a: Stats, b: Stats): Stats => ({
  requests: Math.max(0, a.requests - b.requests),
  tokens: Math.max(0, a.tokens - b.tokens),
  seconds: Math.max(0, a.seconds - b.seconds),
  committed: Math.max(0, a.committed - b.committed),
  testRuns: Math.max(0, a.testRuns - b.testRuns),
  testsFailed: Math.max(0, a.testsFailed - b.testsFailed),
});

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
    if (!d.requests) continue;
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

export interface Metric {
  label: string;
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

export function metrics(e: Effect): Metric[] {
  const rel = (a: number, b: number) => (b > 0 ? a / b - 1 : null);
  const tw = perRequest(e.with, e.with.tokens);
  const to = perRequest(e.others, e.others.tokens);
  const mw = perRequest(e.with, e.with.seconds) / 60;
  const mo = perRequest(e.others, e.others.seconds) / 60;
  const out: Metric[] = [
    { label: 'Tokens per request', withIt: fmtTokens(tw), others: fmtTokens(to), delta: rel(tw, to), lowerBetter: true, unit: '%' },
    { label: 'Minutes per request', withIt: mw.toFixed(1), others: mo.toFixed(1), delta: rel(mw, mo), lowerBetter: true, unit: '%' },
    {
      label: 'Ended in a commit',
      withIt: pct(commitRate(e.with)),
      others: pct(commitRate(e.others)),
      delta: commitRate(e.with) - commitRate(e.others),
      lowerBetter: false,
      unit: 'pts',
    },
  ];
  if (e.with.testRuns && e.others.testRuns) {
    out.push({
      label: 'Test runs failed',
      withIt: pct(failRate(e.with)),
      others: pct(failRate(e.others)),
      delta: failRate(e.with) - failRate(e.others),
      lowerBetter: true,
      unit: 'pts',
    });
  }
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

/** One line: the headline of an effect. */
export function headline(e: Effect): { text: string; tone: 'better' | 'worse' | 'same' | 'unknown' } {
  if (!e.enough)
    return {
      text: e.with.requests ? `${e.with.requests} request${e.with.requests === 1 ? '' : 's'}: too few to tell` : 'No finished requests yet',
      tone: 'unknown',
    };
  const ms = metrics(e);
  const score = ms.reduce((n, m) => n + (verdict(m) === 'better' ? 1 : verdict(m) === 'worse' ? -1 : 0), 0);
  const tokens = ms[0]!;
  const commits = ms[2]!;
  return { text: `${deltaText(tokens)} tokens · ${deltaText(commits)} commits`, tone: score > 0 ? 'better' : score < 0 ? 'worse' : 'same' };
}

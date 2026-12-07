// Token counts: adding up usage. The app shows tokens only, never prices or money.

import { CACHE_READ_FACTOR, type TokenUsage } from './contract';

/**
 * Tokens, as every count in the app goes: input, output and cache writes. Cache reads (the
 * conversation read again by every request) are left out: they're shown on their own.
 */
export function totalTokens(u: TokenUsage): number {
  return u.input + u.output + u.cacheWrite;
}

/** A ballpark of what tokens cost: totalTokens and the cache reads at CACHE_READ_FACTOR ("cache reads (calculated)"). */
export function ballparkTokens(u: TokenUsage): number {
  return totalTokens(u) + u.cacheRead * CACHE_READ_FACTOR;
}

const USAGE_FIELDS = ['input', 'output', 'cacheWrite', 'cacheWrite1h', 'cacheRead'] as const;

/** Adds usage to running totals, per model. Neither list is changed. Biggest first. */
export function mergeUsage(totals: readonly TokenUsage[], add: readonly TokenUsage[]): TokenUsage[] {
  const byModel = new Map(totals.map((u) => [u.model, { ...u }]));
  for (const u of add) {
    const t = byModel.get(u.model);
    if (!t) byModel.set(u.model, { ...u });
    else for (const f of USAGE_FIELDS) t[f] += u[f];
  }
  return [...byModel.values()].sort((a, b) => totalTokens(b) - totalTokens(a));
}

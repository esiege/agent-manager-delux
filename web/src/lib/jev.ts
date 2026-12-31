// The Jev subtab's numbers (components/Jev.tsx), from the runs PCs sent.

import type { JevFunction, JevRun } from '@agent-manager-delux/shared';

export interface JevNumbers {
  /** Decided by Jev, and what it was asked but left to the usual way. */
  decided: number;
  back: number;
  jevTokens: number;
  claudeDecided: number;
  claudeTokens: number;
  /** What Claude would have used for Jev's decisions, by its measured average; null when that isn't known. */
  replaced: number | null;
  /** Jev's, averaged over what it was asked. */
  confidence: number | null;
}

export function jevNumbers(runs: readonly JevRun[], claudePer: Record<JevFunction, number | null>): JevNumbers {
  const out: JevNumbers = { decided: 0, back: 0, jevTokens: 0, claudeDecided: 0, claudeTokens: 0, replaced: null, confidence: null };
  let sure = 0;
  let sureOf = 0;
  for (const r of runs) {
    if (r.by === 'claude') {
      out.claudeDecided += r.decided;
      out.claudeTokens += r.tokens;
      continue;
    }
    out.decided += r.decided;
    out.back += r.asked - r.decided;
    out.jevTokens += r.tokens;
    const per = claudePer[r.fn];
    if (per !== null) out.replaced = (out.replaced ?? 0) + per * r.decided;
    if (r.confidence !== null) {
      sure += r.confidence * r.asked;
      sureOf += r.asked;
    }
  }
  if (sureOf) out.confidence = sure / sureOf;
  return out;
}

/** The chart's bars, oldest first, empty ones included: hours for a day or less, else days, else weeks. */
export function jevTrend(
  runs: readonly JevRun[],
  metric: 'decided' | 'tokens',
  minutes: number,
  now = Date.now(),
): { at: string; jev: number; claude: number }[] {
  const step = minutes <= 1440 ? 'hour' : minutes <= 90 * 1440 ? 'day' : 'week';
  const start = (ms: number) => {
    const d = new Date(ms);
    if (step === 'hour') d.setMinutes(0, 0, 0);
    else d.setHours(0, 0, 0, 0);
    if (step === 'week') d.setDate(d.getDate() - d.getDay());
    return d;
  };
  const bars = new Map<number, { at: string; jev: number; claude: number }>();
  const d = start(now - minutes * 60_000);
  while (d.getTime() <= now) {
    const at = step === 'hour' ? d.toLocaleTimeString(undefined, { hour: 'numeric' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    bars.set(d.getTime(), { at, jev: 0, claude: 0 });
    if (step === 'hour') d.setHours(d.getHours() + 1);
    else d.setDate(d.getDate() + (step === 'day' ? 1 : 7));
  }
  for (const r of runs) {
    const bar = bars.get(start(Date.parse(r.at)).getTime());
    if (bar) bar[r.by] += r[metric];
  }
  return [...bars.values()];
}

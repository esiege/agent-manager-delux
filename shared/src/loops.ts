// Loop cadences as people write and read them: "5m", "1h", "1h30m", "1d".

import { LOOP_MAX_SECONDS, LOOP_MIN_SECONDS } from './contract';

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 };

/**
 * Seconds from "30m", "1h", "1h30m", "2d" or a plain number of seconds. Null when it isn't one,
 * or is outside a minute to a week.
 */
export function parseCadence(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, '');
  let seconds = 0;
  if (/^\d+$/.test(t)) seconds = Number(t);
  else {
    if (!/^(\d+[smhd])+$/.test(t)) return null;
    for (const [, n, unit] of t.matchAll(/(\d+)([smhd])/g)) seconds += Number(n) * UNIT_SECONDS[unit!]!;
  }
  return seconds >= LOOP_MIN_SECONDS && seconds <= LOOP_MAX_SECONDS ? seconds : null;
}

/** "5 min", "1 hour", "1 h 30 min", "2 days". */
export function formatCadence(seconds: number): string {
  if (seconds % 86_400 === 0) return seconds === 86_400 ? '1 day' : `${seconds / 86_400} days`;
  if (seconds % 3600 === 0) return seconds === 3600 ? '1 hour' : `${seconds / 3600} hours`;
  if (seconds < 3600) return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`;
  const h = Math.floor(seconds / 3600);
  return `${h} h ${Math.round((seconds % 3600) / 60)} min`;
}

/** The cadence as a flag value: "5m", "1h", "90m". */
export function cadenceFlag(seconds: number): string {
  if (seconds % 86_400 === 0) return `${seconds / 86_400}d`;
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

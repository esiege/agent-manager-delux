// A loop with nothing to do slows down, then stops. After a few idle runs in a row its wait doubles
// at each one more, and after a longer streak it's told to cancel its schedule. New work (a queued
// task, a comment, an answer, a job that ended) starts it again with a message. On for every loop
// unless the owner turns it off.

import type { Loop } from './contract';

export const IDLE_SLOW_AFTER = 3;
export const IDLE_STOP_AFTER = 8;
/** The settings' bounds: a stop after more than this many is as good as none. */
export const IDLE_AFTER_MAX = 100;
/** A slowed loop never waits longer than this. */
export const IDLE_SLOWEST_SECONDS = 2 * 3600;
/** Nor a lead longer than this: it watches for work that nothing announces. */
export const IDLE_LEAD_SLOWEST_SECONDS = 30 * 60;

/** The owner's say on it for a loop (Loop.idleSettings). Missing: on, with the usual numbers. */
export interface LoopIdleSettings {
  off?: boolean;
  /** Idle runs in a row before it slows down. */
  slowAfter?: number;
  /** Idle runs in a row before it stops. */
  stopAfter?: number;
}

/** The settings as given, or why not. Null is the usual ones. */
export function checkLoopIdleSettings(raw: unknown): { ok: true; value: LoopIdleSettings | null } | { ok: false; error: string } {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'idleSettings must be an object or null' };
  const { off, slowAfter, stopAfter } = raw as Record<string, unknown>;
  if (off !== undefined && typeof off !== 'boolean') return { ok: false, error: 'idleSettings.off must be true or false' };
  for (const [name, n] of [['slowAfter', slowAfter], ['stopAfter', stopAfter]] as const) {
    if (n !== undefined && (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > IDLE_AFTER_MAX)) return { ok: false, error: `idleSettings.${name} must be a whole number from 1 to ${IDLE_AFTER_MAX}` };
  }
  const slow = (slowAfter as number | undefined) ?? IDLE_SLOW_AFTER;
  const stop = (stopAfter as number | undefined) ?? IDLE_STOP_AFTER;
  if (stop <= slow) return { ok: false, error: 'It must slow down before it stops: give stopAfter more runs than slowAfter' };
  const value: LoopIdleSettings = { ...(off ? { off: true } : {}), ...(slow !== IDLE_SLOW_AFTER ? { slowAfter: slow } : {}), ...(stop !== IDLE_STOP_AFTER ? { stopAfter: stop } : {}) };
  return { ok: true, value: Object.keys(value).length ? value : null };
}

export function idleSettingsOf(loop: Pick<Loop, 'idleSettings'>): { on: boolean; slowAfter: number; stopAfter: number } {
  const s = loop.idleSettings;
  return { on: !s?.off, slowAfter: s?.slowAfter ?? IDLE_SLOW_AFTER, stopAfter: s?.stopAfter ?? IDLE_STOP_AFTER };
}

/** Its latest ended runs, one after another, that were idle, since it was last started afresh (Loop.idleFrom). */
export function idleRunsInARow(loop: Pick<Loop, 'runs' | 'idleFrom'>): number {
  let n = 0;
  for (const r of loop.runs) {
    if (!r.endedAt) continue;
    if (!r.idle || (loop.idleFrom && r.startedAt < loop.idleFrom)) break;
    n++;
  }
  return n;
}

/** Waits a schedule can keep on the clock: a cron job can't do every 40 or 80 minutes. */
const WAITS = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60, 120].map((m) => m * 60);

/**
 * How long a loop waits between runs after `idle` idle ones in a row: its cadence doubled once at
 * slowAfter and again at each one more, down to a wait a schedule can keep. Null while it isn't slowed.
 */
export function slowedSeconds(cadence: number | null, idle: number, slowAfter: number, lead = false): number | null {
  const most = lead ? IDLE_LEAD_SLOWEST_SECONDS : IDLE_SLOWEST_SECONDS;
  if (!cadence || idle < slowAfter || cadence >= most) return null;
  const doubled = Math.min(most, cadence * 2 ** Math.min(20, idle - slowAfter + 1));
  const wait = WAITS.filter((w) => w <= doubled).pop() ?? 0;
  return wait > cadence ? wait : null;
}

/** How often it runs now: slower than its cadence while it's slowed down. */
export function loopEverySeconds(loop: Pick<Loop, 'cadenceSeconds' | 'idleSlow'>): number | null {
  return loop.idleSlow && !loop.idleSlow.over ? loop.idleSlow.seconds : loop.cadenceSeconds;
}

/** A run this much sooner than the cadence after the one before it came early. */
const EARLY = 0.5;
/** Early runs in a row, each after an idle one, before the loop is told of them: one can be a job that ended. */
export const IDLE_EARLY_RUNS = 3;

/**
 * Its latest runs, one after another, that each came early after an idle run: a second schedule, or
 * a session that starts again as soon as it's done. Runs from before its cadence was set don't count.
 */
export function earlyIdleRuns(loop: Pick<Loop, 'runs' | 'cadenceSeconds' | 'cadenceChange' | 'idleFrom'>): number {
  if (!loop.cadenceSeconds) return 0;
  const from = [loop.cadenceChange?.steps[0]?.at ?? '', loop.idleFrom ?? ''].reduce((a, b) => (b > a ? b : a));
  let n = 0;
  for (let i = 0; i + 1 < loop.runs.length; i++) {
    const before = loop.runs[i + 1]!;
    if (!before.idle || before.startedAt < from) break;
    if (Date.parse(loop.runs[i]!.startedAt) - Date.parse(before.startedAt) >= loop.cadenceSeconds * 1000 * EARLY) break;
    n++;
  }
  return n;
}

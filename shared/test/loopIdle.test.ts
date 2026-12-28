import { describe, expect, it } from 'vitest';
import { checkLoopIdleSettings, earlyIdleRuns, idleRunsInARow, idleSettingsOf, slowedSeconds, type LoopRun } from '../src';

const at = (min: number) => new Date(Date.parse('2026-12-28T12:00:00Z') + min * 60_000).toISOString();
/** Newest first: runs that started at these minutes, a minute each. */
const runs = (...of: [number, boolean][]) => of.map(([m, idle]) => ({ id: String(m), startedAt: at(m), endedAt: at(m + 1), idle }) as LoopRun);

describe('slowing down with nothing to do', () => {
  it('doubles the wait at each idle run past the third, to waits a schedule can keep', () => {
    expect([2, 3, 4, 5, 6, 7, 8].map((n) => slowedSeconds(300, n, 3))).toEqual([null, 600, 1200, 1800, 3600, 7200, 7200]);
    expect(slowedSeconds(1800, 3, 3)).toBe(3600);
    expect(slowedSeconds(1800, 5, 3)).toBe(7200);
  });
  it('never makes a loop faster, and keeps a lead to half an hour', () => {
    expect(slowedSeconds(7200, 9, 3)).toBeNull();
    expect(slowedSeconds(86_400, 9, 3)).toBeNull();
    expect(slowedSeconds(null, 9, 3)).toBeNull();
    expect(slowedSeconds(300, 9, 3, true)).toBe(1800);
    expect(slowedSeconds(1800, 9, 3, true)).toBeNull();
  });
  it('counts the idle runs since the last with work, or since it was started again', () => {
    const list = runs([20, true], [15, true], [10, true], [5, false], [0, true]);
    expect(idleRunsInARow({ runs: list })).toBe(3);
    expect(idleRunsInARow({ runs: list, idleFrom: at(12) })).toBe(2);
    expect(idleRunsInARow({ runs: [{ ...list[0]!, endedAt: null }, ...list.slice(1)] })).toBe(2);
  });
  it('spots runs that keep coming early after idle ones, on the cadence in force', () => {
    const list = runs([6, true], [4, true], [2, true], [0, true]);
    expect(earlyIdleRuns({ runs: list, cadenceSeconds: 1800 })).toBe(3);
    expect(earlyIdleRuns({ runs: list, cadenceSeconds: 120 })).toBe(0);
    // Its runs from before the cadence was set kept the old one.
    expect(earlyIdleRuns({ runs: list, cadenceSeconds: 1800, cadenceChange: { seconds: 1800, fromSeconds: 120, by: 'owner', steps: [{ step: 'asked', at: at(5) }] } })).toBe(0);
    expect(earlyIdleRuns({ runs: runs([6, true], [4, false], [2, true]), cadenceSeconds: 1800 })).toBe(0);
  });
  it('is on unless turned off, and stops only after it slowed down', () => {
    expect(idleSettingsOf({})).toEqual({ on: true, slowAfter: 3, stopAfter: 8 });
    expect(checkLoopIdleSettings({ slowAfter: 3, stopAfter: 8 })).toEqual({ ok: true, value: null });
    expect(checkLoopIdleSettings({ off: true })).toEqual({ ok: true, value: { off: true } });
    expect(checkLoopIdleSettings({ slowAfter: 9 }).ok).toBe(false);
    expect(checkLoopIdleSettings({ stopAfter: 2.5 }).ok).toBe(false);
  });
});

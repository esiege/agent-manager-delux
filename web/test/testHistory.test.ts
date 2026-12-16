import type { TestCase, TestRun } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { fileOutcome, fileStats, historyBars, runsByFile, shortDuration } from '../src/lib/testHistory';

const run = (over: Partial<TestRun>): TestRun =>
  ({
    id: 'r',
    command: 'npm test',
    runner: 'vitest',
    outcome: 'passed',
    passed: 3,
    failed: 0,
    skipped: 0,
    durationMs: 1000,
    failures: [],
    excerpt: null,
    at: '2026-12-15T10:00:00Z',
    agentId: 'a',
    agentName: 'a',
    sessionId: 's',
    machine: 'm',
    project: 'p',
    branch: null,
    story: null,
    loop: null,
    receivedAt: '2026-12-15T10:00:00Z',
    ...over,
  }) as TestRun;
const test = { id: 't', project: 'p', file: 'src/auth.test.ts', language: 'ts', name: 'auth > rejects a bad token', line: 3 } as TestCase;
const others = ['src/billing.test.ts'];

describe('fileOutcome', () => {
  it('counts whole-suite runs, and the runs that name the file', () => {
    expect(fileOutcome(run({}), test.file, 'ts', [test], others)).toBe('passed');
    expect(fileOutcome(run({ command: 'npx vitest run src/auth.test.ts' }), test.file, 'ts', [test], others)).toBe('passed');
  });
  it('leaves out runs of other files and other languages', () => {
    expect(fileOutcome(run({ command: 'npx vitest run billing.test.ts' }), test.file, 'ts', [test], others)).toBeNull();
    expect(fileOutcome(run({ runner: 'pytest', command: 'pytest' }), test.file, 'ts', [test], others)).toBeNull();
  });
  it('fails the file when a failure names it or its test', () => {
    expect(fileOutcome(run({ outcome: 'failed', failures: ['src/auth.test.ts > x'] }), test.file, 'ts', [test], others)).toBe('failed');
    expect(fileOutcome(run({ outcome: 'failed', failures: ['rejects a bad token'] }), test.file, 'ts', [test], others)).toBe('failed');
    expect(fileOutcome(run({ outcome: 'failed', failures: ['billing.test.ts > y'] }), test.file, 'ts', [test], others)).toBe('passed');
    expect(fileOutcome(run({ outcome: 'failed', failures: [] }), test.file, 'ts', [test], others)).toBe('unclear');
  });
});

describe('runsByFile, fileStats and historyBars', () => {
  const billing = { ...test, id: 'b', file: 'src/billing.test.ts', name: 'billing > adds tax' } as TestCase;
  const now = Date.parse('2026-12-15T12:00:00');
  const runs = [
    run({ at: '2026-12-15T09:00:00', durationMs: 2000 }),
    run({ at: '2026-12-15T08:00:00', outcome: 'failed', failures: ['auth.test.ts > x'], durationMs: 4000 }),
    run({ at: '2026-12-13T09:00:00', command: 'npx vitest run billing.test.ts', durationMs: null }),
  ];
  const by = runsByFile(runs, 'p', [test, billing]);
  it('gives each file the runs that ran it', () => {
    expect(by.get(test.file)!.map((r) => r.outcome)).toEqual(['passed', 'failed']);
    expect(by.get(billing.file)!.map((r) => r.outcome)).toEqual(['passed', 'passed', 'passed']);
  });
  it('takes a command naming a test as naming its file', () => {
    const scenario = { ...test, id: 's', file: 'Source/Vw/VwHudScenarios.cpp', language: 'cpp', name: 'Hud.NoTextOverlaps' } as TestCase;
    const audio = { ...test, id: 'a', file: 'Source/Vw/VwAudioScenarios.cpp', language: 'cpp', name: 'Audio.EngineThroughTheGears' } as TestCase;
    const r = runsByFile([run({ runner: null, command: 'run_scenarios -Filter Hud.NoTextOverlaps' })], 'p', [scenario, audio]);
    expect(r.get(scenario.file)).toHaveLength(1);
    expect(r.get(audio.file)).toHaveLength(0);
  });
  it('counts them and their times', () => {
    expect(fileStats(by.get(test.file)!)).toMatchObject({ runs: 2, passed: 1, failed: 1, timed: 2, totalMs: 6000, avgMs: 3000 });
    expect(fileStats(by.get(billing.file)!)).toMatchObject({ runs: 3, timed: 2 });
    expect(shortDuration(3000)).toBe('3 s');
    expect(shortDuration(125_000)).toBe('2 min 5 s');
    expect(shortDuration(7_500_000)).toBe('2 h 5 min');
  });
  it('counts runs per day of the period', () => {
    const { bars, per } = historyBars(by.get(billing.file)!, 7, now);
    expect(per).toBe('day');
    expect(bars).toHaveLength(7);
    expect(bars[6]).toMatchObject({ Passed: 2, Failed: 0 });
    expect(bars[4]).toMatchObject({ Passed: 1 });
  });
});

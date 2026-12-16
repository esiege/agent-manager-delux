import type { TestCase, TestRun } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { fileHistory, fileOutcome } from '../src/lib/testHistory';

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

describe('fileHistory', () => {
  it('counts runs per day', () => {
    const now = Date.parse('2026-12-15T12:00:00');
    const runs = [run({ at: '2026-12-15T09:00:00' }), run({ at: '2026-12-15T08:00:00', outcome: 'failed', failures: ['auth.test.ts'] }), run({ at: '2026-12-13T09:00:00' })];
    const h = fileHistory(runs, 'p', test.file, 'ts', [test], others, 7, now);
    expect(h.bars).toHaveLength(7);
    expect(h.bars[6]).toMatchObject({ Passed: 1, Failed: 1 });
    expect(h.bars[4]).toMatchObject({ Passed: 1, Failed: 0 });
    expect(h.runs).toHaveLength(3);
  });
});

import { describe, expect, it } from 'vitest';
import type { Agent, Feedback, LockJob, Loop, TaskSummary, TestRun } from '@agent-manager-delux/shared';
import { analyze, summaryPrompt, type Facts } from '../src/handlers/bottlenecks';

const now = new Date('2026-12-15T12:00:00Z');
const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const none: Facts = { loops: [], feedback: [], lockJobs: [], tasks: [], testRuns: [], agents: [] };

const question = (over: Partial<Feedback>): Feedback =>
  ({ id: 'f', agentName: 'Task loop', project: 'Game', title: 'Pick a color', body: 'Which?', questions: [{}], status: 'open', createdAt: ago(10), updatedAt: ago(10), history: [], ...over }) as unknown as Feedback;
const loop = (over: Partial<Loop>): Loop => ({ id: 'l', name: 'Task loop', title: 'Task loop', project: 'Game', paused: false, cadenceSeconds: 3600, runs: [], ...over }) as unknown as Loop;

describe('bottleneck reports', () => {
  it('finds nothing in an empty system', () => {
    expect(analyze(none, now, 7, null)).toEqual([]);
  });

  it('ranks time waiting on you above a smaller lock wait', () => {
    const facts: Facts = {
      ...none,
      feedback: [
        question({ holds: { project: 'Game', key: 'T-1' } }),
        question({ id: 'g', permission: { requestId: 'p' }, createdAt: ago(30), history: [{ status: 'closed', at: ago(20), by: 'me', note: null }], status: 'closed' }),
        // Asked while the loop went on with its default: holds nothing up.
        question({ id: 'h', createdAt: ago(100) }),
      ],
      lockJobs: [{ id: 'j', lock: 'build', machine: 'pc', loop: 'Tests loop', project: 'Game', queuedAt: ago(5), startedAt: ago(3), endedAt: ago(2) } as unknown as LockJob],
    };
    const found = analyze(facts, now, 7, null);
    expect(found.map((f) => f.kind)).toEqual(['you', 'locks']);
    expect(found[0]).toMatchObject({ hours: 20, title: 'Work waited 20 h for your answer' });
    expect(found[0]?.details).toContain('Not counted: 1 other question, asked while the agent went on with its default.');
    expect(found[1]).toMatchObject({ hours: 2, link: '/locks' });
  });

  it('sizes loop steps, idle runs, stuck tasks, red tests and waiting agents', () => {
    const facts: Facts = {
      loops: [
        loop({
          runs: [
            { id: 'r1', startedAt: ago(6), endedAt: ago(5), idle: false, statusSeconds: { Build: 1800, Tests: 900, Locked: 600 } },
            { id: 'r2', startedAt: ago(2), endedAt: ago(2), idle: true, statusSeconds: {} },
          ] as unknown as Loop['runs'],
        }),
      ],
      feedback: [],
      lockJobs: [],
      tasks: [
        { key: 'T-1', title: 'Fix jump', project: 'Game', status: 'blocked', updatedAt: ago(48) } as unknown as TaskSummary,
        { key: 'T-2', title: 'Menus', project: 'Game', status: 'doing', startedAt: ago(100), updatedAt: ago(100) } as unknown as TaskSummary,
      ],
      testRuns: [
        { project: 'Game', at: ago(8), outcome: 'failed', failures: ['a > b'] } as unknown as TestRun,
        { project: 'Game', at: ago(4), outcome: 'passed', failures: [] } as unknown as TestRun,
      ],
      agents: [{ name: 'claude', project: 'Game', state: 'waiting', endedAt: null, lastReportAt: ago(1), lastSeen: ago(0), activity: 'Allow Bash?' } as unknown as Agent],
    };
    const found = analyze(facts, now, 7, 'Game');
    const by = Object.fromEntries(found.map((f) => [f.title, f.hours]));
    expect(by['Loops spent 30 min in Build (50% of their run time)']).toBe(0.5);
    expect(by['Loops waited 10 min for a lock']).toBe(0.2);
    expect(by['1 loop run found nothing to do (about 1 h of loop time unused)']).toBe(1);
    expect(by['1 task blocked and 1 in progress with no work for 3 days']).toBe(48 + 28);
    expect(by["Game's tests were failing for 4 h"]).toBe(4);
    expect(by['1 agent stopped, waiting on a prompt']).toBe(1);
    // Another project's report leaves these out.
    expect(analyze(facts, now, 7, 'Other')).toEqual([]);
    expect(summaryPrompt(found, 7, 'Game')).toContain('"kind": "tasks"');
  });
});

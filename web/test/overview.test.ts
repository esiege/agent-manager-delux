import type { CrashRecord, Feedback, LoopRun, LoopView, Release } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { summarizeFeedback, summarizeLoops, summarizeReleases, summarizeRuntime } from '../src/lib/overview';

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const ago = (hours: number) => new Date(NOW - hours * 3600_000).toISOString();

const feedback = (id: string, status: Feedback['status'], hoursAgo = 1) => ({ id, status, createdAt: ago(hoursAgo) }) as Feedback;

const run = (hoursAgo: number, extra: Partial<LoopRun> = {}) =>
  ({ id: `r${hoursAgo}`, startedAt: ago(hoursAgo), endedAt: ago(hoursAgo - 0.1), idle: false, ...extra }) as LoopRun;

const loop = (id: string, extra: Partial<LoopView> = {}) =>
  ({ id, name: id, paused: false, agentState: 'idle', runs: [], lastRunAt: null, createdAt: ago(100), ...extra }) as LoopView;

describe('summarizeFeedback', () => {
  it('splits open, in progress and done, newest open first', () => {
    const s = summarizeFeedback([
      feedback('a', 'open', 5),
      feedback('b', 'open', 1),
      feedback('c', 'implementing'),
      feedback('d', 'sent'),
      feedback('e', 'closed'),
    ]);
    expect(s.open.map((f) => f.id)).toEqual(['b', 'a']);
    expect(s.inProgress).toBe(2);
    expect(s.done).toBe(1);
  });
});

describe('summarizeLoops', () => {
  it('counts active, running, paused and stopped loops, and the last day of runs', () => {
    const s = summarizeLoops(
      [
        loop('running', { agentState: 'working', runs: [run(0.5, { endedAt: null }), run(3, { idle: true })], lastRunAt: ago(0.5) }),
        loop('between', { runs: [run(2), run(30)], lastRunAt: ago(2) }),
        loop('paused', { paused: true, runs: [run(1)] }),
        loop('gone', { agentState: null, runs: [run(1, { endedAt: null })] }),
      ],
      NOW,
    );
    expect(s.active).toBe(2);
    expect(s.runningNow.map((l) => l.id)).toEqual(['running']);
    expect(s.paused).toBe(1);
    expect(s.stopped).toBe(1);
    expect(s.runsLastDay).toBe(5);
    expect(s.idleLastDay).toBe(1);
    expect(s.recent[0]!.id).toBe('running');
  });

  it("doesn't count a run its session lost as one going on", () => {
    const open = run(5, { endedAt: null, agentId: 'a' });
    const s = summarizeLoops([loop('lost', { agentId: 'a', agentState: 'working', runs: [open], lastRunAt: ago(5), agentIdleAt: ago(4.5) })], NOW);
    expect(s.runningNow).toEqual([]);
    expect(s.active).toBe(1);
  });
});

describe('summarizeReleases', () => {
  it('counts releases and games in the window, newest first', () => {
    const rel = (id: string, project: string, hoursAgo: number) => ({ id, project, agentName: 'x', releasedAt: ago(hoursAgo), createdAt: ago(hoursAgo) }) as Release;
    const s = summarizeReleases([rel('old', 'a', 24 * 10), rel('one', 'a', 5), rel('two', 'b', 1), rel('three', 'a', 30)], NOW, 7);
    expect(s.recent).toBe(3);
    expect(s.projects).toBe(2);
    expect(s.latest.map((r) => r.id)).toEqual(['two', 'one', 'three', 'old']);
  });
});

describe('summarizeRuntime', () => {
  it('picks out the crashes of the last day', () => {
    const crash = (id: string, hoursAgo: number) => ({ id, at: ago(hoursAgo) }) as CrashRecord;
    const s = summarizeRuntime([], [crash('old', 48), crash('new', 2)], NOW);
    expect(s.crashes).toBe(2);
    expect(s.crashesLastDay.map((c) => c.id)).toEqual(['new']);
    expect(s.latestCrashes[0]!.id).toBe('new');
  });
});

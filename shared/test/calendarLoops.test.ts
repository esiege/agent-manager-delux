import { describe, expect, it } from 'vitest';
import { calendarParticipants, loopOpenJob, loopRunGoing, mergeLockJobs, settleLoopJobs, type Agent, type CalendarEvent, type Loop } from '../src';

const now = Date.parse('2026-12-17T19:00:00Z');
const at = (hhmm: string) => `2026-12-17T${hhmm}:00.000Z`;

const event = { id: 'e1', kind: 'shutdown', machine: 'pc', startsAt: at('18:00'), endsAt: null, byAgentId: null, loopId: null, replies: [], told: [] } as unknown as CalendarEvent;
const agent = { id: 'pc/claude/s1', name: 's1', machine: 'pc', kind: 'claude-code', state: 'idle', lastSeenAt: at('18:59'), idleAt: at('18:48') } as unknown as Agent;

function loop(extra: Partial<Loop>): Loop {
  return {
    id: 'l1', name: 'Task loop', title: null, machine: 'pc', agentId: agent.id, paused: false, lastRunAt: at('18:47'),
    runs: [{ id: 'r2', agentId: agent.id, startedAt: at('18:47'), endedAt: at('18:48') }],
    jobs: [], ...extra,
  } as unknown as Loop;
}

describe('the Events tab and the Loops tab agree on loops', () => {
  it('waits on a job an earlier run queued that never said it was done, and the Loops tab finds the same job', () => {
    const l = loop({ jobs: [{ id: 'j', runId: 'r1', name: 'Build', state: 'running', queuedAt: at('15:12'), startedAt: at('15:45'), endedAt: null }] as Loop['jobs'] });
    expect(loopOpenJob(l, now)?.name).toBe('Build');
    expect(calendarParticipants(event, [l], [agent], now)[0]).toMatchObject({ state: 'busy', why: 'Its Build job is still going' });
  });

  it("takes a job's end from the history when the loop's copy lost it", () => {
    const l = loop({ jobs: [{ id: 'j', runId: 'r1', name: 'Build', state: 'running', queuedAt: at('15:12'), startedAt: at('15:45'), endedAt: null }] as Loop['jobs'] });
    const settled = settleLoopJobs(l, new Map([['j', { state: 'failed' as const, startedAt: at('15:45'), endedAt: at('15:47') }]]));
    expect(settled.jobs![0]).toMatchObject({ state: 'failed', endedAt: at('15:47') });
    expect(loopOpenJob(settled, now)).toBeNull();
    expect(mergeLockJobs([l], [{ ...settled.jobs![0]!, loopId: 'l1', loop: 'Task loop', project: null, machine: 'pc' }])[0]!.endedAt).toBe(at('15:47'));
  });

  it('is idle when the last run and its jobs are done', () => {
    const l = loop({ jobs: [{ id: 'j', runId: 'r1', name: 'Build', state: 'done', queuedAt: at('15:12'), startedAt: at('15:45'), endedAt: at('16:30') }] as Loop['jobs'] });
    expect(loopRunGoing({ ...l, agentState: 'idle' }, now)).toBe(false);
    expect(calendarParticipants(event, [l], [agent], now)[0]).toMatchObject({ state: 'idle' });
  });
});

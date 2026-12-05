import type { AgentView, Feedback, LoopView } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { bucket, bucketCounts, dashboardGroups, formatSpan, loopsByAgentId, loopsJump, openQuestionsByAgent, pendingPermissions, questionsJump, stateSince } from '../src/lib/dashboard';

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();

const agent = (id: string, state: AgentView['effectiveState'], extra: Partial<AgentView> = {}) =>
  ({
    id,
    name: id,
    kind: 'claude-code',
    machine: 'pc',
    project: id,
    parentId: null,
    state,
    effectiveState: state,
    turn: null,
    result: null,
    lastSeen: ago(0.1),
    lastReportAt: ago(0.2),
    endedAt: null,
    runningChildren: 0,
    ...extra,
  }) as AgentView;

describe('dashboard', () => {
  it('puts agents that want the owner first and leaves out old stopped ones', () => {
    const groups = dashboardGroups(
      [
        agent('idle', 'idle'),
        agent('wait', 'waiting'),
        agent('work', 'working'),
        agent('old', 'stopped', { result: { title: 'x', at: ago(30) } as AgentView['result'] }),
        agent('fresh', 'stopped', { result: { title: 'x', at: ago(1) } as AgentView['result'] }),
      ],
      NOW,
    );
    expect(groups.map((g) => g.lead.id)).toEqual(['wait', 'work', 'idle', 'fresh']);
    expect(bucketCounts(groups)).toMatchObject({ waiting: 1, working: 1, idle: 1, done: 1 });
    expect(bucket(groups[3]!.lead)).toBe('done');
  });

  it('times a state from when it began', () => {
    expect(stateSince(agent('a', 'working', { turn: { startedAt: ago(2), endedAt: null } as AgentView['turn'] }))).toBe(ago(2));
    expect(stateSince(agent('a', 'idle', { turn: { startedAt: ago(2), endedAt: ago(1) } as AgentView['turn'] }))).toBe(ago(1));
    expect(stateSince(agent('a', 'waiting', { permissions: [{ id: 'p', tool: 'Bash', summary: 'ls', at: ago(0.5) }] }))).toBe(ago(0.5));
  });

  it('lists only the prompts not answered yet, of a running session', () => {
    const permissions = [
      { id: 'p1', tool: 'Bash', summary: 'a', at: ago(1), decision: 'allow' as const },
      { id: 'p2', tool: 'Bash', summary: 'b', at: ago(0.5) },
    ];
    expect(pendingPermissions(agent('a', 'waiting', { permissions })).map((p) => p.id)).toEqual(['p2']);
    expect(pendingPermissions(agent('a', 'stopped', { permissions }))).toEqual([]);
  });

  it('counts open questions and active loops by agent', () => {
    const fb = (agentId: string, status: Feedback['status']) => ({ agentId, status }) as Feedback;
    const questions = openQuestionsByAgent([fb('a', 'open'), fb('a', 'open'), fb('a', 'closed'), fb('b', 'sent')]);
    expect([...questions].map(([id, list]) => [id, list.length])).toEqual([['a', 2]]);
    const loop = (id: string, extra: Partial<LoopView>) =>
      ({ id, agentId: 'a', paused: false, agentState: 'idle', runs: [], lastRunAt: ago(1), ...extra }) as LoopView;
    const byAgent = loopsByAgentId([
      loop('done', {}),
      loop('live', { runs: [{ endedAt: null } as LoopView['runs'][number]] }),
      loop('paused', { paused: true }),
      loop('gone', { agentState: null }),
    ]);
    expect(byAgent.get('a')!.map((l) => l.id)).toEqual(['live', 'done']);
  });

  it('formats spans short', () => {
    expect(formatSpan(30_000)).toBe('now');
    expect(formatSpan(14 * 60_000)).toBe('14m');
    expect(formatSpan(125 * 60_000)).toBe('2h 5m');
    expect(formatSpan(50 * 3600_000)).toBe('2d');
  });

  it('links questions to the Feedback tab filtered to them, and highlights each', () => {
    const fb = (id: string, agentName: string, project: string | null) => ({ id, agentName, project, status: 'open' }) as Feedback;
    expect(questionsJump([fb('1', 'Twisted', 'TV'), fb('2', 'Twisted', 'TV')])).toEqual({
      to: '/feedback?status=waiting&agent=Twisted',
      flash: ['feedback-1', 'feedback-2'],
    });
    expect(questionsJump([fb('1', 'Twisted', 'TV'), fb('2', 'Other', 'TV')]).to).toBe('/feedback?status=waiting&game=TV');
    expect(questionsJump([fb('1', 'Twisted', null), fb('2', 'Other', 'TV')]).to).toBe('/feedback?status=waiting');
  });

  it("links loops to their project's loops, or by id when they share none", () => {
    const loop = (id: string, project: string | null) => ({ id, project }) as LoopView;
    expect(loopsJump([loop('a', 'Twisted World')])).toEqual({ to: '/loops?project=Twisted+World', flash: ['loop-a'] });
    expect(loopsJump([loop('a', 'TV'), loop('b', 'Other')])).toEqual({ to: '/loops?id=a', flash: ['loop-a', 'loop-b'] });
    expect(loopsJump([loop('a', null)]).to).toBe('/loops?id=a');
  });
});

import { describe, expect, it } from 'vitest';
import type { Agent, AgentEvent, Task, TaskEffortResponse, TaskSummary } from '@agent-manager-delux/shared';
import { keysNamedIn, taskEffort, taskEffortOf } from '../src/handlers/taskEffort';
import { guarded, type Ctx, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';
import type { WorkEvent } from '../src/store/types';

const NOW = Date.parse('2026-12-09T20:00:00Z');
const LOOP = 'pc/claude/loop';
const OTHER = 'pc/claude/other';

const task = (key: string, over: Partial<TaskSummary> = {}): TaskSummary =>
  ({
    id: `id-${key}`,
    project: 'Game',
    key,
    title: key,
    bodyChars: 0,
    status: 'done',
    type: null,
    group: null,
    source: null,
    note: null,
    agentId: null,
    agentName: null,
    createdAt: '2026-12-09T08:00:00Z',
    updatedAt: '2026-12-09T18:00:00Z',
    startedAt: '2026-12-09T10:00:00Z',
    doneAt: '2026-12-09T18:00:00Z',
    keyName: null,
    ...over,
  }) as TaskSummary;

const agents = [
  { id: LOOP, project: 'Game', parentId: null, lastSeen: '2026-12-09T19:59:00Z' },
  { id: OTHER, project: 'Other game', parentId: null, lastSeen: '2026-12-09T19:59:00Z' },
  { id: `${LOOP}/sub`, project: 'Game', parentId: LOOP, lastSeen: '2026-12-09T19:59:00Z' },
];

const turn = (agentId: string, from: string, to: string | null, story: string | null = null): WorkEvent => ({
  agentId,
  type: 'turn',
  at: to ?? from,
  story,
  startedAt: `2026-12-09T${from}:00Z`,
  endedAt: to ? `2026-12-09T${to}:00Z` : null,
});
const report = (agentId: string, at: string, title: string): WorkEvent => ({ agentId, type: 'result', at: `2026-12-09T${at}:00Z`, story: null, title });

describe('keysNamedIn', () => {
  it('finds every key in a report, and numbered tasks', () => {
    expect(keysNamedIn('T-2173 done; T-1917 and t-2182 in progress')).toEqual(['T-2173', 'T-1917', 'T-2182']);
    expect(keysNamedIn('tasks 12 and 14 done')).toEqual(['T-12', 'T-14']);
    expect(keysNamedIn('v1.51.59, nothing here')).toEqual([]);
  });
});

describe('taskEffortOf', () => {
  it('counts the requests a story or a report named, shared between the tasks a request named', () => {
    const tasks = [task('T-1'), task('T-2')];
    const events = [
      // The story names T-1: 30 min.
      turn(LOOP, '10:00', '10:30', 'T-1: the ring'),
      // A loop run with nothing in its story: its report names both, 20 min shared.
      turn(LOOP, '11:00', '11:20', 'Task loop'),
      report(LOOP, '11:19', 'T-1 done; T-2 in progress'),
      // A report sent just after its request ended still counts for it.
      turn(LOOP, '12:00', '12:10'),
      report(LOOP, '12:11', 'T-2: built'),
      // A request no report or story names doesn't count.
      turn(LOOP, '13:00', '14:00', 'Task loop'),
    ];
    const effort = taskEffortOf(tasks, events, agents, NOW);
    expect(effort.get('id-T-1')).toEqual({ seconds: 30 * 60 + 10 * 60, requests: 2, sessions: 1 });
    expect(effort.get('id-T-2')).toEqual({ seconds: 10 * 60 + 10 * 60, requests: 2, sessions: 1 });
  });

  it('leaves out requests after the task was done, of another project, and of sub-agents', () => {
    const tasks = [task('T-1', { doneAt: '2026-12-09T12:00:00Z' })];
    const events = [
      turn(LOOP, '11:00', '11:30', 'T-1: the ring'),
      // Its story still names T-1 after it was done.
      turn(LOOP, '13:00', '14:00', 'T-1: the ring'),
      // Another project's T-1.
      turn(OTHER, '11:00', '11:45', 'T-1: something else'),
      // A sub-agent's request is inside its session's; its report counts for the session's.
      turn(`${LOOP}/sub`, '11:05', '11:25', 'T-1: the ring'),
      report(`${LOOP}/sub`, '11:20', 'T-1: half'),
    ];
    expect(taskEffortOf(tasks, events, agents, NOW).get('id-T-1')).toEqual({ seconds: 30 * 60, requests: 1, sessions: 1 });
  });

  it('counts a request still going up to when its agent was last heard from', () => {
    const tasks = [task('T-1', { status: 'done', doneAt: '2026-12-09T19:58:00Z' })];
    const effort = taskEffortOf(tasks, [turn(LOOP, '19:00', null, 'T-1: going')], agents, NOW);
    expect(effort.get('id-T-1')?.seconds).toBe(59 * 60);
  });
});

describe('GET /api/v1/tasks/effort', () => {
  it("gives the owner the agent time of the period's done tasks", async () => {
    const clock = new Date(NOW);
    const store = new MemoryStore(undefined, () => clock);
    const ctx: Ctx = { store, now: () => clock, env: { OWNER_LOGINS: 'owner@example.com' } };
    await store.putAgent({ id: LOOP, name: 'Task loop', kind: 'claude-code', machine: 'pc', project: 'Game', parentId: null, lastSeen: '2026-12-09T19:59:00Z' } as Agent);
    await store.putTask({ ...task('T-1'), body: null, history: [] } as Task);
    await store.putTask({ ...task('T-9', { doneAt: '2026-10-01T00:00:00Z', createdAt: '2026-09-30T00:00:00Z', startedAt: null }), body: null, history: [] } as Task);
    const event = (over: Partial<AgentEvent>): AgentEvent => ({ id: Math.random().toString(36).slice(2), agentId: LOOP, type: 'turn', at: '', receivedAt: clock.toISOString(), state: null, activity: null, link: null, details: null, ...over });
    await store.addEvents([
      event({ type: 'turn', at: '2026-12-09T10:30:00Z', story: 'T-1: the ring', turn: { prompt: null, startedAt: '2026-12-09T10:00:00Z', endedAt: '2026-12-09T10:30:00Z', outcome: 'done', reason: null } } as Partial<AgentEvent>),
    ]);

    const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: 'owner@example.com' })).toString('base64'));
    const req: Req = { method: 'GET', url: 'https://manager.test/api/v1/tasks/effort?days=7', headers, body: '' };
    const res = await guarded(taskEffort, () => {})(req, ctx);
    const body = res.body as TaskEffortResponse;
    expect(body.effort).toEqual({ 'id-T-1': { seconds: 1800, requests: 1, sessions: 1 } });
    expect(body.doneSince).toBe('2026-12-01T20:00:00.000Z');

    const anon = await guarded(taskEffort, () => {})({ ...req, headers: new Headers({ host: 'manager.test' }) }, ctx);
    expect(anon.status).toBe(401);
  });
});

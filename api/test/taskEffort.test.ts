import { describe, expect, it } from 'vitest';
import type { Agent, AgentEvent, Task, TaskEffortResponse, TaskSummary } from '@agent-manager-delux/shared';
import { keysNamedIn, reopenedAt, taskEffort, taskEffortOf } from '../src/handlers/taskEffort';
import { guarded, type Ctx, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';
import { nextTurn } from '../src/handlers/ingest';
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

describe('what a task ran at and how it turned out', () => {
  const MAX = { model: 'claude-opus-5-6', effort: 'max' };
  const MED = { model: 'claude-opus-5-6', effort: 'medium' };
  const ran = (from: string, to: string, story: string, over: Partial<WorkEvent> = {}): WorkEvent => ({ ...turn(LOOP, from, to, story), outcome: 'finished', engines: [MAX], ...over });
  const used = (agentId: string, at: string, output: number): WorkEvent => ({
    agentId,
    type: 'usage',
    at: `2026-12-09T${at}:00Z`,
    story: null,
    tokens: output + 10,
  });

  it("keeps each model and effort once, and counts sub-agents' tokens", () => {
    const events = [ran('10:00', '10:30', 'T-1: a'), ran('11:00', '11:30', 'T-1: a', { engines: [MED, MAX] }), used(LOOP, '10:30', 90), used(`${LOOP}/sub`, '10:50', 190), used(LOOP, '15:00', 999)];
    expect(taskEffortOf([task('T-1')], events, agents, NOW).get('id-T-1')).toMatchObject({ engines: [MAX, MED], tokens: 300 });
  });

  it("takes a loop run's when the request didn't keep one", () => {
    const runs = [{ agentId: LOOP, startedAt: '2026-12-09T10:01:00Z', engines: [MED] }];
    const got = taskEffortOf([task('T-1')], [ran('10:00', '10:30', 'T-1: a', { engines: undefined })], agents, NOW, { runs });
    expect(got.get('id-T-1')?.engines).toEqual([MED]);
  });

  it('marks a task the next prompt pushed back on, but not for a prompt that repeats', () => {
    const push = "no, that's wrong";
    const once = [ran('10:00', '10:30', 'T-1: a'), ran('11:00', '11:30', 'T-2: b', { prompt: push })];
    const got = taskEffortOf([task('T-1'), task('T-2')], once, agents, NOW);
    expect(got.get('id-T-1')?.corrected).toBe(true);
    expect(got.get('id-T-2')?.corrected).toBeUndefined();
    const again = [...once, ran('12:00', '12:30', 'T-2: b', { prompt: push })];
    expect(taskEffortOf([task('T-1'), task('T-2')], again, agents, NOW).get('id-T-1')?.corrected).toBeUndefined();
  });

  it('counts a reopened task against what it was first done at, with the rework in its time', () => {
    const events = [ran('10:00', '10:30', 'T-1: a'), ran('13:00', '13:30', 'T-1: a', { engines: [MED] })];
    const reopened = new Map([['id-T-1', '2026-12-09T12:00:00Z']]);
    expect(taskEffortOf([task('T-1')], events, agents, NOW, { reopened }).get('id-T-1')).toMatchObject({ seconds: 3600, engines: [MAX], reopenedAt: '2026-12-09T12:00:00Z' });
  });

  it('finds when a task was reopened, leaving out a quick undo and one dropped', () => {
    const step = (at: string, status: TaskSummary['status']) => ({ at: `2026-12-09T${at}:00Z`, status });
    expect(reopenedAt([step('10:00', 'doing'), step('11:00', 'done'), step('12:00', 'doing'), step('13:00', 'done')])).toBe('2026-12-09T12:00:00Z');
    expect(reopenedAt([step('11:00', 'done'), step('11:01', 'doing')])).toBeNull();
    expect(reopenedAt([step('11:00', 'done'), step('12:00', 'dropped')])).toBeNull();
  });

  it("keeps a request's model and effort on its turn, and a new prompt's report on the one before", () => {
    const start = nextTurn(null, { turn: 'start' }, 'one', '2026-12-09T10:00:00Z').turn;
    const next = nextTurn(start, { turn: 'start', engine: MAX }, 'two', '2026-12-09T10:10:00Z');
    expect(next.ended?.engines).toEqual([MAX]);
    expect(next.turn?.engines).toBeUndefined();
    expect(nextTurn(next.turn, { turn: 'end', state: 'idle', engine: MED }, undefined, '2026-12-09T10:20:00Z').ended?.engines).toEqual([MED]);
  });
});

describe('GET /api/v1/tasks/effort', () => {
  const MAX = { model: 'claude-opus-5-6', effort: 'max' };
  it("gives the owner the agent time of the period's done tasks", async () => {
    const clock = new Date(NOW);
    const store = new MemoryStore(undefined, () => clock);
    const ctx: Ctx = { store, now: () => clock, env: { OWNER_LOGINS: 'owner@example.com' } };
    await store.putAgent({ id: LOOP, name: 'Task loop', kind: 'claude-code', machine: 'pc', project: 'Game', parentId: null, lastSeen: '2026-12-09T19:59:00Z' } as Agent);
    await store.putTask({ ...task('T-1'), body: null, history: [] } as Task);
    await store.putTask({ ...task('T-9', { doneAt: '2026-10-01T00:00:00Z', createdAt: '2026-09-30T00:00:00Z', startedAt: null }), body: null, history: [] } as Task);
    const event = (over: Partial<AgentEvent>): AgentEvent => ({ id: Math.random().toString(36).slice(2), agentId: LOOP, type: 'turn', at: '', receivedAt: clock.toISOString(), state: null, activity: null, link: null, details: null, ...over });
    await store.addEvents([
      event({ type: 'turn', at: '2026-12-09T10:30:00Z', story: 'T-1: the ring', turn: { prompt: null, startedAt: '2026-12-09T10:00:00Z', endedAt: '2026-12-09T10:30:00Z', outcome: 'finished', reason: null } }),
      event({ type: 'report', at: '2026-12-09T10:30:00Z', usage: [{ model: 'claude-opus-5-6', input: 10, output: 90, cacheWrite: 100, cacheWrite1h: 0, cacheRead: 5000 }] }),
    ]);

    const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: 'owner@example.com' })).toString('base64'));
    const req: Req = { method: 'GET', url: 'https://manager.test/api/v1/tasks/effort?days=7', headers, body: '' };
    const res = await guarded(taskEffort, () => {})(req, ctx);
    const body = res.body as TaskEffortResponse;
    expect(body.effort).toEqual({ 'id-T-1': { seconds: 1800, requests: 1, sessions: 1, tokens: 200 } });
    expect(body.doneSince).toBe('2026-12-01T20:00:00.000Z');

    // A task from before tasks kept what they ran at gets it from its requests, once.
    await store.addEvents([event({ type: 'turn', at: '2026-12-09T11:30:00Z', story: 'T-1: the ring', turn: { prompt: null, startedAt: '2026-12-09T11:00:00Z', endedAt: '2026-12-09T11:30:00Z', outcome: 'finished', reason: null, engines: [MAX] } })]);
    await guarded(taskEffort, () => {})(req, ctx);
    expect((await store.getTask('id-T-1'))?.engines).toEqual([MAX]);

    const anon = await guarded(taskEffort, () => {})({ ...req, headers: new Headers({ host: 'manager.test' }) }, ctx);
    expect(anon.status).toBe(401);
  });
});

import type { AgentView, BlockedSession, Feedback, LoopView } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { blockedFeedback, dueNotices, loopsWithBlocked, unreadUntilAnswered, withBlocked, type BlockedNow } from '../src/lib/blocked';
import { shownSection } from '../src/lib/feedbackPlace';
import { sessionsOnTasks, taskRef } from '../src/lib/tasks';

const SINCE = '2026-12-31T19:32:43.000Z';
const T0 = Date.parse(SINCE);
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

const session = (over: Partial<BlockedSession> = {}): BlockedSession => ({
  id: 'pc/claude/s1',
  kind: 'claude-code',
  name: 'Videos',
  machine: 'pc',
  project: 'Game',
  story: 'T-3950: The soundtrack',
  task: null,
  activity: 'Needs your permission: Restart the job',
  effectiveState: 'waiting',
  permissions: [{ id: 'prompt-0001', tool: 'Bash', summary: 'Restart the job', at: SINCE }],
  taskKey: 'T-3950',
  since: SINCE,
  ...over,
});
const now = (list: BlockedSession[], when = at(5)): BlockedNow => ({ byId: new Map(list.map((b) => [b.id, b])), at: when });
const agent = (over: Partial<AgentView> = {}) =>
  ({
    id: 'pc/claude/s1',
    name: 'Videos',
    project: 'Game',
    story: 'T-3950: The soundtrack',
    parentId: null,
    hiddenAt: null,
    effectiveState: 'working',
    ...over,
  }) as AgentView;

describe('one state everywhere', () => {
  it('a blocked session is waiting on a page that still has it as working', () => {
    expect(withBlocked([agent()], now([session()]), at(4))[0]).toMatchObject({ effectiveState: 'waiting', permissions: [{ id: 'prompt-0001' }] });
  });

  it('goes on once it is answered, before the page itself loads again', () => {
    expect(withBlocked([agent({ effectiveState: 'waiting' })], now([], at(6)), at(5))[0]).toMatchObject({ effectiveState: 'working', permissions: [] });
    // A page newer than the list knows better.
    expect(withBlocked([agent({ effectiveState: 'waiting' })], now([], at(4)), at(5))[0]!.effectiveState).toBe('waiting');
  });

  it('a session that died while blocked is not brought back', () => {
    expect(withBlocked([agent({ effectiveState: 'stopped' })], now([session()], at(4)), at(5))[0]!.effectiveState).toBe('stopped');
    expect(withBlocked([agent({ effectiveState: 'lost' })], now([], at(6)), at(5))[0]!.effectiveState).toBe('lost');
  });

  it('is found on its task, first, whatever the task’s status', () => {
    const agents = withBlocked([agent({ id: 'other' }), agent()], now([session()]), at(4));
    expect(
      sessionsOnTasks(agents)
        .get(taskRef('Game', 'T-3950'))!
        .map((a) => a.id),
    ).toEqual(['pc/claude/s1', 'other']);
  });

  it('a loop shows its session’s prompt', () => {
    const loop = { agentId: 'pc/claude/s1', agentState: 'working' } as LoopView;
    expect(loopsWithBlocked([loop], now([session()]), at(4))[0]).toMatchObject({ agentState: 'waiting', agentPermissions: [{ id: 'prompt-0001' }] });
  });
});

describe('a feedback request whose session is blocked', () => {
  const f = (status: Feedback['status']) => ({ id: 'f1', agentId: 'pc/claude/s1', status }) as Feedback;
  const place = (status: Feedback['status'], list: BlockedSession[]) => shownSection(f(status), new Map(), blockedFeedback(f(status), now(list)) !== null);

  it('waits on you while its agent says implementing, and goes back once answered', () => {
    expect(place('implementing', [session()])).toBe('waiting');
    expect(place('implementing', [])).toBe('progress');
  });

  it('stays done when it’s closed', () => {
    expect(place('closed', [session()])).toBe('done');
  });
});

describe('a message to a blocked session', () => {
  it('is unread only when it came after the prompt', () => {
    expect(unreadUntilAnswered(at(3), session())).toBe(true);
    expect(unreadUntilAnswered(at(-3), session())).toBe(false);
    expect(unreadUntilAnswered(at(3), null)).toBe(false);
  });
});

describe('notifications', () => {
  const run = (minutes: number[], list = [session()]) => {
    let sent = {};
    return minutes.map((m) => {
      const r = dueNotices(list, sent, T0 + m * 60_000);
      sent = r.sent;
      return r.due.map((d) => d.reminder);
    });
  };

  it('come after 1 minute, once more at 10, and never again', () => {
    expect(run([0, 0.9, 1, 1.1, 5, 9.9, 10, 11, 60, 600])).toEqual([[], [], [false], [], [], [], [true], [], [], []]);
  });

  it('send one, not both, on a page opened late', () => {
    expect(run([45, 46])).toEqual([[true], []]);
  });

  it('start over for a new prompt, and forget waits that are over', () => {
    const first = dueNotices([session()], {}, T0 + 60_000);
    expect(dueNotices([], first.sent, T0 + 120_000).sent).toEqual({});
    const next = session({ since: at(20), permissions: [{ id: 'prompt-0002', tool: 'Bash', summary: 'Next', at: at(20) }] });
    expect(dueNotices([next], first.sent, T0 + 21 * 60_000).due).toHaveLength(1);
  });

  it('wait while an answer is on its way', () => {
    const deciding = session({ permissions: [{ id: 'prompt-0001', tool: 'Bash', summary: 'x', at: SINCE, decision: 'allow', decidedAt: at(1) }] });
    expect(dueNotices([deciding], {}, T0 + 60_000).due).toEqual([]);
  });
});

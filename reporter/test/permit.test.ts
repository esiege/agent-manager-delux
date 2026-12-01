import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentMessage } from '@agent-manager-delux/shared';
import { clearPermits, decisionOutput, deliverDecision, hasWaitingPrompt, permissionAsk, waitForDecision } from '../src/permit';
import { listPermits, readPermit, removePermit, writePermit, writeSession, type SessionRecord } from '../src/sessions';
import { hasPermitHook, withAgentctlHooks, withoutAgentctlHooks } from '../src/settings';

const SESSION: SessionRecord = {
  sessionId: 's1',
  agentId: 'pc/claude/s1',
  name: 'Promo shots',
  project: 'agent-manager',
  cwd: '.',
  pid: process.pid,
  startedAt: '2026-11-30T12:00:00.000Z',
  endedAt: null,
  details: {},
};
const AT = '2026-11-30T12:00:05.000Z';
/** A PID nothing has: far above any real one. */
const GONE = 0x7ffffff0;

const QUESTIONS = [
  {
    question: 'How should I get in?',
    header: 'Site access',
    multiSelect: false,
    options: [
      { label: 'Reopen sign-in window', description: 'You sign in with GitHub.' },
      { label: 'Local copy, demo data', description: 'No sign-in needed.' },
    ],
  },
];

const decision = (over: Partial<AgentMessage> = {}): AgentMessage => ({
  id: 'm1',
  agentId: SESSION.agentId,
  machine: 'pc',
  keyName: 'pc',
  text: 'Approved: Bash',
  from: 'owner',
  createdAt: AT,
  expiresAt: '2026-11-30T12:10:05.000Z',
  status: 'pending',
  doneAt: null,
  reason: null,
  decision: { requestId: 'p1', behavior: 'allow' },
  ...over,
});

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agentctl-permit-'));
  process.env.AGENT_MANAGER_HOME = home;
  writeSession(SESSION);
});

afterEach(() => {
  delete process.env.AGENT_MANAGER_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe('permissionAsk', () => {
  it('sends the tool and its own description, never its input', () => {
    const ask = permissionAsk({ tool_name: 'Bash', tool_input: { command: 'rm -rf secrets', description: 'Run the tests' } }, 'p1', AT);
    expect(ask).toEqual({ id: 'p1', tool: 'Bash', summary: 'Run the tests', at: AT });
    expect(JSON.stringify(permissionAsk({ tool_name: 'Write', tool_input: { file_path: 'C:/secret.txt', content: 'hunter2' } }, 'p2', AT))).not.toMatch(/secret|hunter2/);
  });

  it('sends a question dialog’s questions, which are written for the person', () => {
    const ask = permissionAsk({ tool_name: 'AskUserQuestion', tool_input: { questions: QUESTIONS } }, 'p1', AT);
    expect(ask.summary).toBe('Asking you a question');
    expect(ask.questions).toEqual([{ question: 'How should I get in?', header: 'Site access', options: QUESTIONS[0]!.options }]);
  });
});

describe('decisionOutput', () => {
  const out = (tool: string, input: unknown, d: AgentMessage['decision']) =>
    (decisionOutput({ tool_name: tool, tool_input: input }, d!) as { hookSpecificOutput: { hookEventName: string; decision: Record<string, unknown> } }).hookSpecificOutput;

  it('approves a tool call as it is', () => {
    expect(out('Bash', { command: 'npm test' }, { requestId: 'p1', behavior: 'allow' })).toEqual({ hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } });
  });

  it('denies with what the session is told', () => {
    expect(out('Bash', {}, { requestId: 'p1', behavior: 'deny', message: 'No' }).decision).toEqual({ behavior: 'deny', message: 'No' });
  });

  it('answers a question by giving its input back with the answers', () => {
    const answers = { 'How should I get in?': 'Local copy, demo data' };
    expect(out('AskUserQuestion', { questions: QUESTIONS }, { requestId: 'p1', behavior: 'allow', answers }).decision).toEqual({
      behavior: 'allow',
      updatedInput: { questions: QUESTIONS, answers },
    });
  });

  it('gives a plan back unchanged when approving it', () => {
    expect(out('ExitPlanMode', { plan: 'Do it' }, { requestId: 'p1', behavior: 'allow' }).decision).toEqual({ behavior: 'allow', updatedInput: { plan: 'Do it' } });
  });
});

describe('waiting for and handing over a decision', () => {
  it('hands the decision to the waiting hook, which takes it', async () => {
    writePermit('s1', { id: 'p1', pid: process.pid, at: AT, tool: 'Bash' });
    expect(hasWaitingPrompt([SESSION])).toBe(true);
    const waiting = waitForDecision('s1', 'p1', { timeoutMs: 5000, pollMs: 20 }).then((d) => {
      removePermit('s1', 'p1'); // what the hook does once it has printed it
      return d;
    });
    const ack = await deliverDecision(decision(), [SESSION], 'pc', 3000);
    expect(ack).toEqual({ id: 'm1', machine: 'pc', status: 'delivered' });
    expect(await waiting).toEqual({ requestId: 'p1', behavior: 'allow' });
    expect(listPermits('s1')).toEqual([]);
  });

  it('fails when the hook is gone: the prompt was answered on the PC', async () => {
    writePermit('s1', { id: 'p1', pid: GONE, at: AT, tool: 'Bash' });
    expect(hasWaitingPrompt([SESSION])).toBe(false);
    const ack = await deliverDecision(decision(), [SESSION], 'pc', 200);
    expect(ack).toMatchObject({ status: 'failed', reason: expect.stringContaining('answered on the PC') });
    expect(readPermit('s1', 'p1')).toBeNull();
    expect((await deliverDecision(decision({ agentId: 'pc/claude/other' }), [SESSION], 'pc', 200)).status).toBe('failed');
  });

  it('fails when nothing takes the decision', async () => {
    writePermit('s1', { id: 'p1', pid: process.pid, at: AT, tool: 'Bash' });
    expect((await deliverDecision(decision(), [SESSION], 'pc', 150)).status).toBe('failed');
    // The decision isn't left lying around for a later prompt.
    expect(await waitForDecision('s1', 'p1', { timeoutMs: 60, pollMs: 20 })).toBeNull();
  });

  it('stops waiting when the request ends, or Claude Code is gone', async () => {
    writePermit('s1', { id: 'p1', pid: process.pid, at: AT, tool: 'Bash' });
    clearPermits('s1', 'PreToolUse');
    expect(listPermits('s1')).toHaveLength(1);
    const waiting = waitForDecision('s1', 'p1', { timeoutMs: 5000, pollMs: 20 });
    clearPermits('s1', 'Stop');
    expect(await waiting).toBeNull();

    writePermit('s1', { id: 'p2', pid: process.pid, at: AT, tool: 'Bash' });
    expect(await waitForDecision('s1', 'p2', { timeoutMs: 5000, pollMs: 20, parentPid: GONE })).toBeNull();
  });
});

describe('the permission hook in settings', () => {
  it('is added only with approvals on, in the foreground with a long timeout, and removed again', () => {
    const off = withAgentctlHooks({}, 'node', '/home/me/.agent-manager/agentctl.js');
    expect(hasPermitHook(off)).toBe(false);
    const on = withAgentctlHooks(off, 'node', '/home/me/.agent-manager/agentctl.js', { approvals: true });
    expect(hasPermitHook(on)).toBe(true);
    const hook = (on.hooks as Record<string, { hooks: Record<string, unknown>[] }[]>).PermissionRequest![0]!.hooks[0]!;
    expect(hook.async).toBeUndefined();
    expect(hook.timeout).toBeGreaterThanOrEqual(3600);
    expect(hasPermitHook(withAgentctlHooks(on, 'node', '/home/me/.agent-manager/agentctl.js'))).toBe(false);
    expect(withoutAgentctlHooks(on)).toEqual({});
  });
});

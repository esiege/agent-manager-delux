// Permission prompts resolved from Agent Manager Delux. Off unless `agentctl install --allow-approvals`.
// When on, Claude Code runs agentctl as its PermissionRequest hook each time it is about to ask
// the person something: a permission prompt, a question, a plan to approve. The hook:
//   - notes the prompt in sessions/<id>/permit-<prompt>.json, on this PC;
//   - tells the manager about it (the tool's name and its own description; a question's text);
//   - waits. Claude Code shows its own prompt meanwhile, and whichever answers first wins.
// The owner's decision comes back with the heartbeat's inbox check (inbox.ts), which writes it to
// decision-<prompt>.json; the waiting hook prints it for Claude Code and exits.

import {
  INSTRUCTIONS_VERSION,
  LIMITS,
  type AgentMessage,
  type MessageAckInput,
  type PermissionAsk,
  type PermissionDecision,
  type PermissionQuestion,
  type ReportInput,
} from '@agent-manager-delux/shared';
import { join } from 'node:path';
import { describeTool } from './describe';
import { readJsonFile } from './files';
import type { HookInput } from './hook';
import { paths } from './paths';
import { isAlive } from './proc';
import {
  listPermits,
  readDecision,
  readPermit,
  removeDecision,
  removePermit,
  writeDecision,
  writePermit,
  type PermitRecord,
  type SessionRecord,
} from './sessions';

/** How long Claude Code lets the hook wait, in seconds. Its own prompt stays up all that time. */
export const PERMIT_HOOK_TIMEOUT_S = 4 * 3600;
/** The hook stops a little earlier, so it ends on its own terms. */
export const PERMIT_WAIT_MS = (PERMIT_HOOK_TIMEOUT_S - 60) * 1000;
const POLL_MS = 400;
/** How long the heartbeat waits for the hook to take a decision it wrote. */
const TAKE_MS = 5000;

/** Events that end the request the prompt belonged to: nothing is waiting any more. */
const TURN_OVER = new Set(['Stop', 'StopFailure', 'UserPromptSubmit', 'SessionEnd']);

const cut = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The questions of a question dialog (AskUserQuestion), trimmed to what the manager takes. */
function questionsFrom(toolInput: unknown): PermissionQuestion[] {
  const raw = (toolInput as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(raw)) return [];
  const out: PermissionQuestion[] = [];
  for (const q of raw.slice(0, LIMITS.permissionQuestions) as Record<string, unknown>[]) {
    const question = cut(q?.question, LIMITS.feedbackPromptLength);
    if (!question) continue;
    const header = cut(q.header, LIMITS.feedbackOptionLength);
    const options = (Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : [])
      .slice(0, LIMITS.permissionOptions)
      .map((o) => {
        const description = cut(o?.description, LIMITS.feedbackOptionDetailLength);
        return { label: cut(o?.label, LIMITS.feedbackOptionLength), ...(description ? { description } : {}) };
      })
      .filter((o) => o.label);
    out.push({ question, ...(header ? { header } : {}), ...(q.multiSelect === true ? { multiSelect: true } : {}), options });
  }
  return out;
}

/** What the manager is told about a prompt. Never the tool's input, except a question's own text. */
export function permissionAsk(input: Pick<HookInput, 'tool_name' | 'tool_input'>, id: string, at: string): PermissionAsk {
  const tool = (input.tool_name ?? 'a tool').slice(0, LIMITS.permissionToolLength);
  const questions = tool === 'AskUserQuestion' ? questionsFrom(input.tool_input) : [];
  return { id, tool, summary: describeTool(tool, input.tool_input).activity, at, ...(questions.length ? { questions } : {}) };
}

/** Tools that are themselves a prompt: Claude Code takes an approval for them only with the input given back. */
const NEEDS_INPUT = new Set(['AskUserQuestion', 'ExitPlanMode']);

/** What the hook prints for Claude Code: the owner's decision, in the PermissionRequest hook's form. */
export function decisionOutput(input: Pick<HookInput, 'tool_name' | 'tool_input'>, d: PermissionDecision): unknown {
  let decision: Record<string, unknown>;
  if (d.behavior === 'deny') {
    decision = { behavior: 'deny', message: d.message || 'Denied from Agent Manager Delux.' };
  } else {
    const given = typeof input.tool_input === 'object' && input.tool_input !== null ? (input.tool_input as Record<string, unknown>) : {};
    decision = {
      behavior: 'allow',
      ...(d.answers ? { updatedInput: { ...given, answers: d.answers } } : NEEDS_INPUT.has(input.tool_name ?? '') ? { updatedInput: given } : {}),
    };
  }
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits for the owner's decision on one prompt. Gives up (null) when the prompt's note is gone
 * (the request ended), when Claude Code is gone, or after `timeoutMs`. Claude Code usually ends
 * the hook itself once the person answers its own prompt.
 */
export async function waitForDecision(
  sessionId: string,
  id: string,
  opts: { timeoutMs?: number; pollMs?: number; parentPid?: number | null } = {},
): Promise<PermissionDecision | null> {
  const deadline = Date.now() + (opts.timeoutMs ?? PERMIT_WAIT_MS);
  while (Date.now() < deadline) {
    const decision = readDecision(sessionId, id);
    if (decision) return decision;
    if (!readPermit(sessionId, id)) return null;
    if (opts.parentPid && !isAlive(opts.parentPid)) return null;
    await sleep(opts.pollMs ?? POLL_MS);
  }
  return null;
}

/** Called by the other hooks: once the request is over, its prompts are too. */
export function clearPermits(sessionId: string, event: string) {
  if (!TURN_OVER.has(event)) return;
  for (const p of listPermits(sessionId)) removePermit(sessionId, p.id);
}

/** The hook gave up waiting (PERMIT_WAIT_MS) with the prompt still open: keep its note, so a late decision is told so. */
export function expirePermit(sessionId: string, id: string) {
  const permit = readPermit(sessionId, id);
  if (permit) writePermit(sessionId, { ...permit, expired: true });
}

/**
 * True when Claude Code says it stopped waiting on the person after this prompt came up: it was
 * answered in the session. The hook isn't told, and may wait on until the approved tool is done.
 * Older versions of Claude Code don't say; then only the hook's end tells.
 */
function answeredHere(session: SessionRecord, permit: PermitRecord): boolean {
  if (session.pid === null) return false;
  const now = readJsonFile<{ sessionId?: string; status?: string; statusUpdatedAt?: number }>(join(paths.claudeSessions(), `${session.pid}.json`));
  return (
    now?.sessionId === session.sessionId &&
    (now.status === 'busy' || now.status === 'idle') &&
    typeof now.statusUpdatedAt === 'number' &&
    now.statusUpdatedAt > Date.parse(permit.at)
  );
}

/** True when a session closed with a prompt still open: the heartbeat says so at once, not at its next beat. */
export function closedWhileWaiting(sessions: SessionRecord[], alive: (pid: number) => boolean = isAlive): boolean {
  return sessions.some((s) => !s.endedAt && s.pid !== null && !alive(s.pid) && listPermits(s.sessionId).length > 0);
}

/**
 * Prompts answered in the session itself: no hook says so until the approved tool is done, which
 * can take hours. Their notes go (which ends a hook still waiting), and each gives a report that
 * the prompt is over.
 */
export function answeredPrompts(sessions: SessionRecord[], machine: string, now = new Date(), alive: (pid: number) => boolean = isAlive): ReportInput[] {
  return sessions.flatMap((s) =>
    listPermits(s.sessionId)
      .filter((p: PermitRecord) => answeredHere(s, p) || (!p.expired && !alive(p.pid)))
      .map((p): ReportInput => {
        removePermit(s.sessionId, p.id);
        return {
          agentId: s.agentId,
          kind: 'claude-code',
          machine,
          name: s.name,
          project: s.project,
          instructionsVersion: INSTRUCTIONS_VERSION,
          at: now.toISOString(),
          state: 'working',
          activity: 'Prompt answered in the session',
          permissionOver: p.id,
        };
      }),
  );
}

/** True when a session here has a prompt waiting for a decision. */
export function hasWaitingPrompt(sessions: SessionRecord[]): boolean {
  return sessions.some((s) => listPermits(s.sessionId).some((p) => isAlive(p.pid)));
}

/** The heartbeat hands a decision to the hook waiting on its prompt, and says what happened. */
export async function deliverDecision(m: AgentMessage, sessions: SessionRecord[], machine: string, takeMs = TAKE_MS): Promise<MessageAckInput> {
  const failed = (reason: string): MessageAckInput => ({ id: m.id, machine, status: 'failed', reason });
  const decision = m.decision!;
  const session = sessions.find((s) => s.agentId === m.agentId);
  const permit = session ? readPermit(session.sessionId, decision.requestId) : null;
  if (session && permit && answeredHere(session, permit)) {
    removePermit(session.sessionId, permit.id);
    return failed('The prompt was answered on the PC already');
  }
  if (permit?.expired) {
    return { ...failed('This prompt has waited over 4 hours, so it can only be answered in the session now'), stillOpen: true };
  }
  if (!session || !permit || !isAlive(permit.pid)) {
    if (session && permit) removePermit(session.sessionId, permit.id);
    return failed('The prompt was answered on the PC already, or the session moved on');
  }
  writeDecision(session.sessionId, decision.requestId, decision);
  // The hook removes its note once it has printed the decision.
  const deadline = Date.now() + takeMs;
  while (Date.now() < deadline) {
    if (!readPermit(session.sessionId, decision.requestId)) return { id: m.id, machine, status: 'delivered' };
    await sleep(100);
  }
  removeDecision(session.sessionId, decision.requestId);
  return { ...failed('The waiting prompt didn’t take the decision: answer it in the session'), stillOpen: true };
}

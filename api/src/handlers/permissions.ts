// Permission prompts resolved from the UI. A Claude Code session that stops on a permission prompt
// or a question reports it (agentctl, with approvals on for its PC) and holds it open. The owner
// approves or denies it here; the decision travels like a message (messages.ts) and agentctl hands
// it to the waiting prompt. A question becomes a feedback request, and its answer goes the same way.

import { randomUUID } from 'node:crypto';
import {
  LIMITS,
  MESSAGE_TTL_SECONDS,
  effectiveState,
  isRunning,
  maskSecrets,
  permissionText,
  type Agent,
  type AgentMessage,
  type AgentPermission,
  type Feedback,
  type FeedbackQuestion,
  type PermissionDecision,
  type ResolvePermissionResponse,
} from '@agent-manager-delux/shared';
import { requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
import { settleQuestionFeedback } from './feedback';
import { messageEvent, preview, queueMessage } from './messages';

const MAX_BODY = 8 * 1024;
/** Claude Code marks the option it recommends in the label. */
const RECOMMENDED = /\s*\(recommended\)\s*$/i;

/**
 * The prompt, when the owner can still decide it: it's there, and no decision is on its way to
 * the PC (one that never arrived stops counting once its message has expired).
 */
export function openPermission(agent: Agent, requestId: string, now: Date): AgentPermission | null {
  const p = agent.permissions?.find((x) => x.id === requestId);
  if (!p) return null;
  const inFlight = p.decision && p.decidedAt && now.getTime() - Date.parse(p.decidedAt) < MESSAGE_TTL_SECONDS * 1000;
  return inFlight ? null : p;
}

/** Queues the owner's decision for agentctl on the agent's PC, and marks the prompt as decided. */
export async function queueDecision(
  ctx: Ctx,
  agent: Agent,
  decision: PermissionDecision,
  by: string,
  text: string,
  activity: string,
  feedbackId: string | null = null,
): Promise<AgentMessage> {
  const message = await queueMessage(ctx, agent, text, by, activity, feedbackId, decision);
  const latest = (await ctx.store.getAgent(agent.id)) ?? agent;
  await ctx.store.putAgent({
    ...latest,
    permissions: (latest.permissions ?? []).map((p) =>
      p.id === decision.requestId ? { ...p, missed: undefined, decision: decision.behavior, decidedBy: by, decidedAt: message.createdAt, messageId: message.id } : p,
    ),
  });
  return message;
}

/** The feedback request a question prompt becomes: each question a choice, with its options. */
function feedbackFromQuestions(agent: Agent, p: AgentPermission, at: string): Feedback {
  const questions = (p.questions ?? []).map((q, i): FeedbackQuestion => {
    const base = { id: `q${i + 1}`, prompt: q.question };
    if (q.options.length < 2) return { ...base, type: 'text' };
    const options = q.options.map((o, j) => ({ id: String(j + 1), label: o.label, ...(o.description ? { detail: o.description } : {}) }));
    const recommended = options.find((o) => RECOMMENDED.test(o.label))?.id;
    return { ...base, type: 'choice', options, ...(q.multiSelect ? { multiple: true } : {}), ...(recommended ? { recommended } : {}) };
  });
  return {
    id: randomUUID(),
    agentId: agent.id,
    agentName: agent.name,
    kind: agent.kind,
    project: agent.project,
    machine: agent.machine,
    title: maskSecrets(p.questions![0]!.question).slice(0, LIMITS.feedbackTitleLength),
    body: `${agent.name} asked this in its session on ${agent.machine} and is stopped on it. Your answer goes straight into the session. To answer in your own words, write a note under the question.`,
    questions,
    media: [],
    status: 'open',
    createdAt: at,
    updatedAt: at,
    history: [{ status: 'open', at, by: agent.name, note: null }],
    response: null,
    follows: null,
    supersedes: null,
    followedBy: null,
    group: null,
    permission: { requestId: p.id },
    captions: {},
    answerMedia: [],
    // The owner made it, from the agent's page: no alert or email about it.
    notifiedAt: at,
    expectFiles: 0,
    delivery: null,
    messageId: null,
    keyName: agent.keyName,
  };
}

/** The answer to each of a question prompt's questions, by its text, from the feedback request's answer. */
export function questionAnswers(f: Feedback): Record<string, string> {
  const out: Record<string, string> = {};
  const r = f.response;
  let last: string | null = null;
  for (const q of f.questions) {
    const value = r?.answers[q.id];
    const picked =
      q.type === 'choice' && value !== undefined
        ? (Array.isArray(value) ? value : [String(value)]).map((id) => q.options.find((o) => o.id === id)?.label.replace(RECOMMENDED, '') ?? id).join(', ')
        : typeof value === 'string'
          ? value
          : '';
    const note = r?.notes?.[q.id] ?? '';
    const answer = picked && note ? `${picked} (${note})` : picked || note;
    if (answer) last = q.prompt;
    out[q.prompt] = answer;
  }
  const note = r?.note ?? '';
  for (const q of f.questions) {
    // A question left blank takes the general note, or leaves it to the agent.
    if (!out[q.prompt]) out[q.prompt] = note && !last ? note : 'No answer: go with your recommendation.';
  }
  if (note && last) out[last] = `${out[last]}\nNote: ${note}`;
  return out;
}

/** POST /api/v1/agents/permission: the owner approves or denies a prompt a session is stopped on. */
export const resolvePermission: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const body = readJson(req, MAX_BODY) as Record<string, unknown> | null;
  const agentId = body?.agentId;
  const requestId = body?.requestId;
  const action = body?.action;
  if (typeof agentId !== 'string' || !agentId) throw new HttpError(400, 'agentId is required');
  if (typeof requestId !== 'string' || !requestId) throw new HttpError(400, 'requestId is required');
  if (action !== 'approve' && action !== 'deny') throw new HttpError(400, 'action must be approve or deny');

  const agent = await ctx.store.getAgent(agentId);
  if (!agent) throw new HttpError(404, `No agent with id ${agentId}`);
  const now = ctx.now();
  const state = effectiveState(agent, now.getTime());
  if (!isRunning(state)) throw new HttpError(409, `The session is ${state}, so nothing would deliver the decision`);
  const p = openPermission(agent, requestId, now);
  if (!p) {
    const known = agent.permissions?.some((x) => x.id === requestId);
    throw new HttpError(409, known ? `It's on its way to ${agent.machine} already` : 'That prompt is gone: it was answered on the PC, or the session moved on');
  }

  const at = now.toISOString();
  if (p.questions?.length && action === 'approve') {
    // A question needs an answer, not a yes: it becomes a feedback request (once).
    const existing = p.feedbackId ? await ctx.store.getFeedback(p.feedbackId) : null;
    if (existing) return ok({ agent, feedbackId: existing.id } satisfies ResolvePermissionResponse);
    const feedback = feedbackFromQuestions(agent, p, at);
    await ctx.store.putFeedback(feedback);
    const next: Agent = { ...agent, permissions: (agent.permissions ?? []).map((x) => (x.id === p.id ? { ...x, feedbackId: feedback.id } : x)) };
    await ctx.store.putAgent(next);
    await ctx.store.addEvents([messageEvent(agent.id, `Question sent to the Feedback tab by ${owner.login}: ${preview(feedback.title)}`, at)]);
    return ok({ agent: next, feedbackId: feedback.id } satisfies ResolvePermissionResponse, 201);
  }

  const what = preview(permissionText(p));
  const decision: PermissionDecision =
    action === 'approve'
      ? { requestId, behavior: 'allow' }
      : { requestId, behavior: 'deny', message: `${owner.login} denied this from Agent Manager Delux.` };
  const verb = action === 'approve' ? 'Approved' : 'Denied';
  await queueDecision(ctx, agent, decision, owner.login, `${verb}: ${what}`, `${verb} by ${owner.login}: ${what}`);
  // The question it came from is settled too, if it was sent to the Feedback tab.
  if (p.feedbackId) await settleQuestionFeedback(ctx, p.feedbackId, `${verb} from the agent's page`, at);
  const stored = (await ctx.store.getAgent(agentId)) ?? agent;
  return ok({ agent: stored } satisfies ResolvePermissionResponse);
};

/**
 * agentctl said what happened to a decision: the prompt took it, or it was gone (answered on the
 * PC first). Either way the prompt is over, and the session goes on: approving a long command must
 * not leave it shown as waiting until that ends. When the prompt is `stillOpen`, it stays, with why
 * the decision missed it. An answer to a question that missed its prompt goes to the session as a
 * message instead.
 */
export async function settleDecision(ctx: Ctx, message: AgentMessage, at: string, stillOpen = false): Promise<void> {
  const decision = message.decision!;
  const agent = await ctx.store.getAgent(message.agentId);
  const p = agent?.permissions?.find((x) => x.id === decision.requestId);
  const delivered = message.status === 'delivered';
  if (agent && p && stillOpen) {
    const { decision: _decision, decidedBy: _by, decidedAt: _at, messageId: _message, ...open } = p;
    const missed = { decision: decision.behavior, at, reason: message.reason ?? 'It was not taken' };
    await ctx.store.putAgent({ ...agent, permissions: agent.permissions!.map((x) => (x.id === p.id ? { ...open, missed } : x)) });
  } else if (agent && p) {
    const permissions = agent.permissions!.filter((x) => x.id !== p.id);
    const goesOn = agent.state === 'waiting' && permissions.length === 0;
    const did = delivered ? (decision.answers ? 'Answered' : decision.behavior === 'allow' ? 'Approved' : 'Denied') : 'Answered in the session';
    await ctx.store.putAgent({ ...agent, permissions, ...(goesOn ? { state: 'working' as const, waitingAt: null, activity: `${did}: ${permissionText(p)}`.slice(0, LIMITS.activityLength) } : {}) });
  }

  const what = decision.answers ? 'Answer' : decision.behavior === 'allow' ? 'Approval' : 'Denial';
  const activity = delivered ? `${what} from Agent Manager Delux taken by the session` : `${what} from Agent Manager Delux not used: ${message.reason}`;
  await ctx.store.addEvents([messageEvent(message.agentId, activity, at)]);
  if (!message.feedbackId) return;
  if (delivered) {
    await settleQuestionFeedback(ctx, message.feedbackId, 'Answered in the session', at);
  } else if (agent) {
    await settleQuestionFeedback(ctx, message.feedbackId, null, at, { agent, text: message.text, from: message.from });
  }
}

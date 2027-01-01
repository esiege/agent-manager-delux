// What a session does with a message from the person, while it works on it (shared/src/live.ts):
// kept beside the message, and gone once it's answered or the session's turn is over.

import { CHAT_LIMITS, LIVE_MS, chatRefs, chatTagsIn, clipSteps, maskSecrets, type ChatRef, type LiveInput, type LiveResponse } from '@agent-manager-delux/shared';
import { requireKey, requireOwner } from '../auth';
import { HttpError, ok, query, readJson, type Ctx, type Handler } from '../http';
import { chatState } from './chat';

const MAX_BODY = 384 * 1024;
const fileName = (messageId: string) => `live/${messageId}`;
type Kept = Pick<LiveInput, 'text' | 'doing' | 'steps'>;

/** The tags in what an agent wrote that the manager knows, for the page's badges; the manager's state is read only when it has some. */
export async function refsIn(ctx: Ctx, project: string | null | undefined, text: string): Promise<ChatRef[]> {
  if (!project || !chatTagsIn(text).length) return [];
  return chatRefs(text, await chatState(ctx, project), ctx.now().getTime());
}

/** How an agent can name things in its answer, for the messages that ask for one. */
export const TAGS_NOTE = 'The page shows your answer as Markdown, and [[task:T-12]], [[loop:<id>]], [[feedback:<id>]] and [[asset:<id>]] in it as badges that open them (an asset shows its picture).';

/** These messages are answered: what their sessions are doing isn't shown any more. Best effort. */
export async function endLive(ctx: Ctx, messageIds: readonly (string | null | undefined)[]): Promise<void> {
  const ids = [...new Set(messageIds.filter((id): id is string => !!id))];
  if (!ids.length) return;
  try {
    for (const m of await ctx.store.getMessages(ids)) {
      if (m.live) await ctx.store.putMessage({ ...m, live: false });
      await ctx.media?.delete(fileName(m.id)).catch(() => undefined);
    }
  } catch {
    // It stops by itself after LIVE_MS.
  }
}

/** POST /api/v1/messages/live: agentctl says what the session is doing with a message. */
export const reportLive: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const raw = (readJson(req, MAX_BODY) ?? {}) as Partial<Record<keyof LiveInput, unknown>>;
  if (typeof raw.id !== 'string' || typeof raw.machine !== 'string') throw new HttpError(400, 'id and machine are required');
  const m = await ctx.store.getMessage(raw.machine, raw.id);
  if (!m || m.keyName !== key.name) throw new HttpError(404, `No message with id ${raw.id} for this machine key`);
  if (!m.live) return ok({ ok: false });
  const text = maskSecrets(typeof raw.text === 'string' ? raw.text.slice(0, CHAT_LIMITS.partialLength) : '');
  if (raw.done === true) {
    // A comment gets its answer by agentctl; a message from the session's page has only what the session said.
    const answer = m.answer === undefined ? null : text.slice(0, CHAT_LIMITS.answerLength);
    const agent = answer ? await ctx.store.getAgent(m.agentId) : null;
    const refs = answer ? await refsIn(ctx, agent?.project, answer) : [];
    await ctx.store.putMessage({ ...m, live: false, ...(answer ? { answer, ...(refs.length ? { answerRefs: refs } : {}) } : {}) });
    await ctx.media?.delete(fileName(m.id)).catch(() => undefined);
    return ok({ ok: false });
  }
  const kept: Kept = {
    text,
    doing: typeof raw.doing === 'string' ? maskSecrets(raw.doing.slice(0, 200)) : null,
    steps: clipSteps(raw.steps).map((s) => ({ ...s, title: maskSecrets(s.title), detail: maskSecrets(s.detail), ...(s.result ? { result: maskSecrets(s.result) } : {}) })),
  };
  await ctx.media?.put(fileName(m.id), Buffer.from(JSON.stringify(kept), 'utf8'), 'application/json');
  return ok({ ok: true });
};

/** GET /api/v1/messages/live?id=: what the session is doing with a message now. */
export const liveOf: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const id = query(req).get('id') ?? '';
  const over: LiveResponse = { live: false, read: false, text: '', doing: null, steps: [] };
  const m = id ? (await ctx.store.getMessages([id]))[0] : undefined;
  if (!m) return ok(over);
  const now = ctx.now().getTime();
  if (m.status === 'failed') return ok({ ...over, failed: m.reason ?? 'Not delivered' } satisfies LiveResponse);
  if (m.status === 'pending' && Date.parse(m.expiresAt) <= now) return ok({ ...over, failed: `${m.machine} didn't pick it up` } satisfies LiveResponse);
  if (!m.live || now - Date.parse(m.createdAt) > LIVE_MS) return ok(over);
  const file = await ctx.media?.get(fileName(id)).catch(() => null);
  try {
    if (file) {
      const kept = JSON.parse(file.bytes.toString('utf8')) as Kept;
      return ok({ live: true, read: true, text: kept.text, doing: kept.doing, steps: clipSteps(kept.steps) } satisfies LiveResponse);
    }
  } catch {
    // Half written: the next one comes in a second.
  }
  return ok({ ...over, live: true } satisfies LiveResponse);
};

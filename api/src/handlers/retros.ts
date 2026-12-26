// The Retro tab: each loop sends its day's retro, the Lead reviews it, and the person says yes or
// no. A yes to a proposal with its exact wording changes the loop's instructions here, so no loop
// has to rewrite its own; one without is handed to the loop as the person's comment.

import { createHash, randomUUID } from 'node:crypto';
import {
  LIMITS,
  RETRO_KIND_LABEL,
  RETRO_KINDS,
  RETRO_LIMITS,
  applyRetroChange,
  maskSecrets,
  readRetro,
  readRetroReview,
  type Loop,
  type Retro,
  type RetroItem,
  type RetroItemInput,
  type RetroKind,
  type RetroResponse,
  type RetrosResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, query, readJson, type Ctx, type Handler } from '../http';
import { answerRetroEvent, retroEventFor } from './calendar';
import { postOwnerComment, withInstructions } from './loops';

const MAX_BODY = 256 * 1024;

export const retroId = (loop: string, when: string) => createHash('sha256').update(`retro\n${loop}\n${when}`).digest('hex').slice(0, 32);

async function loopOf(ctx: Ctx, id: string): Promise<Loop & { project: string }> {
  const loop = await ctx.store.getLoop(id);
  if (!loop) throw new HttpError(404, `No loop with id ${id}`);
  if (!loop.project) throw new HttpError(400, `${loop.name} has no project, so it has no retro`);
  return loop as Loop & { project: string };
}

const blank = (loop: Loop & { project: string }, day: string, at: string): Retro => ({
  id: retroId(loop.id, day),
  event: null,
  from: null,
  to: at,
  createdAt: at,
  project: loop.project,
  day,
  loop: loop.id,
  loopName: loop.title?.trim() || loop.name,
  summary: null,
  corrections: [],
  items: [],
  updatedAt: at,
});

/** The loop's latest retro of that day, for a review or the person's own item. */
async function latestOn(ctx: Ctx, loop: Loop, day: string): Promise<Retro | null> {
  const that = (await ctx.store.listRetros(day)).filter((r) => r.loop === loop.id && r.day === day);
  return that.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}

/**
 * The retro being sent: the one for the event that asks for it (sent again, the same one), else the
 * day's. It covers what the event says: an exact time, a set stretch, or the time since the loop's last retro.
 */
async function retroToSend(ctx: Ctx, loop: Loop & { project: string }, day: string, named: string | null, at: string): Promise<Retro> {
  const event = await retroEventFor(ctx, loop, named);
  const id = retroId(loop.id, event ? `event ${event.id}` : day);
  const found = await ctx.store.getRetro(id);
  const to = event?.coversTo ?? at;
  if (found?.summary) return { ...found, to };
  const hours = event?.coversHours;
  const since = new Date(Date.parse(at) - RETRO_LIMITS.days * 86_400_000).toISOString().slice(0, 10);
  const last = hours || event?.coversFrom ? null : (await ctx.store.listRetros(since)).filter((r) => r.loop === loop.id && r.id !== id && r.summary).sort((a, b) => b.to.localeCompare(a.to))[0];
  const from = event?.coversFrom ? event.coversFrom : hours ? new Date(Date.parse(at) - hours * 3_600_000).toISOString() : (last?.to ?? null);
  return { ...(found ?? blank(loop, day, at)), id, event: event?.id ?? null, from, to };
}

async function retroOr404(ctx: Ctx, id: string): Promise<Retro> {
  const found = await ctx.store.getRetro(id);
  if (!found) throw new HttpError(404, 'No such retro');
  return found;
}

/** Who sends it: the agent named (which must exist), else the key. */
async function sender(ctx: Ctx, body: unknown, keyName: string): Promise<{ id: string | null; name: string }> {
  const id = (body as { agentId?: unknown } | null)?.agentId;
  if (id === undefined || id === null) return { id: null, name: keyName };
  const agent = typeof id === 'string' ? await ctx.store.getAgent(id) : null;
  if (!agent) throw new HttpError(404, 'No agent with that agentId: report it first');
  return { id: agent.id, name: agent.name };
}

const same = (a: RetroItemInput, b: RetroItemInput) =>
  a.kind === b.kind && a.text === b.text && a.evidence === b.evidence && a.measure === b.measure && JSON.stringify(a.change) === JSON.stringify(b.change);

/**
 * The items with this sender's undecided ones replaced. One sent again unchanged keeps its id and
 * review; a changed one gets a new id, so the person never approves wording they weren't shown.
 */
function withItems(retro: Retro, loop: Loop, sent: RetroItemInput[], from: 'loop' | 'reviewer', by: string, at: string): RetroItem[] {
  const own = (i: RetroItem) => i.from === from && (from === 'loop' || i.by === by);
  const mine = retro.items.filter(own);
  const items = sent.map((input, n): RetroItem => {
    const had = mine.find((i) => same(i, input));
    if (had) return had;
    if (input.change) {
      const res = applyRetroChange(loop.instructions, input.change);
      if ('error' in res) throw new HttpError(400, `items[${n}]: ${res.error}. Copy it word for word (agentctl loop list --json has the instructions).`);
    }
    return { ...input, id: randomUUID().slice(0, 8), from, by, at, review: null, status: input.kind === 'keep' ? 'noted' : 'proposed', decidedAt: null, decidedBy: null, note: null, appliedRev: null };
  });
  const kept = retro.items.filter((i) => !items.includes(i) && (!own(i) || i.decidedAt));
  const all = [...kept, ...items];
  if (all.length > RETRO_LIMITS.itemsKept) throw new HttpError(400, `A day's retro holds at most ${RETRO_LIMITS.itemsKept} items`);
  return all;
}

/** GET /api/v1/retros?project=: the last days' retros, newest day first. */
export const listRetros: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const project = query(req).get('project')?.trim().toLowerCase();
  const since = new Date(ctx.now().getTime() - RETRO_LIMITS.days * 86_400_000).toISOString().slice(0, 10);
  const retros = (await ctx.store.listRetros(since)).filter((r) => !project || r.project.toLowerCase() === project);
  retros.sort((a, b) => b.day.localeCompare(a.day) || a.loopName.localeCompare(b.loopName));
  return ok({ retros } satisfies RetrosResponse);
};

/** POST /api/v1/retros: a loop's retro for the day. */
export const putRetro: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const body = readJson(req, MAX_BODY);
  const input = readRetro(body);
  if (!input.ok) throw new HttpError(400, input.error);
  const { loop: id, day, event, summary, items } = input.value;
  const loop = await loopOf(ctx, id);
  const by = await sender(ctx, body, key.name);
  const at = ctx.now().toISOString();
  const found = await retroToSend(ctx, loop, day, event, at);
  // Corrections were to the summary as it stood: a rewritten one starts clean.
  const rewritten = JSON.stringify(found.summary) !== JSON.stringify(summary);
  const retro: Retro = { ...found, summary, corrections: rewritten ? [] : found.corrections, items: withItems(found, loop, items, 'loop', by.name, at), updatedAt: at };
  await ctx.store.putRetro(retro);
  if (retro.event) await answerRetroEvent(ctx, retro.event, loop).catch(() => {});
  return ok({ retro } satisfies RetroResponse);
};

/** POST /api/v1/retros/review: corrections to a loop's summary, a yes or no on its proposals, and the reviewer's own items. */
export const reviewRetro: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const body = readJson(req, MAX_BODY);
  const input = readRetroReview(body);
  if (!input.ok) throw new HttpError(400, input.error);
  const { loop: id, day, corrections, verdicts, items } = input.value;
  const loop = await loopOf(ctx, id);
  const by = await sender(ctx, body, key.name);
  if (by.id && by.id === loop.agentId) throw new HttpError(409, `${loop.name} can't review its own retro: another loop does`);
  const at = ctx.now().toISOString();
  const found = (await latestOn(ctx, loop, day)) ?? blank(loop, day, at);
  for (const v of verdicts) if (!found.items.some((i) => i.id === v.item)) throw new HttpError(404, `No item ${v.item} in ${loop.name}'s retro of ${day}`);
  const reviewed = found.items.map((i): RetroItem => {
    const v = verdicts.find((x) => x.item === i.id);
    return v && i.status === 'proposed' ? { ...i, review: { verdict: v.verdict, reason: v.reason, by: by.name, at } } : i;
  });
  const retro: Retro = {
    ...found,
    corrections: [...found.corrections.filter((c) => c.by !== by.name), ...corrections.map((text) => ({ text, by: by.name, at }))].slice(-RETRO_LIMITS.corrections),
    items: withItems({ ...found, items: reviewed }, loop, items, 'reviewer', by.name, at),
    updatedAt: at,
  };
  await ctx.store.putRetro(retro);
  return ok({ retro } satisfies RetroResponse);
};

/** POST /api/v1/retros/decide {"retro","item","action","note"?}: the person's yes or no. */
export const decideRetro: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 8192) ?? {}) as Record<string, unknown>;
  if (typeof raw.retro !== 'string' || typeof raw.item !== 'string') throw new HttpError(400, 'retro and item are required');
  if (raw.action !== 'approve' && raw.action !== 'reject') throw new HttpError(400, 'action must be approve or reject');
  if (raw.note !== undefined && (typeof raw.note !== 'string' || raw.note.length > RETRO_LIMITS.note)) throw new HttpError(400, `note must be text of at most ${RETRO_LIMITS.note} characters`);
  const note = typeof raw.note === 'string' ? maskSecrets(raw.note.trim()) || null : null;
  const retro = await retroOr404(ctx, raw.retro);
  const item = retro.items.find((i) => i.id === raw.item);
  if (!item) throw new HttpError(404, 'This proposal was rewritten or withdrawn: look at the retro again');
  if (item.status !== 'proposed') throw new HttpError(409, `This was ${item.status} already`);
  const at = ctx.now().toISOString();
  let appliedRev: number | null = null;
  if (raw.action === 'approve') {
    const loop = await loopOf(ctx, retro.loop);
    let next: Loop = loop;
    if (item.change) {
      const res = applyRetroChange(loop.instructions, item.change);
      if ('error' in res) throw new HttpError(409, `Not applied: ${res.error}. They changed since this was written.`);
      if (res.text.length > LIMITS.loopInstructionsLength) throw new HttpError(409, `Not applied: ${loop.name}'s instructions would be longer than ${LIMITS.loopInstructionsLength} characters`);
      next = { ...withInstructions(loop, res.text, 'owner', at), updatedAt: at };
      appliedRev = next.instructionsRev;
    }
    // With no exact wording, or something said with the yes, the loop hears it as a comment.
    if (!item.change || note) {
      const said = item.change
        ? `Retro ${retro.day}: I approved "${item.text}", and your instructions have the change. ${note}`
        : `Retro ${retro.day}: I approved this (${RETRO_KIND_LABEL[item.kind]}): ${item.text}\nMake the change where the rule is kept.${note ? `\n${note}` : ''}`;
      next = (await postOwnerComment(ctx, next, owner.login, said, ctx.now())).loop;
    }
    await ctx.store.putLoop(next);
  }
  const decided: RetroItem = { ...item, status: raw.action === 'approve' ? 'approved' : 'rejected', decidedAt: at, decidedBy: owner.login, note, appliedRev };
  const saved: Retro = { ...retro, items: retro.items.map((i) => (i.id === item.id ? decided : i)), updatedAt: at };
  await ctx.store.putRetro(saved);
  return ok({ retro: saved } satisfies RetroResponse);
};

/** POST /api/v1/retros/item {"loop","day","kind","text"}: the person's own item, which the loop is told of. */
export const addRetroItem: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 8192) ?? {}) as Record<string, unknown>;
  // The same reading an agent's item gets; the person needs to give no evidence.
  const read = readRetro({ loop: raw.loop, day: raw.day, summary: { workedOn: '-', successes: '-', failures: '-' }, items: [{ kind: raw.kind, text: raw.text, evidence: '-' }] });
  if (!read.ok) throw new HttpError(400, read.error.replace('items[0].', ''));
  const kind = RETRO_KINDS.find((k) => k === raw.kind) as RetroKind;
  const loop = await loopOf(ctx, read.value.loop);
  const at = ctx.now().toISOString();
  const found = (await latestOn(ctx, loop, read.value.day)) ?? blank(loop, read.value.day, at);
  if (found.items.length >= RETRO_LIMITS.itemsKept) throw new HttpError(400, `A day's retro holds at most ${RETRO_LIMITS.itemsKept} items`);
  const text = read.value.items[0]!.text;
  const item: RetroItem = { id: randomUUID().slice(0, 8), kind, text, evidence: null, measure: null, change: null, from: 'owner', by: owner.login, at, review: null, status: 'noted', decidedAt: at, decidedBy: owner.login, note: null, appliedRev: null };
  const retro: Retro = { ...found, items: [...found.items, item], updatedAt: at };
  const said =
    kind === 'keep'
      ? `Retro ${retro.day}, my own item (Keep): ${text}\nDon't propose dropping this.`
      : `Retro ${retro.day}, my own item (${RETRO_KIND_LABEL[kind]}): ${text}\nIn your next retro, propose the exact rule change for it.`;
  await ctx.store.putLoop((await postOwnerComment(ctx, loop, owner.login, said, ctx.now())).loop);
  await ctx.store.putRetro(retro);
  return ok({ retro } satisfies RetroResponse, 201);
};

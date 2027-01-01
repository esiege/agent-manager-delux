// The Retro tab: each loop sends its retro, the lead merges them into the team's themes, and the
// person says yes or no. A yes goes to the loop (a theme's: to the lead) as the person's comment.
// Older items with exact wording change the loop's instructions here instead.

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
  readRetroThemes,
  retroCovered,
  retroRound,
  type Loop,
  type Retro,
  type RetroItem,
  type RetroItemInput,
  type RetroKind,
  type RetroResponse,
  type RetroTheme,
  type RetroThemes,
  type RetroThemesResponse,
  type RetrosResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, query, readJson, type Ctx, type Handler } from '../http';
import { answerRetroEvent, retroEventFor } from './calendar';
import { postOwnerComment, withInstructions } from './loops';

const MAX_BODY = 256 * 1024;
const MAX_LOOPS = 500;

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
  a.kind === b.kind && (a.title ?? null) === (b.title ?? null) && a.text === b.text && a.evidence === b.evidence && a.measure === b.measure && JSON.stringify(a.change) === JSON.stringify(b.change);

/**
 * The items with this sender's undecided ones replaced. One sent again unchanged keeps its id and
 * review; a changed one gets a new id, so the person never approves wording they weren't shown.
 */
function withItems(retro: Retro, sent: RetroItemInput[], from: 'loop' | 'reviewer', by: string, at: string): RetroItem[] {
  const own = (i: RetroItem) => i.from === from && (from === 'loop' || i.by === by);
  const mine = retro.items.filter(own);
  const items = sent.map((input): RetroItem => {
    const had = mine.find((i) => same(i, input));
    if (had) return had;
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
  const themes = (await ctx.store.listRetroThemes(since)).filter((t) => !project || t.project.toLowerCase() === project);
  themes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return ok({ retros, themes } satisfies RetrosResponse);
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
  const retro: Retro = { ...found, summary, corrections: rewritten ? [] : found.corrections, items: withItems(found, items, 'loop', by.name, at), updatedAt: at };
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
    items: withItems({ ...found, items: reviewed }, items, 'reviewer', by.name, at),
    updatedAt: at,
  };
  await ctx.store.putRetro(retro);
  return ok({ retro } satisfies RetroResponse);
};

/** The person's answer to an item or a theme. */
function answerOf(raw: Record<string, unknown>): { approve: boolean; note: string | null } {
  if (raw.action !== 'approve' && raw.action !== 'reject') throw new HttpError(400, 'action must be approve or reject');
  if (raw.note !== undefined && (typeof raw.note !== 'string' || raw.note.length > RETRO_LIMITS.note)) throw new HttpError(400, `note must be text of at most ${RETRO_LIMITS.note} characters`);
  return { approve: raw.action === 'approve', note: typeof raw.note === 'string' ? maskSecrets(raw.note.trim()) || null : null };
}

/** POST /api/v1/retros/decide {"retro","item","action","note"?}: the person's yes or no. */
export const decideRetro: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 8192) ?? {}) as Record<string, unknown>;
  if (typeof raw.retro !== 'string' || typeof raw.item !== 'string') throw new HttpError(400, 'retro and item are required');
  const { approve, note } = answerOf(raw);
  const retro = await retroOr404(ctx, raw.retro);
  const item = retro.items.find((i) => i.id === raw.item);
  if (!item) throw new HttpError(404, 'This proposal was rewritten or withdrawn: look at the retro again');
  if (item.status !== 'proposed') throw new HttpError(409, `This was ${item.status} already`);
  const theme = retroCovered(await ctx.store.listRetroThemes(retro.day)).get(item.id);
  if (theme) throw new HttpError(409, `This is decided with the theme "${theme.title}"`);
  const at = ctx.now().toISOString();
  let appliedRev: number | null = null;
  if (approve) {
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
  const decided: RetroItem = { ...item, status: approve ? 'approved' : 'rejected', decidedAt: at, decidedBy: owner.login, note, appliedRev };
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
      : `Retro ${retro.day}, my own item (${RETRO_KIND_LABEL[kind]}): ${text}\nMake the change: in your instructions, scripts or skills, wherever it belongs.`;
  await ctx.store.putLoop((await postOwnerComment(ctx, loop, owner.login, said, ctx.now())).loop);
  await ctx.store.putRetro(retro);
  return ok({ retro } satisfies RetroResponse, 201);
};

/** After this long, the lead writes the themes from the retros that came. */
const THEMES_WAIT_MS = 3 * 3_600_000;
/** A round older than this is left without themes. */
const THEMES_DAYS = 3;

const sameProject = (a: string | null | undefined, b: string) => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();
const sinceDay = (ctx: Ctx, days: number) => new Date(ctx.now().getTime() - days * 86_400_000).toISOString().slice(0, 10);
export const themesId = (project: string, round: string) => retroId(`themes ${project.trim().toLowerCase()}`, round);

/** The day most of the round's retros are on (an event's can run past midnight). */
function roundDay(retros: Retro[]): string {
  const count = new Map<string, number>();
  for (const r of retros) count.set(r.day, (count.get(r.day) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]![0];
}

/** The project's latest round of retros with a summary, or the one named by its event or day. */
function pickRound(retros: Retro[], event: string | null, day: string | null): Retro[] {
  const sent = retros.filter((r) => r.summary && (event ? r.event === event : !day || r.day === day));
  const latest = [...sent].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return latest ? retros.filter((r) => r.summary && retroRound(r) === retroRound(latest)) : [];
}

/** Told to the lead at its run: the latest round is in, and has no themes yet. Null when nothing's due. */
export async function themesDueNote(ctx: Ctx, loop: Loop): Promise<string | null> {
  const project = loop.project;
  if (!loop.lead || !project) return null;
  const round = pickRound((await ctx.store.listRetros(sinceDay(ctx, THEMES_DAYS))).filter((r) => sameProject(r.project, project)), null, null);
  if (round.length < 2 || (await ctx.store.getRetroThemes(themesId(project, retroRound(round[0]!))))) return null;
  const now = ctx.now().getTime();
  const waited = now - Math.min(...round.map((r) => Date.parse(r.createdAt))) >= THEMES_WAIT_MS;
  const loops = waited ? [] : (await ctx.store.listLoops(MAX_LOOPS)).filter((l) => sameProject(l.project, project) && !l.paused && l.lastRunAt && now - Date.parse(l.lastRunAt) < 86_400_000);
  if (loops.some((l) => !round.some((r) => r.loop === l.id))) return null;
  const { event, day } = round[0]!;
  return (
    `RETRO THEMES are yours to write: ${round.length} loops' retros are in. Read them (agentctl retro list --game "${project}" --day ${roundDay(round)}) and merge them into 3 to 5 themes for the person: ` +
    `problems several loops share, what the person liked or disliked, what to put first. One decision each at most, and list the items each covers, so the person decides once. ` +
    `agentctl retro format shows the file; send it with: agentctl retro themes "${loop.name}" --file <themes.json> ${event ? `--event ${event}` : `--day ${day}`}`
  );
}

/** POST /api/v1/retros/themes: the lead's themes for a round. Sent again, they replace its undecided ones. */
export const putRetroThemes: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const body = readJson(req, MAX_BODY);
  const input = readRetroThemes(body);
  if (!input.ok) throw new HttpError(400, input.error);
  const { event, day, themes } = input.value;
  const loop = await loopOf(ctx, input.value.loop);
  if (!loop.lead) throw new HttpError(409, `${loop.name} isn't ${loop.project}'s lead loop: the lead writes the themes (the person marks it on the Loops tab)`);
  const by = await sender(ctx, body, key.name);
  if (by.id && by.id !== loop.agentId) throw new HttpError(409, `Only ${loop.name}'s own session sends its themes`);
  const at = ctx.now().toISOString();
  const all = (await ctx.store.listRetros(sinceDay(ctx, RETRO_LIMITS.days))).filter((r) => sameProject(r.project, loop.project));
  const round = pickRound(all, event, day);
  if (!round.length) throw new HttpError(404, `${loop.project} has no retros ${event ? `for the event ${event}` : day ? `on ${day}` : 'yet'}`);
  const id = themesId(loop.project, retroRound(round[0]!));
  const found = await ctx.store.getRetroThemes(id);
  const decided = (found?.themes ?? []).filter((t) => t.decidedAt);
  const settled = new Set(decided.flatMap((t) => t.items));
  const open = new Map(round.flatMap((r) => r.items.filter((i) => i.status === 'proposed' && !settled.has(i.id)).map((i) => [i.id, r] as const)));
  // A loop goes by the person's title for it, or its own name.
  const names = new Map(round.map((r) => [r.loopName.trim().toLowerCase(), r.loopName] as const));
  for (const l of await Promise.all(round.map((r) => ctx.store.getLoop(r.loop)))) if (l) names.set(l.name.trim().toLowerCase(), round.find((r) => r.loop === l.id)!.loopName);
  const isDecided = (t: { title: string }) => decided.some((d) => d.title === t.title);
  const next = themes.filter((t) => !isDecided(t)).map((t): RetroTheme => {
    for (const i of t.items) if (!open.has(i)) throw new HttpError(400, `"${t.title}": no undecided item ${i} in this round (agentctl retro list has the ids)`);
    const loops = t.loops.map((n) => {
      const name = names.get(n.trim().toLowerCase());
      if (!name) throw new HttpError(400, `"${t.title}": ${n} sent no retro this round`);
      return name;
    });
    const had = found?.themes.find((x) => !x.decidedAt && x.title === t.title && x.text === t.text && x.proposal === t.proposal && x.items.join() === t.items.join() && x.loops.join() === loops.join());
    return had ?? { ...t, loops, id: randomUUID().slice(0, 8), status: t.proposal ? 'proposed' : 'noted', decidedAt: null, decidedBy: null, note: null };
  });
  const saved: RetroThemes = { id, project: loop.project, day: roundDay(round), event: round[0]!.event, loop: loop.id, by: loop.title?.trim() || loop.name, themes: [...decided, ...next], createdAt: found?.createdAt ?? at, updatedAt: at };
  await ctx.store.putRetroThemes(saved);
  return ok({ themes: saved } satisfies RetroThemesResponse);
};

/** POST /api/v1/retros/themes/decide {"themes","theme","action","note"?}: one yes or no for a theme and the items it covers. The lead is told. */
export const decideRetroTheme: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 8192) ?? {}) as Record<string, unknown>;
  if (typeof raw.themes !== 'string' || typeof raw.theme !== 'string') throw new HttpError(400, 'themes and theme are required');
  const { approve, note } = answerOf(raw);
  const found = await ctx.store.getRetroThemes(raw.themes);
  const theme = found?.themes.find((t) => t.id === raw.theme);
  if (!found || !theme) throw new HttpError(404, 'This theme was rewritten or withdrawn: look at the retro again');
  if (theme.status !== 'proposed') throw new HttpError(409, `This was ${theme.status} already`);
  const at = ctx.now().toISOString();
  const said = await coveredItems(ctx, found, theme);
  // The project's lead now, if another loop took over since.
  const lead = (await ctx.store.listLoops(MAX_LOOPS)).find((l) => l.lead && sameProject(l.project, found.project)) ?? (await loopOf(ctx, found.loop));
  const text =
    `Retro ${found.day}: I ${approve ? 'approved' : 'rejected'} the theme "${theme.title}": ${theme.proposal}` +
    (approve ? '\nCarry it out: give each part to the loop it belongs to.' : '\nDo none of it, and tell the loops it came from.') +
    (said.length ? `\nIt settles these items, ${approve ? 'done as the theme says' : 'also rejected'}:\n${said.join('\n')}` : '') +
    (note ? `\n${note}` : '');
  await ctx.store.putLoop((await postOwnerComment(ctx, lead, owner.login, text, ctx.now())).loop);
  const decided: RetroTheme = { ...theme, status: approve ? 'approved' : 'rejected', decidedAt: at, decidedBy: owner.login, note };
  const saved: RetroThemes = { ...found, themes: found.themes.map((t) => (t.id === theme.id ? decided : t)), updatedAt: at };
  await ctx.store.putRetroThemes(saved);
  return ok({ themes: saved } satisfies RetroThemesResponse);
};

async function coveredItems(ctx: Ctx, found: RetroThemes, theme: RetroTheme): Promise<string[]> {
  if (!theme.items.length) return [];
  const retros = (await ctx.store.listRetros(sinceDay(ctx, RETRO_LIMITS.days + 1))).filter((r) => sameProject(r.project, found.project));
  return retros.flatMap((r) => r.items.filter((i) => theme.items.includes(i.id)).map((i) => `- ${r.loopName}: ${i.text}`));
}

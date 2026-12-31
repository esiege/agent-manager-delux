// Shutdowns, reservations and other events (shared/src/calendar.ts). The person and agents add events; loops learn of them
// at their next run, sessions that are working get a message, and a heartbeat moves them along.

import { createHash, randomUUID } from 'node:crypto';
import {
  CALENDAR_AHEAD_HOURS,
  CALENDAR_KIND_LABEL,
  CALENDAR_NOTE_LENGTH,
  CALENDAR_PAST_DAYS,
  calendarEnd,
  calendarHolds,
  calendarOn,
  calendarOver,
  calendarOwn,
  calendarParticipants,
  calendarStatus,
  maskSecrets,
  reservationClash,
  retroCovers,
  sameMachine,
  validateCalendarInput,
  type Agent,
  type CalendarEvent,
  type CalendarEventView,
  type CalendarReplyState,
  type CalendarResponse,
  type CalendarWriteResponse,
  type Loop,
} from '@agent-manager-delux/shared';
import { deliver } from '../alerts';
import { requireKey, requireOwner, requireOwnerOrKey } from '../auth';
import { HttpError, fail, ok, publicOrigin, readJson, type Ctx, type Handler } from '../http';
import { queueMessage, whyNoMessages } from './messages';
import { caller } from './tasks';
import { withSettledJobs } from './locks';

const MAX_BODY = 16 * 1024;
const MAX_LOOPS = 500;
const AGENTS_DAYS = 2;
/** A PC silent this long and back again has restarted: its shutdown or upgrade is over. */
const BACK_AFTER_MS = 5 * 60_000;

const day = 86_400_000;

async function world(ctx: Ctx): Promise<{ loops: Loop[]; agents: Agent[] }> {
  const [loops, agents] = await Promise.all([ctx.store.listLoops(MAX_LOOPS), ctx.store.listAgentsSeenSince(new Date(ctx.now().getTime() - AGENTS_DAYS * day).toISOString())]);
  // As the Loops tab shows them: a job whose end its loop's copy lost doesn't hold the PC.
  return { loops: await withSettledJobs(ctx, loops), agents };
}

function viewOf(e: CalendarEvent, w: { loops: Loop[]; agents: Agent[] }, now: number): CalendarEventView {
  const participants = calendarOn(e, now) ? calendarParticipants(e, w.loops, w.agents, now) : [];
  return { ...e, status: calendarStatus(e, participants, now), participants };
}

const stamp = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
const where = (e: CalendarEvent) => e.machine ?? 'every PC';
const until = (e: CalendarEvent) => (e.endsAt ? ` until ${stamp(e.endsAt)}` : '');

/** What a session is asked to do about an event that's on. */
function ask(e: CalendarEvent): string {
  const about = `"${e.title}" (${CALENDAR_KIND_LABEL[e.kind].toLowerCase()} on ${where(e)}, asked by ${e.by}${until(e)})${e.details ? `: ${e.details}` : ''}`;
  if (e.kind === 'reservation') {
    return `${e.by} has ${e.machine} to itself: ${about}. Let what you're running on it finish and start no builds, tests or other heavy work there until it's over (light work is fine). When nothing heavy of yours is running: agentctl event ready ${e.id}`;
  }
  if (e.kind === 'cleanup') return `Cleanup asked: ${about}. Do your part (only what you or your loop made), then: agentctl event ready ${e.id} "<what you did>"`;
  if (e.kind === 'retro') {
    return (
      `Retro time: ${about}. In this run, write your loop's retro, covering ${retroCovers(e)}: what it worked on, successes, failures, then at most two items (add, keep, drop or improve), only for what needs the person or touches other loops. Make small fixes to your own rules and scripts yourself. ` +
      `agentctl retro format shows the file; send it with: agentctl retro write "<your loop's name>" --file <retro.json> --event ${e.id}. Sending it answers this event.`
    );
  }
  if (e.kind === 'notice') return `Announcement: ${about}. Then: agentctl event ready ${e.id}`;
  return (
    `The PC is about to stop: ${about}. Finish what you're on as soon as you safely can, commit it, start nothing new, ` +
    `then report: agentctl event ready ${e.id} "<where you left off>". If you need longer: agentctl event busy ${e.id} "<why, and how long>"`
  );
}

/** The lines a loop's run is told, with what's on or coming for its PC. */
export async function calendarNotes(ctx: Ctx, loop: Loop, agent: Agent): Promise<string[]> {
  const now = ctx.now().getTime();
  const lines: string[] = [];
  const events = (await ctx.store.listCalendarEvents())
    .filter((e) => !calendarOver(e, now) && sameMachine(e.machine, loop.machine) && Date.parse(e.startsAt) - now < CALENDAR_AHEAD_HOURS * 3_600_000)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  for (const e of events) {
    const own = calendarOwn(e, agent.id, loop.id);
    if (Date.parse(e.startsAt) > now) {
      const mins = Math.max(1, Math.round((Date.parse(e.startsAt) - now) / 60_000));
      lines.push(
        `COMING UP in ${mins} min (${stamp(e.startsAt)}): "${e.title}" (${CALENDAR_KIND_LABEL[e.kind].toLowerCase()} on ${where(e)}, event ${e.id}).` +
          (own ? ' It is yours.' : calendarHolds(e.kind) ? " Don't start work on that PC that won't be done by then." : ''),
      );
    } else if (own) {
      if (e.kind === 'reservation') lines.push(`YOUR RESERVATION of ${where(e)} is on${until(e)} (event ${e.id}). agentctl event ${e.id} says whether the others are done; end it early with: agentctl event done ${e.id}`);
    } else if (e.replies.some((r) => r.agentId === agent.id && r.state === 'ready') && !calendarHolds(e.kind)) {
      continue;
    } else if (e.kind === 'shutdown' || e.kind === 'upgrade') {
      lines.push(
        `HOLD (event ${e.id}): "${e.title}" on ${where(e)}${until(e)}. Do no work this run, not even the loop's instructions: end your reply with the line "Idle: Held for ${e.title}" and stop. ` +
          `The hold lasts until the person shuts the PC down or cancels the event in Settings, however long that takes: a shutdown that hasn't come yet is no reason to start again. ` +
          `The manager won't queue or start jobs on this PC meanwhile.`,
      );
    } else lines.push(ask(e));
  }
  return lines;
}

/**
 * Moves the events along: sends working sessions what's on, notes when a hold is ready and says so
 * to whoever asked. Safe to run often; never throws.
 */
export async function sweepCalendar(ctx: Ctx, origin: string): Promise<void> {
  try {
    const now = ctx.now().getTime();
    const all = await ctx.store.listCalendarEvents();
    await repeatEvents(ctx, all, now);
    const on = all.filter((e) => calendarOn(e, now));
    if (on.length === 0) return;
    const w = await world(ctx);
    const agents = new Map(w.agents.map((a) => [a.id, a]));
    for (const found of on) {
      const view = viewOf(found, w, now);
      const told: string[] = [];
      for (const p of view.participants) {
        const agent = agents.get(p.agentId);
        if (!agent || found.told.includes(p.agentId) || told.includes(p.agentId) || (p.state !== 'busy' && p.state !== 'pending')) continue;
        // Only a working session is interrupted: a loop between runs is told at its next one.
        if (agent.state !== 'working' || whyNoMessages(agent, ctx.now())) continue;
        await queueMessage(ctx, agent, `${ask(found)}\n(Agent Manager Delux.)`, found.by, `Event sent: ${found.title}`);
        told.push(p.agentId);
      }
      const ready = view.status === 'ready' && !found.readyAt;
      if (!ready && told.length === 0) continue;
      const latest = await ctx.store.getCalendarEvent(found.id);
      if (!latest) continue;
      const at = ctx.now().toISOString();
      const first = ready && !latest.readyAt;
      await ctx.store.putCalendarEvent({ ...latest, told: [...latest.told, ...told], readyAt: first ? at : latest.readyAt });
      if (first) await sayReady(ctx, latest, origin);
    }
  } catch (e) {
    console.error(`The events sweep failed: ${(e as Error).message}`);
  }
}

/** Adds the next of each repeating event that has started. Its id comes from the one before's, so two sweeps at once add one. */
async function repeatEvents(ctx: Ctx, events: CalendarEvent[], now: number): Promise<void> {
  for (const e of events) {
    if (!e.everyHours || e.repeated || e.cancelledAt || Date.parse(e.startsAt) > now) continue;
    const every = e.everyHours * 3_600_000;
    // Those missed while no PC was on are skipped.
    const by = (Math.floor((now - Date.parse(e.startsAt)) / every) + 1) * every;
    const later = (iso: string) => new Date(Date.parse(iso) + by).toISOString();
    const id = createHash('sha256').update(`next\n${e.id}`).digest('hex').slice(0, 8);
    if (!(await ctx.store.getCalendarEvent(id))) {
      await ctx.store.putCalendarEvent({ ...e, id, startsAt: later(e.startsAt), endsAt: e.endsAt ? later(e.endsAt) : null, createdAt: ctx.now().toISOString(), endedAt: null, endedNote: null, readyAt: null, told: [], replies: [] });
    }
    e.repeated = true;
    await ctx.store.putCalendarEvent(e);
  }
}

/** The retro event a loop's retro is for: the one named, else the latest to start that it hasn't answered, else the latest it has. */
export async function retroEventFor(ctx: Ctx, loop: Loop, named: string | null): Promise<CalendarEvent | null> {
  const now = ctx.now().getTime();
  const on = (await ctx.store.listCalendarEvents()).filter((e) => e.kind === 'retro' && calendarOn(e, now) && (e.project ?? '').toLowerCase() === (loop.project ?? '').toLowerCase());
  if (named) {
    const found = on.find((e) => e.id === named);
    if (!found) throw new HttpError(404, `No retro event ${named} is on for ${loop.project}: leave it out to send the day's retro`);
    return found;
  }
  const answered = (e: CalendarEvent) => Number(e.replies.some((r) => r.agentId === loop.agentId && r.state === 'ready'));
  return on.sort((a, b) => answered(a) - answered(b) || b.startsAt.localeCompare(a.startsAt))[0] ?? null;
}

/** A loop's retro came in: that answers the event. */
export async function answerRetroEvent(ctx: Ctx, id: string, loop: Loop): Promise<void> {
  const e = await ctx.store.getCalendarEvent(id);
  if (!e) return;
  const reply = { agentId: loop.agentId, name: loop.title || loop.name, state: 'ready' as const, note: 'Sent its retro', at: ctx.now().toISOString() };
  await ctx.store.putCalendarEvent({ ...e, replies: [...e.replies.filter((r) => r.agentId !== loop.agentId), reply] });
}

async function sayReady(ctx: Ctx, e: CalendarEvent, origin: string): Promise<void> {
  const title = e.kind === 'reservation' ? `${where(e)} is all yours: ${e.title}` : `OK to go ahead on ${where(e)}: ${e.title}`;
  const holder = e.byAgentId ? await ctx.store.getAgent(e.byAgentId) : null;
  if (holder && !whyNoMessages(holder, ctx.now())) {
    await queueMessage(ctx, holder, `${title}. Everyone else there has stood by (Agent Manager Delux, event ${e.id}). When you're done: agentctl event done ${e.id}`, 'Agent Manager Delux', title);
  }
  const subs = (await ctx.store.listAlerts()).filter((s) => s.enabled && s.events.includes('waiting'));
  await Promise.allSettled(subs.map((s) => deliver(ctx, s, { event: 'waiting', title, body: 'Every loop and session there has stood by.', click: `${origin}/settings#shutdown` })));
}

/** The shutdown or upgrade a loop's run must hold for now (one it didn't ask for itself), if any. */
export async function loopHold(ctx: Ctx, loop: Loop, agent: Agent): Promise<CalendarEvent | null> {
  const hold = await machineHold(ctx, loop.machine);
  return hold && !calendarOwn(hold, agent.id, loop.id) ? hold : null;
}

/** What a held run is given in place of its instructions: only the hold. */
export function holdInstructions(e: CalendarEvent): string {
  return (
    `HOLD: "${e.title}" on ${where(e)} (event ${e.id}). The person is shutting this PC down, and every loop on it has stood by.\n\n` +
    `Do nothing this run. Don't read the loop's own files, chains, queue or notes, don't start, rerun or land anything, don't commit. ` +
    `End your reply with the line\n  Idle: Held for ${e.title}\nand stop.\n\n` +
    `The hold lasts until the person shuts the PC down or ends the event, however long that takes: a shutdown that hasn't come yet is no reason to start again. ` +
    `Your instructions, queue and comments come back at the first run after it.`
  );
}

/** The shutdown or upgrade on a PC now, if any: no new jobs start there while it's on. */
export async function machineHold(ctx: Ctx, machine: string): Promise<CalendarEvent | null> {
  const now = ctx.now().getTime();
  return (await ctx.store.listCalendarEvents()).find((e) => (e.kind === 'shutdown' || e.kind === 'upgrade') && e.machine !== null && sameMachine(e.machine, machine) && calendarOn(e, now)) ?? null;
}

/** A PC back after being silent through its shutdown or upgrade: that event is over. */
export async function endOnReturn(ctx: Ctx, machine: string): Promise<void> {
  try {
    const now = ctx.now().getTime();
    const on = (await ctx.store.listCalendarEvents()).filter((e) => (e.kind === 'shutdown' || e.kind === 'upgrade') && e.machine !== null && sameMachine(e.machine, machine) && calendarOn(e, now));
    if (on.length === 0) return;
    const last = (await ctx.store.listMachines()).find((m) => sameMachine(m.machine, machine));
    if (!last || now - Date.parse(last.beatAt) < BACK_AFTER_MS) return;
    for (const e of on) {
      // Silent since before it started: it was off already, not shut down by this.
      if (Date.parse(last.beatAt) < Date.parse(e.startsAt)) continue;
      await ctx.store.putCalendarEvent({ ...e, endedAt: ctx.now().toISOString(), endedNote: `${machine} came back` });
    }
  } catch (e) {
    console.error(`Ending events failed: ${(e as Error).message}`);
  }
}

/** GET /api/v1/calendar: what's on, coming up and recently over. */
export const listCalendar: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  await sweepCalendar(ctx, publicOrigin(req, ctx.env));
  const now = ctx.now().getTime();
  const [events, w, machines] = await Promise.all([ctx.store.listCalendarEvents(), world(ctx), ctx.store.listMachines()]);
  const open = events.filter((e) => !calendarOver(e, now)).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const past = events.filter((e) => calendarOver(e, now) && calendarEnd(e) > now - CALENDAR_PAST_DAYS * day).sort((a, b) => b.startsAt.localeCompare(a.startsAt));
  const body: CalendarResponse = {
    now: ctx.now().toISOString(),
    events: [...open, ...past].map((e) => viewOf(e, w, now)),
    machines: [...new Set(machines.map((m) => m.machine))].sort((a, b) => a.localeCompare(b)),
  };
  return ok(body);
};

/** POST /api/v1/calendar: the person, or an agent with its machine key, adds an event. */
export const createCalendarEvent: Handler = async (req, ctx) => {
  const raw = readJson(req, MAX_BODY) as { agentId?: unknown };
  const { who, agent } = await caller(req, ctx, typeof raw?.agentId === 'string' ? raw.agentId : undefined);
  const owner = who.by === 'owner';
  if (!owner && !agent) throw new HttpError(400, 'agentId is required: the session adding the event');
  const result = validateCalendarInput(raw, ctx.now());
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const at = ctx.now().toISOString();
  const machines = await ctx.store.listMachines();
  let machine: string | null = input.machine ?? null;
  const warnings: string[] = [];
  if (machine) {
    const known = machines.find((m) => sameMachine(m.machine, machine!));
    if (known) machine = known.machine;
    else warnings.push(`No PC named ${machine} has been heard from${machines.length ? `: the PCs are ${[...new Set(machines.map((m) => m.machine))].join(', ')}` : ''}`);
  }
  const startsAt = input.startsAt ?? at;
  const loop = agent ? (await ctx.store.listLoops(MAX_LOOPS)).find((l) => l.agentId === agent.id && (!machine || sameMachine(machine, l.machine))) : undefined;
  const event: CalendarEvent = {
    id: randomUUID().slice(0, 8),
    kind: input.kind,
    title: maskSecrets(input.title ?? CALENDAR_KIND_LABEL[input.kind]),
    details: input.details ? maskSecrets(input.details) : null,
    machine,
    startsAt,
    endsAt: input.everyHours && input.everyHours < 24 && !input.durationMinutes ? new Date(Date.parse(startsAt) + input.everyHours * 3_600_000).toISOString() : input.durationMinutes ? new Date(Date.parse(startsAt) + input.durationMinutes * 60_000).toISOString() : null,
    createdAt: at,
    by: owner ? requireOwner(req, ctx).login : loop?.title || loop?.name || agent!.name,
    byAgentId: agent?.id ?? null,
    loopId: loop?.id ?? null,
    endedAt: null,
    endedNote: null,
    cancelledAt: null,
    readyAt: null,
    told: [],
    replies: [],
    ...(input.kind === 'retro' ? { project: input.project!, everyHours: input.everyHours ?? null, coversHours: input.coversHours ?? null, coversFrom: input.coversFrom ?? null, coversTo: input.coversTo ?? null } : {}),
  };
  const clash = reservationClash(await ctx.store.listCalendarEvents(), event, ctx.now().getTime());
  if (clash) throw new HttpError(409, `${clash.machine} is reserved by ${clash.by} from ${stamp(clash.startsAt)} to ${stamp(new Date(calendarEnd(clash)).toISOString())} ("${clash.title}"): pick a time after that`);
  await ctx.store.putCalendarEvent(event);
  await sweepCalendar(ctx, publicOrigin(req, ctx.env));
  const body: CalendarWriteResponse = { event: viewOf((await ctx.store.getCalendarEvent(event.id))!, await world(ctx), ctx.now().getTime()), warnings };
  return ok(body, 201);
};

async function eventOr404(ctx: Ctx, id: unknown): Promise<CalendarEvent> {
  const e = typeof id === 'string' && id ? await ctx.store.getCalendarEvent(id) : null;
  if (!e) throw new HttpError(404, `No event with id ${String(id)}`);
  return e;
}

/** POST /api/v1/calendar/end {id, cancel?}: it's over (the loops carry on), or called off. An agent ends only its own. */
export const endCalendarEvent: Handler = async (req, ctx) => {
  const raw = readJson(req, MAX_BODY) as { id?: unknown; cancel?: unknown; agentId?: unknown };
  const { who, agent } = await caller(req, ctx, typeof raw?.agentId === 'string' ? raw.agentId : undefined);
  const found = await eventOr404(ctx, raw.id);
  if (who.by !== 'owner' && (!agent || found.byAgentId !== agent.id)) throw new HttpError(403, "Only the person, or the session that added it, ends an event");
  const at = ctx.now().toISOString();
  const now = ctx.now().getTime();
  if (calendarOver(found, now)) throw new HttpError(409, 'It is over already');
  const next: CalendarEvent = raw.cancel === true || Date.parse(found.startsAt) > now ? { ...found, cancelledAt: at } : { ...found, endedAt: at };
  await ctx.store.putCalendarEvent(next);
  const body: CalendarWriteResponse = { event: viewOf(next, await world(ctx), now), warnings: [] };
  return ok(body);
};

/** POST /api/v1/calendar/reply {id, agentId, state: ready|busy, note?}, with a machine key. */
export const replyCalendarEvent: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = readJson(req, MAX_BODY) as { id?: unknown; agentId?: unknown; state?: unknown; note?: unknown };
  if (raw.state !== 'ready' && raw.state !== 'busy') throw new HttpError(400, 'state must be ready or busy');
  if (raw.note !== undefined && raw.note !== null && typeof raw.note !== 'string') throw new HttpError(400, 'note must be a string');
  const agent = typeof raw.agentId === 'string' ? await ctx.store.getAgent(raw.agentId) : null;
  if (!agent) throw new HttpError(404, 'agentId is required: a session that has reported');
  const found = await eventOr404(ctx, raw.id);
  if (calendarOver(found, ctx.now().getTime())) throw new HttpError(409, 'It is over already: carry on');
  const loop = (await ctx.store.listLoops(MAX_LOOPS)).find((l) => l.agentId === agent.id);
  const note = typeof raw.note === 'string' && raw.note.trim() ? maskSecrets(raw.note.trim()).slice(0, CALENDAR_NOTE_LENGTH) : null;
  const reply = { agentId: agent.id, name: loop?.title || loop?.name || agent.name, state: raw.state as CalendarReplyState, note, at: ctx.now().toISOString() };
  const next: CalendarEvent = { ...found, replies: [...found.replies.filter((r) => r.agentId !== agent.id), reply] };
  await ctx.store.putCalendarEvent(next);
  await sweepCalendar(ctx, publicOrigin(req, ctx.env));
  const body: CalendarWriteResponse = { event: viewOf((await ctx.store.getCalendarEvent(found.id))!, await world(ctx), ctx.now().getTime()), warnings: [] };
  return ok(body);
};

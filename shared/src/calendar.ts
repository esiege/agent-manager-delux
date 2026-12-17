// The Events tab: what's planned for the PCs, set by the person or by agents. A shutdown, an
// upgrade or a reservation holds the loops on its PC; a cleanup asks them to do something; an
// announcement only tells them. Whether the PC is ready is worked out from what its loops and
// sessions are doing, so it holds even for an agent that never answers.

import { isRunning, effectiveState } from './state';
import { loopOpenJob, loopRunGoing, type Agent, type Loop } from './contract';

export const CALENDAR_KINDS = ['shutdown', 'upgrade', 'reservation', 'cleanup', 'notice'] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];

export const CALENDAR_KIND_LABEL: Record<CalendarKind, string> = {
  shutdown: 'Shutdown',
  upgrade: 'Upgrade or restart',
  reservation: 'PC reservation',
  cleanup: 'Cleanup',
  notice: 'Announcement',
};

export const CALENDAR_TITLE_LENGTH = 120;
export const CALENDAR_DETAILS_LENGTH = 2000;
export const CALENDAR_NOTE_LENGTH = 300;
export const CALENDAR_MAX_MINUTES = 7 * 24 * 60;
/** A hold with no end lapses this long after it starts, so a forgotten one doesn't stop the loops for good. */
export const CALENDAR_HOLD_HOURS = 12;
/** A cleanup or announcement with no end stays up this long. */
export const CALENDAR_NOTICE_HOURS = 24;
/** A loop that hasn't run in this long isn't waited for. */
export const CALENDAR_LOOP_RECENT_HOURS = 48;
/** Loops are told of what starts within this long. */
export const CALENDAR_AHEAD_HOURS = 24;
/** Ended events shown this long. */
export const CALENDAR_PAST_DAYS = 14;

/** ready: it's finished and standing by (a cleanup: it did it). busy: it says it needs longer. */
export type CalendarReplyState = 'ready' | 'busy';

export interface CalendarReply {
  agentId: string;
  name: string;
  state: CalendarReplyState;
  note: string | null;
  at: string;
}

export interface CalendarEvent {
  id: string;
  kind: CalendarKind;
  title: string;
  details: string | null;
  /** The PC it's about; null for every PC. */
  machine: string | null;
  startsAt: string;
  endsAt: string | null;
  createdAt: string;
  /** Who added it: the owner's sign-in, or an agent's name. */
  by: string;
  /** The session that added it; null when the person did. */
  byAgentId: string | null;
  /** The loop a reservation is for, when a loop made it. */
  loopId: string | null;
  endedAt: string | null;
  endedNote: string | null;
  cancelledAt: string | null;
  /** When everyone it holds was first ready. */
  readyAt: string | null;
  /** Sessions already sent a message about it. */
  told: string[];
  replies: CalendarReply[];
}

/** upcoming: not started. waiting: a hold with someone still busy. ready: a hold with everyone stood by. active: a cleanup or announcement. */
export type CalendarStatus = 'upcoming' | 'waiting' | 'ready' | 'active' | 'done' | 'cancelled';

export interface CalendarParticipant {
  agentId: string;
  /** The loop's name, or the session's. */
  name: string;
  loopId: string | null;
  machine: string;
  /** pending: a cleanup or announcement it hasn't answered. */
  state: 'busy' | 'ready' | 'idle' | 'pending';
  why: string;
}

export interface CalendarEventView extends CalendarEvent {
  status: CalendarStatus;
  participants: CalendarParticipant[];
}

export interface CalendarResponse {
  now: string;
  /** Upcoming and running ones first by start, then those ended in the last CALENDAR_PAST_DAYS days. */
  events: CalendarEventView[];
  /** The PCs an event can be for. */
  machines: string[];
}

export interface CalendarWriteResponse {
  event: CalendarEventView;
  warnings: string[];
}

export interface CalendarInput {
  kind: CalendarKind;
  title?: string;
  details?: string;
  machine?: string | null;
  /** ISO time; now when left out. */
  startsAt?: string;
  durationMinutes?: number;
  /** With a machine key: the session asking. */
  agentId?: string;
}

/** Whether it stops the loops' work while it's on. */
export const calendarHolds = (kind: CalendarKind): boolean => kind === 'shutdown' || kind === 'upgrade' || kind === 'reservation';

export function calendarEnd(e: Pick<CalendarEvent, 'kind' | 'startsAt' | 'endsAt'>): number {
  return e.endsAt ? Date.parse(e.endsAt) : Date.parse(e.startsAt) + (calendarHolds(e.kind) ? CALENDAR_HOLD_HOURS : CALENDAR_NOTICE_HOURS) * 3_600_000;
}

/** Ended, cancelled or past its end. */
export const calendarOver = (e: CalendarEvent, now: number): boolean => Boolean(e.cancelledAt || e.endedAt) || now >= calendarEnd(e);

/** Started and not over. */
export const calendarOn = (e: CalendarEvent, now: number): boolean => !calendarOver(e, now) && Date.parse(e.startsAt) <= now;

export const sameMachine = (a: string | null, b: string): boolean => a === null || a.toLowerCase() === b.toLowerCase();

/** Whether the event is this loop's or session's own: its reservation, or the one it added. */
export function calendarOwn(e: CalendarEvent, agentId: string, loopId: string | null): boolean {
  return e.byAgentId === agentId || (loopId !== null && e.loopId === loopId);
}

/**
 * Who an event is about, and where each is: the loops of its PC that ran lately and aren't paused,
 * and any other session working there. Its own maker is left out.
 */
export function calendarParticipants(e: CalendarEvent, loops: readonly Loop[], agents: readonly Agent[], now: number): CalendarParticipant[] {
  const holds = calendarHolds(e.kind);
  const byId = new Map(agents.map((a) => [a.id, a]));
  const reply = new Map(e.replies.map((r) => [r.agentId, r]));
  const out: CalendarParticipant[] = [];
  const seen = new Set<string>();

  const judge = (agentId: string, working: boolean, job: string | null, running: boolean): Pick<CalendarParticipant, 'state' | 'why'> => {
    const said = reply.get(agentId);
    const note = said?.note ? `: ${said.note}` : '';
    if (holds && job) return { state: 'busy', why: `Its ${job} job is still going` };
    if (said?.state === 'ready') return { state: 'ready', why: `${holds ? 'Says it is ready' : 'Says it is done'}${note}` };
    if (said?.state === 'busy') return { state: 'busy', why: `Says it needs longer${note}` };
    if (!holds) return { state: 'pending', why: 'Not answered yet' };
    if (running) return { state: 'busy', why: 'In a run' };
    if (working) return { state: 'busy', why: 'Working on a request' };
    return { state: 'idle', why: 'Not working' };
  };

  for (const loop of loops) {
    if (!sameMachine(e.machine, loop.machine)) continue;
    seen.add(loop.agentId);
    if (calendarOwn(e, loop.agentId, loop.id)) continue;
    // Any job it queued that hasn't said it's done holds the PC, an older run's too: a build can outlast
    // the run that queued it. The Loops tab shows the same job on the card (loopOpenJob).
    const job = loopOpenJob(loop, now)?.name ?? null;
    const recent = loop.lastRunAt !== null && now - Date.parse(loop.lastRunAt) < CALENDAR_LOOP_RECENT_HOURS * 3_600_000;
    if (!job && (loop.paused || !recent)) continue;
    const agent = byId.get(loop.agentId);
    const agentState = agent ? effectiveState(agent, now) : null;
    const running = loopRunGoing({ ...loop, agentState, agentIdleAt: agent?.idleAt ?? null, agentTurnStartedAt: agent?.turn?.startedAt ?? null }, now);
    out.push({ agentId: loop.agentId, name: loop.title || loop.name, loopId: loop.id, machine: loop.machine, ...judge(loop.agentId, agentState === 'working', job, running) });
  }

  for (const agent of agents) {
    if (seen.has(agent.id) || agent.parentId || agent.kind !== 'claude-code' || !sameMachine(e.machine, agent.machine)) continue;
    if (calendarOwn(e, agent.id, null)) continue;
    const state = effectiveState(agent, now);
    if (!isRunning(state) || (state !== 'working' && !reply.has(agent.id))) continue;
    out.push({ agentId: agent.id, name: agent.name, loopId: null, machine: agent.machine, ...judge(agent.id, state === 'working', null, false) });
  }

  const rank = { busy: 0, pending: 1, ready: 2, idle: 3 } as const;
  return out.sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name));
}

export function calendarStatus(e: CalendarEvent, participants: readonly CalendarParticipant[], now: number): CalendarStatus {
  if (e.cancelledAt) return 'cancelled';
  if (calendarOver(e, now)) return 'done';
  if (Date.parse(e.startsAt) > now) return 'upcoming';
  if (!calendarHolds(e.kind)) return 'active';
  return participants.some((p) => p.state === 'busy') ? 'waiting' : 'ready';
}

/** Another reservation of the same PC over any of the same time. */
export function reservationClash(events: readonly CalendarEvent[], next: Pick<CalendarEvent, 'kind' | 'machine' | 'startsAt' | 'endsAt'>, now: number): CalendarEvent | null {
  if (next.kind !== 'reservation' || !next.machine) return null;
  const from = Date.parse(next.startsAt);
  const to = calendarEnd(next);
  return (
    events.find(
      (e) => e.kind === 'reservation' && !calendarOver(e, now) && e.machine !== null && sameMachine(e.machine, next.machine!) && Date.parse(e.startsAt) < to && from < calendarEnd(e),
    ) ?? null
  );
}

export function validateCalendarInput(body: unknown, now: Date): { ok: true; value: CalendarInput } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return bad('Send an event as a JSON object');
  const b = body as Record<string, unknown>;
  if (!CALENDAR_KINDS.includes(b.kind as CalendarKind)) return bad(`kind must be one of: ${CALENDAR_KINDS.join(', ')}`);
  const value: CalendarInput = { kind: b.kind as CalendarKind };
  const text = (name: 'title' | 'details' | 'agentId' | 'machine', max: number): string | null => {
    const v = b[name];
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string') return `${name} must be a string`;
    if (v.trim().length > max) return `${name} is longer than ${max} characters`;
    if (v.trim()) value[name] = v.trim();
    return null;
  };
  const error = text('title', CALENDAR_TITLE_LENGTH) ?? text('details', CALENDAR_DETAILS_LENGTH) ?? text('agentId', 200) ?? text('machine', 100);
  if (error) return bad(error);
  if (b.startsAt !== undefined && b.startsAt !== null) {
    if (typeof b.startsAt !== 'string' || Number.isNaN(Date.parse(b.startsAt))) return bad('startsAt must be an ISO time');
    const at = Date.parse(b.startsAt);
    if (at > now.getTime() + 366 * 86_400_000) return bad('startsAt is more than a year away');
    // A minute or so behind is "now".
    value.startsAt = new Date(Math.max(at, now.getTime())).toISOString();
  }
  if (b.durationMinutes !== undefined && b.durationMinutes !== null) {
    const m = b.durationMinutes;
    if (typeof m !== 'number' || !Number.isInteger(m) || m < 1 || m > CALENDAR_MAX_MINUTES) return bad(`durationMinutes must be 1 to ${CALENDAR_MAX_MINUTES}`);
    value.durationMinutes = m;
  }
  if (value.kind === 'reservation' && (!value.machine || !value.durationMinutes)) return bad('A reservation needs a machine and durationMinutes');
  return { ok: true, value };
}

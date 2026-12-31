// agentctl event: shutdowns and PC reservations (shared/src/calendar.ts) from a session's side. Plan a shutdown or
// a reservation, see where one stands, and say when this session has stood by.

import {
  CALENDAR_KINDS,
  CALENDAR_KIND_LABEL,
  parseCadence,
  type CalendarEventView,
  type CalendarKind,
  type CalendarResponse,
  type CalendarWriteResponse,
} from '@agent-manager-delux/shared';
import { UsageError, type ParsedArgs } from './args';
import type { Config } from './config';
import { get, post } from './send';

export const EVENT_USAGE =
  'Usage: agentctl event [list] | event <id> [--wait <seconds>] | event reserve "<what for>" --minutes <n> [--at <time>] [--machine <pc>] | ' +
  'event add shutdown|upgrade|cleanup|notice "<title>" [--details "<text>"] [--at <time>] [--minutes <n>] [--machine <pc> | --all] | ' +
  'event ready <id> ["<note>"] | event busy <id> "<why>" | event done <id> | event cancel <id>';

/** --at: "+30m" from now, "22:00" (the next one, this PC's clock) or a date and time. */
export function eventStart(value: string, now: Date): string {
  const v = value.trim();
  if (v.startsWith('+')) {
    const seconds = parseCadence(v.slice(1));
    if (seconds === null) throw new UsageError(`--at ${v}: give it as +30m or +2h`);
    return new Date(now.getTime() + seconds * 1000).toISOString();
  }
  const clock = /^(\d{1,2}):(\d{2})$/.exec(v);
  if (clock) {
    const at = new Date(now);
    at.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
    if (at.getTime() < now.getTime()) at.setDate(at.getDate() + 1);
    return at.toISOString();
  }
  const at = Date.parse(v);
  if (Number.isNaN(at)) throw new UsageError(`--at ${v}: give +30m, 22:00 or a date and time such as 2026-12-14T22:00`);
  return new Date(at).toISOString();
}

const local = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function eventLines(e: CalendarEventView): string {
  const head =
    `[${e.id}] ${e.status.toUpperCase()}  ${CALENDAR_KIND_LABEL[e.kind]}: ${e.title}  (${e.machine ?? 'every PC'}, ` +
    `${local(e.startsAt)}${e.endsAt ? ` to ${local(e.endsAt)}` : ''}, by ${e.by})`;
  const who = e.participants.map((p) => `    ${p.state.padEnd(7)} ${p.name}: ${p.why}`);
  return [head, ...(e.details ? [`    ${e.details}`] : []), ...who].join('\n');
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const WAIT_POLL_MS = 10_000;

export async function eventCommand(args: ParsedArgs, config: () => Config, sessionId: () => string): Promise<void> {
  const { positional, flags } = args;
  const [verb = 'list', ...rest] = positional;
  const json = 'json' in flags;

  const list = async () => (await get<CalendarResponse>(config(), '/calendar')).events;
  const one = async (id: string) => {
    const found = (await list()).find((e) => e.id === id);
    if (!found) throw new UsageError(`No event ${id}. agentctl event list shows them.`);
    return found;
  };
  const show = (res: CalendarWriteResponse) => {
    if (json) return console.log(JSON.stringify(res, null, 2));
    for (const w of res.warnings) console.log(`Note: ${w}`);
    console.log(eventLines(res.event));
  };

  if (verb === 'list') {
    const events = (await list()).filter((e) => e.status !== 'done' && e.status !== 'cancelled');
    if (json) return console.log(JSON.stringify(events, null, 2));
    return console.log(events.length ? events.map(eventLines).join('\n') : 'Nothing is planned.');
  }

  if (verb === 'ready' || verb === 'busy') {
    const [id, ...note] = rest;
    if (!id) throw new UsageError(EVENT_USAGE);
    show(await post<CalendarWriteResponse>(config(), '/calendar/reply', { id, agentId: sessionId(), state: verb, ...(note.length ? { note: note.join(' ') } : {}) }));
    return;
  }

  if (verb === 'done' || verb === 'cancel') {
    const [id] = rest;
    if (!id) throw new UsageError(EVENT_USAGE);
    show(await post<CalendarWriteResponse>(config(), '/calendar/end', { id, agentId: sessionId(), ...(verb === 'cancel' ? { cancel: true } : {}) }));
    return;
  }

  if (verb === 'add' || verb === 'reserve') {
    const [kind, ...words] = verb === 'reserve' ? ['reservation', ...rest] : rest;
    if (!CALENDAR_KINDS.includes(kind as CalendarKind)) throw new UsageError(EVENT_USAGE);
    const title = words.join(' ').trim();
    if (!title) throw new UsageError(EVENT_USAGE);
    let minutes: number | undefined;
    if (flags.minutes !== undefined) {
      minutes = Number(flags.minutes);
      if (!Number.isInteger(minutes) || minutes < 1) throw new UsageError('--minutes must be a whole number of minutes');
    }
    if (kind === 'reservation' && minutes === undefined) throw new UsageError('A reservation needs --minutes: how long you need the PC');
    const c = config();
    show(
      await post<CalendarWriteResponse>(c, '/calendar', {
        kind,
        title,
        agentId: sessionId(),
        machine: 'all' in flags && kind !== 'reservation' ? null : flags.machine?.trim() || c.machine,
        ...(flags.details ? { details: flags.details } : {}),
        ...(flags.at ? { startsAt: eventStart(flags.at, new Date()) } : {}),
        ...(minutes !== undefined ? { durationMinutes: minutes } : {}),
      }),
    );
    return;
  }

  // event <id>: where it stands, waiting for it to be ready when asked to.
  const wait = flags.wait !== undefined ? Number(flags.wait) : 0;
  if (!Number.isFinite(wait) || wait < 0) throw new UsageError('--wait takes seconds');
  const until = Date.now() + wait * 1000;
  let found = await one(verb);
  while ((found.status === 'waiting' || found.status === 'upcoming') && Date.now() < until) {
    await sleep(Math.min(WAIT_POLL_MS, Math.max(1000, until - Date.now())));
    found = await one(verb);
  }
  console.log(json ? JSON.stringify(found, null, 2) : eventLines(found));
}

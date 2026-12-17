import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CalendarResponse, type CalendarWriteResponse, type CreateKeyResponse, type LoopRunResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { createCalendarEvent, endCalendarEvent, listCalendar, replyCalendarEvent } from '../src/handlers/calendar';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { endLoopRun, loopJob, startLoopRun } from '../src/handlers/loops';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const BOSS = 'pc/claude/boss';
const TEST = 'pc/claude/test';
let clock: Date;
let ctx: Ctx;
let key: string;

function call(handler: Handler, path: string, opts: { body?: unknown; key?: string; owner?: boolean; method?: string } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method: opts.method ?? 'POST', url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  return guarded(handler, () => {})(req, ctx);
}

const later = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));
const add = (body: Record<string, unknown>, byAgent = false) => call(createCalendarEvent, '/api/v1/calendar', { ...(byAgent ? { key } : { owner: true }), body });
const listed = async () => ((await call(listCalendar, '/api/v1/calendar', { owner: true, method: 'GET' })).body as CalendarResponse).events;
const run = async (agentId: string, name: string) => (await call(startLoopRun, '/api/v1/loops/run', { key, body: { agentId, name } })).body as LoopRunResponse;
const state = (agentId: string, s: 'working' | 'idle', turn: 'start' | 'end') => call(report, '/api/v1/report', { key, body: { agentId, kind: 'claude-code', machine: 'pc', name: agentId.split('/')[2], project: 'TVW', state: s, turn } });
const beat = () => call(heartbeat, '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [BOSS, TEST], agentctl: { sha256: 'a'.repeat(64), instructionsVersion: 36 } } });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-13T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } })).body as CreateKeyResponse).secret;
  await state(BOSS, 'working', 'start');
  await state(TEST, 'working', 'start');
});

describe('events', () => {
  it('holds the loops for a shutdown and says when it is OK', async () => {
    const boss = await run(BOSS, 'Boss loop');
    const res = await add({ kind: 'shutdown', machine: 'pc' });
    expect(res.status).toBe(201);
    let event = (res.body as CalendarWriteResponse).event;
    expect(event.status).toBe('waiting');
    expect(event.participants.map((p) => [p.name, p.state])).toEqual([['Boss loop', 'busy'], ['test', 'busy']]);

    // A new run is told to hold.
    expect((await run(TEST, 'Test loop')).warnings[0]).toContain('HOLD');

    later(1);
    await call(endLoopRun, '/api/v1/loops/end', { key, body: { agentId: BOSS, loop: boss.stored.id, note: 'done', status: 'Build' } });
    await state(BOSS, 'idle', 'end');
    await call(replyCalendarEvent, '/api/v1/calendar/reply', { key, body: { id: event.id, agentId: TEST, state: 'ready', note: 'committed' } });
    [event] = await listed() as [CalendarWriteResponse['event']];
    expect(event.status).toBe('ready');
    expect(event.readyAt).not.toBeNull();

    await call(endCalendarEvent, '/api/v1/calendar/end', { owner: true, body: { id: event.id } });
    expect((await listed())[0]!.status).toBe('done');
    expect((await run(TEST, 'Test loop')).warnings.join(' ')).not.toContain('HOLD');
  });

  it('gives a held run only the hold: no instructions to work from, its comments kept for after', async () => {
    const first = await call(startLoopRun, '/api/v1/loops/run', { key, body: { agentId: BOSS, name: 'Boss loop', instructions: 'Run the chains.' } });
    const loopId = (first.body as LoopRunResponse).stored.id;
    await call(endLoopRun, '/api/v1/loops/end', { key, body: { agentId: BOSS, loop: loopId, note: 'done', status: 'Build' } });
    const event = ((await add({ kind: 'shutdown', machine: 'pc' })).body as CalendarWriteResponse).event;
    later(20);
    const held = (await run(BOSS, 'Boss loop'));
    expect(held.stored.instructions).toContain(`HOLD: "Shutdown"`);
    expect(held.stored.instructions).not.toContain('Run the chains.');
    expect(held.warnings.every((w) => w.startsWith('HOLD'))).toBe(true);
    await call(endCalendarEvent, '/api/v1/calendar/end', { owner: true, body: { id: event.id } });
    later(20);
    expect((await run(BOSS, 'Boss loop')).stored.instructions).toBe('Run the chains.');
  });

  it('queues and starts no job on a PC held for a shutdown, but lets one end', async () => {
    const boss = await run(BOSS, 'Boss loop');
    const queued = await call(loopJob, '/api/v1/loops/job', { key, body: { loop: boss.stored.id, name: 'Build', state: 'queued' } });
    expect(queued.status).toBe(201);
    const running = await call(loopJob, '/api/v1/loops/job', { key, body: { loop: boss.stored.id, name: 'Tests', state: 'running' } });
    const event = ((await add({ kind: 'shutdown', machine: 'pc' })).body as CalendarWriteResponse).event;

    const refused = await call(loopJob, '/api/v1/loops/job', { key, body: { loop: boss.stored.id, name: 'Tests', state: 'queued' } });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain(event.id);
    const job = (queued.body as { stored: { id: string } }).stored.id;
    expect((await call(loopJob, '/api/v1/loops/job', { key, body: { job, state: 'running' } })).status).toBe(409);
    // What's already running may still finish.
    const runningId = (running.body as { stored: { id: string } }).stored.id;
    expect((await call(loopJob, '/api/v1/loops/job', { key, body: { job: runningId, state: 'done' } })).status).toBe(200);

    await call(endCalendarEvent, '/api/v1/calendar/end', { owner: true, body: { id: event.id } });
    expect((await call(loopJob, '/api/v1/loops/job', { key, body: { job, state: 'running' } })).status).toBe(200);
  });

  it('ends a shutdown when the silent PC comes back', async () => {
    await beat();
    await add({ kind: 'shutdown', machine: 'pc' });
    later(2);
    await beat();
    expect((await listed())[0]!.endedAt).toBeNull();
    later(20);
    await beat();
    expect((await listed())[0]!.endedNote).toBe('pc came back');
  });

  it("keeps one reservation of a PC at a time, and doesn't wait for its holder", async () => {
    await run(BOSS, 'Boss loop');
    await run(TEST, 'Test loop');
    const res = await add({ kind: 'reservation', machine: 'pc', durationMinutes: 30, agentId: TEST, title: 'perf test' }, true);
    const event = (res.body as CalendarWriteResponse).event;
    expect(event.by).toBe('Test loop');
    expect(event.participants.map((p) => p.name)).toEqual(['Boss loop']);
    expect((await add({ kind: 'reservation', machine: 'PC', durationMinutes: 10 })).status).toBe(409);
    expect((await run(BOSS, 'Boss loop')).warnings[0]).toContain('to itself');
    expect((await run(TEST, 'Test loop')).warnings[0]).toContain('YOUR RESERVATION');
    later(31);
    expect((await listed())[0]!.status).toBe('done');
  });

  it('lets an agent end only its own', async () => {
    const res = await add({ kind: 'notice', title: 'Disk is filling up' });
    const { id } = (res.body as CalendarWriteResponse).event;
    expect((await call(endCalendarEvent, '/api/v1/calendar/end', { key, body: { id, agentId: BOSS } })).status).toBe(403);
    expect((await add({ kind: 'reservation' })).status).toBe(400);
  });
});

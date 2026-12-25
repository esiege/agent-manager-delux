import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type HeartbeatResponse, type LoopReview, type LoopReviewJob, type LoopRunResponse, type LoopsResponse, type SubscriptionsResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { askLoopReview, listLoops, loopReviewJob, resumeLoop, resumeLoopAck, startLoopRun, updateLoop } from '../src/handlers/loops';
import { listSubscriptions, roomFor, saveSubscriptions } from '../src/handlers/subscriptions';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';

let clock: Date;
let ctx: Ctx;
let key: string;

function call(handler: Handler, method: string, path: string, opts: { body?: unknown; key?: string; owner?: boolean } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    if (method === 'POST') headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  return guarded(handler, () => {})(req, ctx);
}

const tick = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));
const send = (body: Record<string, unknown>) => call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', ...body } });
const owner = (handler: Handler, path: string, body: unknown) => call(handler, 'POST', path, { owner: true, body });
const loops = async () => ((await call(listLoops, 'GET', '/api/v1/loops', { owner: true })).body as LoopsResponse).loops;
// The PC has the second plan's token saved (its name only, never the token), so loops can move there.
const beat = async (subscriptions?: unknown[], tokens: string[] = ['CLAUDE_SUB_SECOND']) =>
  (
    (
      await call(heartbeat, 'POST', '/api/v1/heartbeat', {
        key,
        body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: false, messages: true }, tokens, ...(subscriptions ? { subscriptions } : {}) },
      })
    ).body as HeartbeatResponse
  ).resume;
const week = (usedPercent: number) => ({ usedPercent, resetsAt: '2026-12-14T09:00:00.000Z' });
const LIST = [
  { id: 'main', name: 'Main account' },
  { id: 'second', name: 'Second Ultra' },
];

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-08T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } })).body as CreateKeyResponse).secret;
  await send({ name: 'Beaverlogger', project: 'Twisted Vanworld', state: 'working', turn: 'start' });
});

describe('subscriptions', () => {
  it('starts with main alone, and takes a list that keeps main', async () => {
    const got = (await call(listSubscriptions, 'GET', '/api/v1/subscriptions', { owner: true })).body as SubscriptionsResponse;
    expect(got.settings.subscriptions).toEqual([{ id: 'main', name: 'Main account' }]);
    expect((await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: [{ id: 'second', name: 'S' }], failover: true, switchAt: 95 })).status).toBe(400);
    expect((await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: LIST, failover: true, switchAt: 95 })).status).toBe(200);
    // A PC can't change them.
    expect((await call(saveSubscriptions, 'POST', '/api/v1/subscriptions', { key, body: { subscriptions: LIST, failover: true, switchAt: 95 } })).status).toBe(401);
  });

  it('moves a loop off a full subscription, and back home once home resets', async () => {
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: LIST, failover: true, switchAt: 95 });
    const { stored } = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } })).body as LoopRunResponse;
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    // Main has room: it stays.
    expect(await beat([{ subscription: 'main', agentId: SESSION, at: clock.toISOString(), sevenDay: week(80) }])).toBeUndefined();
    // Main is full: its PC is asked to restart it on the second, at a quiet moment.
    tick(1);
    expect(await beat([{ subscription: 'main', agentId: SESSION, at: clock.toISOString(), sevenDay: week(96) }])).toEqual([
      { loop: stored.id, agentId: SESSION, name: 'Balance pass', cadenceSeconds: null, runSettings: null, restart: true, subscription: 'second' },
    ]);
    await call(resumeLoopAck, 'POST', '/api/v1/loops/resume-ack', { key, body: { loop: stored.id, machine: 'pc', status: 'opened' } });
    expect((await loops())[0]!.subscriptionNow).toMatchObject({ id: 'second', auto: true });
    const { usage, history } = (await call(listSubscriptions, 'GET', '/api/v1/subscriptions', { owner: true })).body as SubscriptionsResponse;
    expect(usage).toEqual([expect.objectContaining({ subscription: 'main', machine: 'pc', sevenDay: week(96) })]);
    // The first reading (80%) starts the hour-by-hour history; the rise to 96% counts in its hour.
    expect(history).toEqual([expect.objectContaining({ subscription: 'main', hours: [expect.objectContaining({ hour: '2026-12-08T12:00:00.000Z', sevenDay: 96, sevenDayUsed: 16 })] })]);
    // Home resets: back it goes.
    clock = new Date('2026-12-14T10:00:00Z');
    expect(await beat()).toEqual([expect.objectContaining({ restart: true, subscription: 'main' })]);
  });

  it("moves a loop only to a plan its PC has the token of, and drops a move to one it's lost", async () => {
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: LIST, failover: true, switchAt: 95 });
    const { stored } = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } })).body as LoopRunResponse;
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    // Main is full, but this PC has no token for the second: ending the session would only lose it.
    expect(await beat([{ subscription: 'main', agentId: SESSION, at: clock.toISOString(), sevenDay: week(96) }], [])).toBeUndefined();
    expect((await loops())[0]!.resume ?? null).toBeNull();
    // Saved there now: the move is asked for.
    tick(1);
    expect(await beat(undefined, ['CLAUDE_SUB_SECOND'])).toEqual([expect.objectContaining({ restart: true, subscription: 'second' })]);
    // Gone again before the move happened: it's dropped rather than sent again.
    tick(4);
    expect(await beat(undefined, [])).toBeUndefined();
    expect((await loops())[0]!.resume ?? null).toBeNull();
  });

  it("stops a loop at its plan's cap with an error when its PC has no other plan to move to", async () => {
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: LIST, failover: true, switchAt: 95 });
    const run = async () => (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } })).body as LoopRunResponse;
    const { stored } = await run();
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    // Main past its 95% cap, and this PC has no token for the second.
    await beat([{ subscription: 'main', agentId: SESSION, at: clock.toISOString(), sevenDay: week(96) }], []);
    tick(1);
    const capped = await run();
    expect(capped.capped).toMatch(/^Main account is at its cap until .*Every account pc can run loops on is at its cap: sign another account in on pc/);
    expect(capped.warnings).toEqual([`CAPPED: ${capped.capped}`]);
    expect(capped.stored.instructions).toContain('schedule no next run');
    // Resume can't put it back on a full plan either: it fails, with why, and no order goes out.
    await send({ loop: stored.id, state: 'stopped', turn: 'end' });
    await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id });
    expect((await loops())[0]!.resume).toMatchObject({ status: 'failed', reason: expect.stringContaining('at its cap') });
    expect(await beat(undefined, [])).toBeUndefined();
    // With the second set up there, the run goes on: the manager moves it instead.
    tick(1);
    await beat(undefined, ['CLAUDE_SUB_SECOND']);
    expect((await run()).capped).toBeUndefined();
  });

  it('resumes a loop its cap stopped by itself at the reset, once, and again later if nothing came of it', async () => {
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: LIST, failover: true, switchAt: 95 });
    const run = async () => (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } })).body as LoopRunResponse;
    const { stored } = await run();
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    await beat([{ subscription: 'main', agentId: SESSION, at: clock.toISOString(), sevenDay: week(96) }], []);
    tick(1);
    await send({ state: 'working', turn: 'start' });
    expect((await run()).capped).toBeTruthy();
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    // Still full: it waits, and its card can say until when.
    tick(5);
    expect(await beat(undefined, [])).toBeUndefined();
    expect((await loops())[0]!.limited).toMatchObject({ kind: 'limit', until: '2026-12-14T09:00:00.000Z' });
    // Reset: its open session, with no next run scheduled, is restarted.
    clock = new Date('2026-12-14T09:01:00Z');
    expect(await beat(undefined, [])).toEqual([expect.objectContaining({ loop: stored.id, restart: true, subscription: 'main' })]);
    await call(resumeLoopAck, 'POST', '/api/v1/loops/resume-ack', { key, body: { loop: stored.id, machine: 'pc', status: 'failed', reason: 'no window' } });
    tick(1);
    expect(await beat(undefined, [])).toBeUndefined();
    tick(15);
    expect(await beat(undefined, [])).toHaveLength(1);
    await call(resumeLoopAck, 'POST', '/api/v1/loops/resume-ack', { key, body: { loop: stored.id, machine: 'pc', status: 'opened' } });
    // Open again: it's left alone from here.
    expect((await loops())[0]!.limited ?? null).toBeNull();
    tick(60);
    expect(await beat(undefined, [])).toBeUndefined();
  });

  it('resumes a loop whose request died on a limit, as soon as a reading shows room, with no plans set up too', async () => {
    const { stored } = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } })).body as LoopRunResponse;
    // Some other API error: not the account's, nothing to wait for.
    await send({ state: 'failed', activity: 'Stopped by an API error (server_error)' });
    expect((await loops())[0]!.limited ?? null).toBeNull();
    await send({ state: 'failed', activity: 'Stopped by an API error (rate_limit)' });
    await beat([{ subscription: 'main', agentId: SESSION, at: clock.toISOString(), hitLimitAt: clock.toISOString(), sevenDay: week(100) }]);
    tick(5);
    expect(await beat()).toBeUndefined();
    // The plan was renewed days before its reset.
    expect(await beat([{ subscription: 'main', agentId: SESSION, at: clock.toISOString(), sevenDay: week(2) }])).toEqual([expect.objectContaining({ loop: stored.id, restart: true, subscription: 'main' })]);
  });

  it('leaves a loop stopped at a limit alone when it is paused or called off', async () => {
    const { stored } = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } })).body as LoopRunResponse;
    await send({ state: 'failed', activity: 'Stopped by an API error (rate_limit)' });
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, paused: true });
    tick(60);
    expect(await beat()).toBeUndefined();
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, paused: false });
    await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id, cancel: true });
    expect(await beat()).toBeUndefined();
    expect((await loops())[0]!.limited).toBeNull();
  });

  it('waits for the account to answer after a billing or sign-in error, trying anyway after two hours', () => {
    const at = '2026-12-08T12:00:00.000Z';
    const limited = { at, kind: 'account' as const, until: null };
    const later = (minutes: number) => new Date(Date.parse(at) + minutes * 60_000);
    const reading = (minutes: number) => [{ subscription: 'main', agentId: SESSION, machine: 'pc', at: later(minutes).toISOString(), fiveHour: null, sevenDay: week(10) }];
    expect(roomFor(limited, null, reading(-5), later(30))).toEqual({ until: null });
    expect(roomFor(limited, null, reading(20), later(30))).toEqual({ to: 'main' });
    expect(roomFor(limited, null, [], later(121))).toEqual({ to: 'main' });
  });

  it("gives an order its full time once its PC is back from being off", async () => {
    const { stored } = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } })).body as LoopRunResponse;
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    await beat();
    await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id, restart: true });
    tick(8 * 60);
    expect(await beat()).toEqual([expect.objectContaining({ loop: stored.id, restart: true })]);
    // Days later it's nobody's wish any more.
    tick(30 * 60);
    expect(await beat()).toBeUndefined();
    expect((await loops())[0]!.resume).toMatchObject({ status: 'failed' });
  });

  it('restarts a loop in a new session, now or after its run, and unpauses it', async () => {
    const { stored } = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } })).body as LoopRunResponse;
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, paused: true });
    // After its run: the order waits while the request goes.
    expect((await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id, fresh: true })).status).toBe(200);
    expect((await loops())[0]).toMatchObject({ paused: false, resume: { fresh: true, restart: true, status: null } });
    expect(await beat()).toBeUndefined();
    // Now: it goes out mid-run.
    await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id, fresh: true, force: true });
    expect(await beat()).toEqual([expect.objectContaining({ loop: stored.id, fresh: true, restart: true, force: true })]);
  });

  it('ends a session stuck at its limit without waiting for a quiet moment', async () => {
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: LIST, failover: true, switchAt: 95 });
    await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } });
    // Mid-run, and its request stopped at the limit.
    expect(await beat([{ subscription: 'main', agentId: SESSION, at: clock.toISOString(), hitLimitAt: clock.toISOString() }])).toEqual([
      expect.objectContaining({ restart: true, subscription: 'second', force: true }),
    ]);
  });

  it("leaves a plan at its own cap, and with automatic off runs every loop on main", async () => {
    // Main keeps 10% back for the owner; the second runs to 100%.
    const capped = [
      { id: 'main', name: 'Main account', maxPercent: 90 },
      { id: 'second', name: 'Second Ultra', maxPercent: 100 },
    ];
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: capped, failover: true, switchAt: 95 });
    const { stored } = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } })).body as LoopRunResponse;
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    expect(await beat([{ subscription: 'main', agentId: SESSION, at: clock.toISOString(), sevenDay: week(91) }])).toEqual([
      expect.objectContaining({ restart: true, subscription: 'second' }),
    ]);
    await call(resumeLoopAck, 'POST', '/api/v1/loops/resume-ack', { key, body: { loop: stored.id, machine: 'pc', status: 'opened' } });
    // The second at 97% still has room under its 100% cap: it stays.
    tick(20);
    expect(await beat([{ subscription: 'second', agentId: SESSION, at: clock.toISOString(), sevenDay: week(97) }])).toBeUndefined();
    // Automatic off: back to main.
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: capped, failover: false, switchAt: 95 });
    expect(await beat()).toEqual([expect.objectContaining({ restart: true, subscription: 'main' })]);
  });

  it('runs reviews on the API key picked, and never a loop', async () => {
    const withKey = [...LIST, { id: 'credits', name: 'API credits', apiKey: true }];
    const settings = async () => ((await call(listSubscriptions, 'GET', '/api/v1/subscriptions', { owner: true })).body as SubscriptionsResponse).settings;
    expect((await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: withKey, failover: true, switchAt: 95, reviewsOn: 'second' })).status).toBe(400);
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: withKey, failover: true, switchAt: 95, reviewsOn: 'credits' });
    expect((await settings()).reviewsOn).toBe('credits');
    // Saved without reviewsOn (a rename, say), it stays.
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: withKey, failover: false, switchAt: 95 });
    expect((await settings()).reviewsOn).toBe('credits');

    const { stored } = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } })).body as LoopRunResponse;
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    // An API key is no home: the loop stays where it is.
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, subscription: 'credits' });
    expect(await beat()).toBeUndefined();

    const { review } = (await owner(askLoopReview, '/api/v1/loops/review', { id: stored.id, questions: ['time'] })).body as { review: LoopReview };
    const job = async () => ((await call(loopReviewJob, 'GET', `/api/v1/loops/review-job?loop=${stored.id}&review=${review.id}`, { key })).body as LoopReviewJob).apiKey;
    expect(await job()).toEqual({ id: 'credits', name: 'API credits' });
    // The key leaves the list: reviews go back to the PC's own sign-in.
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: LIST, failover: true, switchAt: 95 });
    expect((await settings()).reviewsOn).toBeNull();
    expect(await job()).toBeNull();
  });

  it("names the plans a review may run on: those with room its PC is set up for, best first", async () => {
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: LIST, failover: true, switchAt: 95 });
    const { stored } = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass' } })).body as LoopRunResponse;
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    const { review } = (await owner(askLoopReview, '/api/v1/loops/review', { id: stored.id, questions: ['time'] })).body as { review: LoopReview };
    const plans = async (machine = '&machine=pc') =>
      ((await call(loopReviewJob, 'GET', `/api/v1/loops/review-job?loop=${stored.id}&review=${review.id}${machine}`, { key })).body as LoopReviewJob).plans?.map((p) => p.id);
    const reading = (subscription: string, used: number) => ({ subscription, agentId: SESSION, at: clock.toISOString(), sevenDay: week(used) });
    await beat([reading('main', 40)]);
    expect(await plans()).toEqual(['main', 'second']);
    // An older agentctl doesn't say which PC it is.
    expect(await plans('')).toBeUndefined();
    tick(1);
    await beat([reading('main', 100)]);
    expect(await plans()).toEqual(['second']);
    // No token there, or every plan full: main is still tried.
    await beat(undefined, []);
    expect(await plans()).toEqual(['main']);
    await beat([reading('second', 99)]);
    expect(await plans()).toEqual(['main']);
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: LIST, failover: false, switchAt: 95 });
    expect(await plans()).toEqual(['main']);
  });

  it("drops main's readings from a PC signed in to another account than the others, and says which on the page", async () => {
    await owner(saveSubscriptions, '/api/v1/subscriptions', { subscriptions: LIST, failover: true, switchAt: 95 });
    const beatAs = (machine: string, signIn: string, subscriptions?: unknown[]) =>
      call(heartbeat, 'POST', '/api/v1/heartbeat', {
        key,
        body: { machine, kind: 'claude-code', agentIds: [], agentctl: { sha256: 'a'.repeat(64), autoUpdate: false, messages: true }, signIn, ...(subscriptions ? { subscriptions } : {}) },
      });
    await beatAs('desk', 'a'.repeat(16));
    await beatAs('laptop', 'a'.repeat(16));
    // This PC signed in to the other plan: what it sees as main is that plan's.
    await beatAs('dev', 'b'.repeat(16), [{ subscription: 'main', agentId: 'dev/claude/s', at: clock.toISOString(), sevenDay: week(99) }]);
    let got = (await call(listSubscriptions, 'GET', '/api/v1/subscriptions', { owner: true })).body as SubscriptionsResponse;
    expect(got.usage).toEqual([]);
    expect(got.machines?.filter((m) => m.offMain).map((m) => m.machine)).toEqual(['dev']);
    // Signed back in: it counts again.
    tick(1);
    await beatAs('dev', 'a'.repeat(16), [{ subscription: 'main', agentId: 'dev/claude/s', at: clock.toISOString(), sevenDay: week(40) }]);
    got = (await call(listSubscriptions, 'GET', '/api/v1/subscriptions', { owner: true })).body as SubscriptionsResponse;
    expect(got.usage).toEqual([expect.objectContaining({ subscription: 'main', machine: 'dev', sevenDay: week(40) })]);
    expect(got.machines?.some((m) => m.offMain)).toBe(false);
  });
});

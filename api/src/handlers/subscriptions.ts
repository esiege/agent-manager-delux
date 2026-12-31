// The owner's Claude subscriptions (shared/src/subscriptions.ts): the list, each one's cap and the
// automatic switch the Subscriptions tab edits, what PCs' heartbeats report of each one's limits,
// and placing loops: with automatic on, the manager keeps every loop's session on the best plan now
// (rankSubscriptions: under its cap, its weekly limit resetting soonest), asking its PC to restart
// the session there at a quiet moment between runs; off, on main. The manager never sees a token.
//
// A session the manager didn't open (or opened before subscriptions) runs on main, the PC's own sign-in.

import { randomUUID } from 'node:crypto';
import {
  addToHistory,
  canSignIn,
  capOf,
  checkSubscriptionsInput,
  checkUsageReport,
  defaultSubscriptions,
  fullUntil,
  roomPastCap,
  type StartCapped,
  mergeSubscriptionUsage,
  offMainMachines,
  pickSubscription,
  planSubscriptions,
  rankSubscriptions,
  recentHistory,
  reviewsKey,
  setUpOn,
  MAIN_SUBSCRIPTION,
  effectiveState,
  type Agent,
  type Loop,
  type LoopLimited,
  type LoopResume,
  type SignInMachine,
  type SignInOrder,
  type SignInRequest,
  type MachineRecord,
  type PingOrder,
  type PingRequest,
  subscriptionVar,
  type SubscriptionsRecord,
  type SubscriptionsResponse,
  type SubscriptionUsage,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
import { machineHold } from './calendar';
import { cantStart } from './loopDrafts';

/** The loops failover looks at, at most. */
const MAX_LOOPS = 500;

/** After the manager moves a loop, it leaves it alone this long, whatever came of it. */
const SETTLE_MS = 15 * 60_000;

export async function subscriptionsOf(ctx: Ctx): Promise<SubscriptionsRecord> {
  return (await ctx.store.getSubscriptions()) ?? defaultSubscriptions();
}

/** GET /api/v1/subscriptions, as the owner. */
export const listSubscriptions: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const now = ctx.now();
  const body: SubscriptionsResponse = {
    now: now.toISOString(),
    settings: await subscriptionsOf(ctx),
    usage: await ctx.store.getSubscriptionUsage(),
    history: recentHistory(await ctx.store.getSubscriptionHistory(), 24, now),
    signIns: await signInsNow(ctx),
    machines: await signInMachines(ctx),
    pings: latestPings(await ctx.store.getPings()),
  };
  return ok(body);
};

/**
 * POST /api/v1/subscriptions {"subscriptions","failover","switchAt","reviewsOn"?}, as the owner: the
 * whole list, in failover order. Without reviewsOn, reviews stay on the key they were on, unless it
 * left the list.
 */
export const saveSubscriptions: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const checked = checkSubscriptionsInput(readJson(req, 16 * 1024));
  if (!checked.ok) throw new HttpError(400, checked.error);
  const { subscriptions } = checked.value;
  const before = await subscriptionsOf(ctx);
  const reviewsOn = checked.value.reviewsOn !== undefined ? checked.value.reviewsOn : (before.reviewsOn ?? null);
  const priority = checked.value.priority ?? before.priority;
  const record: SubscriptionsRecord = {
    ...checked.value,
    ...(priority ? { priority } : {}),
    reviewsOn: reviewsKey({ subscriptions, reviewsOn })?.id ?? null,
    updatedAt: ctx.now().toISOString(),
    updatedBy: owner.login,
  };
  await ctx.store.putSubscriptions(record);
  return ok({ settings: record });
};

/** The PCs heard from lately whose own sign-in isn't main's (offMainMachines), lowercase. */
async function offMain(ctx: Ctx): Promise<Set<string>> {
  const since = ctx.now().getTime() - SIGN_IN_MACHINES_SINCE_MS;
  const machines = (await ctx.store.listMachines()).filter((m) => m.kind === 'claude-code' && Date.parse(m.beatAt) >= since);
  return new Set(offMainMachines(machines).map((m) => m.toLowerCase()));
}

/**
 * Keeps what a PC's heartbeat saw of its subscriptions' limits: the newest of each, and how far
 * each rose hour by hour. Main's readings from a PC signed in to another account are dropped: they
 * are that account's. Returns how many were kept.
 */
export async function recordSubscriptionUsage(ctx: Ctx, machine: string, raw: unknown): Promise<number> {
  if (!Array.isArray(raw) || raw.length === 0) return 0;
  const now = ctx.now().getTime();
  const reports: SubscriptionUsage[] = [];
  let notMain: Set<string> | null = null;
  for (const item of raw.slice(0, 50)) {
    const r = checkUsageReport(item);
    // A clock far ahead would pin the newest forever.
    if (!r || Date.parse(r.at) > now + 5 * 60_000) continue;
    if (r.subscription === MAIN_SUBSCRIPTION && (notMain ??= await offMain(ctx)).has(machine.toLowerCase())) continue;
    reports.push({ ...r, machine });
  }
  if (!reports.length) return 0;
  const current = await ctx.store.getSubscriptionUsage();
  const next = mergeSubscriptionUsage(current, reports);
  if (JSON.stringify(next) !== JSON.stringify(current)) await ctx.store.putSubscriptionUsage(next);
  const history = await ctx.store.getSubscriptionHistory();
  const nextHistory = addToHistory(history, reports, ctx.now());
  if (JSON.stringify(nextHistory) !== JSON.stringify(history)) await ctx.store.putSubscriptionHistory(nextHistory);
  return reports.length;
}

/**
 * The plan loops should run on now: with automatic on, the best (rankSubscriptions) of those the
 * PC is set up for (`has`); off, main. Null when every one it has is at its cap.
 */
export function bestSubscription(settings: SubscriptionsRecord, usage: readonly SubscriptionUsage[], now: Date, has: (id: string) => boolean = () => true): string | null {
  if (!settings.failover || planSubscriptions(settings).length < 2) return MAIN_SUBSCRIPTION;
  return pickSubscription(settings, usage, now, has);
}

/** Whether this PC can open sessions on a plan, from the token names its heartbeat last gave. */
async function setUpOnMachine(ctx: Ctx, machine: string): Promise<(id: string) => boolean> {
  const name = machine.toLowerCase();
  const m = (await ctx.store.listMachines()).find((x) => x.machine.toLowerCase() === name && x.kind === 'claude-code');
  return (id) => setUpOn(id, m?.tokens);
}

/**
 * The subscription a loop's session on this PC should open on now (bestSubscription), or why none
 * can: every plan the PC is set up for is at its cap. That's an error, never main regardless: a
 * loop opened on a full plan would run past the owner's cap.
 */
export async function subscriptionFor(ctx: Ctx, machine: string): Promise<{ id: string } | { error: string }> {
  const settings = await subscriptionsOf(ctx);
  const id = bestSubscription(settings, await ctx.store.getSubscriptionUsage(), ctx.now(), await setUpOnMachine(ctx, machine));
  return id ? { id } : { error: noRoomReason(settings, machine) };
}

/** When every plan the PC is set up for is at its cap: which still has room past it. Null when one is under its cap. */
export async function cappedOn(ctx: Ctx, machine: string): Promise<StartCapped | null> {
  const settings = await subscriptionsOf(ctx);
  const usage = await ctx.store.getSubscriptionUsage();
  const has = await setUpOnMachine(ctx, machine);
  if (bestSubscription(settings, usage, ctx.now(), has)) return null;
  return { room: roomPastCap(settings, usage, ctx.now(), has), until: rankSubscriptions(settings, usage, ctx.now()).find((r) => has(r.id))?.fullUntil ?? null };
}

/** Why a loop on this PC can't run: every plan it can sign in with is at its cap. */
function noRoomReason(settings: SubscriptionsRecord, machine: string): string {
  const others = planSubscriptions(settings).filter((s) => s.id !== MAIN_SUBSCRIPTION);
  const fix = others.length ? `sign another account in on ${machine} (Subscriptions tab), ` : 'add an account on the Subscriptions tab, ';
  return `Every account ${machine} can run loops on is at its cap: ${fix}raise a cap, or wait for a reset`;
}

/**
 * For a loop's run: why it must stop now, or null to go on. It must when its session's plan is at
 * its cap and the manager has nowhere to move it: no other plan with room is set up on its PC.
 * With somewhere to go, placeLoops moves it instead.
 */
export async function cappedReason(ctx: Ctx, loop: Pick<Loop, 'subscriptionNow' | 'machine' | 'kind'>): Promise<string | null> {
  if (loop.kind !== 'claude-code') return null;
  const settings = await ctx.store.getSubscriptions();
  if (!settings?.failover) return null;
  const current = loop.subscriptionNow?.id ?? MAIN_SUBSCRIPTION;
  const plan = planSubscriptions(settings).find((s) => s.id === current);
  if (!plan) return null;
  const usage = await ctx.store.getSubscriptionUsage();
  const now = ctx.now();
  const until = fullUntil(usage.find((u) => u.subscription === current), capOf(plan, settings), now);
  if (!until) return null;
  const to = bestSubscription(settings, usage, now, await setUpOnMachine(ctx, loop.machine));
  if (to && to !== current) return null;
  return `${plan.name} is at its cap until ${until.slice(0, 16).replace('T', ' ')} UTC. ${noRoomReason(settings, loop.machine)}`;
}

/** Where the manager would move a loop's session now, and whether it's stuck where it is. Null to leave it. */
export function placeLoop(
  loop: Pick<Loop, 'subscriptionNow' | 'resume' | 'paused' | 'kind'>,
  settings: SubscriptionsRecord,
  usage: readonly SubscriptionUsage[],
  now: Date,
  /** Whether the loop's PC is set up for a plan (setUpOn): a loop only moves to one it is. */
  has: (id: string) => boolean = () => true,
): { to: string; stuck: boolean } | null {
  if (loop.kind !== 'claude-code' || loop.paused) return null;
  const r = loop.resume;
  // One asked for already, or the manager moved it a moment ago: let that play out.
  if (r && (r.status === null || (r.auto && now.getTime() - Date.parse(r.at) < SETTLE_MS))) return null;
  const current = loop.subscriptionNow?.id ?? MAIN_SUBSCRIPTION;
  // Every plan at its cap: stay put rather than restart onto another that's full too.
  const to = bestSubscription(settings, usage, now, has);
  if (!to || to === current) return null;
  // At (or stopped at) its limit, a session can't go on: no need to wait for a quiet moment.
  const stuck = Boolean(fullUntil(usage.find((u) => u.subscription === current), 100, now));
  return { to, stuck };
}

// ---- Loops stopped at a limit: resumed by themselves once an account has room ----

/** What agentctl reports when an API error ends a request (its StopFailure hook), for the errors an account's limit, billing or sign-in gives. */
const LIMIT_STOP = /^Stopped by an API error \((rate_limit|billing_error|authentication_failed|oauth_org_not_allowed)\)/;

/** A stop this fresh is left alone: its session may still be ending the request. */
const LIMIT_SETTLE_MS = 2 * 60_000;
/** The wait after a try at resuming a loop: doubled with each try, up to the longest. */
const REVIVE_RETRY_MS = 15 * 60_000;
const REVIVE_RETRY_MAX_MS = 4 * 3_600_000;
/** A billing or sign-in stop with no reading to show it's over is tried anyway after this, then less and less often. */
const ACCOUNT_BLIND_MS = 2 * 3_600_000;

/** The loop marked stopped at a limit. Marked already, it keeps its tries. */
export function withLimit(loop: Loop, at: string, kind: LoopLimited['kind'] = 'limit', until: string | null = null, fresh = false): Loop {
  const old = loop.limited;
  return { ...loop, limited: { at, kind, until, tries: old?.tries ?? 0, triedAt: old?.triedAt ?? null, ...(fresh || old?.fresh ? { fresh: true } : {}) } };
}

/** A session's request died on its account's limit, billing or sign-in: its loop never scheduled another run, so it's marked to be resumed. */
export async function noteLimitStop(ctx: Ctx, agent: Agent, at: string): Promise<void> {
  const error = agent.state === 'failed' && !agent.parentId ? LIMIT_STOP.exec(agent.activity ?? '')?.[1] : undefined;
  if (!error) return;
  for (const loop of await ctx.store.listLoops(MAX_LOOPS)) {
    if (loop.agentId === agent.id) await ctx.store.putLoop({ ...withLimit(loop, at, error === 'rate_limit' ? 'limit' : 'account'), updatedAt: at });
  }
}

/** Where a loop stopped at a limit can go on now, or until when it can't (null: not known). */
export function roomFor(limited: LoopLimited, settings: SubscriptionsRecord | null, usage: readonly SubscriptionUsage[], now: Date, has: (id: string) => boolean = () => true): { to: string } | { until: string | null } {
  const s = settings ?? defaultSubscriptions();
  const full = (id: string) => {
    const plan = planSubscriptions(s).find((p) => p.id === id);
    // The caps are the automatic switch's: without it, only the limit itself stops a loop.
    return fullUntil(usage.find((u) => u.subscription === id), plan && settings?.failover ? capOf(plan, s) : 100, now);
  };
  const to = bestSubscription(s, usage, now, has);
  if (!to) {
    const ends = planSubscriptions(s).filter((p) => has(p.id)).map((p) => full(p.id)).filter((t): t is string => t !== null);
    return { until: ends.sort()[0] ?? null };
  }
  const until = full(to);
  if (until) return { until };
  if (limited.kind === 'account') {
    // No reset ends this one: a reading taken since shows the account answers again.
    const seen = usage.find((u) => u.subscription === to);
    const answers = Boolean(seen && seen.at > limited.at && (seen.fiveHour || seen.sevenDay));
    if (!answers && now.getTime() - Date.parse(limited.triedAt ?? limited.at) < ACCOUNT_BLIND_MS) return { until: null };
  }
  return { to };
}

/** Whether the manager may try a loop stopped at a limit now: not just stopped, none asked for already, and not tried a moment ago. */
function reviveDue(loop: Loop, limited: LoopLimited, now: Date): boolean {
  if (loop.resume && loop.resume.status === null) return false;
  if (now.getTime() - Date.parse(limited.at) < LIMIT_SETTLE_MS) return false;
  const wait = Math.min(REVIVE_RETRY_MAX_MS, REVIVE_RETRY_MS * 2 ** Math.max(0, (limited.tries ?? 0) - 1));
  return !limited.triedAt || now.getTime() - Date.parse(limited.triedAt) >= wait;
}

/**
 * Asks this PC to resume its loops stopped at a limit, once an account has room: one whose session
 * ended is reopened, one still open is restarted between requests, since it has no next run
 * scheduled. Whether any still waits.
 */
async function reviveLoops(ctx: Ctx, machine: string, loops: Loop[], settings: SubscriptionsRecord | null, usage: readonly SubscriptionUsage[], has: (id: string) => boolean): Promise<boolean> {
  const waiting = loops.filter((l) => l.limited && !l.paused && l.kind === 'claude-code');
  if (!waiting.length) return false;
  // Held for a shutdown: nothing starts there until it's over.
  if (await machineHold(ctx, machine)) return true;
  const now = ctx.now();
  const at = now.toISOString();
  for (const loop of waiting) {
    const limited = loop.limited!;
    const room = roomFor(limited, settings, usage, now, has);
    if ('until' in room) {
      if (room.until !== limited.until) await ctx.store.putLoop({ ...loop, limited: { ...limited, until: room.until } });
      continue;
    }
    if (!reviveDue(loop, limited, now)) continue;
    const agent = await ctx.store.getAgent(loop.agentId);
    const open = Boolean(agent && effectiveState(agent, now.getTime()) !== 'stopped');
    const resume: LoopResume = {
      at,
      by: 'manager',
      machine,
      agentId: loop.agentId,
      sentAt: null,
      status: null,
      reason: null,
      subscription: room.to,
      auto: true,
      ...(open || limited.fresh ? { restart: true } : {}),
      ...(limited.fresh ? { fresh: true } : {}),
    };
    await ctx.store.putLoop({ ...loop, resume, limited: { ...limited, until: null, tries: (limited.tries ?? 0) + 1, triedAt: at }, updatedAt: at });
  }
  return true;
}

/**
 * Asks this PC to restart the sessions of its loops that belong on another subscription, and to
 * resume those a limit stopped once there's room. Run before the PC's resume orders are made. Whether any loop still
 * waits for room.
 */
export async function placeLoops(ctx: Ctx, machine: string): Promise<boolean> {
  const settings = await ctx.store.getSubscriptions();
  const usage = await ctx.store.getSubscriptionUsage();
  const has = await setUpOnMachine(ctx, machine);
  // Never set up: every loop is on main, and there's nowhere to move one.
  if (settings) await moveLoops(ctx, machine, settings, usage, has);
  const loops = (await ctx.store.listLoops(MAX_LOOPS)).filter((l) => l.machine === machine);
  return reviveLoops(ctx, machine, loops, settings, usage, has);
}

async function moveLoops(ctx: Ctx, machine: string, settings: SubscriptionsRecord, usage: readonly SubscriptionUsage[], has: (id: string) => boolean): Promise<void> {
  const now = ctx.now();
  for (let loop of await ctx.store.listLoops(MAX_LOOPS)) {
    if (loop.machine !== machine) continue;
    // A move the manager asked for onto a plan this PC isn't set up for (asked before it checked)
    // would end the session for nothing: it's dropped, and the loop placed again below.
    const r = loop.resume;
    if (r?.auto && r.restart && r.status === null && r.subscription && !has(r.subscription)) {
      loop = { ...loop, resume: null, updatedAt: now.toISOString() };
      await ctx.store.putLoop(loop);
    }
    const move = placeLoop(loop, settings, usage, now, has);
    if (!move) continue;
    // Only a session still open: a stopped one opens on the right subscription when it's resumed.
    const agent = await ctx.store.getAgent(loop.agentId);
    if (!agent || agent.state === 'stopped') continue;
    const at = now.toISOString();
    const resume: LoopResume = { at, by: 'manager', machine, agentId: loop.agentId, sentAt: null, status: null, reason: null, restart: true, subscription: move.to, auto: true, ...(move.stuck ? { force: true } : {}) };
    // Leaving a plan at its cap: should the move come to nothing (its PC shut down, say), it's still resumed later.
    const current = loop.subscriptionNow?.id ?? MAIN_SUBSCRIPTION;
    const plan = planSubscriptions(settings).find((s) => s.id === current);
    const full = fullUntil(usage.find((u) => u.subscription === current), plan ? capOf(plan, settings) : 100, now);
    await ctx.store.putLoop({ ...(full ? withLimit(loop, at) : loop), resume, updatedAt: at });
  }
}

/**
 * For a reviewer's (or a chat answer's) job: the API key it runs on, or the plans its PC may run it
 * on, best first: those set up there and under their cap, as loops are placed. With automatic off,
 * or every plan at its cap, main: someone asked for it, so it's tried rather than refused.
 * An older agentctl doesn't name its PC, and runs on the PC's own sign-in.
 */
export async function reviewerRunsOn(ctx: Ctx, machine: string | null | undefined): Promise<{ apiKey: { id: string; name: string } | null; plans?: { id: string; name: string }[] }> {
  const settings = await subscriptionsOf(ctx);
  const key = reviewsKey(settings);
  if (key) return { apiKey: { id: key.id, name: key.name } };
  const name = machine?.trim();
  if (!name) return { apiKey: null };
  const named = (id: string) => ({ id, name: settings.subscriptions.find((s) => s.id === id)?.name ?? id });
  if (!settings.failover) return { apiKey: null, plans: [named(MAIN_SUBSCRIPTION)] };
  const has = await setUpOnMachine(ctx, name);
  const open = rankSubscriptions(settings, await ctx.store.getSubscriptionUsage(), ctx.now()).filter((r) => !r.fullUntil && has(r.id));
  return { apiKey: null, plans: open.length ? open.map((r) => named(r.id)) : [named(MAIN_SUBSCRIPTION)] };
}

// ---- Sign in from the Subscriptions tab (shared/src/subscriptions.ts) ----

/** Sign-ins kept, newest first: the latest of each account on each PC. */
const SIGN_INS_KEPT = 40;
/** An order the PC hasn't answered goes again after this. */
const SIGN_IN_RESEND_MS = 3 * 60_000;
/** Past this with no word from the PC, asking it has failed. */
const SIGN_IN_PICKUP_MS = 10 * 60_000;
/** Past this after its window opened with no token saved, the sign-in has failed. */
const SIGN_IN_WAIT_MS = 30 * 60_000;
/** PCs heard from this recently are on the Sign in menu. */
const SIGN_IN_MACHINES_SINCE_MS = 30 * 86_400_000;

/** Sign-ins that waited too long are failed. */
export function settleSignIns(requests: SignInRequest[], now: Date): { requests: SignInRequest[]; changed: boolean } {
  let changed = false;
  const t = now.getTime();
  const out = requests.map((r) => {
    let reason: string | null = null;
    if (r.status === 'asked' && t - Date.parse(r.askedAt) >= SIGN_IN_PICKUP_MS) {
      reason = r.sentAt
        ? `${r.machine} was handed it but never opened the sign-in: is agentctl there up to date, with messages on?`
        : `${r.machine} didn't pick it up within 10 minutes: is it on, with a session open so its heartbeat runs?`;
    } else if (r.status === 'opened' && t - Date.parse(r.at ?? r.askedAt) >= SIGN_IN_WAIT_MS) {
      reason = `The sign-in window on ${r.machine} saved no token within 30 minutes: it was closed, or is still waiting`;
    }
    if (!reason) return r;
    changed = true;
    return { ...r, status: 'failed' as const, reason, at: now.toISOString() };
  });
  return { requests: out, changed };
}

async function signInsNow(ctx: Ctx): Promise<SignInRequest[]> {
  const settled = settleSignIns(await ctx.store.getSignIns(), ctx.now());
  if (settled.changed) await ctx.store.putSignIns(settled.requests);
  return settled.requests;
}

/** The PCs heard from lately, each with whether it can open a sign-in now. */
async function signInMachines(ctx: Ctx): Promise<SignInMachine[]> {
  const now = ctx.now();
  const since = now.getTime() - SIGN_IN_MACHINES_SINCE_MS;
  const machines = (await ctx.store.listMachines()).filter((m) => m.kind === 'claude-code' && Date.parse(m.beatAt) >= since);
  const notMain = new Set(offMainMachines(machines));
  return machines
    .sort((a, b) => a.machine.localeCompare(b.machine))
    .map((m) => {
      const why = cantStart(m.machine, m, now);
      return { machine: m.machine, canSignIn: why === null, why, tokens: m.tokens ?? null, beatAt: m.beatAt, ...(notMain.has(m.machine) ? { offMain: true } : {}) };
    });
}

/** POST /api/v1/subscriptions/sign-in {"subscription","machine"}, as the owner: asks that PC to sign the account in. */
export const askSignIn: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const id = typeof raw.subscription === 'string' ? raw.subscription : '';
  const sub = (await subscriptionsOf(ctx)).subscriptions.find((s) => s.id === id);
  if (!sub) throw new HttpError(404, 'No such account: add it on the Subscriptions tab first');
  if (!canSignIn(sub)) throw new HttpError(400, sub.apiKey ? 'An API key comes from the Claude Console, not a sign-in: save it on each PC as its row shows' : "Main is each PC's own sign-in: nothing to save");
  const name = typeof raw.machine === 'string' ? raw.machine.trim() : '';
  const known = (await ctx.store.listMachines()).find((m) => m.kind === 'claude-code' && m.machine.toLowerCase() === name.toLowerCase());
  if (!name) throw new HttpError(400, 'Pick the PC to sign it in on');
  const why = cantStart(name, known, ctx.now());
  if (why) throw new HttpError(409, why);
  const at = ctx.now().toISOString();
  const request: SignInRequest = { id: randomUUID().slice(0, 12), subscription: sub.id, machine: known!.machine, by: owner.login, askedAt: at, sentAt: null, status: 'asked', reason: null, at: null };
  // The latest for this account on this PC replaces the one before.
  const others = (await ctx.store.getSignIns()).filter((r) => r.subscription !== sub.id || r.machine !== request.machine);
  await ctx.store.putSignIns([request, ...others].slice(0, SIGN_INS_KEPT));
  return ok({ signIn: request });
};

/** For a heartbeat: the sign-ins this PC was asked for (each sent again after a few minutes until it answers). */
export async function signInOrdersFor(ctx: Ctx, machine: string, test: boolean): Promise<SignInOrder[]> {
  const now = ctx.now();
  let { requests, changed } = settleSignIns(await ctx.store.getSignIns(), now);
  const due = (r: SignInRequest) => r.machine === machine && r.status === 'asked' && (!r.sentAt || now.getTime() - Date.parse(r.sentAt) >= SIGN_IN_RESEND_MS);
  if (!requests.some(due)) {
    if (changed && !test) await ctx.store.putSignIns(requests);
    return [];
  }
  const subs = new Map((await subscriptionsOf(ctx)).subscriptions.map((s) => [s.id, s]));
  const orders: SignInOrder[] = [];
  requests = requests.map((r) => {
    if (!due(r)) return r;
    const sub = subs.get(r.subscription);
    if (!sub || !canSignIn(sub)) return { ...r, status: 'failed' as const, reason: 'The account was removed from the list', at: now.toISOString() };
    orders.push({ id: r.id, subscription: sub.id, name: sub.name });
    return { ...r, sentAt: now.toISOString() };
  });
  if (test) return [];
  await ctx.store.putSignIns(requests);
  return orders;
}

/** POST /api/v1/subscriptions/sign-in-ack, with a machine key: the window opened, or the token was saved, or why not. */
export const signInAck: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const machine = typeof raw.machine === 'string' ? raw.machine : '';
  const status = raw.status === 'opened' || raw.status === 'saved' || raw.status === 'failed' ? raw.status : null;
  if (!id || !machine || !status) throw new HttpError(400, 'id, machine and status (opened, saved or failed) are required');
  const reason = status === 'failed' && typeof raw.reason === 'string' ? raw.reason.slice(0, 300) : null;
  const requests = await ctx.store.getSignIns();
  const request = requests.find((r) => r.id === id);
  if (!request || request.machine.toLowerCase() !== machine.toLowerCase()) throw new HttpError(404, 'No such sign-in on this PC');
  // The window's own word comes last: a late "opened" doesn't undo it.
  if (status === 'opened' && (request.status === 'saved' || request.status === 'failed')) return ok({ ok: true });
  const next: SignInRequest = { ...request, status, reason, at: ctx.now().toISOString() };
  await ctx.store.putSignIns(requests.map((r) => (r.id === id ? next : r)));
  // Saved: ping it there at once, so its row shows its use and when its week resets.
  if (status === 'saved') await queuePing(ctx, request.subscription, request.machine, 'manager');
  return ok({ ok: true });
};

// ---- Pinging an account for its limits (shared/src/subscriptions.ts) ----

/** Pings kept, newest first. */
const PINGS_KEPT = 40;
/** Readings older than this, and no ping since, and the account is pinged again. */
const PING_STALE_MS = 6 * 3_600_000;
/** The same while loops wait for room: a limit can lift before its reset (a renewed plan, more bought). */
const PING_WAITING_MS = 15 * 60_000;
/** An order the PC hasn't answered goes again after this. */
const PING_RESEND_MS = 3 * 60_000;
/** Past this with no answer, the ping has failed. */
const PING_WAIT_MS = 10 * 60_000;

/**
 * Whether what's known of an account may be wrong, so it's pinged without waiting for its reading
 * to age: this PC signed in to another account since (main is whatever it's signed in to), or a
 * request stopped at a limit that no reading explains, which holds loops off the account.
 */
function pingAtOnce(sub: string, seen: SubscriptionUsage | undefined, pings: readonly PingRequest[], m: MachineRecord | undefined, now: Date): boolean {
  const asked = pings.filter((p) => p.subscription === sub).map((p) => p.askedAt).sort().at(-1) ?? '';
  const switched = sub === MAIN_SUBSCRIPTION ? m?.signInAt : undefined;
  if (switched && (!seen || seen.at < switched) && asked < switched) return true;
  const hit = seen?.hitLimitAt;
  if (!seen || !hit || !fullUntil(seen, 101, now) || fullUntil({ ...seen, hitLimitAt: null }, 100, now)) return false;
  return asked < hit && (!asked || now.getTime() - Date.parse(asked) >= PING_RESEND_MS);
}

/** Pings that waited too long are failed. */
function settlePings(pings: PingRequest[], now: Date): { pings: PingRequest[]; changed: boolean } {
  let changed = false;
  const out = pings.map((p) => {
    if (p.status !== 'asked' || now.getTime() - Date.parse(p.askedAt) < PING_WAIT_MS) return p;
    changed = true;
    const reason = p.sentAt ? `${p.machine} was handed it but never answered: is agentctl there up to date?` : `${p.machine} didn't pick it up within 10 minutes: is it on, with a session open?`;
    return { ...p, status: 'failed' as const, reason, at: now.toISOString() };
  });
  return { pings: out, changed };
}

/** The latest ping of each account, newest first. */
function latestPings(pings: PingRequest[]): PingRequest[] {
  const seen = new Set<string>();
  return [...pings]
    .sort((a, b) => b.askedAt.localeCompare(a.askedAt))
    .filter((p) => (seen.has(p.subscription) ? false : (seen.add(p.subscription), true)));
}

/** Whether this PC can ping the account now: on, with messages on, and its token saved there (main is its own sign-in). */
function canPing(subscription: string, m: MachineRecord | undefined, now: Date, notMain: ReadonlySet<string> = new Set()): boolean {
  if (!m || cantStart(m.machine, m, now)) return false;
  // A PC signed in to another account would check that one.
  if (subscription === MAIN_SUBSCRIPTION) return !notMain.has(m.machine.toLowerCase());
  const variable = subscriptionVar(subscription);
  return Boolean(variable && m.tokens?.includes(variable));
}

/** Asks this PC to ping the account, replacing a ping of it still waiting. */
async function queuePing(ctx: Ctx, subscription: string, machine: string, by: string): Promise<PingRequest> {
  const at = ctx.now().toISOString();
  const ping: PingRequest = { id: randomUUID().slice(0, 12), subscription, machine, by, askedAt: at, sentAt: null, status: 'asked', reason: null, at: null };
  const others = (await ctx.store.getPings()).filter((p) => p.subscription !== subscription || p.status !== 'asked');
  await ctx.store.putPings([ping, ...others].slice(0, PINGS_KEPT));
  return ping;
}

/** POST /api/v1/subscriptions/ping {"subscription"}, as the owner: Check now. A PC that has the account's token pings it. */
export const askPing: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const id = typeof raw.subscription === 'string' ? raw.subscription : '';
  const sub = planSubscriptions(await subscriptionsOf(ctx)).find((s) => s.id === id);
  if (!sub) throw new HttpError(404, 'No such Claude plan: add it on the Subscriptions tab first');
  const now = ctx.now();
  const notMain = await offMain(ctx);
  const machine = (await ctx.store.listMachines())
    .filter((m) => m.kind === 'claude-code' && canPing(sub.id, m, now, notMain))
    .sort((a, b) => b.beatAt.localeCompare(a.beatAt))[0];
  if (!machine) throw new HttpError(409, `No PC can check ${sub.name} now: it needs one that's on, with messages on and the account signed in there`);
  return ok({ ping: await queuePing(ctx, sub.id, machine.machine, owner.login) });
};

/**
 * For a heartbeat: the accounts this PC should ping. Besides those asked for, the manager asks for
 * a plan by itself when it has no reading from the last few hours and no ping since, of a PC that
 * can; and at once when what it knows may be wrong (pingAtOnce).
 */
export async function pingOrdersFor(ctx: Ctx, machine: string, test: boolean, loopsWaiting = false): Promise<PingOrder[]> {
  if (test) return [];
  const now = ctx.now();
  let { pings, changed } = settlePings(await ctx.store.getPings(), now);
  const settings = await ctx.store.getSubscriptions();
  const m = (await ctx.store.listMachines()).find((x) => x.machine === machine && x.kind === 'claude-code');
  if (settings) {
    const usage = await ctx.store.getSubscriptionUsage();
    const recent = (t: string) => now.getTime() - Date.parse(t) < (loopsWaiting ? PING_WAITING_MS : PING_STALE_MS);
    const notMain = await offMain(ctx);
    for (const sub of planSubscriptions(settings)) {
      if (!canPing(sub.id, m, now, notMain)) continue;
      const seen = usage.find((u) => u.subscription === sub.id);
      if (!pingAtOnce(sub.id, seen, pings, m, now)) {
        if (seen && recent(seen.at)) continue;
        if (pings.some((p) => p.subscription === sub.id && recent(p.askedAt))) continue;
      }
      pings = [{ id: randomUUID().slice(0, 12), subscription: sub.id, machine, by: 'manager', askedAt: now.toISOString(), sentAt: null, status: 'asked', reason: null, at: null }, ...pings];
      changed = true;
    }
  }
  const due = (p: PingRequest) => p.machine === machine && p.status === 'asked' && (!p.sentAt || now.getTime() - Date.parse(p.sentAt) >= PING_RESEND_MS);
  const orders = pings.filter(due).map((p) => ({ id: p.id, subscription: p.subscription }));
  if (orders.length) {
    pings = pings.map((p) => (due(p) ? { ...p, sentAt: now.toISOString() } : p));
    changed = true;
  }
  if (changed) await ctx.store.putPings(pings.slice(0, PINGS_KEPT));
  return orders;
}

/** POST /api/v1/subscriptions/ping-result, with a machine key: the limits a ping found, kept as a reading; or why it failed. */
export const pingResult: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = (readJson(req, 8192) ?? {}) as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const machine = typeof raw.machine === 'string' ? raw.machine : '';
  if (!id || !machine) throw new HttpError(400, 'id and machine are required');
  const pings = await ctx.store.getPings();
  const ping = pings.find((p) => p.id === id);
  if (!ping || ping.machine.toLowerCase() !== machine.toLowerCase()) throw new HttpError(404, 'No such ping on this PC');
  const at = ctx.now().toISOString();
  let reason = typeof raw.failed === 'string' && raw.failed ? raw.failed.slice(0, 300) : null;
  if (!reason) {
    const report = checkUsageReport({ subscription: ping.subscription, agentId: `${ping.machine}/ping`, at, fiveHour: raw.fiveHour, sevenDay: raw.sevenDay });
    if (!report || !(report.fiveHour || report.sevenDay)) reason = 'Claude Code answered, but gave no limits';
    else if (!(await recordSubscriptionUsage(ctx, ping.machine, [report])))
      reason = `${ping.machine} is signed in to another account than the other PCs: its reading isn't main's`;
  }
  const next: PingRequest = { ...ping, status: reason ? 'failed' : 'done', reason, at };
  await ctx.store.putPings(pings.map((p) => (p.id === id ? next : p)));
  return ok({ ok: true });
};

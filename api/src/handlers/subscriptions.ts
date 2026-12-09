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
  checkSubscriptionsInput,
  checkUsageReport,
  defaultSubscriptions,
  fullUntil,
  mergeSubscriptionUsage,
  pickSubscription,
  planSubscriptions,
  recentHistory,
  reviewsKey,
  MAIN_SUBSCRIPTION,
  type Loop,
  type LoopResume,
  type SignInMachine,
  type SignInOrder,
  type SignInRequest,
  type SubscriptionsRecord,
  type SubscriptionsResponse,
  type SubscriptionUsage,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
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
  const reviewsOn = checked.value.reviewsOn !== undefined ? checked.value.reviewsOn : ((await subscriptionsOf(ctx)).reviewsOn ?? null);
  const record: SubscriptionsRecord = { ...checked.value, reviewsOn: reviewsKey({ subscriptions, reviewsOn })?.id ?? null, updatedAt: ctx.now().toISOString(), updatedBy: owner.login };
  await ctx.store.putSubscriptions(record);
  return ok({ settings: record });
};

/** Keeps what a PC's heartbeat saw of its subscriptions' limits: the newest of each, and how far each rose hour by hour. */
export async function recordSubscriptionUsage(ctx: Ctx, machine: string, raw: unknown): Promise<void> {
  if (!Array.isArray(raw) || raw.length === 0) return;
  const now = ctx.now().getTime();
  const reports: SubscriptionUsage[] = [];
  for (const item of raw.slice(0, 50)) {
    const r = checkUsageReport(item);
    // A clock far ahead would pin the newest forever.
    if (r && Date.parse(r.at) <= now + 5 * 60_000) reports.push({ ...r, machine });
  }
  if (!reports.length) return;
  const current = await ctx.store.getSubscriptionUsage();
  const next = mergeSubscriptionUsage(current, reports);
  if (JSON.stringify(next) !== JSON.stringify(current)) await ctx.store.putSubscriptionUsage(next);
  const history = await ctx.store.getSubscriptionHistory();
  const nextHistory = addToHistory(history, reports, ctx.now());
  if (JSON.stringify(nextHistory) !== JSON.stringify(history)) await ctx.store.putSubscriptionHistory(nextHistory);
}

/** The plan loops should run on now: with automatic on, the best (rankSubscriptions); off, or with none under its cap, main. */
export function bestSubscription(settings: SubscriptionsRecord, usage: readonly SubscriptionUsage[], now: Date): string | null {
  if (!settings.failover || planSubscriptions(settings).length < 2) return MAIN_SUBSCRIPTION;
  return pickSubscription(settings, usage, now);
}

/** The subscription a loop's session should open on now (bestSubscription; main when every plan is at its cap). */
export async function subscriptionFor(ctx: Ctx): Promise<string> {
  return bestSubscription(await subscriptionsOf(ctx), await ctx.store.getSubscriptionUsage(), ctx.now()) ?? MAIN_SUBSCRIPTION;
}

/** Where the manager would move a loop's session now, and whether it's stuck where it is. Null to leave it. */
export function placeLoop(
  loop: Pick<Loop, 'subscriptionNow' | 'resume' | 'paused' | 'kind'>,
  settings: SubscriptionsRecord,
  usage: readonly SubscriptionUsage[],
  now: Date,
): { to: string; stuck: boolean } | null {
  if (loop.kind !== 'claude-code' || loop.paused) return null;
  const r = loop.resume;
  // One asked for already, or the manager moved it a moment ago: let that play out.
  if (r && (r.status === null || (r.auto && now.getTime() - Date.parse(r.at) < SETTLE_MS))) return null;
  const current = loop.subscriptionNow?.id ?? MAIN_SUBSCRIPTION;
  // Every plan at its cap: stay put rather than restart onto another that's full too.
  const to = bestSubscription(settings, usage, now);
  if (!to || to === current) return null;
  // At (or stopped at) its limit, a session can't go on: no need to wait for a quiet moment.
  const stuck = Boolean(fullUntil(usage.find((u) => u.subscription === current), 100, now));
  return { to, stuck };
}

/** Asks this PC to restart the sessions of its loops that belong on another subscription. Run before the PC's resume orders are made. */
export async function placeLoops(ctx: Ctx, machine: string): Promise<void> {
  // Never set up: every loop is on main.
  const settings = await ctx.store.getSubscriptions();
  if (!settings) return;
  const usage = await ctx.store.getSubscriptionUsage();
  const now = ctx.now();
  for (const loop of await ctx.store.listLoops(MAX_LOOPS)) {
    if (loop.machine !== machine) continue;
    const move = placeLoop(loop, settings, usage, now);
    if (!move) continue;
    // Only a session still open: a stopped one opens on the right subscription when it's resumed.
    const agent = await ctx.store.getAgent(loop.agentId);
    if (!agent || agent.state === 'stopped') continue;
    const at = now.toISOString();
    const resume: LoopResume = { at, by: 'manager', machine, agentId: loop.agentId, sentAt: null, status: null, reason: null, restart: true, subscription: move.to, auto: true, ...(move.stuck ? { force: true } : {}) };
    await ctx.store.putLoop({ ...loop, resume, updatedAt: at });
  }
}

/** For a reviewer's job: the API key it runs on, or null for its PC's own sign-in. */
export async function reviewsKeyFor(ctx: Ctx): Promise<{ id: string; name: string } | null> {
  const key = reviewsKey(await subscriptionsOf(ctx));
  return key ? { id: key.id, name: key.name } : null;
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
  return (await ctx.store.listMachines())
    .filter((m) => m.kind === 'claude-code' && Date.parse(m.beatAt) >= since)
    .sort((a, b) => a.machine.localeCompare(b.machine))
    .map((m) => {
      const why = cantStart(m.machine, m, now);
      return { machine: m.machine, canSignIn: why === null, why, tokens: m.tokens ?? null, beatAt: m.beatAt };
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
  return ok({ ok: true });
};

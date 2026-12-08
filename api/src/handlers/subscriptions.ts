// The owner's Claude subscriptions (shared/src/subscriptions.ts): the list, each loop's home and the
// failover settings the Subscriptions tab edits, what PCs' heartbeats report of each one's limits,
// and placing loops: the manager keeps each loop's session on the subscription it should be on (its
// home, or with failover on the first with room from there down the list), asking its PC to
// restart the session there at a quiet moment between runs. The manager never sees a token.
//
// A session the manager didn't open (or opened before subscriptions) runs on main, the PC's own sign-in.

import {
  addToHistory,
  checkSubscriptionsInput,
  checkUsageReport,
  defaultSubscriptions,
  fullUntil,
  homeSubscription,
  mergeSubscriptionUsage,
  pickSubscription,
  planSubscriptions,
  recentHistory,
  reviewsKey,
  MAIN_SUBSCRIPTION,
  type Loop,
  type LoopResume,
  type SubscriptionsRecord,
  type SubscriptionsResponse,
  type SubscriptionUsage,
} from '@agent-manager-delux/shared';
import { requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';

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

/**
 * The subscription a loop's session should open on now: with failover on, the first with room
 * from its home down the list; else (or when all are full) its home.
 */
export async function subscriptionFor(ctx: Ctx, loop: Pick<Loop, 'subscription'>): Promise<string> {
  const settings = await subscriptionsOf(ctx);
  const home = homeSubscription(loop.subscription, settings);
  if (!settings.failover || planSubscriptions(settings).length < 2) return home;
  return pickSubscription(home, settings, await ctx.store.getSubscriptionUsage(), ctx.now()) ?? home;
}

/** Where the manager would move a loop's session now, and whether it's stuck where it is. Null to leave it. */
export function placeLoop(
  loop: Pick<Loop, 'subscription' | 'subscriptionNow' | 'resume' | 'paused' | 'kind'>,
  settings: SubscriptionsRecord,
  usage: readonly SubscriptionUsage[],
  now: Date,
): { to: string; stuck: boolean } | null {
  if (loop.kind !== 'claude-code' || loop.paused) return null;
  const r = loop.resume;
  // One asked for already, or the manager moved it a moment ago: let that play out.
  if (r && (r.status === null || (r.auto && now.getTime() - Date.parse(r.at) < SETTLE_MS))) return null;
  const home = homeSubscription(loop.subscription, settings);
  const current = loop.subscriptionNow?.id ?? MAIN_SUBSCRIPTION;
  const to = settings.failover && planSubscriptions(settings).length > 1 ? pickSubscription(home, settings, usage, now) : home;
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

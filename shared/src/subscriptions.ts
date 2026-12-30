// Claude subscriptions the owner's loops run on. "main" is the account each PC is signed in to
// (Claude Code's own /login). Each other one is a long-lived token the owner made with
// `claude setup-token` and saved on each PC in a Windows user variable, CLAUDE_SUB_<ID>: the
// manager keeps only names, never a token. A loop has a home subscription (Loop.subscription,
// picked on the Subscriptions tab); with failover on, a loop whose subscription is full moves down
// the list to the first with room, and back home once home has room again.
// An account can also be an API key, saved the same way: loops never run on one, but the manager's
// own headless jobs (loop and task reviews) can, so they draw on the monthly API credits that come
// with the plan (they don't cover interactive Claude Code) instead of the plan's limits.

export const MAIN_SUBSCRIPTION = 'main';

/** A subscription's id: lowercase letters, digits and dashes, starting with a letter. */
export const SUBSCRIPTION_ID = /^[a-z][a-z0-9-]{0,29}$/;

/** At most this many subscriptions. */
export const MAX_SUBSCRIPTIONS = 8;

export interface Subscription {
  id: string;
  /** The owner's name for it, such as "Second Ultra". */
  name: string;
  /** A Claude Console API key, not a Claude plan: loops never run on it. */
  apiKey?: boolean;
  /** Its cap: loops leave it at this percent of its 5-hour or weekly limit, 50 to 100. Missing: the record's switchAt. */
  maxPercent?: number;
}

export const SUBSCRIPTION_PRIORITIES = ['soonest-reset', 'least-used'] as const;
/** Which plan loops use first: the one whose weekly limit resets soonest (its rest is lost then), or the one with the least of its week used. */
export type SubscriptionPriority = (typeof SUBSCRIPTION_PRIORITIES)[number];

/** The owner's subscriptions and how loops move between them. */
export interface SubscriptionsRecord {
  /** Plans, then API keys. Among plans that rank the same (rankSubscriptions), the earlier goes first. Always holds main. */
  subscriptions: Subscription[];
  /** Automatic: loops run on the best plan now (rankSubscriptions), moving as its use changes. Off: every loop runs on main. */
  failover: boolean;
  /** The cap of a plan without its own maxPercent, 50 to 100. */
  switchAt: number;
  /** Which plan loops use first (rankSubscriptions). Missing: soonest-reset. */
  priority?: SubscriptionPriority;
  /** The API key loop and task reviews run on; null (or missing, in records from before) for each PC's own sign-in. */
  reviewsOn?: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** One of a subscription's limit windows, as Claude Code's status line gives it. */
export interface SubscriptionWindow {
  /** 0 to 100. */
  usedPercent: number;
  /** When the window resets (ISO time). */
  resetsAt: string;
}

/** What a PC last saw of a subscription's limits, from one of its sessions. */
export interface SubscriptionUsageReport {
  subscription: string;
  /** The session it was seen in. */
  agentId: string;
  /** When it was seen (ISO time). */
  at: string;
  fiveHour?: SubscriptionWindow | null;
  sevenDay?: SubscriptionWindow | null;
  /** When a request on it last stopped at a usage limit. */
  hitLimitAt?: string | null;
}

/** The latest seen of a subscription's limits, from any PC. */
export interface SubscriptionUsage extends SubscriptionUsageReport {
  machine: string;
}

/** One hour of a subscription's use, as Claude Code's status line showed its limits rising. */
export interface SubscriptionHour {
  /** The hour's start, on the hour (ISO). */
  hour: string;
  /** Percentage points of the 5-hour and of the weekly limit used in the hour: each rise seen, counted once. */
  fiveHourUsed: number;
  sevenDayUsed: number;
  /** Where each window stood at the hour's last reading (percent), or null with none in the hour. */
  fiveHour: number | null;
  sevenDay: number | null;
}

/** A subscription's use hour by hour, and where the next rise counts from. */
export interface SubscriptionHistory {
  subscription: string;
  /** The first reading: the hours before it have no data. */
  since: string;
  /** The highest reading so far in each current window, with when that window resets. */
  fiveHour: SubscriptionWindow | null;
  sevenDay: SubscriptionWindow | null;
  /** Oldest first: the hours with a reading, over the last HISTORY_HOURS. */
  hours: SubscriptionHour[];
}

/** Hours of history kept. */
export const HISTORY_HOURS = 8 * 24;

/** GET /api/v1/subscriptions, as the owner. */
export interface SubscriptionsResponse {
  now: string;
  settings: SubscriptionsRecord;
  usage: SubscriptionUsage[];
  /** Each subscription's hours over the last day (the hours with a reading). */
  history: SubscriptionHistory[];
  /** The latest sign-in asked for of each account on each PC, newest first. Missing from an older API. */
  signIns?: SignInRequest[];
  /** The PCs a sign-in can be asked of, and why not when one can't. Missing from an older API. */
  machines?: SignInMachine[];
  /** The latest ping of each account, newest first. Missing from an older API. */
  pings?: PingRequest[];
}

// ---- Pinging an account for its limits ----
// A plan with no reading from the status line (just set up, or nothing runs on it in a terminal)
// is pinged: a PC that has its token runs Claude Code once with a one-word prompt and no tools or
// system prompt (a few hundred tokens on Haiku), and sends back the use and reset times Claude
// Code reports for its 5-hour and weekly limits. Right after a sign-in, when its readings are
// missing or old, and when the owner presses Check now.

/** One ping asked of a PC. */
export interface PingRequest {
  id: string;
  subscription: string;
  machine: string;
  /** The owner's login, or "manager" for one it asked by itself. */
  by: string;
  askedAt: string;
  sentAt: string | null;
  status: 'asked' | 'done' | 'failed';
  reason: string | null;
  at: string | null;
}

/** In a heartbeat's answer: an account this PC should ping. */
export interface PingOrder {
  id: string;
  subscription: string;
}

/** POST /api/v1/subscriptions/ping-result, with a machine key: what a ping found, or why it failed. */
export interface PingResultInput {
  id: string;
  machine: string;
  fiveHour?: SubscriptionWindow | null;
  sevenDay?: SubscriptionWindow | null;
  /** Why it failed, in one line; missing when it worked. */
  failed?: string;
}

// ---- Signing an account in from the Subscriptions tab ----
// The owner presses Sign in on an account's row and picks a PC. That PC's heartbeat gets the
// order and opens a window running Claude Code's own sign-in (`claude setup-token`), which opens
// Claude's page in the browser there. When it ends, the window reads the token off its own screen,
// saves it in the account's user variable on that PC and says how it went. The token never leaves
// the PC: the manager only hears "saved" or why not.

export const SIGN_IN_STATUSES = ['asked', 'opened', 'saved', 'failed'] as const;
/** asked: waiting for the PC; opened: its window is up, waiting for the person to sign in; saved: the token is in its user variable there. */
export type SignInStatus = (typeof SIGN_IN_STATUSES)[number];

/** One sign-in the owner asked a PC for. */
export interface SignInRequest {
  id: string;
  subscription: string;
  machine: string;
  /** Who asked. */
  by: string;
  askedAt: string;
  /** When a heartbeat last handed it to the PC; null before that. */
  sentAt: string | null;
  status: SignInStatus;
  /** Why it failed, in one line. */
  reason: string | null;
  /** When the status last changed after askedAt. */
  at: string | null;
}

/** A PC on the Subscriptions tab: which accounts are saved on it, and whether it can sign one in now. */
export interface SignInMachine {
  machine: string;
  canSignIn: boolean;
  /** Why it can't now; null when it can. */
  why: string | null;
  /** The accounts' user variables saved on it (subscriptionVar), as of its last heartbeat; null when its agentctl doesn't say. */
  tokens?: string[] | null;
  /** Its last heartbeat. */
  beatAt?: string;
  /** Its own sign-in is another account than most PCs' (offMainMachines): its sessions on main aren't on main, and don't count for it. */
  offMain?: boolean;
}

/** POST /api/v1/subscriptions/sign-in, as the owner. */
export interface SignInInput {
  subscription: string;
  machine: string;
}

/** In a heartbeat's answer: a sign-in this PC should open a window for. */
export interface SignInOrder {
  id: string;
  subscription: string;
  /** The account's name, for the window. */
  name: string;
}

/** POST /api/v1/subscriptions/sign-in-ack, with a machine key: how a sign-in went. */
export interface SignInAckInput {
  id: string;
  machine: string;
  status: 'opened' | 'saved' | 'failed';
  reason?: string;
}

/** The accounts a sign-in can be asked for: Claude plans other than main (API keys are pasted from the Console). */
export function canSignIn(sub: Pick<Subscription, 'id' | 'apiKey'>): boolean {
  return sub.id !== MAIN_SUBSCRIPTION && !sub.apiKey && subscriptionVar(sub.id) !== null;
}

/** POST /api/v1/subscriptions, as the owner: the whole list and settings. */
export interface SubscriptionsInput {
  subscriptions: Subscription[];
  failover: boolean;
  switchAt: number;
  /** Left out: as before. */
  reviewsOn?: string | null;
  /** Left out: as before. */
  priority?: SubscriptionPriority;
}

export function defaultSubscriptions(): SubscriptionsRecord {
  return { subscriptions: [{ id: MAIN_SUBSCRIPTION, name: 'Main account' }], failover: true, switchAt: 95, reviewsOn: null, updatedAt: null, updatedBy: null };
}

/** The accounts loops can run on: the Claude plans, not the API keys. */
export function planSubscriptions(settings: Pick<SubscriptionsRecord, 'subscriptions'>): Subscription[] {
  return settings.subscriptions.filter((s) => !s.apiKey);
}

/** The API key reviews run on, or null for each PC's own sign-in (also when that key is gone from the list). */
export function reviewsKey(settings: Pick<SubscriptionsRecord, 'subscriptions' | 'reviewsOn'> | null): Subscription | null {
  if (!settings?.reviewsOn) return null;
  return settings.subscriptions.find((s) => s.id === settings.reviewsOn && s.apiKey) ?? null;
}

/** The Windows user variable a subscription's token is saved in on each PC; null for main, which uses the PC's own sign-in. */
export function subscriptionVar(id: string): string | null {
  if (id === MAIN_SUBSCRIPTION || !SUBSCRIPTION_ID.test(id)) return null;
  return `CLAUDE_SUB_${id.toUpperCase().replace(/-/g, '_')}`;
}

/** An id for a new subscription named this, not one of `taken`. */
export function subscriptionIdFor(name: string, taken: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+|-+$/g, '')
      .slice(0, 24) || 'sub';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** The input as a record, or why not. */
export function checkSubscriptionsInput(raw: unknown): { ok: true; value: SubscriptionsInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Give subscriptions, failover and switchAt' };
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.subscriptions) || r.subscriptions.length === 0) return { ok: false, error: 'subscriptions must be a list' };
  if (r.subscriptions.length > MAX_SUBSCRIPTIONS) return { ok: false, error: `At most ${MAX_SUBSCRIPTIONS} subscriptions` };
  const list: Subscription[] = [];
  for (const s of r.subscriptions as unknown[]) {
    const item = (s ?? {}) as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id : '';
    const name = typeof item.name === 'string' ? item.name.replace(/\s+/g, ' ').trim() : '';
    if (!SUBSCRIPTION_ID.test(id)) return { ok: false, error: `"${id}" isn't a subscription id: lowercase letters, digits and dashes, starting with a letter` };
    if (!name || name.length > 40) return { ok: false, error: `Give ${id} a name of up to 40 characters` };
    if (list.some((x) => x.id === id)) return { ok: false, error: `${id} is in the list twice` };
    if (item.apiKey !== undefined && typeof item.apiKey !== 'boolean') return { ok: false, error: `apiKey of ${id} must be true or false` };
    if (item.apiKey && id === MAIN_SUBSCRIPTION) return { ok: false, error: "main is each PC's own sign-in, not an API key" };
    const max = item.maxPercent;
    if (max !== undefined && max !== null && (typeof max !== 'number' || !Number.isInteger(max) || max < 50 || max > 100)) return { ok: false, error: `The cap of ${id} must be a whole percent from 50 to 100` };
    if (item.apiKey) list.push({ id, name, apiKey: true });
    else list.push(typeof max === 'number' ? { id, name, maxPercent: max } : { id, name });
  }
  const main = list.find((s) => s.id === MAIN_SUBSCRIPTION);
  if (!main) return { ok: false, error: 'The list must keep main: the account each PC is signed in to' };
  if (typeof r.failover !== 'boolean') return { ok: false, error: 'failover must be true or false' };
  if (typeof r.switchAt !== 'number' || !Number.isInteger(r.switchAt) || r.switchAt < 50 || r.switchAt > 100) return { ok: false, error: 'switchAt must be a whole percent from 50 to 100' };
  const value: SubscriptionsInput = { subscriptions: list, failover: r.failover, switchAt: r.switchAt };
  if (r.priority !== undefined) {
    if (!(SUBSCRIPTION_PRIORITIES as readonly unknown[]).includes(r.priority)) return { ok: false, error: `priority must be one of ${SUBSCRIPTION_PRIORITIES.join(', ')}` };
    value.priority = r.priority as SubscriptionPriority;
  }
  if (r.reviewsOn !== undefined) {
    if (r.reviewsOn !== null && (typeof r.reviewsOn !== 'string' || !list.some((s) => s.id === r.reviewsOn && s.apiKey))) {
      return { ok: false, error: 'reviewsOn must name an API key in the list, or be null' };
    }
    value.reviewsOn = r.reviewsOn as string | null;
  }
  return { ok: true, value };
}

/** How long a usage-limit stop counts as full when no window says when it resets. */
const HIT_LIMIT_MS = 30 * 60_000;

/**
 * Until when a subscription is full, or null when it has room: a window at or past switchAt that
 * hasn't reset yet, or a request that stopped at a usage limit with no reading since (until the
 * 5-hour window resets, or for half an hour when that isn't known). With nothing seen of it, it has room.
 */
export function fullUntil(usage: SubscriptionUsageReport | null | undefined, switchAt: number, now: Date): string | null {
  if (!usage) return null;
  const t = now.getTime();
  const ends: number[] = [];
  for (const w of [usage.fiveHour, usage.sevenDay]) {
    if (!w) continue;
    const reset = Date.parse(w.resetsAt);
    if (reset > t && w.usedPercent >= switchAt) ends.push(reset);
  }
  if (usage.hitLimitAt) {
    const hit = Date.parse(usage.hitLimitAt);
    // A reading taken after the stop says how full it really is: the windows above decide.
    const readSince = Date.parse(usage.at) > hit && Boolean(usage.fiveHour || usage.sevenDay);
    if (!readSince) {
      // A full week shows in its window above; a stop that no window explains lasts until the
      // 5-hour window resets, never the weekly one (a transient 429 would hold a plan for days).
      const fiveHourReset = usage.fiveHour ? Date.parse(usage.fiveHour.resetsAt) : NaN;
      const until = fiveHourReset > hit ? fiveHourReset : hit + HIT_LIMIT_MS;
      if (until > t) ends.push(until);
    }
  }
  return ends.length ? new Date(Math.max(...ends)).toISOString() : null;
}

const WEEK_MS = 7 * 86_400_000;

/** An account's cap: the percent of a limit at which loops leave it. */
export function capOf(sub: Pick<Subscription, 'maxPercent'>, settings: Pick<SubscriptionsRecord, 'switchAt'>): number {
  return sub.maxPercent ?? settings.switchAt;
}

/** The first time after now that a weekly reset at `iso` comes round (ms): one already past rolls on a week at a time. */
export function rollWeekly(iso: string | null | undefined, now: Date): number | null {
  let t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return null;
  const n = now.getTime();
  if (t <= n) t += Math.ceil((n - t + 1) / WEEK_MS) * WEEK_MS;
  return t;
}

/** When an account's weekly limit next resets (ms), from its latest reading. Null when never seen. */
export function nextWeeklyReset(usage: SubscriptionUsageReport | null | undefined, now: Date): number | null {
  return rollWeekly(usage?.sevenDay?.resetsAt, now);
}

/** How much of its weekly limit an account has used (percent): 0 once the window seen has reset; null when never seen. */
export function weeklyUsed(usage: SubscriptionUsageReport | null | undefined, now: Date): number | null {
  const w = usage?.sevenDay;
  if (!w) return null;
  return Date.parse(w.resetsAt) > now.getTime() ? w.usedPercent : 0;
}

/** One plan as the manager ranks it for loops. */
export interface RankedSubscription {
  id: string;
  /** Its cap (percent). */
  cap: number;
  /** Until when it's at its cap; null when it has room. */
  fullUntil: string | null;
  /** When its weekly limit next resets (ISO); null when never seen. */
  weeklyResetsAt: string | null;
  /** Percent of its week used; null when never seen. */
  weeklyUsed: number | null;
}

/**
 * The plans in the order loops should use them, best first. Those under their cap come first. Among
 * them, by the owner's priority: soonest-reset puts first the one whose weekly limit resets soonest,
 * since what's left of it is lost then, then the one with less of its week used; least-used the
 * other way round. Then the list's order. A plan never seen counts as resetting last (a week starts
 * at its first use) and as unused. Plans at their cap follow, the first to free up first.
 */
export function rankSubscriptions(settings: Pick<SubscriptionsRecord, 'subscriptions' | 'switchAt' | 'priority'>, usage: readonly SubscriptionUsageReport[], now: Date): RankedSubscription[] {
  const byId = new Map(usage.map((u) => [u.subscription, u]));
  const ranked = planSubscriptions(settings).map((s, order) => {
    const u = byId.get(s.id);
    const cap = capOf(s, settings);
    const reset = nextWeeklyReset(u, now);
    return { order, item: { id: s.id, cap, fullUntil: fullUntil(u, cap, now), weeklyResetsAt: reset === null ? null : new Date(reset).toISOString(), weeklyUsed: weeklyUsed(u, now) } };
  });
  const last = Number.MAX_SAFE_INTEGER;
  ranked.sort((a, b) => {
    const fa = a.item.fullUntil ? Date.parse(a.item.fullUntil) : 0;
    const fb = b.item.fullUntil ? Date.parse(b.item.fullUntil) : 0;
    if (Boolean(fa) !== Boolean(fb)) return fa ? 1 : -1;
    if (fa && fb && fa !== fb) return fa - fb;
    const byReset = (a.item.weeklyResetsAt ? Date.parse(a.item.weeklyResetsAt) : last) - (b.item.weeklyResetsAt ? Date.parse(b.item.weeklyResetsAt) : last);
    const byUse = (a.item.weeklyUsed ?? 0) - (b.item.weeklyUsed ?? 0);
    const [first, second] = settings.priority === 'least-used' ? [byUse, byReset] : [byReset, byUse];
    return first || second || a.order - b.order;
  });
  return ranked.map((r) => r.item);
}

/** The plan loops should run on now (the best of rankSubscriptions), or null when every one is at its cap. */
export function pickSubscription(
  settings: Pick<SubscriptionsRecord, 'subscriptions' | 'switchAt' | 'priority'>,
  usage: readonly SubscriptionUsageReport[],
  now: Date,
  /** Whether the PC can run it: the best plan is the best one set up there. */
  has: (id: string) => boolean = () => true,
): string | null {
  const best = rankSubscriptions(settings, usage, now).find((r) => has(r.id));
  return best && !best.fullUntil ? best.id : null;
}

/** How much of its fuller limit an account has used (percent), of the windows that haven't reset yet. */
export function limitUsed(usage: SubscriptionUsageReport | null | undefined, now: Date): number {
  const open = [usage?.fiveHour, usage?.sevenDay].filter((w) => w && Date.parse(w.resetsAt) > now.getTime());
  return Math.max(0, ...open.map((w) => w!.usedPercent));
}

/** Of the plans the PC can run, all at their caps: the one with the most of its real limit left, or null when none has any. */
export function roomPastCap(
  settings: Pick<SubscriptionsRecord, 'subscriptions' | 'switchAt'>,
  usage: readonly SubscriptionUsageReport[],
  now: Date,
  has: (id: string) => boolean = () => true,
): { id: string; name: string; cap: number; used: number } | null {
  const seen = (id: string) => usage.find((u) => u.subscription === id);
  return (
    planSubscriptions(settings)
      .filter((s) => has(s.id) && !fullUntil(seen(s.id), 100, now))
      .map((s) => ({ id: s.id, name: s.name, cap: capOf(s, settings), used: limitUsed(seen(s.id), now) }))
      .sort((a, b) => a.used - b.used)[0] ?? null
  );
}

/**
 * Whether a PC can open sessions on a plan: main is its own sign-in; another needs its token saved
 * there, which the PC's heartbeat names (`tokens`, never their values). A PC that hasn't said (an
 * older agentctl) has none as far as anyone knows.
 */
export function setUpOn(id: string, tokens: readonly string[] | null | undefined): boolean {
  const variable = subscriptionVar(id);
  return variable === null ? id === MAIN_SUBSCRIPTION : Boolean(tokens?.includes(variable));
}

/** The home a loop's settings name, as a plan the list has (main when unset, gone or an API key). */
export function homeSubscription(subscription: string | null | undefined, settings: Pick<SubscriptionsRecord, 'subscriptions'> | null): string {
  if (!subscription || !settings) return MAIN_SUBSCRIPTION;
  return planSubscriptions(settings).some((s) => s.id === subscription) ? subscription : MAIN_SUBSCRIPTION;
}

/**
 * The PCs whose own Claude Code sign-in isn't main's. Main is each PC's own sign-in, so the account
 * most PCs are signed in to (by the fingerprint their heartbeat sends) is taken as main's; a PC on
 * another one has its sessions on "main" running on that plan instead. With a tie, or a single
 * account, none is singled out.
 */
export function offMainMachines(machines: readonly { machine: string; signIn?: string }[]): string[] {
  const count = new Map<string, number>();
  for (const m of machines) if (m.signIn) count.set(m.signIn, (count.get(m.signIn) ?? 0) + 1);
  const ranked = [...count.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length < 2 || ranked[0]![1] === ranked[1]![1]) return [];
  const main = ranked[0]![0];
  return machines.filter((m) => m.signIn && m.signIn !== main).map((m) => m.machine);
}

/** A usage report from a PC as the manager keeps it, or null when it doesn't hold up. */
export function checkUsageReport(raw: unknown): SubscriptionUsageReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const time = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
  const window = (v: unknown): SubscriptionWindow | null => {
    if (!v || typeof v !== 'object') return null;
    const w = v as Record<string, unknown>;
    const resetsAt = time(w.resetsAt);
    if (typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent) || !resetsAt) return null;
    return { usedPercent: Math.max(0, Math.min(1000, w.usedPercent)), resetsAt };
  };
  const at = time(r.at);
  if (typeof r.subscription !== 'string' || !SUBSCRIPTION_ID.test(r.subscription) || typeof r.agentId !== 'string' || r.agentId.length > 300 || !at) return null;
  return { subscription: r.subscription, agentId: r.agentId, at, fiveHour: window(r.fiveHour), sevenDay: window(r.sevenDay), hitLimitAt: time(r.hitLimitAt) };
}

/** Folds new reports into the latest per subscription: windows and limit stops each keep their newest. */
export function mergeSubscriptionUsage(current: readonly SubscriptionUsage[], reports: readonly SubscriptionUsage[]): SubscriptionUsage[] {
  const byId = new Map(current.map((u) => [u.subscription, u]));
  for (const r of reports) {
    const old = byId.get(r.subscription);
    if (!old) {
      byId.set(r.subscription, r);
      continue;
    }
    const newer = r.at >= old.at;
    const hits = [old.hitLimitAt, r.hitLimitAt].filter((h): h is string => Boolean(h)).sort();
    const base = newer && (r.fiveHour || r.sevenDay) ? r : old;
    byId.set(r.subscription, { ...base, at: newer ? r.at : old.at, hitLimitAt: hits.at(-1) ?? null });
  }
  return [...byId.values()];
}

const hourOf = (t: number) => new Date(Math.floor(t / 3_600_000) * 3_600_000).toISOString();
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Folds PCs' readings into each subscription's hours. A window's use in an hour is how far its
 * percent rose over the highest reading before it; once a window has reset, all of the new
 * window's percent counts, in the hour it was first seen. A reading taken after its own window
 * reset (a status line showing an old response) counts for nothing; so does a subscription's
 * first reading, with nothing to rise from. Keeps HISTORY_HOURS before `now`.
 */
export function addToHistory(current: readonly SubscriptionHistory[], reports: readonly SubscriptionUsageReport[], now: Date): SubscriptionHistory[] {
  const byId = new Map(current.map((h) => [h.subscription, structuredClone(h)]));
  const sorted = [...reports].filter((r) => r.fiveHour || r.sevenDay).sort((a, b) => a.at.localeCompare(b.at));
  for (const r of sorted) {
    const at = Date.parse(r.at);
    let h = byId.get(r.subscription);
    if (!h) {
      h = { subscription: r.subscription, since: r.at, fiveHour: null, sevenDay: null, hours: [] };
      byId.set(r.subscription, h);
    }
    const hour = hourOf(at);
    let bucket = h.hours.find((b) => b.hour === hour);
    for (const key of ['fiveHour', 'sevenDay'] as const) {
      const w = r[key];
      if (!w || Date.parse(w.resetsAt) <= at) continue;
      const base = h[key];
      let rise = 0;
      if (!base) {
        h[key] = { ...w };
      } else {
        const baseReset = Date.parse(base.resetsAt);
        const reset = Date.parse(w.resetsAt);
        const newWindow = at >= baseReset || (reset > baseReset + 10 * 60_000 && w.usedPercent < base.usedPercent);
        if (newWindow) {
          rise = w.usedPercent;
          h[key] = { ...w };
        } else if (reset < baseReset - 10 * 60_000) {
          // A window before this one: a PC's late report.
          continue;
        } else if (w.usedPercent > base.usedPercent) {
          rise = w.usedPercent - base.usedPercent;
          h[key] = { usedPercent: w.usedPercent, resetsAt: base.resetsAt };
        }
      }
      if (!bucket) {
        bucket = { hour, fiveHourUsed: 0, sevenDayUsed: 0, fiveHour: null, sevenDay: null };
        h.hours.push(bucket);
        h.hours.sort((a, b) => a.hour.localeCompare(b.hour));
      }
      if (key === 'fiveHour') bucket.fiveHourUsed = round2(bucket.fiveHourUsed + rise);
      else bucket.sevenDayUsed = round2(bucket.sevenDayUsed + rise);
      bucket[key] = round2(h[key]!.usedPercent);
    }
  }
  const oldest = hourOf(now.getTime() - HISTORY_HOURS * 3_600_000);
  return [...byId.values()].map((h) => ({ ...h, hours: h.hours.filter((b) => b.hour >= oldest) }));
}

/** The history with only its hours from `hours` hours before `now` on, for the page. */
export function recentHistory(history: readonly SubscriptionHistory[], hours: number, now: Date): SubscriptionHistory[] {
  const oldest = hourOf(now.getTime() - hours * 3_600_000);
  return history.map((h) => ({ ...h, hours: h.hours.filter((b) => b.hour >= oldest) }));
}

/** One of the last hours, for a chart: null where nothing is known (before the first reading). */
export interface HourOfUse {
  hour: string;
  fiveHourUsed: number | null;
  sevenDayUsed: number | null;
  fiveHour: number | null;
  sevenDay: number | null;
}

/** The last `hours` hours up to the one `now` is in, oldest first: an hour with no reading after the first used nothing seen. */
export function lastHours(history: SubscriptionHistory | null | undefined, hours: number, now: Date): HourOfUse[] {
  const end = Math.floor(now.getTime() / 3_600_000) * 3_600_000;
  const since = history ? Date.parse(history.since) : Infinity;
  const rows: HourOfUse[] = [];
  for (let i = hours - 1; i >= 0; i--) {
    const t = end - i * 3_600_000;
    const hour = new Date(t).toISOString();
    const b = history?.hours.find((x) => x.hour === hour);
    const known = t + 3_600_000 > since;
    rows.push({
      hour,
      fiveHourUsed: b ? b.fiveHourUsed : known ? 0 : null,
      sevenDayUsed: b ? b.sevenDayUsed : known ? 0 : null,
      fiveHour: b?.fiveHour ?? null,
      sevenDay: b?.sevenDay ?? null,
    });
  }
  return rows;
}

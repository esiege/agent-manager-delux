// What each session sees of its subscription's limits, for the Subscriptions tab and failover.
// Claude Code hands its status line the 5-hour and weekly limits (percent used and when each
// resets) on Pro, Max and Ultra plans: agentctl's status line keeps them beside the session's
// record, and shows them. A request stopped at a usage limit (the StopFailure hook) is kept there
// too. The heartbeat sends what's new. Which subscription a session is on comes from
// AGENT_MANAGER_SUBSCRIPTION, set by the manager when it opens a loop's session; any other
// session is on main, the PC's own sign-in.

import { MAIN_SUBSCRIPTION, SUBSCRIPTION_ID, type SubscriptionUsageReport, type SubscriptionWindow } from '@agent-manager-delux/shared';
import { readLimits, writeLimits, type SessionRecord } from './sessions';

/** As kept in the session's folder: the report without its agent, which the session record has. */
export type LimitsRecord = Omit<SubscriptionUsageReport, 'agentId'>;

/** The subscription this process runs on, from the environment the manager opened it with. */
export function subscriptionFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const id = env.AGENT_MANAGER_SUBSCRIPTION?.trim() ?? '';
  return SUBSCRIPTION_ID.test(id) ? id : MAIN_SUBSCRIPTION;
}

/** The part of the status line's input agentctl reads. */
export interface StatusLineInput {
  session_id?: string;
  model?: { display_name?: string };
  rate_limits?: Record<string, { used_percentage?: number; resets_at?: number } | undefined>;
}

function window(raw: { used_percentage?: number; resets_at?: number } | undefined): SubscriptionWindow | null {
  if (!raw || typeof raw.used_percentage !== 'number' || typeof raw.resets_at !== 'number') return null;
  return { usedPercent: raw.used_percentage, resetsAt: new Date(raw.resets_at * 1000).toISOString() };
}

/** The limits a status line input shows, or null when it shows none (not a subscription, or before the first reply). */
export function limitsFrom(input: StatusLineInput): Pick<LimitsRecord, 'fiveHour' | 'sevenDay'> | null {
  const fiveHour = window(input.rate_limits?.five_hour);
  const sevenDay = window(input.rate_limits?.seven_day);
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null;
}

/** The line shown: "Opus 5.5 · 5h 23% · week 41%", with the subscription when it isn't main. */
export function statusLineText(input: StatusLineInput, subscription: string): string {
  const limits = limitsFrom(input);
  const pct = (w: SubscriptionWindow | null | undefined) => (w ? `${Math.round(w.usedPercent)}%` : null);
  return [
    input.model?.display_name || null,
    subscription !== MAIN_SUBSCRIPTION ? subscription : null,
    pct(limits?.fiveHour) && `5h ${pct(limits?.fiveHour)}`,
    pct(limits?.sevenDay) && `week ${pct(limits?.sevenDay)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Keeps what the status line shows of the limits, when it changed. Never throws. */
export function keepLimits(input: StatusLineInput, subscription: string, now = new Date()): void {
  try {
    const limits = limitsFrom(input);
    if (!input.session_id || !limits) return;
    const old = readLimits(input.session_id);
    const same =
      old?.subscription === subscription &&
      JSON.stringify([old.fiveHour?.resetsAt, Math.round(old.fiveHour?.usedPercent ?? -1), old.sevenDay?.resetsAt, Math.round(old.sevenDay?.usedPercent ?? -1)]) ===
        JSON.stringify([limits.fiveHour?.resetsAt, Math.round(limits.fiveHour?.usedPercent ?? -1), limits.sevenDay?.resetsAt, Math.round(limits.sevenDay?.usedPercent ?? -1)]);
    if (same) return;
    writeLimits(input.session_id, { subscription, at: now.toISOString(), ...limits, hitLimitAt: old?.subscription === subscription ? (old.hitLimitAt ?? null) : null });
  } catch {
    // A status line never fails: it just shows less.
  }
}

/** A request in this session stopped at a usage limit. */
export function markLimitHit(sessionId: string, subscription: string, now = new Date()): void {
  try {
    const old = readLimits(sessionId);
    const same = old?.subscription === subscription;
    writeLimits(sessionId, { subscription, at: now.toISOString(), fiveHour: same ? old.fiveHour : null, sevenDay: same ? old.sevenDay : null, hitLimitAt: now.toISOString() });
  } catch {
    // Failover has the status line to go on.
  }
}

/** What the heartbeat has sent of each session: its record's `at`. Restarting the heartbeat sends each once more. */
const sent = new Map<string, string>();

/** The live sessions' limits not sent yet. Call markSent with them once the heartbeat took them. */
export function newLimits(sessions: readonly SessionRecord[]): SubscriptionUsageReport[] {
  const out: SubscriptionUsageReport[] = [];
  for (const s of sessions) {
    const rec = readLimits(s.sessionId);
    if (rec && SUBSCRIPTION_ID.test(rec.subscription) && sent.get(s.sessionId) !== rec.at) out.push({ ...rec, agentId: s.agentId });
  }
  return out;
}

export function markSent(sessions: readonly SessionRecord[], reports: readonly SubscriptionUsageReport[]): void {
  for (const r of reports) {
    const s = sessions.find((x) => x.agentId === r.agentId);
    if (s) sent.set(s.sessionId, r.at);
  }
}

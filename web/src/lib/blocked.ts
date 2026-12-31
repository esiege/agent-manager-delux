// What the pages work out from the sessions waiting on the person (hooks/useBlocked.tsx), without
// React so it can be tested: the same state everywhere, and when to notify.

import type { AgentView, BlockedSession, Feedback, FeedbackStatus, LoopView } from '@agent-manager-delux/shared';

/** The blocked sessions by id, and when the server said so. */
export interface BlockedNow {
  byId: ReadonlyMap<string, BlockedSession>;
  /** The server's clock at the load, or null before the first. */
  at: string | null;
}

export const NOTHING_BLOCKED: BlockedNow = { byId: new Map(), at: null };

/**
 * Agents loaded by a page, with what the blocked list knows: a blocked one is waiting with its
 * prompts, and one that no longer is goes on, when the list is newer than the page's own load.
 */
export function withBlocked<T extends AgentView>(agents: readonly T[], now: BlockedNow, loadedAt: string): T[] {
  return agents.map((a) => {
    const b = now.byId.get(a.id);
    // One the page knows has ended since is over, whatever the list said a moment before.
    const newer = now.at !== null && now.at > loadedAt;
    if (b)
      return newer || a.effectiveState === 'working' || a.effectiveState === 'waiting'
        ? { ...a, effectiveState: 'waiting', permissions: b.permissions, activity: b.activity }
        : a;
    if (newer && a.effectiveState === 'waiting' && !a.parentId && !a.hiddenAt) return { ...a, effectiveState: 'working', permissions: [] };
    return a;
  });
}

/** The same for loops, which show their session's state. */
export function loopsWithBlocked(loops: readonly LoopView[], now: BlockedNow, loadedAt: string): LoopView[] {
  return loops.map((l) => {
    const b = now.byId.get(l.agentId);
    if (b) return { ...l, agentState: 'waiting', agentWaitingOn: b.activity, agentPermissions: b.permissions };
    if (l.agentState === 'waiting' && now.at !== null && now.at > loadedAt) return { ...l, agentState: 'working', agentWaitingOn: null, agentPermissions: [] };
    return l;
  });
}

/** Statuses that say the agent is on a request now, which a stopped session isn't. */
const ON_IT: readonly FeedbackStatus[] = ['viewed', 'planning', 'implementing'];

/** What such a request says in place of its status. */
export const BLOCKED_LABEL = 'Stopped, waiting on you';

/** The prompt that holds up a request its agent had picked up, if any. */
export function blockedFeedback(f: Pick<Feedback, 'agentId' | 'status'>, now: BlockedNow): BlockedSession | null {
  return ON_IT.includes(f.status) ? (now.byId.get(f.agentId) ?? null) : null;
}

/** A message posted into a session that has been stopped since before it: it isn't read until the prompt is answered. */
export function unreadUntilAnswered(deliveredAt: string | null | undefined, b: Pick<BlockedSession, 'since'> | null | undefined): boolean {
  return Boolean(b && deliveredAt && Date.parse(deliveredAt) >= Date.parse(b.since));
}

export const READ_AFTER_ANSWER = 'Delivered. The agent will read it after you answer the prompt.';

// ---- Notifications ----

/** The first notification, and the one reminder. */
export const NOTIFY_AFTER_MS = [60_000, 10 * 60_000] as const;

/** One wait of one session: a new prompt is a new wait. */
export const waitKey = (b: Pick<BlockedSession, 'id' | 'since'>) => `${b.id}@${b.since}`;

/** How many notifications each wait has had. */
export type NoticesSent = Record<string, number>;

/**
 * The waits to notify about now, and what's been sent once they are. A page opened late sends one,
 * not the two it missed. Waits that are over are forgotten.
 */
export function dueNotices(
  blocked: readonly BlockedSession[],
  sent: NoticesSent,
  nowMs: number,
): { due: { session: BlockedSession; reminder: boolean }[]; sent: NoticesSent } {
  const next: NoticesSent = {};
  const due: { session: BlockedSession; reminder: boolean }[] = [];
  for (const b of blocked) {
    const key = waitKey(b);
    const had = sent[key] ?? 0;
    // Decided on the site already: it's on its way to the PC.
    const deciding = b.permissions.length > 0 && b.permissions.every((p) => p.decision);
    const reached = deciding ? 0 : NOTIFY_AFTER_MS.filter((ms) => nowMs - Date.parse(b.since) >= ms).length;
    if (reached > had) due.push({ session: b, reminder: reached === NOTIFY_AFTER_MS.length });
    const count = Math.max(had, reached);
    if (count) next[key] = count;
  }
  return { due, sent: next };
}

// The Dashboard's sorting and sums, without React so they can be tested.

import { costOf, isRunning, unfinishedReason, type AgentPermission, type AgentView, type Feedback, type LoopView } from '@agent-manager-delux/shared';
import { groupAgents, type AgentGroup } from './agents';

/** Stopped agents stay on the Dashboard this long after their last report of finished work. */
export const RECENT_RESULT_MS = 12 * 60 * 60 * 1000;

export type Bucket = 'waiting' | 'unfinished' | 'working' | 'idle' | 'lost' | 'done';
export const BUCKET_ORDER: Bucket[] = ['waiting', 'unfinished', 'working', 'idle', 'lost', 'done'];
export const BUCKET_LABEL: Record<Bucket, string> = {
  waiting: 'Needs you',
  unfinished: 'Unfinished',
  working: 'Working',
  idle: 'Idle',
  lost: 'Lost',
  done: 'Done',
};
export const BUCKET_COLOR: Record<Bucket, string> = {
  waiting: 'yellow',
  unfinished: 'orange',
  working: 'blue',
  idle: 'teal',
  lost: 'gray',
  done: 'gray',
};

export function bucket(lead: AgentView): Bucket {
  const state = lead.effectiveState;
  if (state === 'waiting') return 'waiting';
  if (state === 'failed' || unfinishedReason(lead)) return 'unfinished';
  if (state === 'working' || state === 'idle' || state === 'lost') return state;
  return 'done';
}

export function isBucket(value: string | null): value is Bucket {
  return value !== null && (BUCKET_ORDER as string[]).includes(value);
}

/** Live agents, plus stopped ones whose work was cut off or finished recently. */
function isShown(g: AgentGroup, now: number): boolean {
  const lead = g.lead;
  if (lead.effectiveState !== 'stopped') return true;
  if (unfinishedReason(lead)) return true;
  return lead.result !== null && now - Date.parse(lead.result.at) < RECENT_RESULT_MS;
}

/** Top-level agents grouped, the ones that want the owner first, then the latest. */
export function dashboardGroups(agents: AgentView[], now: number): AgentGroup[] {
  const ids = new Set(agents.map((a) => a.id));
  const tops = agents.filter((a) => !a.parentId || !ids.has(a.parentId));
  return groupAgents(tops)
    .filter((g) => isShown(g, now))
    .sort(
      (a, b) =>
        BUCKET_ORDER.indexOf(bucket(a.lead)) - BUCKET_ORDER.indexOf(bucket(b.lead)) ||
        Date.parse(b.lead.lastSeen) - Date.parse(a.lead.lastSeen),
    );
}

export function bucketCounts(groups: AgentGroup[]): Record<Bucket, number> {
  const n: Record<Bucket, number> = { waiting: 0, unfinished: 0, working: 0, idle: 0, lost: 0, done: 0 };
  for (const g of groups) n[bucket(g.lead)] += 1;
  return n;
}

/** Since when the agent has been in the state it shows. */
export function stateSince(lead: AgentView): string {
  const turn = lead.turn;
  switch (lead.effectiveState) {
    case 'working':
      return turn && !turn.endedAt ? turn.startedAt : lead.lastReportAt;
    case 'waiting':
      return pendingPermissions(lead)[0]?.at ?? lead.lastReportAt;
    case 'idle':
      return turn?.endedAt ?? lead.lastReportAt;
    case 'lost':
      return lead.lastSeen;
    default:
      return lead.endedAt ?? lead.lastReportAt;
  }
}

/** The prompts the session is stopped on now, oldest first. */
export function pendingPermissions(agent: AgentView): AgentPermission[] {
  if (!isRunning(agent.effectiveState)) return [];
  return (agent.permissions ?? []).filter((p) => !p.decision).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Open questions on the Feedback tab, by the agent that asked. */
export function openQuestionsByAgent(feedback: readonly Feedback[]): Map<string, number> {
  const byAgent = new Map<string, number>();
  for (const f of feedback) if (f.status === 'open') byAgent.set(f.agentId, (byAgent.get(f.agentId) ?? 0) + 1);
  return byAgent;
}

/** Active loops by the agent that runs them, the one in a run first. */
export function loopsByAgentId(loops: readonly LoopView[]): Map<string, LoopView[]> {
  const byAgent = new Map<string, LoopView[]>();
  for (const l of loops) {
    if (l.paused || l.agentState === null || !isRunning(l.agentState)) continue;
    const list = byAgent.get(l.agentId) ?? [];
    list.push(l);
    byAgent.set(l.agentId, list);
  }
  const inRun = (l: LoopView) => (l.runs[0] && l.runs[0].endedAt === null ? 0 : 1);
  for (const list of byAgent.values()) list.sort((a, b) => inRun(a) - inRun(b) || Date.parse(b.lastRunAt ?? '') - Date.parse(a.lastRunAt ?? ''));
  return byAgent;
}

/** What its sessions have cost so far at API prices; null when nothing is priced. */
export function groupCost(g: AgentGroup): number | null {
  let cost = 0;
  let priced = false;
  for (const i of g.instances) {
    for (const u of i.usageTotals ?? []) {
      const c = costOf(u);
      if (c !== null) {
        cost += c;
        priced = true;
      }
    }
  }
  return priced ? cost : null;
}

/** "14m", "2h 5m", "3d": how long, for a state pill. */
export function formatSpan(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return 'now';
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

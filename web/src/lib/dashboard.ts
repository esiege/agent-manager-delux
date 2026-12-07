// The Dashboard's sorting and sums, without React so they can be tested.

import { isRunning, totalTokens, unfinishedReason, type AgentPermission, type AgentView, type Feedback, type LoopView } from '@agent-manager-delux/shared';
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
export function openQuestionsByAgent(feedback: readonly Feedback[]): Map<string, Feedback[]> {
  const byAgent = new Map<string, Feedback[]>();
  for (const f of feedback) if (f.status === 'open') byAgent.set(f.agentId, [...(byAgent.get(f.agentId) ?? []), f]);
  return byAgent;
}

/** Where a tile's link to something of its own goes, and the elements there to highlight. */
export interface Jump {
  to: string;
  flash: string[];
}

/** The Feedback tab, showing only these requests waiting on you (by their agent, or else their game). */
export function questionsJump(questions: readonly Feedback[]): Jump {
  const params = new URLSearchParams({ status: 'waiting' });
  const one = (pick: (f: Feedback) => string | null | undefined) => {
    const values = new Set(questions.map(pick));
    const [only] = values;
    return values.size === 1 && only ? only : null;
  };
  const agent = one((f) => f.agentName);
  const game = agent ? null : one((f) => f.project);
  if (agent) params.set('agent', agent);
  else if (game) params.set('game', game);
  return { to: `/feedback?${params.toString()}`, flash: questions.map((f) => `feedback-${f.id}`) };
}

/** The Loops tab on these loops: their project's loops, or all loops when they have none in common. */
export function loopsJump(loops: readonly LoopView[]): Jump {
  const projects = new Set(loops.map((l) => l.project));
  const [project] = projects;
  // An item id keeps the filters saved for the tab from hiding the loops.
  const params = projects.size === 1 && project ? new URLSearchParams({ project }) : new URLSearchParams({ id: loops[0]?.id ?? '' });
  return { to: `/loops?${params.toString()}`, flash: loops.map((l) => `loop-${l.id}`) };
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

/** Every token its sessions have used so far, cache reads left out (totalTokens). */
export function groupTokens(g: AgentGroup): number {
  let tokens = 0;
  for (const i of g.instances) for (const u of i.usageTotals ?? []) tokens += totalTokens(u);
  return tokens;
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

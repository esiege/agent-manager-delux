// Agents between runs of their loops are still at work: the Dashboard and Agents tab show them as Working.

import { isRunning, type AgentView, type LoopView, type LoopsResponse } from '@agent-manager-delux/shared';
import { useMemo } from 'react';
import { api } from '../lib/api';
import { usePolling } from '../lib/usePolling';

/** Loops change slower than agents: the Loops tab polls them this often too. */
const LOOPS_POLL_MS = 15_000;

const loadLoops = (signal: AbortSignal) => api.loops(signal);

/** A loop that goes on: its session is still there and nobody paused it. */
export function isActiveLoop(loop: LoopView): boolean {
  return !loop.paused && loop.agentState !== null && isRunning(loop.agentState);
}

/** How many active loops each agent (session) runs. */
export function activeLoopsByAgent(loops: readonly LoopView[]): Map<string, number> {
  const byAgent = new Map<string, number>();
  for (const l of loops) if (isActiveLoop(l)) byAgent.set(l.agentId, (byAgent.get(l.agentId) ?? 0) + 1);
  return byAgent;
}

/** Idle shows as Working while the agent has an active loop. */
export function withLoopWork(agents: AgentView[], loopsByAgent: ReadonlyMap<string, number>): AgentView[] {
  if (loopsByAgent.size === 0) return agents;
  return agents.map((a) => (a.effectiveState === 'idle' && loopsByAgent.has(a.id) ? { ...a, effectiveState: 'working' } : a));
}

/** Active loops by agent, and their total, reloaded every 15 s. */
export function useLoopWork() {
  const loops = usePolling<LoopsResponse>('loops', loadLoops, { intervalMs: LOOPS_POLL_MS });
  const loopsByAgent = useMemo(() => activeLoopsByAgent(loops.data?.loops ?? []), [loops.data]);
  const activeLoops = useMemo(() => [...loopsByAgent.values()].reduce((a, b) => a + b, 0), [loopsByAgent]);
  return { loopsByAgent, activeLoops, loops: loops.data?.loops };
}

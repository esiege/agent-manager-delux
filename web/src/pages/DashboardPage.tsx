// The Dashboard: one panel per agent, sized so they all fit on one screen (phone or desktop).

import { isRunning, unfinishedReason, type AgentView, type LoopView, type LoopsResponse } from '@agent-manager-delux/shared';
import { Anchor, Group, Text } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { AgentTile } from '../components/AgentTile';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { UpdatedAgo } from '../components/Time';
import { useAgentsFeed } from '../hooks/useAgentsFeed';
import { api, toRequestError } from '../lib/api';
import { groupAgents, type AgentGroup } from '../lib/agents';
import { fitGrid } from '../lib/fitGrid';
import { plural } from '../lib/labels';
import { usePolling } from '../lib/usePolling';

/** Stopped agents stay on the Dashboard this long after their last report of finished work. */
const RECENT_RESULT_MS = 12 * 60 * 60 * 1000;
/** Below this the grid scrolls. Phones go smaller, so a dozen agents still fit without scrolling. */
const MIN_TILE = 150;
const MIN_TILE_PHONE = 104;
/** Loops change slower than agents: the Loops tab polls them this often too. */
const LOOPS_POLL_MS = 15_000;

const loadLoops = (signal: AbortSignal) => api.loops(signal);

/** A loop that goes on: its session is still there and nobody paused it. */
function isActiveLoop(loop: LoopView): boolean {
  return !loop.paused && loop.agentState !== null && isRunning(loop.agentState);
}

/** How many active loops each agent (session) runs. */
function activeLoopsByAgent(loops: readonly LoopView[]): Map<string, number> {
  const byAgent = new Map<string, number>();
  for (const l of loops) if (isActiveLoop(l)) byAgent.set(l.agentId, (byAgent.get(l.agentId) ?? 0) + 1);
  return byAgent;
}

/** An agent between runs of its loops is still at work: Idle shows as Working while it has an active loop. */
function withLoopWork(agents: AgentView[], loopsByAgent: ReadonlyMap<string, number>): AgentView[] {
  if (loopsByAgent.size === 0) return agents;
  return agents.map((a) => (a.effectiveState === 'idle' && loopsByAgent.has(a.id) ? { ...a, effectiveState: 'working' } : a));
}

type Bucket = 'waiting' | 'unfinished' | 'working' | 'idle' | 'lost' | 'done';
const BUCKET_ORDER: Bucket[] = ['waiting', 'unfinished', 'working', 'idle', 'lost', 'done'];

function bucket(lead: AgentView): Bucket {
  const state = lead.effectiveState;
  if (state === 'waiting') return 'waiting';
  if (state === 'failed' || unfinishedReason(lead)) return 'unfinished';
  if (state === 'working' || state === 'idle' || state === 'lost') return state;
  return 'done';
}

/** Live agents, plus stopped ones whose work was cut off or finished recently. */
function isShown(g: AgentGroup, now: number): boolean {
  const lead = g.lead;
  if (lead.effectiveState !== 'stopped') return true;
  if (unfinishedReason(lead)) return true;
  return lead.result !== null && now - Date.parse(lead.result.at) < RECENT_RESULT_MS;
}

function dashboardGroups(agents: AgentView[], now: number): AgentGroup[] {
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

function countsLine(groups: AgentGroup[], activeLoops: number): string {
  const n: Record<Bucket, number> = { waiting: 0, unfinished: 0, working: 0, idle: 0, lost: 0, done: 0 };
  for (const g of groups) n[bucket(g.lead)] += 1;
  const parts = [
    `${n.working} working`,
    n.waiting ? `${n.waiting} need${n.waiting === 1 ? 's' : ''} you` : '',
    n.unfinished ? `${n.unfinished} unfinished` : '',
    n.idle ? `${n.idle} idle` : '',
    n.lost ? `${n.lost} lost` : '',
    n.done ? `${n.done} done` : '',
    activeLoops ? plural(activeLoops, 'active loop') : '',
  ];
  return parts.filter(Boolean).join(' · ');
}

interface TileGridProps {
  groups: AgentGroup[];
  loopsByAgent: ReadonlyMap<string, number>;
  flashing: ReadonlySet<string>;
  onHide: (g: AgentGroup) => void;
}

function TileGrid({ groups, loopsByAgent, flashing, onHide }: TileGridProps) {
  const { ref, width, height } = useElementSize<HTMLDivElement>();
  const gap = width < 600 ? 8 : 12;
  const fit = fitGrid(groups.length, width, height, gap, width < 600 ? MIN_TILE_PHONE : MIN_TILE);

  return (
    <div ref={ref} className="am-dash-area">
      {width > 0 && (
        <div
          className="am-dash-grid"
          data-scroll={fit.scroll || undefined}
          style={{
            gap,
            gridTemplateColumns: `repeat(${fit.cols}, minmax(0, 1fr))`,
            // Fitting: rows share the height. Scrolling: fixed-height rows.
            gridTemplateRows: fit.scroll ? undefined : `repeat(${fit.rows}, minmax(0, 1fr))`,
            gridAutoRows: fit.scroll ? `${fit.tileH}px` : undefined,
          }}
        >
          {groups.map((g) => (
            <AgentTile
              key={g.key}
              group={g}
              loops={g.instances.reduce((n, i) => n + (loopsByAgent.get(i.id) ?? 0), 0)}
              flashing={g.instances.some((i) => flashing.has(i.id))}
              onHide={() => onHide(g)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function DashboardPage() {
  const { data, error, updatedAt, refresh, flashing } = useAgentsFeed();
  const [hideError, setHideError] = useState<string | null>(null);
  const loops = usePolling<LoopsResponse>('loops', loadLoops, { intervalMs: LOOPS_POLL_MS });
  const loopsByAgent = useMemo(() => activeLoopsByAgent(loops.data?.loops ?? []), [loops.data]);
  const activeLoops = [...loopsByAgent.values()].reduce((a, b) => a + b, 0);
  const groups = data ? dashboardGroups(withLoopWork(data.agents, loopsByAgent), Date.parse(data.now)) : [];

  // Hides the sessions it has now; a later session in the same project shows up as usual.
  const hide = async (g: AgentGroup) => {
    setHideError(null);
    try {
      await api.hideAgents(g.instances.map((i) => i.id), true);
      refresh();
    } catch (e) {
      setHideError(`Couldn't hide ${g.name}: ${toRequestError(e).message}`);
    }
  };

  return (
    <div className="am-dash">
      <title>Dashboard · Agent Manager Delux</title>
      <Group className="am-dash-bar" justify="space-between" wrap="nowrap" gap="sm">
        <Text size="sm" fw={500} truncate="end" miw={0}>
          {data ? (groups.length ? countsLine(groups, activeLoops) : 'Nothing running') : 'Loading…'}
        </Text>
        <UpdatedAgo updatedAt={updatedAt} error={error} />
      </Group>
      {hideError && (
        <Text size="sm" c="red" px="xs">
          {hideError}
        </Text>
      )}
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={4} />
        )
      ) : groups.length === 0 ? (
        <EmptyState title="Nothing to show">
          No agent is running, and none finished work in the last 12 hours. See{' '}
          <Anchor component={Link} to="/agents" size="sm">
            Agents
          </Anchor>{' '}
          for everything.
        </EmptyState>
      ) : (
        <TileGrid groups={groups} loopsByAgent={loopsByAgent} flashing={flashing} onHide={hide} />
      )}
    </div>
  );
}

// The Dashboard: one panel per agent, sized so they all fit on one screen (phone or desktop).
// The chips along the top count each kind of agent and narrow the panels to one kind.

import type { Feedback, FeedbackListResponse, LoopView } from '@agent-manager-delux/shared';
import { Anchor, Box, Group, Text, UnstyledButton } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import { useMemo, useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { AgentTile } from '../components/AgentTile';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { UpdatedAgo } from '../components/Time';
import { useAgentsFeed } from '../hooks/useAgentsFeed';
import { useLoopWork, withLoopWork } from '../hooks/useLoopWork';
import { api, toRequestError } from '../lib/api';
import type { AgentGroup } from '../lib/agents';
import {
  BUCKET_COLOR,
  BUCKET_LABEL,
  BUCKET_ORDER,
  bucket,
  bucketCounts,
  dashboardGroups,
  isBucket,
  loopsByAgentId,
  openQuestionsByAgent,
  type Bucket,
} from '../lib/dashboard';
import { fitGrid } from '../lib/fitGrid';
import { plural } from '../lib/labels';
import { useUrlState } from '../lib/urlState';
import { usePolling } from '../lib/usePolling';

/** Below this the grid scrolls. Phones go smaller, so a dozen agents still fit without scrolling. */
const MIN_TILE = 150;
const MIN_TILE_PHONE = 104;

function BucketChips({ counts, activeLoops, show, onShow }: { counts: Record<Bucket, number>; activeLoops: number; show: Bucket | null; onShow: (b: Bucket | null) => void }) {
  const total = BUCKET_ORDER.reduce((n, b) => n + counts[b], 0);
  return (
    <Group gap={6} wrap="nowrap" className="am-dash-chips" role="group" aria-label="Show only">
      <UnstyledButton className="am-dash-chip" data-active={show === null || undefined} onClick={() => onShow(null)}>
        All <b>{total}</b>
      </UnstyledButton>
      {BUCKET_ORDER.filter((b) => counts[b] > 0 || show === b).map((b) => (
        <UnstyledButton
          key={b}
          className="am-dash-chip"
          data-active={show === b || undefined}
          data-alert={(b === 'waiting' || b === 'unfinished') || undefined}
          style={{ '--am-chip-color': `var(--mantine-color-${BUCKET_COLOR[b]}-filled)` } as CSSProperties}
          onClick={() => onShow(show === b ? null : b)}
          aria-pressed={show === b}
        >
          <span className="am-dash-chip-dot" aria-hidden="true" />
          {BUCKET_LABEL[b]} <b>{counts[b]}</b>
        </UnstyledButton>
      ))}
      {activeLoops > 0 && (
        <Anchor component={Link} to="/loops" size="sm" c="dimmed" className="am-dash-loops">
          {plural(activeLoops, 'active loop')}
        </Anchor>
      )}
    </Group>
  );
}

interface TileGridProps {
  groups: AgentGroup[];
  loops: ReadonlyMap<string, LoopView[]>;
  questions: ReadonlyMap<string, Feedback[]>;
  flashing: ReadonlySet<string>;
  onHide: (g: AgentGroup) => void;
}

function TileGrid({ groups, loops, questions, flashing, onHide }: TileGridProps) {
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
              loops={g.instances.flatMap((i) => loops.get(i.id) ?? [])}
              questions={g.instances.flatMap((i) => questions.get(i.id) ?? [])}
              flashing={g.instances.some((i) => flashing.has(i.id))}
              onHide={() => onHide(g)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

const loadFeedback = (signal: AbortSignal) => api.feedback(signal);

export function DashboardPage() {
  const { data, error, updatedAt, refresh, flashing } = useAgentsFeed();
  const [hideError, setHideError] = useState<string | null>(null);
  const { loopsByAgent, activeLoops, loops } = useLoopWork();
  const feedback = usePolling<FeedbackListResponse>('dashboard-feedback', loadFeedback, { intervalMs: 15_000 });
  const { params, update } = useUrlState();
  const showParam = params.get('show');
  const show = isBucket(showParam) ? showParam : null;

  const groups = data ? dashboardGroups(withLoopWork(data.agents, loopsByAgent), Date.parse(data.now)) : [];
  const counts = bucketCounts(groups);
  const shown = show ? groups.filter((g) => bucket(g.lead) === show) : groups;
  const loopsByAgentMap = useMemo(() => loopsByAgentId(loops ?? []), [loops]);
  const questions = useMemo(() => openQuestionsByAgent(feedback.data?.feedback ?? []), [feedback.data]);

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
        {data ? (
          groups.length ? (
            <BucketChips counts={counts} activeLoops={activeLoops} show={show} onShow={(b) => update({ show: b })} />
          ) : (
            <Text size="sm" fw={500}>
              Nothing running
            </Text>
          )
        ) : (
          <Text size="sm" c="dimmed">
            Loading…
          </Text>
        )}
        <Box visibleFrom={error ? undefined : 'sm'} style={{ flex: 'none' }}>
          <UpdatedAgo updatedAt={updatedAt} error={error} />
        </Box>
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
      ) : shown.length === 0 ? (
        <EmptyState title={`No ${BUCKET_LABEL[show!].toLowerCase()} agents`}>
          <Anchor component="button" size="sm" onClick={() => update({ show: null })}>
            Show all
          </Anchor>
        </EmptyState>
      ) : (
        <TileGrid groups={shown} loops={loopsByAgentMap} questions={questions} flashing={flashing} onHide={hide} />
      )}
    </div>
  );
}

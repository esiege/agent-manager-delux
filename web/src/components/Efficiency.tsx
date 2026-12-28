// The Efficiency subtab of Reporting: how well the work goes for what it takes. Agent time and
// tokens per effort point, tasks that came back, and the person's ratings, by model and effort and
// over time; finished work to rate; and what accepted suggestions did. Numbers: lib/efficiency.ts.

import { BarChart } from '@mantine/charts';
import { TASK_EFFORT_MAX_DAYS } from '@agent-manager-delux/shared';
import { Group, SegmentedControl, SimpleGrid, Stack, Table, Text, Tooltip } from '@mantine/core';
import { useCallback, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { SETTLE_DAYS, efficiencyReport, type EfficiencyRow } from '../lib/efficiency';
import { ENOUGH_TASKS, shareText } from '../lib/effortCompare';
import { engineLabel } from '../lib/labels';
import { formatCount } from '../lib/reporting';
import { BUCKET_TEXT, formatSpan, type TaskBucket } from '../lib/taskMetrics';
import { usePolling } from '../lib/usePolling';
import { AcceptedSuggestions } from './AcceptedSuggestions';
import { RateWork } from './RateWork';
import { SortTh, useTableSort } from './SortTh';
import { TableSkeleton } from './States';
import { TokenReviewButton } from './TokenReview';
import { Panel, Tile } from './TokenUsageParts';

const POLL_MS = 5 * 60_000;
const DAY = 86_400_000;
const span = (seconds: number | null) => (seconds === null ? '–' : formatSpan(seconds / 3600));
const count = (n: number | null) => (n === null ? '–' : formatCount(n));
const stars = (r: number | null) => (r === null ? '–' : r.toFixed(1));
const back = (r: EfficiencyRow) => (r.settled ? shareText(r.back, r.settled) : '–');
const nameOf = (r: EfficiencyRow) => (r.engine ? engineLabel(r.engine) : 'Mixed');

const METRICS = [
  { value: 'time', label: 'Time per point', of: (r: EfficiencyRow) => r.secondsPerPoint, format: (n: number) => span(n) },
  { value: 'tokens', label: 'Tokens per point', of: (r: EfficiencyRow) => r.tokensPerPoint, format: formatCount },
  { value: 'back', label: 'Came back', of: (r: EfficiencyRow) => (r.settled ? (r.back / r.settled) * 100 : null), format: (n: number) => `${Math.round(n)}%` },
  { value: 'rating', label: 'Your rating', of: (r: EfficiencyRow) => r.rating, format: (n: number) => n.toFixed(1) },
] as const;

const HEADS = [
  ['tasks', 'Tasks', 'Finished in the period, and those reopened in it that are not done again yet.'],
  ['size', 'Points per task', 'How big its tasks were. If one gets the bigger tasks, its other numbers do not compare fairly.'],
  ['time', 'Time per point', 'How long agents worked on the tasks for each effort point, rework included.'],
  ['tokens', 'Tokens per point', "Input, output and cache writes, sub-agents' included, without cache reads."],
  ['back', 'Came back', `Reopened within ${SETTLE_DAYS} days of being done, or your next prompt pushed back. Only tasks done at least ${SETTLE_DAYS} days ago count.`],
  ['rating', 'Your rating', 'The average of your ratings below, 0 to 5, and how many there are.'],
] as const;

export function Efficiency({ project, projects, minutes, period }: { project: string | null; projects: readonly string[]; minutes: number; period: string }) {
  const days = Math.min(TASK_EFFORT_MAX_DAYS, Math.ceil(minutes / 1440));
  const cut = minutes > TASK_EFFORT_MAX_DAYS * 1440;
  const tasksPoll = usePolling('tasks', (signal) => api.tasks(signal), { intervalMs: POLL_MS });
  const loadEffort = useCallback((signal: AbortSignal) => api.taskEffort(days, signal), [days]);
  const effortPoll = usePolling(`tasks:effort:${days}`, loadEffort, { intervalMs: POLL_MS });
  const [metric, setMetric] = useState<string>('tokens');
  const tasks = tasksPoll.data?.tasks;
  const effort = effortPoll.data?.effort;
  const bucket: TaskBucket = days > 7 ? 'week' : 'day';
  const report = useMemo(() => {
    if (!tasks || !effort) return null;
    const now = Date.now();
    return efficiencyReport(tasks, effort, { since: now - Math.min(minutes * 60_000, TASK_EFFORT_MAX_DAYS * DAY), now, project, bucket });
  }, [tasks, effort, minutes, project, bucket]);
  const byId = useMemo(() => new Map((tasks ?? []).map((t) => [t.id, t])), [tasks]);
  const { rows, sort } = useTableSort(report?.rows ?? [], {
    engine: nameOf,
    tasks: (r) => r.tasks,
    size: (r) => r.pointsPerTask,
    time: (r) => r.secondsPerPoint,
    tokens: (r) => r.tokensPerPoint,
    back: (r) => (r.settled ? r.back / r.settled : null),
    rating: (r) => r.rating,
  });

  if (!report) {
    return tasksPoll.error || effortPoll.error ? (
      <Text size="sm" c="dimmed">
        The tasks didn't load. They're tried again in a few minutes.
      </Text>
    ) : (
      <TableSkeleton rows={8} />
    );
  }
  const { total } = report;
  const shown = METRICS.find((m) => m.value === metric)!;
  const chart = report.trend.map(({ key, row }) => {
    const [y, m, d] = key.split('T')[0]!.split('-').map(Number);
    return { at: new Date(y!, m! - 1, d!).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), value: shown.of(row) };
  });
  return (
    <Stack gap="md">
      <Group justify="space-between" gap="sm">
        <Text size="xs" c="dimmed" style={{ flex: '1 1 320px' }}>
          Tasks finished in the last {cut ? `${TASK_EFFORT_MAX_DAYS} days, the most this tab reads` : period}, by what their agents ran at.
          {report.unknown > 0 ? ` ${report.unknown} with no known model are left out.` : ''}
        </Text>
        <TokenReviewButton key={project ?? ''} project={project} projects={projects} />
      </Group>
      <SimpleGrid cols={{ base: 2, md: 4 }} spacing="sm">
        <Tile label="Time per point" value={span(total.secondsPerPoint)} note={`agent time, over ${total.tasks} tasks`} />
        <Tile label="Tokens per point" value={count(total.tokensPerPoint)} note="on the tasks themselves, without cache reads" />
        <Tile label="Came back" value={back(total)} note={total.settled ? `of tasks done at least ${SETTLE_DAYS} days ago` : `no task here was done ${SETTLE_DAYS} days ago yet`} />
        <Tile label="Your rating" value={stars(total.rating)} note={total.rated ? `of 5, from ${total.rated} rated` : 'rate finished work below'} />
      </SimpleGrid>

      <Panel
        title="By model and effort"
        description={`Mixed tasks ran at more than one. Under ${ENOUGH_TASKS} tasks or ratings (dimmed) is too few to compare by.`}
      >
        {rows.length === 0 ? (
          <Text size="sm" c="dimmed" ta="center" py="md">
            No finished task here has a known model and effort. Pick a longer period.
          </Text>
        ) : (
          <Table.ScrollContainer minWidth={720} type="native">
            <Table fz="sm" verticalSpacing={6} aria-label="Efficiency by model and effort">
              <Table.Thead>
                <Table.Tr>
                  <SortTh sort={sort} col="engine">
                    Model and effort
                  </SortTh>
                  {HEADS.map(([col, label, about]) => (
                    <SortTh key={col} sort={sort} col={col} ta="right">
                      <Tooltip multiline w={280} label={about}>
                        <span>{label}</span>
                      </Tooltip>
                    </SortTh>
                  ))}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
                {rows.map((r) => {
                  const few = r.tasks < ENOUGH_TASKS ? 'dimmed' : undefined;
                  return (
                    <Table.Tr key={r.key}>
                      <Table.Td>{nameOf(r)}</Table.Td>
                      <Table.Td ta="right">{r.tasks}</Table.Td>
                      <Table.Td ta="right">{r.pointsPerTask === null ? '–' : r.pointsPerTask.toFixed(1)}</Table.Td>
                      <Table.Td ta="right" c={few}>
                        {span(r.secondsPerPoint)}
                      </Table.Td>
                      <Table.Td ta="right" c={few}>
                        {count(r.tokensPerPoint)}
                      </Table.Td>
                      <Table.Td ta="right" c={r.settled < ENOUGH_TASKS ? 'dimmed' : undefined}>
                        {back(r)}
                      </Table.Td>
                      <Table.Td ta="right" c={r.rated < ENOUGH_TASKS ? 'dimmed' : undefined}>
                        {r.rated ? `${stars(r.rating)} (${r.rated})` : '–'}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Panel>

      <Panel
        title="Over time"
        description={`By the ${BUCKET_TEXT[bucket]} tasks were done in. No bar means there is nothing to count then.`}
        side={<SegmentedControl size="xs" aria-label="What to chart" data={METRICS.map(({ value, label }) => ({ value, label }))} value={metric} onChange={setMetric} />}
      >
        {chart.some((c) => c.value !== null) ? (
          <BarChart
            h={220}
            data={chart}
            dataKey="at"
            series={[{ name: 'value', label: shown.label, color: 'var(--am-series-1)' }]}
            valueFormatter={shown.format}
            gridAxis="x"
            maxBarWidth={40}
            strokeDasharray="0"
            tooltipAnimationDuration={120}
            barProps={{ radius: [4, 4, 0, 0] }}
            {...(metric === 'rating' ? { yAxisProps: { domain: [0, 5] } } : {})}
          />
        ) : (
          <Text size="sm" c="dimmed" ta="center" py="lg">
            Nothing to chart yet.
          </Text>
        )}
      </Panel>

      <RateWork key={project ?? ''} queue={report.queue} tasks={byId} onRated={tasksPoll.refresh} />
      <AcceptedSuggestions project={project} />
    </Stack>
  );
}

// The Tasks tab's Metrics view, by loop: what each loop closed over the period (a stacked bar for each
// of the view's buckets, the same as its other charts', and per hour of its runs), what it's on now,
// and the run time and tokens it took. The math is in lib/taskLoops. Each loop keeps its color whatever the period: the loops that closed the most ever
// get the palette's first colors, and the rest are Other. A click on a bar's segment opens the board
// with the tasks it counts: those that loop (or Other) closed in that bucket.

import { BarChart } from '@mantine/charts';
import { Anchor, Group, Paper, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { Link } from 'react-router';
import { formatCount, formatHours } from '../lib/reporting';
import { BUCKET_TEXT, nextBucket } from '../lib/taskMetrics';
import { loopBucketLabel, loopName, type LoopRow, type TaskLoopMetrics } from '../lib/taskLoops';
import { nonZeroTooltip } from './NonZeroTooltip';
import { SortTh, useTableSort } from './SortTh';
import { RelativeTime } from './Time';

const NUMERIC = { fontVariantNumeric: 'tabular-nums' } as const;
const n = (v: number) => v.toLocaleString();

const BAR_LOOK = {
  strokeDasharray: '0',
  tooltipAnimationDuration: 120,
  barProps: { stroke: 'var(--mantine-color-body)', strokeWidth: 1 },
} as const;

function Swatch({ color }: { color: string }) {
  return <span aria-hidden className="am-tm-swatch" style={{ background: color }} />;
}

/** Points (or tasks) closed per hour of the loop's runs: "2.4", "0.3", or a dash with no run time. */
function perRunHour(r: LoopRow): string {
  const hours = r.runSeconds / 3600;
  if (!r.closed || hours < 0.05) return '–';
  const v = r.closed / hours;
  return v < 0.05 ? '< 0.1' : v < 10 ? v.toFixed(1) : String(Math.round(v));
}

function tokensCell(r: LoopRow) {
  if (r.tokens === null) {
    return (
      <Tooltip label="Its runs in this period were before tokens were counted by day">
        <Text span size="sm" c="dimmed">
          –
        </Text>
      </Tooltip>
    );
  }
  const text = formatCount(r.tokens);
  return r.tokensPartial ? (
    <Tooltip label="Some of its days in this period were before tokens were counted by day: the real number is higher">
      <Text span size="sm">
        {text}+
      </Text>
    </Tooltip>
  ) : (
    text
  );
}

/** A segment of the chart: the tasks a series (a loop's id, or OTHER) closed from `from` up to `to`. */
export interface LoopSegment {
  series: string;
  from: number;
  to: number;
}

export function TaskLoops({ lm, days, periodText, onSegment }: { lm: TaskLoopMetrics; days: number; periodText: string; onSegment?: (s: LoopSegment) => void }) {
  const points = lm.measure === 'points';
  const what = points ? 'points' : 'tasks';
  const colorOf = new Map(lm.series.map((s) => [s.key, s.color]));
  const per = BUCKET_TEXT[lm.unit];
  const data = lm.buckets.map((b) => ({ when: loopBucketLabel(b.from, lm.unit, days), ...Object.fromEntries(lm.series.map((s) => [s.key, b.counts[s.key] ?? 0])) }));
  const closed = lm.closedByLoops + lm.closedByOthers;
  const series = lm.series.map((s) => ({ name: s.key, label: s.label, color: s.color }));
  const { rows, sort } = useTableSort(lm.rows, {
    loop: (r) => loopName(r.loop),
    closed: (r) => r.closed,
    perHour: (r) => (r.closed && r.runSeconds / 3600 >= 0.05 ? r.closed / (r.runSeconds / 3600) : null),
    doing: (r) => r.doing || null,
    runs: (r) => r.runs,
    runTime: (r) => r.runSeconds || null,
    tokens: (r) => r.tokens,
    perPoint: (r) => (r.tokens !== null && r.closed ? r.tokens / r.closed : null),
    last: (r) => r.lastClosed || null,
  });
  return (
    <Paper withBorder p="md" radius="md" mb="md">
      <Stack gap={4} mb="sm">
        <Title order={2} size="h5">
          Loops
        </Title>
        <Text size="xs" c="dimmed">
          What each loop closed in the last {periodText}{points ? ', in effort points' : ''}, what it's on now, and the run time and tokens it took. A task is a loop's when a run of it moved
          the task or reported a commit for it, when its file says so (<code>Loop: boss</code>), or when its commit is one the loop reported.
        </Text>
      </Stack>
      {closed > 0 && (
        <>
          <Text size="sm" fw={600} mt="xs">
            {points ? 'Points closed' : 'Closed'} per {per}, by loop
            {onSegment && (
              <Text span size="xs" c="dimmed" fw={400}>
                {' '}
                · click a segment to see its tasks
              </Text>
            )}
          </Text>
          <BarChart
            h={220}
            data={data}
            dataKey="when"
            type="stacked"
            series={series}
            withLegend
            legendProps={{ verticalAlign: 'top', height: 40 }}
            valueFormatter={n}
            gridAxis="y"
            yAxisProps={{ allowDecimals: false }}
            xAxisProps={{ interval: 'equidistantPreserveStart', minTickGap: 24 }}
            maxBarWidth={24}
            {...BAR_LOOK}
            barProps={(s) => ({
              ...BAR_LOOK.barProps,
              ...(onSegment && {
                className: 'am-tl-segment',
                onClick: (_d: unknown, i: number) => {
                  const b = lm.buckets[i];
                  if (b && (b.counts[s.name] ?? 0) > 0) onSegment({ series: s.name, from: b.from, to: nextBucket(b.from, lm.unit) });
                },
              }),
            })}
            tooltipProps={nonZeroTooltip(series, n, (sum) => `${n(sum)} ${sum === 1 ? what.slice(0, -1) : what}`)}
            mb="md"
          />
        </>
      )}
      {lm.rows.length === 0 ? (
        <Text size="sm" c="dimmed" py="md" ta="center">
          No loop ran or closed a task in the last {periodText}.
        </Text>
      ) : (
        <Table.ScrollContainer minWidth={720} type="native">
          <Table fz="sm" verticalSpacing={6} highlightOnHover aria-label="Loops by tasks closed">
            <Table.Thead>
              <Table.Tr>
                <SortTh sort={sort} col="loop">
                  Loop
                </SortTh>
                <SortTh sort={sort} col="closed" ta="right">
                  {points ? 'Points closed' : 'Closed'}
                </SortTh>
                <SortTh sort={sort} col="perHour" ta="right">
                  <Tooltip label={`${points ? 'Effort points' : 'Tasks'} closed per hour its runs took`}>
                    <span>Per run hour</span>
                  </Tooltip>
                </SortTh>
                <SortTh sort={sort} col="doing" ta="right">
                  In progress
                </SortTh>
                <SortTh sort={sort} col="runs" ta="right">
                  Runs
                </SortTh>
                <SortTh sort={sort} col="runTime" ta="right">
                  Run time
                </SortTh>
                <SortTh sort={sort} col="tokens" ta="right">
                  Tokens
                </SortTh>
                <SortTh sort={sort} col="perPoint" ta="right">
                  Tokens per {points ? 'point' : 'task'}
                </SortTh>
                <SortTh sort={sort} col="last" ta="right">
                  Last closed
                </SortTh>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r) => (
                <Table.Tr key={r.loop.id}>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}>
                    <Group gap={6} wrap="nowrap">
                      <Swatch color={colorOf.get(r.loop.id) ?? 'var(--am-series-other)'} />
                      <Anchor component={Link} to={`/loops?${new URLSearchParams({ ...(r.loop.project ? { project: r.loop.project } : {}), id: r.loop.id })}`} size="sm">
                        {loopName(r.loop)}
                      </Anchor>
                    </Group>
                  </Table.Td>
                  <Table.Td ta="right" style={NUMERIC} fw={r.closed ? 600 : undefined}>
                    {points ? (
                      <Tooltip label={`${r.closedTasks === 1 ? '1 task' : `${n(r.closedTasks)} tasks`}`}>
                        <span>{n(r.closed)}</span>
                      </Tooltip>
                    ) : (
                      n(r.closed)
                    )}
                  </Table.Td>
                  <Table.Td ta="right" style={NUMERIC}>
                    {perRunHour(r)}
                  </Table.Td>
                  <Table.Td ta="right" style={NUMERIC}>
                    {r.doing ? n(r.doing) : '–'}
                  </Table.Td>
                  <Table.Td ta="right" style={NUMERIC}>
                    {n(r.runs)}
                  </Table.Td>
                  <Table.Td ta="right" style={NUMERIC}>
                    {r.runSeconds > 0 ? formatHours(r.runSeconds / 3600) : '–'}
                  </Table.Td>
                  <Table.Td ta="right" style={NUMERIC}>
                    {tokensCell(r)}
                  </Table.Td>
                  <Table.Td ta="right" style={NUMERIC}>
                    {r.tokens !== null && r.closed ? `${formatCount(r.tokens / r.closed)}${r.tokensPartial ? '+' : ''}` : '–'}
                  </Table.Td>
                  <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
                    {r.lastClosed ? <RelativeTime iso={new Date(r.lastClosed).toISOString()} size="sm" c="dimmed" /> : '–'}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      {lm.closedByOthers > 0 && (
        <Text size="xs" c="dimmed" mt="xs">
          Closed outside a loop: {n(lm.closedByOthers)} {what} ({lm.others.map((o) => `${o.name} ${n(o.closed)}`).join(', ')}).
        </Text>
      )}
    </Paper>
  );
}

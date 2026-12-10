// One performance session: what it ran on, its numbers, and how they moved over the run.

import '@mantine/charts/styles.css';

import { LineChart, type LineChartSeries } from '@mantine/charts';
import { LIMITS, PERF_SAMPLE_DAYS, perfSessionStatus, perfStats, type PerfErrorSeen, type PerfHitch, type PerfSessionDetailResponse } from '@agent-manager-delux/shared';
import { Alert, Anchor, Badge, Code, Group, SimpleGrid, Stack, Table, Text } from '@mantine/core';
import { IconAlertTriangle, IconInfoCircle } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { JsonBlock } from '../components/JsonBlock';
import { MachineName, machineLabel } from '../components/MachineName';
import { PageHeader } from '../components/PageHeader';
import { SortTh, useTableSort } from '../components/SortTh';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { api } from '../lib/api';
import {
  BOUND_LABEL,
  byScene,
  chartPoints,
  formatClock,
  formatDuration,
  formatFps,
  formatMb,
  formatMs,
  formatRate,
  hardwareLine,
  metricNames,
  type ChartPoint,
  type SceneRow,
} from '../lib/perf';
import { formatAbsolute } from '../lib/time';
import { usePolling } from '../lib/usePolling';
import { PerfStatusBadge, Section, Stat } from './PerformancePage';

const NUMERIC = { fontVariantNumeric: 'tabular-nums' } as const;
const FIRST = 'var(--am-series-1)';
const SECOND = 'var(--am-series-2)';
const THIRD = 'var(--am-series-3)';

/** One measure over the run. Each chart has its own scale: FPS, milliseconds and megabytes don't share an axis. */
function Trend({
  title,
  description,
  points,
  series,
  format,
}: {
  title: string;
  description?: string;
  points: ChartPoint[];
  series: LineChartSeries[];
  format: (v: number) => string;
}) {
  const present = series.filter((s) => points.some((p) => p[s.name] !== undefined));
  if (present.length === 0) return null;
  return (
    <Section title={title} description={description}>
      <LineChart
        h={220}
        data={points}
        dataKey="time"
        series={present}
        curveType="linear"
        withDots={false}
        strokeWidth={2}
        connectNulls={false}
        withLegend={present.length > 1}
        legendProps={{ verticalAlign: 'top', height: 32 }}
        valueFormatter={format}
        gridAxis="x"
        strokeDasharray="0"
        tooltipAnimationDuration={120}
        xAxisProps={{ minTickGap: 48 }}
        yAxisProps={{ width: 64, domain: [0, 'auto'] }}
      />
    </Section>
  );
}

const plain = (v: number) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : String(Math.round(v * 100) / 100));

export function PerfSessionPage() {
  const [params] = useSearchParams();
  const id = params.get('id') ?? '';
  // Set after the owner renames the machine here, until the next refresh brings it.
  const [renamed, setNames] = useState<Record<string, string> | undefined>(undefined);
  const { data, error, updatedAt, refresh } = usePolling<PerfSessionDetailResponse>(`perf-session:${id}`, (signal) => api.perfSession(id, signal), {
    intervalMs: 15_000,
    quietStatuses: [400, 404],
  });
  const charts = useMemo(
    () =>
      data
        ? {
            points: chartPoints(data.samples),
            scenes: byScene(data.samples),
            metrics: metricNames(data.samples),
          }
        : null,
    [data],
  );

  if (!data || !charts) {
    return (
      <>
        <PageHeader title="Game session" />
        {error ? <LoadError message={error.message} onRetry={error.status === 404 ? undefined : refresh} /> : <TableSkeleton rows={8} />}
      </>
    );
  }

  const { session, samples } = data;
  const stats = perfStats(session.totals);
  const status = perfSessionStatus(session, Date.parse(data.now));
  const names = renamed ?? data.machineNames;
  const errors = session.errors ?? [];
  const crash = session.crash;
  const hardware = hardwareLine(session);
  const { points, scenes, metrics } = charts;
  // Where the average frame's time went: "the GPU (21.0 ms of the average frame; game thread 9.0 ms, render thread 10.0 ms)".
  const threads = [
    { name: 'cpu', label: 'CPU', ms: stats.cpuMs },
    { name: 'game', label: 'game thread', ms: stats.gameMs },
    { name: 'render', label: 'render thread', ms: stats.renderMs },
    { name: 'gpu', label: 'GPU', ms: stats.gpuMs },
  ].filter((p) => p.ms !== null);
  const boundMs = threads.find((p) => p.name === stats.bound)?.ms;
  const others = threads.filter((p) => p.name !== stats.bound).map((p) => `${p.label} ${formatMs(p.ms)}`);
  const hitches = session.worstHitches ?? [];
  // A thread-split engine's lines replace the single CPU line, so each color means one thing.
  const split = stats.gameMs !== null || stats.renderMs !== null;

  return (
    <>
      <PageHeader title={`${session.game}${session.build ? ` ${session.build}` : ''} on ${machineLabel(session.machine, names)}`}>
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        <Anchor component={Link} to="/performance" size="sm">
          All sessions
        </Anchor>
      </PageHeader>

      <Group gap="xs" mb="md" wrap="wrap">
        <PerfStatusBadge status={status} size="md" />
        <Text size="sm" c="dimmed">
          <MachineName machine={session.machine} names={names} editable onRenamed={setNames} size="sm" /> · {session.kind === 'test' ? 'test run · ' : ''}Started {formatAbsolute(session.startedAt)} · last heard from <RelativeTime iso={session.lastSeen} c="dimmed" /> · key {session.keyName}
        </Text>
        {hardware && (
          <Text size="sm" w="100%">
            {hardware}
          </Text>
        )}
        {(stats.bound || session.loadSeconds != null) && (
          <Text size="sm" w="100%">
            {stats.bound && (
              <>
                Limited by <b>{BOUND_LABEL[stats.bound]}</b>: {formatMs(boundMs)} of the average frame ({others.join(', ')}).
              </>
            )}
            {session.loadSeconds != null && ` Took ${formatDuration(session.loadSeconds)} to load.`}
          </Text>
        )}
      </Group>

      {crash && (
        <Alert variant="light" color="red" icon={<IconAlertTriangle size={18} />} title={`Crashed${crash.t != null ? ` at ${formatClock(crash.t)}` : ''}${crash.scene ? ` in ${crash.scene}` : ''}`} mb="md">
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
            {crash.reason}
          </Text>
          {crash.callstack && (
            <Code block mt="xs" style={{ maxHeight: 360, overflow: 'auto', whiteSpace: 'pre' }}>
              {crash.callstack}
            </Code>
          )}
          <Group gap="sm" mt="xs">
            <Text size="xs" c="dimmed">
              Reported {formatAbsolute(crash.reportedAt)}
            </Text>
            {crash.crashId && (
              <Anchor component={Link} to={`/performance/crash?id=${encodeURIComponent(crash.crashId)}`} size="xs">
                Open the crash: breadcrumbs, log and what you were doing
              </Anchor>
            )}
          </Group>
        </Alert>
      )}
      {status === 'lost' && (
        <Alert variant="light" color="orange" icon={<IconInfoCircle size={18} />} mb="md">
          This run stopped sending without ending. It was killed, lost its connection, or crashed and the game didn&apos;t report it on the next launch.
        </Alert>
      )}

      <SimpleGrid cols={{ base: 2, sm: 3, lg: 6 }} spacing="sm" mb="md">
        <Stat label="Average FPS" value={formatFps(stats.avgFps)} note={stats.frameMsAvg !== null ? `${formatMs(stats.frameMsAvg)} a frame` : undefined} />
        <Stat label="95th percentile frame" value={formatMs(stats.frameMsP95)} />
        <Stat label="99th percentile frame" value={formatMs(stats.frameMsP99)} />
        <Stat label="Slowest frame" value={formatMs(stats.frameMsMax)} />
        <Stat label="Hitches a minute" value={formatRate(stats.hitchesPerMinute)} note={`${stats.hitches.toLocaleString()} in all`} />
        <Stat
          label="Peak memory"
          value={formatMb(stats.memoryMbMax)}
          note={stats.vramMbMax !== null ? `${formatMb(stats.vramMbMax)} video memory` : undefined}
        />
      </SimpleGrid>

      {stats.samples === 0 ? (
        <EmptyState title="No samples yet">The session has started but hasn&apos;t sent any measurements.</EmptyState>
      ) : samples.length === 0 ? (
        <Alert variant="light" color="blue" icon={<IconInfoCircle size={18} />}>
          The charts for this session are gone: samples are kept {PERF_SAMPLE_DAYS} days. The numbers above, from {formatDuration(stats.seconds)} of
          measurements, stay.
        </Alert>
      ) : (
        <Stack gap="md">
          {data.truncated && (
            <Alert variant="light" color="blue" icon={<IconInfoCircle size={18} />}>
              This session has more samples than one page holds: the charts show the latest {samples.length.toLocaleString()}. The numbers above cover all of
              it.
            </Alert>
          )}
          <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
            <Trend
              title="Frames per second"
              description="Higher is better. The bottom axis is time into the session."
              points={points}
              series={[{ name: 'fps', label: 'FPS', color: FIRST }]}
              format={(v) => `${formatFps(v)} FPS`}
            />
            <Trend
              title="Frame time"
              description="Lower is better. The 99th percentile is where stutter shows before the average moves."
              points={points}
              series={[
                { name: 'frameMsP50', label: 'Median', color: FIRST },
                { name: 'frameMsP99', label: '99th percentile', color: SECOND },
              ]}
              format={formatMs}
            />
            <Trend
              title={split ? 'Game thread, render thread and GPU time' : 'CPU and GPU time'}
              description="Average per frame. The largest one is what holds the frame rate back."
              points={points}
              series={[
                ...(split ? [] : [{ name: 'cpuMs', label: 'CPU', color: FIRST }]),
                { name: 'gameMs', label: 'Game thread', color: FIRST },
                { name: 'renderMs', label: 'Render thread', color: THIRD },
                { name: 'gpuMs', label: 'GPU', color: SECOND },
              ]}
              format={formatMs}
            />
            <Trend
              title="Memory"
              description="A line that only climbs is a leak."
              points={points}
              series={[
                { name: 'memoryMb', label: 'Memory', color: FIRST },
                { name: 'vramMb', label: 'Video memory', color: SECOND },
              ]}
              format={formatMb}
            />
            <Trend title="Ping" points={points} series={[{ name: 'pingMs', label: 'Ping', color: FIRST }]} format={formatMs} />
            <Trend title="Draw calls" points={points} series={[{ name: 'drawCalls', label: 'Draw calls', color: FIRST }]} format={plain} />
            {metrics.map((name) => (
              <Trend
                key={name}
                title={name}
                description="A custom metric the game sends."
                points={points}
                series={[{ name: `m:${name}`, label: name, color: FIRST }]}
                format={plain}
              />
            ))}
          </SimpleGrid>

          {(scenes.length > 1 || scenes[0]?.scene !== '(no scene)') && (
            <Section title="Scenes" description="How each level, scene or menu ran, slowest first.">
              <ScenesTable scenes={scenes} />
            </Section>
          )}
        </Stack>
      )}

      {hitches.length > 0 && (
        <Stack mt="md">
          <Section
            title="Worst hitches"
            description={`The slowest single frames the game reported, worst first${hitches.length >= LIMITS.perfHitchesKept ? ` (the worst ${LIMITS.perfHitchesKept})` : ''}. The thread with the most time in the frame is the one to look at.`}
          >
            <HitchesTable hitches={hitches} />
          </Section>
        </Stack>
      )}

      {(errors.length > 0 || stats.errors + stats.ensures > 0) && (
        <Stack mt="md">
          <Section
            title="Errors"
            description={`${stats.errors.toLocaleString()} error${stats.errors === 1 ? '' : 's'} and ${stats.ensures.toLocaleString()} failed check${stats.ensures === 1 ? '' : 's'} (ensures) logged. Each message is listed once, in the order first logged${errors.length >= LIMITS.perfErrorsKept ? ` (the first ${LIMITS.perfErrorsKept})` : ''}.`}
          >
            {errors.length === 0 ? (
              <Text size="sm" c="dimmed">
                The game counted them but didn&apos;t send the messages.
              </Text>
            ) : (
              <ErrorsTable errors={errors} />
            )}
          </Section>
        </Stack>
      )}

      {Object.keys(session.details).length > 0 && (
        <Stack mt="md">
          <Section title="Details" description="Everything else the game sent about this run.">
            <JsonBlock value={session.details} />
          </Section>
        </Stack>
      )}
    </>
  );
}

function ScenesTable({ scenes }: { scenes: SceneRow[] }) {
  const { rows, sort } = useTableSort(scenes, {
    scene: (r) => r.scene,
    time: (r) => r.stats.seconds,
    fps: (r) => r.stats.avgFps,
    p95: (r) => r.stats.frameMsP95,
    p99: (r) => r.stats.frameMsP99,
    max: (r) => r.stats.frameMsMax,
    hitches: (r) => r.stats.hitchesPerMinute,
    memory: (r) => r.stats.memoryMbMax,
  });
  return (
    <Table.ScrollContainer minWidth={760} type="native">
      <Table fz="sm" verticalSpacing={4} aria-label="Performance by scene">
        <Table.Thead>
          <Table.Tr>
            <SortTh sort={sort} col="scene">
              Scene
            </SortTh>
            <SortTh sort={sort} col="time" ta="right">
              Time
            </SortTh>
            <SortTh sort={sort} col="fps" ta="right">
              Avg FPS
            </SortTh>
            <SortTh sort={sort} col="p95" ta="right">
              p95 frame
            </SortTh>
            <SortTh sort={sort} col="p99" ta="right">
              p99 frame
            </SortTh>
            <SortTh sort={sort} col="max" ta="right">
              Slowest frame
            </SortTh>
            <SortTh sort={sort} col="hitches" ta="right">
              Hitches/min
            </SortTh>
            <SortTh sort={sort} col="memory" ta="right">
              Peak memory
            </SortTh>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={NUMERIC}>
          {rows.map((r) => (
            <Table.Tr key={r.scene}>
              <Table.Td>{r.scene}</Table.Td>
              <Table.Td ta="right">{formatDuration(r.stats.seconds)}</Table.Td>
              <Table.Td ta="right">{formatFps(r.stats.avgFps)}</Table.Td>
              <Table.Td ta="right">{formatMs(r.stats.frameMsP95)}</Table.Td>
              <Table.Td ta="right">{formatMs(r.stats.frameMsP99)}</Table.Td>
              <Table.Td ta="right">{formatMs(r.stats.frameMsMax)}</Table.Td>
              <Table.Td ta="right">{formatRate(r.stats.hitchesPerMinute)}</Table.Td>
              <Table.Td ta="right">{formatMb(r.stats.memoryMbMax)}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function HitchesTable({ hitches }: { hitches: PerfHitch[] }) {
  const { rows, sort } = useTableSort(hitches, {
    at: (h) => h.t,
    scene: (h) => h.scene,
    frame: (h) => h.frameMs,
    game: (h) => h.gameMs,
    render: (h) => h.renderMs,
    gpu: (h) => h.gpuMs,
  });
  return (
    <Table.ScrollContainer minWidth={640} type="native">
      <Table fz="sm" verticalSpacing={4} aria-label="Worst hitches">
        <Table.Thead>
          <Table.Tr>
            <SortTh sort={sort} col="at">
              At
            </SortTh>
            <SortTh sort={sort} col="scene">
              Scene
            </SortTh>
            <SortTh sort={sort} col="frame" ta="right">
              Frame
            </SortTh>
            <SortTh sort={sort} col="game" ta="right">
              Game thread
            </SortTh>
            <SortTh sort={sort} col="render" ta="right">
              Render thread
            </SortTh>
            <SortTh sort={sort} col="gpu" ta="right">
              GPU
            </SortTh>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={NUMERIC}>
          {rows.map((h) => (
            <Table.Tr key={h.t}>
              <Table.Td>{formatClock(h.t)}</Table.Td>
              <Table.Td>{h.scene ?? '–'}</Table.Td>
              <Table.Td ta="right">{formatMs(h.frameMs)}</Table.Td>
              <Table.Td ta="right">{formatMs(h.gameMs)}</Table.Td>
              <Table.Td ta="right">{formatMs(h.renderMs)}</Table.Td>
              <Table.Td ta="right">{formatMs(h.gpuMs)}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function ErrorsTable({ errors }: { errors: PerfErrorSeen[] }) {
  const { rows, sort } = useTableSort(errors, {
    at: (e) => e.t,
    kind: (e) => e.kind,
    scene: (e) => e.scene,
    message: (e) => e.message,
    times: (e) => e.count,
  });
  return (
    <Table.ScrollContainer minWidth={600} type="native">
      <Table fz="sm" verticalSpacing={4} aria-label="Errors">
        <Table.Thead>
          <Table.Tr>
            <SortTh sort={sort} col="at">
              First at
            </SortTh>
            <SortTh sort={sort} col="kind">
              Kind
            </SortTh>
            <SortTh sort={sort} col="scene">
              Scene
            </SortTh>
            <SortTh sort={sort} col="message">
              Message
            </SortTh>
            <SortTh sort={sort} col="times" ta="right">
              Times
            </SortTh>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((e) => (
            <Table.Tr key={`${e.kind}:${e.message}`}>
              <Table.Td style={NUMERIC}>{formatClock(e.t)}</Table.Td>
              <Table.Td>
                <Badge color={e.kind === 'warning' ? 'yellow' : e.kind === 'ensure' ? 'orange' : 'red'} variant="light" radius="sm" tt="none" size="sm">
                  {e.kind}
                </Badge>
              </Table.Td>
              <Table.Td>{e.scene ?? '–'}</Table.Td>
              <Table.Td style={{ overflowWrap: 'anywhere' }}>
                <Code style={{ whiteSpace: 'pre-wrap' }}>{e.message}</Code>
              </Table.Td>
              <Table.Td ta="right" style={NUMERIC}>
                {e.count.toLocaleString()}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

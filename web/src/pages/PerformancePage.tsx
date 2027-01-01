// The Runtime tab: how the games we build ran, on every machine that sent data.
// Sessions compared by machine, build or GPU, then every session; a row opens its charts.

import '@mantine/charts/styles.css';

import { BarChart } from '@mantine/charts';
import {
  PERF_SAMPLE_DAYS,
  mergePerfTotals,
  perfSessionStatus,
  perfStats,
  type PerfSession,
  type PerfSessionStatus,
  type PerfSessionsResponse,
  type PerfStats,
} from '@agent-manager-delux/shared';
import { Alert, Anchor, Badge, Button, Group, Paper, SegmentedControl, Select, SimpleGrid, Stack, Switch, Table, Text, Title, Tooltip } from '@mantine/core';
import { IconInfoCircle, IconKey } from '@tabler/icons-react';
import { createColumnHelper, getCoreRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { DataTable } from '../components/DataTable';
import { GameSections } from '../components/GameSections';
import { machineLabel } from '../components/MachineName';
import { MergeMachines } from '../components/MergeMachines';
import { PageHeader } from '../components/PageHeader';
import { SortTh, useTableSort } from '../components/SortTh';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { StackScroll } from '../components/StackScroll';
import { api } from '../lib/api';
import {
  BOUND_SHORT,
  GROUP_BY,
  GROUP_LABEL,
  distinct,
  filterSessions,
  formatDuration,
  formatFps,
  formatMb,
  formatMs,
  formatRate,
  groupSessions,
  type GroupBy,
  type GroupRow,
} from '../lib/perf';
import { useSortParam, useUrlState } from '../lib/urlState';
import { usePolling } from '../lib/usePolling';
import { spelledAs, usePageProjects } from '../lib/siteProject';

const WINDOWS = [
  { value: '1', label: '24 hours' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '365', label: '1 year' },
];

const NUMERIC = { fontVariantNumeric: 'tabular-nums' } as const;

export function Section({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap={4} mb="sm">
        <Title order={2} size="h5">
          {title}
        </Title>
        {description && (
          <Text size="xs" c="dimmed">
            {description}
          </Text>
        )}
      </Stack>
      {children}
    </Paper>
  );
}

export function Stat({ label, value, note }: { label: string; value: string; note?: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Text size="sm" c="dimmed">
        {label}
      </Text>
      <Text fz={30} fw={650} lh={1.25}>
        {value}
      </Text>
      <Text size="xs" c="dimmed" mih={18}>
        {note}
      </Text>
    </Paper>
  );
}

const STATUS: Record<PerfSessionStatus, { label: string; color: string; tip: string }> = {
  running: { label: 'Running', color: 'teal', tip: 'Still sending.' },
  ended: { label: 'Ended', color: 'gray', tip: 'Closed normally.' },
  crashed: { label: 'Crashed', color: 'red', tip: 'The game reported that this run crashed.' },
  lost: {
    label: 'No clean exit',
    color: 'orange',
    tip: "Stopped sending without ending: it was killed, lost its connection, or crashed and the game didn't report it.",
  },
};

/** How a run went: running, ended, crashed, or stopped without ending. */
export function PerfStatusBadge({ status, size = 'sm' }: { status: PerfSessionStatus; size?: 'sm' | 'md' }) {
  const s = STATUS[status];
  return (
    <Tooltip label={s.tip} multiline maw={300}>
      <Badge color={s.color} variant="light" radius="sm" tt="none" size={size} style={{ flexShrink: 0, minWidth: 'max-content' }}>
        {s.label}
      </Badge>
    </Tooltip>
  );
}

function Tiles({ sessions, stats }: { sessions: Row[]; stats: PerfStats }) {
  const machines = new Set(sessions.map((s) => s.machine)).size;
  const crashed = sessions.filter((s) => s.status === 'crashed').length;
  const lost = sessions.filter((s) => s.status === 'lost').length;
  return (
    <SimpleGrid cols={{ base: 2, sm: 3, lg: 6 }} spacing="sm" mb="md">
      <Stat label="Sessions" value={String(sessions.length)} note={`on ${machines} machine${machines === 1 ? '' : 's'}`} />
      <Stat label="Time measured" value={formatDuration(stats.seconds)} />
      <Stat label="Average FPS" value={formatFps(stats.avgFps)} note={stats.frameMsAvg !== null ? `${formatMs(stats.frameMsAvg)} a frame` : undefined} />
      <Stat
        label="99th percentile frame"
        value={formatMs(stats.frameMsP99)}
        note={stats.frameMsMax !== null ? `slowest ${formatMs(stats.frameMsMax)}` : undefined}
      />
      <Stat label="Hitches a minute" value={formatRate(stats.hitchesPerMinute)} note={`${stats.hitches.toLocaleString()} in all`} />
      <Stat
        label="Crashes"
        value={String(crashed)}
        note={`${lost} with no clean exit · ${stats.errors.toLocaleString()} error${stats.errors === 1 ? '' : 's'}, ${stats.ensures.toLocaleString()} ensure${stats.ensures === 1 ? '' : 's'}`}
      />
    </SimpleGrid>
  );
}

const TOP_GROUPS = 12;

function Compare({ rows, by, onBy, merge }: { rows: GroupRow[]; by: GroupBy; onBy: (by: GroupBy) => void; merge: ReactNode }) {
  // Sessions arrive with machines already named (see PerformancePage), so ids that share a name are one row.
  const charted = rows.filter((r) => r.stats.avgFps !== null).slice(0, TOP_GROUPS);
  const data = charted.map((r) => ({
    name: r.name,
    fps: Number((r.stats.avgFps ?? 0).toFixed(1)),
  }));
  const { rows: sorted, sort } = useTableSort(rows, {
    name: (r) => r.name,
    sessions: (r) => r.sessions,
    machines: (r) => r.machines,
    crashes: (r) => r.crashes,
    errors: (r) => r.stats.errors + r.stats.ensures,
    time: (r) => r.stats.seconds,
    fps: (r) => r.stats.avgFps,
    p95: (r) => r.stats.frameMsP95,
    p99: (r) => r.stats.frameMsP99,
    max: (r) => r.stats.frameMsMax,
    hitches: (r) => r.stats.hitchesPerMinute,
    memory: (r) => r.stats.memoryMbMax,
  });
  return (
    <Section
      title={`By ${GROUP_LABEL[by].toLowerCase()}`}
      description={`Average FPS, slowest first${rows.length > charted.length ? ` (the chart shows ${charted.length} of ${rows.length})` : ''}. The table has the rest of the numbers.`}
    >
      <Group gap="sm" mb="sm">
        <SegmentedControl
          aria-label="Compare by"
          size="xs"
          data={GROUP_BY.map((g) => ({ value: g, label: GROUP_LABEL[g] }))}
          value={by}
          onChange={(v) => onBy(v as GroupBy)}
        />
        {by === 'machine' && merge}
      </Group>
      {data.length > 0 && (
        <BarChart
          h={Math.max(120, data.length * 34 + 30)}
          data={data}
          dataKey="name"
          orientation="vertical"
          series={[{ name: 'fps', label: 'Average FPS', color: 'var(--am-series-1)' }]}
          valueFormatter={(v) => `${formatFps(v)} FPS`}
          gridAxis="x"
          yAxisProps={{ width: 170 }}
          maxBarWidth={24}
          strokeDasharray="0"
          tooltipAnimationDuration={120}
          barProps={{ radius: [0, 4, 4, 0] }}
        />
      )}
      <StackScroll minWidth={940}>
        <Table mt="sm" fz="sm" verticalSpacing={4} aria-label={`Performance by ${GROUP_LABEL[by].toLowerCase()}`}>
          <Table.Thead>
            <Table.Tr>
              <SortTh sort={sort} col="name">
                {GROUP_LABEL[by]}
              </SortTh>
              <SortTh sort={sort} col="sessions" ta="right">
                Sessions
              </SortTh>
              {by !== 'machine' && (
                <SortTh sort={sort} col="machines" ta="right">
                  Machines
                </SortTh>
              )}
              <SortTh sort={sort} col="crashes" ta="right">
                Crashes
              </SortTh>
              <SortTh sort={sort} col="errors" ta="right">
                Errors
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
            {sorted.map((r) => (
              <Table.Tr key={r.name}>
                <Table.Td>{r.name}</Table.Td>
                <Table.Td ta="right">{r.sessions}</Table.Td>
                {by !== 'machine' && <Table.Td ta="right">{r.machines}</Table.Td>}
                <Table.Td ta="right" c={r.crashes ? 'red' : undefined}>
                  {r.crashes}
                </Table.Td>
                <Table.Td ta="right">{(r.stats.errors + r.stats.ensures).toLocaleString()}</Table.Td>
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
      </StackScroll>
    </Section>
  );
}

interface Row extends PerfSession {
  stats: PerfStats;
  status: PerfSessionStatus;
  /** The machine's nickname, or its name. */
  machineName: string;
}

const col = createColumnHelper<Row>();
const right = (text: string) => (
  <Text size="sm" ta="right" style={NUMERIC}>
    {text}
  </Text>
);
/** Sorts sessions that never measured a value after the ones that did. */
const orLast = (v: number | null) => v ?? Number.POSITIVE_INFINITY;

const columns = [
  col.accessor((r) => Date.parse(r.startedAt), {
    id: 'started',
    header: 'Started',
    cell: ({ row }) => (
      <Group gap={6} wrap="nowrap">
        <RelativeTime iso={row.original.startedAt} />
        {row.original.status !== 'ended' && <PerfStatusBadge status={row.original.status} />}
      </Group>
    ),
  }),
  col.accessor('game', { header: 'Game', sortingFn: 'text' }),
  col.accessor((r) => r.build ?? '', {
    id: 'build',
    header: 'Build',
    sortingFn: 'text',
    cell: ({ getValue }) => getValue() || '–',
  }),
  col.accessor('machineName', { header: 'Machine', sortingFn: 'text' }),
  col.accessor((r) => r.gpu ?? '', {
    id: 'gpu',
    header: 'GPU',
    sortingFn: 'text',
    cell: ({ getValue }) => (
      <Text size="sm" truncate="end" maw={200} title={getValue()}>
        {getValue() || '–'}
      </Text>
    ),
  }),
  col.accessor((r) => r.stats.seconds, {
    id: 'time',
    header: 'Time',
    cell: ({ getValue }) => right(formatDuration(getValue())),
  }),
  col.accessor((r) => orLast(r.stats.avgFps), {
    id: 'fps',
    header: 'Avg FPS',
    sortDescFirst: false,
    cell: ({ row }) => right(formatFps(row.original.stats.avgFps)),
  }),
  col.accessor((r) => r.stats.frameMsP95 ?? -1, {
    id: 'p95',
    header: 'p95 frame',
    cell: ({ row }) => right(formatMs(row.original.stats.frameMsP95)),
  }),
  col.accessor((r) => r.stats.frameMsP99 ?? -1, {
    id: 'p99',
    header: 'p99 frame',
    cell: ({ row }) => right(formatMs(row.original.stats.frameMsP99)),
  }),
  col.accessor((r) => r.stats.frameMsMax ?? -1, {
    id: 'max',
    header: 'Slowest',
    cell: ({ row }) => right(formatMs(row.original.stats.frameMsMax)),
  }),
  col.accessor((r) => r.stats.hitchesPerMinute ?? -1, {
    id: 'hitches',
    header: 'Hitches/min',
    cell: ({ row }) => right(formatRate(row.original.stats.hitchesPerMinute)),
  }),
  col.accessor((r) => r.stats.errors + r.stats.ensures, {
    id: 'errors',
    header: 'Errors',
    cell: ({ getValue }) => right(getValue().toLocaleString()),
  }),
  col.accessor((r) => (r.stats.bound ? BOUND_SHORT[r.stats.bound] : ''), {
    id: 'bound',
    header: 'Limited by',
    sortingFn: 'text',
    cell: ({ getValue }) => getValue() || '–',
  }),
  col.accessor((r) => r.stats.memoryMbMax ?? -1, {
    id: 'memory',
    header: 'Peak memory',
    cell: ({ row }) => right(formatMb(row.original.stats.memoryMbMax)),
  }),
];

function Sessions({ rows }: { rows: Row[] }) {
  const navigate = useNavigate();
  const [sorting, onSortingChange] = useSortParam('sort', [{ id: 'started', desc: true }]);
  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting },
    onSortingChange,
    getRowId: (r) => r.id,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableSortingRemoval: false,
  });
  return (
    <Section title="Sessions" description={`One run of a game on one machine. Open one for its charts, which are kept ${PERF_SAMPLE_DAYS} days.`}>
      <DataTable
        table={table}
        label="Performance sessions"
        minWidth={1240}
        pageSize={50}
        onRowClick={(row) => navigate(`/performance/session?id=${encodeURIComponent(row.original.id)}`)}
      />
    </Section>
  );
}

function HowToSend() {
  return (
    <>
      Games send it with two calls, described in{' '}
      <Anchor href="/performance.md" target="_blank" rel="noopener" size="sm">
        performance.md
      </Anchor>
      . Make a game key for them on the{' '}
      <Anchor component={Link} to="/keys" size="sm">
        Keys tab
      </Anchor>
      .
    </>
  );
}

export function PerformancePage() {
  const { params, update } = useUrlState();
  const days = WINDOWS.some((w) => w.value === params.get('days')) ? Number(params.get('days')) : 30;
  const by = (GROUP_BY as readonly string[]).includes(params.get('by') ?? '') ? (params.get('by') as GroupBy) : 'machine';
  const machine = params.get('machine');
  const build = params.get('build');

  const tests = params.get('tests') === '1';
  const { data, error, updatedAt, refresh } = usePolling<PerfSessionsResponse>(`perf:${days}:${tests}`, (signal) => api.perfSessions(days, signal, tests), {
    intervalMs: 30_000,
  });

  // Renames from the Merge dialog show at once, before the next poll brings them.
  const [renamed, setRenamed] = useState<Record<string, string> | undefined>();
  useEffect(() => setRenamed(undefined), [data?.machineNames]);
  const names = renamed ?? data?.machineNames;
  // A machine id with a name in the URL (an older link) filters by that name.
  const machineFilter = machine ? machineLabel(machine, names) : null;

  const games = useMemo(() => distinct(data?.sessions ?? [], 'game'), [data]);
  const game = spelledAs(params.get('game'), games);
  usePageProjects({ projects: games });

  const view = useMemo(() => {
    if (!data) return null;
    const nowMs = Date.parse(data.now);
    // Machines by their names: ids that share a name (one PC a game gave several ids) count as one machine.
    const named = data.sessions.map((s) => ({ ...s, machine: machineLabel(s.machine, names) }));
    const sessions = filterSessions(named, { game, machine: machineFilter, build });
    const rows: Row[] = sessions.map((s) => ({
      ...s,
      stats: perfStats(s.totals),
      status: perfSessionStatus(s, nowMs),
      machineName: s.machine,
    }));
    // Each filter lists what the other two leave, so a choice never leads to nothing.
    return {
      rows,
      groups: groupSessions(sessions, by),
      total: sessions.length ? perfStats(mergePerfTotals(sessions.map((s) => s.totals))) : null,
      machines: distinct(filterSessions(named, { game, machine: null, build }), 'machine'),
      builds: distinct(filterSessions(named, { game, machine: machineFilter, build: null }), 'build'),
    };
  }, [data, names, game, machineFilter, build, by]);

  const filter = (label: string, key: 'machine' | 'build', options: string[], value: string | null) => (
    <Select
      aria-label={label}
      placeholder={`All ${label.toLowerCase()}s`}
      data={(value && !options.includes(value) ? [value, ...options] : options).map((o) => ({
        value: o,
        label: o,
      }))}
      value={value}
      onChange={(v) => update({ [key]: v })}
      clearable
      searchable
      w={170}
    />
  );

  return (
    <>
      <GameSections />
      <PageHeader title="Game Performance">
        <Button component={Link} to="/keys" variant="subtle" size="compact-sm" leftSection={<IconKey size={16} />}>
          Manage game keys
        </Button>
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        {filter('Machine', 'machine', view?.machines ?? [], machineFilter)}
        {filter('Build', 'build', view?.builds ?? [], build)}
        <Switch label="Show test runs" checked={tests} onChange={(e) => update({ tests: e.currentTarget.checked ? '1' : null })} />
        <SegmentedControl aria-label="Time window" data={WINDOWS} value={String(days)} onChange={(value) => update({ days: value === '30' ? null : value })} />
      </PageHeader>
      {!data || !view ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={8} />
        )
      ) : data.sessions.length === 0 ? (
        <EmptyState title="No performance data yet">
          Nothing arrived in the last {days === 1 ? '24 hours' : `${days} days`}. <HowToSend />
        </EmptyState>
      ) : view.rows.length === 0 || !view.total ? (
        <EmptyState title="No sessions match these filters">Clear a filter, or pick another project at the top of the page, to see more.</EmptyState>
      ) : (
        <Stack gap="md">
          {data.truncated && (
            <Alert variant="light" color="blue" icon={<IconInfoCircle size={18} />}>
              There are more sessions in this window than fit on one page: these are the latest {data.sessions.length.toLocaleString()}. Pick a shorter window
              to see all of it.
            </Alert>
          )}
          <div>
            <Tiles sessions={view.rows} stats={view.total} />
            <Compare
              rows={view.groups}
              by={by}
              onBy={(v) => update({ by: v === 'machine' ? null : v })}
              merge={<MergeMachines sessions={data.sessions} names={names} onSaved={setRenamed} />}
            />
          </div>
          <Sessions rows={view.rows} />
        </Stack>
      )}
    </>
  );
}

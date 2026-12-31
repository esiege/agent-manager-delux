// The Reporting tab: where the agents' time and tokens go, split into technical and
// non-technical work, by kind of work, project, day, model and story.

import '@mantine/charts/styles.css';

import { BarChart, DonutChart } from '@mantine/charts';
import {
  CACHE_READ_FACTOR,
  WORK_GROUP_LABEL,
  WORK_TYPE_INFO,
  type ReportingResponse,
  type WorkGroup,
  type WorkType,
} from '@agent-manager-delux/shared';
import {
  Alert,
  Anchor,
  Badge,
  Box,
  ColorSwatch,
  Group,
  Paper,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Tabs,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import {
  IconArrowDownRight,
  IconArrowsExchange,
  IconArrowUpRight,
  IconBook,
  IconBrain,
  IconCategory,
  IconChevronDown,
  IconChevronRight,
  IconCoins,
  IconGauge,
  IconDatabase,
  IconDeviceDesktop,
  IconFlame,
  IconFolder,
  IconInfoCircle,
  IconLayoutDashboard,
  IconPlug,
  IconRepeat,
  type Icon,
} from '@tabler/icons-react';
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { createColumnHelper, getCoreRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table';
import { Area, AreaChart, ResponsiveContainer, Tooltip as ChartTooltip } from 'recharts';
import { useComputers } from '../components/ComputerUsage';
import { Computers } from '../components/Computers';
import { LoopCosts } from '../components/LoopCosts';
import { DataTable } from '../components/DataTable';
import { TokenUsage } from '../components/TokenUsage';
import { PageHeader } from '../components/PageHeader';
import { ReviewExportButton } from '../components/ReviewExport';
import { Jev } from '../components/Jev';
import { SortTh, useTableSort, type TableSort } from '../components/SortTh';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { UpdatedAgo } from '../components/Time';
import { api } from '../lib/api';
import { buildLoopCosts } from '../lib/loopCosts';
import {
  buildRate,
  buildReport,
  formatCount,
  formatHours,
  managerByFeature,
  MAX_TURN_HOURS,
  type Bucket,
  type GroupHours,
  type Rate,
  type RateSlice,
  type Report,
  type StoryRow,
  type TypeRow,
} from '../lib/reporting';
import { useSortParam, useUrlState } from '../lib/urlState';
import { usePolling } from '../lib/usePolling';
import { Efficiency } from '../components/Efficiency';

/** The page's period, in minutes: everything on the page covers the last this long. */
const PERIODS = [
  { value: '5', label: '5 min', text: '5 minutes' },
  { value: '15', label: '15 min', text: '15 minutes' },
  { value: '60', label: '1 hour', text: 'hour' },
  { value: '1440', label: '24 hours', text: '24 hours' },
  { value: '10080', label: '7 days', text: '7 days' },
  { value: '43200', label: '30 days', text: '30 days' },
  { value: '129600', label: '90 days', text: '90 days' },
  { value: '525600', label: '1 year', text: 'year' },
];
type Period = (typeof PERIODS)[number];
const DEFAULT_PERIOD = '43200';

/**
 * The page's subtabs, one report each, kept in the URL as `view` (none is the summary). A link
 * that highlights a section names its subtab too: `?view=loops` with `loop-cost-<id>`,
 * `?view=manager` with `manager`.
 */
const VIEWS = [
  { value: 'summary', label: 'Summary', icon: IconLayoutDashboard },
  { value: 'efficiency', label: 'Efficiency', icon: IconGauge },
  { value: 'tokens', label: 'Token usage', icon: IconCoins },
  { value: 'work', label: 'Kind of work', icon: IconCategory },
  { value: 'projects', label: 'Projects', icon: IconFolder },
  { value: 'models', label: 'Models', icon: IconBrain },
  { value: 'loops', label: 'Loops', icon: IconRepeat },
  { value: 'stories', label: 'Stories', icon: IconBook },
  { value: 'manager', label: 'Delux', icon: IconPlug },
  { value: 'cache', label: 'Cache reads', icon: IconDatabase },
  { value: 'jev', label: 'Jev', icon: IconArrowsExchange },
  { value: 'computers', label: 'Computers', icon: IconDeviceDesktop },
] as const satisfies readonly { value: string; label: string; icon: Icon }[];
type View = (typeof VIEWS)[number]['value'];
/** Subtabs that show each PC's latest reading: the period, project, model and plan don't apply to them. */
const PC_VIEWS: readonly View[] = ['computers'];
/** The CPU and Memory subtabs' old names: both are on the Computers subtab now. */
const OLD_VIEWS: Record<string, View> = { cpu: 'computers', memory: 'computers' };

const loadLoops = (signal: AbortSignal) => api.loops(signal);
const loadTasks = (signal: AbortSignal) => api.tasks(signal);

/** Periods of a day or less reload often, to stay current; longer ones every 5 minutes. */
const SHORT_POLL_MS = 30_000;
const LONG_POLL_MS = 5 * 60_000;

/** Colors by the job they do: the group a kind of work belongs to (styles.css, light and dark). */
const GROUP_COLOR: Record<WorkGroup, string> = {
  technical: 'var(--am-series-technical)',
  'non-technical': 'var(--am-series-nontechnical)',
  other: 'var(--am-series-other)',
};
const GROUPS: WorkGroup[] = ['technical', 'non-technical', 'other'];
const GROUP_SERIES = GROUPS.map((g) => ({ name: g, label: WORK_GROUP_LABEL[g], color: GROUP_COLOR[g] }));

/** Shared look: thin bars, a 2px surface gap between stacked segments, solid hairline grid. */
const BAR_LOOK = {
  maxBarWidth: 24,
  strokeDasharray: '0',
  tooltipAnimationDuration: 120,
  barProps: { stroke: 'var(--mantine-color-body)', strokeWidth: 1 },
} as const;

/** Only the groups that have any hours, so the legend lists what's on the chart. */
function seriesWith(totals: GroupHours) {
  return GROUP_SERIES.filter((s) => totals[s.name as WorkGroup] > 0);
}

function shortDay(iso: string, bucket: Bucket): string {
  if (bucket === 'minute' || bucket === 'hour') return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const text = new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return bucket === 'week' ? `Wk of ${text}` : text;
}

function Section({ title, description, className, id, children }: { title: string; description?: ReactNode; className?: string; id?: string; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md" className={className} id={id}>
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

function Stat({ label, value, note }: { label: string; value: string; note?: ReactNode }) {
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

function GroupDot({ group }: { group: WorkGroup }) {
  return <span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: GROUP_COLOR[group], flexShrink: 0 }} />;
}

function TypeLabel({ type, guessed }: { type: WorkType; guessed?: boolean }) {
  const info = WORK_TYPE_INFO[type];
  return (
    <Group gap={6} wrap="nowrap">
      <GroupDot group={info.group} />
      <Text size="sm" span>
        {info.label}
      </Text>
      {guessed && (
        <Tooltip label="Nothing said what kind of work this was, so it's sorted by the kind of agent">
          <Badge size="xs" variant="light" color="gray">
            guessed
          </Badge>
        </Tooltip>
      )}
    </Group>
  );
}

interface TrendPoint {
  from: number;
  to: number;
  value: number;
}

/** A slice's time as the tooltip shows it: to the second on short slices, with the day on a 24-hour period. */
function sliceTime(p: TrendPoint): string {
  const span = p.to - p.from;
  const time = (ms: number) =>
    new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', ...(span < 60_000 ? { second: '2-digit' } : {}) });
  const day = span > 10 * 60_000 ? `${new Date(p.from).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ` : '';
  return `${day}${time(p.from)} to ${time(p.to)}`;
}

function TrendTip({ active, payload }: { active?: boolean; payload?: { payload: TrendPoint }[] }) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  return (
    <div className="am-live-tip">
      <b>{formatCount(p.value)} / min</b>
      <span>{sliceTime(p)}</span>
    </div>
  );
}

/** The rate over the period. Pointing at it shows a slice's time and rate, with a line at the spot. */
function Trend({ data, color }: { data: TrendPoint[]; color: string }) {
  return (
    <div className="am-live-trend">
      <ResponsiveContainer width="100%" height={40}>
        <AreaChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
          <ChartTooltip
            content={<TrendTip />}
            cursor={{ stroke: 'var(--mantine-color-text)', strokeWidth: 1, strokeOpacity: 0.6 }}
            isAnimationActive={false}
            allowEscapeViewBox={{ x: false, y: true }}
            position={{ y: -34 }}
            wrapperStyle={{ zIndex: 5, outline: 'none' }}
          />
          <Area
            type="monotone"
            dataKey="value"
            stroke={color}
            strokeWidth={1.5}
            fill={color}
            fillOpacity={0.3}
            isAnimationActive={false}
            activeDot={{ r: 3, strokeWidth: 0 }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

const trendOf = (series: RateSlice[] | undefined, key: 'in' | 'out'): TrendPoint[] | undefined =>
  series?.map((s) => ({ from: s.from, to: s.to, value: s[key] }));

function RateStat({
  label,
  icon,
  value,
  unit,
  note,
  color,
  trend,
}: {
  label: string;
  icon: ReactNode;
  value: string;
  unit: string;
  note: string;
  color: string;
  trend?: TrendPoint[];
}) {
  return (
    <div className="am-live-stat">
      <Group gap={6} wrap="nowrap" c="dimmed">
        {icon}
        <Text size="sm">{label}</Text>
      </Group>
      <Group gap={6} align="baseline" wrap="nowrap">
        <Text fz={40} fw={700} lh={1.15} style={{ fontVariantNumeric: 'tabular-nums', color }}>
          {value}
        </Text>
        <Text size="sm" c="dimmed">
          {unit}
        </Text>
      </Group>
      <Text size="xs" c="dimmed" mih={18}>
        {note}
      </Text>
      {trend && <Trend data={trend} color={color} />}
    </div>
  );
}

/**
 * The header: tokens in and out per minute, averaged over the page's period, for the page's
 * project and model.
 */
function LiveRate({
  rate,
  project,
  model,
  period,
}: {
  rate: Rate | null;
  project: string | null;
  model: string | null;
  period: Period;
}) {
  const live = !!rate && rate.inPerMin + rate.outPerMin > 0;
  const count = (n: number) => (rate ? formatCount(n) : '–');
  const perHourTokens = rate ? (rate.inPerMin + rate.outPerMin) * 60 : 0;

  return (
    <Paper withBorder radius="md" p="md" mb="md" className="am-live" component="section" aria-label="Tokens per minute">
      <Group justify="space-between" align="flex-start" gap="sm" mb="sm" wrap="wrap">
        <Stack gap={2}>
          <Group gap={8} wrap="nowrap">
            <span className={`am-live-dot${live ? ' am-live-dot-on' : ''}`} aria-hidden />
            <Title order={2} size="h4">
              Tokens per minute
            </Title>
            <Tooltip
              label="The average over the period. Tokens are counted when an agent reports them, which is when a request ends, so a long request lands all at once."
              multiline
              maw={320}
            >
              <IconInfoCircle size={16} color="var(--mantine-color-dimmed)" aria-label="About tokens per minute" />
            </Tooltip>
          </Group>
          <Text size="xs" c="dimmed">
            {live ? `${rate.agents} agent${rate.agents === 1 ? '' : 's'} reporting` : rate ? 'Quiet' : 'Loading'} · last {period.text} ·{' '}
            {project ?? 'all projects'} · {model ?? 'all models'}
          </Text>
        </Stack>
      </Group>
      <div className="am-live-grid">
        <RateStat
          label="In"
          icon={<IconArrowDownRight size={16} />}
          value={count(rate?.inPerMin ?? 0)}
          unit="/ min"
          note={rate && rate.cachedPerMin > 0 ? `prompts, files and cache writes; ${formatCount(rate.cachedPerMin)} cache reads aside` : 'prompts, files and cache writes'}
          color="var(--am-series-technical)"
          trend={trendOf(rate?.series, 'in')}
        />
        <RateStat
          label="Out"
          icon={<IconArrowUpRight size={16} />}
          value={count(rate?.outPerMin ?? 0)}
          unit="/ min"
          note="what the models wrote"
          color="var(--am-series-nontechnical)"
          trend={trendOf(rate?.series, 'out')}
        />
        <RateStat
          label="Burn rate"
          icon={<IconFlame size={16} />}
          value={!rate ? '–' : formatCount(perHourTokens)}
          unit="tokens / hour"
          note="in and out, at this rate"
          color="var(--mantine-color-text)"
        />
      </div>
    </Paper>
  );
}

function Tiles({ report }: { report: Report }) {
  const t = report.totals;
  const tech = report.byGroup.technical;
  const nonTech = report.byGroup['non-technical'];
  const finishRate = t.ended ? Math.round((t.finished / t.ended) * 100) : null;
  return (
    <SimpleGrid cols={{ base: 2, lg: 4 }} spacing="sm" mb="md">
      <Stat
        label="Agent time"
        value={formatHours(t.hours)}
        note={t.hours ? `${Math.round((tech / t.hours) * 100)}% technical, ${Math.round((nonTech / t.hours) * 100)}% non-technical` : undefined}
      />
      <Stat label="Requests" value={formatCount(t.requests)} note={finishRate !== null ? `${finishRate}% finished` : undefined} />
      <Stat label="Finished work" value={formatCount(t.results)} note="reports of finished work" />
      <Stat label="Tokens" value={formatCount(t.tokens)} note={t.tokens ? `cache reads aside: ${formatCount(t.cacheReads)}, on the Cache reads subtab` : 'none counted yet'} />
    </SimpleGrid>
  );
}

function TimeByType({ report }: { report: Report }) {
  const rows = report.byType.filter((r) => r.hours > 0);
  const data = rows.map((r) => ({ label: r.label, technical: 0, 'non-technical': 0, other: 0, [r.group]: Number(r.hours.toFixed(2)) }));
  const donut = GROUPS.filter((g) => report.byGroup[g] > 0).map((g) => ({
    name: WORK_GROUP_LABEL[g],
    value: Number(report.byGroup[g].toFixed(2)),
    color: GROUP_COLOR[g],
  }));
  return (
    <SimpleGrid cols={{ base: 1, md: 3 }} spacing="md" mb="md">
      <Section title="Technical or not" description="Hours of requests, by the kind of work they were.">
        <Stack align="center" gap="xs">
          <DonutChart
            data={donut}
            size={180}
            thickness={26}
            paddingAngle={2}
            strokeWidth={0}
            chartLabel={formatHours(report.totals.hours)}
            valueFormatter={formatHours}
            tooltipDataSource="segment"
            tooltipAnimationDuration={120}
          />
          <Stack gap={4} w="100%">
            {GROUPS.filter((g) => report.byGroup[g] > 0).map((g) => (
              <Group key={g} justify="space-between" wrap="nowrap">
                <Group gap={6} wrap="nowrap">
                  <GroupDot group={g} />
                  <Text size="sm">{WORK_GROUP_LABEL[g]}</Text>
                </Group>
                <Text size="sm" c="dimmed" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {formatHours(report.byGroup[g])} · {Math.round((report.byGroup[g] / report.totals.hours) * 100)}%
                </Text>
              </Group>
            ))}
          </Stack>
        </Stack>
      </Section>
      <Section
        title="Hours by kind of work"
        className="am-span-2"
        description={
          <>
            Agents say what they're doing with <code>agentctl story --type</code>; the rest is sorted by the words of their story and prompt.
          </>
        }
      >
        <BarChart
          h={Math.max(160, data.length * 34 + 40)}
          data={data}
          dataKey="label"
          type="stacked"
          orientation="vertical"
          series={seriesWith(report.byGroup)}
          withLegend
          legendProps={{ verticalAlign: 'top', height: 32 }}
          valueFormatter={formatHours}
          gridAxis="x"
          yAxisProps={{ width: 160 }}
          {...BAR_LOOK}
        />
      </Section>
    </SimpleGrid>
  );
}

function TimeOverTime({ report }: { report: Report }) {
  const data = report.byDay.map((d) => ({
    day: shortDay(d.day, report.bucket),
    technical: Number(d.technical.toFixed(4)),
    'non-technical': Number(d['non-technical'].toFixed(4)),
    other: Number(d.other.toFixed(4)),
    tokens: d.tokens,
  }));
  return (
    <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md" mb="md">
      <Section title={`Agent time per ${report.bucket}`} description="When the requests started.">
        <BarChart
          h={240}
          data={data}
          dataKey="day"
          type="stacked"
          series={seriesWith(report.byGroup)}
          withLegend
          legendProps={{ verticalAlign: 'top', height: 32 }}
          valueFormatter={formatHours}
          gridAxis="y"
          {...BAR_LOOK}
        />
      </Section>
      <Section title={`Tokens per ${report.bucket}`} description="Tokens, when they were reported. Cache reads are on their own subtab.">
        {report.noUsage ? (
          <NoUsageYet />
        ) : (
          <BarChart
            h={240}
            data={data}
            dataKey="day"
            series={[{ name: 'tokens', label: 'Tokens', color: 'var(--am-series-technical)' }]}
            valueFormatter={formatCount}
            gridAxis="y"
            {...BAR_LOOK}
            barProps={{ radius: [4, 4, 0, 0] }}
          />
        )}
      </Section>
    </SimpleGrid>
  );
}

const TOP_PROJECTS = 10;

function Projects({ report }: { report: Report }) {
  const rows = report.byProject.slice(0, TOP_PROJECTS);
  const { rows: projects, sort } = useTableSort(report.byProject, {
    project: (p) => p.project,
    hours: (p) => p.hours,
    tokens: (p) => (report.noUsage ? null : p.tokens),
  });
  const data = rows.map((p) => ({
    project: p.project,
    technical: Number(p.technical.toFixed(2)),
    'non-technical': Number(p['non-technical'].toFixed(2)),
    other: Number(p.other.toFixed(2)),
  }));
  const more = report.byProject.length - rows.length;
  return (
    <Section title="Projects" description={`Hours per project${more > 0 ? `, top ${TOP_PROJECTS} of ${report.byProject.length}` : ''}.`}>
      <BarChart
        h={Math.max(140, data.length * 34 + 40)}
        data={data}
        dataKey="project"
        type="stacked"
        orientation="vertical"
        series={seriesWith(report.byGroup)}
        withLegend
        legendProps={{ verticalAlign: 'top', height: 32 }}
        valueFormatter={formatHours}
        gridAxis="x"
        yAxisProps={{ width: 150 }}
        {...BAR_LOOK}
      />
      <Table mt="sm" fz="sm" verticalSpacing={4} maw={720} aria-label="Hours and tokens per project">
        <Table.Thead>
          <Table.Tr>
            <SortTh sort={sort} col="project">
              Project
            </SortTh>
            <SortTh sort={sort} col="hours" ta="right">
              Hours
            </SortTh>
            <SortTh sort={sort} col="tokens" ta="right">
              Tokens
            </SortTh>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {projects.map((p) => (
            <Table.Tr key={p.project}>
              <Table.Td>{p.project}</Table.Td>
              <Table.Td ta="right">{formatHours(p.hours)}</Table.Td>
              <Table.Td ta="right">{report.noUsage ? '–' : formatCount(p.tokens)}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Section>
  );
}

function Models({ report }: { report: Report }) {
  const { rows: models, sort } = useTableSort(report.byModel, { model: (m) => m.model, tokens: (m) => m.tokens });
  if (report.noUsage) {
    return (
      <Section title="Models" description="Tokens per model.">
        <NoUsageYet />
      </Section>
    );
  }
  const data = report.byModel.map((m) => ({ model: m.model, tokens: m.tokens }));
  return (
    <Section title="Models" description="Tokens per model.">
      <BarChart
        h={Math.max(120, data.length * 34 + 30)}
        data={data}
        dataKey="model"
        orientation="vertical"
        series={[{ name: 'tokens', label: 'Tokens', color: 'var(--am-series-technical)' }]}
        valueFormatter={formatCount}
        gridAxis="x"
        yAxisProps={{ width: 150 }}
        {...BAR_LOOK}
        barProps={{ radius: [0, 4, 4, 0] }}
      />
      <Table mt="sm" fz="sm" verticalSpacing={4} maw={720} aria-label="Tokens per model">
        <Table.Thead>
          <Table.Tr>
            <SortTh sort={sort} col="model">
              Model
            </SortTh>
            <SortTh sort={sort} col="tokens" ta="right">
              Tokens
            </SortTh>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {models.map((m) => (
            <Table.Tr key={m.model}>
              <Table.Td>{m.model}</Table.Td>
              <Table.Td ta="right">{formatCount(m.tokens)}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Section>
  );
}

function Breakdown({ report }: { report: Report }) {
  const total = report.totals.hours;
  const { rows, sort } = useTableSort<TypeRow, string>(report.byType, {
    kind: (r) => WORK_TYPE_INFO[r.type].label,
    group: (r) => WORK_GROUP_LABEL[r.group],
    hours: (r) => r.hours,
    requests: (r) => r.requests,
    finished: (r) => (r.ended ? r.finished / r.ended : null),
    results: (r) => r.results,
    tokens: (r) => r.tokens || null,
  });
  return (
    <Section title="Breakdown by kind of work" description="The same, as a table, with requests, finished work and tokens.">
      <Table.ScrollContainer minWidth={720} type="native">
        <Table fz="sm" verticalSpacing={6} highlightOnHover aria-label="Breakdown by kind of work">
          <Table.Thead>
            <Table.Tr>
              <SortTh sort={sort} col="kind">
                Kind of work
              </SortTh>
              <SortTh sort={sort} col="group">
                Group
              </SortTh>
              <SortTh sort={sort} col="hours" ta="right">
                Hours
              </SortTh>
              <SortTh sort={sort} col="hours" ta="right">
                Share
              </SortTh>
              <SortTh sort={sort} col="requests" ta="right">
                Requests
              </SortTh>
              <SortTh sort={sort} col="finished" ta="right">
                Finished
              </SortTh>
              <SortTh sort={sort} col="results" ta="right">
                Finished work
              </SortTh>
              <SortTh sort={sort} col="tokens" ta="right">
                Tokens
              </SortTh>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
            {rows.map((r) => (
              <Table.Tr key={r.type}>
                <Table.Td>
                  <TypeLabel type={r.type} />
                </Table.Td>
                <Table.Td c="dimmed">{WORK_GROUP_LABEL[r.group]}</Table.Td>
                <Table.Td ta="right">{formatHours(r.hours)}</Table.Td>
                <Table.Td ta="right">{total ? `${Math.round((r.hours / total) * 100)}%` : '–'}</Table.Td>
                <Table.Td ta="right">{r.requests}</Table.Td>
                <Table.Td ta="right">{r.ended ? `${Math.round((r.finished / r.ended) * 100)}%` : '–'}</Table.Td>
                <Table.Td ta="right">{r.results}</Table.Td>
                <Table.Td ta="right">{r.tokens ? formatCount(r.tokens) : '–'}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Section>
  );
}

const STORIES_PAGE = 20;
const storyCol = createColumnHelper<StoryRow>();

function Stories({ report }: { report: Report }) {
  const [sorting, onSortingChange] = useSortParam('storySort', [{ id: 'hours', desc: true }]);
  const columns = useMemo(
    () => [
      storyCol.accessor('story', {
        header: 'Story',
        sortingFn: 'text',
        sortDescFirst: false,
        cell: ({ row: { original: s } }) => (
          <Text
            size="sm"
            maw={420}
            truncate="end"
            c={s.noStory ? 'dimmed' : undefined}
            fs={s.noStory ? 'italic' : undefined}
            title={s.noStory ? `${s.story}: requests from before this session named a story` : s.story}
          >
            {s.story}
          </Text>
        ),
      }),
      storyCol.accessor('project', { header: 'Project', sortingFn: 'text', sortDescFirst: false, meta: { nowrap: true } }),
      storyCol.accessor((s) => WORK_TYPE_INFO[s.type].label, {
        id: 'type',
        header: 'Kind of work',
        sortingFn: 'text',
        sortDescFirst: false,
        cell: ({ row: { original: s } }) => <TypeLabel type={s.type} guessed={s.source === 'kind'} />,
      }),
      storyCol.accessor('hours', { header: 'Hours', meta: { align: 'right' }, cell: ({ getValue }) => formatHours(getValue()) }),
      storyCol.accessor('requests', { header: 'Requests', meta: { align: 'right' } }),
      storyCol.accessor('tokens', { header: 'Tokens', meta: { align: 'right' }, cell: ({ getValue }) => (getValue() ? formatCount(getValue()) : '–') }),
    ],
    [],
  );
  const table = useReactTable({
    data: report.stories,
    columns,
    state: { sorting },
    onSortingChange,
    getRowId: (s) => `${s.project}/${s.noStory ? 1 : 0}/${s.story}`,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableSortingRemoval: false,
  });
  return (
    <Section
      title="Stories"
      description={`Where the time went, ${report.stories.length} stories. Requests from before a session named its story stay under the session's name, in italics. A request counts for ${MAX_TURN_HOURS} h at most.`}
    >
      <Box style={{ fontVariantNumeric: 'tabular-nums' }}>
        <DataTable table={table} label="Stories" minWidth={720} pageSize={STORIES_PAGE} />
      </Box>
    </Section>
  );
}

const pct = (part: number, whole: number) => {
  if (!whole) return '–';
  const p = (part / whole) * 100;
  return `${p > 0 && p < 0.1 ? '<0.1' : p < 10 ? p.toFixed(1) : Math.round(p)}%`;
};

const MANAGER_SERIES = [
  { name: 'written', label: 'Written', color: 'var(--am-series-1)' },
  { name: 'printed', label: 'Printed', color: 'var(--am-series-2)' },
  { name: 'reads', label: 'Cache reads (calculated)', color: 'var(--am-series-3)' },
];

function SourceName({ source }: { source: string }) {
  if (source === 'instructions') {
    return (
      <Tooltip label="The Agent Manager Delux section of CLAUDE.md: every request reads it again." multiline maw={280} openDelay={300}>
        <span>CLAUDE.md section</span>
      </Tooltip>
    );
  }
  return <code>agentctl {source}</code>;
}

function TipHead({ tip, sort, col, children }: { tip: string; sort: TableSort<string>; col: string; children: ReactNode }) {
  return (
    <SortTh sort={sort} col={col} ta="right" style={{ whiteSpace: 'nowrap' }}>
      <Tooltip label={tip} multiline maw={300} openDelay={300}>
        <span style={{ textDecoration: 'underline dotted', textUnderlineOffset: 3 }}>{children}</span>
      </Tooltip>
    </SortTh>
  );
}

/** What a cache read counts for where a ballpark of cost needs them, in words: "10%". */
const FACTOR_TEXT = `${Math.round(CACHE_READ_FACTOR * 100)}%`;

type ManagerBar = { day: string; written: number; printed: number; reads: number; cacheReads: number };

/** The manager chart's tooltip: its cache reads are drawn at CACHE_READ_FACTOR, so it gives them as counted too. */
function ManagerTip({ label, row }: { label: ReactNode; row: ManagerBar | undefined }) {
  if (!row) return null;
  return (
    <Paper px="md" py="sm" withBorder shadow="md" radius="md">
      <Text fz="sm" fw={500} mb={5}>
        {label}
      </Text>
      <Stack gap={4}>
        {MANAGER_SERIES.map((s) => (
          <Group key={s.name} justify="space-between" gap="xl" wrap="nowrap">
            <Group gap={8} wrap="nowrap">
              <ColorSwatch color={s.color} size={12} withShadow={false} />
              <Text fz="sm">{s.name === 'reads' ? 'Cache reads (adjusted)' : s.label}</Text>
            </Group>
            <Text fz="sm">{formatCount(s.name === 'written' ? row.written : s.name === 'printed' ? row.printed : row.reads)}</Text>
          </Group>
        ))}
      </Stack>
      <Text fz="xs" c="dimmed" mt={6}>
        {formatCount(row.cacheReads)} cache reads, drawn at {FACTOR_TEXT}
      </Text>
    </Paper>
  );
}

/**
 * The tokens the agents use only because of Agent Manager Delux, as a ballpark of cost: its new
 * tokens (the agentctl commands the agents write and what agentctl prints) and its cache reads
 * calculated at CACHE_READ_FACTOR (its CLAUDE.md section, that text read again, and the requests
 * made only to carry on after an agentctl call that ran alone). All of it is inside the sessions'
 * tokens, not on top of them.
 */
function ManagerCost({ report, project }: { report: Report; project: string | null }) {
  const m = report.manager;
  const t = report.totals;
  // Shares are of every token spent in the range, cache reads calculated the same way.
  const allBallpark = t.tokens + t.cacheReads * CACHE_READ_FACTOR;
  const projectBallpark = new Map(report.byProject.map((p) => [p.project, p.tokens + p.cacheReads * CACHE_READ_FACTOR]));
  const sectionReads = m.bySource.find((r) => r.source === 'instructions')?.reread ?? 0;
  const textReads = m.bySource.reduce((sum, r) => (r.source === 'instructions' ? sum : sum + r.reread), 0);
  const written = m.bySource.reduce((sum, r) => sum + r.written, 0);
  const printed = m.bySource.reduce((sum, r) => sum + r.added, 0);
  const chart: ManagerBar[] = m.byDay.map((d) => ({ ...d, day: shortDay(d.day, report.bucket) }));
  const features = useMemo(() => managerByFeature(m.bySource), [m.bySource]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((now) => {
      const next = new Set(now);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const { rows: featureRows, sort } = useTableSort(features, {
    source: (r) => r.label,
    calls: (r) => (r.feature === 'instructions' ? null : r.calls),
    written: (r) => r.written,
    printed: (r) => r.added,
    reads: (r) => r.reread + r.extraTokens,
    extra: (r) => (r.feature === 'instructions' ? null : r.extraRequests),
    tokens: (r) => r.tokens,
  });
  // The projects with the most extra tokens, in the order picked.
  const { rows: topProjects, sort: projectSort } = useTableSort(m.byProject.slice(0, TOP_PROJECTS), {
    project: (p) => p.project,
    tokens: (p) => p.tokens,
    share: (p) => {
      const whole = projectBallpark.get(p.project) ?? 0;
      return whole ? p.tokens / whole : null;
    },
  });
  return (
    <Section
      id="manager"
      title="Agent Manager Delux's extra tokens"
      description={
        <>
          The tokens the agents use only because they report to Agent Manager Delux: without it, none of these would be spent. They&apos;re part of the
          sessions&apos; tokens on the other subtabs, not added on top. Its new tokens are the command lines the agents wrote and what agentctl printed (about 4
          characters a token). Its cache reads are its CLAUDE.md section and that text read again by later requests, and the extra requests made only to carry on
          after an agentctl call on its own: here they count at {FACTOR_TEXT} of a token, as cache reads (calculated), to ballpark cost. Shares are of all the
          tokens spent in the range, counted the same way: 1K of 100K shows as 1%. The table sorts them by feature (Loops, Tasks, Feedback, ...): click a feature for the agentctl commands it's made of.
        </>
      }
    >
      {!m.counted ? (
        <Text size="sm" c="dimmed" py="lg" ta="center">
          Nothing counted yet. Each PC counts it once it runs the newest agentctl: press Update all PCs on the{' '}
          <Anchor component={Link} to="/keys" size="sm">
            Keys
          </Anchor>{' '}
          tab. Counts start from then.
        </Text>
      ) : (
        <Stack gap="md">
          <SimpleGrid cols={{ base: 2, md: 3, xl: 5 }} spacing="sm">
            <Stat
              label="Share of usage"
              value={pct(m.tokens, allBallpark)}
              note={`Extra tokens over all ${formatCount(allBallpark)} tokens spent in the range, cache reads calculated`}
            />
            <Stat
              label="Extra tokens"
              value={formatCount(m.tokens)}
              note={`${formatCount(m.newTokens)} new tokens and ${formatCount(m.cacheReads * CACHE_READ_FACTOR)} cache reads (calculated)`}
            />
            <Stat
              label="New tokens"
              value={formatCount(m.newTokens)}
              note={`${pct(m.newTokens, t.tokens)} of all tokens: ${formatCount(written)} written in ${formatCount(m.calls)} agentctl calls, ${formatCount(printed)} printed`}
            />
            <Stat
              label="Cache reads (calculated)"
              value={formatCount(m.cacheReads * CACHE_READ_FACTOR)}
              note={`${formatCount(m.cacheReads)} cache reads at ${FACTOR_TEXT}, ${pct(m.cacheReads, t.cacheReads)} of all cache reads: CLAUDE.md section ${formatCount(sectionReads)}, agentctl text ${formatCount(textReads)}, extra requests ${formatCount(m.extraTokens)}`}
            />
            <Stat
              label="Extra requests"
              value={formatCount(m.extraRequests)}
              note={
                m.extraRequests
                  ? `made only to carry on after an agentctl call on its own: each read the conversation again, ${formatCount(m.extraTokens / m.extraRequests)} cache reads`
                  : 'none counted yet. PCs count them once they run the newest agentctl (Update all PCs on the Instructions tab).'
              }
            />
          </SimpleGrid>
          <BarChart
            h={200}
            data={chart}
            dataKey="day"
            type="stacked"
            series={MANAGER_SERIES}
            withLegend
            legendProps={{ verticalAlign: 'top', height: 32 }}
            valueFormatter={formatCount}
            gridAxis="y"
            {...BAR_LOOK}
            tooltipProps={{ content: ({ label, payload }) => <ManagerTip label={label} row={payload?.[0]?.payload as ManagerBar | undefined} /> }}
          />
          <Table.ScrollContainer minWidth={760} type="native">
            <Table fz="sm" verticalSpacing={4} aria-label="The extra tokens by feature">
              <Table.Thead>
                <Table.Tr>
                  <SortTh sort={sort} col="source">
                    Feature
                  </SortTh>
                  <SortTh sort={sort} col="calls" ta="right">
                    Calls
                  </SortTh>
                  <TipHead sort={sort} col="written" tip="The command lines the agents wrote.">
                    Written
                  </TipHead>
                  <TipHead sort={sort} col="printed" tip="What agentctl printed back, added to the context.">
                    Printed
                  </TipHead>
                  <TipHead
                    sort={sort}
                    col="reads"
                    tip={`Its text read again by later requests until the session was compacted (for the CLAUDE.md section: the section times the requests), and what its extra requests read again. They count at ${FACTOR_TEXT} in Extra tokens.`}
                  >
                    Cache reads
                  </TipHead>
                  <TipHead sort={sort} col="extra" tip="Requests made only to carry on after the command ran in a step of its own: without it, the model wouldn't have been asked again. Run it with other work, or in the same command, and there are none.">
                    Extra requests
                  </TipHead>
                  <TipHead sort={sort} col="tokens" tip={`Written and printed, and the cache reads calculated at ${FACTOR_TEXT}.`}>
                    Extra tokens
                  </TipHead>
                  <TipHead sort={sort} col="tokens" tip="Of all the tokens spent in the range, their cache reads calculated the same way: 1K of 100K shows as 1%. The rows add up to Share of usage.">Share</TipHead>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
                {featureRows.map((f) => {
                  const many = f.feature !== 'instructions';
                  const isOpen = open.has(f.feature);
                  return (
                    <Fragment key={f.feature}>
                      <Table.Tr
                        onClick={many ? () => toggle(f.feature) : undefined}
                        style={many ? { cursor: 'pointer' } : undefined}
                        aria-expanded={many ? isOpen : undefined}
                      >
                        <Table.Td>
                          <Group gap={4} wrap="nowrap">
                            {many ? (
                              isOpen ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />
                            ) : (
                              <Box w={14} />
                            )}
                            <Tooltip label={f.about} multiline maw={300} openDelay={300}>
                              <Text span fz="sm" fw={500}>
                                {f.label}
                              </Text>
                            </Tooltip>
                            {many && (
                              <Text span fz="xs" c="dimmed">
                                {f.sources.length} {f.sources.length === 1 ? 'command' : 'commands'}
                              </Text>
                            )}
                          </Group>
                        </Table.Td>
                        <Table.Td ta="right">{f.feature === 'instructions' ? '–' : formatCount(f.calls)}</Table.Td>
                        <Table.Td ta="right">{formatCount(f.written)}</Table.Td>
                        <Table.Td ta="right">{formatCount(f.added)}</Table.Td>
                        <Table.Td ta="right">{formatCount(f.reread + f.extraTokens)}</Table.Td>
                        <Table.Td ta="right">{f.feature === 'instructions' ? '–' : formatCount(f.extraRequests)}</Table.Td>
                        <Table.Td ta="right">{formatCount(f.tokens)}</Table.Td>
                        <Table.Td ta="right">{pct(f.tokens, allBallpark)}</Table.Td>
                      </Table.Tr>
                      {isOpen &&
                        f.sources.map((r) => (
                          <Table.Tr key={`${f.feature}:${r.source}`} c="dimmed">
                            <Table.Td pl={34}>
                              <SourceName source={r.source} />
                            </Table.Td>
                            <Table.Td ta="right">{r.source === 'instructions' ? '–' : formatCount(r.calls)}</Table.Td>
                            <Table.Td ta="right">{formatCount(r.written)}</Table.Td>
                            <Table.Td ta="right">{formatCount(r.added)}</Table.Td>
                            <Table.Td ta="right">{formatCount(r.reread + r.extraTokens)}</Table.Td>
                            <Table.Td ta="right">{r.source === 'instructions' ? '–' : formatCount(r.extraRequests)}</Table.Td>
                            <Table.Td ta="right">{formatCount(r.tokens)}</Table.Td>
                            <Table.Td ta="right">{pct(r.tokens, allBallpark)}</Table.Td>
                          </Table.Tr>
                        ))}
                    </Fragment>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {!project && (
            <Table fz="sm" verticalSpacing={4} maw={520} aria-label="The extra tokens by project">
              <Table.Thead>
                <Table.Tr>
                  <SortTh sort={projectSort} col="project">
                    Project
                  </SortTh>
                  <SortTh sort={projectSort} col="tokens" ta="right">
                    Extra tokens
                  </SortTh>
                  <SortTh sort={projectSort} col="share" ta="right">
                    Of the project&apos;s
                  </SortTh>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
                {topProjects.map((p) => (
                  <Table.Tr key={p.project}>
                    <Table.Td>{p.project}</Table.Td>
                    <Table.Td ta="right">{formatCount(p.tokens)}</Table.Td>
                    <Table.Td ta="right">{pct(p.tokens, projectBallpark.get(p.project) ?? 0)}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Stack>
      )}
    </Section>
  );
}

/** "40": how many cache reads there are for every token. */
const perToken = (reads: number, tokens: number) => (reads / tokens < 10 ? (reads / tokens).toFixed(1) : String(Math.round(reads / tokens)));
/** "40×", for the tables' Per token columns. */
const timesText = (reads: number, tokens: number) => (tokens > 0 ? `${perToken(reads, tokens)}×` : '–');

/**
 * Every cache read, apart: the conversation the agents' requests read again from the cache. No other
 * count on the tab has them; where a ballpark of cost needs them, they count at CACHE_READ_FACTOR.
 */
function CacheReads({ report }: { report: Report }) {
  const t = report.totals;
  const data = report.byDay.map((d) => ({ day: shortDay(d.day, report.bucket), reads: d.cacheReads }));
  const projects = report.byProject.filter((p) => p.cacheReads > 0).sort((a, b) => b.cacheReads - a.cacheReads);
  const models = report.byModel.filter((r) => r.cacheReads > 0).sort((a, b) => b.cacheReads - a.cacheReads);
  const { rows: projectRows, sort: projectSort } = useTableSort(projects, {
    name: (p) => p.project,
    reads: (p) => p.cacheReads,
    perToken: (p) => (p.tokens > 0 ? p.cacheReads / p.tokens : null),
  });
  const { rows: modelRows, sort: modelSort } = useTableSort(models, {
    name: (r) => r.model,
    reads: (r) => r.cacheReads,
    perToken: (r) => (r.tokens > 0 ? r.cacheReads / r.tokens : null),
  });
  if (report.noUsage) return <NoUsageYet />;
  return (
    <Stack gap="md">
      <Section
        title="Cache reads"
        description={`The conversation an agent's requests read again from the cache: every request reads all of it again, so they far outnumber the other tokens. No other count on this tab has them. Where a ballpark of cost needs them (the Delux and Loops subtabs), they count at ${FACTOR_TEXT} of a token, as cache reads (calculated): one number for every page. Agent Manager Delux's own share is on the Delux subtab.`}
      >
        <SimpleGrid cols={{ base: 2, lg: 3 }} spacing="sm" mb="md">
          <Stat label="Cache reads" value={formatCount(t.cacheReads)} note={t.tokens > 0 ? `${perToken(t.cacheReads, t.tokens)} for every token counted (${formatCount(t.tokens)} tokens)` : 'no tokens counted'} />
          <Stat label="Cache reads (calculated)" value={formatCount(t.cacheReads * CACHE_READ_FACTOR)} note={`at ${FACTOR_TEXT} of a token`} />
          <Stat label="Tokens" value={formatCount(t.tokens)} note="cache reads left out, as on the other subtabs" />
        </SimpleGrid>
        <BarChart
          h={220}
          data={data}
          dataKey="day"
          series={[{ name: 'reads', label: 'Cache reads', color: 'var(--am-series-3)' }]}
          valueFormatter={formatCount}
          gridAxis="y"
          {...BAR_LOOK}
          barProps={{ radius: [4, 4, 0, 0] }}
        />
      </Section>
      <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
        <Section title="By project" description="Cache reads, and how many there are for every token.">
          <Table fz="sm" verticalSpacing={4} aria-label="Cache reads per project">
            <Table.Thead>
              <Table.Tr>
                <SortTh sort={projectSort} col="name">
                  Project
                </SortTh>
                <SortTh sort={projectSort} col="reads" ta="right">
                  Cache reads
                </SortTh>
                <SortTh sort={projectSort} col="reads" ta="right">
                  Calculated
                </SortTh>
                <SortTh sort={projectSort} col="perToken" ta="right">
                  Per token
                </SortTh>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
              {projectRows.map((p) => (
                <Table.Tr key={p.project}>
                  <Table.Td>{p.project}</Table.Td>
                  <Table.Td ta="right">{formatCount(p.cacheReads)}</Table.Td>
                  <Table.Td ta="right">{formatCount(p.cacheReads * CACHE_READ_FACTOR)}</Table.Td>
                  <Table.Td ta="right">{timesText(p.cacheReads, p.tokens)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Section>
        <Section title="By model" description="Cache reads, and how many there are for every token.">
          <Table fz="sm" verticalSpacing={4} aria-label="Cache reads per model">
            <Table.Thead>
              <Table.Tr>
                <SortTh sort={modelSort} col="name">
                  Model
                </SortTh>
                <SortTh sort={modelSort} col="reads" ta="right">
                  Cache reads
                </SortTh>
                <SortTh sort={modelSort} col="reads" ta="right">
                  Calculated
                </SortTh>
                <SortTh sort={modelSort} col="perToken" ta="right">
                  Per token
                </SortTh>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
              {modelRows.map((r) => (
                <Table.Tr key={r.model}>
                  <Table.Td>{r.model}</Table.Td>
                  <Table.Td ta="right">{formatCount(r.cacheReads)}</Table.Td>
                  <Table.Td ta="right">{formatCount(r.cacheReads * CACHE_READ_FACTOR)}</Table.Td>
                  <Table.Td ta="right">{timesText(r.cacheReads, r.tokens)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Section>
      </SimpleGrid>
    </Stack>
  );
}

function NoUsageYet() {
  return (
    <Text size="sm" c="dimmed" py="lg" ta="center">
      No token counts yet. They arrive once a PC runs agentctl version 3 (see the{' '}
      <Anchor component={Link} to="/instructions" size="sm">
        Instructions
      </Anchor>{' '}
      tab).
    </Text>
  );
}

function Notes({ report }: { report: Report }) {
  const notes: ReactNode[] = [];
  if (report.noUsage) {
    notes.push(
      <>
        <b>No token counts yet.</b> Each PC starts sending them once it's on agentctl version 3: ask an agent on each PC to follow{' '}
        <code>update.md</code> (the Instructions tab has the link). Token counts then fill in from that point on.
      </>,
    );
  }
  if (notes.length === 0) return null;
  return (
    <Alert variant="light" color="blue" icon={<IconInfoCircle size={18} />} mb="md">
      <Stack gap={6}>
        {notes.map((n, i) => (
          <Text key={i} size="sm">
            {n}
          </Text>
        ))}
      </Stack>
    </Alert>
  );
}

/** The Loops subtab: it loads the loops and their tasks only while it's open. */
function LoopsView({
  data,
  project,
  minutes,
  period,
}: {
  data: ReportingResponse;
  project: string | null;
  minutes: number;
  period: string;
}) {
  const loopsPoll = usePolling('loops', loadLoops, { intervalMs: LONG_POLL_MS });
  const tasksPoll = usePolling('tasks', loadTasks, { intervalMs: LONG_POLL_MS });
  const loopCosts = useMemo(
    () => (loopsPoll.data ? buildLoopCosts(data, loopsPoll.data.loops, tasksPoll.data?.tasks ?? null, { project, minutes }) : null),
    [data, loopsPoll.data, tasksPoll.data, project, minutes],
  );
  return <LoopCosts costs={loopCosts} period={period} onSaved={loopsPoll.refresh} />;
}

/** The Computers subtab: each PC's latest reading, loaded only while it's open. The PC picked is `pc` in the URL. */
function ComputersView({ picked, onPick }: { picked: string | null; onPick: (machine: string) => void }) {
  const computers = useComputers();
  return (
    <Section
      title="Computers"
      description="Each PC's CPU, memory, GPU and disks, measured every minute while a Claude Code session is open on it. Pick a PC to see what uses its CPU and memory: each Claude Code session with everything it started, then the busiest programs. CPU shares are of the whole PC over the last minute; committed memory is what a program asked for, and what doesn't fit in RAM is compressed or sits in the page file, which slows the PC down."
    >
      <Computers computers={computers} picked={picked} onPick={onPick} />
    </Section>
  );
}

export function ReportingPage() {
  const { params, update } = useUrlState();
  const askedView = params.get('view') ?? '';
  const view: View = OLD_VIEWS[askedView] ?? VIEWS.find((v) => v.value === askedView)?.value ?? 'summary';
  const pcView = PC_VIEWS.includes(view);
  // "days" is the period's old name: links saved with it still work.
  const asked = params.get('period') ?? (params.get('days') ? String(Number(params.get('days')) * 1440) : null);
  const period = PERIODS.find((p) => p.value === asked) ?? PERIODS.find((p) => p.value === DEFAULT_PERIOD)!;
  const minutes = Number(period.value);
  // The data comes by whole days; a shorter period is cut from the last day (lib/reporting).
  const days = Math.ceil(minutes / 1440);
  const project = params.get('project');

  const { data, error, updatedAt, refresh } = usePolling<ReportingResponse>(`reporting:${days}`, (signal) => api.reporting(days, signal), {
    intervalMs: days === 1 ? SHORT_POLL_MS : LONG_POLL_MS,
  });
  const model = params.get('model');
  const report = useMemo(() => (data ? buildReport(data, { project, model, minutes }) : null), [data, project, model, minutes]);
  const rate = useMemo(() => (data ? buildRate(data, { project, model, minutes }) : null), [data, project, model, minutes]);
  const allModels = useMemo(() => [...new Set([...(rate?.models ?? []), ...(model ? [model] : [])])], [rate, model]);
  const allProjects = useMemo(() => (data ? buildReport(data, { project: null }).projects : []), [data]);

  return (
    <>
      <PageHeader title="Reporting">
        <ReviewExportButton project={project} />
        {/* The PCs' subtabs show each PC's latest reading: none of these filters apply to them. */}
        {!pcView && (
          <>
            <UpdatedAgo updatedAt={updatedAt} error={error} />
            <Select
              aria-label="Project"
              placeholder="All projects"
              data={allProjects}
              value={project}
              onChange={(value) => update({ project: value })}
              clearable
              searchable
              w={200}
            />
            {/* Efficiency sets the models side by side; Jev is about who decided. */}
            {view !== 'efficiency' && view !== 'jev' && (
              <Tooltip
                label="Tokens are known per model. Agent time, requests and finished work go by the model the agent is on now."
                multiline
                maw={300}
                openDelay={400}
              >
                <Select
                  aria-label="Model"
                  placeholder="All models"
                  data={allModels}
                  value={model}
                  onChange={(value) => update({ model: value })}
                  clearable
                  w={200}
                />
              </Tooltip>
            )}
            <SegmentedControl
              aria-label="Period"
              data={PERIODS.map(({ value, label }) => ({ value, label }))}
              value={period.value}
              onChange={(value) => update({ period: value === DEFAULT_PERIOD ? null : value, days: null, rate: null })}
              style={{ maxWidth: '100%', overflowX: 'auto' }}
            />
          </>
        )}
      </PageHeader>
      <Tabs value={view} onChange={(v) => update({ view: v === 'summary' ? null : v })} mb="md">
        <Tabs.List>
          {VIEWS.map(({ value, label, icon: TabIcon }) => (
            <Tabs.Tab key={value} value={value} leftSection={<TabIcon size={16} />}>
              {label}
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs>
      {view === 'computers' ? (
        <ComputersView picked={params.get('pc')} onPick={(pc) => update({ pc })} />
      ) : view === 'jev' ? (
        <Jev project={project} minutes={minutes} period={period.text} />
      ) : (
        <>
          {view === 'summary' && (
            <LiveRate rate={rate} project={project} model={model} period={period} />
          )}
          {!report || !data ? (
            error ? (
              <LoadError message={error.message} onRetry={refresh} />
            ) : (
              <TableSkeleton rows={8} />
            )
          ) : report.totals.requests === 0 && report.totals.tokens === 0 ? (
            <EmptyState title="Nothing to report yet">
              No requests in the last {period.text}
              {project ? ` on ${project}` : ''}
              {model ? ` with ${model}` : ''}. Requests are counted from when they start until they finish.
            </EmptyState>
          ) : (
            <>
              <Notes report={report} />
              {view === 'summary' && (
                <>
                  <Tiles report={report} />
                  <TimeOverTime report={report} />
                </>
              )}
              {view === 'efficiency' && <Efficiency project={project} projects={allProjects} minutes={minutes} period={period.text} />}
              {view === 'tokens' && <TokenUsage data={data} project={project} model={model} minutes={minutes} days={days} period={period.text} />}
              {view === 'work' && (
                <>
                  <TimeByType report={report} />
                  <Breakdown report={report} />
                </>
              )}
              {view === 'projects' && <Projects report={report} />}
              {view === 'models' && <Models report={report} />}
              {view === 'loops' && <LoopsView data={data} project={project} minutes={minutes} period={period.text} />}
              {view === 'stories' && <Stories report={report} />}
              {view === 'manager' && <ManagerCost report={report} project={project} />}
              {view === 'cache' && <CacheReads report={report} />}
            </>
          )}
        </>
      )}
    </>
  );
}

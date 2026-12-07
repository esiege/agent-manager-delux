// The Reporting tab: where the agents' time and tokens go, split into technical and
// non-technical work, by kind of work, project, day, model and story.

import '@mantine/charts/styles.css';

import { BarChart, DonutChart } from '@mantine/charts';
import {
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
  Button,
  Group,
  NumberInput,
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
  IconArrowUpRight,
  IconBook,
  IconBrain,
  IconCategory,
  IconCpu,
  IconDeviceDesktop,
  IconFlame,
  IconFolder,
  IconInfoCircle,
  IconLayoutDashboard,
  IconPlug,
  IconRepeat,
  type Icon,
} from '@tabler/icons-react';
import { useLocalStorage } from '@mantine/hooks';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { createColumnHelper, getCoreRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table';
import { Area, AreaChart, ResponsiveContainer, Tooltip as ChartTooltip } from 'recharts';
import { ComputerUsage, useComputers } from '../components/ComputerUsage';
import { LoopCosts } from '../components/LoopCosts';
import { DataTable } from '../components/DataTable';
import { MemoryBreakdown } from '../components/MemoryBreakdown';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { UpdatedAgo } from '../components/Time';
import { api } from '../lib/api';
import { buildLoopCosts } from '../lib/loopCosts';
import { allowancePerDay, calibrate, DEFAULT_PLAN, MAX_20X_WEEKLY, weeklyAllowance, type PlanSettings } from '../lib/plans';
import {
  buildRate,
  buildReport,
  formatCount,
  formatHours,
  MAX_TURN_HOURS,
  type Bucket,
  type GroupHours,
  type ManagerReport,
  type Rate,
  type RateSlice,
  type Report,
  type StoryRow,
  type TypeRow,
} from '../lib/reporting';
import { useSortParam, useUrlState } from '../lib/urlState';
import { usePolling } from '../lib/usePolling';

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
  { value: 'work', label: 'Kind of work', icon: IconCategory },
  { value: 'projects', label: 'Projects', icon: IconFolder },
  { value: 'models', label: 'Models', icon: IconBrain },
  { value: 'loops', label: 'Loops', icon: IconRepeat },
  { value: 'stories', label: 'Stories', icon: IconBook },
  { value: 'manager', label: "Manager's tokens", icon: IconPlug },
  { value: 'computers', label: 'Computers', icon: IconDeviceDesktop },
  { value: 'memory', label: 'Memory', icon: IconCpu },
] as const satisfies readonly { value: string; label: string; icon: Icon }[];
type View = (typeof VIEWS)[number]['value'];
/** Subtabs that show each PC's latest reading: the period, project, model and plan don't apply to them. */
const PC_VIEWS: readonly View[] = ['computers', 'memory'];

const loadLoops = (signal: AbortSignal) => api.loops(signal);
const loadTasks = (signal: AbortSignal) => api.tasks(signal);

/** Periods of a day or less reload often, to stay current; longer ones every 5 minutes. */
const SHORT_POLL_MS = 30_000;
const LONG_POLL_MS = 5 * 60_000;

/** Plan view: usage as a share of the plan's limit, tokens weighted by model and cache use (lib/plans). Only shares are shown. */
interface PlanView {
  /** Weighted tokens the plan allows over the whole window; 0 until calibrated. */
  allowance: number;
  /** Weighted tokens the plan allows per bar of the chart over time. */
  perBucket: number;
  /** The period in words, as in "in the last 7 days". */
  period: string;
}

/** How much of a day each bar of the chart over time covers. */
const BUCKET_DAYS: Record<Bucket, number> = { minute: 1 / 1440, hour: 1 / 24, day: 1, week: 7 };

const ofPlan = (cost: number, plan: PlanView) => (plan.allowance ? `${Math.round((cost / plan.allowance) * 100)}%` : '–');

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
  planWeekly,
}: {
  rate: Rate | null;
  project: string | null;
  model: string | null;
  period: Period;
  /** In the Plan view, the weighted tokens the plan allows a week; null in the Tokens view. */
  planWeekly: number | null;
}) {
  // In the Plan view the burn rate is the share of the weekly limit used per hour.
  const perHour = rate && planWeekly ? (rate.costPerHour / planWeekly) * 100 : 0;
  const lasts = rate && planWeekly && rate.costPerHour > 0 ? planWeekly / rate.costPerHour : null;
  const live = !!rate && rate.inPerMin + rate.outPerMin > 0;
  const fresh = rate ? rate.inPerMin - rate.cachedPerMin : 0;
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
          note={rate && rate.inPerMin > 0 ? `${formatCount(fresh)} fresh, ${formatCount(rate.cachedPerMin)} read from cache` : 'prompts, files and cache'}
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
          value={!rate ? '–' : planWeekly ? `${perHour < 10 ? perHour.toFixed(1) : Math.round(perHour)}%` : formatCount(perHourTokens)}
          unit={planWeekly ? 'of the weekly limit / hour' : 'tokens / hour'}
          note={
            !planWeekly
              ? 'in and out, at this rate'
              : lasts === null
                ? 'nothing used in this period'
                : `a week's limit lasts ${lasts < 48 ? formatHours(lasts) : `${(lasts / 24).toFixed(lasts < 240 ? 1 : 0)} days`} at this rate`
          }
          color="var(--mantine-color-text)"
        />
      </div>
    </Paper>
  );
}

function Tiles({ report, plan }: { report: Report; plan: PlanView | null }) {
  const t = report.totals;
  const tech = report.byGroup.technical;
  const nonTech = report.byGroup['non-technical'];
  const finishRate = t.ended ? Math.round((t.finished / t.ended) * 100) : null;
  return (
    <SimpleGrid cols={{ base: 2, sm: plan ? 3 : 2, lg: plan ? 5 : 4 }} spacing="sm" mb="md">
      <Stat
        label="Agent time"
        value={formatHours(t.hours)}
        note={t.hours ? `${Math.round((tech / t.hours) * 100)}% technical, ${Math.round((nonTech / t.hours) * 100)}% non-technical` : undefined}
      />
      <Stat label="Requests" value={formatCount(t.requests)} note={finishRate !== null ? `${finishRate}% finished` : undefined} />
      <Stat label="Finished work" value={formatCount(t.results)} note="reports of finished work" />
      <Stat label="Tokens" value={formatCount(t.tokens)} note={t.tokens ? 'incl. cache reads and writes' : 'none counted yet'} />
      {plan && (
        <Stat
          label="Plan usage"
          value={ofPlan(t.cost, plan)}
          note={plan.allowance ? `of what the plan allows in the last ${plan.period}` : 'set the weekly % Claude shows, above'}
        />
      )}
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

function TimeOverTime({ report, plan }: { report: Report; plan: PlanView | null }) {
  const data = report.byDay.map((d) => ({
    day: shortDay(d.day, report.bucket),
    technical: Number(d.technical.toFixed(4)),
    'non-technical': Number(d['non-technical'].toFixed(4)),
    other: Number(d.other.toFixed(4)),
    plan: plan && plan.perBucket > 0 ? Number(((d.cost / plan.perBucket) * 100).toFixed(1)) : 0,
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
      <Section
        title={`${plan ? 'Plan usage' : 'Tokens'} per ${report.bucket}`}
        description={
          plan
            ? `Share of what the plan allows per ${report.bucket}, tokens weighted by model and cache use.`
            : 'Tokens, when they were reported.'
        }
      >
        {report.noUsage ? (
          <NoUsageYet />
        ) : plan ? (
          <BarChart
            h={240}
            data={data}
            dataKey="day"
            series={[{ name: 'plan', label: 'Of plan', color: 'var(--am-series-technical)' }]}
            valueFormatter={(v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`}
            gridAxis="y"
            referenceLines={plan.perBucket > 0 ? [{ y: 100, label: 'Plan: 100%', color: 'red.6' }] : undefined}
            yAxisProps={{ domain: [0, (max: number) => Math.max(max, 100)] }}
            {...BAR_LOOK}
            barProps={{ radius: [4, 4, 0, 0] }}
          />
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
            <Table.Th>Project</Table.Th>
            <Table.Th ta="right">Hours</Table.Th>
            <Table.Th ta="right">Tokens</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {report.byProject.map((p) => (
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
            <Table.Th>Model</Table.Th>
            <Table.Th ta="right">Tokens</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {report.byModel.map((m) => (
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

function Breakdown({ report, plan }: { report: Report; plan: PlanView | null }) {
  const total = report.totals.hours;
  const rows: TypeRow[] = report.byType;
  return (
    <Section title="Breakdown by kind of work" description="The same, as a table, with requests, finished work and tokens.">
      <Table.ScrollContainer minWidth={720} type="native">
        <Table fz="sm" verticalSpacing={6} highlightOnHover aria-label="Breakdown by kind of work">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Kind of work</Table.Th>
              <Table.Th>Group</Table.Th>
              <Table.Th ta="right">Hours</Table.Th>
              <Table.Th ta="right">Share</Table.Th>
              <Table.Th ta="right">Requests</Table.Th>
              <Table.Th ta="right">Finished</Table.Th>
              <Table.Th ta="right">Finished work</Table.Th>
              <Table.Th ta="right">Tokens</Table.Th>
              {plan && <Table.Th ta="right">Of plan</Table.Th>}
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
                {plan && <Table.Td ta="right">{r.tokens ? ofPlan(r.cost, plan) : '–'}</Table.Td>}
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
  { name: 'instructions', label: 'CLAUDE.md section', color: 'var(--am-series-1)' },
  { name: 'commands', label: 'agentctl text', color: 'var(--am-series-2)' },
  { name: 'extra', label: 'Extra requests', color: 'var(--am-series-3)' },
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

function TipHead({ tip, children }: { tip: string; children: ReactNode }) {
  return (
    <Table.Th ta="right" style={{ whiteSpace: 'nowrap' }}>
      <Tooltip label={tip} multiline maw={300} openDelay={300}>
        <span style={{ textDecoration: 'underline dotted', textUnderlineOffset: 3 }}>{children}</span>
      </Tooltip>
    </Table.Th>
  );
}

/**
 * The tokens the agents use only because of Agent Manager Delux: its CLAUDE.md section, read with
 * every request; the agentctl commands they run, read again until the session is compacted; and
 * the requests made only to carry on after an agentctl call that ran alone. All of it is inside
 * the sessions' tokens, not on top of them.
 */
function ManagerCost({ manager: m, bucket, project }: { manager: ManagerReport; bucket: Bucket; project: string | null }) {
  const sectionRow = m.bySource.find((r) => r.source === 'instructions');
  const sectionTokens = sectionRow?.tokens ?? 0;
  const textTokens = m.tokens - sectionTokens - m.extraTokens;
  // Each part as a share of the sessions' plan usage, so the three add up to the whole extra.
  const sectionCost = sectionRow?.cost ?? 0;
  const textCost = Math.max(0, m.cost - sectionCost - m.extraCost);
  const chart = m.byDay.map((d) => ({ day: shortDay(d.day, bucket), instructions: d.instructions, commands: d.commands, extra: d.extra }));
  return (
    <Section
      id="manager"
      title="Agent Manager Delux's extra tokens"
      description={
        <>
          The tokens the agents use only because they report to Agent Manager Delux: without it, none of these would be spent. They&apos;re part of the
          sessions&apos; tokens on the other subtabs, not added on top. Requests an agent would make anyway count only for the manager&apos;s text in them. Its text
          is estimated at about 4 characters a token; extra requests are counted as the model reported them. Shares are of plan usage: tokens weighted
          by model and cache use, so cache reads, which most of these are, count for little.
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
            <Stat label="Extra plan usage" value={pct(m.cost, m.sessionCost)} note="of what the sessions take from the plan: the three parts together" />
            <Stat label="Extra tokens" value={formatCount(m.tokens)} note={`${pct(m.tokens, m.sessionTokens)} of the sessions' tokens, already in them`} />
            <Stat
              label="CLAUDE.md section"
              value={pct(sectionCost, m.sessionCost)}
              note={m.requests ? `of plan usage: ${formatCount(sectionTokens / m.requests)} tokens read with every request` : 'of plan usage'}
            />
            <Stat
              label="agentctl text"
              value={pct(textCost, m.sessionCost)}
              note={m.calls ? `of plan usage: ${formatCount(m.calls)} calls, ${formatCount(textTokens / m.calls)} tokens each with re-reads` : 'of plan usage'}
            />
            <Stat
              label="Extra requests"
              value={pct(m.extraCost, m.sessionCost)}
              note={
                m.extraRequests
                  ? `of plan usage: ${formatCount(m.extraRequests)} requests made only to carry on after an agentctl call on its own, ${formatCount(m.extraTokens / m.extraRequests)} tokens each`
                  : 'of plan usage: none counted yet. PCs count them once they run the newest agentctl (Update all PCs on the Keys tab).'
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
          />
          <Table.ScrollContainer minWidth={760} type="native">
            <Table fz="sm" verticalSpacing={4} aria-label="The extra tokens by source">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Source</Table.Th>
                  <Table.Th ta="right">Calls</Table.Th>
                  <TipHead tip="The command lines the agents wrote.">Written</TipHead>
                  <TipHead tip="What agentctl printed back, added to the context.">Printed</TipHead>
                  <TipHead tip="The manager's text read again by later requests, until the session was compacted. For the CLAUDE.md section: the section times the requests.">Re-read</TipHead>
                  <TipHead tip="Requests made only to carry on after the command ran in a step of its own: without it, the model wouldn't have been asked again. Run it with other work, or in the same command, and there are none.">
                    Extra requests
                  </TipHead>
                  <TipHead tip="What those extra requests read beyond the manager's text counted to the left: the rest of the conversation.">Their tokens</TipHead>
                  <Table.Th ta="right">Extra tokens</Table.Th>
                  <TipHead tip="This source's share of the sessions' plan usage: tokens weighted by model and cache use. The rows add up to Extra plan usage above.">Of plan usage</TipHead>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
                {m.bySource.map((r) => (
                  <Table.Tr key={r.source}>
                    <Table.Td>
                      <SourceName source={r.source} />
                    </Table.Td>
                    <Table.Td ta="right">{r.source === 'instructions' ? '–' : formatCount(r.calls)}</Table.Td>
                    <Table.Td ta="right">{formatCount(r.written)}</Table.Td>
                    <Table.Td ta="right">{formatCount(r.added)}</Table.Td>
                    <Table.Td ta="right">{formatCount(r.reread)}</Table.Td>
                    <Table.Td ta="right">{r.source === 'instructions' ? '–' : formatCount(r.extraRequests)}</Table.Td>
                    <Table.Td ta="right">{r.source === 'instructions' ? '–' : formatCount(r.extraTokens)}</Table.Td>
                    <Table.Td ta="right">{formatCount(r.tokens)}</Table.Td>
                    <Table.Td ta="right">{pct(r.cost, m.sessionCost)}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {!project && (
            <Table fz="sm" verticalSpacing={4} maw={520} aria-label="The extra tokens by project">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Project</Table.Th>
                  <Table.Th ta="right">Extra tokens</Table.Th>
                  <Table.Th ta="right">Of the project&apos;s</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
                {m.byProject.slice(0, TOP_PROJECTS).map((p) => (
                  <Table.Tr key={p.project}>
                    <Table.Td>{p.project}</Table.Td>
                    <Table.Td ta="right">{formatCount(p.tokens)}</Table.Td>
                    <Table.Td ta="right">{pct(p.tokens, p.sessionTokens)}</Table.Td>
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

function Notes({ report, plan }: { report: Report; plan: PlanView | null }) {
  const notes: ReactNode[] = [];
  if (report.noUsage) {
    notes.push(
      <>
        <b>No token counts yet.</b> Each PC starts sending them once it's on agentctl version 3: ask an agent on each PC to follow{' '}
        <code>update.md</code> (the Instructions tab has the link). Token counts then fill in from that point on.
      </>,
    );
  }
  if (plan && report.totals.unpricedTokens > 0) {
    notes.push(<>{formatCount(report.totals.unpricedTokens)} tokens are from models the plan math doesn't know yet and are left out of plan usage.</>);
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

/**
 * The Plan view's settings. Anthropic doesn't publish what a plan allows, so the owner types the
 * weekly percentage Claude shows and the page works out 100% from the last 7 days.
 */
function PlanControls({
  settings,
  costLast7Days,
  onChange,
}: {
  settings: PlanSettings;
  /** null when the period is under 7 days: the page doesn't hold a week to set the limit from. */
  costLast7Days: number | null;
  onChange: (next: PlanSettings) => void;
}) {
  const [percent, setPercent] = useState<number | string>('');
  const weekly = costLast7Days === null ? null : calibrate(costLast7Days, Number(percent));
  return (
    <Group gap="xs" mb="md" align="center" wrap="wrap">
      <Text size="xs" c="dimmed">
        Claude shows
      </Text>
      <NumberInput
        aria-label="Weekly limit used, as Claude shows it"
        size="xs"
        w={80}
        min={0}
        max={100}
        suffix="%"
        allowNegative={false}
        placeholder="%"
        value={percent}
        onChange={setPercent}
      />
      <Text size="xs" c="dimmed">
        of my weekly limit used
      </Text>
      <Button size="xs" variant="light" disabled={weekly === null} onClick={() => weekly !== null && onChange({ weekly })}>
        Set
      </Button>
      <Text size="xs" c="dimmed">
        {weeklyAllowance(settings) === MAX_20X_WEEKLY ? 'The weekly limit is an estimate for Claude Max 20x.' : 'The weekly limit is set from what Claude showed.'}
        {costLast7Days === null && ' Pick 7 days or more to set it.'}
      </Text>
      <Tooltip
        label="Plan limits follow compute, not raw tokens: most tokens are cache reads, which count for a tenth of fresh input or less, and bigger models count for more. Anthropic doesn't publish the limits, so read the weekly % from claude.ai Settings > Usage (or /usage in Claude Code) and this works out what 100% is from the last 7 days. Their week resets at a fixed time, so it's closest just before the reset."
        multiline
        maw={340}
      >
        <IconInfoCircle size={16} color="var(--mantine-color-dimmed)" aria-label="About plan usage" />
      </Tooltip>
    </Group>
  );
}

/** The Loops subtab: it loads the loops and their tasks only while it's open. */
function LoopsView({
  data,
  project,
  minutes,
  perDay,
  period,
}: {
  data: ReportingResponse;
  project: string | null;
  minutes: number;
  perDay: number;
  period: string;
}) {
  const loopsPoll = usePolling('reporting:loops', loadLoops, { intervalMs: LONG_POLL_MS });
  const tasksPoll = usePolling('reporting:tasks', loadTasks, { intervalMs: LONG_POLL_MS });
  const loopCosts = useMemo(
    () => (loopsPoll.data ? buildLoopCosts(data, loopsPoll.data.loops, tasksPoll.data?.tasks ?? null, { project, minutes }) : null),
    [data, loopsPoll.data, tasksPoll.data, project, minutes],
  );
  return <LoopCosts costs={loopCosts} perDay={perDay} period={period} onSaved={loopsPoll.refresh} />;
}

/** The Computers subtab: each PC's latest reading, loaded only while it's open. */
function ComputersView() {
  const computers = useComputers();
  return (
    <Section title="Computer usage" description="Each PC's CPU, memory, GPU and disks, measured every minute while a Claude Code session is open on it.">
      <ComputerUsage computers={computers} />
    </Section>
  );
}

/** The Memory subtab: what uses each PC's memory, loaded only while it's open. */
function MemoryView() {
  const computers = useComputers();
  return (
    <Section
      title="Memory"
      description="What uses each PC's memory: each Claude Code session with everything it started, then the biggest programs. In RAM is what's in memory now; committed is what a program asked for, and what doesn't fit in RAM is compressed or sits in the page file, which slows the PC down."
    >
      <MemoryBreakdown computers={computers} />
    </Section>
  );
}

export function ReportingPage() {
  const { params, update } = useUrlState();
  const view: View = VIEWS.find((v) => v.value === params.get('view'))?.value ?? 'summary';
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

  // Plan or API is how this browser's owner pays, not a filter of the view: kept in the browser.
  const [billing, setBilling] = useLocalStorage<'api' | 'plan'>({ key: 'am-reporting-billing', defaultValue: 'api', getInitialValueInEffect: false });
  // v2: the allowance is weighted tokens now, not raw tokens; the old settings don't carry over.
  const [settings, setSettings] = useLocalStorage<PlanSettings>({ key: 'am-reporting-plan-v2', defaultValue: DEFAULT_PLAN, getInitialValueInEffect: false });
  const plan: PlanView | null =
    billing === 'plan' && report
      ? { allowance: (allowancePerDay(settings) * minutes) / 1440, perBucket: allowancePerDay(settings) * BUCKET_DAYS[report.bucket], period: period.text }
      : null;

  return (
    <>
      <PageHeader title="Reporting">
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
            <SegmentedControl
              aria-label="Billing"
              data={[
                { value: 'api', label: 'Tokens' },
                { value: 'plan', label: 'Plan' },
              ]}
              value={billing}
              onChange={(value) => setBilling(value as 'api' | 'plan')}
            />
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
        <ComputersView />
      ) : view === 'memory' ? (
        <MemoryView />
      ) : (
        <>
          {view === 'summary' && (
            <LiveRate rate={rate} project={project} model={model} period={period} planWeekly={billing === 'plan' ? weeklyAllowance(settings) : null} />
          )}
          {billing === 'plan' && <PlanControls settings={settings} costLast7Days={days >= 7 ? (report?.costLast7Days ?? 0) : null} onChange={setSettings} />}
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
              <Notes report={report} plan={plan} />
              {view === 'summary' && (
                <>
                  <Tiles report={report} plan={plan} />
                  <TimeOverTime report={report} plan={plan} />
                </>
              )}
              {view === 'work' && (
                <>
                  <TimeByType report={report} />
                  <Breakdown report={report} plan={plan} />
                </>
              )}
              {view === 'projects' && <Projects report={report} />}
              {view === 'models' && <Models report={report} />}
              {view === 'loops' && <LoopsView data={data} project={project} minutes={minutes} perDay={allowancePerDay(settings)} period={period.text} />}
              {view === 'stories' && <Stories report={report} />}
              {view === 'manager' && <ManagerCost manager={report.manager} bucket={report.bucket} project={project} />}
            </>
          )}
        </>
      )}
    </>
  );
}

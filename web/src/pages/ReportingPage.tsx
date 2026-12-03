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
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { IconArrowDownRight, IconArrowUpRight, IconFlame, IconInfoCircle } from '@tabler/icons-react';
import { useLocalStorage } from '@mantine/hooks';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Area, AreaChart, ResponsiveContainer, Tooltip as ChartTooltip } from 'recharts';
import { ComputerUsage } from '../components/ComputerUsage';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { UpdatedAgo } from '../components/Time';
import { api } from '../lib/api';
import { allowancePerDay, calibrate, DEFAULT_PLAN, MAX_20X_WEEKLY, weeklyAllowance, type PlanSettings } from '../lib/plans';
import {
  buildRate,
  buildReport,
  formatCost,
  formatCount,
  formatHours,
  type Bucket,
  type GroupHours,
  type Rate,
  type RateSlice,
  type Report,
  type TypeRow,
} from '../lib/reporting';
import { useUrlState } from '../lib/urlState';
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

/** Periods of a day or less reload often, to stay current; longer ones every 5 minutes. */
const SHORT_POLL_MS = 30_000;
const LONG_POLL_MS = 5 * 60_000;

/** Plan view: usage as a share of the plan's limit, measured in API-equivalent dollars (lib/plans). */
interface PlanView {
  /** API-equivalent dollars the plan allows over the whole window; 0 until calibrated. */
  allowance: number;
  /** Dollars the plan allows per bar of the chart over time. */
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

function Section({ title, description, className, children }: { title: string; description?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md" className={className}>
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
  /** In the Plan view, the API-equivalent dollars the plan allows a week; null in the API view. */
  planWeekly: number | null;
}) {
  // In the Plan view the burn rate is the share of the weekly limit used per hour.
  const perHour = rate && planWeekly ? (rate.costPerHour / planWeekly) * 100 : 0;
  const lasts = rate && planWeekly && rate.costPerHour > 0 ? planWeekly / rate.costPerHour : null;
  const live = !!rate && rate.inPerMin + rate.outPerMin > 0;
  const fresh = rate ? rate.inPerMin - rate.cachedPerMin : 0;
  const count = (n: number) => (rate ? formatCount(n) : '–');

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
          value={!rate ? '–' : planWeekly ? `${perHour < 10 ? perHour.toFixed(1) : Math.round(perHour)}%` : formatCost(rate.costPerHour)}
          unit={planWeekly ? 'of the weekly limit / hour' : '/ hour'}
          note={
            !planWeekly
              ? 'at API list prices, at this rate'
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
    <SimpleGrid cols={{ base: 2, sm: 3, lg: 5 }} spacing="sm" mb="md">
      <Stat
        label="Agent time"
        value={formatHours(t.hours)}
        note={t.hours ? `${Math.round((tech / t.hours) * 100)}% technical, ${Math.round((nonTech / t.hours) * 100)}% non-technical` : undefined}
      />
      <Stat label="Requests" value={formatCount(t.requests)} note={finishRate !== null ? `${finishRate}% finished` : undefined} />
      <Stat label="Finished work" value={formatCount(t.results)} note="reports of finished work" />
      <Stat label="Tokens" value={formatCount(t.tokens)} note={t.tokens ? 'incl. cache reads and writes' : 'none counted yet'} />
      {plan ? (
        <Stat
          label="Plan usage"
          value={ofPlan(t.cost, plan)}
          note={
            plan.allowance
              ? `${formatCost(t.cost)} of ${formatCost(plan.allowance)} API-equivalent in the last ${plan.period}`
              : 'set the weekly % Claude shows, above'
          }
        />
      ) : (
        <Stat
          label="API cost"
          value={formatCost(t.cost)}
          note={
            <Tooltip label="What these tokens would cost at Anthropic's API list prices. On a Claude subscription they aren't billed per token." multiline maw={300}>
              <span style={{ textDecoration: 'underline dotted', cursor: 'help' }}>at API list prices</span>
            </Tooltip>
          }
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
    cost: Number(d.cost.toFixed(4)),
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
        title={`${plan ? 'Plan usage' : 'API cost'} per ${report.bucket}`}
        description={
          plan
            ? `Tokens at API list prices, against what the plan allows per ${report.bucket}.`
            : 'Tokens at API list prices, when they were reported.'
        }
      >
        {report.noUsage ? (
          <NoUsageYet />
        ) : plan ? (
          <BarChart
            h={240}
            data={data}
            dataKey="day"
            series={[{ name: 'cost', label: 'API-equivalent', color: 'var(--am-series-technical)' }]}
            valueFormatter={formatCost}
            gridAxis="y"
            referenceLines={plan.perBucket > 0 ? [{ y: plan.perBucket, label: `Plan: ${formatCost(plan.perBucket)}`, color: 'red.6' }] : undefined}
            yAxisProps={{ domain: [0, (max: number) => Math.max(max, plan.perBucket)] }}
            {...BAR_LOOK}
            barProps={{ radius: [4, 4, 0, 0] }}
          />
        ) : (
          <BarChart
            h={240}
            data={data}
            dataKey="day"
            series={[{ name: 'cost', label: 'API cost', color: 'var(--am-series-technical)' }]}
            valueFormatter={formatCost}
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

function Projects({ report, plan }: { report: Report; plan: PlanView | null }) {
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
      <Table mt="sm" fz="sm" verticalSpacing={4} aria-label={`Hours and ${plan ? 'tokens' : 'cost'} per project`}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Project</Table.Th>
            <Table.Th ta="right">Hours</Table.Th>
            <Table.Th ta="right">{plan ? 'Tokens' : 'API cost'}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {report.byProject.map((p) => (
            <Table.Tr key={p.project}>
              <Table.Td>{p.project}</Table.Td>
              <Table.Td ta="right">{formatHours(p.hours)}</Table.Td>
              <Table.Td ta="right">{report.noUsage ? '–' : plan ? formatCount(p.tokens) : formatCost(p.cost)}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Section>
  );
}

function Models({ report, plan }: { report: Report; plan: PlanView | null }) {
  if (report.noUsage) {
    return (
      <Section title="Models" description={plan ? 'Tokens per model.' : 'Tokens and cost per model.'}>
        <NoUsageYet />
      </Section>
    );
  }
  const data = report.byModel.map((m) => ({ model: m.model, cost: Number((m.cost ?? 0).toFixed(2)), tokens: m.tokens }));
  return (
    <Section title="Models" description={plan ? 'Tokens per model.' : 'API cost per model, with all its tokens.'}>
      <BarChart
        h={Math.max(120, data.length * 34 + 30)}
        data={data}
        dataKey="model"
        orientation="vertical"
        series={[plan ? { name: 'tokens', label: 'Tokens', color: 'var(--am-series-technical)' } : { name: 'cost', label: 'API cost', color: 'var(--am-series-technical)' }]}
        valueFormatter={plan ? formatCount : formatCost}
        gridAxis="x"
        yAxisProps={{ width: 150 }}
        {...BAR_LOOK}
        barProps={{ radius: [0, 4, 4, 0] }}
      />
      <Table mt="sm" fz="sm" verticalSpacing={4} aria-label="Tokens and cost per model">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Model</Table.Th>
            <Table.Th ta="right">Tokens</Table.Th>
            {!plan && <Table.Th ta="right">API cost</Table.Th>}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {report.byModel.map((m) => (
            <Table.Tr key={m.model}>
              <Table.Td>{m.model}</Table.Td>
              <Table.Td ta="right">{formatCount(m.tokens)}</Table.Td>
              {!plan && <Table.Td ta="right">{m.cost === null ? 'no price known' : formatCost(m.cost)}</Table.Td>}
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
    <Section title="Breakdown by kind of work" description="Everything above, as a table.">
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
              <Table.Th ta="right">{plan ? 'Of plan' : 'API cost'}</Table.Th>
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
                <Table.Td ta="right">{!r.tokens ? '–' : !plan ? formatCost(r.cost) : ofPlan(r.cost, plan)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Section>
  );
}

const TOP_STORIES = 20;

function Stories({ report, plan }: { report: Report; plan: PlanView | null }) {
  const rows = report.stories.slice(0, TOP_STORIES);
  return (
    <Section title="Stories" description={`Where the most time went${report.stories.length > TOP_STORIES ? `: top ${TOP_STORIES} of ${report.stories.length}` : ''}.`}>
      <Table.ScrollContainer minWidth={720} type="native">
        <Table fz="sm" verticalSpacing={6} highlightOnHover aria-label="Stories by time spent">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Story</Table.Th>
              <Table.Th>Project</Table.Th>
              <Table.Th>Kind of work</Table.Th>
              <Table.Th ta="right">Hours</Table.Th>
              <Table.Th ta="right">Requests</Table.Th>
              <Table.Th ta="right">{plan ? 'Tokens' : 'API cost'}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
            {rows.map((s) => (
              <Table.Tr key={`${s.project}/${s.story}`}>
                <Table.Td maw={420}>
                  <Text size="sm" truncate="end" title={s.story}>
                    {s.story}
                  </Text>
                </Table.Td>
                <Table.Td style={{ whiteSpace: 'nowrap' }}>{s.project}</Table.Td>
                <Table.Td>
                  <TypeLabel type={s.type} guessed={s.source === 'kind'} />
                </Table.Td>
                <Table.Td ta="right">{formatHours(s.hours)}</Table.Td>
                <Table.Td ta="right">{s.requests}</Table.Td>
                <Table.Td ta="right">{plan ? (s.tokens ? formatCount(s.tokens) : '–') : s.cost ? formatCost(s.cost) : '–'}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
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
        <code>update.md</code> (the Instructions tab has the link). Costs then fill in from that point on.
      </>,
    );
  }
  if (!plan && report.totals.unpricedTokens > 0) {
    notes.push(<>{formatCount(report.totals.unpricedTokens)} tokens are from models with no known price and are left out of the cost.</>);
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
        Plan allows about {formatCost(weeklyAllowance(settings))} a week at API prices
        {weeklyAllowance(settings) === MAX_20X_WEEKLY ? ' (an estimate for Claude Max 20x).' : '.'}
        {costLast7Days === null && ' Pick 7 days or more to set it.'}
      </Text>
      <Tooltip
        label="Plan limits follow compute, roughly API prices, not raw tokens: most tokens are cache reads, which cost a tenth of fresh input or less. Anthropic doesn't publish the limits, so read the weekly % from claude.ai Settings > Usage (or /usage in Claude Code) and this works out what 100% is from the last 7 days. Their week resets at a fixed time, so it's closest just before the reset."
        multiline
        maw={340}
      >
        <IconInfoCircle size={16} color="var(--mantine-color-dimmed)" aria-label="About plan usage" />
      </Tooltip>
    </Group>
  );
}

export function ReportingPage() {
  const { params, update } = useUrlState();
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
  // v2: the allowance is API-equivalent dollars now, not tokens; the old token settings don't carry over.
  const [settings, setSettings] = useLocalStorage<PlanSettings>({ key: 'am-reporting-plan-v2', defaultValue: DEFAULT_PLAN, getInitialValueInEffect: false });
  const plan: PlanView | null =
    billing === 'plan' && report
      ? { allowance: (allowancePerDay(settings) * minutes) / 1440, perBucket: allowancePerDay(settings) * BUCKET_DAYS[report.bucket], period: period.text }
      : null;

  return (
    <>
      <PageHeader title="Reporting">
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
          label="Tokens and cost are known per model. Agent time, requests and finished work go by the model the agent is on now."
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
            { value: 'api', label: 'API' },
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
      </PageHeader>
      <LiveRate rate={rate} project={project} model={model} period={period} planWeekly={billing === 'plan' ? weeklyAllowance(settings) : null} />
      {billing === 'plan' && <PlanControls settings={settings} costLast7Days={days >= 7 ? (report?.costLast7Days ?? 0) : null} onChange={setSettings} />}
      {!report ? (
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
          <Tiles report={report} plan={plan} />
          <TimeByType report={report} />
          <TimeOverTime report={report} plan={plan} />
          <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md" mb="md">
            <Projects report={report} plan={plan} />
            <Models report={report} plan={plan} />
          </SimpleGrid>
          <Stack gap="md">
            <Breakdown report={report} plan={plan} />
            <Stories report={report} plan={plan} />
          </Stack>
        </>
      )}
      <Box mt="md">
        <Section title="Computer usage" description="Each PC's CPU, memory, GPU and disks, measured every minute while a Claude Code session is open on it.">
          <ComputerUsage />
        </Section>
      </Box>
    </>
  );
}

// The Tasks tab's Metrics view: what got done and when, how the backlog moved, how long tasks take,
// and what they're about (kind of work, topics, sprints, projects). The math is in lib/taskMetrics;
// colors follow the board's columns: Done teal, In progress blue, Blocked red, New muted grey.
// Every number counts effort points (a task with none yet counts 0), or tasks when asked.

import '@mantine/charts/styles.css';

import { BarChart, ChartLegend, ChartTooltip, type ChartTooltipProps } from '@mantine/charts';
import { TASK_EFFORT_MAX_DAYS, WORK_GROUP_LABEL, WORK_TYPE_INFO, type TaskEffort, type TaskEffortResponse, type TaskMeasure, type TaskSummary, type WorkGroup } from '@agent-manager-delux/shared';
import { Anchor, Button, Code, Group, Paper, SimpleGrid, Stack, Table, Text, Title, Tooltip, UnstyledButton } from '@mantine/core';
import { useMemo, useState, type ReactNode } from 'react';
import { Area, AreaChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip as RechartsTooltip, XAxis, YAxis } from 'recharts';
import { ENOUGH_TASKS, engineComparison, shareText, type EngineRow } from '../lib/effortCompare';
import { modelLabel, plural } from '../lib/labels';
import { formatCount, formatHours } from '../lib/reporting';
import { BUCKET_TEXT, formatSpan, projectedDone, inProgressHoursOf, leadHoursOf, periodLabel, waitHoursOf, taskKind, totalOf, type NamedRow, type StateCounts, type TaskMetrics as Metrics, type TopicRow } from '../lib/taskMetrics';
import { closerName, type Closer, type TaskLoopMetrics } from '../lib/taskLoops';
import { RateTasksButton } from './RateTasks';
import { nonZeroTooltip, withoutZeros } from './NonZeroTooltip';
import { SortTh, useTableSort } from './SortTh';
import { TaskLoops, type LoopSegment } from './TaskLoops';
import { RelativeTime } from './Time';

const COLOR = {
  done: 'var(--mantine-color-teal-filled)',
  doing: 'var(--mantine-color-blue-filled)',
  blocked: 'var(--mantine-color-red-filled)',
  waiting: 'var(--am-series-other)',
} as const;

/** The faded Done of a period still going on: where it's headed by its end. */
const PROJECTED_COLOR = 'color-mix(in srgb, var(--mantine-color-teal-filled) 30%, transparent)';

const STATE_LABEL = { done: 'Done', doing: 'In progress', blocked: 'Blocked', waiting: 'New' } as const;
type State = keyof typeof STATE_LABEL;
const STATES: State[] = ['done', 'doing', 'blocked', 'waiting'];

/** The same look as the Reporting tab's charts: thin bars, a surface gap between segments, solid hairline grid. */
const BAR_LOOK = {
  maxBarWidth: 24,
  strokeDasharray: '0',
  tooltipAnimationDuration: 120,
  barProps: { stroke: 'var(--mantine-color-body)', strokeWidth: 1 },
} as const;

const GROUP_COLOR: Record<WorkGroup, string> = {
  technical: 'var(--am-series-technical)',
  'non-technical': 'var(--am-series-nontechnical)',
  other: 'var(--am-series-other)',
};

const n = (v: number) => v.toLocaleString();
const tasksText = (v: number) => (v === 1 ? '1 task' : `${n(v)} tasks`);
/** An amount in what's measured: "1 point", "12 points", "3 tasks". */
const amount = (v: number, measure: TaskMeasure) => (measure === 'tasks' ? tasksText(v) : v === 1 ? '1 point' : `${n(v)} points`);
/** What's measured, as a heading's first word: "Points", "Tasks". */
const Unit = (measure: TaskMeasure) => (measure === 'tasks' ? 'Tasks' : 'Points');
const NUMERIC = { fontVariantNumeric: 'tabular-nums' } as const;

function Section({ title, description, className, action, children }: { title: string; description?: ReactNode; className?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md" className={className}>
      <Stack gap={4} mb="sm">
        <Group justify="space-between" gap="xs">
          <Title order={2} size="h5">
            {title}
          </Title>
          {action}
        </Group>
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

function Swatch({ color }: { color: string }) {
  return <span aria-hidden className="am-tm-swatch" style={{ background: color }} />;
}

/** The states' colors, once above a list of bars. */
function StateLegend({ states }: { states: State[] }) {
  return (
    <Group gap="md" mb="xs">
      {states.map((s) => (
        <Group key={s} gap={6} wrap="nowrap">
          <Swatch color={COLOR[s]} />
          <Text size="xs" c="dimmed">
            {STATE_LABEL[s]}
          </Text>
        </Group>
      ))}
    </Group>
  );
}

/** Which states any of the rows has, so the legend lists only what's on the bars. */
const statesIn = (rows: StateCounts[]): State[] => STATES.filter((s) => rows.some((r) => r[s] > 0));

/** A row's tasks as one bar, as long as its share of the longest row; each state a segment. */
function StateBar({ row, longest, name, measure }: { row: StateCounts; longest: number; name: string; measure: TaskMeasure }) {
  const total = totalOf(row);
  return (
    <div className="am-tm-track" role="img" aria-label={`${name}: ${STATES.filter((s) => row[s]).map((s) => `${amount(row[s], measure)} ${STATE_LABEL[s].toLowerCase()}`).join(', ')}`}>
      <div className="am-tm-bar" style={{ width: `${Math.max(2, (total / longest) * 100)}%` }}>
        {STATES.filter((s) => row[s] > 0).map((s) => (
          <Tooltip key={s} label={`${STATE_LABEL[s]}: ${amount(row[s], measure)}`}>
            <span className="am-tm-seg" style={{ flexGrow: row[s], background: COLOR[s] }} />
          </Tooltip>
        ))}
      </div>
    </div>
  );
}

/**
 * Rows of bars by state, with each row's done share and what got done in the period. A row can be
 * picked (a topic, group or project then filters the view).
 */
function BarList<R extends StateCounts>({
  rows,
  name,
  label,
  onPick,
  pickLabel,
  periodText,
  measure,
}: {
  measure: TaskMeasure;
  rows: R[];
  name: (r: R) => string;
  label?: (r: R) => ReactNode;
  onPick?: (r: R) => void;
  pickLabel?: (r: R) => string;
  periodText: string;
}) {
  const longest = Math.max(1, ...rows.map(totalOf));
  return (
    <>
      <StateLegend states={statesIn(rows)} />
      <div className="am-tm-list">
        {rows.map((r) => {
          const total = totalOf(r);
          const head = label ? label(r) : <Text size="sm" truncate>{name(r)}</Text>;
          return (
            <div key={name(r)} className="am-tm-row">
              {onPick ? (
                <UnstyledButton className="am-tm-name" onClick={() => onPick(r)} aria-label={pickLabel?.(r)} title={pickLabel?.(r)}>
                  {head}
                </UnstyledButton>
              ) : (
                <div className="am-tm-name">{head}</div>
              )}
              <StateBar row={r} longest={longest} name={name(r)} measure={measure} />
              <Tooltip label={`${n(r.done)} of ${amount(total, measure)} done; ${n(r.doneInPeriod)} in the last ${periodText}${measure === 'points' ? ` (${tasksText(r.tasks)} in all)` : ''}`}>
                <Text size="xs" c="dimmed" className="am-tm-count" style={NUMERIC}>
                  {n(r.done)}/{n(total)}
                  {r.doneInPeriod > 0 && <span className="am-tm-recent"> +{n(r.doneInPeriod)}</span>}
                </Text>
              </Tooltip>
            </div>
          );
        })}
      </div>
    </>
  );
}

// ---- The parts ----

function Tiles({ m, periodText }: { m: Metrics; periodText: string }) {
  const t = m.totals;
  // Under a day, the rate is per hour.
  const hourly = m.days < 1;
  const rate = t.done / (hourly ? m.days * 24 : m.days);
  const change = t.donePrev ? Math.round(((t.done - t.donePrev) / t.donePrev) * 100) : null;
  const net = t.added - t.done - t.dropped;
  const open = t.waiting + t.doing + t.blocked;
  const points = m.measure === 'points';
  return (
    <SimpleGrid cols={{ base: 2, sm: 3, lg: 5 }} spacing="sm" mb="md">
      <Stat
        label={points ? 'Points done' : 'Done'}
        value={n(t.done)}
        note={
          <>
            {rate >= 10 ? Math.round(rate) : rate.toFixed(1)} {hourly ? 'an hour' : 'a day'}
            {points ? ` · ${tasksText(t.doneTasks)}` : ''}
            {change !== null ? ` · ${change >= 0 ? '+' : ''}${change}% on the ${periodText} before` : t.done ? ' · none the period before' : ''}
          </>
        }
      />
      <Stat
        label={points ? 'Points added' : 'Added'}
        value={n(t.added)}
        note={net === 0 ? 'the backlog held steady' : `the backlog ${net > 0 ? 'grew' : 'shrank'} by ${amount(Math.abs(net), m.measure)}`}
      />
      <Stat label={points ? 'Points open now' : 'Open now'} value={n(open)} note={`${n(t.doing)} in progress${t.blocked ? `, ${n(t.blocked)} blocked` : ''}, ${n(t.waiting)} new`} />
      <Stat
        label="Time to done"
        value={formatSpan(t.leadHours)}
        note={t.leadHours === null ? 'nothing done yet' : t.cycleCount ? `median from added; ${formatSpan(t.cycleHours)} once started` : 'median, from added'}
      />
      <Stat label="Progress" value={t.counted ? `${Math.round((t.allDone / t.counted) * 100)}%` : '–'} note={`${n(t.allDone)} of ${amount(t.counted, m.measure)} done`} />
    </SimpleGrid>
  );
}

const FLOW_SERIES = [
  { name: 'done', label: 'Done', color: COLOR.done },
  { name: 'doing', label: 'In progress', color: COLOR.doing },
  { name: 'waiting', label: 'New', color: COLOR.waiting },
];

/**
 * The backlog stacked over time: Done at the bottom, then In progress, then New. Drawn with recharts
 * itself: Mantine's AreaChart wraps each area in a fragment, which recharts 2 can't see under React 19.
 */
function FlowChart({ data }: { data: { when: string; done: number; doing: number; waiting: number }[] }) {
  const tick = { fontSize: 12, fill: 'var(--mantine-color-dimmed)' };
  return (
    <div style={{ height: 240 }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 0, right: 8, bottom: 0, left: 0 }}>
          <Legend
            verticalAlign="top"
            height={32}
            content={(p) => <ChartLegend payload={p.payload} onHighlight={() => undefined} legendPosition="top" series={FLOW_SERIES} />}
          />
          <CartesianGrid vertical={false} stroke="var(--mantine-color-default-border)" />
          <XAxis dataKey="when" tick={{ ...tick, transform: 'translate(0, 10)' }} stroke="" tickLine={false} interval="preserveStartEnd" minTickGap={5} />
          <YAxis tick={{ ...tick, transform: 'translate(-10, 0)' }} stroke="" tickLine={false} allowDecimals={false} width={48} tickFormatter={n} />
          <RechartsTooltip
            isAnimationActive={false}
            cursor={{ stroke: 'var(--mantine-color-dimmed)', strokeWidth: 1 }}
            content={({ label, payload }) => <ChartTooltip label={label} payload={withoutZeros(payload).reverse()} series={FLOW_SERIES} valueFormatter={n} />}
          />
          {FLOW_SERIES.map((s) => (
            <Area
              key={s.name}
              type="linear"
              dataKey={s.name}
              name={s.name}
              stackId="flow"
              stroke={s.color}
              strokeWidth={2}
              fill={s.color}
              fillOpacity={0.35}
              isAnimationActive={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--mantine-color-body)', fill: s.color }}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function OverTime({ m }: { m: Metrics }) {
  const per = BUCKET_TEXT[m.bucket];
  // The period going on is only partly over: a faded bar on its Done shows where it's headed.
  const proj = projectedDone(m);
  const last = m.periods.length - 1;
  const bars = m.periods.map((p, i) => ({
    when: periodLabel(p.key, m.bucket),
    added: p.added,
    done: p.done,
    projected: proj && i === last ? Math.max(0, proj.projected - p.done) : 0,
  }));
  const barSeries = [
    { name: 'added', label: 'Added', color: COLOR.waiting },
    { name: 'done', label: 'Done', color: COLOR.done, stackId: 'done' },
    ...(proj ? [{ name: 'projected', label: `Projected by the ${per}'s end`, color: PROJECTED_COLOR, stackId: 'done' }] : []),
  ];
  const tooltip = nonZeroTooltip(barSeries, n);
  // The projected row says the whole likely total, not just what's on top of Done.
  const tooltipProps = {
    content: ({ label, payload }: { label?: string | number; payload?: NonNullable<ChartTooltipProps['payload']> }) =>
      tooltip.content({
        label,
        payload: payload?.map((r) =>
          r.dataKey === 'projected' && proj && r.value ? { ...r, value: proj.projected, payload: { ...r.payload, projected: proj.projected } } : r,
        ),
      }),
  };
  const flow = m.flow.map((f) => ({ when: periodLabel(f.key, m.bucket), done: f.done, doing: f.doing, waiting: f.waiting }));
  return (
    <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md" mb="md">
      <Section
        title={`${m.measure === 'points' ? 'Points added' : 'Added'} and done per ${per}`}
        description={`${m.measure === 'points' ? `Effort points of the tasks added to the backlog, and of the tasks finished, each ${per}.` : `Tasks added to the backlog, and tasks finished, each ${per}.`}${proj ? ` The faded bar on the last one is where its Done is headed by the ${per}'s end, at its rate so far.` : ''}`}
      >
        <BarChart
          h={240}
          data={bars}
          dataKey="when"
          series={barSeries}
          withLegend
          legendProps={{ verticalAlign: 'top', height: 32 }}
          valueFormatter={n}
          gridAxis="y"
          yAxisProps={{ allowDecimals: false }}
          {...BAR_LOOK}
          barProps={{ ...BAR_LOOK.barProps, radius: [4, 4, 0, 0] }}
          tooltipProps={tooltipProps}
        />
      </Section>
      <Section
        title="Backlog over time"
        description={`The ${m.measure === 'points' ? 'effort points of the tasks' : 'tasks'} at the end of each ${per}: done, in progress (blocked too) and new. Dropped ones leave it.`}
      >
        <FlowChart data={flow} />
      </Section>
    </SimpleGrid>
  );
}

const RECENT_SHOWN = 10;

/** A task's commit, linked when its repo is on the web: the work itself, for git show. */
function CommitLink({ t }: { t: Pick<TaskSummary, 'commit' | 'commitUrl'> }) {
  if (!t.commit) return <>–</>;
  const short = <Code fz="xs">{t.commit.slice(0, 7)}</Code>;
  return t.commitUrl ? (
    <Anchor href={t.commitUrl} target="_blank" rel="noreferrer" title="The commit that did it">
      {short}
    </Anchor>
  ) : (
    short
  );
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const plainSpan = (hours: number) => formatSpan(hours).replace('<1 min', 'under a minute');

/** A finished task's agent time: counted, none named it, not counted (done too long ago), or still loading. */
type AgentTime = { kind: 'counted'; e: TaskEffort } | { kind: 'none' } | { kind: 'old' } | { kind: 'loading' };

function agentTimeOf(t: TaskSummary, effort: TaskEffortResponse | null): AgentTime {
  if (!effort) return { kind: 'loading' };
  const e = effort.effort[t.id];
  if (e) return { kind: 'counted', e };
  return t.doneAt && t.doneAt < effort.doneSince ? { kind: 'old' } : { kind: 'none' };
}

const agentTimeText = (a: AgentTime) => (a.kind === 'counted' ? `${a.e.partial ? '≥ ' : ''}${formatSpan(a.e.seconds / 3600)}` : '–');

/** What a finished task's time columns come from: when it was added, started and done, and its agent time. */
function TimeLine({ t, agent }: { t: TaskSummary; agent: AgentTime }) {
  const wait = waitHoursOf(t);
  const doing = inProgressHoursOf(t);
  const lead = leadHoursOf(t);
  return (
    <Stack gap={2}>
      <Text size="xs">Added {when(t.createdAt)}</Text>
      {t.startedAt && wait !== null ? (
        <Text size="xs">
          Started {when(t.startedAt)}, after waiting {plainSpan(wait)}
        </Text>
      ) : (
        <Text size="xs">Never started here: it went straight to Done</Text>
      )}
      {t.doneAt && (
        <Text size="xs">
          Done {when(t.doneAt)}
          {doing !== null ? `, ${plainSpan(doing)} after it was started` : ''}
        </Text>
      )}
      {lead !== null && <Text size="xs">{plainSpan(lead)} from added to done in all</Text>}
      <Text size="xs" mt={4}>
        {agent.kind === 'counted'
          ? `Agents worked on it ${agent.e.partial ? 'at least ' : ''}${plainSpan(agent.e.seconds / 3600)}: ${plural(agent.e.requests, 'request')}${agent.e.sessions > 1 ? ` in ${plural(agent.e.sessions, 'session')}` : ''} named ${t.key}.`
          : agent.kind === 'none'
            ? `No agent's request named ${t.key} (in its story or a report of finished work), so its agent time isn't known.`
            : agent.kind === 'old'
              ? `Agent time is counted for tasks done in the last ${TASK_EFFORT_MAX_DAYS} days.`
              : 'Counting its agent time…'}
      </Text>
    </Stack>
  );
}

function RecentlyDone({
  m,
  closers,
  effort,
  allProjects,
  periodText,
  onOpen,
}: {
  m: Metrics;
  closers: Map<string, Closer> | null;
  effort: TaskEffortResponse | null;
  allProjects: boolean;
  periodText: string;
  onOpen: (t: TaskSummary) => void;
}) {
  const [all, setAll] = useState(false);
  const { rows: sorted, sort } = useTableSort(m.recent, {
    task: (t) => t.key,
    project: (t) => t.project,
    kind: (t) => WORK_TYPE_INFO[taskKind(t).type].label,
    points: (t) => t.points || null,
    closer: (t) => {
      const name = closers ? closerName(closers.get(t.id)) : (t.agentName ?? 'You');
      return name === '–' ? null : name;
    },
    commit: (t) => t.commit,
    waited: (t) => waitHoursOf(t),
    doing: (t) => inProgressHoursOf(t),
    agent: (t) => {
      const a = agentTimeOf(t, effort);
      return a.kind === 'counted' ? a.e.seconds : null;
    },
    done: (t) => (t.doneAt ? Date.parse(t.doneAt) : null),
  });
  const rows = all ? sorted : sorted.slice(0, RECENT_SHOWN);
  return (
    <Section
      title="Recently done"
      description={
        m.recent.length
          ? `${tasksText(m.recent.length)} finished in the last ${periodText}, the latest first. Waited and In progress are its time on the board; Agent time is how long agents actually worked on it.`
          : undefined
      }
    >
      {m.recent.length === 0 ? (
        <Text size="sm" c="dimmed" py="md" ta="center">
          Nothing finished in the last {periodText}.
        </Text>
      ) : (
        <>
          <Table.ScrollContainer minWidth={640} type="native">
            <Table fz="sm" verticalSpacing={6} highlightOnHover aria-label="Recently done tasks">
              <Table.Thead>
                <Table.Tr>
                  <SortTh sort={sort} col="task">
                    Task
                  </SortTh>
                  {allProjects && (
                    <SortTh sort={sort} col="project">
                      Project
                    </SortTh>
                  )}
                  <SortTh sort={sort} col="kind">
                    Kind of work
                  </SortTh>
                  <SortTh sort={sort} col="points" ta="right">
                    <Tooltip multiline w={260} label="Its effort points. A guess from its title and description shows dimmed.">
                      <span>Points</span>
                    </Tooltip>
                  </SortTh>
                  <SortTh sort={sort} col="closer">
                    Closed by
                  </SortTh>
                  <SortTh sort={sort} col="commit">
                    Commit
                  </SortTh>
                  <SortTh sort={sort} col="waited" ta="right">
                    <Tooltip multiline w={260} label="From added to started: how long it sat in New before an agent or you took it up.">
                      <span>Waited</span>
                    </Tooltip>
                  </SortTh>
                  <SortTh sort={sort} col="doing" ta="right">
                    <Tooltip multiline w={280} label="From started to done, by the clock. It counts the time between a loop's firings and waiting on builds or on you, not only work.">
                      <span>In progress</span>
                    </Tooltip>
                  </SortTh>
                  <SortTh sort={sort} col="agent" ta="right">
                    <Tooltip
                      multiline
                      w={300}
                      label="How long agents worked on it: their requests whose story or report of finished work named the task. A request that named several tasks is shared between them."
                    >
                      <span>Agent time</span>
                    </Tooltip>
                  </SortTh>
                  <SortTh sort={sort} col="done" ta="right">
                    Done
                  </SortTh>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.map((t) => {
                  const kind = taskKind(t);
                  const agent = agentTimeOf(t, effort);
                  const timeLine = <TimeLine t={t} agent={agent} />;
                  const span = (text: string, dim: boolean) => (
                    <Tooltip multiline w={320} label={timeLine}>
                      <Text span size="sm" c={dim ? 'dimmed' : undefined}>
                        {text}
                      </Text>
                    </Tooltip>
                  );
                  const wait = waitHoursOf(t);
                  const doing = inProgressHoursOf(t);
                  return (
                    <Table.Tr key={t.id}>
                      <Table.Td maw={460}>
                        <Anchor component="button" type="button" onClick={() => onOpen(t)} className="am-tm-task" title={t.title}>
                          <Code className="am-task-key">{t.key}</Code>
                          <Text span size="sm" truncate>
                            {t.title}
                          </Text>
                        </Anchor>
                      </Table.Td>
                      {allProjects && <Table.Td style={{ whiteSpace: 'nowrap' }}>{t.project}</Table.Td>}
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>
                        <Group gap={6} wrap="nowrap">
                          <Swatch color={GROUP_COLOR[WORK_TYPE_INFO[kind.type].group]} />
                          <Text size="sm" span c={kind.guessed ? 'dimmed' : undefined}>
                            {WORK_TYPE_INFO[kind.type].label}
                          </Text>
                        </Group>
                      </Table.Td>
                      <Table.Td ta="right" style={{ ...NUMERIC, whiteSpace: 'nowrap' }} c={t.points && !t.pointsGuessed ? undefined : 'dimmed'}>
                        {t.points || '–'}
                      </Table.Td>
                      <Table.Td style={{ whiteSpace: 'nowrap' }} c="dimmed">
                        {closers ? closerName(closers.get(t.id)) : (t.agentName ?? 'You')}
                      </Table.Td>
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>
                        <CommitLink t={t} />
                      </Table.Td>
                      <Table.Td ta="right" style={{ ...NUMERIC, whiteSpace: 'nowrap' }}>
                        {span(formatSpan(wait), wait === null)}
                      </Table.Td>
                      <Table.Td ta="right" style={{ ...NUMERIC, whiteSpace: 'nowrap' }}>
                        {span(formatSpan(doing), doing === null)}
                      </Table.Td>
                      <Table.Td ta="right" style={{ ...NUMERIC, whiteSpace: 'nowrap' }} fw={agent.kind === 'counted' ? 600 : undefined}>
                        {span(agent.kind === 'loading' ? '…' : agentTimeText(agent), agent.kind !== 'counted')}
                      </Table.Td>
                      <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
                        <RelativeTime iso={t.doneAt} size="sm" c="dimmed" />
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {m.recent.length > RECENT_SHOWN && (
            <Button variant="subtle" size="xs" mt="xs" onClick={() => setAll((a) => !a)}>
              {all ? 'Show the latest only' : `Show all ${n(m.recent.length)}`}
            </Button>
          )}
        </>
      )}
    </Section>
  );
}

function Kinds({ m, periodText }: { m: Metrics; periodText: string }) {
  const guessed = m.kinds.reduce((s, k) => s + k.guessed, 0);
  const total = m.kinds.reduce((s, k) => s + totalOf(k), 0);
  return (
    <Section
      title="Kind of work"
      description={
        <>
          The kind a task was given (<Code fz="xs">agentctl tasks add --type</Code>), or else what its title's words suggest
          {guessed ? `: ${n(guessed)} of ${n(total)} are guessed` : ''}. After the bar, done of all, and + done in the last {periodText}.
        </>
      }
    >
      {m.kinds.length === 0 ? (
        <Text size="sm" c="dimmed">
          No tasks.
        </Text>
      ) : (
        <BarList
          measure={m.measure}
          rows={m.kinds}
          name={(k) => k.label}
          periodText={periodText}
          label={(k) => (
            <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
              <Tooltip label={WORK_GROUP_LABEL[k.group]}>
                <Swatch color={GROUP_COLOR[k.group]} />
              </Tooltip>
              <Text size="sm" truncate>
                {k.label}
              </Text>
            </Group>
          )}
        />
      )}
    </Section>
  );
}

function Topics({ m, periodText, topic, onTopic }: { m: Metrics; periodText: string; topic: string | null; onTopic: (stem: string | null) => void }) {
  return (
    <Section title="Topics" description="The words task titles use most, singular and plural together. Pick one to see only its tasks, here and on the board.">
      {m.topics.length === 0 ? (
        <Text size="sm" c="dimmed">
          Not enough tasks to find topics in.
        </Text>
      ) : (
        <BarList
          measure={m.measure}
          rows={m.topics}
          name={(r: TopicRow) => r.name}
          periodText={periodText}
          onPick={(r) => onTopic(r.stem === topic ? null : r.stem)}
          pickLabel={(r) => (r.stem === topic ? `Show every topic again` : `Only tasks about "${r.name}"`)}
        />
      )}
    </Section>
  );
}

function TimeToDone({ m, periodText }: { m: Metrics; periodText: string }) {
  const data = m.spans.map((b) => ({ span: b.label, tasks: b.count }));
  return (
    <Section
      title="Time to done"
      description={`How long the tasks finished in the last ${periodText} took, from added to done${m.measure === 'points' ? ', in their effort points' : ''}.`}
    >
      {m.totals.doneTasks === 0 ? (
        <Text size="sm" c="dimmed" py="md" ta="center">
          Nothing finished in the last {periodText}.
        </Text>
      ) : (
        <BarChart
          h={220}
          data={data}
          dataKey="span"
          series={[{ name: 'tasks', label: Unit(m.measure), color: COLOR.done }]}
          valueFormatter={n}
          gridAxis="y"
          yAxisProps={{ allowDecimals: false }}
          {...BAR_LOOK}
          barProps={{ ...BAR_LOOK.barProps, radius: [4, 4, 0, 0] }}
        />
      )}
    </Section>
  );
}

function Ages({ m }: { m: Metrics }) {
  const data = m.ages.map((b) => ({ age: b.label, waiting: b.waiting, doing: b.doing, blocked: b.blocked }));
  const open = m.ages.reduce((s, b) => s + b.waiting + b.doing + b.blocked, 0);
  const series = (
    [
      { name: 'doing', label: 'In progress', color: COLOR.doing },
      { name: 'blocked', label: 'Blocked', color: COLOR.blocked },
      { name: 'waiting', label: 'New', color: COLOR.waiting },
    ] as const
  ).filter((s) => m.ages.some((b) => b[s.name] > 0));
  return (
    <Section
      title="Open tasks by age"
      description={`How long ago the tasks still open were added${m.measure === 'points' ? ', in their effort points' : ''}.`}
    >
      {open === 0 ? (
        <Text size="sm" c="dimmed" py="md" ta="center">
          {m.measure === 'points' && m.totals.unestimated ? 'Nothing open with effort points.' : 'Nothing open.'}
        </Text>
      ) : (
        <BarChart
          h={220}
          data={data}
          dataKey="age"
          type="stacked"
          series={[...series]}
          withLegend={series.length > 1}
          legendProps={{ verticalAlign: 'top', height: 32 }}
          valueFormatter={n}
          gridAxis="y"
          yAxisProps={{ allowDecimals: false }}
          {...BAR_LOOK}
          tooltipProps={nonZeroTooltip([...series], n)}
        />
      )}
    </Section>
  );
}

const engineName = (r: EngineRow) => (r.engine ? `${modelLabel(r.engine.model)}${r.engine.effort ? ` · ${r.engine.effort}` : ''}` : 'Mixed');

/** How tasks turned out by the model and effort they were worked at. */
function Engines({ tasks, effort, since, periodText, onRated }: { tasks: readonly TaskSummary[]; effort: TaskEffortResponse | null; since: number; periodText: string; onRated: () => void }) {
  const { rows, unknown, unrated } = useMemo(() => engineComparison(tasks, effort?.effort ?? {}, since), [tasks, effort, since]);
  const { rows: sorted, sort } = useTableSort(rows, {
    engine: engineName,
    tasks: (r) => r.tasks,
    size: (r) => r.pointsPerTask,
    rated: (r) => (r.rated ? r.ratings.good / r.rated : null),
    reopened: (r) => r.reopened / r.tasks,
    corrected: (r) => r.corrected / r.tasks,
    time: (r) => r.secondsPerPoint,
    tokens: (r) => r.tokensPerPoint,
  });
  const heads = [
    ['tasks', 'Tasks', 'Tasks done in the period, and those reopened in it that are not done again yet.'],
    ['size', 'Points per task', 'How big its tasks were. If one level gets the bigger tasks, its other numbers do not compare fairly.'],
    ['rated', 'Rated good', 'Of the tasks you rated, how many you rated Good. Hover a number for Okay and Poor.'],
    ['reopened', 'Reopened', 'Moved from Done back to an open column. Counts against what the task was first done at.'],
    ['corrected', 'Corrected', "Your next prompt in the session pushed back (\"no, that broke...\"). Loops' tasks rarely get a prompt from you, so theirs stays low."],
    ['time', 'Agent time per point', 'How long agents worked on the tasks, rework included, for each effort point.'],
    ['tokens', 'Tokens per point', "Input, output and cache writes, sub-agents' included, without cache reads."],
  ] as const;
  return (
    <Section
      title="Model and effort"
      action={rows.length > 0 && <RateTasksButton tasks={unrated} onRated={onRated} />}
      description={
        <>
          How the tasks finished in the last {periodText} turned out, by what their agents ran at. Mixed tasks ran at more than one.
          {effort && unknown > 0 ? ` Not known for ${tasksText(unknown)}, left out.` : ''} Under {ENOUGH_TASKS} tasks, counts show instead of percentages.
          {since < Date.now() - (TASK_EFFORT_MAX_DAYS + 1) * 86_400_000 ? ` Only the last ${TASK_EFFORT_MAX_DAYS} days are read.` : ''}
        </>
      }
    >
      {rows.length === 0 ? (
        <Text size="sm" c="dimmed" py="md" ta="center">
          {effort ? 'No finished task here has a known model and effort yet.' : 'Counting…'}
        </Text>
      ) : (
        <Table.ScrollContainer minWidth={800} type="native">
          <Table fz="sm" verticalSpacing={6} aria-label="Tasks by model and effort">
            <Table.Thead>
              <Table.Tr>
                <SortTh sort={sort} col="engine">
                  Model and effort
                </SortTh>
                {heads.map(([col, label, about]) => (
                  <SortTh key={col} sort={sort} col={col} ta="right">
                    <Tooltip multiline w={280} label={about}>
                      <span>{label}</span>
                    </Tooltip>
                  </SortTh>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody style={NUMERIC}>
              {sorted.map((r) => (
                <Table.Tr key={r.key}>
                  <Table.Td>{engineName(r)}</Table.Td>
                  <Table.Td ta="right">{n(r.tasks)}</Table.Td>
                  <Table.Td ta="right">{r.pointsPerTask === null ? '–' : r.pointsPerTask.toFixed(1)}</Table.Td>
                  <Table.Td ta="right">
                    {r.rated ? (
                      <Tooltip label={`${r.ratings.good} good, ${r.ratings.okay} okay, ${r.ratings.poor} poor, of ${tasksText(r.tasks)}`}>
                        <span>{shareText(r.ratings.good, r.rated)}</span>
                      </Tooltip>
                    ) : (
                      '–'
                    )}
                  </Table.Td>
                  <Table.Td ta="right">{shareText(r.reopened, r.tasks)}</Table.Td>
                  <Table.Td ta="right">{shareText(r.corrected, r.tasks)}</Table.Td>
                  <Table.Td ta="right">{r.secondsPerPoint === null ? '–' : formatSpan(r.secondsPerPoint / 3600)}</Table.Td>
                  <Table.Td ta="right">{r.tokensPerPoint === null ? '–' : formatCount(r.tokensPerPoint)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Section>
  );
}

// ---- The view ----

export function TaskMetrics({
  m,
  tasks,
  loops,
  effort,
  periodText,
  allProjects,
  topic,
  onTopic,
  onGroup,
  onProject,
  onOpen,
  onLoopSegment,
  onRated,
}: {
  m: Metrics;
  /** The tasks m counts. */
  tasks: readonly TaskSummary[];
  /** By loop, once the loops are loaded. */
  loops: TaskLoopMetrics | null;
  /** The finished tasks' agent time, once loaded. */
  effort: TaskEffortResponse | null;
  periodText: string;
  allProjects: boolean;
  topic: string | null;
  onTopic: (stem: string | null) => void;
  onGroup: (group: string) => void;
  onProject: (project: string) => void;
  onOpen: (t: TaskSummary) => void;
  /** A click on a segment of the loops' chart. */
  onLoopSegment?: (s: LoopSegment) => void;
  /** Tasks were rated: load them again. */
  onRated: () => void;
}) {
  return (
    <>
      <Tiles m={m} periodText={periodText} />
      {loops && (loops.rows.length > 0 || loops.closedByLoops > 0) && <TaskLoops lm={loops} days={m.days} periodText={periodText} onSegment={onLoopSegment} />}
      <div style={{ marginBottom: 'var(--mantine-spacing-md)' }}>
        <Engines tasks={tasks} effort={effort} since={m.since} periodText={periodText} onRated={onRated} />
      </div>
      <OverTime m={m} />
      <SimpleGrid cols={{ base: 1, md: 3 }} spacing="md" mb="md">
        <div className="am-span-2">
          <RecentlyDone m={m} closers={loops?.closers ?? null} effort={effort} allProjects={allProjects} periodText={periodText} onOpen={onOpen} />
        </div>
        <TimeToDone m={m} periodText={periodText} />
      </SimpleGrid>
      <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md" mb="md">
        <Topics m={m} periodText={periodText} topic={topic} onTopic={onTopic} />
        <Kinds m={m} periodText={periodText} />
      </SimpleGrid>
      <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md" mb="md">
        <Ages m={m} />
        {m.groups.length > 0 && (
          <Section title="Sprints and groups" description={`Each sprint, epic or milestone's tasks. Pick one to see only its tasks.`}>
            <BarList measure={m.measure} rows={m.groups} name={(r: NamedRow) => r.name} periodText={periodText} onPick={(r) => onGroup(r.name)} pickLabel={(r) => `Only ${r.name}`} />
          </Section>
        )}
        {allProjects && m.projects.length > 1 && (
          <Section title="Projects" description={`Each project's tasks. ${plural(m.projects.length, 'project')} have tasks; pick one to see only its own.`}>
            <BarList measure={m.measure} rows={m.projects} name={(r: NamedRow) => r.name} periodText={periodText} onPick={(r) => onProject(r.name)} pickLabel={(r) => `Only ${r.name}`} />
          </Section>
        )}
      </SimpleGrid>
    </>
  );
}

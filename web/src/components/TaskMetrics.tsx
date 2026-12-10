// The Tasks tab's Metrics view: what got done and when, how the backlog moved, how long tasks take,
// and what they're about (kind of work, topics, sprints, projects). The math is in lib/taskMetrics;
// colors follow the board's columns: Done teal, In progress blue, Blocked red, New muted grey.
// Every number counts effort points (a task with none yet counts 0), or tasks when asked.

import '@mantine/charts/styles.css';

import { BarChart, ChartLegend, ChartTooltip } from '@mantine/charts';
import { TASK_EFFORT_MAX_DAYS, WORK_GROUP_LABEL, WORK_TYPE_INFO, type TaskEffort, type TaskEffortResponse, type TaskMeasure, type TaskSummary, type WorkGroup } from '@agent-manager-delux/shared';
import { Alert, Anchor, Button, Code, Group, Paper, SimpleGrid, Stack, Table, Text, Title, Tooltip, UnstyledButton } from '@mantine/core';
import { IconInfoCircle } from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import { Area, AreaChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip as RechartsTooltip, XAxis, YAxis } from 'recharts';
import { plural } from '../lib/labels';
import { BUCKET_TEXT, formatSpan, inProgressHoursOf, leadHoursOf, periodLabel, waitHoursOf, taskKind, totalOf, type NamedRow, type StateCounts, type TaskMetrics as Metrics, type TopicRow } from '../lib/taskMetrics';
import { closerName, type Closer, type TaskLoopMetrics } from '../lib/taskLoops';
import { nonZeroTooltip, withoutZeros } from './NonZeroTooltip';
import { TaskLoops } from './TaskLoops';
import { RelativeTime } from './Time';

const COLOR = {
  done: 'var(--mantine-color-teal-filled)',
  doing: 'var(--mantine-color-blue-filled)',
  blocked: 'var(--mantine-color-red-filled)',
  waiting: 'var(--am-series-other)',
} as const;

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

/** Tasks with no points yet count 0: a PC guesses them a while after they come, or now when asked. */
function Unestimated({ m, onEstimate }: { m: Metrics; onEstimate: (() => Promise<void>) | null }) {
  const [asking, setAsking] = useState(false);
  const [asked, setAsked] = useState(false);
  const { unestimated, guessed } = m.totals;
  if (m.measure !== 'points' || (!unestimated && !guessed)) return null;
  return (
    <Alert variant="light" color={unestimated ? 'yellow' : 'blue'} icon={<IconInfoCircle size={18} />} mb="md">
      <Group justify="space-between" wrap="nowrap" align="flex-start" gap="md">
        <Text size="sm">
          {unestimated > 0 && (
            <>
              <b>{tasksText(unestimated)} have no effort points yet</b>, so they count 0 here. Agents give new tasks points (
              <Code>agentctl tasks add --effort</Code>); for the rest, a PC with a session of the project guesses them from their title and description, a
              while after they come in.{' '}
            </>
          )}
          {guessed > 0 && (
            <>
              {tasksText(guessed)}' points are guesses: marked <b>~</b> on the cards. Setting the points on a task replaces its guess.
            </>
          )}
        </Text>
        {unestimated > 0 && onEstimate && (
          <Button
            size="xs"
            variant="light"
            color="yellow"
            loading={asking}
            disabled={asked}
            style={{ flexShrink: 0 }}
            onClick={async () => {
              setAsking(true);
              try {
                await onEstimate();
                setAsked(true);
              } finally {
                setAsking(false);
              }
            }}
          >
            {asked ? 'Asked' : 'Guess them now'}
          </Button>
        )}
      </Group>
    </Alert>
  );
}

/** Set once the person closes the undated-import note: it stays closed in this browser. */
const NOTES_CLOSED_KEY = 'am-tasks-undated-note-closed';

function Notes({ m }: { m: Metrics }) {
  const [closed, setClosed] = useState(() => localStorage.getItem(NOTES_CLOSED_KEY) === '1');
  if (!m.totals.undated || closed) return null;
  return (
    <Alert
      variant="light"
      color="blue"
      icon={<IconInfoCircle size={18} />}
      mb="md"
      withCloseButton
      closeButtonLabel="Close"
      onClose={() => {
        localStorage.setItem(NOTES_CLOSED_KEY, '1');
        setClosed(true);
      }}
    >
      <Text size="sm">
        <b>{tasksText(m.totals.undated)} came in already done</b> from an import that didn't say when they were finished. They count as done from when
        they arrived, but not in what got done when. Run <Code>agentctl tasks import</Code> on the folder again to date them from the files' history.
      </Text>
    </Alert>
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
  const bars = m.periods.map((p) => ({ when: periodLabel(p.key, m.bucket), added: p.added, done: p.done }));
  const barSeries = [
    { name: 'added', label: 'Added', color: COLOR.waiting },
    { name: 'done', label: 'Done', color: COLOR.done },
  ];
  const flow = m.flow.map((f) => ({ when: periodLabel(f.key, m.bucket), done: f.done, doing: f.doing, waiting: f.waiting }));
  return (
    <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md" mb="md">
      <Section
        title={`${m.measure === 'points' ? 'Points added' : 'Added'} and done per ${per}`}
        description={m.measure === 'points' ? `Effort points of the tasks added to the backlog, and of the tasks finished, each ${per}.` : `Tasks added to the backlog, and tasks finished, each ${per}.`}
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
          tooltipProps={nonZeroTooltip(barSeries, n)}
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
  const rows = all ? m.recent : m.recent.slice(0, RECENT_SHOWN);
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
                  <Table.Th>Task</Table.Th>
                  {allProjects && <Table.Th>Project</Table.Th>}
                  <Table.Th>Kind of work</Table.Th>
                  <Table.Th ta="right">
                    <Tooltip multiline w={260} label="Its effort points: ~ marks a guess from its title and description.">
                      <span>Points</span>
                    </Tooltip>
                  </Table.Th>
                  <Table.Th>Closed by</Table.Th>
                  <Table.Th>Commit</Table.Th>
                  <Table.Th ta="right" style={{ whiteSpace: 'nowrap' }}>
                    <Tooltip multiline w={260} label="From added to started: how long it sat in New before an agent or you took it up.">
                      <span>Waited</span>
                    </Tooltip>
                  </Table.Th>
                  <Table.Th ta="right" style={{ whiteSpace: 'nowrap' }}>
                    <Tooltip multiline w={280} label="From started to done, by the clock. It counts the time between a loop's firings and waiting on builds or on you, not only work.">
                      <span>In progress</span>
                    </Tooltip>
                  </Table.Th>
                  <Table.Th ta="right" style={{ whiteSpace: 'nowrap' }}>
                    <Tooltip
                      multiline
                      w={300}
                      label="How long agents worked on it: their requests whose story or report of finished work named the task. A request that named several tasks is shared between them."
                    >
                      <span>Agent time</span>
                    </Tooltip>
                  </Table.Th>
                  <Table.Th ta="right">Done</Table.Th>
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
                        {t.points ? `${t.pointsGuessed ? '~' : ''}${t.points}` : '–'}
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

// ---- The view ----

export function TaskMetrics({
  m,
  loops,
  effort,
  periodText,
  allProjects,
  topic,
  onTopic,
  onGroup,
  onProject,
  onOpen,
  onEstimate,
}: {
  /** Asks a PC to guess the points of the tasks shown that have none; null when that can't be asked here. */
  onEstimate: (() => Promise<void>) | null;
  m: Metrics;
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
}) {
  return (
    <>
      <Unestimated m={m} onEstimate={onEstimate} />
      <Notes m={m} />
      <Tiles m={m} periodText={periodText} />
      {loops && (loops.rows.length > 0 || loops.closedByLoops > 0) && <TaskLoops lm={loops} days={m.days} periodText={periodText} />}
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

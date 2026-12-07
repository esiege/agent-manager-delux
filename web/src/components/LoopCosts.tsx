// The Reporting tab's Loops section: what each loop really uses (its runs, its session between
// runs and the sub-agents it starts) and what it gets done, by the model its session ran on. For
// weighing a model change, and for finding where loops spend tokens for nothing (lib/loopCosts).

import { BarChart } from '@mantine/charts';
import { Anchor, Badge, Group, List, Paper, SimpleGrid, Stack, Table, Text, ThemeIcon, Title, Tooltip } from '@mantine/core';
import { IconAlertTriangle, IconInfoCircle } from '@tabler/icons-react';
import { Fragment, type ReactNode } from 'react';
import type { LoopView } from '@agent-manager-delux/shared';
import { Link } from 'react-router';
import { flashState } from '../lib/flash';
import { modelLabel } from '../lib/labels';
import { modelRank, perTask, perWorkRun, UNKNOWN_MODEL, type LoopCosts as Costs, type LoopRow, type LoopStats } from '../lib/loopCosts';
import { formatCount, formatHours, type Bucket } from '../lib/reporting';

/** A loop's card on the Loops tab, opened and highlighted. */
const loopPath = (l: LoopView) => `/loops?${new URLSearchParams({ ...(l.project ? { project: l.project } : {}), id: l.id })}`;

/** Models by family: the most capable in the strongest color. */
function modelColor(model: string): string {
  if (model.includes('opus')) return 'var(--am-series-technical)';
  if (model.includes('sonnet')) return 'var(--am-series-nontechnical)';
  if (model.includes('haiku')) return 'var(--am-loop-3)';
  if (model.includes('fable') || model.includes('mythos')) return 'var(--am-loop-7)';
  return 'var(--am-series-other)';
}

const nameOf = (model: string) => (model === UNKNOWN_MODEL ? 'Not known' : modelLabel(model));

const pct = (part: number, whole: number) => {
  if (!whole) return '–';
  const p = (part / whole) * 100;
  return `${p > 0 && p < 1 ? '<1' : Math.round(p)}%`;
};

/** Weighted tokens as a share of what the plan allows in a day: "1.2%". */
function ofDay(cost: number | null, perDay: number): string {
  if (cost === null || !perDay) return '–';
  const p = (cost / perDay) * 100;
  return `${p < 0.1 ? '<0.1' : p < 10 ? p.toFixed(1) : Math.round(p)}%`;
}

function shortBucket(key: string, bucket: Bucket): string {
  if (bucket === 'minute' || bucket === 'hour') return new Date(key).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  const text = new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return bucket === 'week' ? `Wk of ${text}` : text;
}

const BUCKET_DAYS: Record<Bucket, number> = { minute: 1 / 1440, hour: 1 / 24, day: 1, week: 7 };

const BAR_LOOK = {
  maxBarWidth: 24,
  strokeDasharray: '0',
  tooltipAnimationDuration: 120,
  barProps: { stroke: 'var(--mantine-color-body)', strokeWidth: 1 },
} as const;

function Head({ children, tip }: { children: ReactNode; tip?: string }) {
  return (
    <Table.Th ta="right" style={{ whiteSpace: 'nowrap' }}>
      {tip ? (
        <Tooltip label={tip} multiline maw={300} openDelay={300}>
          <span style={{ textDecoration: 'underline dotted', textUnderlineOffset: 3 }}>{children}</span>
        </Tooltip>
      ) : (
        children
      )}
    </Table.Th>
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

function ModelName({ model }: { model: string }) {
  return (
    <Group gap={6} wrap="nowrap">
      <span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: modelColor(model), flexShrink: 0 }} />
      <span>{nameOf(model)}</span>
    </Group>
  );
}

/** The sub-agents' share, and the models they ran on when not the session's. */
function SubShare({ s, model }: { s: LoopStats; model: string | null }) {
  const others = Object.entries(s.subModels)
    .filter(([m, v]) => m !== model && v.cost > 0.01 * s.spend.cost)
    .sort((a, b) => modelRank(a[0]) - modelRank(b[0]));
  const text = pct(s.byKind.subagents.cost, s.spend.cost);
  if (!others.length || !model) return <>{text}</>;
  return (
    <Tooltip label={`On ${others.map(([m, v]) => `${nameOf(m)} (${pct(v.cost, s.spend.cost)})`).join(', ')}`} openDelay={200}>
      <span style={{ textDecoration: 'underline dotted', textUnderlineOffset: 3 }}>{text}</span>
    </Tooltip>
  );
}

/** One line's cells: the same for a model, a loop and a loop's model. */
function Cells({ s, perDay, model }: { s: LoopStats; perDay: number; model: string | null }) {
  const work = s.runs - s.idleRuns;
  return (
    <>
      <Table.Td ta="right">{s.runs ? `${s.runs}` : '–'}</Table.Td>
      <Table.Td ta="right">{s.runs ? pct(s.idleRuns, s.runs) : '–'}</Table.Td>
      <Table.Td ta="right">{work ? `${Math.round((s.workHours * 60) / work)} min` : '–'}</Table.Td>
      <Table.Td ta="right">{s.tasks || '–'}</Table.Td>
      <Table.Td ta="right">{s.results || '–'}</Table.Td>
      <Table.Td ta="right">{s.spend.tokens ? formatCount(s.spend.tokens) : '–'}</Table.Td>
      <Table.Td ta="right">{ofDay(perWorkRun(s, s.spend.cost), perDay)}</Table.Td>
      <Table.Td ta="right" fw={600}>
        {ofDay(perTask(s, s.spend.cost), perDay)}
      </Table.Td>
      <Table.Td ta="right">
        <SubShare s={s} model={model} />
      </Table.Td>
      <Table.Td ta="right">{pct(s.byKind.between.cost, s.spend.cost)}</Table.Td>
    </>
  );
}

const PER_DAY_TIP = "Tokens weighted like plan usage (a cache read counts a tenth of a fresh token, a Sonnet token half an Opus one), as a share of what the plan allows in a day.";

function StatHeads({ first, second }: { first: string; second?: string }) {
  return (
    <Table.Tr>
      <Table.Th>{first}</Table.Th>
      {second && <Table.Th>{second}</Table.Th>}
      <Head tip="Runs that ended in the period.">Runs</Head>
      <Head tip="Runs that had nothing to do (loop end --idle).">Idle</Head>
      <Head tip="How long a run with work took, on average.">Per run</Head>
      <Head tip="Tasks closed, as the Tasks tab credits them.">Tasks</Head>
      <Head tip="Reports of finished work (agentctl done), from the loop's session and its sub-agents.">Done</Head>
      <Head tip="Everything the loop used: its runs, its session between runs, and the sub-agents it started.">Tokens</Head>
      <Head tip={`Per run with work. ${PER_DAY_TIP}`}>Per work run</Head>
      <Head tip={`Per task closed. ${PER_DAY_TIP}`}>Per task</Head>
      <Head tip="The share of its weighted tokens its sub-agents used. Hover a value for the models they ran on, when not the session's.">Sub-agents</Head>
      <Head tip="The share its session used outside a run: woken by a job that ended, a message or a compaction, without a loop run. The Loops tab's run tokens leave this and the sub-agents out.">Between runs</Head>
    </Table.Tr>
  );
}

function ModelTable({ costs, perDay }: { costs: Costs; perDay: number }) {
  return (
    <Table.ScrollContainer minWidth={900} type="native">
      <Table fz="sm" verticalSpacing={6} highlightOnHover aria-label="Loops by the model they ran on">
        <Table.Thead>
          <StatHeads first="Model" second="Loops" />
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {costs.models.map((m) => (
            <Table.Tr key={m.model}>
              <Table.Td>
                <ModelName model={m.model} />
              </Table.Td>
              <Table.Td>{m.loops}</Table.Td>
              <Cells s={m} perDay={perDay} model={m.model} />
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function LoopTable({ costs, perDay }: { costs: Costs; perDay: number }) {
  return (
    <Table.ScrollContainer minWidth={1000} type="native">
      <Table fz="sm" verticalSpacing={6} highlightOnHover aria-label="Each loop's tokens and work">
        <Table.Thead>
          <StatHeads first="Loop" second="Model" />
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {costs.loops.map((l) => (
            <Fragment key={l.loop.id}>
              <Table.Tr id={`loop-cost-${l.loop.id}`}>
                <Table.Td>
                  <Group gap={6} wrap="nowrap">
                    {l.flags.length > 0 && (
                      <Tooltip label={`${l.flags.length} thing${l.flags.length === 1 ? '' : 's'} to look at, below`} openDelay={200}>
                        <ThemeIcon size={18} variant="light" color="yellow" aria-label="Worth a look">
                          <IconAlertTriangle size={12} />
                        </ThemeIcon>
                      </Tooltip>
                    )}
                    <Anchor component={Link} to={loopPath(l.loop)} state={flashState([`loop-${l.loop.id}`])} size="sm" fw={600}>
                      {l.name}
                    </Anchor>
                  </Group>
                  <Text size="xs" c="dimmed">
                    {l.project}
                  </Text>
                </Table.Td>
                <Table.Td>{l.model ? <ModelName model={l.model} /> : '–'}</Table.Td>
                <Cells s={l} perDay={perDay} model={l.model} />
              </Table.Tr>
              {l.byModel.length > 1 &&
                l.byModel.map((m) => (
                  <Table.Tr key={m.model} style={{ background: 'var(--mantine-color-default-hover)' }}>
                    <Table.Td pl="xl">
                      <Text size="xs" c="dimmed">
                        while on
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <ModelName model={m.model} />
                    </Table.Td>
                    <Cells s={m} perDay={perDay} model={m.model} />
                  </Table.Tr>
                ))}
            </Fragment>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function OverTime({ costs, perDay }: { costs: Costs; perDay: number }) {
  const models = [...new Set(costs.buckets.flatMap((b) => [...Object.keys(b.cost), ...Object.keys(b.tasks)]))].sort((a, b) => modelRank(a) - modelRank(b));
  const series = models.map((m) => ({ name: m, label: nameOf(m), color: modelColor(m) }));
  const perBucket = perDay * BUCKET_DAYS[costs.bucket];
  const usage = costs.buckets.map((b) => ({
    day: shortBucket(b.key, costs.bucket),
    ...Object.fromEntries(models.map((m) => [m, perBucket ? Number((((b.cost[m] ?? 0) / perBucket) * 100).toFixed(2)) : 0])),
  }));
  const tasks = costs.buckets.map((b) => ({ day: shortBucket(b.key, costs.bucket), ...Object.fromEntries(models.map((m) => [m, b.tasks[m] ?? 0])) }));
  const perTaskData = costs.buckets.map((b) => ({
    day: shortBucket(b.key, costs.bucket),
    ...Object.fromEntries(models.map((m) => [m, b.tasks[m] && perDay ? Number((((b.cost[m] ?? 0) / b.tasks[m]! / perDay) * 100).toFixed(2)) : null])),
  }));
  const percent = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
  return (
    <SimpleGrid cols={{ base: 1, lg: 3 }} spacing="md">
      <div>
        <Text size="sm" fw={600}>
          Usage per {costs.bucket}
        </Text>
        <Text size="xs" c="dimmed" mb="xs">
          Share of what the plan allows per {costs.bucket}, by the loops' model.
        </Text>
        <BarChart h={220} data={usage} dataKey="day" type="stacked" series={series} withLegend legendProps={{ verticalAlign: 'top', height: 32 }} valueFormatter={percent} gridAxis="y" {...BAR_LOOK} />
      </div>
      <div>
        <Text size="sm" fw={600}>
          Tasks closed per {costs.bucket}
        </Text>
        <Text size="xs" c="dimmed" mb="xs">
          By the model the loop that closed it was on.
        </Text>
        <BarChart h={220} data={tasks} dataKey="day" type="stacked" series={series} withLegend legendProps={{ verticalAlign: 'top', height: 32 }} gridAxis="y" {...BAR_LOOK} />
      </div>
      <div>
        <Text size="sm" fw={600}>
          Usage per task closed
        </Text>
        <Text size="xs" c="dimmed" mb="xs">
          Share of a day&apos;s plan per task, by model: lower is cheaper work.
        </Text>
        <BarChart h={220} data={perTaskData} dataKey="day" series={series} withLegend legendProps={{ verticalAlign: 'top', height: 32 }} valueFormatter={percent} gridAxis="y" {...BAR_LOOK} />
      </div>
    </SimpleGrid>
  );
}

/** Each kind of flag, explained once: what it is, and what tends to help. */
const FLAG_INFO: Record<string, { title: string; about: string }> = {
  'subagent-model': {
    title: 'Sub-agents on a pricier model than the loop',
    about: "A sub-agent's model is set where it's started (its agent's model, or the Agent call's), not by the loop's session: change it there too.",
  },
  between: {
    title: 'Tokens between runs',
    about: 'Its session wakes without starting a run (a job that ended, a message, a compaction) and reads its whole context again each time. Fewer wake-ups, or a smaller context, use less.',
  },
  idle: {
    title: 'Runs with nothing to do',
    about: "Each one reads the session's context again. Find out sooner and more cheaply that there's nothing to do, run less often, or be woken by the work instead.",
  },
  writes: {
    title: 'Context written to the cache again and again',
    about: 'A cache write costs twice a fresh token, a read a tenth. A cadence past the hour the cache keeps a context, compactions and model changes write the whole context again.',
  },
  nothing: { title: 'Nothing closed or reported', about: 'Runs with work, but no task closed and no finished work reported in the period.' },
};

function Flags({ loops }: { loops: LoopRow[] }) {
  const groups = new Map<string, { loop: LoopRow; text: string; cost: number }[]>();
  for (const l of loops) for (const f of l.flags) (groups.get(f.key) ?? groups.set(f.key, []).get(f.key)!).push({ loop: l, text: f.text, cost: f.cost });
  if (!groups.size) return null;
  const ordered = [...groups].map(([key, items]) => ({ key, items: items.sort((a, b) => b.cost - a.cost), cost: items.reduce((s, i) => s + i.cost, 0) })).sort((a, b) => b.cost - a.cost);
  return (
    <div>
      <Text size="sm" fw={600} mb={4}>
        What to look at
      </Text>
      <Text size="xs" c="dimmed" mb="xs">
        From each loop&apos;s numbers in the period, the most tokens first. Ask a loop about one with Review on its card.
      </Text>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md" style={{ alignItems: 'start' }}>
        {ordered.map((g) => (
          <Paper key={g.key} withBorder radius="md" p="sm">
            <Group gap={6} wrap="nowrap" mb={2}>
              <IconAlertTriangle size={14} color="var(--mantine-color-yellow-filled)" style={{ flexShrink: 0 }} />
              <Text size="sm" fw={600}>
                {FLAG_INFO[g.key]?.title ?? g.key}
              </Text>
            </Group>
            <Text size="xs" c="dimmed" mb={6}>
              {FLAG_INFO[g.key]?.about}
            </Text>
            <List spacing={2} size="sm">
              {g.items.map(({ loop, text }) => (
                <List.Item key={loop.loop.id}>
                  <Anchor component={Link} to={loopPath(loop.loop)} state={flashState([`loop-${loop.loop.id}`])} size="sm" fw={600}>
                    {loop.name}
                  </Anchor>
                  {loop.project ? (
                    <Text span size="xs" c="dimmed">
                      {' '}
                      ({loop.project})
                    </Text>
                  ) : null}
                  : {text}
                </List.Item>
              ))}
            </List>
          </Paper>
        ))}
      </SimpleGrid>
    </div>
  );
}

/**
 * What the loops use and get done, by the model their sessions ran on. `perDay` is the weighted
 * tokens the plan allows in a day (lib/plans), what the shares are of.
 */
export function LoopCosts({ costs, perDay, period }: { costs: Costs | null; perDay: number; period: string }) {
  const t = costs?.total;
  return (
    <Paper withBorder p="md" radius="md" id="loops">
      <Stack gap={4} mb="sm">
        <Group gap={6}>
          <Title order={2} size="h5">
            Loops: cost and models
          </Title>
          <Tooltip
            label="A loop uses more than its runs on the Loops tab show: its session's requests between runs and the sub-agents it starts count here too. The model is the one its session was on: a sub-agent can run on another. Shares weigh tokens like plan usage."
            multiline
            maw={340}
          >
            <IconInfoCircle size={16} color="var(--mantine-color-dimmed)" aria-label="About loop costs" />
          </Tooltip>
        </Group>
        <Text size="xs" c="dimmed">
          What each loop used in the last {period}, with its sub-agents and its session between runs, and what it got done, by the model its session was on. Use it to weigh a model change, and to find tokens spent on nothing.
        </Text>
      </Stack>
      {!costs ? (
        <Text size="sm" c="dimmed" py="lg" ta="center">
          Loading the loops…
        </Text>
      ) : !t || costs.loops.length === 0 ? (
        <Text size="sm" c="dimmed" py="lg" ta="center">
          No loop ran in the last {period}.
        </Text>
      ) : (
        <Stack gap="lg">
          <SimpleGrid cols={{ base: 2, lg: 4 }} spacing="sm">
            <Stat label="Loops' share of all usage" value={pct(t.spend.cost, costs.all.cost)} note={`${formatCount(t.spend.tokens)} tokens, weighted like plan usage`} />
            <Stat
              label="Outside their runs"
              value={pct(t.byKind.subagents.cost + t.byKind.between.cost, t.spend.cost)}
              note={`sub-agents ${pct(t.byKind.subagents.cost, t.spend.cost)}, between runs ${pct(t.byKind.between.cost, t.spend.cost)}: not in the Loops tab's run tokens`}
            />
            <Stat label="Per task closed" value={ofDay(perTask(t, t.spend.cost), perDay)} note={`of a day's plan, ${t.tasks} tasks closed in ${formatHours(t.workHours)} of runs`} />
            <Stat label="Agent Manager Delux" value={pct(t.managerCost, t.spend.cost)} note="of the loops' tokens: its CLAUDE.md section and agentctl calls" />
          </SimpleGrid>
          <div>
            <Group gap={6} mb={4}>
              <Text size="sm" fw={600}>
                By model
              </Text>
              <Badge variant="light" color="gray" tt="none" size="sm">
                per task is the one to compare
              </Badge>
            </Group>
            <Text size="xs" c="dimmed" mb="xs">
              A model that's cheaper per token but needs more runs, retries or sub-agents for a task isn&apos;t cheaper. The first runs after a change write the whole context to the cache again: give it a day before judging.
            </Text>
            <ModelTable costs={costs} perDay={perDay} />
          </div>
          <OverTime costs={costs} perDay={perDay} />
          <Flags loops={costs.loops} />
          <div>
            <Text size="sm" fw={600} mb="xs">
              By loop
            </Text>
            <LoopTable costs={costs} perDay={perDay} />
          </div>
        </Stack>
      )}
    </Paper>
  );
}

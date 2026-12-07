// The Reporting tab's Loops section: what each loop really uses (its runs, its session between
// runs and the sub-agents it starts) and what it gets done, by the model its session ran on. For
// weighing a model change, and for finding where loops spend tokens for nothing (lib/loopCosts).

import { BarChart } from '@mantine/charts';
import { Anchor, Badge, Button, Group, List, Paper, SimpleGrid, Stack, Table, Text, ThemeIcon, Title, Tooltip } from '@mantine/core';
import { IconAlertTriangle, IconInfoCircle } from '@tabler/icons-react';
import { Fragment, useState, type ReactNode } from 'react';
import { priceOf, type LoopView } from '@agent-manager-delux/shared';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { Link } from 'react-router';
import { flashState } from '../lib/flash';
import { modelLabel } from '../lib/labels';
import { modelRank, perTask, perWorkRun, UNKNOWN_MODEL, type LoopCosts as Costs, type LoopRow, type LoopStats, type ModelRow } from '../lib/loopCosts';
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

/** A model, and the effort its runs ran at when given: "Opus 5.5 · medium". */
function ModelName({ model, effort }: { model: string; effort?: string | null }) {
  return (
    <Group gap={6} wrap="nowrap">
      <span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: modelColor(model), flexShrink: 0 }} />
      <span style={{ whiteSpace: 'nowrap' }}>
        {nameOf(model)}
        {effort && (
          <Text span size="xs" c="dimmed">
            {' '}
            · {effort}
          </Text>
        )}
      </span>
    </Group>
  );
}

/** "18 min", "40 s": a sub-agent's time. */
const minutes = (seconds: number) => (seconds < 60 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`);

/**
 * The sub-agents' share of its weighted tokens, and under it how many a run started; hover for
 * their time and the models they ran on.
 */
function SubShare({ s }: { s: LoopStats }) {
  const text = pct(s.byKind.subagents.cost, s.spend.cost);
  const sub = s.byKind.subagents.cost;
  const models = Object.entries(s.subModels)
    .filter(([, v]) => v.cost > 0.01 * sub)
    .sort((a, b) => b[1].cost - a[1].cost);
  const perRun = s.sub.runs ? s.sub.count / s.sub.runs : null;
  const lines = [
    perRun !== null && `${perRun < 0.05 && perRun > 0 ? '<0.1' : perRun.toFixed(1)} a run, over its last ${s.sub.runs} kept runs${s.sub.timed ? `: ${minutes(s.sub.seconds / s.sub.timed)} each on average` : ''}`,
    models.length > 0 && `Ran on ${models.map(([m, v]) => `${nameOf(m)} ${pct(v.cost, sub)}`).join(', ')}`,
  ].filter((l): l is string => Boolean(l));
  const shown = (
    <>
      {text}
      {perRun !== null && perRun > 0 && (
        <Text size="xs" c="dimmed">
          {perRun < 0.05 ? '<0.1' : perRun.toFixed(1)} a run
        </Text>
      )}
    </>
  );
  if (!lines.length) return shown;
  return (
    <Tooltip label={lines.join('. ')} multiline maw={300} openDelay={200}>
      <span style={{ textDecoration: 'underline dotted', textUnderlineOffset: 3 }}>{shown}</span>
    </Tooltip>
  );
}

/** One line's cells: the same for a model, a loop and a loop's model. */
function Cells({ s, perDay }: { s: LoopStats; perDay: number }) {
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
        <SubShare s={s} />
      </Table.Td>
      <Table.Td ta="right">{pct(s.byKind.between.cost, s.spend.cost)}</Table.Td>
      <Table.Td ta="right">{s.managerCost ? pct(s.managerCost, s.spend.cost) : '–'}</Table.Td>
    </>
  );
}

const PER_DAY_TIP = "Tokens weighted like plan usage (a cache read counts a tenth of a fresh token, a Sonnet token half an Opus one), as a share of what the plan allows in a day.";

function StatHeads({ first, second, secondTip, extra }: { first: string; second?: string; secondTip?: string; extra?: ReactNode }) {
  return (
    <Table.Tr>
      <Table.Th>{first}</Table.Th>
      {second && (
        <Table.Th>
          {secondTip ? (
            <Tooltip label={secondTip} multiline maw={300} openDelay={300}>
              <span style={{ textDecoration: 'underline dotted', textUnderlineOffset: 3 }}>{second}</span>
            </Tooltip>
          ) : (
            second
          )}
        </Table.Th>
      )}
      {extra}
      <Head tip="Runs that ended in the period.">Runs</Head>
      <Head tip="Runs that had nothing to do (an Idle: line, or loop end --idle).">Idle</Head>
      <Head tip="How long a run with work took, on average.">Per run</Head>
      <Head tip="Tasks closed, as the Tasks tab credits them.">Tasks</Head>
      <Head tip="Reports of finished work (a commit, or agentctl done), from the loop's session and its sub-agents.">Done</Head>
      <Head tip="Everything the loop used: its runs, its session between runs, and the sub-agents it started.">Tokens</Head>
      <Head tip={`Per run with work. ${PER_DAY_TIP}`}>Per work run</Head>
      <Head tip={`Per task closed. ${PER_DAY_TIP}`}>Per task</Head>
      <Head tip="The share of its weighted tokens its sub-agents used, and how many a run started, from its kept runs. Hover a value for their time and the models they ran on: a sub-agent runs on the model its definition or its caller names, else on the session's.">Sub-agents</Head>
      <Head tip="The share its session used outside a run: woken by a job that ended, a message or a compaction, without a loop run. The Loops tab's run tokens count this and the sub-agents too.">Between runs</Head>
      <Head tip="The share of its weighted tokens used only because of Agent Manager Delux, already counted in its tokens: its CLAUDE.md section, read with every request; the agentctl calls and what they print; and the extra requests made only to carry on after an agentctl call in a step of its own. Counted on PCs with the newest agentctl.">Manager</Head>
    </Table.Tr>
  );
}

/** What a token of a model costs against Opus 5.5, the same for every kind of token on today's models: "0.5×". */
function priceAgainstOpus(model: string): string {
  const p = priceOf(model);
  const opus = priceOf('claude-opus-5-5')!;
  if (!p) return '–';
  const r = p.output / opus.output;
  return `${r < 1 ? r.toFixed(r < 0.1 ? 3 : 1).replace(/0+$/, '').replace(/\.$/, '') : Number.isInteger(r) ? r : r.toFixed(1)}×`;
}

/** Less than a day on a model is too little to judge it by: the first runs after a change rewrite the cache. */
const EARLY_MS = 24 * 3600_000;

/** How long the loops have been on a model in the period: from its first report counted to its last. */
function onFor(m: ModelRow): { text: string; early: boolean } {
  if (m.firstAt === null || m.lastAt === null) return { text: '–', early: false };
  const ms = Math.max(0, m.lastAt - m.firstAt);
  const text = ms < 3600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : ms < 2 * 86_400_000 ? `${Math.round(ms / 3600_000)} h` : `${Math.round(ms / 86_400_000)} days`;
  return { text, early: ms < EARLY_MS };
}

function ModelTable({ costs, perDay }: { costs: Costs; perDay: number }) {
  return (
    <Table.ScrollContainer minWidth={1140} type="native">
      <Table fz="sm" verticalSpacing={6} highlightOnHover aria-label="Loops by the model they ran on">
        <Table.Thead>
          <StatHeads
            first="Model"
            second="Loops"
            extra={
              <>
                <Head tip="What a token costs against Opus 5.5. On today's models it's the same for every kind of token: fresh input, output, cache writes and cache reads.">Price</Head>
                <Head tip="From the first to the last report counted on it in the period. Under a day is too early to judge: the first runs after a change write the whole context to the cache again.">On it</Head>
              </>
            }
          />
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {costs.models.map((m) => {
            const on = onFor(m);
            return (
              <Table.Tr key={m.model}>
                <Table.Td>
                  <ModelName model={m.model} />
                </Table.Td>
                <Table.Td>{m.loops}</Table.Td>
                <Table.Td ta="right">{priceAgainstOpus(m.model)}</Table.Td>
                <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
                  {on.text}
                  {on.early && (
                    <Badge ml={6} size="xs" variant="light" color="orange" tt="none">
                      too early
                    </Badge>
                  )}
                </Table.Td>
                <Cells s={m} perDay={perDay} />
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function LoopTable({ costs, perDay }: { costs: Costs; perDay: number }) {
  return (
    // As tall as the screen below the header at most, so its column names stay in sight while it scrolls.
    <Table.ScrollContainer minWidth={1080} maxHeight="calc(100dvh - 160px)" type="native">
      <Table fz="sm" verticalSpacing={6} highlightOnHover stickyHeader aria-label="Each loop's tokens and work">
        <Table.Thead style={{ zIndex: 2 }}>
          <StatHeads
            first="Loop"
            second="Model"
            secondTip="The model its session is on, and the effort its runs ran at. Effort comes from its kept runs: before them, it's the earliest kept run's. A loop on more than one in the period has a line for each under it."
          />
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
                <Table.Td>{l.model ? <ModelName model={l.model} effort={l.effort} /> : '–'}</Table.Td>
                <Cells s={l} perDay={perDay} />
              </Table.Tr>
              {l.byModel.length > 1 &&
                l.byModel.map((m) => (
                  <Table.Tr key={`${m.model}|${m.effort ?? ''}`} style={{ background: 'var(--mantine-color-default-hover)' }}>
                    <Table.Td pl="xl">
                      <Text size="xs" c="dimmed">
                        while on
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <ModelName model={m.model} effort={m.effort} />
                    </Table.Td>
                    <Cells s={m} perDay={perDay} />
                  </Table.Tr>
                ))}
            </Fragment>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

/** Which loops are on which model now: each loop by its session's latest reply in the period. */
function NowOn({ loops }: { loops: LoopRow[] }) {
  const by = new Map<string, LoopRow[]>();
  for (const l of loops) if (l.model) (by.get(l.model) ?? by.set(l.model, []).get(l.model)!).push(l);
  if (!by.size) return null;
  return (
    <Group gap="xs" wrap="wrap">
      <Text size="xs" c="dimmed">
        Now on:
      </Text>
      {[...by]
        .sort((a, b) => modelRank(a[0]) - modelRank(b[0]))
        .map(([model, list]) => (
          <Tooltip key={model} label={list.map((l) => l.name).join(', ')} multiline maw={360} openDelay={150}>
            <Badge variant="light" color="gray" tt="none" leftSection={<span aria-hidden style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: modelColor(model) }} />}>
              {nameOf(model)}: {list.length} loop{list.length === 1 ? '' : 's'}
            </Badge>
          </Tooltip>
        ))}
    </Group>
  );
}

const PART_SERIES = [
  { name: 'reads', label: 'Cache reads', color: 'var(--am-series-technical)' },
  { name: 'writes', label: 'Cache writes', color: 'var(--am-series-nontechnical)' },
  { name: 'output', label: 'Output', color: 'var(--am-loop-3)' },
  { name: 'input', label: 'Fresh input', color: 'var(--am-series-other)' },
];

/**
 * Where each model's weight goes: mostly re-reading the context (cache reads), writing it to the
 * cache, and what the model writes. Says which lever helps: a smaller context, fewer rewrites, or
 * shorter output.
 */
function Weight({ costs }: { costs: Costs }) {
  const rows = costs.models.filter((m) => m.spend.cost > 0);
  if (!rows.length) return null;
  const data = rows.map((m) => {
    const total = m.parts.reads + m.parts.writes + m.parts.output + m.parts.input || 1;
    return {
      model: nameOf(m.model),
      reads: Number(((m.parts.reads / total) * 100).toFixed(1)),
      writes: Number(((m.parts.writes / total) * 100).toFixed(1)),
      output: Number(((m.parts.output / total) * 100).toFixed(1)),
      input: Number(((m.parts.input / total) * 100).toFixed(1)),
    };
  });
  return (
    <div>
      <Text size="sm" fw={600}>
        Where the weight goes
      </Text>
      <Text size="xs" c="dimmed" mb="xs">
        Each model&apos;s weighted tokens by kind. Cache reads are the context read again by every request: a smaller context, or fewer requests, cuts them. Cache writes are the context written to the cache (a cache write costs twice a fresh token, a read a tenth): fewer compactions, model changes and wake-ups past the hour cut them.
      </Text>
      <BarChart
        h={Math.max(110, data.length * 36 + 50)}
        data={data}
        dataKey="model"
        type="stacked"
        orientation="vertical"
        series={PART_SERIES}
        withLegend
        legendProps={{ verticalAlign: 'top', height: 32 }}
        valueFormatter={(v: number) => `${Math.round(v)}%`}
        gridAxis="x"
        xAxisProps={{ domain: [0, 100] }}
        yAxisProps={{ width: 110 }}
        {...BAR_LOOK}
      />
    </div>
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
  'settings-model': {
    title: 'Switched in its session: a restart switches it back',
    about: "Its session was switched (/model) away from the model saved on its card. When the manager restarts or resumes it, it starts on the saved one again. Keep the one it runs on, here or on its card.",
  },
  subagents: {
    title: 'Sub-agents use most of its tokens',
    about: "What its sub-agents read, and how many it starts, is where its tokens go. They run on the model they're started with: the loop's, unless their agent or the Agent call names one.",
  },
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

/** Saves, for each loop switched in its session, the model it runs on as its own. */
function KeepModels({ items, onSaved }: { items: { loop: LoopRow; model?: string }[]; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const keep = async () => {
    setBusy(true);
    let saved = 0;
    try {
      for (const { loop, model } of items) {
        if (!model) continue;
        await api.updateLoop(loop.loop.id, { runSettings: { ...(loop.loop.runSettings ?? {}), model } });
        saved++;
      }
      notifySuccess(`Saved: ${saved} loop${saved === 1 ? ' keeps its' : 's keep their'} model through a restart`);
    } catch (err) {
      notifyError(err, `Saved ${saved} of ${items.length}, then couldn't change a loop`);
    } finally {
      setBusy(false);
      onSaved();
    }
  };
  return (
    <Button size="compact-xs" variant="light" color="orange" mt={6} onClick={() => void keep()} loading={busy}>
      Keep the model each one runs on
    </Button>
  );
}

function Flags({ loops, onSaved }: { loops: LoopRow[]; onSaved: () => void }) {
  const groups = new Map<string, { loop: LoopRow; text: string; cost: number; model?: string }[]>();
  for (const l of loops) for (const f of l.flags) (groups.get(f.key) ?? groups.set(f.key, []).get(f.key)!).push({ loop: l, text: f.text, cost: f.cost, model: f.model });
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
            {g.key === 'settings-model' && <KeepModels items={g.items} onSaved={onSaved} />}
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
export function LoopCosts({ costs, perDay, period, onSaved }: { costs: Costs | null; perDay: number; period: string; onSaved: () => void }) {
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
            <Stat label="Extra, from Agent Manager Delux" value={pct(t.managerCost, t.spend.cost)} note="of the loops' weighted tokens, already in them: its CLAUDE.md section, agentctl calls and the requests they add" />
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
            <NowOn loops={costs.loops} />
          </div>
          <OverTime costs={costs} perDay={perDay} />
          <Weight costs={costs} />
          <Flags loops={costs.loops} onSaved={onSaved} />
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

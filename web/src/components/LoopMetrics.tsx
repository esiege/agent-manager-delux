// The top of the Loops tab: a meter of what the runs were doing over a period (the statuses loops
// name with `agentctl loop status`, "Locked" among them). Each loop's own share of it shows in its
// panel (LoopPeriod), which opens to its details.

import type { LoopRun, LoopView } from '@agent-manager-delux/shared';
import { Group, Paper, SegmentedControl, Stack, Table, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react';
import { useState } from 'react';
import { formatHours } from '../lib/reporting';

export const METRIC_PERIODS = [
  { value: '1', label: '24 hours' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
];
export const DEFAULT_METRIC_PERIOD = '7';

/** Run time no status was named for. */
export const UNNAMED = 'No status named';
/** A run that said there was nothing to do. */
export const NOTHING = 'Nothing to do';

/** Statuses take these in order of hours, most first, so the biggest keep the same colors day to day. */
const PALETTE = ['#3987e5', '#e56a25', '#12a594', '#d4960a', '#e0548f', '#2fb344', '#9a7bf0', '#3fa9d9', '#c2553b', '#7c9a2e'];
const GREY = 'var(--am-series-other)';

export interface LoopTotals {
  loop: LoopView;
  runs: number;
  idleRuns: number;
  runSeconds: number;
  /** Seconds in each status, the unnamed rest of the run time included. */
  statuses: Record<string, number>;
  /** How long the loop has existed within the period. */
  aliveSeconds: number;
  medianRunSeconds: number | null;
}

const NUMERIC = { fontVariantNumeric: 'tabular-nums' } as const;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** One loop's totals over the last `days` days (UTC days, today included), with what's going on now counted up to now. */
export function loopTotals(loop: LoopView, days: number, now: number): LoopTotals {
  const firstDay = new Date(now - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const since = Date.parse(`${firstDay}T00:00:00Z`);
  let runs = 0;
  let idleRuns = 0;
  let runSeconds = 0;
  const statuses: Record<string, number> = {};
  for (const [day, d] of Object.entries(loop.days ?? {})) {
    if (day < firstDay) continue;
    runs += d.runs;
    idleRuns += d.idleRuns;
    runSeconds += d.runSeconds;
    for (const [name, seconds] of Object.entries(d.statusSeconds)) statuses[name] = (statuses[name] ?? 0) + seconds;
  }
  // The run and status going on now aren't in the days yet.
  const open = loop.runs[0] && !loop.runs[0].endedAt ? loop.runs[0] : null;
  if (open) runSeconds += Math.max(0, (now - Date.parse(open.startedAt)) / 1000);
  if (open && loop.status) statuses[loop.status.name] = (statuses[loop.status.name] ?? 0) + Math.max(0, (now - Date.parse(loop.status.since)) / 1000);
  const named = Object.values(statuses).reduce((a, b) => a + b, 0);
  if (runSeconds - named > 1) statuses[UNNAMED] = runSeconds - named;
  const ended = loop.runs.filter((r) => r.endedAt && Date.parse(r.startedAt) >= since).map((r) => (Date.parse(r.endedAt!) - Date.parse(r.startedAt)) / 1000);
  return {
    loop,
    runs,
    idleRuns,
    runSeconds: Math.max(runSeconds, named),
    statuses,
    aliveSeconds: Math.max(0, (now - Math.max(since, Date.parse(loop.createdAt))) / 1000),
    medianRunSeconds: median(ended),
  };
}

interface Part {
  name: string;
  seconds: number;
  color: string;
}

/** How long a run took, or has taken so far. */
export const runSecondsOf = (run: LoopRun, now: number) => Math.max(0, ((run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.startedAt)) / 1000);

/**
 * What one run was doing, in order of time spent: the statuses it named, the one it's in now when
 * it's still going, and the rest of its time unnamed. A run with nothing to do is all that.
 */
export function runParts(loop: LoopView, run: LoopRun, now: number): [string, number][] {
  const total = runSecondsOf(run, now);
  const statuses: Record<string, number> = { ...run.statusSeconds };
  if (!run.endedAt && run === loop.runs[0] && loop.status) {
    statuses[loop.status.name] = (statuses[loop.status.name] ?? 0) + Math.max(0, (now - Date.parse(loop.status.since)) / 1000);
  }
  const named = Object.values(statuses).reduce((a, b) => a + b, 0);
  const parts = Object.entries(statuses).sort((a, b) => b[1] - a[1]);
  if (total - named > 1) parts.push([run.idle && named === 0 ? NOTHING : UNNAMED, total - named]);
  return parts;
}

/** A bar of shares, with each share's hours listed under it. */
function Shares({ parts, label }: { parts: Part[]; label: string }) {
  const total = parts.reduce((sum, p) => sum + p.seconds, 0);
  if (total <= 0) return null;
  const percent = (p: Part) => (p.seconds / total) * 100;
  return (
    <div>
      <div className="am-shares" role="img" aria-label={`${label}: ${parts.map((p) => `${p.name} ${Math.round(percent(p))}%`).join(', ')}`}>
        {parts.map((p) => (
          <Tooltip key={p.name} label={`${p.name}: ${percent(p).toFixed(1)}%, ${formatHours(p.seconds / 3600)}`} openDelay={100}>
            <span className="am-share" style={{ flexGrow: p.seconds, background: p.color }}>
              {percent(p) >= 4 ? `${Math.round(percent(p))}%` : ''}
            </span>
          </Tooltip>
        ))}
      </div>
      <div className="am-share-legend">
        {parts.map((p) => (
          <div key={p.name} className="am-share-item">
            <span className="am-share-dot" style={{ background: p.color }} aria-hidden />
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              {p.name}
            </Text>
            <Text size="sm" fw={600} style={NUMERIC}>
              {percent(p).toFixed(1)}%
            </Text>
            <Text size="sm" c="dimmed" style={NUMERIC}>
              {formatHours(p.seconds / 3600)}
            </Text>
          </div>
        ))}
      </div>
    </div>
  );
}

const periodLabel = (days: number) => METRIC_PERIODS.find((p) => p.value === String(days))?.label ?? `${days} days`;

export interface LoopsTotals {
  days: number;
  /** The loops that ran in the period. */
  totals: LoopTotals[];
  /** Seconds in each status, across the loops. */
  byStatus: Record<string, number>;
  /** The named statuses, most hours first: that order gives each its color. */
  names: string[];
  colorOf: (name: string) => string;
  /** The busiest loop's seconds in runs. */
  longest: number;
}

/** Every loop's totals over the period, and one color for each status across them all. */
export function loopsTotals(loops: LoopView[], days: number, now: number): LoopsTotals {
  const totals = loops.map((l) => loopTotals(l, days, now)).filter((t) => t.runs > 0 || t.runSeconds > 0);
  const byStatus: Record<string, number> = {};
  for (const t of totals) for (const [name, seconds] of Object.entries(t.statuses)) byStatus[name] = (byStatus[name] ?? 0) + seconds;
  const names = Object.keys(byStatus)
    .filter((n) => n !== UNNAMED)
    .sort((a, b) => byStatus[b]! - byStatus[a]!);
  const colorOf = (name: string) => {
    if (name === UNNAMED || name === NOTHING) return GREY;
    const at = names.indexOf(name);
    if (at >= 0) return PALETTE[at % PALETTE.length]!;
    // A status only an older run named: a steady color from its name.
    let hash = 0;
    for (const c of name) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
    return PALETTE[hash % PALETTE.length]!;
  };
  return { days, totals, byStatus, names, colorOf, longest: Math.max(1, ...totals.map((t) => t.runSeconds)) };
}

/**
 * One loop's share of the period, in its panel: its time in runs and its runs, in one line. Click it
 * for the details: each status's share and hours, in the colors of the statuses at the top of the
 * tab, and the same numbers day by day.
 */
export function LoopPeriod({ loop, all, now }: { loop: LoopView; all: LoopsTotals; now: number }) {
  const [expanded, setExpanded] = useState(false);
  const t = all.totals.find((x) => x.loop.id === loop.id);
  const period = periodLabel(all.days);
  if (!t) {
    return (
      <Text size="xs" c="dimmed" mt="sm">
        No runs in the last {period}.
      </Text>
    );
  }
  const parts = Object.entries(t.statuses).sort((a, b) => (a[0] === UNNAMED ? 1 : b[0] === UNNAMED ? -1 : b[1] - a[1]));
  const facts = [
    `${formatHours(t.runSeconds / 3600)} in runs`,
    `${t.runs} ${t.runs === 1 ? 'run' : 'runs'}`,
    ...(t.idleRuns ? [`${t.idleRuns} with nothing to do`] : []),
    ...(t.medianRunSeconds === null ? [] : [`median run ${formatHours(t.medianRunSeconds / 3600)}`]),
  ];
  const open = expanded;
  const firstDay = new Date(now - (all.days - 1) * 86_400_000).toISOString().slice(0, 10);
  // Its days in the period, newest first, each with the run time no status was named for.
  const days = Object.entries(loop.days ?? {})
    .filter(([day]) => day >= firstDay)
    .sort((x, y) => y[0].localeCompare(x[0]))
    .map(([day, d]) => {
      const named = Object.values(d.statusSeconds).reduce((sum, v) => sum + v, 0);
      const statuses = Object.entries(d.statusSeconds).sort((x, y) => y[1] - x[1]);
      if (d.runSeconds - named > 1) statuses.push([UNNAMED, d.runSeconds - named]);
      return { day, runs: d.runs, idleRuns: d.idleRuns, seconds: Math.max(d.runSeconds, named), statuses };
    });
  const busiestDay = Math.max(1, ...days.map((d) => d.seconds));
  const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  return (
    <div className="am-loop-period">
      <UnstyledButton className="am-loop-period-toggle" onClick={() => setExpanded((e) => !e)} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the details of ${loop.name} over the last ${period}`}>
        <Group gap={4} wrap="nowrap" align="center">
          {open ? <IconChevronDown size={14} aria-hidden /> : <IconChevronRight size={14} aria-hidden />}
          <Text size="xs" c="dimmed" style={NUMERIC}>
            Last {period}:{' '}
            <Text span size="xs" fw={600} c="var(--mantine-color-text)">
              {facts[0]}
            </Text>
            {facts.slice(1).map((x) => ` · ${x}`)}
          </Text>
        </Group>
      </UnstyledButton>
      {open && (
        <Stack gap="sm" className="am-loop-period-details">
          <div>
            <Text size="xs" c="dimmed" mb={4}>
              What its runs were doing
            </Text>
            <div className="am-share-legend">
              {parts.map(([name, seconds]) => (
                <div key={name} className="am-share-item">
                  <span className="am-share-dot" style={{ background: all.colorOf(name) }} aria-hidden />
                  <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                    {name}
                  </Text>
                  <Text size="sm" fw={600} style={NUMERIC}>
                    {t.runSeconds > 0 ? ((seconds / t.runSeconds) * 100).toFixed(1) : '0.0'}%
                  </Text>
                  <Text size="sm" c="dimmed" style={NUMERIC}>
                    {formatHours(seconds / 3600)}
                  </Text>
                </div>
              ))}
            </div>
          </div>
          {days.length > 0 && (
            <div>
              <Text size="xs" c="dimmed" mb={4}>
                By day
              </Text>
              <Table.ScrollContainer minWidth={420} type="native">
                <Table fz="sm" verticalSpacing={4} aria-label={`${loop.name} by day`}>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Day</Table.Th>
                      <Table.Th ta="right">In runs</Table.Th>
                      <Table.Th ta="right">Runs</Table.Th>
                      <Table.Th ta="right">Nothing to do</Table.Th>
                      <Table.Th w="40%">What they were doing</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody style={NUMERIC}>
                    {days.map((d) => (
                      <Table.Tr key={d.day}>
                        <Table.Td style={{ whiteSpace: 'nowrap' }}>{dayLabel(d.day)}</Table.Td>
                        <Table.Td ta="right">{formatHours(d.seconds / 3600)}</Table.Td>
                        <Table.Td ta="right">{d.runs}</Table.Td>
                        <Table.Td ta="right">{d.idleRuns || '–'}</Table.Td>
                        <Table.Td>
                          {d.seconds > 0 && (
                            <div className="am-loop-statusbar" style={{ width: `${Math.max(2, (d.seconds / busiestDay) * 100)}%` }}>
                              {d.statuses.map(([name, seconds]) => (
                                <Tooltip key={name} label={`${name}: ${formatHours(seconds / 3600)}`} openDelay={100}>
                                  <span style={{ flexGrow: seconds, background: all.colorOf(name) }} />
                                </Tooltip>
                              ))}
                            </div>
                          )}
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
              <Text size="xs" c="dimmed" mt={4}>
                Days are UTC. A run still going isn't in its day yet.
              </Text>
            </div>
          )}
        </Stack>
      )}
    </div>
  );
}

export function LoopMetrics({ all, onDays }: { all: LoopsTotals; onDays: (value: string) => void }) {
  const { days, totals, byStatus, names, colorOf } = all;
  const statusParts: Part[] = [...names, ...(byStatus[UNNAMED] ? [UNNAMED] : [])].map((name) => ({ name, seconds: byStatus[name]!, color: colorOf(name) }));

  return (
    <Paper withBorder radius="md" p="md" mb="md" component="section" aria-label="What the runs were doing">
      <div className="am-loop-metrics-head">
        <SegmentedControl aria-label="Period" size="xs" data={METRIC_PERIODS} value={String(days)} onChange={onDays} />
      </div>
      {totals.length === 0 ? (
        <Text size="sm" c="dimmed">
          No runs in the last {periodLabel(days)}.
        </Text>
      ) : (
        <Shares parts={statusParts} label="What the runs were doing" />
      )}
    </Paper>
  );
}

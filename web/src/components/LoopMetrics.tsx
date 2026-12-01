// Where the loops' hours go, at the top of the Loops tab: what the runs were doing (the statuses
// loops name with `agentctl loop status`, "Locked" among them), how much of the loops' time is
// spent in runs at all, and the same per loop.

import type { LoopView } from '@agent-manager-delux/shared';
import { Paper, SegmentedControl, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { formatHours } from '../lib/reporting';

export const METRIC_PERIODS = [
  { value: '1', label: '24 hours' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
];
export const DEFAULT_METRIC_PERIOD = '7';

/** Run time no status was named for. */
const UNNAMED = 'No status named';
const BETWEEN = 'Between runs';
const IN_RUNS = 'In runs';

/** Statuses take these in order of hours, most first, so the biggest keep the same colors day to day. */
const PALETTE = ['#3987e5', '#e56a25', '#12a594', '#d4960a', '#e0548f', '#2fb344', '#9a7bf0', '#3fa9d9', '#c2553b', '#7c9a2e'];
const GREY = 'var(--am-series-other)';
const DIM = 'color-mix(in srgb, var(--am-series-other) 45%, transparent)';

interface LoopTotals {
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

function Heading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <Stack gap={2} mb="xs">
      <Title order={3} size="h5">
        {title}
      </Title>
      {children && (
        <Text size="xs" c="dimmed" maw={640}>
          {children}
        </Text>
      )}
    </Stack>
  );
}

export function LoopMetrics({ loops, now, days, onDays }: { loops: LoopView[]; now: number; days: number; onDays: (value: string) => void }) {
  const totals = loops.map((l) => loopTotals(l, days, now)).filter((t) => t.runs > 0 || t.runSeconds > 0);
  const period = METRIC_PERIODS.find((p) => p.value === String(days))?.label ?? `${days} days`;

  // Every status across the loops, most hours first: that order gives each its color.
  const byStatus: Record<string, number> = {};
  for (const t of totals) for (const [name, seconds] of Object.entries(t.statuses)) byStatus[name] = (byStatus[name] ?? 0) + seconds;
  const names = Object.keys(byStatus)
    .filter((n) => n !== UNNAMED)
    .sort((a, b) => byStatus[b]! - byStatus[a]!);
  const colorOf = (name: string) => (name === UNNAMED ? GREY : PALETTE[names.indexOf(name) % PALETTE.length]!);
  const statusParts: Part[] = [...names, ...(byStatus[UNNAMED] ? [UNNAMED] : [])].map((name) => ({ name, seconds: byStatus[name]!, color: colorOf(name) }));

  const runSeconds = totals.reduce((sum, t) => sum + t.runSeconds, 0);
  const aliveSeconds = totals.reduce((sum, t) => sum + Math.max(t.aliveSeconds, t.runSeconds), 0);
  const longest = Math.max(1, ...totals.map((t) => t.runSeconds));

  return (
    <Paper withBorder radius="md" p="md" mb="md" component="section" aria-label="Where the loops' hours go">
      <div className="am-loop-metrics-head">
        <Title order={2} size="h4">
          Where the loops' hours go
        </Title>
        <SegmentedControl aria-label="Period" size="xs" data={METRIC_PERIODS} value={String(days)} onChange={onDays} />
      </div>
      {totals.length === 0 ? (
        <Text size="sm" c="dimmed">
          No runs in the last {period}.
        </Text>
      ) : (
        <Stack gap="lg">
          <div>
            <Heading title="What the runs were doing">
              The time in runs over the last {period}, by the status each loop named with <code>agentctl loop status</code>: Build, Tests, Locked while it waits for something another loop has.
              {names.length === 0 && ' No loop has named one yet, so it all counts as one.'}
            </Heading>
            <Shares parts={statusParts} label="What the runs were doing" />
          </div>
          <div>
            <Heading title="The loops' hours: in runs, between runs">
              {totals.length} {totals.length === 1 ? 'loop' : 'loops'}, each counted from when it first ran, up to the last {period} ({formatHours(aliveSeconds / 3600)} of loop time).
            </Heading>
            <Shares
              label="The loops' hours"
              parts={[
                { name: IN_RUNS, seconds: runSeconds, color: PALETTE[0]! },
                { name: BETWEEN, seconds: Math.max(0, aliveSeconds - runSeconds), color: DIM },
              ]}
            />
          </div>
          <div>
            <Heading title="By loop" />
            <Table.ScrollContainer minWidth={640} type="native">
              <Table fz="sm" verticalSpacing={6} aria-label="Hours by loop">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Loop</Table.Th>
                    <Table.Th ta="right">In runs</Table.Th>
                    <Table.Th ta="right">Runs</Table.Th>
                    <Table.Th ta="right">Nothing to do</Table.Th>
                    <Table.Th ta="right">Median run</Table.Th>
                    <Table.Th w="42%">What its runs were doing</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody style={NUMERIC}>
                  {[...totals]
                    .sort((a, b) => b.runSeconds - a.runSeconds)
                    .map((t) => {
                      const parts = Object.entries(t.statuses).sort((a, b) => (a[0] === UNNAMED ? 1 : b[0] === UNNAMED ? -1 : b[1] - a[1]));
                      return (
                        <Table.Tr key={t.loop.id}>
                          <Table.Td>
                            {t.loop.name}
                            {t.loop.project && (
                              <Text span size="xs" c="dimmed">
                                {' '}
                                · {t.loop.project}
                              </Text>
                            )}
                          </Table.Td>
                          <Table.Td ta="right">{formatHours(t.runSeconds / 3600)}</Table.Td>
                          <Table.Td ta="right">{t.runs}</Table.Td>
                          <Table.Td ta="right">{t.idleRuns || '–'}</Table.Td>
                          <Table.Td ta="right">{t.medianRunSeconds === null ? '–' : formatHours(t.medianRunSeconds / 3600)}</Table.Td>
                          <Table.Td>
                            <div className="am-loop-statusbar" style={{ width: `${Math.max(2, (t.runSeconds / longest) * 100)}%` }}>
                              {parts.map(([name, seconds]) => (
                                <Tooltip key={name} label={`${name}: ${formatHours(seconds / 3600)}`} openDelay={100}>
                                  <span style={{ flexGrow: seconds, background: colorOf(name) }} />
                                </Tooltip>
                              ))}
                            </div>
                          </Table.Td>
                        </Table.Tr>
                      );
                    })}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          </div>
        </Stack>
      )}
    </Paper>
  );
}

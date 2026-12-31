// A subscription's last 24 hours, as Claude Code's status line showed its limits rising: how many
// percentage points of the weekly limit, and of the 5-hour limit, each hour used. Two charts, not
// one with two scales: a point of the 5-hour limit is far less use than a point of the weekly one.

import '@mantine/charts/styles.css';
import { BarChart } from '@mantine/charts';
import { lastHours, type HourOfUse, type Subscription, type SubscriptionHistory } from '@agent-manager-delux/shared';
import { Group, Paper, SimpleGrid, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';

const HOURS = 24;

/** Thin bars with rounded tops, a surface gap between them: the Reporting tab's look. */
const BAR_LOOK = {
  maxBarWidth: 18,
  strokeDasharray: '0',
  tooltipAnimationDuration: 120,
  barProps: { stroke: 'var(--mantine-color-body)', strokeWidth: 1, radius: [3, 3, 0, 0] as [number, number, number, number] },
} as const;

const pct = (n: number) => `${Math.round(n * 10) / 10}%`;
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

interface Row extends HourOfUse {
  label: string;
}

function HourTooltip({ row, which }: { row: Row | undefined; which: 'sevenDay' | 'fiveHour' }) {
  if (!row) return null;
  const used = which === 'sevenDay' ? row.sevenDayUsed : row.fiveHourUsed;
  const level = which === 'sevenDay' ? row.sevenDay : row.fiveHour;
  const limit = which === 'sevenDay' ? 'weekly' : '5-hour';
  const end = new Date(Date.parse(row.hour) + 3_600_000).toISOString();
  return (
    <Paper withBorder shadow="sm" p="xs" radius="sm">
      <Text size="xs" fw={600}>
        {clock(row.hour)} to {clock(end)}
      </Text>
      <Text size="xs">{used === null ? 'No readings yet' : `${pct(used)} of the ${limit} limit used`}</Text>
      {level !== null && (
        <Text size="xs" c="dimmed">
          It stood at {pct(level)} by the hour&apos;s last reading
        </Text>
      )}
    </Paper>
  );
}

function HoursChart({ rows, which, title }: { rows: Row[]; which: 'sevenDay' | 'fiveHour'; title: string }) {
  const key = which === 'sevenDay' ? 'sevenDayUsed' : 'fiveHourUsed';
  const phone = useMediaQuery('(max-width: 48em)') ?? false;
  const total = rows.reduce((sum, r) => sum + (r[key] ?? 0), 0);
  return (
    <Stack gap={4}>
      <Group justify="space-between" gap="xs">
        <Text size="sm" fw={500}>
          {title}
        </Text>
        <Text size="xs" c="dimmed">
          {pct(total)} in {HOURS} hours
        </Text>
      </Group>
      <BarChart
        h={150}
        data={rows}
        dataKey="label"
        series={[{ name: key, label: title, color: 'blue.6' }]}
        valueFormatter={pct}
        gridAxis="x"
        tickLine="none"
        xAxisProps={{ interval: phone ? 5 : 2 }}
        yAxisProps={{ width: 40, tickCount: 3, domain: [0, 'auto'] }}
        tooltipProps={{ content: ({ label }) => <HourTooltip row={rows.find((r) => r.label === label)} which={which} /> }}
        aria-label={`${title}, percent used each hour over the last ${HOURS} hours: ${pct(total)} in all`}
        {...BAR_LOOK}
      />
    </Stack>
  );
}

/** One plan's last 24 hours: the weekly and the 5-hour limit, each hour's use. */
export function SubscriptionHours({ sub, history, now }: { sub: Subscription; history: SubscriptionHistory | undefined; now: number }) {
  const rows: Row[] = lastHours(history, HOURS, new Date(now)).map((r) => ({ ...r, label: new Date(r.hour).toLocaleTimeString(undefined, { hour: '2-digit' }) }));
  return (
    <Stack gap="xs">
      <Text size="sm" fw={600}>
        {sub.name}
      </Text>
      {!history ? (
        <Text size="xs" c="dimmed">
          No readings yet: a session on it in a terminal sends them.
        </Text>
      ) : (
        <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
          <HoursChart rows={rows} which="sevenDay" title="Weekly limit" />
          <HoursChart rows={rows} which="fiveHour" title="5-hour limit" />
        </SimpleGrid>
      )}
    </Stack>
  );
}

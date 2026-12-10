// Chart tooltips without their zero rows: a chart with a series per loop (or per state) has most of
// them at 0 at any one time, and the rows that count get lost among them. A spot where every series
// is 0 shows its label alone.

import { ChartTooltip, type ChartTooltipProps } from '@mantine/charts';

type Payload = NonNullable<ChartTooltipProps['payload']>;

/** A row's value, read as ChartTooltip shows it: from the data point, a range as its length. */
function valueOf(p: Payload[number]): number {
  const v = p.payload?.[p.dataKey ?? p.name] ?? p.value;
  return Array.isArray(v) ? v[1] - v[0] : Number(v);
}

/** The rows of a tooltip that aren't 0. */
export function withoutZeros<T extends Payload[number]>(payload: readonly T[] | undefined): T[] {
  return (payload ?? []).filter((p) => valueOf(p) !== 0);
}

/**
 * A Mantine chart's tooltipProps: its usual tooltip, less the rows that are 0. With `total`, a
 * stacked chart's label says its rows' sum too: "Dec 4 · 34 points".
 */
export function nonZeroTooltip(series: ChartTooltipProps['series'], valueFormatter?: (value: number) => string, total?: (sum: number) => string) {
  return {
    content: ({ label, payload }: { label?: string | number; payload?: Payload }) => {
      const rows = withoutZeros(payload);
      const sum = rows.reduce((s, p) => s + valueOf(p), 0);
      return <ChartTooltip label={total && sum ? `${label} · ${total(sum)}` : label} payload={rows} series={series} valueFormatter={valueFormatter} />;
    },
  };
}

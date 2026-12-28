// The Reporting tab's Token usage subtab: where every token went.
// - What the tokens were: agentctl's breakdowns, by what caused them (tools, cache rebuilds, starting
//   up, ...), down to the program or kind of file, and over time.
// - Who used them: the same tokens split any way there is a record of, and each part split again.
// Tokens leave cache reads out; those have a column of their own. The numbers are worked out in
// shared/src/tokenUsage.ts, which the reviews (TokenReview.tsx) use too.

import { BarChart } from '@mantine/charts';
import {
  CONTEXT_LABELS,
  REBUILD_INFO,
  SOURCE_KIND_INFO,
  TOKEN_DIMENSIONS,
  TOKEN_SOURCE_KINDS,
  sliceTokens,
  sourceLabel,
  sourceParts,
  sourceTokens,
  sourceTree,
  sumTokens,
  tokenDimension,
  tokenItems,
  tokensFrom,
  type ReportingResponse,
  type SourceNode,
  type TokenParts,
  type TokenSlice,
  type TokenSourceKind,
  type TokenSums,
} from '@agent-manager-delux/shared';
import { Anchor, Badge, Box, Button, Group, Paper, Select, SimpleGrid, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react';
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { formatCount } from '../lib/reporting';
import { useUrlState } from '../lib/urlState';
import { usePolling } from '../lib/usePolling';
import { SortTh, useTableSort } from './SortTh';
import { LoadError, TableSkeleton } from './States';
import { TokenReviewButton } from './TokenReview';

const POLL_MS = 5 * 60_000;
const ROWS = 15;

/** Each kind keeps its color wherever it shows (styles.css: the palette's slots in order, checked in both themes). */
const KIND_COLOR: Record<TokenSourceKind, string> = {
  tool: 'var(--am-loop-1)',
  rebuild: 'var(--am-loop-2)',
  start: 'var(--am-loop-3)',
  prompt: 'var(--am-loop-4)',
  reply: 'var(--am-loop-5)',
  reminder: 'var(--am-loop-6)',
  thinking: 'var(--am-loop-7)',
  other: 'var(--am-series-other)',
};
const KIND_ORDER = Object.keys(KIND_COLOR) as TokenSourceKind[];

const pct = (part: number, whole: number) => {
  if (!whole) return '–';
  const p = (part / whole) * 100;
  return `${p > 0 && p < 0.1 ? '<0.1' : p < 10 ? p.toFixed(1) : Math.round(p)}%`;
};
const orDash = (n: number) => (n ? formatCount(n) : '–');

function Panel({ title, description, side, children }: { title: string; description: ReactNode; side?: ReactNode; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md" component="section" aria-label={title}>
      <Group justify="space-between" align="flex-start" gap="sm" mb="sm">
        <Stack gap={4} style={{ flex: '1 1 320px' }}>
          <Title order={2} size="h5">
            {title}
          </Title>
          <Text size="xs" c="dimmed">
            {description}
          </Text>
        </Stack>
        {side}
      </Group>
      {children}
    </Paper>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Text size="sm" c="dimmed">
        {label}
      </Text>
      <Text fz={28} fw={650} lh={1.25}>
        {value}
      </Text>
      <Text size="xs" c="dimmed">
        {note}
      </Text>
    </Paper>
  );
}

/** A share as a number with a thin bar under it. */
function Share({ part, whole, color = 'var(--am-series-1)' }: { part: number; whole: number; color?: string }) {
  return (
    <Box miw={64}>
      <Text span fz="sm">
        {pct(part, whole)}
      </Text>
      <Box h={4} mt={2} style={{ borderRadius: 2, background: 'var(--mantine-color-default-border)' }} aria-hidden>
        <Box h={4} w={`${whole ? Math.min(100, (part / whole) * 100) : 0}%`} style={{ borderRadius: 2, background: color }} />
      </Box>
    </Box>
  );
}

function Name({
  depth,
  open,
  onToggle,
  tip,
  color,
  children,
}: {
  depth: number;
  open: boolean | null;
  onToggle?: () => void;
  tip?: string;
  color?: string;
  children: ReactNode;
}) {
  const text = (
    <Text span fz="sm" fw={depth ? undefined : 500} truncate="end" maw={420}>
      {children}
    </Text>
  );
  const body = (
    <Group gap={6} wrap="nowrap" pl={depth * 20}>
      {open === null ? (
        <Box w={14} style={{ flex: 'none' }} />
      ) : open ? (
        <IconChevronDown size={14} style={{ flex: 'none' }} />
      ) : (
        <IconChevronRight size={14} style={{ flex: 'none' }} />
      )}
      {color && <Box w={10} h={10} style={{ borderRadius: 3, background: color, flex: 'none' }} aria-hidden />}
      {tip ? (
        <Tooltip label={tip} multiline maw={320} openDelay={300}>
          {text}
        </Tooltip>
      ) : (
        text
      )}
    </Group>
  );
  if (!onToggle) return body;
  return (
    <Box component="button" type="button" onClick={onToggle} aria-expanded={open ?? undefined} style={{ all: 'unset', cursor: 'pointer', display: 'block' }}>
      {body}
    </Box>
  );
}

/** Which rows are open, by key. */
function useOpen(initial: string[] = []) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(initial));
  const toggle = (key: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return { open, toggle };
}

// ---- What the tokens were ----

function sourceTip(source: string): string | undefined {
  const { kind, name } = sourceParts(source);
  if (!name) return SOURCE_KIND_INFO[kind].about;
  return kind === 'rebuild' ? REBUILD_INFO[name]?.about : undefined;
}

function SourceRows({
  nodes,
  depth,
  whole,
  open,
  toggle,
}: {
  nodes: SourceNode[];
  depth: number;
  whole: number;
  open: ReadonlySet<string>;
  toggle: (key: string) => void;
}) {
  const all = open.has(`${nodes[0]?.source}:all`);
  const shown = all ? nodes : nodes.slice(0, ROWS);
  return (
    <>
      {shown.map((n) => {
        const { kind, name } = sourceParts(n.source);
        // A tool's calls with no detail kept: the small ones, folded together.
        const rest = depth > 0 && nodes.length > 1 && n.children.length === 0 && nodes.every((x) => x === n || x.source.startsWith(`${n.source}:`));
        const isOpen = open.has(n.source);
        return (
          <Fragment key={n.source}>
            <Table.Tr>
              <Table.Td>
                <Name
                  depth={depth}
                  open={n.children.length ? isOpen : null}
                  onToggle={n.children.length ? () => toggle(n.source) : undefined}
                  tip={sourceTip(n.source)}
                  color={depth ? undefined : KIND_COLOR[kind]}
                >
                  {rest ? 'The rest' : depth === 0 ? SOURCE_KIND_INFO[kind].label : depth === 1 && !name ? 'The rest' : sourceLabel(n.source)}
                </Name>
              </Table.Td>
              <Table.Td>
                <Share part={sourceTokens(n)} whole={whole} color={KIND_COLOR[kind]} />
              </Table.Td>
              <Table.Td ta="right">{formatCount(sourceTokens(n))}</Table.Td>
              <Table.Td ta="right">{orDash(n.written)}</Table.Td>
              <Table.Td ta="right">{orDash(n.added)}</Table.Td>
              <Table.Td ta="right">{orDash(n.calls)}</Table.Td>
              <Table.Td ta="right">{n.calls ? formatCount(sourceTokens(n) / n.calls) : '–'}</Table.Td>
              <Table.Td ta="right">{orDash(n.largest)}</Table.Td>
              <Table.Td ta="right" c="dimmed">
                {orDash(n.reread)}
              </Table.Td>
            </Table.Tr>
            {isOpen && n.children.length > 0 && <SourceRows nodes={n.children} depth={depth + 1} whole={whole} open={open} toggle={toggle} />}
          </Fragment>
        );
      })}
      {nodes.length > ROWS && (
        <Table.Tr>
          <Table.Td colSpan={9}>
            <Button size="compact-xs" variant="subtle" ml={depth * 20} onClick={() => toggle(`${nodes[0]!.source}:all`)}>
              {all ? 'Show fewer' : `Show ${nodes.length - ROWS} more`}
            </Button>
          </Table.Td>
        </Table.Tr>
      )}
    </>
  );
}

const HEAD: { label: string; tip: string }[] = [
  { label: 'Tokens', tip: 'Written and added together. Cache reads are left out.' },
  { label: 'Written', tip: 'Output: what the agents wrote, such as the tool call itself.' },
  { label: 'Added', tip: 'What joined the conversation: results, prompts, and what the agent wrote, saved for its next request.' },
  { label: 'Times', tip: 'How many calls, prompts or rebuilds.' },
  { label: 'Each', tip: 'Tokens for one, on average.' },
  { label: 'Largest', tip: 'The most a single one added.' },
  { label: 'Read again', tip: 'Cache reads: the same text, read again by every later request of its session.' },
];

function Sources({ parts }: { parts: TokenParts }) {
  const tree = useMemo(() => sourceTree(parts.sources), [parts.sources]);
  const { open, toggle } = useOpen(['tool', 'rebuild']);
  return (
    <Table.ScrollContainer minWidth={860} type="native">
      <Table fz="sm" verticalSpacing={4} highlightOnHover aria-label="What the tokens were">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>What</Table.Th>
            <Table.Th>Share</Table.Th>
            {HEAD.map((h) => (
              <Table.Th key={h.label} ta="right" style={{ whiteSpace: 'nowrap' }}>
                <Tooltip label={h.tip} multiline maw={280} openDelay={300}>
                  <span style={{ textDecoration: 'underline dotted', textUnderlineOffset: 3 }}>{h.label}</span>
                </Tooltip>
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          <SourceRows nodes={tree} depth={0} whole={parts.tokens} open={open} toggle={toggle} />
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function trendLabel(iso: string, minutes: number): string {
  const d = new Date(iso);
  if (minutes <= 1440) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** New tokens by kind over time: hours up to a day, then your own days. */
function Trend({ parts, minutes }: { parts: TokenParts; minutes: number }) {
  const { data, kinds } = useMemo(() => {
    const by = new Map<string, Record<string, number | string>>();
    const seen = new Set<TokenSourceKind>();
    for (const t of parts.trend) {
      const label = trendLabel(t.at, minutes);
      const row = by.get(label) ?? { at: label };
      for (const kind of TOKEN_SOURCE_KINDS) {
        const n = t.kinds[kind];
        if (!n) continue;
        seen.add(kind);
        row[kind] = ((row[kind] as number | undefined) ?? 0) + n;
      }
      by.set(label, row);
    }
    return { data: [...by.values()], kinds: KIND_ORDER.filter((k) => seen.has(k)) };
  }, [parts.trend, minutes]);
  if (data.length < 2) return null;
  return (
    <BarChart
      h={240}
      mb="md"
      data={data}
      dataKey="at"
      type="stacked"
      series={kinds.map((k) => ({ name: k, label: SOURCE_KIND_INFO[k].label, color: KIND_COLOR[k] }))}
      withLegend
      legendProps={{ verticalAlign: 'top', height: 64 }}
      valueFormatter={formatCount}
      gridAxis="x"
      maxBarWidth={24}
      strokeDasharray="0"
      tooltipAnimationDuration={120}
      barProps={{ stroke: 'var(--mantine-color-body)', strokeWidth: 1 }}
    />
  );
}

function Bands({ parts }: { parts: TokenParts }) {
  return (
    <Table.ScrollContainer minWidth={620} type="native">
      <Table fz="sm" verticalSpacing={4} maw={860} aria-label="Requests by length of the conversation">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Conversation</Table.Th>
            <Table.Th ta="right">Requests</Table.Th>
            <Table.Th ta="right">Tokens</Table.Th>
            <Table.Th ta="right">Tokens a request</Table.Th>
            <Table.Th ta="right">Cache reads</Table.Th>
            <Table.Th>Of all cache reads</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {parts.bands.map((b, i) => (
            <Table.Tr key={CONTEXT_LABELS[i]}>
              <Table.Td>{CONTEXT_LABELS[i]}</Table.Td>
              <Table.Td ta="right">{orDash(b.requests)}</Table.Td>
              <Table.Td ta="right">{orDash(b.tokens)}</Table.Td>
              <Table.Td ta="right">{b.requests ? formatCount(b.tokens / b.requests) : '–'}</Table.Td>
              <Table.Td ta="right">{orDash(b.cacheReads)}</Table.Td>
              <Table.Td>
                <Share part={b.cacheReads} whole={parts.cacheReads} color="var(--am-series-3)" />
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

// ---- Who used them ----

function SliceRow({ row, whole, depth, open, onToggle }: { row: TokenSlice; whole: number; depth: number; open: boolean | null; onToggle?: () => void }) {
  return (
    <Table.Tr>
      <Table.Td>
        <Name depth={depth} open={open} onToggle={onToggle} tip={row.label.length > 55 ? row.label : undefined}>
          {row.label}
        </Name>
      </Table.Td>
      <Table.Td>
        <Share part={row.tokens} whole={whole} />
      </Table.Td>
      <Table.Td ta="right">{formatCount(row.tokens)}</Table.Td>
      <Table.Td ta="right">{orDash(row.output)}</Table.Td>
      <Table.Td ta="right">{orDash(row.input)}</Table.Td>
      <Table.Td ta="right">{orDash(row.cacheWrite)}</Table.Td>
      <Table.Td ta="right">{orDash(row.reports)}</Table.Td>
      <Table.Td ta="right">{row.reports ? formatCount(row.tokens / row.reports) : '–'}</Table.Td>
      <Table.Td ta="right" c="dimmed">
        {orDash(row.cacheReads)}
      </Table.Td>
    </Table.Tr>
  );
}

function Slices({ rows, whole, split }: { rows: TokenSlice[]; whole: number; split: boolean }) {
  const { rows: sorted, sort } = useTableSort(rows, {
    name: (r) => r.label,
    tokens: (r) => r.tokens,
    output: (r) => r.output,
    input: (r) => r.input,
    writes: (r) => r.cacheWrite,
    reports: (r) => r.reports,
    each: (r) => (r.reports ? r.tokens / r.reports : null),
    reads: (r) => r.cacheReads,
  });
  const { open, toggle } = useOpen();
  const [all, setAll] = useState(false);
  const shown = all ? sorted : sorted.slice(0, 25);
  return (
    <>
      <Table.ScrollContainer minWidth={900} type="native">
        <Table fz="sm" verticalSpacing={4} highlightOnHover aria-label="Who used the tokens">
          <Table.Thead>
            <Table.Tr>
              <SortTh sort={sort} col="name">
                Name
              </SortTh>
              <SortTh sort={sort} col="tokens">
                Share
              </SortTh>
              <SortTh sort={sort} col="tokens" ta="right">
                Tokens
              </SortTh>
              <SortTh sort={sort} col="output" ta="right">
                Written
              </SortTh>
              <SortTh sort={sort} col="input" ta="right">
                Fresh input
              </SortTh>
              <SortTh sort={sort} col="writes" ta="right">
                Cache writes
              </SortTh>
              <SortTh sort={sort} col="reports" ta="right">
                Reports
              </SortTh>
              <SortTh sort={sort} col="each" ta="right">
                Each
              </SortTh>
              <SortTh sort={sort} col="reads" ta="right">
                Cache reads
              </SortTh>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
            {shown.map((r) => (
              <Fragment key={r.key}>
                <SliceRow row={r} whole={whole} depth={0} open={split ? open.has(r.key) : null} onToggle={split ? () => toggle(r.key) : undefined} />
                {split && open.has(r.key) && r.parts.map((p) => <SliceRow key={p.key} row={p} whole={r.tokens} depth={1} open={null} />)}
              </Fragment>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {sorted.length > 25 && (
        <Button size="compact-sm" variant="subtle" mt="xs" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${sorted.length}`}
        </Button>
      )}
    </>
  );
}

const DIMENSION_OPTIONS = TOKEN_DIMENSIONS.map((d) => ({ value: d.id, label: d.label }));

function Totals({ sums, parts, minutes }: { sums: TokenSums; parts: TokenParts | null; minutes: number }) {
  const rebuilt = parts ? tokensFrom(parts.sources, 'rebuild') : 0;
  return (
    <SimpleGrid cols={{ base: 2, md: 3, xl: 6 }} spacing="sm">
      <Tile
        label="Tokens"
        value={formatCount(sums.tokens)}
        note={minutes >= 2880 ? `${formatCount((sums.tokens * 1440) / minutes)} a day, cache reads left out` : 'cache reads left out'}
      />
      <Tile label="Written" value={formatCount(sums.output)} note={`${pct(sums.output, sums.tokens)}: replies, thinking and tool calls`} />
      <Tile label="Fresh input" value={formatCount(sums.input)} note={`${pct(sums.input, sums.tokens)}: sent without the cache`} />
      <Tile
        label="Cache writes"
        value={formatCount(sums.cacheWrite)}
        note={`${pct(sums.cacheWrite, sums.tokens)}: new to the conversation, or written again; ${pct(sums.cacheWrite1h, sums.cacheWrite)} kept for an hour`}
      />
      <Tile
        label="Cache rebuilds"
        value={parts?.tokens ? pct(rebuilt, parts.tokens) : '–'}
        note={parts?.tokens ? `${formatCount(rebuilt)} written again, of the tokens broken down` : 'known once tokens are broken down'}
      />
      <Tile label="Cache reads" value={formatCount(sums.cacheReads)} note="counted apart: the conversation, read again by each request" />
    </SimpleGrid>
  );
}

export function TokenUsage({
  data,
  project,
  model,
  minutes,
  days,
  period,
}: {
  data: ReportingResponse;
  project: string | null;
  model: string | null;
  minutes: number;
  days: number;
  period: string;
}) {
  const { params, update } = useUrlState();
  const loops = usePolling('loops', (signal) => api.loops(signal), { intervalMs: POLL_MS });
  const partsPoll = usePolling(
    `reporting:tokens:${days}:${minutes}:${project ?? ''}:${model ?? ''}`,
    (signal) => api.tokenParts({ days, minutes, project, model }, signal),
    { intervalMs: POLL_MS },
  );
  const parts = partsPoll.data?.parts ?? null;
  const by = tokenDimension(params.get('by')) ?? tokenDimension(project ? 'loop' : 'project')!;
  const then = tokenDimension(params.get('then') ?? (project ? 'model' : 'loop'));
  const split = params.get('then') === 'none' || then?.id === by.id ? null : then;
  const items = useMemo(
    () => tokenItems(data, loops.data?.loops ?? [], { project, model, since: Date.parse(data.now) - minutes * 60_000 }),
    [data, loops.data, project, model, minutes],
  );
  const sums = useMemo(() => sumTokens(items), [items]);
  const rows = useMemo(() => sliceTokens(items, by, split), [items, by, split]);
  const projects = useMemo(
    () =>
      sliceTokens(items, tokenDimension('project')!)
        .map((r) => r.key)
        .filter((k) => k && k !== '(no project)'),
    [items],
  );
  const covered = parts && sums.tokens ? Math.min(1, parts.tokens / sums.tokens) : 0;
  return (
    <Stack gap="md">
      <Group justify="space-between" gap="sm">
        <Text size="sm" c="dimmed" style={{ flex: '1 1 320px' }}>
          Where every token of the last {period} went. A review reads the instructions and scripts behind the numbers, and suggests how to do the same work with
          fewer.
        </Text>
        <TokenReviewButton key={project ?? ''} project={project} projects={projects} />
      </Group>
      <Totals sums={sums} parts={parts} minutes={minutes} />

      <Panel
        title="What the tokens were"
        description="By what caused them: open a row for the tools, then the programs and kinds of file. The totals are exact; how a request's tokens split between the things in it goes by their length."
        side={
          parts && parts.tokens > 0 && covered < 0.98 ? (
            <Tooltip label="agentctl breaks tokens down since each PC got its newest version. Shares here are of the tokens broken down." multiline maw={280}>
              <Badge variant="light" color="gray" tt="none">
                {pct(parts.tokens, sums.tokens)} of tokens broken down so far
              </Badge>
            </Tooltip>
          ) : undefined
        }
      >
        {parts && parts.tokens > 0 ? (
          <>
            <Trend parts={parts} minutes={minutes} />
            <Sources parts={parts} />
          </>
        ) : parts ? (
          <Text size="sm" c="dimmed" py="lg" ta="center">
            Nothing broken down in this period yet. Each PC does it from its next requests once it runs the newest agentctl: press Update all PCs on the{' '}
            <Anchor component={Link} to="/keys" size="sm">
              Keys
            </Anchor>{' '}
            tab. The table below covers everything already.
          </Text>
        ) : partsPoll.error ? (
          <LoadError message={partsPoll.error.message} onRetry={partsPoll.refresh} />
        ) : (
          <TableSkeleton rows={6} />
        )}
      </Panel>

      <Panel
        title="Who used them"
        description={`${by.about}${split ? ` Open a row to split it by ${split.label.toLowerCase()}; those shares are of the row.` : ''} A report is one request from its prompt to its end, or one sub-agent.`}
        side={
          <Group gap="xs">
            <Select
              label="Split by"
              size="xs"
              w={170}
              data={DIMENSION_OPTIONS}
              value={by.id}
              allowDeselect={false}
              searchable
              onChange={(v) => update({ by: v })}
            />
            <Select
              label="Then by"
              size="xs"
              w={170}
              data={[{ value: 'none', label: 'Nothing' }, ...DIMENSION_OPTIONS.filter((d) => d.value !== by.id)]}
              value={split?.id ?? 'none'}
              allowDeselect={false}
              searchable
              onChange={(v) => update({ then: v })}
            />
          </Group>
        }
      >
        <Slices key={`${by.id}:${split?.id ?? ''}`} rows={rows} whole={sums.tokens} split={split !== null} />
      </Panel>

      {parts && parts.requests > 0 && (
        <Panel
          title="How long the conversations were"
          description="Each request to a model reads its whole conversation again, so long ones cost the most in cache reads, and the most to write again when the cache expires."
        >
          <Bands parts={parts} />
        </Panel>
      )}
    </Stack>
  );
}

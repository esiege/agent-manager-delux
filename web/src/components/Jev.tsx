// The Jev subtab of Reporting (shared/src/jev.ts): a switch for each function Jev can take over from
// a bigger model, and what it took over: decisions by who made them, the tokens each used, and what
// Claude would have used for Jev's. With no key on any PC the switches are locked.

import { BarChart } from '@mantine/charts';
import { JEV_FUNCTIONS, JEV_FUNCTION_ABOUT, JEV_KEY, JEV_KEYS_PAGE, JEV_MIN_CONFIDENCE, type JevFunction, type JevResponse } from '@agent-manager-delux/shared';
import { Alert, Anchor, Badge, Code, Group, SegmentedControl, SimpleGrid, Stack, Switch, Table, Text } from '@mantine/core';
import { IconLock } from '@tabler/icons-react';
import { useCallback, useMemo, useState } from 'react';
import { api, toRequestError } from '../lib/api';
import { jevNumbers, jevTrend } from '../lib/jev';
import { notifyError } from '../lib/notify';
import { formatCount } from '../lib/reporting';
import { usePolling } from '../lib/usePolling';
import { LoadError, TableSkeleton } from './States';
import { RelativeTime } from './Time';
import { Panel, Tile } from './TokenUsageParts';

const POLL_MS = 60_000;
const SHOWN = 20;
const SERIES = [
  { name: 'jev', label: 'Jev', color: 'var(--am-series-1)' },
  { name: 'claude', label: 'Claude', color: 'var(--am-series-2)' },
];
const about = (n: number | null) => (n === null ? '–' : `~${formatCount(Math.round(n))}`);

export function Jev({ project, minutes, period }: { project: string | null; minutes: number; period: string }) {
  const days = Math.ceil(minutes / 1440);
  const load = useCallback((signal: AbortSignal) => api.jev(days, signal), [days]);
  const { data, error, refresh } = usePolling<JevResponse>(`jev:${days}`, load, { intervalMs: POLL_MS });
  const [metric, setMetric] = useState<'decided' | 'tokens'>('decided');
  const [saving, setSaving] = useState<JevFunction | null>(null);
  const runs = useMemo(() => {
    const since = new Date(Date.now() - minutes * 60_000).toISOString();
    return (data?.runs ?? []).filter((r) => r.at >= since && (!project || r.project === project));
  }, [data, minutes, project]);
  const trend = useMemo(() => jevTrend(runs, metric, minutes), [runs, metric, minutes]);

  if (!data) return error ? <LoadError message={error.message} onRetry={refresh} /> : <TableSkeleton rows={6} />;
  const connected = data.machines.length > 0;
  const total = jevNumbers(runs, data.claudeTokensPer);
  const flip = async (fn: JevFunction, on: boolean) => {
    setSaving(fn);
    try {
      await api.saveJevSettings({ fn, on });
      refresh();
    } catch (e) {
      notifyError(toRequestError(e));
    } finally {
      setSaving(null);
    }
  };

  return (
    <Stack gap="md">
      {!connected && (
        <Alert icon={<IconLock size={18} />} color="gray" title="Jev isn't connected">
          <Text size="sm">
            Nothing goes to Jev, and everything runs as it always has. To use it, make a key at{' '}
            <Anchor href={JEV_KEYS_PAGE} target="_blank" rel="noreferrer" size="sm">
              console.typesafe.ai
            </Anchor>{' '}
            and save it on a PC with <Code>setx {JEV_KEY} &quot;your key&quot;</Code>. The switches unlock about a minute later, while a session is open there.
            The key stays on that PC.
          </Text>
        </Alert>
      )}

      <Panel
        title="Who decides"
        description={`Switch a function to Jev and back at any time. An answer it's less than ${JEV_MIN_CONFIDENCE * 100}% sure of goes back to what decided before. Tasks' titles and descriptions are sent to TypeSafe AI, which makes Jev.`}
        side={
          connected ? (
            <Badge variant="light" color="green">
              Connected on {data.machines.join(', ')}
            </Badge>
          ) : (
            <Badge variant="default">Locked</Badge>
          )
        }
      >
        <Table.ScrollContainer minWidth={680} type="native">
          <Table fz="sm" verticalSpacing="sm" aria-label="Functions Jev can take over">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Function</Table.Th>
                <Table.Th>Without Jev</Table.Th>
                <Table.Th>Jev</Table.Th>
                <Table.Th ta="right">Decided by Jev</Table.Th>
                <Table.Th ta="right">Handed back</Table.Th>
                <Table.Th ta="right">Jev tokens</Table.Th>
                <Table.Th ta="right">Claude tokens replaced</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
              {JEV_FUNCTIONS.map((fn) => {
                const f = JEV_FUNCTION_ABOUT[fn];
                const n = jevNumbers(
                  runs.filter((r) => r.fn === fn),
                  data.claudeTokensPer,
                );
                return (
                  <Table.Tr key={fn}>
                    <Table.Td maw={300}>
                      <Text size="sm" fw={600}>
                        {f.label}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {f.about}
                      </Text>
                    </Table.Td>
                    <Table.Td>{f.before}</Table.Td>
                    <Table.Td>
                      <Switch
                        aria-label={`${f.label}: use Jev`}
                        onLabel="On"
                        offLabel="Off"
                        size="md"
                        checked={connected && data.settings[fn]}
                        disabled={!connected || saving !== null}
                        onChange={(e) => void flip(fn, e.currentTarget.checked)}
                      />
                    </Table.Td>
                    <Table.Td ta="right">{n.decided || '–'}</Table.Td>
                    <Table.Td ta="right">{n.back || '–'}</Table.Td>
                    <Table.Td ta="right">{n.jevTokens ? formatCount(n.jevTokens) : '–'}</Table.Td>
                    <Table.Td ta="right">{fn === 'levels' ? 'None: rules use none' : about(n.replaced)}</Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </Panel>

      <SimpleGrid cols={{ base: 2, md: 4 }} spacing="sm">
        <Tile label="Decided by Jev" value={formatCount(total.decided)} note={`in the last ${period}`} />
        <Tile label="Decided by Claude" value={formatCount(total.claudeDecided)} note={`with ${formatCount(total.claudeTokens)} tokens`} />
        <Tile
          label="Claude tokens replaced"
          value={about(total.replaced)}
          note={
            data.claudeTokensPer.points === null
              ? "not known until Claude's own are measured"
              : `an estimate: Claude uses ${formatCount(Math.round(data.claudeTokensPer.points))} per task`
          }
        />
        <Tile
          label="Jev tokens"
          value={formatCount(total.jevTokens)}
          note={total.confidence === null ? 'nothing asked yet' : `${Math.round(total.confidence * 100)}% sure on average`}
        />
      </SimpleGrid>

      <Panel
        title="Over time"
        description="Decisions by who made them, or the tokens they took. Without cache reads."
        side={
          <SegmentedControl
            size="xs"
            aria-label="What to chart"
            data={[
              { value: 'decided', label: 'Decisions' },
              { value: 'tokens', label: 'Tokens' },
            ]}
            value={metric}
            onChange={(v) => setMetric(v as 'decided' | 'tokens')}
          />
        }
      >
        {runs.length ? (
          <BarChart
            h={240}
            data={trend}
            dataKey="at"
            type="stacked"
            series={SERIES}
            withLegend
            valueFormatter={formatCount}
            gridAxis="x"
            maxBarWidth={24}
            strokeDasharray="0"
            tooltipAnimationDuration={120}
            barProps={{ stroke: 'var(--mantine-color-body)', strokeWidth: 1 }}
          />
        ) : (
          <Text size="sm" c="dimmed" ta="center" py="lg">
            No decisions in the last {period} yet. They&apos;re counted from the next time tasks come in with no points, whoever decides.
          </Text>
        )}
      </Panel>

      {runs.length > 0 && (
        <Panel title="Latest" description={`The last ${Math.min(SHOWN, runs.length)} batches of decisions.`}>
          <Table.ScrollContainer minWidth={680} type="native">
            <Table fz="sm" verticalSpacing={6} aria-label="Latest decisions">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>When</Table.Th>
                  <Table.Th>Function</Table.Th>
                  <Table.Th>Project</Table.Th>
                  <Table.Th>Decided by</Table.Th>
                  <Table.Th ta="right">Decided</Table.Th>
                  <Table.Th ta="right">Sure</Table.Th>
                  <Table.Th ta="right">Tokens</Table.Th>
                  <Table.Th ta="right">Took</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
                {runs.slice(0, SHOWN).map((r) => (
                  <Table.Tr key={r.id}>
                    <Table.Td>
                      <RelativeTime iso={r.at} />
                    </Table.Td>
                    <Table.Td>{JEV_FUNCTION_ABOUT[r.fn].label}</Table.Td>
                    <Table.Td>{r.project}</Table.Td>
                    <Table.Td>{r.model}</Table.Td>
                    <Table.Td ta="right">
                      {r.decided} of {r.asked}
                    </Table.Td>
                    <Table.Td ta="right">{r.confidence === null ? '–' : `${Math.round(r.confidence * 100)}%`}</Table.Td>
                    <Table.Td ta="right">{formatCount(r.tokens)}</Table.Td>
                    <Table.Td ta="right">{r.seconds}s</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Panel>
      )}
    </Stack>
  );
}

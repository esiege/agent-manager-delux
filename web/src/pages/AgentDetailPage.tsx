// U-03: one agent: header (the way back into its session (C-07), story, task, prompt), its latest
// finished work, sub-agents, timeline and details.

import { blockedSince,
  isRunning,
  mergeUsage,
  totalTokens,
  unfinishedReason,
  type AgentDetailResponse,
  type AgentEvent,
  type AgentView,
  type TokenUsage,
} from '@agent-manager-delux/shared';
import { Alert, Anchor, Box, Button, Divider, Group, Paper, SimpleGrid, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { IconAlertTriangle, IconArrowLeft, IconBrandVscode, IconExternalLink } from '@tabler/icons-react';
import {
  createColumnHelper,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { lazy, Suspense, useCallback, useMemo, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useAgentsTable } from '../components/AgentsTable';
import { OldSetupBadge, StateBadge } from '../components/Badges';
import { CopyIcon, CopyTextButton } from '../components/Copy';
import { DataTable, sortedRows } from '../components/DataTable';
import { ExportMenu } from '../components/ExportMenu';
import { JsonBlock } from '../components/JsonBlock';
import { PermissionPrompts } from '../components/PermissionPrompts';
import { SendMessage } from '../components/SendMessage';
import { SortTh, useTableSort } from '../components/SortTh';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { AGENTS_POLL_MS } from '../hooks/useAgentsFeed';
import { useBlocked } from '../hooks/useBlocked';
import { withBlocked } from '../lib/blocked';
import { useStateFlash } from '../hooks/useStateFlash';
import { api } from '../lib/api';
import { AGENT_CSV_COLUMNS } from '../lib/agents';
import { jsonCell, type CsvColumn } from '../lib/csv';
import { agentModel, agentPath, isOldSetup, kindLabel, modelLabel, plural, promptText, safeHref, stateRank } from '../lib/labels';
import { formatCount } from '../lib/reporting';
import { formatAbsolute, formatPrecise, syncServerClock } from '../lib/time';
import { usePolling } from '../lib/usePolling';
import { useSortParam } from '../lib/urlState';

// The report brings the Markdown renderer, which most pages don't need.
const WorkReport = lazy(() => import('../components/WorkReport').then((m) => ({ default: m.WorkReport })));

// ---- Header ----

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ minWidth: 0 }}>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text size="sm" component="div" style={{ overflowWrap: 'anywhere' }}>
        {children}
      </Text>
    </div>
  );
}

/** The way back into the session: a VS Code button first, the terminal command beside it (C-07). */
function OpenSession({ agent }: { agent: AgentView }) {
  const sessionId = agent.details.sessionId;
  if (agent.kind !== 'claude-code' || typeof sessionId !== 'string' || !sessionId) return null;
  const resume = `claude --resume ${sessionId}`;
  const vscode = `vscode://anthropic.claude-code/open?session=${encodeURIComponent(sessionId)}`;
  return (
    <Stack gap={4} align="flex-end" style={{ flexShrink: 0 }}>
      <Group gap="xs" wrap="nowrap">
        <Button component="a" href={vscode} leftSection={<IconBrandVscode size={18} />}>
          Open in VS Code
        </Button>
        <Tooltip label={`${resume}, run in the project's folder`}>
          <span>
            <CopyTextButton value={resume} variant="default">
              Copy terminal command
            </CopyTextButton>
          </span>
        </Tooltip>
      </Group>
      <Text size="xs" c="dimmed">
        Works on {agent.machine}, where the session runs
      </Text>
    </Stack>
  );
}

function AgentHeader({ agent, flash, onChange }: { agent: AgentView; flash: boolean; onChange: () => void }) {
  const link = safeHref(agent.link);
  return (
    <Paper withBorder p="md" radius="md" mb="lg" className={flash ? 'am-flash' : undefined}>
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" gap="md" wrap="wrap">
          <Stack gap={2} miw={0} style={{ flex: '1 1 320px' }}>
            <Group gap="sm" wrap="wrap">
              <Title order={1} size="h2" style={{ overflowWrap: 'anywhere' }}>
                {agent.name || agent.id}
              </Title>
              <StateBadge state={agent.effectiveState} />
              {isOldSetup(agent) && <OldSetupBadge agent={agent} />}
            </Group>
            <Group gap={4} wrap="nowrap" miw={0}>
              <Text size="xs" ff="monospace" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                {agent.id}
              </Text>
              <CopyIcon value={agent.id} label="Copy agent id" size="xs" />
            </Group>
          </Stack>
          <OpenSession agent={agent} />
        </Group>

        <Unfinished agent={agent} />
        {!agent.parentId && <PermissionPrompts agent={agent} onChange={onChange} />}

        <SimpleGrid cols={{ base: 1, md: 3 }} spacing="lg">
          <Now label="Story" text={agent.story} empty="No story reported" />
          <Now
            label="Task"
            text={agent.task || agent.activity}
            empty="No task reported"
            below={agent.task && agent.activity !== agent.task ? agent.activity : null}
          />
          <Now label="Prompt" text={promptText(agent.prompt)} empty="No prompt reported" when={agent.promptAt} clamp={6} />
        </SimpleGrid>

        {agent.link && (
          <Group gap={4} wrap="nowrap" miw={0}>
            {link ? (
              <Anchor href={link} target="_blank" rel="noopener noreferrer" size="sm" style={{ overflowWrap: 'anywhere' }}>
                {agent.link} <IconExternalLink size={12} style={{ verticalAlign: 'middle' }} />
              </Anchor>
            ) : (
              <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                {agent.link}
              </Text>
            )}
            <CopyIcon value={agent.link} label="Copy link" />
          </Group>
        )}

        <Divider />

        <SimpleGrid cols={{ base: 2, sm: 3, lg: 6 }} spacing="sm">
          <Meta label="Kind">{kindLabel(agent.kind)}</Meta>
          <Meta label="Machine">
            {agent.machine}
            {agent.keyName && agent.keyName !== agent.machine && (
              <Text span size="xs" c="dimmed">
                {' '}
                · key {agent.keyName}
              </Text>
            )}
          </Meta>
          <Meta label="Model">{modelText(agent)}</Meta>
          <Meta label="Project">{agent.project || '–'}</Meta>
          <Meta label="First seen">
            <RelativeTime iso={agent.firstSeen} />
          </Meta>
          <Meta label="Last seen">
            <RelativeTime iso={agent.lastSeen} />
          </Meta>
          {agent.parentId && (
            <Meta label="Parent">
              <Anchor component={Link} to={agentPath(agent.parentId)} size="sm" ff="monospace">
                {agent.parentId}
              </Anchor>
            </Meta>
          )}
          {agent.endedAt && (
            <Meta label="Ended">
              <RelativeTime iso={agent.endedAt} />
            </Meta>
          )}
          {agent.effectiveState !== agent.state && (
            <Meta label="Last reported state">
              <StateBadge state={agent.state} />
            </Meta>
          )}
        </SimpleGrid>
      </Stack>
    </Paper>
  );
}

interface NowProps {
  label: string;
  text: string | null;
  empty: string;
  /** A dimmed line under the text. */
  below?: string | null;
  when?: string | null;
  clamp?: number;
}

/** One of story, task and prompt: what the agent is on now. */
function Now({ label, text, empty, below, when, clamp }: NowProps) {
  return (
    <div style={{ minWidth: 0 }}>
      <Group gap={6}>
        <Text size="xs" c="dimmed">
          {label}
        </Text>
        {when && (
          <Text size="xs" c="dimmed">
            · <RelativeTime iso={when} />
          </Text>
        )}
      </Group>
      <Text style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} c={text ? undefined : 'dimmed'} lineClamp={clamp}>
        {text || empty}
      </Text>
      {below && (
        <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
          {below}
        </Text>
      )}
    </div>
  );
}

function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A request that never finished: failed, closed or cut off mid-way. */
function Unfinished({ agent }: { agent: AgentView }) {
  const reason = unfinishedReason(agent);
  if (!reason || !agent.turn) return null;
  return (
    <Alert color="orange" variant="light" icon={<IconAlertTriangle size={18} />} title={`Unfinished: ${reason}`}>
      <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
        The request from <RelativeTime iso={agent.turn.startedAt} /> never finished
        {agent.turn.prompt ? <>: &ldquo;{shorten(agent.turn.prompt, 200)}&rdquo;</> : '.'}
      </Text>
      {agent.kind === 'claude-code' && (
        <Text size="sm" mt={4}>
          Open the session to pick it up where it stopped.
        </Text>
      )}
    </Alert>
  );
}

// ---- Timeline ----

const ev = createColumnHelper<AgentEvent>();

const EVENT_COLUMNS = [
  ev.accessor((e) => Date.parse(e.at), {
    id: 'time',
    header: 'Time',
    meta: { nowrap: true },
    cell: ({ row }) => (
      <Tooltip label={formatAbsolute(row.original.at)}>
        <Text component="time" dateTime={row.original.at} size="xs" ff="monospace">
          {formatPrecise(row.original.at)}
        </Text>
      </Tooltip>
    ),
  }),
  ev.accessor('type', { header: 'Type', sortingFn: 'text' }),
  ev.accessor((e) => (e.state ? stateRank(e.state) : 99), {
    id: 'state',
    header: 'State',
    sortDescFirst: false,
    cell: ({ row }) => (row.original.state ? <StateBadge state={row.original.state} /> : null),
  }),
  ev.accessor((e) => e.activity ?? '', {
    id: 'activity',
    header: 'Activity',
    sortingFn: 'text',
    cell: ({ row }) => <EventWhat event={row.original} />,
  }),
  ev.accessor((e) => e.link ?? '', {
    id: 'link',
    header: 'Link',
    sortingFn: 'text',
    cell: ({ row }) => {
      const raw = row.original.link;
      if (!raw) return null;
      const href = safeHref(raw);
      return (
        <Group gap={2} wrap="nowrap">
          {href ? (
            <Anchor href={href} target="_blank" rel="noopener noreferrer" size="sm" truncate="end" maw={260}>
              {raw}
            </Anchor>
          ) : (
            <Text size="sm" truncate="end" maw={260}>
              {raw}
            </Text>
          )}
          <CopyIcon value={raw} label="Copy link" size="xs" />
        </Group>
      );
    },
  }),
];

/** What an event says: its activity, and the prompt, story, task or finished work it carried. */
function EventWhat({ event }: { event: AgentEvent }) {
  const lines: { label: string; text: string }[] = [];
  if (event.prompt) lines.push({ label: 'Prompt', text: event.prompt });
  if (event.result) lines.push({ label: 'Finished', text: event.result.title });
  if (event.story) lines.push({ label: 'Story', text: event.story });
  if (event.task) lines.push({ label: 'Task', text: event.task });
  return (
    <Stack gap={2}>
      {event.activity && (
        <Text size="sm" style={{ overflowWrap: 'anywhere' }} lineClamp={3}>
          {event.activity}
        </Text>
      )}
      {lines.map((l) => (
        <Text key={l.label} size="sm" style={{ overflowWrap: 'anywhere' }} lineClamp={3}>
          <Text span size="xs" c="dimmed">
            {l.label}:{' '}
          </Text>
          {l.text}
        </Text>
      ))}
    </Stack>
  );
}

const EVENT_CSV_COLUMNS: CsvColumn<AgentEvent>[] = [
  { header: 'at', value: (e) => e.at },
  { header: 'type', value: (e) => e.type },
  { header: 'state', value: (e) => e.state },
  { header: 'activity', value: (e) => e.activity },
  { header: 'prompt', value: (e) => e.prompt ?? null },
  { header: 'story', value: (e) => e.story ?? null },
  { header: 'task', value: (e) => e.task ?? null },
  { header: 'result', value: (e) => (e.result ? jsonCell(e.result) : null) },
  { header: 'link', value: (e) => e.link },
  { header: 'details', value: (e) => jsonCell(e.details) },
  { header: 'receivedAt', value: (e) => e.receivedAt },
  { header: 'agentId', value: (e) => e.agentId },
  { header: 'id', value: (e) => e.id },
];

function Timeline({ agentId, events }: { agentId: string; events: AgentEvent[] }) {
  const [sorting, onSortingChange] = useSortParam('eventSort', [{ id: 'time', desc: true }]);
  const table = useReactTable({
    data: events,
    columns: EVENT_COLUMNS,
    state: { sorting },
    onSortingChange,
    getRowId: (e) => e.id,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableSortingRemoval: false,
  });
  return (
    <Section
      title="Timeline"
      actions={
        <ExportMenu
          baseName={`events-${fileSafe(agentId)}`}
          rows={() => sortedRows(table)}
          columns={EVENT_CSV_COLUMNS}
          count={events.length}
        />
      }
    >
      {events.length === 0 ? (
        <EmptyState title="No events yet" />
      ) : (
        <DataTable table={table} label="Timeline" minWidth={760} pageSize={50} />
      )}
    </Section>
  );
}

function modelText(agent: AgentView): ReactNode {
  const model = agentModel(agent);
  if (!model) return '–';
  const label = modelLabel(model);
  return label === model ? model : <span title={model}>{label}</span>;
}

// ---- Tokens by model ----

/** Every token the session and its sub-agents used, per model. */
function TokensByModel({ agent, subAgents }: { agent: AgentView; subAgents: AgentView[] }) {
  const all = useMemo(() => [agent, ...subAgents].reduce<TokenUsage[]>((sum, a) => mergeUsage(sum, a.usageTotals ?? []), []), [agent, subAgents]);
  const { rows, sort } = useTableSort(all, {
    model: (u) => modelLabel(u.model),
    input: (u) => u.input,
    output: (u) => u.output,
    write: (u) => u.cacheWrite,
    total: (u) => totalTokens(u),
    reads: (u) => u.cacheRead,
  });
  if (rows.length === 0) return null;
  const sum = (f: (u: TokenUsage) => number) => rows.reduce((n, u) => n + f(u), 0);
  const num = { ta: 'right' as const, style: { whiteSpace: 'nowrap' as const } };
  return (
    <Section
      title="Tokens by model"
      note={subAgents.length ? 'This session and its sub-agents' : undefined}
    >
      <Table.ScrollContainer minWidth={640}>
        <Table fz="sm" verticalSpacing={4} aria-label="Tokens by model">
          <Table.Thead>
            <Table.Tr>
              <SortTh sort={sort} col="model">
                Model
              </SortTh>
              <SortTh sort={sort} col="input" {...num}>
                Input
              </SortTh>
              <SortTh sort={sort} col="output" {...num}>
                Output
              </SortTh>
              <SortTh sort={sort} col="write" {...num}>
                Cache write
              </SortTh>
              <SortTh sort={sort} col="total" {...num}>
                Total
              </SortTh>
              <SortTh sort={sort} col="reads" {...num}>
                Cache reads, apart
              </SortTh>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((u) => (
              <Table.Tr key={u.model}>
                <Table.Td title={u.model}>{modelLabel(u.model)}</Table.Td>
                <Table.Td {...num}>{formatCount(u.input)}</Table.Td>
                <Table.Td {...num}>{formatCount(u.output)}</Table.Td>
                <Table.Td {...num}>{formatCount(u.cacheWrite)}</Table.Td>
                <Table.Td {...num} fw={600}>{formatCount(totalTokens(u))}</Table.Td>
                <Table.Td {...num} c="dimmed">{formatCount(u.cacheRead)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
          {rows.length > 1 && (
            <Table.Tfoot>
              <Table.Tr fw={600}>
                <Table.Td>All models</Table.Td>
                <Table.Td {...num}>{formatCount(sum((u) => u.input))}</Table.Td>
                <Table.Td {...num}>{formatCount(sum((u) => u.output))}</Table.Td>
                <Table.Td {...num}>{formatCount(sum((u) => u.cacheWrite))}</Table.Td>
                <Table.Td {...num}>{formatCount(sum(totalTokens))}</Table.Td>
                <Table.Td {...num} c="dimmed">{formatCount(sum((u) => u.cacheRead))}</Table.Td>
              </Table.Tr>
            </Table.Tfoot>
          )}
        </Table>
      </Table.ScrollContainer>
    </Section>
  );
}

// ---- Sub-agents ----

function SubAgents({ items, flashing }: { items: AgentView[]; flashing: ReadonlySet<string> }) {
  const navigate = useNavigate();
  const [sorting, onSortingChange] = useSortParam('subSort', [{ id: 'lastSeen', desc: true }]);
  const table = useAgentsTable({
    data: items,
    sorting,
    onSortingChange,
    columnVisibility: { kind: false, machine: false, project: false, story: false, prompt: false },
  });
  const running = items.filter((a) => isRunning(a.effectiveState)).length;
  return (
    <Section
      title="Sub-agents"
      note={`${plural(items.length, 'sub-agent')}, ${running} running`}
      actions={<ExportMenu baseName="sub-agents" rows={() => sortedRows(table)} columns={AGENT_CSV_COLUMNS} count={items.length} />}
    >
      <DataTable
        table={table}
        label="Sub-agents"
        minWidth={760}
        onRowClick={(row) => navigate(agentPath(row.original.id))}
        rowClassName={(row) => (flashing.has(row.original.id) ? 'am-flash' : undefined)}
      />
    </Section>
  );
}

// ---- Page ----

function Section({ title, note, actions, children }: { title: string; note?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <Box component="section" mb="xl">
      <Group justify="space-between" mb="xs" gap="xs">
        <Group gap="sm" align="baseline">
          <Title order={2} size="h4">
            {title}
          </Title>
          {note && (
            <Text size="sm" c="dimmed">
              {note}
            </Text>
          )}
        </Group>
        {actions && <Group gap="xs">{actions}</Group>}
      </Group>
      {children}
    </Box>
  );
}

function fileSafe(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80);
}

async function loadDetail(id: string, signal: AbortSignal): Promise<AgentDetailResponse> {
  const res = await api.agent(id, signal);
  syncServerClock(res.now);
  return res;
}

export function AgentDetailPage() {
  const [params] = useSearchParams();
  const id = params.get('id') ?? '';
  const load = useCallback((signal: AbortSignal) => loadDetail(id, signal), [id]);
  const blocked = useBlocked();
  const { data: loaded, error, updatedAt, refresh } = usePolling(`agent:${id}`, load, {
    intervalMs: id ? AGENTS_POLL_MS : null,
    quietStatuses: [404],
  });
  const data = useMemo(() => loaded && { ...loaded, agent: withBlocked([loaded.agent], blocked, loaded.now)[0]! }, [loaded, blocked]);
  const watched = useMemo(() => (data ? [data.agent, ...data.children] : undefined), [data]);
  const flashing = useStateFlash(watched);

  const back = (
    <Anchor component={Link} to="/agents" size="sm">
      <Group gap={4} wrap="nowrap">
        <IconArrowLeft size={14} /> Agents
      </Group>
    </Anchor>
  );

  if (!id) {
    return (
      <>
        <title>Agent · Agent Manager Delux</title>
        <Box mb="md">{back}</Box>
        <EmptyState title="No agent chosen">Pick an agent on the Agents tab.</EmptyState>
      </>
    );
  }

  return (
    <>
      <title>{`${data?.agent.name || 'Agent'} · Agent Manager Delux`}</title>
      <Group justify="space-between" mb="md">
        {back}
        <UpdatedAgo updatedAt={updatedAt} error={data ? error : null} />
      </Group>
      {!data ? (
        error?.status === 404 ? (
          <EmptyState title="Agent not found">
            Nothing is known about <Text span ff="monospace">{id}</Text>. Agents that stopped over a week ago are no longer listed.
          </EmptyState>
        ) : error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={8} />
        )
      ) : (
        <>
          <AgentHeader agent={data.agent} flash={flashing.has(data.agent.id)} onChange={refresh} />
          {data.agent.kind === 'claude-code' && !data.agent.parentId && (
            <Section title="Message this session">
              <SendMessage agent={data.agent} blockedSince={data.agent.effectiveState === 'waiting' ? blockedSince(data.agent) : null} messages={data.messages ?? []} onSent={refresh} />
            </Section>
          )}
          {data.agent.result && (
            <Section title="Finished work">
              <Suspense fallback={<TableSkeleton rows={3} />}>
                <WorkReport result={data.agent.result} />
              </Suspense>
            </Section>
          )}
          <TokensByModel agent={data.agent} subAgents={data.children} />
          {data.children.length > 0 && <SubAgents items={data.children} flashing={flashing} />}
          <Timeline agentId={data.agent.id} events={data.events} />
          <Section title="Details">
            <JsonBlock value={data.agent.details} label="Copy details" />
          </Section>
        </>
      )}
    </>
  );
}

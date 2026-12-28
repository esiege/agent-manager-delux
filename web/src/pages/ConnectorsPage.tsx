// The Connectors tab. It opens on the projects (ProjectSkills): each repo's own skills, how its
// sessions use them, and a push to write more. The All view lists every skill, plugin and MCP server the PCs' Claude Code sessions have, where
// they have it, and how much the sessions use it. agentctl sends each PC's setup at a session's
// start and counts the uses it reads in the transcripts (Skill calls, slash commands, MCP tool
// calls), so nothing needs setting up. Each one takes a verdict (keep, review, retire) and a note.

import {
  CONNECTOR_USE_RETENTION_DAYS,
  connectorKey,
  REQUESTS_KEY,
  type ConnectorItem,
  type ConnectorKind,
  type ConnectorNote,
  type ConnectorReviewStatus,
  type ConnectorScope,
  type ConnectorsResponse,
  type ConnectorUseDay,
} from '@agent-manager-delux/shared';
import {
  Badge,
  Button,
  Code,
  Group,
  Paper,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { IconChevronDown, IconChevronRight, IconPlus, IconPlug, IconPuzzle, IconSearch, IconServer2, IconSparkles } from '@tabler/icons-react';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { BeforeAfterTable, EffectBadge, EffectTable } from '../components/ConnectorEffect';
import { PageHeader } from '../components/PageHeader';
import { AddConnector, InstallsList } from '../components/AddConnector';
import { baselines, beforeAfter, effectOf, type Effect } from '../lib/connectorStats';
import { SkillSourceButton } from '../components/SkillSource';
import { SessionStarts, StartupWarnings } from '../components/SessionStarts';
import { ProjectSkills } from '../components/ProjectSkills';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { StackScroll } from '../components/StackScroll';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';
import { useUrlState } from '../lib/urlState';
import { usePolling } from '../lib/usePolling';

const PERIODS = ['7', '30', '90', '180'] as const;
const DEFAULT_PERIOD = '30';

const KIND_LABEL: Record<ConnectorKind, string> = {
  skill: 'Skill',
  plugin: 'Plugin',
  mcp: 'MCP server',
};
const KIND_ICON: Record<ConnectorKind, typeof IconSparkles> = {
  skill: IconSparkles,
  plugin: IconPuzzle,
  mcp: IconServer2,
};
const SCOPE_LABEL: Record<ConnectorScope | 'seen', string> = {
  user: 'This PC',
  project: 'Repo',
  local: 'PC + repo',
  plugin: 'Plugin',
  synced: 'Synced',
  builtin: 'Built in',
  'claude.ai': 'claude.ai',
  seen: 'Seen in use',
};
const SCOPE_HELP: Record<ConnectorScope | 'seen', string> = {
  user: "In the PC's own Claude Code setup (~/.claude, ~/.claude.json): every session there has it.",
  project: 'In the repo (.claude/skills, .claude/commands, .mcp.json): every session in the repo has it.',
  local: "In this PC's Claude Code settings for one repo.",
  plugin: 'A plugin brings it.',
  synced: "Synced from the organization's claude.ai account.",
  builtin: "Claude Code's own: no folder holds it, Claude Code counted it.",
  'claude.ai': 'A connector set up on claude.ai.',
  seen: "Sessions used it, but no PC's setup lists it: the app or the editor gives it to them (Chrome, artifacts).",
};
const STATUS: Record<ConnectorReviewStatus, { label: string; color: string }> = {
  keep: { label: 'Keep', color: 'green' },
  review: { label: 'Review', color: 'yellow' },
  retire: { label: 'Retire', color: 'red' },
};

interface Install {
  machine: string;
  project: string | null;
  item: ConnectorItem;
}

interface Row {
  key: string;
  kind: ConnectorKind;
  name: string;
  description: string | null;
  plugin: string | null;
  transport: string | null;
  scopes: (ConnectorScope | 'seen')[];
  installs: Install[];
  /** Uses in the period: its own, and for a plugin its skills' and servers'. */
  calls: number;
  sessions: Set<string>;
  byProject: Map<string, number>;
  byMachine: Map<string, number>;
  agents: Set<string>;
  loops: Set<string>;
  lastAt: string | null;
  /** Claude Code's own all-time count, summed over the PCs. */
  ccUses: number | null;
  ccLastAt: string | null;
  off: boolean;
  note: ConnectorNote | null;
  /** Its days of use, and what its requests came to against the others. */
  days: ConnectorUseDay[];
  effect: Effect;
  /** The day it was added (or, not known, first used), and its projects' requests since against before. */
  since: string | null;
  sinceGuessed: boolean;
  beforeAfter: Effect | null;
  hasSource: boolean;
}

const NONE = '(no project)';
const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

function buildRows(data: ConnectorsResponse): Row[] {
  const rows = new Map<string, Row>();
  const notes = new Map(data.notes.map((n) => [n.id, n]));
  const row = (kind: ConnectorKind, name: string): Row => {
    const key = connectorKey(kind, name);
    let r = rows.get(key);
    if (!r) {
      r = {
        key,
        kind,
        name,
        description: null,
        plugin: null,
        transport: null,
        scopes: [],
        installs: [],
        calls: 0,
        sessions: new Set(),
        byProject: new Map(),
        byMachine: new Map(),
        agents: new Set(),
        loops: new Set(),
        lastAt: null,
        ccUses: null,
        ccLastAt: null,
        off: false,
        note: notes.get(key) ?? null,
        days: [],
        effect: effectOf([], new Map()),
        since: null,
        sinceGuessed: false,
        beforeAfter: null,
        hasSource: false,
      };
      rows.set(key, r);
    }
    return r;
  };
  for (const inv of data.inventories) {
    for (const item of inv.items) {
      const r = row(item.kind, item.name);
      r.installs.push({ machine: inv.machine, project: inv.project, item });
      r.description ??= item.description;
      r.plugin ??= item.plugin;
      r.transport ??= item.transport;
      if (!r.scopes.includes(item.scope)) r.scopes.push(item.scope);
      if (item.uses !== null) r.ccUses = (r.ccUses ?? 0) + item.uses;
      if (item.addedAt && (!r.since || item.addedAt.slice(0, 10) < r.since)) r.since = item.addedAt.slice(0, 10);
      if (item.hasSource) r.hasSource = true;
      r.ccLastAt = later(r.ccLastAt, item.lastUsedAt);
    }
  }
  for (const r of rows.values()) r.off = r.installs.length > 0 && r.installs.every((i) => i.item.enabled === false);
  const count = (r: Row, d: ConnectorUseDay) => {
    r.days.push(d);
    r.calls += d.calls;
    for (const s of d.sessions) r.sessions.add(s);
    for (const a of d.agents) r.agents.add(a);
    for (const l of d.loops) r.loops.add(l);
    const p = d.project ?? NONE;
    r.byProject.set(p, (r.byProject.get(p) ?? 0) + d.calls);
    r.byMachine.set(d.machine, (r.byMachine.get(d.machine) ?? 0) + d.calls);
    r.lastAt = later(r.lastAt, d.lastAt);
  };
  const plugins = [...rows.values()].filter((r) => r.kind === 'plugin');
  for (const d of data.usage) {
    if (d.kind === 'all' || d.key === REQUESTS_KEY) continue;
    let r = rows.get(d.key);
    if (!r) {
      r = row(d.kind, d.name);
      r.scopes.push('seen');
      if (d.kind === 'skill' && d.name.includes(':')) r.plugin = d.name.split(':')[0]!;
    }
    count(r, d);
    // A plugin counts what it brings.
    const own = r.plugin;
    if (own) for (const p of plugins) if (p.name.toLowerCase() === own.toLowerCase()) count(p, d);
  }
  const base = baselines(data.usage);
  for (const r of rows.values()) {
    r.effect = effectOf(r.days, base);
    if (r.kind === 'plugin') continue;
    if (!r.since && r.days.length) {
      r.since = r.days.reduce((a, d) => (d.day < a ? d.day : a), r.days[0]!.day);
      r.sinceGuessed = true;
    }
    // Its projects: the repos that have it, else where it was used; one every session has counts everywhere.
    const own = r.installs.filter((i) => i.project).map((i) => i.project!);
    const everywhere = r.installs.some((i) => !i.project);
    const projects =
      own.length && !everywhere ? new Set(own) : r.byProject.size && !everywhere ? new Set([...r.byProject.keys()].map((p) => (p === NONE ? '' : p))) : null;
    if (r.since) r.beforeAfter = beforeAfter(base, projects, r.since);
  }
  return [...rows.values()];
}

function Scopes({ row }: { row: Row }) {
  return (
    <Group gap={4} wrap="wrap">
      {row.scopes.map((s) => (
        <Tooltip key={s} label={SCOPE_HELP[s]} multiline maw={300} openDelay={300}>
          <Badge size="xs" variant={s === 'seen' ? 'outline' : 'light'} color={s === 'builtin' ? 'gray' : s === 'seen' ? 'grape' : 'blue'}>
            {SCOPE_LABEL[s]}
          </Badge>
        </Tooltip>
      ))}
      {row.transport && (
        <Badge size="xs" variant="default">
          {row.transport}
        </Badge>
      )}
      {row.off && (
        <Badge size="xs" color="gray" variant="filled">
          Off
        </Badge>
      )}
    </Group>
  );
}

function Where({ row }: { row: Row }) {
  if (!row.installs.length)
    return (
      <Text size="sm" c="dimmed">
        –
      </Text>
    );
  const pcs = new Set(row.installs.map((i) => i.machine));
  const repos = [...new Set(row.installs.map((i) => i.project).filter((p): p is string => p !== null))];
  return (
    <Stack gap={0}>
      <Text size="sm">
        {pcs.size} PC{pcs.size === 1 ? '' : 's'}
      </Text>
      {repos.length > 0 && (
        <Text size="xs" c="dimmed" lineClamp={1}>
          {repos.join(', ')}
        </Text>
      )}
    </Stack>
  );
}

function Review({ row, onSaved }: { row: Row; onSaved: (note: ConnectorNote) => void }) {
  const [status, setStatus] = useState<string>(row.note?.status ?? 'none');
  const [note, setNote] = useState(row.note?.note ?? '');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setStatus(row.note?.status ?? 'none');
    setNote(row.note?.note ?? '');
  }, [row.note]);
  const changed = status !== (row.note?.status ?? 'none') || note !== (row.note?.note ?? '');
  async function save() {
    setSaving(true);
    try {
      const res = await api.setConnectorNote(row.key, status === 'none' ? null : (status as ConnectorReviewStatus), note);
      onSaved(res.note);
    } catch (e) {
      notifyError(e, "The review wasn't saved");
    } finally {
      setSaving(false);
    }
  }
  return (
    <Stack gap={6}>
      <Text size="sm" fw={600}>
        Your review
      </Text>
      <SegmentedControl
        size="xs"
        value={status}
        onChange={setStatus}
        data={[
          { value: 'none', label: 'Not reviewed' },
          { value: 'keep', label: 'Keep' },
          { value: 'review', label: 'Review' },
          { value: 'retire', label: 'Retire' },
        ]}
      />
      <Textarea
        size="xs"
        autosize
        minRows={2}
        maxRows={6}
        placeholder="Why it's here, what to check, who asked for it"
        value={note}
        onChange={(e) => setNote(e.currentTarget.value)}
      />
      <Group gap="xs">
        <Button size="xs" onClick={save} loading={saving} disabled={!changed}>
          Save
        </Button>
        {row.note && (
          <Text size="xs" c="dimmed">
            Saved <RelativeTime iso={row.note.updatedAt} span size="xs" />
          </Text>
        )}
      </Group>
    </Stack>
  );
}

function top(map: Map<string, number>, n = 8): [string, number][] {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

function Details({ row, onSaved }: { row: Row; onSaved: (note: ConnectorNote) => void }) {
  return (
    <SimpleGrid cols={{ base: 1, md: 3 }} spacing="lg" py="xs">
      <Stack gap="xs">
        {row.description && <Text size="sm">{row.description}</Text>}
        <Text size="xs" c="dimmed">
          Sessions call it <Code>{row.name}</Code>
          {row.plugin && row.kind !== 'plugin' ? ` · from the ${row.plugin} plugin` : ''}
        </Text>
        {row.kind === 'skill' && !row.scopes.every((sc) => sc === 'builtin' || sc === 'seen') && (
          <div>
            <SkillSourceButton skillKey={row.key} name={row.name} project={row.installs.find((i) => i.project)?.project ?? null} />
          </div>
        )}
        {row.installs.length > 0 && (
          <div>
            <Text size="sm" fw={600}>
              Where it is
            </Text>
            <Table fz="xs" verticalSpacing={2} withRowBorders={false}>
              <Table.Tbody>
                {row.installs.map((i) => (
                  <Table.Tr key={`${i.machine}|${i.project ?? ''}`}>
                    <Table.Td>{i.machine}</Table.Td>
                    <Table.Td c="dimmed">{i.project ?? 'every session'}</Table.Td>
                    <Table.Td>{SCOPE_LABEL[i.item.scope]}</Table.Td>
                    <Table.Td>{i.item.version ?? ''}</Table.Td>
                    <Table.Td>{i.item.enabled === false ? 'off' : ''}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </div>
        )}
        {row.ccUses !== null && (
          <Text size="xs" c="dimmed">
            Claude Code counted {row.ccUses} use{row.ccUses === 1 ? '' : 's'} in all on these PCs
            {row.ccLastAt ? (
              <>
                , the latest <RelativeTime iso={row.ccLastAt} span size="xs" />
              </>
            ) : null}
            .
          </Text>
        )}
      </Stack>
      <Stack gap="xs">
        <Text size="sm" fw={600}>
          Uses in this period
        </Text>
        {row.calls === 0 ? (
          <Text size="sm" c="dimmed">
            None. {row.kind === 'plugin' ? 'Neither it nor anything it brings was used.' : 'No session called it.'}
          </Text>
        ) : (
          <>
            <Text size="sm">
              {row.calls} call{row.calls === 1 ? '' : 's'} in {row.sessions.size} session{row.sessions.size === 1 ? '' : 's'}
            </Text>
            <Text size="xs" c="dimmed">
              By project:{' '}
              {top(row.byProject)
                .map(([p, n]) => `${p} ${n}`)
                .join(' · ')}
            </Text>
            <Text size="xs" c="dimmed">
              By PC:{' '}
              {top(row.byMachine)
                .map(([p, n]) => `${p} ${n}`)
                .join(' · ')}
            </Text>
            {row.loops.size > 0 && (
              <Text size="xs" c="dimmed">
                Loops: {[...row.loops].join(', ')}
              </Text>
            )}
            <Text size="xs" c="dimmed" lineClamp={3}>
              Sessions: {[...row.agents].slice(0, 12).join(', ')}
              {row.agents.size > 12 ? ` and ${row.agents.size - 12} more` : ''}
            </Text>
          </>
        )}
      </Stack>
      <Stack gap="xs">
        <Text size="sm" fw={600}>
          Worth it?
        </Text>
        <EffectTable effect={row.effect} />
        {row.beforeAfter && row.since && <BeforeAfterTable effect={row.beforeAfter} since={row.since} guessed={row.sinceGuessed} />}
        <Review row={row} onSaved={onSaved} />
      </Stack>
    </SimpleGrid>
  );
}

function SummaryCard({ kind, rows }: { kind: ConnectorKind; rows: Row[] }) {
  const mine = rows.filter((r) => r.kind === kind);
  const used = mine.filter((r) => r.calls > 0).length;
  const Icon = KIND_ICON[kind];
  return (
    <Paper withBorder radius="md" p="sm">
      <Group gap="xs" wrap="nowrap">
        <Icon size={18} aria-hidden />
        <Text fw={600}>{KIND_LABEL[kind]}s</Text>
      </Group>
      <Text size="xl" fw={700}>
        {mine.length}
      </Text>
      <Text size="xs" c="dimmed">
        {used} used in this period · {mine.length - used} not
      </Text>
    </Paper>
  );
}

export function ConnectorsPage() {
  const { params, update } = useUrlState();
  const period = (PERIODS as readonly string[]).includes(params.get('days') ?? '') ? params.get('days')! : DEFAULT_PERIOD;
  const days = Math.min(CONNECTOR_USE_RETENTION_DAYS, Number(period));
  const kind = (['skill', 'plugin', 'mcp'] as const).find((k) => k === params.get('kind')) ?? null;
  const project = params.get('project');
  const search = params.get('q') ?? '';
  const showBuiltIn = params.get('builtin') === '1';
  const unusedOnly = params.get('unused') === '1';
  const view = params.get('view') === 'all' ? 'all' : params.get('view') === 'start' ? 'start' : 'projects';
  const [open, setOpen] = useState<string | null>(null);
  const [saved, setSaved] = useState<Record<string, ConnectorNote>>({});
  const [adding, setAdding] = useState(false);
  const { data, error, updatedAt, refresh } = usePolling<ConnectorsResponse>(`connectors:${days}`, (signal) => api.connectors(days, signal), {
    intervalMs: 60_000,
  });

  const all = useMemo(() => {
    if (!data) return [];
    const notes = [...data.notes.filter((n) => !saved[n.id]), ...Object.values(saved)];
    return buildRows({ ...data, notes });
  }, [data, saved]);
  const projects = useMemo(() => {
    const set = new Set<string>();
    for (const inv of data?.inventories ?? []) if (inv.project) set.add(inv.project);
    for (const d of data?.usage ?? []) if (d.project) set.add(d.project);
    for (const r of all) {
      for (const i of r.installs) if (i.project) set.add(i.project);
      for (const p of r.byProject.keys()) if (p !== NONE) set.add(p);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [all, data]);
  const machines = useMemo(() => [...new Set((data?.inventories ?? []).map((i) => i.machine))].sort(), [data]);
  const scoped = all.filter((r) => {
    // Claude Code's own plugins (tips, title, promos) and skills nobody used are noise until asked for.
    if (!showBuiltIn && r.scopes.every((s) => s === 'builtin') && r.calls === 0) return false;
    if (project && !r.installs.some((i) => i.project === project || i.project === null) && !r.byProject.has(project)) return false;
    return true;
  });
  const q = search.trim().toLowerCase();
  const rows = scoped
    .filter(
      (r) =>
        (!kind || r.kind === kind) &&
        (!unusedOnly || r.calls === 0) &&
        (!q || r.name.toLowerCase().includes(q) || (r.description ?? '').toLowerCase().includes(q)),
    )
    .sort((a, b) => b.calls - a.calls || (b.ccUses ?? 0) - (a.ccUses ?? 0) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));

  return (
    <>
      <PageHeader title="Connectors">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        <Button leftSection={<IconPlus size={14} />} onClick={() => setAdding(true)}>
          Add
        </Button>
        <SegmentedControl
          aria-label="View"
          data={[
            { value: 'projects', label: 'Projects' },
            { value: 'all', label: 'All connectors' },
            { value: 'start', label: 'Session starts' },
          ]}
          value={view}
          onChange={(v) => update({ view: v === 'projects' ? null : v })}
        />
        {view === 'all' && (
          <SegmentedControl
            aria-label="Kind"
            data={[
              { value: 'all', label: 'All' },
              { value: 'skill', label: 'Skills' },
              { value: 'plugin', label: 'Plugins' },
              { value: 'mcp', label: 'MCP servers' },
            ]}
            value={kind ?? 'all'}
            onChange={(v) => update({ kind: v === 'all' ? null : v })}
          />
        )}
        <Select
          aria-label="Project"
          placeholder="All projects"
          data={projects}
          value={project}
          onChange={(v) => update({ project: v })}
          clearable
          searchable
          w={180}
        />
        {view !== 'start' && (
          <SegmentedControl
            aria-label="Period"
            data={PERIODS.map((p) => ({ value: p, label: `${p} d` }))}
            value={period}
            onChange={(v) => update({ days: v === DEFAULT_PERIOD ? null : v })}
          />
        )}
      </PageHeader>
      <AddConnector opened={adding} onClose={() => setAdding(false)} project={project} projects={projects} machines={machines} onAdded={refresh} />
      {data && <StartupWarnings data={data} project={project} />}
      {data && <InstallsList installs={data.installs ?? []} onChanged={refresh} />}
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={10} />
        )
      ) : view === 'start' ? (
        <SessionStarts data={data} project={project} />
      ) : view === 'projects' ? (
        <ProjectSkills data={data} project={project} onPick={(p) => update({ project: p })} onShowAll={() => update({ view: 'all' })} />
      ) : all.length === 0 ? (
        <EmptyState title="No connectors yet">
          Each PC sends its Claude Code skills, plugins and MCP servers when a session starts there (once its agentctl has updated itself); uses are counted
          from the sessions' requests. Run <Code>agentctl connectors scan</Code> on a PC to send its now.
        </EmptyState>
      ) : (
        <>
          <SimpleGrid cols={{ base: 1, xs: 3 }} spacing="sm" mb="md">
            <SummaryCard kind="skill" rows={scoped} />
            <SummaryCard kind="plugin" rows={scoped} />
            <SummaryCard kind="mcp" rows={scoped} />
          </SimpleGrid>
          <Group gap="md" mb="sm" wrap="wrap">
            <TextInput
              aria-label="Search"
              placeholder="Search names and descriptions"
              leftSection={<IconSearch size={14} />}
              value={search}
              onChange={(e) => update({ q: e.currentTarget.value || null })}
              w={280}
            />
            <Switch label="Unused in this period" checked={unusedOnly} onChange={(e) => update({ unused: e.currentTarget.checked ? '1' : null })} />
            <Switch label="Claude Code's own" checked={showBuiltIn} onChange={(e) => update({ builtin: e.currentTarget.checked ? '1' : null })} />
          </Group>
          {rows.length === 0 ? (
            <EmptyState title="Nothing here">No connector matches these filters.</EmptyState>
          ) : (
            <Paper withBorder radius="md">
              <StackScroll minWidth={860}>
                <Table highlightOnHover verticalSpacing="xs" fz="sm" aria-label="Connectors">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th w={28} />
                      <Table.Th>Name</Table.Th>
                      <Table.Th>Kind</Table.Th>
                      <Table.Th>Where</Table.Th>
                      <Table.Th>Uses</Table.Th>
                      <Table.Th>Last used</Table.Th>
                      <Table.Th>Worth it?</Table.Th>
                      <Table.Th>Review</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.map((r) => {
                      const expanded = open === r.key;
                      const Icon = KIND_ICON[r.kind];
                      const last = r.lastAt ?? r.ccLastAt;
                      return (
                        <Fragment key={r.key}>
                          <Table.Tr style={{ cursor: 'pointer' }} onClick={() => setOpen(expanded ? null : r.key)} aria-expanded={expanded}>
                            <Table.Td>{expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</Table.Td>
                            <Table.Td maw={420}>
                              <Group gap={6} wrap="nowrap">
                                <Icon size={16} aria-hidden style={{ flexShrink: 0 }} />
                                <Text size="sm" fw={600} truncate="end">
                                  {r.name}
                                </Text>
                              </Group>
                              {r.description && (
                                <Text size="xs" c="dimmed" lineClamp={1}>
                                  {r.description}
                                </Text>
                              )}
                            </Table.Td>
                            <Table.Td>
                              <Stack gap={2}>
                                <Text size="xs">{KIND_LABEL[r.kind]}</Text>
                                <Scopes row={r} />
                              </Stack>
                            </Table.Td>
                            <Table.Td>
                              <Where row={r} />
                            </Table.Td>
                            <Table.Td style={{ whiteSpace: 'nowrap' }}>
                              {r.calls ? (
                                <Stack gap={0}>
                                  <Text size="sm" fw={600}>
                                    {r.calls}
                                  </Text>
                                  <Text size="xs" c="dimmed">
                                    {r.sessions.size} session
                                    {r.sessions.size === 1 ? '' : 's'}
                                  </Text>
                                </Stack>
                              ) : (
                                <Badge size="sm" variant="light" color="gray">
                                  Unused
                                </Badge>
                              )}
                            </Table.Td>
                            <Table.Td style={{ whiteSpace: 'nowrap' }}>
                              {last ? (
                                <RelativeTime iso={last} />
                              ) : (
                                <Text size="sm" c="dimmed">
                                  Never seen
                                </Text>
                              )}
                            </Table.Td>
                            <Table.Td>
                              {r.kind === 'plugin' ? (
                                <Text size="xs" c="dimmed">
                                  See its skills
                                </Text>
                              ) : (
                                <EffectBadge effect={r.effect} />
                              )}
                            </Table.Td>
                            <Table.Td>
                              {r.note?.status ? (
                                <Tooltip label={r.note.note || STATUS[r.note.status].label} multiline maw={320} disabled={!r.note.note}>
                                  <Badge variant="light" color={STATUS[r.note.status].color}>
                                    {STATUS[r.note.status].label}
                                  </Badge>
                                </Tooltip>
                              ) : (
                                <Text size="xs" c="dimmed">
                                  –
                                </Text>
                              )}
                            </Table.Td>
                          </Table.Tr>
                          {expanded && (
                            <Table.Tr>
                              <Table.Td />
                              <Table.Td colSpan={7}>
                                <Details row={r} onSaved={(note) => setSaved((s) => ({ ...s, [note.id]: note }))} />
                              </Table.Td>
                            </Table.Tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </Table.Tbody>
                </Table>
              </StackScroll>
            </Paper>
          )}
          <Text size="xs" c="dimmed" mt="sm">
            <IconPlug size={12} style={{ verticalAlign: 'middle' }} /> Uses are Skill calls, slash commands and MCP tool calls in agents' requests. Each PC
            sends what its Claude Code has when a session starts (agentctl connectors scan sends it now): names, descriptions, kinds and a skill's own text,
            never a server's command or address.
          </Text>
        </>
      )}
    </>
  );
}

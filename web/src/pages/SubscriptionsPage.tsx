// The Claude subscriptions the owner's loops run on (shared/src/subscriptions.ts): the accounts in
// failover order with what each PC last saw of their limits, each loop's home account, and how to
// add one. Loop assignment lives here only, not on the Loops tab. The manager never sees a token:
// each PC reads it from a Windows user variable when it opens a loop's session.

import {
  MAIN_SUBSCRIPTION,
  MAX_SUBSCRIPTIONS,
  fullUntil,
  homeSubscription,
  pickSubscription,
  subscriptionIdFor,
  subscriptionVar,
  type LoopView,
  type Subscription,
  type SubscriptionsInput,
  type SubscriptionsRecord,
  type SubscriptionUsage,
  type SubscriptionWindow,
} from '@agent-manager-delux/shared';
import { ActionIcon, Anchor, Badge, Button, Code, Group, List, Paper, Progress, Select, Stack, Switch, Table, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { IconArrowDown, IconArrowUp, IconPlus, IconTrash } from '@tabler/icons-react';
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CopyField } from '../components/Copy';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime } from '../components/Time';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';
import { usePolling } from '../lib/usePolling';

const loadSubscriptions = (signal: AbortSignal) => api.subscriptions(signal);
const loadLoops = (signal: AbortSignal) => api.loops(signal);
const SWITCH_AT = [80, 90, 95, 100];

/** "Fri 14:00": when a window resets, in the browser's time. */
const resetsAt = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });

function Section({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md" mb="lg">
      <Title order={2} size="h4" mb={4}>
        {title}
      </Title>
      {intro && (
        <Text size="sm" c="dimmed" mb="sm">
          {intro}
        </Text>
      )}
      {children}
    </Paper>
  );
}

/** One limit window: how much is used, and when it resets. */
function Gauge({ label, window, switchAt, now }: { label: string; window: SubscriptionWindow | null | undefined; switchAt: number; now: number }) {
  if (!window || Date.parse(window.resetsAt) <= now) {
    return (
      <Text size="xs" c="dimmed">
        {label}: {window ? 'reset since' : '—'}
      </Text>
    );
  }
  const pct = Math.round(window.usedPercent);
  const color = pct >= switchAt ? 'red' : pct >= switchAt - 20 ? 'yellow' : 'teal';
  return (
    <Tooltip label={`${pct}% of the ${label === '5h' ? '5-hour' : 'weekly'} limit used; it resets ${resetsAt(window.resetsAt)}`}>
      <Stack gap={2} miw={110}>
        <Group justify="space-between" gap={4} wrap="nowrap">
          <Text size="xs">
            {label} {pct}%
          </Text>
          <Text size="xs" c="dimmed">
            {resetsAt(window.resetsAt)}
          </Text>
        </Group>
        <Progress value={Math.min(100, pct)} color={color} size="sm" />
      </Stack>
    </Tooltip>
  );
}

/** Where a loop's session is, or is going. */
function RunningOn({ loop, names, home, next }: { loop: LoopView; names: Record<string, string>; home: string; next: string }) {
  const name = (id: string) => names[id] ?? id;
  const r = loop.resume;
  if (r?.restart && r.status === null && r.subscription) {
    return (
      <Text size="xs" c="blue">
        Moving to {name(r.subscription)}
        {r.force ? ' now: its account is at its limit' : ' at a quiet moment between runs'}
      </Text>
    );
  }
  if (r?.status === 'failed' && r.subscription) {
    return (
      <Text size="xs" c="red">
        Couldn&apos;t move it to {name(r.subscription)}: {r.reason}
      </Text>
    );
  }
  if (loop.agentState === null || loop.agentState === 'stopped') {
    return (
      <Text size="xs" c="dimmed">
        Session closed: resumes on {name(next)}
      </Text>
    );
  }
  const now = loop.subscriptionNow?.id ?? MAIN_SUBSCRIPTION;
  return (
    <Group gap={6} wrap="nowrap">
      <Badge variant="light" tt="none" color={now === home ? 'gray' : 'orange'}>
        {name(now)}
      </Badge>
      {loop.subscriptionNow?.auto && now !== home && (
        <Text size="xs" c="dimmed">
          failover, since <RelativeTime iso={loop.subscriptionNow.at} size="xs" c="dimmed" />
        </Text>
      )}
    </Group>
  );
}

export function SubscriptionsPage() {
  const subs = usePolling('subscriptions', loadSubscriptions, { intervalMs: 60_000 });
  const loopsPoll = usePolling('subscriptions-loops', loadLoops, { intervalMs: 60_000 });
  const [saving, setSaving] = useState(false);
  const [newName, setNewName] = useState('');
  const settings = subs.data?.settings;
  const now = subs.data ? Date.parse(subs.data.now) : Date.now();
  const usage = useMemo(() => new Map((subs.data?.usage ?? []).map((u) => [u.subscription, u])), [subs.data]);
  const names = useMemo(() => Object.fromEntries((settings?.subscriptions ?? []).map((s) => [s.id, s.name])), [settings]);
  const loops = useMemo(
    () =>
      (loopsPoll.data?.loops ?? [])
        .filter((l) => l.kind === 'claude-code')
        .sort((a, b) => (a.project ?? '').localeCompare(b.project ?? '') || (a.title ?? a.name).localeCompare(b.title ?? b.name)),
    [loopsPoll.data],
  );

  const save = async (next: Partial<SubscriptionsInput>) => {
    if (!settings) return;
    setSaving(true);
    try {
      await api.saveSubscriptions({ subscriptions: settings.subscriptions, failover: settings.failover, switchAt: settings.switchAt, ...next });
      subs.refresh();
    } catch (e) {
      notifyError(e, "Couldn't save the subscriptions");
    } finally {
      setSaving(false);
    }
  };

  const setHome = async (loop: LoopView, id: string) => {
    try {
      await api.updateLoop(loop.id, { subscription: id === MAIN_SUBSCRIPTION ? null : id });
      loopsPoll.refresh();
    } catch (e) {
      notifyError(e, "Couldn't change its account");
    }
  };

  if (!settings) {
    return (
      <>
        <PageHeader title="Subscriptions" />
        {subs.error ? <LoadError message={subs.error.message} onRetry={subs.refresh} /> : <TableSkeleton rows={6} />}
      </>
    );
  }

  const list = settings.subscriptions;
  const move = (i: number, by: number) => {
    const next = [...list];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item!);
    void save({ subscriptions: next });
  };
  const rename = (s: Subscription, name: string) => {
    const trimmed = name.replace(/\s+/g, ' ').trim();
    if (trimmed && trimmed !== s.name) void save({ subscriptions: list.map((x) => (x.id === s.id ? { ...x, name: trimmed } : x)) });
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    const name = newName.replace(/\s+/g, ' ').trim();
    if (!name) return;
    void save({ subscriptions: [...list, { id: subscriptionIdFor(name, list.map((s) => s.id)), name }] }).then(() => setNewName(''));
  };
  const homeCount = (id: string) => loops.filter((l) => homeSubscription(l.subscription, settings) === id).length;

  return (
    <>
      <PageHeader title="Subscriptions" />

      <Section
        title="Accounts"
        intro="Each loop runs on one of these. Main is the account each PC is signed in to. With failover on, a loop whose account is full moves to the first one below it with room, and back once its own has room again. Each move restarts its session, which re-reads its conversation once."
      >
        <Group gap="lg" mb="md">
          <Switch label="Failover" checked={settings.failover} disabled={saving} onChange={(e) => void save({ failover: e.currentTarget.checked })} />
          <Select
            label="Counts as full at"
            size="xs"
            w={150}
            allowDeselect={false}
            disabled={saving}
            data={[...new Set([...SWITCH_AT, settings.switchAt])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n}% of a limit` }))}
            value={String(settings.switchAt)}
            onChange={(v) => v && void save({ switchAt: Number(v) })}
          />
        </Group>
        <Table.ScrollContainer minWidth={720}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Account</Table.Th>
                <Table.Th>Token on each PC</Table.Th>
                <Table.Th>Use</Table.Th>
                <Table.Th>Loops at home</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {list.map((s, i) => (
                <AccountRow
                  key={s.id}
                  sub={s}
                  usage={usage.get(s.id)}
                  settings={settings}
                  now={now}
                  loops={homeCount(s.id)}
                  saving={saving}
                  first={i === 0}
                  last={i === list.length - 1}
                  onRename={(name) => rename(s, name)}
                  onMove={(by) => move(i, by)}
                  onRemove={() => void save({ subscriptions: list.filter((x) => x.id !== s.id) })}
                />
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {list.length < MAX_SUBSCRIPTIONS && (
          <Group component="form" onSubmit={add} gap="sm" mt="sm" align="flex-end">
            <TextInput label="Add an account" placeholder="Second Ultra" size="xs" w={240} maxLength={40} value={newName} onChange={(e) => setNewName(e.currentTarget.value)} />
            <Button type="submit" size="xs" leftSection={<IconPlus size={14} />} disabled={!newName.trim()} loading={saving}>
              Add
            </Button>
          </Group>
        )}
      </Section>

      <Section
        title="Loops"
        intro="Pick each loop's home account. The manager moves its session there at a quiet moment between runs, on PCs with messages on. Failover may run it elsewhere for a while."
      >
        {list.length < 2 ? (
          <Text size="sm" c="dimmed">
            Every loop runs on Main. Add an account above to give loops another home.
          </Text>
        ) : !loopsPoll.data ? (
          loopsPoll.error ? (
            <LoadError message={loopsPoll.error.message} onRetry={loopsPoll.refresh} />
          ) : (
            <TableSkeleton rows={4} />
          )
        ) : loops.length === 0 ? (
          <EmptyState title="No loops yet">
            Loops show here once they run. See the <Anchor component={Link} to="/loops">Loops tab</Anchor>.
          </EmptyState>
        ) : (
          <Table.ScrollContainer minWidth={640}>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Loop</Table.Th>
                  <Table.Th>PC</Table.Th>
                  <Table.Th>Home</Table.Th>
                  <Table.Th>Running on</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {loops.map((loop) => {
                  const home = homeSubscription(loop.subscription, settings);
                  const next = settings.failover ? (pickSubscription(home, settings, subs.data?.usage ?? [], new Date(now)) ?? home) : home;
                  return (
                    <Table.Tr key={loop.id}>
                      <Table.Td>
                        <Text size="sm">{loop.title ?? loop.name}</Text>
                        <Text size="xs" c="dimmed">
                          {loop.project ?? 'No project'}
                          {loop.paused ? ' · paused' : ''}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <Text size="sm">{loop.machine}</Text>
                      </Table.Td>
                      <Table.Td>
                        <Select
                          size="xs"
                          w={170}
                          allowDeselect={false}
                          aria-label={`Home account of ${loop.title ?? loop.name}`}
                          data={list.map((s) => ({ value: s.id, label: s.name }))}
                          value={home}
                          onChange={(v) => v && v !== home && void setHome(loop, v)}
                        />
                      </Table.Td>
                      <Table.Td>
                        <RunningOn loop={loop} names={names} home={home} next={next} />
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Section>

      <Section title="Adding an account">
        <List type="ordered" size="sm" spacing="xs">
          <List.Item>
            Add it above, then in a terminal run <Code>claude setup-token</Code>. Sign in with that account in the browser it opens. It prints a token that lasts a year.
          </List.Item>
          <List.Item>
            On each PC that runs loops, save the token in the user variable its row shows, in PowerShell or a command prompt: <Code>setx CLAUDE_SUB_… &quot;&lt;token&gt;&quot;</Code>. Paste it nowhere else: the manager never sees it, and each PC reads it when it opens a loop&apos;s session there.
          </List.Item>
          <List.Item>Pick it as a loop&apos;s home above, or leave it to failover.</List.Item>
        </List>
        <Text size="xs" c="dimmed" mt="sm">
          The manager opens sessions only on PCs with messages on (<Code>agentctl install --allow-messages</Code>). The use numbers come from agentctl&apos;s status line, which it adds unless you have your own status line; without it, an account counts as full only once a request stops at its limit. A PC without the token fails the move and says so here.
        </Text>
      </Section>
    </>
  );
}

function AccountRow({
  sub,
  usage,
  settings,
  now,
  loops,
  saving,
  first,
  last,
  onRename,
  onMove,
  onRemove,
}: {
  sub: Subscription;
  usage: SubscriptionUsage | undefined;
  settings: SubscriptionsRecord;
  now: number;
  loops: number;
  saving: boolean;
  first: boolean;
  last: boolean;
  onRename: (name: string) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
}) {
  const [name, setName] = useState(sub.name);
  const variable = subscriptionVar(sub.id);
  const full = fullUntil(usage, settings.switchAt, new Date(now));
  return (
    <Table.Tr>
      <Table.Td>
        <TextInput
          size="xs"
          w={180}
          maxLength={40}
          aria-label="Account name"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          onBlur={() => (name.trim() ? onRename(name) : setName(sub.name))}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        {full && (
          <Badge color="red" variant="light" tt="none" mt={4}>
            Full until {resetsAt(full)}
          </Badge>
        )}
      </Table.Td>
      <Table.Td maw={260}>
        {variable ? (
          <CopyField value={variable} label="Copy the variable's name" />
        ) : (
          <Text size="xs" c="dimmed">
            None: each PC&apos;s own sign-in
          </Text>
        )}
      </Table.Td>
      <Table.Td>
        {usage ? (
          <Stack gap={6}>
            <Gauge label="5h" window={usage.fiveHour} switchAt={settings.switchAt} now={now} />
            <Gauge label="week" window={usage.sevenDay} switchAt={settings.switchAt} now={now} />
            <Text size="xs" c="dimmed">
              Seen <RelativeTime iso={usage.at} size="xs" c="dimmed" /> on {usage.machine}
            </Text>
          </Stack>
        ) : (
          <Text size="xs" c="dimmed">
            Not seen yet
          </Text>
        )}
      </Table.Td>
      <Table.Td>
        <Text size="sm">{loops}</Text>
      </Table.Td>
      <Table.Td>
        <Group gap={2} wrap="nowrap" justify="flex-end">
          <ActionIcon variant="subtle" color="gray" disabled={first || saving} onClick={() => onMove(-1)} aria-label="Earlier in the failover order">
            <IconArrowUp size={16} />
          </ActionIcon>
          <ActionIcon variant="subtle" color="gray" disabled={last || saving} onClick={() => onMove(1)} aria-label="Later in the failover order">
            <IconArrowDown size={16} />
          </ActionIcon>
          {sub.id !== MAIN_SUBSCRIPTION && (
            <Tooltip label={loops ? `Its ${loops} loop${loops === 1 ? '' : 's'} go back to main` : 'Remove it'}>
              <ActionIcon variant="subtle" color="red" disabled={saving} onClick={onRemove} aria-label={`Remove ${sub.name}`}>
                <IconTrash size={16} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </Table.Td>
    </Table.Tr>
  );
}

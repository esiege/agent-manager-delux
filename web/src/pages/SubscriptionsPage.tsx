// The Claude subscriptions the owner's loops run on (shared/src/subscriptions.ts). With automatic
// on, the manager runs every loop on the best plan now (rankSubscriptions: under its cap, its weekly
// limit resetting soonest) and moves them as use changes: nothing to assign. Each account shows
// which PCs it's ready on (its token saved there) with Sign in to set up one more, its use as the
// status line saw it, and its cap. The manager never sees a token. An account can also be an API
// key: loops never run on it, but loop and task reviews can (the tick box).

import {
  MAIN_SUBSCRIPTION,
  MAX_SUBSCRIPTIONS,
  canSignIn,
  pickSubscription,
  rankSubscriptions,
  reviewsKey,
  setUpOn,
  subscriptionIdFor,
  subscriptionVar,
  type LoopView,
  type PingRequest,
  type SubscriptionPriority,
  type RankedSubscription,
  type SignInMachine,
  type SignInRequest,
  type Subscription,
  type SubscriptionsInput,
  type SubscriptionUsage,
  type SubscriptionWindow,
} from '@agent-manager-delux/shared';
import { ActionIcon, Anchor, Autocomplete, Badge, Button, Checkbox, Code, Group, List, Paper, Progress, SegmentedControl, Select, Stack, Switch, Table, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { IconAlertCircle, IconCircleCheck, IconCircleDashed, IconLoader2, IconPlus, IconRefresh, IconTrash } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CopyIcon } from '../components/Copy';
import { LoopTag } from '../components/LoopTag';
import { PageHeader } from '../components/PageHeader';
import { SortedRows, SortTh } from '../components/SortTh';
import { SubscriptionHours } from '../components/SubscriptionHours';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime } from '../components/Time';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';
import { usePolling } from '../lib/usePolling';

const loadSubscriptions = (signal: AbortSignal) => api.subscriptions(signal);
const loadLoops = (signal: AbortSignal) => api.loops(signal);
const CAPS = [50, 75, 80, 90, 95, 99, 100];

/** A plan's cap: pick a preset or type any whole percent from 50 to 100; Enter or leaving the field saves it. */
function CapInput({ cap, disabled, label, onCap }: { cap: number; disabled: boolean; label: string; onCap: (cap: number) => void }) {
  const [text, setText] = useState(`${cap}%`);
  const [open, setOpen] = useState(false);
  const sent = useRef(cap);
  useEffect(() => {
    sent.current = cap;
    setText(`${cap}%`);
  }, [cap]);
  const commit = (raw: string) => {
    const n = Number(raw.replace('%', '').trim());
    if (raw.trim() !== '' && Number.isInteger(n) && n >= 50 && n <= 100) {
      setText(`${n}%`);
      if (n !== sent.current) {
        sent.current = n;
        onCap(n);
      }
    } else setText(`${sent.current}%`);
  };
  return (
    <Autocomplete
      size="xs"
      w={90}
      disabled={disabled}
      aria-label={label}
      title="Pick one or type a whole percent from 50 to 100"
      data={CAPS.map((n) => `${n}%`)}
      filter={({ options }) => options}
      dropdownOpened={open}
      onDropdownOpen={() => setOpen(true)}
      onDropdownClose={() => setOpen(false)}
      value={text}
      onChange={setText}
      onOptionSubmit={(v) => {
        setOpen(false);
        commit(v);
      }}
      onBlur={(e) => commit(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit(e.currentTarget.value);
          setOpen(false);
        }
        if (e.key === 'Escape') setText(`${sent.current}%`);
      }}
    />
  );
}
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
function Gauge({ label, window, cap, now }: { label: string; window: SubscriptionWindow | null | undefined; cap: number; now: number }) {
  if (!window || Date.parse(window.resetsAt) <= now) {
    return (
      <Text size="xs" c="dimmed">
        {label}: {window ? 'reset since' : '—'}
      </Text>
    );
  }
  const pct = Math.round(window.usedPercent);
  const color = pct >= cap ? 'red' : pct >= cap - 15 ? 'yellow' : 'teal';
  return (
    <Tooltip label={`${pct}% of the ${label === '5h' ? '5-hour' : 'weekly'} limit used; it resets ${resetsAt(window.resetsAt)}. Loops leave at ${cap}%.`}>
      <Stack gap={2} miw={130}>
        <Group justify="space-between" gap={4} wrap="nowrap">
          <Text size="xs">
            {label} {pct}%
          </Text>
          <Text size="xs" c="dimmed">
            resets {resetsAt(window.resetsAt)}
          </Text>
        </Group>
        <Progress value={Math.min(100, pct)} color={color} size="sm" />
      </Stack>
    </Tooltip>
  );
}

/** Where a loop's session is, and where it's going. */
type LoopPlace = {
  on: string;
  /** The plan its PC would open it on now: the best of those set up there. */
  target: string | null;
  /** Where it moves: asked for already (pending), or at its PC's next heartbeat. */
  to: string | null;
  pending: boolean;
  /** Now, not at a quiet moment: its plan is at its limit. */
  force: boolean;
  /** What a pending move waits for, as its PC last said. */
  waiting: string | null;
  /** The best plan, which its PC isn't set up for: it stays where it is. */
  missing: string | null;
};

/** Why a loop is moving, or isn't. */
function moveNote(p: LoopPlace, machine: string, name: (id: string) => string): string | null {
  if (p.to && p.pending) {
    if (p.force) return `moving to ${name(p.to)} now: ${name(p.on)} is at its limit`;
    return `moving to ${name(p.to)} at a quiet moment between runs${p.waiting ? ` (waiting: ${p.waiting})` : ''}`;
  }
  if (p.to) return `moves to ${name(p.to)} between runs`;
  if (p.missing) return `stays: ${machine} isn't set up for ${name(p.missing)} (Sign in there on its row)`;
  return null;
}

/** Main's "Ready on your PCs": nothing to set up, unless a PC is signed in to another account. */
function MainSignIns({ machines }: { machines: readonly SignInMachine[] }) {
  const off = machines.filter((m) => m.offMain).map((m) => m.machine);
  return (
    <Stack gap={4}>
      <Text size="xs" c="dimmed">
        Each PC&apos;s own sign-in: nothing to set up
      </Text>
      {off.length > 0 && (
        <Text size="xs" c="orange">
          {off.join(', ')} {off.length === 1 ? 'is' : 'are'} signed in to another account than your other PCs, so {off.length === 1 ? 'its' : 'their'} readings
          don&apos;t count for this row. Run /login in Claude Code there to sign in to this account again.
        </Text>
      )}
    </Stack>
  );
}

/** Where a loop's session is, or is going. */
function RunningOn({ loop, place, names }: { loop: LoopView; place: LoopPlace; names: Record<string, string> }) {
  const name = (id: string) => names[id] ?? id;
  const r = loop.resume;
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
        Session closed{place.target ? `: opens on ${name(place.target)} when resumed` : ''}
      </Text>
    );
  }
  const note = moveNote(place, loop.machine, name);
  return (
    <Group gap={6}>
      <Badge variant="light" tt="none" color="gray">
        {name(place.on)}
      </Badge>
      {loop.subscriptionNow?.auto && (
        <Text size="xs" c="dimmed">
          since <RelativeTime iso={loop.subscriptionNow.at} size="xs" c="dimmed" />
        </Text>
      )}
      {note && (
        <Text size="xs" c={place.pending ? 'blue' : 'dimmed'}>
          {note}
        </Text>
      )}
    </Group>
  );
}

/** One sentence on where loops go now and why. */
function WhereLoopsGo({ automatic, priority, ranked, names }: { automatic: boolean; priority: SubscriptionPriority; ranked: RankedSubscription[]; names: Record<string, string> }) {
  const name = (id: string) => names[id] ?? id;
  if (ranked.length < 2) return <Text size="sm">Every loop runs on {name(MAIN_SUBSCRIPTION)}. Add another Claude plan below to share the load.</Text>;
  if (!automatic) return <Text size="sm">Automatic is off: every loop runs on {name(MAIN_SUBSCRIPTION)}.</Text>;
  const [best, next] = ranked;
  if (!best || best.fullUntil) {
    const free = ranked[0];
    return (
      <Text size="sm" c="red">
        Every plan is at its cap: loops stay where they are{free?.fullUntil ? ` until ${name(free.id)} frees up, ${resetsAt(free.fullUntil)}` : ''}.
      </Text>
    );
  }
  const cap = `it's under its ${best.cap}% cap`;
  const why =
    best.weeklyUsed === null && !best.weeklyResetsAt
      ? `${cap}, and nothing is known of its use yet`
      : priority === 'least-used'
        ? `it has the least of its week used (${Math.round(best.weeklyUsed ?? 0)}%), and ${cap}`
        : best.weeklyResetsAt
          ? `its week resets soonest (${resetsAt(best.weeklyResetsAt)}), so what's left of it gets used before it's lost, and ${cap}`
          : cap;
  const after = (r: RankedSubscription) =>
    r.weeklyUsed === null && !r.weeklyResetsAt
      ? 'nothing known of its use yet'
      : priority === 'least-used'
        ? `${Math.round(r.weeklyUsed ?? 0)}% of its week used`
        : r.weeklyResetsAt
          ? `its week resets ${resetsAt(r.weeklyResetsAt)}`
          : 'its week not started';
  return (
    <Text size="sm">
      Loops run on <b>{name(best.id)}</b> now: {why}.
      {next && !next.fullUntil && (
        <>
          {' '}
          Next, once it reaches its cap: {name(next.id)} ({after(next)}).
        </>
      )}
    </Text>
  );
}

export function SubscriptionsPage() {
  // Every few seconds while a sign-in is under way, so its row says when the token is saved.
  const [fast, setFast] = useState(false);
  const subs = usePolling('subscriptions', loadSubscriptions, { intervalMs: fast ? 5_000 : 60_000 });
  const loopsPoll = usePolling('loops', loadLoops, { intervalMs: 60_000 });
  const [saving, setSaving] = useState(false);
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<'plan' | 'key'>('plan');
  const settings = subs.data?.settings;
  const now = subs.data ? Date.parse(subs.data.now) : Date.now();
  const usage = useMemo(() => new Map((subs.data?.usage ?? []).map((u) => [u.subscription, u])), [subs.data]);
  const history = useMemo(() => new Map((subs.data?.history ?? []).map((h) => [h.subscription, h])), [subs.data]);
  const names = useMemo(() => Object.fromEntries((settings?.subscriptions ?? []).map((s) => [s.id, s.name])), [settings]);
  const loops = useMemo(
    () =>
      (loopsPoll.data?.loops ?? [])
        .filter((l) => l.kind === 'claude-code')
        .sort((a, b) => (a.project ?? '').localeCompare(b.project ?? '') || (a.title ?? a.name).localeCompare(b.title ?? b.name)),
    [loopsPoll.data],
  );
  const signIns = useMemo(() => [...(subs.data?.signIns ?? [])].sort((a, b) => b.askedAt.localeCompare(a.askedAt)), [subs.data]);
  const machines = subs.data?.machines ?? [];
  const pings = useMemo(() => new Map((subs.data?.pings ?? []).map((p) => [p.subscription, p])), [subs.data]);
  const waiting = signIns.some((r) => r.status === 'asked' || r.status === 'opened') || (subs.data?.pings ?? []).some((p) => p.status === 'asked');
  useEffect(() => setFast(waiting), [waiting]);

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

  const signIn = async (sub: Subscription, machine: string) => {
    try {
      await api.askSignIn({ subscription: sub.id, machine });
      subs.refresh();
    } catch (e) {
      notifyError(e, `Couldn't ask ${machine} to sign ${sub.name} in`);
    }
  };

  const checkNow = async (sub: Subscription) => {
    try {
      await api.askPing(sub.id);
      subs.refresh();
    } catch (e) {
      notifyError(e, `Couldn't check ${sub.name}`);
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
  // Plans first; API keys after them, outside the ranking.
  const plans = list.filter((s) => !s.apiKey);
  const keys = list.filter((s) => s.apiKey);
  const reviewKey = reviewsKey(settings);
  const ranked = rankSubscriptions(settings, subs.data?.usage ?? [], new Date(now));
  const rank = new Map(ranked.map((r, i) => [r.id, { ...r, place: i }]));
  const automatic = settings.failover && plans.length > 1;
  const best = !automatic ? MAIN_SUBSCRIPTION : ranked[0] && !ranked[0].fullUntil ? ranked[0].id : null;
  const rename = (s: Subscription, name: string) => {
    const trimmed = name.replace(/\s+/g, ' ').trim();
    if (trimmed && trimmed !== s.name) void save({ subscriptions: list.map((x) => (x.id === s.id ? { ...x, name: trimmed } : x)) });
  };
  const setCap = (s: Subscription, cap: number) => void save({ subscriptions: list.map((x) => (x.id === s.id ? { ...x, maxPercent: cap } : x)) });
  const add = (e: FormEvent) => {
    e.preventDefault();
    const name = newName.replace(/\s+/g, ' ').trim();
    if (!name) return;
    const id = subscriptionIdFor(name, list.map((s) => s.id));
    void save({ subscriptions: newKind === 'key' ? [...plans, ...keys, { id, name, apiKey: true }] : [...plans, { id, name }, ...keys] }).then(() => setNewName(''));
  };
  const remove = (s: Subscription) => void save({ subscriptions: list.filter((x) => x.id !== s.id), ...(reviewKey?.id === s.id ? { reviewsOn: null } : {}) });
  // Each loop on the best plan its own PC is set up for; the page's "best" is the best of all.
  const tokensOn = new Map(machines.map((m) => [m.machine.toLowerCase(), m.tokens ?? null] as const));
  const placeOf = (loop: LoopView): LoopPlace => {
    const on = loop.subscriptionNow?.id ?? MAIN_SUBSCRIPTION;
    const has = (id: string) => setUpOn(id, tokensOn.get(loop.machine.toLowerCase()));
    const target = automatic ? pickSubscription(settings, subs.data?.usage ?? [], new Date(now), has) : MAIN_SUBSCRIPTION;
    const r = loop.resume;
    if (r?.restart && r.status === null && r.subscription && r.subscription !== on) {
      return { on, target, to: r.subscription, pending: true, force: Boolean(r.force), waiting: r.waiting?.reason ?? null, missing: null };
    }
    const to = target && target !== on && !loop.paused ? target : null;
    const missing = !to && automatic && best && best !== on && !has(best) ? best : null;
    return { on, target, to, pending: false, force: false, waiting: null, missing };
  };
  // Each loop shows once: on the plan its session runs on now.
  const loopsOn = (id: string) =>
    loops.filter((l) => l.agentState !== null && l.agentState !== 'stopped' && (l.subscriptionNow?.id ?? MAIN_SUBSCRIPTION) === id).map((loop) => ({ loop, place: placeOf(loop) }));

  return (
    <>
      <PageHeader title="Subscriptions" />

      <Section
        title="Accounts"
        intro="Loops run on one Claude plan at a time, picked by use (Use first), as long as it's under its cap. At its cap, of its 5-hour or its weekly limit, loops move to the next plan, and back once it has room. Each move restarts a loop's session between runs. Reviews and Chat answers follow the same order, and try the next plan when one is at its limit. Use and reset times come from Claude Code's status line, and a plan with none lately gets a tiny check request (Check now does one)."
      >
        <Group gap="lg" mb="sm" align="flex-start">
          <Switch
            label="Move loops automatically"
            description="Off: every loop runs on Main"
            checked={settings.failover}
            disabled={saving}
            onChange={(e) => void save({ failover: e.currentTarget.checked })}
          />
          <Select
            label="Use first"
            size="xs"
            w={260}
            allowDeselect={false}
            disabled={saving || !settings.failover}
            data={[
              { value: 'soonest-reset', label: 'The plan whose week resets soonest' },
              { value: 'least-used', label: 'The plan with the least used' },
            ]}
            value={settings.priority ?? 'soonest-reset'}
            onChange={(v) => v && v !== (settings.priority ?? 'soonest-reset') && void save({ priority: v as SubscriptionPriority })}
          />
          <Tooltip label="Add an API key below first" disabled={keys.length > 0}>
            <div>
              <Checkbox
                label="Run reviews on an API key"
                description="Loop and task reviews run headless, so your plan's monthly API credits can pay for them instead of its limits."
                maw={380}
                disabled={saving || keys.length === 0}
                checked={Boolean(reviewKey)}
                onChange={(e) => void save({ reviewsOn: e.currentTarget.checked ? (keys[0]?.id ?? null) : null })}
              />
            </div>
          </Tooltip>
          {reviewKey && keys.length > 1 && (
            <Select
              label="Reviews run on"
              size="xs"
              w={180}
              allowDeselect={false}
              disabled={saving}
              data={keys.map((k) => ({ value: k.id, label: k.name }))}
              value={reviewKey.id}
              onChange={(v) => v && v !== reviewKey.id && void save({ reviewsOn: v })}
            />
          )}
        </Group>
        <Paper withBorder radius="sm" p="xs" mb="md" bg="var(--mantine-color-default-hover)">
          <WhereLoopsGo automatic={settings.failover} priority={settings.priority ?? 'soonest-reset'} ranked={ranked} names={names} />
        </Paper>
        <Table.ScrollContainer minWidth={860} className="am-stack-scroll">
          <SortedRows
            rows={[...plans, ...keys]}
            by={{
              account: (s) => s.name,
              ready: (s) => {
                const variable = subscriptionVar(s.id);
                if (!variable) return null;
                const mine = signIns.filter((x) => x.subscription === s.id);
                return machines.filter((m) => pcStatus(variable, m, mine.find((r) => r.machine === m.machine), Boolean(s.apiKey)).kind === 'ready').length;
              },
              // How much of its weekly limit is used, while that week lasts.
              use: (s) => {
                const week = usage.get(s.id)?.sevenDay;
                return week && Date.parse(week.resetsAt) > now ? week.usedPercent : null;
              },
              cap: (s) => rank.get(s.id)?.cap ?? null,
              loops: (s) => (s.apiKey ? null : loopsOn(s.id).length),
            }}
          >
            {(rows, sort) => (
              <Table verticalSpacing="sm">
                <Table.Thead>
                  <Table.Tr>
                    <SortTh sort={sort} col="account">
                      Account
                    </SortTh>
                    <SortTh sort={sort} col="ready">
                      Ready on your PCs
                    </SortTh>
                    <SortTh sort={sort} col="use">
                      Use
                    </SortTh>
                    <SortTh sort={sort} col="cap">
                      <Tooltip label="Loops leave it at this much of its 5-hour or weekly limit: the rest is yours" multiline w={260}>
                        <span>Cap</span>
                      </Tooltip>
                    </SortTh>
                    <SortTh sort={sort} col="loops">
                      Loops on it now
                    </SortTh>
                    <Table.Th />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {rows.map((s) => {
                    const r = rank.get(s.id);
                    return (
                      <AccountRow
                        key={s.id}
                        sub={s}
                        usage={usage.get(s.id)}
                        rank={r ?? null}
                        best={automatic && best === s.id}
                        next={automatic && Boolean(best) && r?.place === 1 && !r.fullUntil}
                        now={now}
                        loops={s.apiKey ? null : loopsOn(s.id)}
                        names={names}
                        saving={saving}
                        reviews={reviewKey?.id === s.id}
                        signIns={signIns.filter((x) => x.subscription === s.id)}
                        machines={machines}
                        ping={pings.get(s.id)}
                        onCheck={() => void checkNow(s)}
                        onRename={(name) => rename(s, name)}
                        onCap={(cap) => setCap(s, cap)}
                        onRemove={() => remove(s)}
                        onSignIn={(machine) => void signIn(s, machine)}
                      />
                    );
                  })}
                </Table.Tbody>
              </Table>
            )}
          </SortedRows>
        </Table.ScrollContainer>
        {list.length < MAX_SUBSCRIPTIONS && (
          <Group component="form" onSubmit={add} gap="sm" mt="sm" align="flex-end">
            <TextInput
              label="Add an account"
              placeholder={newKind === 'key' ? 'API credits' : 'Second Ultra'}
              size="xs"
              w={240}
              maxLength={40}
              value={newName}
              onChange={(e) => setNewName(e.currentTarget.value)}
            />
            <SegmentedControl
              size="xs"
              aria-label="What kind of account"
              value={newKind}
              onChange={(v) => setNewKind(v as 'plan' | 'key')}
              data={[
                { value: 'plan', label: 'Claude plan' },
                { value: 'key', label: 'API key' },
              ]}
            />
            <Button type="submit" size="xs" leftSection={<IconPlus size={14} />} disabled={!newName.trim()} loading={saving}>
              Add
            </Button>
          </Group>
        )}
      </Section>

      <Section
        title="Last 24 hours"
        intro="How much of each limit Claude used, hour by hour, as Claude Code's status line shows it. Use shows up in the hour a session's status line next saw it. Only sessions in a terminal send these: Claude Code in VS Code doesn't run the status line."
      >
        <Stack gap="xl">
          {plans.map((s) => (
            <SubscriptionHours key={s.id} sub={s} history={history.get(s.id)} now={now} />
          ))}
        </Stack>
      </Section>

      <Section title="Loops" intro="Where each loop's session runs now. The manager moves them between plans by itself, at a quiet moment between runs, on PCs with messages on.">
        {!loopsPoll.data ? (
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
          <Table.ScrollContainer minWidth={560} className="am-stack-scroll">
            <SortedRows
              rows={loops}
              by={{
                loop: (l) => l.title ?? l.name,
                pc: (l) => l.machine,
                on: (l) => (l.agentState === null || l.agentState === 'stopped' ? null : (names[placeOf(l).on] ?? placeOf(l).on)),
              }}
            >
              {(rows, sort) => (
                <Table verticalSpacing="xs">
                  <Table.Thead>
                    <Table.Tr>
                      <SortTh sort={sort} col="loop">
                        Loop
                      </SortTh>
                      <SortTh sort={sort} col="pc">
                        PC
                      </SortTh>
                      <SortTh sort={sort} col="on">
                        Running on
                      </SortTh>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.map((loop) => (
                      <Table.Tr key={loop.id}>
                        <Table.Td>
                          <Text size="sm">{loop.title ?? loop.name}</Text>
                          <Text size="xs" c="dimmed">
                            {loop.project ?? 'No project'}
                            {loop.paused ? ' · paused' : ''}
                          </Text>
                        </Table.Td>
                        <Table.Td data-label="PC">
                          <Text size="sm">{loop.machine}</Text>
                        </Table.Td>
                        <Table.Td data-label="Running on">
                          <RunningOn loop={loop} place={placeOf(loop)} names={names} />
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              )}
            </SortedRows>
          </Table.ScrollContainer>
        )}
      </Section>

      <Section title="Adding an account">
        <List type="ordered" size="sm" spacing="xs">
          <List.Item>Add it above as a Claude plan, and pick its cap.</List.Item>
          <List.Item>
            On its row, press Sign in beside the PC you&apos;re at. A window opens there with Claude Code&apos;s sign-in, and Claude&apos;s page opens in your browser: check it names the new account, then
            authorize. The window saves the token on that PC by itself, and the PC shows Ready. The manager never sees the token.
          </List.Item>
          <List.Item>Do the same for each PC that runs loops. A PC needs messages on and a session open, so its heartbeat runs.</List.Item>
          <List.Item>That&apos;s all: loops move onto it by themselves when it&apos;s the best plan.</List.Item>
        </List>
        <Text size="xs" c="dimmed" mt="xs">
          By hand instead: run <Code>claude setup-token</Code> in a terminal, sign in, and save the token it prints with <Code>setx CLAUDE_SUB_… &quot;&lt;token&gt;&quot;</Code>, using the name the row
          shows. With Claude Code only in VS Code, <Code>claude</Code> isn&apos;t on the PATH: run the <Code>claude.exe</Code> in the extension&apos;s <Code>resources\native-binary</Code> folder.
        </Text>
        <Text size="sm" fw={500} mt="md" mb={4}>
          An API key, for reviews
        </Text>
        <List type="ordered" size="sm" spacing="xs">
          <List.Item>
            Link a Claude Console organization to your plan, in claude.ai under Settings, Billing, API credits. Its monthly API credits cover headless runs such as reviews, not loops: they don&apos;t
            apply to interactive Claude Code.
          </List.Item>
          <List.Item>Create a key in that organization, and add it above as an API key.</List.Item>
          <List.Item>
            Save it on each PC in the user variable its row shows: <Code>setx CLAUDE_SUB_… &quot;&lt;key&gt;&quot;</Code>. Then tick Run reviews on an API key. A PC without the key fails the review
            and says so on it.
          </List.Item>
        </List>
        <Text size="xs" c="dimmed" mt="sm">
          The manager opens sessions only on PCs with messages on (<Code>agentctl install --allow-messages</Code>). The use numbers come from agentctl&apos;s status line, which it adds unless you have your
          own status line; without it, an account counts as full only once a request stops at its limit.
        </Text>
      </Section>
    </>
  );
}

function AccountRow({
  sub,
  usage,
  rank,
  best,
  next,
  now,
  loops,
  names,
  saving,
  reviews,
  signIns,
  machines,
  ping,
  onCheck,
  onRename,
  onCap,
  onRemove,
  onSignIn,
}: {
  sub: Subscription;
  usage: SubscriptionUsage | undefined;
  /** Where the ranking puts it; null for an API key. */
  rank: (RankedSubscription & { place: number }) | null;
  /** Loops go here now. */
  best: boolean;
  /** Loops go here when the best one reaches its cap. */
  next: boolean;
  now: number;
  /** Loops whose session runs on it now; null for an API key. */
  loops: { loop: LoopView; place: LoopPlace }[] | null;
  names: Record<string, string>;
  saving: boolean;
  /** An API key that reviews run on. */
  reviews: boolean;
  /** The latest sign-in asked for of this account on each PC, newest first. */
  signIns: SignInRequest[];
  machines: SignInMachine[];
  /** Its latest ping. */
  ping: PingRequest | undefined;
  onCheck: () => void;
  onRename: (name: string) => void;
  onCap: (cap: number) => void;
  onRemove: () => void;
  onSignIn: (machine: string) => void;
}) {
  const [name, setName] = useState(sub.name);
  const variable = subscriptionVar(sub.id);
  return (
    <Table.Tr>
      <Table.Td>
        <TextInput
          size="xs"
          w={170}
          maxLength={40}
          aria-label="Account name"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          onBlur={() => (name.trim() ? onRename(name) : setName(sub.name))}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        <Group gap={4} mt={4}>
          {best && (
            <Badge color="blue" variant="filled" tt="none">
              Loops go here now
            </Badge>
          )}
          {next && (
            <Badge color="gray" variant="light" tt="none">
              Next
            </Badge>
          )}
          {rank?.fullUntil && (
            <Badge color="red" variant="light" tt="none">
              At its cap until {resetsAt(rank.fullUntil)}
            </Badge>
          )}
          {sub.apiKey && (
            <Badge color="gray" variant="light" tt="none">
              API key
            </Badge>
          )}
          {reviews && (
            <Badge color="blue" variant="light" tt="none">
              Reviews run on it
            </Badge>
          )}
        </Group>
      </Table.Td>
      <Table.Td maw={340} data-label="Ready on your PCs">
        {variable ? (
          <ReadyOn sub={sub} variable={variable} machines={machines} requests={signIns} onSignIn={onSignIn} />
        ) : (
          <MainSignIns machines={machines} />
        )}
      </Table.Td>
      <Table.Td data-label="Use">
        {sub.apiKey ? (
          <Text size="xs" c="dimmed">
            Paid per token by its Console organization: no limits to show
          </Text>
        ) : (
          <Stack gap={6}>
            {usage ? (
              <>
                <Gauge label="5h" window={usage.fiveHour} cap={rank?.cap ?? 100} now={now} />
                <Gauge label="week" window={usage.sevenDay} cap={rank?.cap ?? 100} now={now} />
                <Text size="xs" c="dimmed">
                  Seen <RelativeTime iso={usage.at} size="xs" c="dimmed" /> {usage.agentId.endsWith('/ping') ? 'by a check' : 'on'} {usage.machine}
                </Text>
              </>
            ) : (
              <Text size="xs">No readings yet</Text>
            )}
            <CheckLine ping={ping} seenAt={usage?.at ?? null} onCheck={onCheck} />
          </Stack>
        )}
      </Table.Td>
      <Table.Td data-label="Cap">
        {rank ? (
          <CapInput cap={rank.cap} disabled={saving} label={`Cap of ${sub.name}`} onCap={onCap} />
        ) : (
          <Text size="sm" c="dimmed">
            —
          </Text>
        )}
      </Table.Td>
      <Table.Td maw={320} data-label="Loops on it now">
        <LoopTags loops={loops} names={names} />
      </Table.Td>
      <Table.Td data-corner>
        {sub.id !== MAIN_SUBSCRIPTION && (
          <Tooltip label={reviews ? "Remove it: reviews go back to each PC's own sign-in" : loops?.length ? `Remove it: its ${loops.length} loop${loops.length === 1 ? '' : 's'} move to another plan` : 'Remove it'}>
            <ActionIcon variant="subtle" color="red" disabled={saving} onClick={onRemove} aria-label={`Remove ${sub.name}`}>
              <IconTrash size={16} />
            </ActionIcon>
          </Tooltip>
        )}
      </Table.Td>
    </Table.Tr>
  );
}

/** The loops on a plan as tags that open them. One that's moving says where to, and its tip why. */
function LoopTags({ loops, names }: { loops: { loop: LoopView; place: LoopPlace }[] | null; names: Record<string, string> }) {
  if (loops === null) {
    return (
      <Text size="sm" c="dimmed">
        —
      </Text>
    );
  }
  if (!loops.length) {
    return (
      <Text size="xs" c="dimmed">
        None
      </Text>
    );
  }
  const name = (id: string) => names[id] ?? id;
  return (
    <Group gap={4}>
      {loops.map(({ loop: l, place }) => {
        const tip = [`${l.project ?? 'No project'} on ${l.machine}`, l.paused ? 'paused' : null, moveNote(place, l.machine, name)].filter(Boolean).join(' · ');
        return (
          <LoopTag
            key={l.id}
            loop={l}
            label={`${l.title ?? l.name}${place.to ? ` → ${name(place.to)}` : ''}`}
            maw={place.to ? 260 : 200}
            color={l.paused ? 'gray' : 'violet'}
            tip={`${tip}. Open it on the Loops tab.`}
          />
        );
      })}
    </Group>
  );
}

type PcStatus = { kind: 'ready' | 'busy' | 'failed' | 'missing' | 'unknown'; text: string; detail?: string | null };

/** Whether an account is set up on a PC: what the PC last said it has saved, and the latest sign-in there. */
function pcStatus(variable: string, m: SignInMachine, request: SignInRequest | undefined, apiKey: boolean): PcStatus {
  const has = m.tokens ? m.tokens.includes(variable) : null;
  if (request?.status === 'asked') return { kind: 'busy', text: 'Opening the sign-in…' };
  if (request?.status === 'opened') return { kind: 'busy', text: 'Sign in, in its browser' };
  if (has) return { kind: 'ready', text: 'Ready' };
  // Saved since its last heartbeat (or its agentctl doesn't say what it has): ready.
  const savedAt = request?.status === 'saved' ? Date.parse(request.at ?? request.askedAt) : NaN;
  if (savedAt && (has === null || !m.beatAt || savedAt >= Date.parse(m.beatAt))) return { kind: 'ready', text: 'Ready' };
  if (request?.status === 'failed') return { kind: 'failed', text: 'Sign-in failed', detail: request.reason };
  if (has === false) return { kind: 'missing', text: apiKey ? 'No key saved' : 'Not set up' };
  return { kind: 'unknown', text: 'Not known', detail: 'Its agentctl is older: press Update all PCs on the Instructions tab' };
}

const STATUS_ICON = {
  ready: <IconCircleCheck size={16} color="var(--mantine-color-teal-6)" />,
  busy: <IconLoader2 size={16} color="var(--mantine-color-blue-5)" />,
  failed: <IconAlertCircle size={16} color="var(--mantine-color-red-6)" />,
  missing: <IconCircleDashed size={16} color="var(--mantine-color-dimmed)" />,
  unknown: <IconCircleDashed size={16} color="var(--mantine-color-dimmed)" />,
} as const;

const STATUS_COLOR = { ready: 'teal', busy: 'blue', failed: 'red', missing: 'dimmed', unknown: 'dimmed' } as const;

/** Each PC: is the account ready there, with Sign in (or Sign in again) for a plan. */
function ReadyOn({ sub, variable, machines, requests, onSignIn }: { sub: Subscription; variable: string; machines: SignInMachine[]; requests: SignInRequest[]; onSignIn: (machine: string) => void }) {
  const plan = canSignIn(sub);
  return (
    <Stack gap={6}>
      {machines.length === 0 && (
        <Text size="xs" c="dimmed">
          No PC has sent a heartbeat in the last 30 days
        </Text>
      )}
      {machines.map((m) => {
        const status = pcStatus(variable, m, requests.find((r) => r.machine === m.machine), Boolean(sub.apiKey));
        return (
          <Group key={m.machine} gap={6} wrap="nowrap" justify="space-between">
            <Group gap={6} wrap="nowrap">
              {STATUS_ICON[status.kind]}
              <Text size="sm">{m.machine}</Text>
              <Tooltip label={status.detail} disabled={!status.detail} multiline w={280}>
                <Text size="xs" c={STATUS_COLOR[status.kind]} style={status.detail ? { textDecoration: 'underline dotted' } : undefined}>
                  {status.text}
                </Text>
              </Tooltip>
            </Group>
            {plan && status.kind !== 'busy' && (
              <Tooltip label={m.why ?? (status.kind === 'ready' ? 'Sign in again: replaces the token saved there' : `Opens Claude's sign-in on ${m.machine}`)} multiline w={260}>
                {/* A span, so the tooltip shows on a disabled button too. */}
                <span>
                  {status.kind === 'ready' ? (
                    <ActionIcon size="sm" variant="subtle" color="gray" disabled={!m.canSignIn} onClick={() => onSignIn(m.machine)} aria-label={`Sign in again on ${m.machine}`}>
                      <IconRefresh size={14} />
                    </ActionIcon>
                  ) : (
                    <Button size="compact-xs" variant="light" disabled={!m.canSignIn} onClick={() => onSignIn(m.machine)}>
                      Sign in
                    </Button>
                  )}
                </span>
              </Tooltip>
            )}
          </Group>
        );
      })}
      <Group gap={4} wrap="nowrap">
        <Text size="xs" c="dimmed">
          Saved as
        </Text>
        <Code fz="xs">{variable}</Code>
        <CopyIcon value={variable} label="Copy the variable's name" size="xs" />
      </Group>
    </Stack>
  );
}

/** How the latest check of a plan went, and Check now. */
function CheckLine({ ping, seenAt, onCheck }: { ping: PingRequest | undefined; seenAt: string | null; onCheck: () => void }) {
  if (ping?.status === 'asked') {
    return (
      <Group gap={4} wrap="nowrap">
        <IconLoader2 size={14} color="var(--mantine-color-blue-5)" />
        <Text size="xs" c="blue">
          Checking it on {ping.machine}…
        </Text>
      </Group>
    );
  }
  // A failure since the last reading.
  const failed = ping?.status === 'failed' && (!seenAt || (ping.at ?? ping.askedAt) > seenAt) ? ping : null;
  return (
    <Group gap={6} wrap="nowrap">
      <Tooltip label="A PC with it signed in sends one tiny request on it (a few hundred tokens on Haiku), for its use and reset times" multiline w={260}>
        <Button size="compact-xs" variant="subtle" color="gray" leftSection={<IconRefresh size={12} />} onClick={onCheck}>
          Check now
        </Button>
      </Tooltip>
      {failed && (
        <Tooltip label={failed.reason} multiline w={280} disabled={!failed.reason}>
          <Text size="xs" c="red" style={{ textDecoration: 'underline dotted' }}>
            Check failed on {failed.machine}
          </Text>
        </Tooltip>
      )}
    </Group>
  );
}

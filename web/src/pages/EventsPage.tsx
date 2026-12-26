// The Events tab: what's planned for the PCs, by you or your agents. A shutdown, upgrade or
// reservation shows who is still busy, and says when everyone has stood by.

import {
  CALENDAR_DETAILS_LENGTH,
  CALENDAR_KINDS,
  CALENDAR_KIND_LABEL,
  CALENDAR_MAX_MINUTES,
  CALENDAR_TITLE_LENGTH,
  calendarHolds,
  hoursSpan,
  type CalendarEventView,
  type CalendarInput,
  type CalendarKind,
  type CalendarParticipant,
} from '@agent-manager-delux/shared';
import { Alert, Badge, Button, Group, Modal, NumberInput, Paper, SegmentedControl, Select, Stack, Text, Textarea, TextInput, Title } from '@mantine/core';
import { IconCalendarPlus, IconPower } from '@tabler/icons-react';
import { useState, type FormEvent } from 'react';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { UpdatedAgo } from '../components/Time';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';

const load = (signal: AbortSignal) => api.calendar(signal);
const ALL = '*';

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

function when(e: CalendarEventView): string {
  const end = e.endsAt ?? e.endedAt;
  if (!end) return `from ${clock(e.startsAt)}`;
  return `${clock(e.startsAt)} to ${dayOf(end) === dayOf(e.startsAt) ? '' : `${dayOf(end)}, `}${clock(end)}`;
}

function statusBadge(e: CalendarEventView) {
  const busy = e.participants.filter((p) => p.state === 'busy').length;
  const pending = e.participants.filter((p) => p.state === 'pending').length;
  const [color, label] =
    e.status === 'waiting' ? ['orange', `Waiting for ${busy}`]
    : e.status === 'ready' ? ['green', e.kind === 'shutdown' ? 'OK to shut down' : e.kind === 'upgrade' ? 'OK to upgrade' : 'PC is free']
    : e.status === 'active' ? ['blue', pending ? `On now · ${pending} to answer` : 'On now']
    : e.status === 'upcoming' ? ['gray', 'Planned']
    : e.status === 'cancelled' ? ['gray', 'Called off']
    : ['gray', 'Over'];
  return (
    <Badge color={color} variant={e.status === 'ready' ? 'filled' : 'light'} size="lg">
      {label}
    </Badge>
  );
}

const STATE_COLOR: Record<CalendarParticipant['state'], string> = { busy: 'orange', pending: 'blue', ready: 'green', idle: 'gray' };
const STATE_LABEL: Record<CalendarParticipant['state'], string> = { busy: 'Busy', pending: 'No answer', ready: 'Ready', idle: 'Idle' };

function EventCard({ event: e, onEnd }: { event: CalendarEventView; onEnd: (e: CalendarEventView, cancel: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const on = e.status === 'waiting' || e.status === 'ready' || e.status === 'active';
  const open = on || e.status === 'upcoming';
  const end = async (cancel: boolean) => {
    setBusy(true);
    await onEnd(e, cancel);
    setBusy(false);
  };
  return (
    <Paper withBorder p="md" radius="md" opacity={open ? 1 : 0.65}>
      <Stack gap="xs">
        <Group justify="space-between" gap="sm" wrap="wrap">
          <Group gap="xs" wrap="wrap">
            <Text fw={600}>{e.title}</Text>
            {e.title !== CALENDAR_KIND_LABEL[e.kind] && <Badge variant="outline" color="gray">{CALENDAR_KIND_LABEL[e.kind]}</Badge>}
            <Badge variant="default">{e.project ?? e.machine ?? 'Every PC'}</Badge>
            {e.everyHours && <Badge variant="light">Every {hoursSpan(e.everyHours)}</Badge>}
          </Group>
          {statusBadge(e)}
        </Group>
        <Text size="sm" c="dimmed">
          {when(e)} · added by {e.by}
          {e.endedNote ? ` · ${e.endedNote}` : ''}
        </Text>
        {e.details && <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{e.details}</Text>}
        {on && e.participants.length > 0 && (
          <Stack gap={4}>
            {e.participants.map((p) => (
              <Group key={p.agentId} gap="xs" wrap="nowrap">
                <Badge size="sm" variant="light" color={STATE_COLOR[p.state]} w={86} style={{ flexShrink: 0 }}>
                  {STATE_LABEL[p.state]}
                </Badge>
                <Text size="sm" fw={500} style={{ flexShrink: 0 }}>{p.name}</Text>
                <Text size="sm" c="dimmed" truncate="end" title={p.why}>{p.why}</Text>
              </Group>
            ))}
          </Stack>
        )}
        {on && calendarHolds(e.kind) && e.participants.length === 0 && <Text size="sm" c="dimmed">No loop or session is working there.</Text>}
        {open && (
          <Group gap="xs">
            {on && (
              <Button size="xs" variant={e.status === 'ready' ? 'filled' : 'light'} loading={busy} onClick={() => end(false)}>
                {calendarHolds(e.kind) ? 'Done, carry on' : 'Close'}
              </Button>
            )}
            <Button size="xs" variant="subtle" color="red" loading={busy} onClick={() => end(true)}>
              Call off
            </Button>
          </Group>
        )}
      </Stack>
    </Paper>
  );
}

interface Draft {
  kind: CalendarKind;
  machine: string;
  later: boolean;
  at: string;
  minutes: number | '';
  title: string;
  details: string;
}

function NewEvent({ draft, machines, onClose, onSaved }: { draft: Draft | null; machines: string[]; onClose: () => void; onSaved: () => void }) {
  return (
    <Modal opened={draft !== null} onClose={onClose} title={<Text fw={600}>New event</Text>} size="lg">
      {draft && <NewEventForm initial={draft} machines={machines} onSaved={onSaved} />}
    </Modal>
  );
}

function NewEventForm({ initial, machines, onSaved }: { initial: Draft; machines: string[]; onSaved: () => void }) {
  const [d, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<Draft>) => setDraft({ ...d, ...change });
  const reservation = d.kind === 'reservation';
  const missing = (reservation && (d.machine === ALL || d.minutes === '')) || (d.later && !d.at);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (missing) return;
    setBusy(true);
    const input: CalendarInput = {
      kind: d.kind,
      machine: d.machine === ALL ? null : d.machine,
      ...(d.title.trim() ? { title: d.title.trim() } : {}),
      ...(d.details.trim() ? { details: d.details.trim() } : {}),
      ...(d.later ? { startsAt: new Date(d.at).toISOString() } : {}),
      ...(d.minutes !== '' ? { durationMinutes: d.minutes } : {}),
    };
    try {
      const res = await api.createCalendarEvent(input);
      for (const w of res.warnings) notifyError(new Error(w), 'Note');
      notifySuccess(`Added: ${res.event.title}`);
      onSaved();
    } catch (e) {
      notifyError(e, "Couldn't add it");
      setBusy(false);
    }
  };

  return (
    <Stack gap="sm" component="form" onSubmit={submit}>
      <Select
        label="What"
        data={CALENDAR_KINDS.filter((k) => k !== 'retro').map((k) => ({ value: k, label: CALENDAR_KIND_LABEL[k] }))}
        value={d.kind}
        onChange={(v) => v && set({ kind: v as CalendarKind })}
        allowDeselect={false}
      />
      <Select
        label="PC"
        data={[...(reservation ? [] : [{ value: ALL, label: 'Every PC' }]), ...machines.map((m) => ({ value: m, label: m }))]}
        value={reservation && d.machine === ALL ? null : d.machine}
        onChange={(v) => v && set({ machine: v })}
        placeholder="Which PC"
        allowDeselect={false}
      />
      <Group align="flex-end" gap="sm">
        <SegmentedControl data={[{ value: 'now', label: 'Now' }, { value: 'later', label: 'At a time' }]} value={d.later ? 'later' : 'now'} onChange={(v) => set({ later: v === 'later' })} />
        {d.later && <TextInput type="datetime-local" aria-label="When" value={d.at} onChange={(e) => set({ at: e.currentTarget.value })} />}
      </Group>
      <NumberInput
        label={reservation ? 'Minutes needed' : 'Minutes (optional)'}
        description={reservation ? undefined : calendarHolds(d.kind) ? 'Left empty: until you say done, the PC comes back from a restart, or 12 hours.' : 'Left empty: 24 hours.'}
        value={d.minutes}
        onChange={(v) => set({ minutes: typeof v === 'number' ? v : '' })}
        min={1}
        max={CALENDAR_MAX_MINUTES}
        allowDecimal={false}
      />
      <TextInput label="Title (optional)" placeholder={CALENDAR_KIND_LABEL[d.kind]} value={d.title} maxLength={CALENDAR_TITLE_LENGTH} onChange={(e) => set({ title: e.currentTarget.value })} />
      <Textarea
        label="Details (optional)"
        placeholder={d.kind === 'cleanup' ? 'Such as: delete old builds and caches your loop made, C: is nearly full.' : 'What the agents should know.'}
        value={d.details}
        maxLength={CALENDAR_DETAILS_LENGTH}
        autosize
        minRows={2}
        onChange={(e) => set({ details: e.currentTarget.value })}
      />
      <Group justify="flex-end">
        <Button type="submit" loading={busy} disabled={missing}>Add</Button>
      </Group>
    </Stack>
  );
}

export function EventsPage() {
  const { data, error, updatedAt, refresh } = usePolling('calendar', load, { intervalMs: 10_000 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const machines = data?.machines ?? [];
  const start = (kind: CalendarKind) => setDraft({ kind, machine: machines.length === 1 ? machines[0]! : ALL, later: false, at: '', minutes: '', title: '', details: '' });

  const end = async (e: CalendarEventView, cancel: boolean) => {
    try {
      await api.endCalendarEvent(e.id, cancel);
      refresh();
    } catch (err) {
      notifyError(err, "Couldn't end it");
    }
  };

  const events = data?.events ?? [];
  const on = events.filter((e) => e.status === 'waiting' || e.status === 'ready' || e.status === 'active');
  const planned = events.filter((e) => e.status === 'upcoming');
  const past = events.filter((e) => e.status === 'done' || e.status === 'cancelled');
  const days = [...new Set(planned.map((e) => dayOf(e.startsAt)))];
  const card = (e: CalendarEventView) => <EventCard key={e.id} event={e} onEnd={end} />;
  const heading = (text: string) => <Title order={2} size="h4" mt="sm">{text}</Title>;

  return (
    <>
      <PageHeader title="Events">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        <Button variant="default" leftSection={<IconPower size={16} />} onClick={() => start('shutdown')}>
          Shut down a PC
        </Button>
        <Button leftSection={<IconCalendarPlus size={16} />} onClick={() => start('notice')}>
          New event
        </Button>
      </PageHeader>
      {error && !data ? (
        <LoadError message={error.message} onRetry={refresh} />
      ) : !data ? (
        <TableSkeleton rows={5} />
      ) : (
        <Stack gap="sm">
          {events.length === 0 && (
            <EmptyState title="Nothing planned">
              Add a shutdown, upgrade, cleanup or announcement, and your loops are told. Agents can add them too, such as reserving a PC for a test.
            </EmptyState>
          )}
          {on.length > 0 && heading('Now')}
          {on.map(card)}
          {days.map((day) => (
            <Stack key={day} gap="sm">
              {heading(day)}
              {planned.filter((e) => dayOf(e.startsAt) === day).map(card)}
            </Stack>
          ))}
          {past.length > 0 && heading('Last 14 days')}
          {past.map((e) => (
            <Group key={e.id} gap="xs" wrap="nowrap">
              <Text size="sm" c="dimmed" w={190} style={{ flexShrink: 0 }}>
                {new Date(e.startsAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              </Text>
              <Text size="sm" truncate="end" td={e.status === 'cancelled' ? 'line-through' : undefined}>
                {e.title} · {e.machine ?? 'every PC'} · {e.by}
              </Text>
            </Group>
          ))}
          {on.some((e) => e.status === 'waiting') && (
            <Alert variant="light" color="gray">
              A busy session is sent the event as a message, if messages are on for its PC. A loop between runs is told at its next run.
            </Alert>
          )}
        </Stack>
      )}
      <NewEvent
        draft={draft}
        machines={machines}
        onClose={() => setDraft(null)}
        onSaved={() => {
          setDraft(null);
          refresh();
        }}
      />
    </>
  );
}

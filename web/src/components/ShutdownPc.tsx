// Settings: shut down a PC. Its loops finish up and stand by, and this says when it's OK. Also lists
// what agents have on or planned for the PCs (reservations, cleanups), so you can call one off.

import {
  CALENDAR_DETAILS_LENGTH,
  CALENDAR_KIND_LABEL,
  calendarHolds,
  hoursSpan,
  type CalendarEventView,
  type CalendarParticipant,
} from '@agent-manager-delux/shared';
import { Badge, Button, Group, Modal, Paper, SegmentedControl, Select, Stack, Text, Textarea, TextInput, Title } from '@mantine/core';
import { IconPower } from '@tabler/icons-react';
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';
import { LoadError } from './States';

const load = (signal: AbortSignal) => api.calendar(signal);
/** The pick for every PC at once. */
const ALL = '*';

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

function when(e: CalendarEventView): string {
  const end = e.endsAt ?? e.endedAt;
  const start = dayOf(e.startsAt) === dayOf(new Date().toISOString()) ? clock(e.startsAt) : `${dayOf(e.startsAt)}, ${clock(e.startsAt)}`;
  if (!end) return `from ${start}`;
  return `${start} to ${dayOf(end) === dayOf(e.startsAt) ? '' : `${dayOf(end)}, `}${clock(end)}`;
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

function ShutdownForm({ machines, onSaved }: { machines: string[]; onSaved: () => void }) {
  const [machine, setMachine] = useState<string | null>(machines.length === 1 ? machines[0]! : null);
  const [later, setLater] = useState(false);
  const [at, setAt] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const missing = !machine || (later && !at);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (missing) return;
    setBusy(true);
    try {
      const res = await api.createCalendarEvent({
        kind: 'shutdown',
        machine: machine === ALL ? null : machine,
        ...(details.trim() ? { details: details.trim() } : {}),
        ...(later ? { startsAt: new Date(at).toISOString() } : {}),
      });
      for (const w of res.warnings) notifyError(new Error(w), 'Note');
      notifySuccess(later ? 'Shutdown planned' : 'Its loops are told to finish up');
      onSaved();
    } catch (e) {
      notifyError(e, "Couldn't add the shutdown");
      setBusy(false);
    }
  };

  return (
    <Stack gap="sm" component="form" onSubmit={submit}>
      <Select
        label="PC"
        data={[...machines.map((m) => ({ value: m, label: m })), { value: ALL, label: 'Every PC' }]}
        value={machine}
        onChange={setMachine}
        placeholder="Which PC"
        allowDeselect={false}
      />
      <Group align="flex-end" gap="sm">
        <SegmentedControl data={[{ value: 'now', label: 'Now' }, { value: 'later', label: 'At a time' }]} value={later ? 'later' : 'now'} onChange={(v) => setLater(v === 'later')} />
        {later && <TextInput type="datetime-local" aria-label="When" value={at} onChange={(e) => setAt(e.currentTarget.value)} />}
      </Group>
      <Textarea
        label="Details (optional)"
        placeholder="What the agents should know."
        value={details}
        maxLength={CALENDAR_DETAILS_LENGTH}
        autosize
        minRows={2}
        onChange={(e) => setDetails(e.currentTarget.value)}
      />
      <Text size="sm" c="dimmed">
        Loops stay stopped until you press Done, the PC comes back from a restart, or 12 hours pass.
      </Text>
      <Group justify="flex-end">
        <Button type="submit" loading={busy} disabled={missing}>Shut down</Button>
      </Group>
    </Stack>
  );
}

export function ShutdownPc() {
  const { data, error, refresh } = usePolling('calendar', load, { intervalMs: 10_000 });
  const [adding, setAdding] = useState(false);

  const end = async (e: CalendarEventView, cancel: boolean) => {
    try {
      await api.endCalendarEvent(e.id, cancel);
      refresh();
    } catch (err) {
      notifyError(err, "Couldn't end it");
    }
  };

  // Retros have their schedule on the Retro tab.
  const open = (data?.events ?? []).filter((e) => e.kind !== 'retro' && e.status !== 'done' && e.status !== 'cancelled');

  return (
    <>
      <Title order={2} size="h4" mt="xl" mb={4} id="shutdown">
        Shut down a PC
      </Title>
      <Text size="sm" c="dimmed" mb="sm">
        Its loops finish what they're on, commit and stand by, and this says when it's OK to shut down. PC reservations and cleanups your agents add show here too.
      </Text>
      <Stack gap="sm">
        <Group>
          <Button variant="default" leftSection={<IconPower size={16} />} disabled={!data} onClick={() => setAdding(true)}>
            Shut down a PC
          </Button>
        </Group>
        {error && !data && <LoadError message={error.message} onRetry={refresh} />}
        {open.map((e) => (
          <EventCard key={e.id} event={e} onEnd={end} />
        ))}
      </Stack>
      <Modal opened={adding} onClose={() => setAdding(false)} title={<Text fw={600}>Shut down a PC</Text>}>
        <ShutdownForm
          machines={data?.machines ?? []}
          onSaved={() => {
            setAdding(false);
            refresh();
          }}
        />
      </Modal>
    </>
  );
}

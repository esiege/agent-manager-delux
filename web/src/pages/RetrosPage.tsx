// The Retro tab: one table a day. A row per loop: its summary (worked on, successes, failures), then a
// column each for what to add, keep, drop and improve. Approve changes the loop's instructions as shown.

import {
  RETRO_KINDS,
  RETRO_KIND_LABEL,
  RETRO_LIMITS,
  calendarOver,
  hoursSpan,
  retroWaiting,
  type CalendarEventView,
  type Retro,
  type RetroItem,
  type RetroKind,
} from '@agent-manager-delux/shared';
import {
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Group,
  Modal,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { IconCheck, IconPlus, IconX } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { UpdatedAgo } from '../components/Time';
import { api } from '../lib/api';
import { diffLines, foldDiff } from '../lib/diff';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';

const load = (signal: AbortSignal) => api.retros(signal);
const loadLoops = (signal: AbortSignal) => api.loops(signal);
const loadEvents = (signal: AbortSignal) => api.calendar(signal);

const KIND_COLOR: Record<RetroKind, string> = { add: 'teal', keep: 'blue', drop: 'red', improve: 'orange' };

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const dayName = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function Labelled({ label, clamp, children }: { label: string; clamp?: number | undefined; children: string }) {
  return (
    <Text size="sm" lineClamp={clamp} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      <Text span c="dimmed">
        {label}:{' '}
      </Text>
      {children}
    </Text>
  );
}

function ItemCard({ retro, item, onChanged }: { retro: Retro; item: RetroItem; onChanged: () => void }) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [note, setNote] = useState('');
  const change = item.change;
  const lines = useMemo(() => {
    if (!change) return [];
    if (change.before === null) return change.after.split('\n').map((text) => ({ type: 'add' as const, text }));
    if (!change.after) return change.before.split('\n').map((text) => ({ type: 'del' as const, text }));
    return foldDiff(diffLines(change.before, change.after));
  }, [change]);

  const decide = async (action: 'approve' | 'reject') => {
    setBusy(action);
    try {
      await api.decideRetro(retro.id, item.id, action, note.trim());
      notifySuccess(
        action === 'reject'
          ? 'Rejected: nothing changes'
          : change
            ? `${retro.loopName}'s instructions are changed`
            : `${retro.loopName} is told to make the change`,
      );
    } catch (e) {
      notifyError(e, "Couldn't save your answer");
    }
    setBusy(null);
    onChanged();
  };

  return (
    <Paper withBorder p="sm" radius="md">
      <Stack gap={6}>
        {(item.from !== 'loop' || item.status === 'approved' || item.status === 'rejected') && (
          <Group gap={6}>
            {item.from !== 'loop' && (
              <Badge size="sm" variant="outline" color="gray">
                {item.from === 'owner' ? 'You' : item.by}
              </Badge>
            )}
            {item.status === 'approved' && (
              <Badge size="sm" color="green">
                {item.appliedRev ? `Approved · revision ${item.appliedRev}` : 'Approved'}
              </Badge>
            )}
            {item.status === 'rejected' && (
              <Badge size="sm" color="gray">
                Rejected
              </Badge>
            )}
          </Group>
        )}
        <Text size="sm" fw={500} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {item.text}
        </Text>
        {item.evidence && <Labelled label="Why">{item.evidence}</Labelled>}
        {item.measure && <Labelled label="Will show in">{item.measure}</Labelled>}
        {change && (
          <Box>
            <Text size="xs" c="dimmed" mb={4}>
              {change.before === null ? 'Added to its instructions' : change.after ? 'Changed in its instructions' : 'Taken out of its instructions'}
            </Text>
            <div className="am-review-diff">
              {lines.map((l, i) =>
                l.type === 'fold' ? (
                  <div key={i} data-type="fold">
                    {l.count} line{l.count === 1 ? '' : 's'} the same
                  </div>
                ) : (
                  <div key={i} data-type={l.type}>
                    <span aria-hidden>{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>
                    {l.text || ' '}
                  </div>
                ),
              )}
            </div>
          </Box>
        )}
        {item.review && (
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
            <Text span fw={600} c={item.review.verdict === 'yes' ? 'green' : 'red'}>
              {item.review.by} says {item.review.verdict}:
            </Text>{' '}
            {item.review.reason}
          </Text>
        )}
        {item.note && <Labelled label="You said">{item.note}</Labelled>}
        {item.status === 'proposed' && (
          <>
            {!change && (
              <Text size="xs" c="dimmed">
                No exact wording given: approving tells the loop to make the change.
              </Text>
            )}
            <TextInput
              size="xs"
              placeholder="Note (optional)"
              aria-label="Note"
              value={note}
              maxLength={RETRO_LIMITS.note}
              onChange={(e) => setNote(e.currentTarget.value)}
            />
            <Group gap="xs">
              <Button
                size="xs"
                leftSection={<IconCheck size={14} />}
                loading={busy === 'approve'}
                disabled={busy !== null}
                onClick={() => void decide('approve')}
              >
                Approve
              </Button>
              <Button
                size="xs"
                variant="default"
                leftSection={<IconX size={14} />}
                loading={busy === 'reject'}
                disabled={busy !== null}
                onClick={() => void decide('reject')}
              >
                Reject
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Paper>
  );
}

/** The loop's column: who, over what time, and its summary, cut short until opened. */
function LoopCell({ retro }: { retro: Retro }) {
  const [open, setOpen] = useState(false);
  const waiting = retroWaiting([retro]);
  const { summary } = retro;
  const long = !!summary && [summary.workedOn, summary.successes, summary.failures].some((t) => t.length > 120 || t.includes('\n'));
  const clamp = long && !open ? 3 : undefined;
  return (
    <Stack gap={6}>
      <Anchor component={Link} to={`/loops?id=${encodeURIComponent(retro.loop)}`} fw={600} style={{ overflowWrap: 'anywhere' }}>
        {retro.loopName}
      </Anchor>
      {waiting > 0 && <Badge color="orange">{waiting} to decide</Badge>}
      {summary ? (
        <>
          <Text size="xs" c="dimmed">
            {retro.from ? `${when(retro.from)} to ${when(retro.to)}` : `Up to ${when(retro.to)}`}
          </Text>
          <Labelled label="Worked on" clamp={clamp}>
            {summary.workedOn}
          </Labelled>
          <Labelled label="Successes" clamp={clamp}>
            {summary.successes}
          </Labelled>
          <Labelled label="Failures" clamp={clamp}>
            {summary.failures}
          </Labelled>
          {long && (
            <Anchor component="button" type="button" size="xs" aria-expanded={open} style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(!open)}>
              {open ? 'Show less' : 'Show all'}
            </Anchor>
          )}
        </>
      ) : (
        <Text size="sm" c="dimmed">
          This loop hasn't sent its summary.
        </Text>
      )}
      {retro.corrections.map((c, i) => (
        <Alert key={i} variant="light" color="yellow" p="xs">
          <Labelled label={`${c.by} corrects`}>{c.text}</Labelled>
        </Alert>
      ))}
    </Stack>
  );
}

/** A row per loop, a column per kind, a panel per item. On narrow screens each row stacks (styles.css). */
function RetroTable({ retros, onChanged }: { retros: Retro[]; onChanged: () => void }) {
  return (
    <Table className="am-retro-table" layout="fixed" withTableBorder withColumnBorders verticalSpacing="sm" stickyHeader stickyHeaderOffset="var(--app-shell-header-offset, 0px)">
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Loop</Table.Th>
          {RETRO_KINDS.map((kind) => (
            <Table.Th key={kind}>
              <Badge variant="light" color={KIND_COLOR[kind]}>
                {RETRO_KIND_LABEL[kind]}
              </Badge>
            </Table.Th>
          ))}
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {retros.map((retro) => (
          <Table.Tr key={retro.id}>
            <Table.Td>
              <LoopCell retro={retro} />
            </Table.Td>
            {RETRO_KINDS.map((kind) => {
              const items = retro.items.filter((i) => i.kind === kind);
              return (
                <Table.Td key={kind} data-empty={items.length === 0 || undefined}>
                  <Stack gap="xs">
                    <Badge className="am-retro-kind" variant="light" color={KIND_COLOR[kind]}>
                      {RETRO_KIND_LABEL[kind]}
                    </Badge>
                    {items.length === 0 && (
                      <Text size="sm" c="dimmed">
                        Nothing
                      </Text>
                    )}
                    {items.map((i) => (
                      <ItemCard key={i.id} retro={retro} item={i} onChanged={onChanged} />
                    ))}
                  </Stack>
                </Table.Td>
              );
            })}
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function NewItem({ loops, day, onClose, onSaved }: { loops: { value: string; label: string }[]; day: string; onClose: () => void; onSaved: () => void }) {
  const [loop, setLoop] = useState<string | null>(loops.length === 1 ? loops[0]!.value : null);
  const [kind, setKind] = useState<RetroKind>('improve');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!loop || !text.trim()) return;
    setBusy(true);
    try {
      await api.addRetroItem({ loop, day, kind, text: text.trim() });
      notifySuccess('Added, and the loop is told');
      onSaved();
    } catch (e) {
      notifyError(e, "Couldn't add it");
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>Add your own item</Text>}>
      <Stack gap="sm">
        <Select label="Loop" data={loops} value={loop} onChange={setLoop} searchable />
        <SegmentedControl data={RETRO_KINDS.map((k) => ({ value: k, label: RETRO_KIND_LABEL[k] }))} value={kind} onChange={(v) => setKind(v as RetroKind)} />
        <Textarea label="What" value={text} maxLength={RETRO_LIMITS.text} autosize minRows={3} onChange={(e) => setText(e.currentTarget.value)} />
        <Text size="xs" c="dimmed">
          {kind === 'keep' ? 'The loop is told not to propose dropping it.' : 'The loop proposes the exact rule change in its next retro, for you to approve.'}
        </Text>
        <Group justify="flex-end">
          <Button loading={busy} disabled={!loop || !text.trim()} onClick={() => void save()}>
            Add
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

const EVERY = [12, 24, 48, 72, 168, 336];
const COVERS = [12, 24, 48, 72, 168, 336];
const SINCE_LAST = 'last';

/** As a datetime-local input takes it. */
const localInput = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

function tomorrowAtSix(): Date {
  const d = new Date();
  d.setHours(6, 0, 0, 0);
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  return d;
}

/** How often, from when, and how much time each covers. Saving over a schedule replaces its next event. */
function ScheduleForm({ project, next, onClose, onSaved }: { project: string; next: CalendarEventView | undefined; onClose: () => void; onSaved: () => void }) {
  const [every, setEvery] = useState(String(next?.everyHours ?? 24));
  const [covers, setCovers] = useState(next?.coversHours ? String(next.coversHours) : SINCE_LAST);
  const [first, setFirst] = useState(localInput(next ? new Date(next.startsAt) : tomorrowAtSix()));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.createCalendarEvent({
        kind: 'retro',
        project,
        title: `${project} retro`,
        everyHours: Number(every),
        startsAt: new Date(first).toISOString(),
        ...(covers === SINCE_LAST ? {} : { coversHours: Number(covers) }),
      });
      if (next) await api.endCalendarEvent(next.id, true);
      notifySuccess('Schedule saved');
      onSaved();
    } catch (e) {
      notifyError(e, "Couldn't save the schedule");
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>Retro schedule for {project}</Text>}>
      <Stack gap="sm">
        <Select
          label="How often"
          data={EVERY.map((h) => ({ value: String(h), label: `Every ${hoursSpan(h)}` }))}
          value={every}
          onChange={(v) => v && setEvery(v)}
          allowDeselect={false}
        />
        <TextInput type="datetime-local" label={next ? 'Next one' : 'First one'} value={first} onChange={(e) => setFirst(e.currentTarget.value)} />
        <Select
          label="Each one covers"
          data={[{ value: SINCE_LAST, label: "Since the loop's last retro" }, ...COVERS.map((h) => ({ value: String(h), label: `The last ${hoursSpan(h)}` }))]}
          value={covers}
          onChange={(v) => v && setCovers(v)}
          allowDeselect={false}
        />
        <Group justify="flex-end">
          <Button loading={busy} disabled={!first} onClick={() => void save()}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

const RANGES = [
  ['1', 'Last day'],
  ['3', 'Last 3 days'],
  ['7', 'Last week'],
  ['14', 'Last 2 weeks'],
  ['custom', 'Pick dates'],
] as const;

/** Asks every loop for a retro now, over the time picked. */
function StartNow({ project, onClose, onSaved }: { project: string; onClose: () => void; onSaved: () => void }) {
  const [range, setRange] = useState('1');
  const [opened] = useState(() => Date.now());
  const [from, setFrom] = useState(localInput(new Date(opened - 86_400_000)));
  const [to, setTo] = useState(localInput(new Date(opened)));
  const [busy, setBusy] = useState(false);
  const custom = range === 'custom';
  const wrong = custom && (!from || !to || from >= to);
  const start = async () => {
    setBusy(true);
    try {
      await api.createCalendarEvent({
        kind: 'retro',
        project,
        title: `${project} retro`,
        coversFrom: custom ? new Date(from).toISOString() : new Date(Date.now() - Number(range) * 86_400_000).toISOString(),
        ...(custom ? { coversTo: new Date(to).toISOString() } : {}),
      });
      notifySuccess('Every loop is asked for its retro at its next run');
      onSaved();
    } catch (e) {
      notifyError(e, "Couldn't start it");
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>Start a retro for {project}</Text>}>
      <Stack gap="sm">
        <Select
          label="Dev time to cover"
          data={RANGES.map(([value, label]) => ({ value, label }))}
          value={range}
          onChange={(v) => v && setRange(v)}
          allowDeselect={false}
        />
        {custom && (
          <Group grow>
            <TextInput type="datetime-local" label="From" value={from} onChange={(e) => setFrom(e.currentTarget.value)} />
            <TextInput type="datetime-local" label="To" value={to} onChange={(e) => setTo(e.currentTarget.value)} />
          </Group>
        )}
        <Group justify="flex-end">
          <Button loading={busy} disabled={wrong} onClick={() => void start()}>
            Start
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** The schedule: a repeating event on the Events tab that asks each loop for its retro. */
function Schedule({ project, events, onChanged }: { project: string; events: CalendarEventView[]; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [busy, setBusy] = useState(false);
  const mine = events.filter((e) => e.kind === 'retro' && e.project?.toLowerCase() === project.toLowerCase() && !calendarOver(e, Date.now()));
  const on = mine.filter((e) => e.status === 'active');
  const next = mine.find((e) => e.status === 'upcoming');
  const stop = async () => {
    setBusy(true);
    try {
      await api.endCalendarEvent(next!.id, true);
    } catch (e) {
      notifyError(e, "Couldn't stop it");
    }
    setBusy(false);
    onChanged();
  };
  return (
    <Paper withBorder p="sm" radius="md">
      {on.map((e) => {
        const missing = e.participants.filter((p) => p.state !== 'ready').map((p) => p.name);
        return (
          <Text key={e.id} size="sm" mb="xs">
            Asked {when(e.startsAt)}
            {e.coversFrom && `, for ${when(e.coversFrom)} to ${e.coversTo ? when(e.coversTo) : 'now'}`}: {e.participants.length - missing.length} of{' '}
            {e.participants.length} sent.
            {missing.length > 0 && ` Still to come: ${missing.join(', ')}.`}
          </Text>
        );
      })}
      <Group gap="sm">
        <Text size="sm" c="dimmed">
          {next
            ? `${next.everyHours ? `Every ${hoursSpan(next.everyHours)}, next` : 'Next'} ${when(next.startsAt)}. Each covers ${next.coversHours ? `the last ${hoursSpan(next.coversHours)}` : "the time since the loop's last one"}.`
            : 'No schedule: loops send a retro only when their own instructions say so.'}
        </Text>
        <Button size="xs" onClick={() => setStarting(true)}>
          Start one now
        </Button>
        <Button size="xs" variant="default" onClick={() => setEditing(true)}>
          {next ? 'Change schedule' : 'Set a schedule'}
        </Button>
        {next && (
          <Button size="xs" variant="subtle" color="red" loading={busy} onClick={() => void stop()}>
            Stop schedule
          </Button>
        )}
      </Group>
      {starting && (
        <StartNow
          project={project}
          onClose={() => setStarting(false)}
          onSaved={() => {
            setStarting(false);
            onChanged();
          }}
        />
      )}
      {editing && (
        <ScheduleForm
          project={project}
          next={next}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            onChanged();
          }}
        />
      )}
    </Paper>
  );
}

export function RetrosPage() {
  const { data, error, updatedAt, refresh } = usePolling('retros', load, { intervalMs: 20_000 });
  const loops = usePolling('loops', loadLoops, { intervalMs: 60_000 });
  const events = usePolling('calendar', loadEvents, { intervalMs: 30_000 });
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);

  const retros = data?.retros ?? [];
  const allLoops = loops.data?.loops ?? [];
  // Loops come latest run first, so the busiest project leads.
  const projects = [...new Set([...retros.map((r) => r.project), ...allLoops.flatMap((l) => (l.project ? [l.project] : []))])];
  const project = params.get('project') ?? projects[0] ?? null;
  const mine = retros.filter((r) => r.project === project);
  const days = [...new Set([...mine.map((r) => r.day), today()])].sort().reverse();
  const picked = params.get('day');
  const day = picked && days.includes(picked) ? picked : (mine[0]?.day ?? today());
  const shown = mine.filter((r) => r.day === day);
  const older = mine.filter((r) => r.day !== day && retroWaiting([r]) > 0);
  const pick = (change: Record<string, string>) => setParams({ ...(project ? { project } : {}), day, ...change }, { replace: true });
  const loopOptions = allLoops.filter((l) => l.project === project).map((l) => ({ value: l.id, label: l.title || l.name }));

  return (
    <>
      <PageHeader title="Retro">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        {projects.length > 0 && (
          <Select
            aria-label="Project"
            data={projects}
            value={project}
            onChange={(v) => v && setParams({ project: v }, { replace: true })}
            allowDeselect={false}
          />
        )}
        <Select
          aria-label="Day"
          w={280}
          data={days.map((d) => {
            const n = retroWaiting(mine.filter((r) => r.day === d));
            return { value: d, label: `${dayName(d)}${n ? ` · ${n} to decide` : ''}` };
          })}
          value={day}
          onChange={(v) => v && pick({ day: v })}
          allowDeselect={false}
        />
        <Button leftSection={<IconPlus size={16} />} disabled={loopOptions.length === 0} onClick={() => setAdding(true)}>
          Add your own
        </Button>
      </PageHeader>
      {error && !data ? (
        <LoadError message={error.message} onRetry={refresh} />
      ) : !data ? (
        <TableSkeleton rows={5} />
      ) : (
        <Stack gap="sm">
          {project && events.data && <Schedule key={project} project={project} events={events.data.events} onChanged={events.refresh} />}
          {older.length > 0 && (
            <Text size="sm" c="dimmed">
              Also waiting for you:{' '}
              {[...new Set(older.map((r) => r.day))].map((d) => (
                <Anchor key={d} component="button" size="sm" mr="xs" onClick={() => pick({ day: d })}>
                  {dayName(d)}
                </Anchor>
              ))}
            </Text>
          )}
          <Title order={2} size="h4">
            {dayName(day)}
          </Title>
          {shown.length === 0 && (
            <EmptyState title="No retros this day">
              Each loop sends what it worked on, its successes and failures, and what to add, keep, drop or improve. Approve a change here and the loop's
              instructions are updated.
            </EmptyState>
          )}
          {shown.length > 0 && (
            <RetroTable
              retros={[...shown].sort(
                (a, b) => retroWaiting([b]) - retroWaiting([a]) || a.loopName.localeCompare(b.loopName) || b.to.localeCompare(a.to),
              )}
              onChanged={refresh}
            />
          )}
        </Stack>
      )}
      {adding && (
        <NewItem
          loops={loopOptions}
          day={day}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            refresh();
          }}
        />
      )}
    </>
  );
}

// Auto-close on the Feedback tab: close many requests at once. You pick what to close (older than a
// time, what's on this page, everything the tabs and filters show, or everything not done), and
// which kinds (waiting on you, in progress); before anything closes, a summary breaks the choice down
// by status, game and agent, with the oldest and newest, and lists the first few titles.

import { FEEDBACK_DONE_STATUSES, FEEDBACK_STATUS_LABEL, LIMITS, type Feedback, type FeedbackStatus } from '@agent-manager-delux/shared';
import { Alert, Badge, Button, Checkbox, Group, Modal, NumberInput, Paper, Radio, Select, SimpleGrid, Stack, Text, Textarea } from '@mantine/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { plural } from '../lib/labels';
import { notifyError, notifySuccess } from '../lib/notify';
import { RelativeTime } from './Time';
import { FEEDBACK_STATUS_COLOR } from './FeedbackProgress';

type Scope = 'older' | 'page' | 'shown' | 'all';
type Unit = 'hours' | 'days' | 'weeks';
type AgeBy = 'updated' | 'created';

const UNIT_MS: Record<Unit, number> = { hours: 3_600_000, days: 86_400_000, weeks: 7 * 86_400_000 };
const PREVIEW = 8;

/** Label and count, most first, then A to Z. */
function tally(list: readonly Feedback[], pick: (f: Feedback) => string): [string, number][] {
  const m = new Map<string, number>();
  for (const f of list) m.set(pick(f), (m.get(pick(f)) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function Breakdown({ title, rows, max = 6 }: { title: string; rows: [string, number][]; max?: number }) {
  const rest = rows.slice(max).reduce((n, [, c]) => n + c, 0);
  return (
    <Stack gap={2}>
      <Text size="xs" fw={600} c="dimmed" tt="uppercase">
        {title}
      </Text>
      {rows.slice(0, max).map(([label, n]) => (
        <Group key={label} justify="space-between" gap="xs" wrap="nowrap">
          <Text size="sm" truncate>
            {label}
          </Text>
          <Text size="sm" fw={600} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {n}
          </Text>
        </Group>
      ))}
      {rest > 0 && (
        <Text size="xs" c="dimmed">
          and {rest} more in {plural(rows.length - max, 'other')}
        </Text>
      )}
    </Stack>
  );
}

export function AutoCloseFeedback({
  opened,
  onClose,
  everything,
  shown,
  onPage,
  filtered,
  projects,
  initialProject,
  now,
  onClosed,
}: {
  opened: boolean;
  onClose: () => void;
  /** Every request the page has, whatever the tabs and filters. */
  everything: readonly Feedback[];
  /** What the status tab and filters show, on every page. */
  shown: readonly Feedback[];
  /** What's on screen now: the current page of each section. */
  onPage: readonly Feedback[];
  /** Whether a tab or filter narrows `shown`. */
  filtered: boolean;
  /** The games to pick from, and the one the page is filtered to. */
  projects: readonly string[];
  initialProject: string | null;
  now: string;
  /** What was closed, and a line saying so (shown with an Undo). */
  onClosed: (closed: Feedback[], message: string) => void;
}) {
  const [scope, setScope] = useState<Scope>('older');
  const [amount, setAmount] = useState<number>(7);
  const [unit, setUnit] = useState<Unit>('days');
  const [ageBy, setAgeBy] = useState<AgeBy>('updated');
  const [waiting, setWaiting] = useState(true);
  const [progress, setProgress] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [project, setProject] = useState<string | null>(initialProject);
  // Opening it again starts on the page's game filter.
  useEffect(() => {
    if (opened) setProject(initialProject);
  }, [opened, initialProject]);

  const notDone = (f: Feedback) => !FEEDBACK_DONE_STATUSES.includes(f.status);
  const kindOk = (f: Feedback) => (f.status === 'open' ? waiting : progress);

  const picked = useMemo(() => {
    // Older than and All look at every request; This page and Everything shown follow the tab and filters.
    const base = scope === 'all' || scope === 'older' ? everything : scope === 'page' ? onPage : shown;
    let list = base.filter((f) => notDone(f) && kindOk(f) && (!project || f.project === project));
    if (scope === 'older') {
      const cutoff = new Date(new Date(now).getTime() - Math.max(0, amount || 0) * UNIT_MS[unit]).toISOString();
      list = list.filter((f) => (ageBy === 'updated' ? f.updatedAt : f.createdAt) < cutoff);
    }
    return [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    // kindOk and notDone read waiting/progress, listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, amount, unit, ageBy, waiting, progress, project, everything, shown, onPage, now]);

  const byStatus = tally(picked, (f) => f.status);
  const byGame = tally(picked, (f) => f.project || 'No game');
  const byAgent = tally(picked, (f) => f.agentName);
  const oldest = picked[0];
  const newest = picked[picked.length - 1];

  async function run() {
    setBusy(true);
    const closed: Feedback[] = [];
    let skipped = 0;
    try {
      // The API takes a few hundred at once.
      for (let i = 0; i < picked.length; i += LIMITS.feedbackCloseMany) {
        const res = await api.closeManyFeedback({ ids: picked.slice(i, i + LIMITS.feedbackCloseMany).map((f) => f.id), note: note.trim() || null });
        closed.push(...res.closed);
        skipped += res.skipped.length;
      }
      const message = `Closed ${plural(closed.length, 'request')}${skipped ? ` (${skipped} were done or gone already)` : ''}`;
      if (closed.length) onClosed(closed, message);
      else notifySuccess(message);
      setNote('');
      onClose();
    } catch (e) {
      if (closed.length) onClosed(closed, `Closed ${plural(closed.length, 'request')}`);
      notifyError(e, closed.length ? `Closed ${closed.length}, then couldn't close the rest` : "Couldn't close the requests");
    } finally {
      setBusy(false);
    }
  }

  const scopeHint: Record<Scope, string> = {
    older: 'Across all open feedback, whatever the tab and filters.',
    page: "Only the cards and rows on screen now, on each section's current page.",
    shown: filtered ? 'Every page of what the current tab and filters show.' : 'Every page of the tab (no filters are set).',
    all: 'Ignores the tabs and filters.',
  };

  return (
    <Modal opened={opened} onClose={onClose} title={<Text fw={600}>Auto-close feedback</Text>} size="lg">
      <Stack gap="md">
        <Radio.Group label="What to close" value={scope} onChange={(v) => setScope(v as Scope)}>
          <Stack gap={8} mt={6}>
            <Radio value="older" label="Older than" />
            {scope === 'older' && (
              <Group gap="xs" ml={28} wrap="wrap">
                <NumberInput size="xs" w={80} min={0} max={9999} value={amount} onChange={(v) => setAmount(typeof v === 'number' ? v : Number(v) || 0)} aria-label="How long" />
                <Select
                  size="xs"
                  w={100}
                  data={[
                    { value: 'hours', label: 'hours' },
                    { value: 'days', label: 'days' },
                    { value: 'weeks', label: 'weeks' },
                  ]}
                  value={unit}
                  onChange={(v) => v && setUnit(v as Unit)}
                  allowDeselect={false}
                  aria-label="Unit"
                />
                <Select
                  size="xs"
                  w={190}
                  data={[
                    { value: 'updated', label: 'since it last changed' },
                    { value: 'created', label: 'since it was asked' },
                  ]}
                  value={ageBy}
                  onChange={(v) => v && setAgeBy(v as AgeBy)}
                  allowDeselect={false}
                  aria-label="Measured from"
                />
              </Group>
            )}
            <Radio value="page" label="This page" />
            <Radio value="shown" label={filtered ? 'Everything the tab and filters show' : 'Everything shown'} />
            <Radio value="all" label="All open feedback" />
            <Text size="xs" c="dimmed">
              {scopeHint[scope]}
            </Text>
          </Stack>
        </Radio.Group>

        <Select
          label="Project"
          placeholder="All projects"
          data={[...projects]}
          value={project}
          onChange={setProject}
          clearable
          searchable
          w={260}
        />

        <Group gap="lg">
          <Checkbox label="Waiting on you" checked={waiting} onChange={(e) => setWaiting(e.currentTarget.checked)} />
          <Checkbox label="In progress" checked={progress} onChange={(e) => setProgress(e.currentTarget.checked)} />
        </Group>

        <Textarea
          label="Why you're closing them"
          description="Saved on each request as its closing note, and shown under it in Done."
          placeholder="Auto-closed by you"
          value={note}
          onChange={(e) => setNote(e.currentTarget.value)}
          maxLength={LIMITS.feedbackAnswerLength}
          autosize
          minRows={2}
          maxRows={5}
        />

        <Paper withBorder p="md" radius="md">
          {!oldest || !newest ? (
            <Text size="sm" c="dimmed">
              Nothing matches: no request would close.
            </Text>
          ) : (
            <Stack gap="sm">
              <Group justify="space-between" align="baseline" wrap="wrap">
                <Text fw={600}>{plural(picked.length, 'request')} will close</Text>
                <Text size="xs" c="dimmed" component="div">
                  Asked <RelativeTime iso={oldest.createdAt} span size="xs" /> to <RelativeTime iso={newest.createdAt} span size="xs" />
                </Text>
              </Group>
              <Group gap={6}>
                {byStatus.map(([status, n]) => (
                  <Badge key={status} variant="light" color={FEEDBACK_STATUS_COLOR[status as FeedbackStatus]} tt="none">
                    {FEEDBACK_STATUS_LABEL[status as FeedbackStatus]}: {n}
                  </Badge>
                ))}
              </Group>
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
                <Breakdown title="By game" rows={byGame} />
                <Breakdown title="By agent" rows={byAgent} />
              </SimpleGrid>
              <Stack gap={2}>
                <Text size="xs" fw={600} c="dimmed" tt="uppercase">
                  Oldest first
                </Text>
                {picked.slice(0, PREVIEW).map((f) => (
                  <Text key={f.id} size="sm" truncate>
                    {f.title}{' '}
                    <Text span size="xs" c="dimmed">
                      · {f.project || f.agentName}
                    </Text>
                  </Text>
                ))}
                {picked.length > PREVIEW && (
                  <Text size="xs" c="dimmed">
                    and {picked.length - PREVIEW} more
                  </Text>
                )}
              </Stack>
            </Stack>
          )}
        </Paper>

        {picked.some((f) => f.status === 'open') && (
          <Alert color="yellow" variant="light" icon={<IconAlertTriangle size={16} />}>
            Requests waiting on you close unanswered. Their agents aren&apos;t told; they see it closed when they next check. You can reopen any of them from Done.
          </Alert>
        )}

        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button color="red" onClick={run} loading={busy} disabled={picked.length === 0}>
            Close {plural(picked.length, 'request')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

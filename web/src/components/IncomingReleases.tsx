// Incoming releases, on the Releases tab: the releases the person asked for (Request one now, in
// Release settings), and those the game's cadence says are due (its scheduled time passed, or enough
// stories), that haven't gone out yet, each with where it is and when it should be out
// (shared/src/incomingRelease.ts). One disappears once its release is announced. Cancel, on a
// requested one, after a confirmation, takes the request back: its task is dropped and those asked
// are told not to release.

import { TASK_STATUS_LABEL, type IncomingRelease } from '@agent-manager-delux/shared';
import { Anchor, Badge, Button, Group, Paper, Popover, Stack, Text, Tooltip } from '@mantine/core';
import { IconRocket, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { taskPath } from '../lib/tasks';
import { formatAbsolute, formatStamp, useSince } from '../lib/time';
import { RelativeTime } from './Time';

const STAGE_COLOR = { waiting: 'blue', releasing: 'orange', blocked: 'red' } as const;

function span(ms: number): string {
  const m = Math.max(1, Math.round(Math.abs(ms) / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.round(h / 24)}d`;
}

/** "in 35m", or "35m late" once the time has passed (from the time since it, negative before). */
const untilOrLate = (since: number): string => (since < 0 ? `in ${span(since)}` : `${span(since)} late`);

function stageText(item: IncomingRelease): string {
  if (!item.request && item.stage === 'waiting') {
    if (!item.pickup) return 'Waiting for a session';
    return item.pickup.running ? `${item.pickup.loop} is running` : `Due at ${item.pickup.loop}'s next run`;
  }
  if (item.stage === 'releasing') return `Being released${item.task?.agentName ? ` by ${item.task.agentName}` : ''}`;
  if (item.stage === 'blocked') return 'Blocked';
  if (!item.pickup) return 'Waiting for a session';
  return item.pickup.running ? `${item.pickup.loop} is running` : `Waiting for ${item.pickup.loop}`;
}

/** Who a cancel tells not to release, as the confirmation says it. */
function whoIsTold(item: IncomingRelease): string {
  const on = item.stage === 'releasing' && item.task?.agentName ? `${item.task.agentName}, which is on it` : null;
  const asked = item.pickup?.lead ? item.pickup.loop : 'the lead loop (or a session, without one)';
  return on ? `${on}, and ${asked}` : asked;
}

function CancelButton({ item, onCancelled }: { item: IncomingRelease; onCancelled: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const cancel = async () => {
    setBusy(true);
    try {
      const res = await api.cancelReleaseRequest(item.game);
      notifySuccess(res.delivery);
      setOpen(false);
    } catch (e) {
      notifyError(e, "Couldn't cancel the release");
    } finally {
      setBusy(false);
      onCancelled();
    }
  };
  return (
    <Popover opened={open} onChange={setOpen} position="bottom-end" withArrow shadow="md" width={280}>
      <Popover.Target>
        <Button size="compact-xs" variant="subtle" color="red" leftSection={<IconX size={12} />} onClick={() => setOpen((o) => !o)} mt={6}>
          Cancel
        </Button>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="xs">
          <Text size="sm" fw={600}>
            Cancel the release of {item.game}?
          </Text>
          <Text size="xs" c="dimmed">
            {item.task ? `${item.task.key} is dropped, and ` : ''}
            {whoIsTold(item)} {item.stage === 'releasing' && item.task?.agentName ? 'are' : 'is'} told not to release.
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button size="xs" variant="default" onClick={() => setOpen(false)} disabled={busy}>
              Keep it
            </Button>
            <Button size="xs" color="red" onClick={() => void cancel()} loading={busy}>
              Cancel release
            </Button>
          </Group>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

function IncomingCard({ item, onCancelled }: { item: IncomingRelease; onCancelled: () => void }) {
  const until = useSince(item.eta, untilOrLate);
  const late = until.endsWith('late');
  return (
    <Paper withBorder radius="md" p="sm" style={{ borderLeft: '4px solid var(--mantine-color-orange-6)' }}>
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Stack gap={4} style={{ flex: '1 1 320px', minWidth: 0 }}>
          <Group gap="xs" wrap="wrap">
            <IconRocket size={16} color="var(--mantine-color-orange-6)" />
            <Text fw={600}>{item.game}</Text>
            {item.next && (
              <Badge variant="light" color="gray" tt="none">
                {item.next}
              </Badge>
            )}
            <Badge variant="light" color={STAGE_COLOR[item.stage]} tt="none">
              {stageText(item)}
            </Badge>
          </Group>
          <Text size="xs" c="dimmed">
            {item.request ? (
              <>
                Asked for <RelativeTime iso={item.request.at} size="xs" c="dimmed" />
              </>
            ) : item.dueSince ? (
              <>
                Scheduled for{' '}
                <Tooltip label={formatAbsolute(item.dueSince)}>
                  <span>{formatStamp(item.dueSince)}</span>
                </Tooltip>
              </>
            ) : (
              'Due by its story count'
            )}
            {item.task && (
              <>
                {' · '}
                <Anchor component={Link} to={taskPath(item.game, item.task.key)} size="xs">
                  {item.task.key}
                </Anchor>{' '}
                {TASK_STATUS_LABEL[item.task.status].toLowerCase()}
              </>
            )}
            {` · ${item.storiesSince} ${item.storiesSince === 1 ? 'story' : 'stories'} since the last release`}
          </Text>
          <Text size="xs" c="dimmed">
            {item.basis}
          </Text>
        </Stack>
        <Stack gap={0} align="flex-end">
          <Text size="xs" c="dimmed">
            Expected
          </Text>
          {item.eta ? (
            <>
              <Tooltip label={formatAbsolute(item.eta)}>
                <Text fw={700} size="lg">
                  {formatStamp(item.eta)}
                </Text>
              </Tooltip>
              <Text size="xs" c={late ? 'orange' : 'dimmed'} fw={late ? 600 : undefined}>
                {until}
              </Text>
            </>
          ) : (
            <Text fw={600} c="dimmed">
              No estimate
            </Text>
          )}
          {item.request && <CancelButton item={item} onCancelled={onCancelled} />}
        </Stack>
      </Group>
    </Paper>
  );
}

export function IncomingReleases({ items, onCancelled }: { items: readonly IncomingRelease[]; onCancelled: () => void }) {
  if (!items.length) return null;
  return (
    <Stack gap="xs">
      <Text fw={600} size="sm">
        {items.length === 1 ? 'Incoming release' : `Incoming releases (${items.length})`}
      </Text>
      {items.map((i) => (
        <IncomingCard key={i.game} item={i} onCancelled={onCancelled} />
      ))}
    </Stack>
  );
}

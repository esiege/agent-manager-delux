// Incoming releases, on the Releases tab: the releases the person asked for (Request one now, in
// Release settings) that haven't gone out yet, each with where it is and when it should be out
// (shared/src/incomingRelease.ts). One disappears once its release is announced.

import { TASK_STATUS_LABEL, type IncomingRelease } from '@agent-manager-delux/shared';
import { Anchor, Badge, Group, Paper, Stack, Text, Tooltip } from '@mantine/core';
import { IconRocket } from '@tabler/icons-react';
import { Link } from 'react-router';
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
  if (item.stage === 'releasing') return `Being released${item.task?.agentName ? ` by ${item.task.agentName}` : ''}`;
  if (item.stage === 'blocked') return 'Blocked';
  if (!item.pickup) return 'Waiting for a session';
  return item.pickup.running ? `${item.pickup.loop} is running` : `Waiting for ${item.pickup.loop}`;
}

function IncomingCard({ item }: { item: IncomingRelease }) {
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
            Asked for <RelativeTime iso={item.request.at} size="xs" c="dimmed" />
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
        </Stack>
      </Group>
    </Paper>
  );
}

export function IncomingReleases({ items }: { items: readonly IncomingRelease[] }) {
  if (!items.length) return null;
  return (
    <Stack gap="xs">
      <Text fw={600} size="sm">
        {items.length === 1 ? 'Incoming release' : `Incoming releases (${items.length})`}
      </Text>
      {items.map((i) => (
        <IncomingCard key={i.game} item={i} />
      ))}
    </Stack>
  );
}

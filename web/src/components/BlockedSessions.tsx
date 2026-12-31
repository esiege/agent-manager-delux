// The sessions stopped on a prompt, waiting on you: which session, its task, what it asks, how long
// it has waited, and the buttons to answer, the same as on the session's own page.

import { blockedOn, type BlockedSession } from '@agent-manager-delux/shared';
import { Anchor, Button, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { IconBell, IconHandStop } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { canNotify, noticesOn, setNotices, useBlocked } from '../hooks/useBlocked';
import { formatSpan } from '../lib/dashboard';
import { agentPath } from '../lib/labels';
import { taskPath } from '../lib/tasks';
import { useSince } from '../lib/time';
import { PermissionPrompts } from './PermissionPrompts';

/** The element Overview's blocked list has, for links that highlight it. */
export const BLOCKED_ID = 'blocked-sessions';

function Waited({ since }: { since: string }) {
  const span = useSince(since, formatSpan);
  return (
    <Text size="sm" fw={600} c="orange" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
      {!span || span === 'now' ? 'Just now' : `Waiting ${span}`}
    </Text>
  );
}

function BlockedRow({ b, onChange }: { b: BlockedSession; onChange?: () => void }) {
  const { refresh } = useBlocked();
  return (
    <Stack gap={6} px="md" py="sm" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
      <Group justify="space-between" gap="sm" wrap="nowrap" align="flex-start">
        <div style={{ minWidth: 0 }}>
          <Text size="sm" component="div" style={{ overflowWrap: 'anywhere' }}>
            <Anchor component={Link} to={agentPath(b.id)} fw={600} size="sm">
              {b.name || b.id}
            </Anchor>{' '}
            <Text span size="xs" c="dimmed">
              on {b.machine}
            </Text>
          </Text>
          {b.story && (
            <Text size="xs" c="dimmed" component="div" style={{ overflowWrap: 'anywhere' }}>
              {b.taskKey && b.project ? (
                <Anchor component={Link} to={taskPath(b.project, b.taskKey)} size="xs">
                  {b.story}
                </Anchor>
              ) : (
                b.story
              )}
            </Text>
          )}
        </div>
        <Waited since={b.since} />
      </Group>
      {b.permissions.length === 0 && <Text size="sm">{blockedOn(b)}</Text>}
      <PermissionPrompts
        bare
        brief
        agent={b}
        onChange={() => {
          refresh();
          onChange?.();
        }}
      />
    </Stack>
  );
}

/** Offers browser notifications until you choose, where a blocked session shows. */
function NotifyOffer() {
  const [asked, setAsked] = useState(() => !canNotify() || Notification.permission !== 'default');
  if (asked) return null;
  return (
    <Button
      size="compact-xs"
      variant="default"
      leftSection={<IconBell size={12} />}
      onClick={() => void setNotices(true).then(() => setAsked(noticesOn() || Notification.permission !== 'default'))}
    >
      Notify me in this browser
    </Button>
  );
}

/** All of them, longest waiting first, or only those in `only`. Nothing when there's none. */
export function BlockedSessions({ only, title, onChange, mb = 'lg' }: { only?: readonly string[]; title?: string; onChange?: () => void; mb?: string }) {
  const { list } = useBlocked();
  const shown = only ? list.filter((b) => only.includes(b.id)) : list;
  if (shown.length === 0) return null;
  return (
    <Paper
      withBorder
      radius="md"
      mb={mb}
      component="section"
      id={only ? undefined : BLOCKED_ID}
      aria-label="Sessions waiting on you"
      style={{ borderColor: 'var(--mantine-color-orange-filled)' }}
    >
      <Group justify="space-between" px="md" py="sm" gap="xs">
        <Group gap={8} wrap="nowrap">
          <IconHandStop size={18} color="var(--mantine-color-orange-filled)" aria-hidden />
          <Title order={2} size="h5">
            {title ?? (shown.length === 1 ? '1 session is stopped, waiting on you' : `${shown.length} sessions are stopped, waiting on you`)}
          </Title>
        </Group>
        <NotifyOffer />
      </Group>
      {shown.map((b) => (
        <BlockedRow key={b.id} b={b} onChange={onChange} />
      ))}
    </Paper>
  );
}

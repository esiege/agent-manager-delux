// Offline changes: the sync icon in the page's bottom-left corner and the list it opens. The icon shows
// while you're offline or changes wait, fail or just went out (or always, if Settings says so).

import { ActionIcon, Anchor, Badge, Button, Group, Indicator, Popover, Stack, Text, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCloudCheck, IconCloudOff, IconCloudUpload, IconCloudX, IconLoader2 } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  clearSent,
  discardAllFailed,
  discardChange,
  flushOffline,
  onOfflineSync,
  retryAll,
  retryChange,
  useOfflineState,
  type OfflineState,
  type QueuedChange,
} from '../lib/offlineQueue';
import { useAgo } from '../lib/time';

/** How long the icon stays after the last change went out. */
const SHOW_SENT_MS = 8000;

type Mood = 'offline' | 'failed' | 'syncing' | 'waiting' | 'synced';

function moodOf(state: OfflineState): Mood {
  if (state.items.some((item) => item.status === 'failed')) return 'failed';
  if (!state.online) return 'offline';
  if (state.syncing) return 'syncing';
  if (state.items.length > 0) return 'waiting';
  return 'synced';
}

/** One line on where things stand. */
export function offlineSummary(state: OfflineState): string {
  const waiting = state.items.filter((item) => item.status !== 'failed').length;
  const failed = state.items.length - waiting;
  const changes = (n: number) => `${n} change${n === 1 ? '' : 's'}`;
  const parts: string[] = [];
  if (!state.online) parts.push(waiting ? `Offline: ${changes(waiting)} waiting to send` : "Offline: changes you make are kept here and sent when you're back");
  else if (state.syncing) parts.push(`Sending ${changes(waiting)}…`);
  else if (waiting) parts.push(`${changes(waiting)} waiting: the manager can't be reached yet`);
  if (failed) parts.push(`${changes(failed)} turned down by the server`);
  if (parts.length === 0) parts.push(state.sent.length ? 'All changes sent' : 'Online, nothing waiting');
  return parts.join(' · ');
}

const MOOD_ICON = {
  offline: IconCloudOff,
  failed: IconCloudX,
  syncing: IconLoader2,
  waiting: IconCloudUpload,
  synced: IconCloudCheck,
} as const;

const MOOD_COLOR = { offline: 'gray', failed: 'red', syncing: 'blue', waiting: 'yellow', synced: 'teal' } as const;

function Ago({ iso }: { iso: string }) {
  return <>{useAgo(iso)}</>;
}

function QueuedRow({ item }: { item: QueuedChange }) {
  const color = item.status === 'failed' ? 'red' : item.status === 'sending' ? 'blue' : 'yellow';
  return (
    <Stack gap={2} className="am-offline-row" data-status={item.status}>
      <Group gap={6} wrap="nowrap" justify="space-between">
        <Text size="sm" fw={500} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {item.label}
        </Text>
        <Badge size="xs" variant="light" color={color} style={{ flexShrink: 0 }}>
          {item.status === 'failed' ? 'Failed' : item.status === 'sending' ? 'Sending' : 'Waiting'}
        </Badge>
      </Group>
      {item.detail && (
        <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
          {item.detail}
        </Text>
      )}
      <Text size="xs" c="dimmed">
        Made <Ago iso={item.queuedAt} />
        {item.file ? ` · file, ${Math.ceil(item.file.size / 1024)} KB` : ''}
        {item.attempts > 0 ? ` · tried ${item.attempts}×` : ''}
      </Text>
      {item.error && (
        <Text size="xs" c={item.status === 'failed' ? 'red' : 'dimmed'} style={{ overflowWrap: 'anywhere' }}>
          {item.error}
        </Text>
      )}
      <Group gap={6} mt={2}>
        <Button size="compact-xs" variant="light" disabled={item.status === 'sending'} onClick={() => void retryChange(item.id)}>
          {item.status === 'failed' ? 'Retry' : 'Send now'}
        </Button>
        <Button
          size="compact-xs"
          variant="subtle"
          color="red"
          disabled={item.status === 'sending'}
          onClick={() => {
            if (window.confirm(`Discard "${item.label}"? It was never sent and can't be brought back.`)) discardChange(item.id);
          }}
        >
          Discard
        </Button>
      </Group>
    </Stack>
  );
}

/** Every kept change, what went out lately, and buttons to retry or discard: in the icon's panel and in Settings. */
export function OfflineQueueList({ compact = false }: { compact?: boolean }) {
  const state = useOfflineState();
  const failed = state.items.filter((item) => item.status === 'failed').length;
  const sent = compact ? state.sent.slice(0, 5) : state.sent;
  return (
    <Stack gap="sm">
      <Text size="sm">{offlineSummary(state)}</Text>
      {state.items.length > 0 && (
        <Group gap={6}>
          <Button size="compact-xs" onClick={() => void retryAll()} loading={state.syncing} disabled={!state.online && failed === 0}>
            {failed ? 'Retry all' : 'Send now'}
          </Button>
          {failed > 0 && (
            <Button
              size="compact-xs"
              variant="subtle"
              color="red"
              onClick={() => {
                if (window.confirm(`Discard ${failed} failed change${failed === 1 ? '' : 's'}? They were never sent.`)) discardAllFailed();
              }}
            >
              Discard failed
            </Button>
          )}
        </Group>
      )}
      {state.items.length > 0 && (
        <Stack gap="xs" className="am-offline-list">
          {state.items.map((item) => (
            <QueuedRow key={item.id} item={item} />
          ))}
        </Stack>
      )}
      {sent.length > 0 && (
        <Stack gap={4}>
          <Group justify="space-between" gap="xs">
            <Text size="xs" fw={600} c="dimmed" tt="uppercase">
              Sent
            </Text>
            <Anchor component="button" type="button" size="xs" c="dimmed" onClick={clearSent}>
              Clear
            </Anchor>
          </Group>
          {sent.map((item) => (
            <Group key={item.id} gap={6} wrap="nowrap" justify="space-between">
              <Text size="xs" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <IconCloudCheck size={12} style={{ verticalAlign: -2, marginRight: 4 }} color="var(--mantine-color-teal-6)" />
                {item.label}
                {item.detail ? <Text span c="dimmed" size="xs">{` · ${item.detail}`}</Text> : null}
              </Text>
              <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                <Ago iso={item.sentAt} />
              </Text>
            </Group>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

/** The corner icon. Also says, once, when kept changes went out or were turned down. */
export function OfflineSyncCorner() {
  const state = useOfflineState();
  const [open, setOpen] = useState(false);
  const [, rerender] = useState(0);

  // Changes left from an earlier visit go out as soon as the page opens.
  useEffect(() => {
    void flushOffline();
  }, []);

  useEffect(
    () =>
      onOfflineSync(({ sent, failed }) => {
        if (sent) notifications.show({ color: 'teal', message: `Back online: ${sent} saved change${sent === 1 ? '' : 's'} sent.`, autoClose: 4000 });
        if (failed) {
          notifications.show({
            color: 'red',
            title: 'Some offline changes failed',
            message: `${failed} change${failed === 1 ? ' was' : 's were'} turned down. They're kept: open the sync icon in the bottom-left corner to retry or discard.`,
            autoClose: 10000,
          });
        }
      }),
    [],
  );

  // Hide the "all sent" check a little after the last change went out.
  const sinceSent = Date.now() - state.lastSentAt;
  useEffect(() => {
    if (sinceSent >= SHOW_SENT_MS) return;
    const timer = setTimeout(() => rerender((n) => n + 1), SHOW_SENT_MS - sinceSent + 50);
    return () => clearTimeout(timer);
  }, [sinceSent]);

  const mood = moodOf(state);
  const visible = open || state.settings.alwaysShowIcon || mood !== 'synced' || sinceSent < SHOW_SENT_MS;
  if (!visible) return null;

  const Icon = MOOD_ICON[mood];
  const count = state.items.length;
  return (
    <Popover opened={open} onChange={setOpen} position="top-start" width={340} shadow="md" withArrow>
      <Popover.Target>
        <Tooltip label={offlineSummary(state)} disabled={open} openDelay={300} position="top-start" multiline maw={280}>
          <Indicator label={count} size={16} color={MOOD_COLOR[mood]} disabled={count === 0} offset={4} className="am-offline-corner">
            <ActionIcon
              variant="default"
              radius="xl"
              size="lg"
              color={MOOD_COLOR[mood]}
              onClick={() => setOpen((o) => !o)}
              aria-label={`Offline changes: ${offlineSummary(state)}`}
              data-mood={mood}
            >
              <Icon size={18} stroke={1.75} color={`var(--mantine-color-${MOOD_COLOR[mood]}-6)`} className={mood === 'syncing' ? 'am-spin' : undefined} />
            </ActionIcon>
          </Indicator>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="sm">
          <Group justify="space-between" gap="xs">
            <Text fw={600} size="sm">
              Offline changes
            </Text>
            <Anchor component={Link} to="/settings#offline" size="xs" onClick={() => setOpen(false)}>
              Settings
            </Anchor>
          </Group>
          <div style={{ maxHeight: 360, overflowY: 'auto' }}>
            <OfflineQueueList compact />
          </div>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

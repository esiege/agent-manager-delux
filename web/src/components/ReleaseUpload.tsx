// A release's file on its way to Google Drive (shared/src/releaseUpload.ts): how far it is, its speed
// and the time left, with Cancel; Upload now for one that was cancelled or failed; and once it's up,
// how long it took. ReleaseUploadBadge is the same in a folded release's row.

import {
  releaseUploadActive,
  releaseUploadLeftMs,
  releaseUploadPercent,
  releaseUploadQuiet,
  type Release,
  type ReleaseUpload as Upload,
} from '@agent-manager-delux/shared';
import { Anchor, Badge, Button, Group, Loader, Paper, Progress, Stack, Text } from '@mantine/core';
import { IconCloudCheck, IconCloudOff, IconCloudUpload, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';
import { uploadLength, uploadSize } from '../lib/releaseUpload';
import { RelativeTime } from './Time';

export function ReleaseUploadBadge({ upload: u, now }: { upload: Upload; now: Date }) {
  if (u.state === 'done') return null;
  const quiet = releaseUploadQuiet(u, now);
  const active = releaseUploadActive(u) && !quiet;
  return (
    <Badge
      size="sm"
      variant="light"
      tt="none"
      color={u.state === 'failed' ? 'red' : active ? 'blue' : 'gray'}
      leftSection={active ? <Loader size={10} aria-hidden /> : undefined}
      style={{ flexShrink: 0 }}
    >
      {active
        ? `Uploading ${releaseUploadPercent(u)}%`
        : quiet
          ? `Upload waiting, ${releaseUploadPercent(u)}%`
          : u.state === 'failed'
            ? 'Upload failed'
            : 'Not uploaded'}
    </Badge>
  );
}

export function ReleaseUpload({ release: r, upload: u, now, onChanged }: { release: Release; upload: Upload; now: Date; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const say = async (want: 'stop' | 'go') => {
    setBusy(true);
    try {
      await api.setReleaseUpload({ id: r.id, run: u.run, want });
      onChanged();
    } catch (e) {
      notifyError(e, want === 'stop' ? "Couldn't cancel the upload" : "Couldn't start the upload");
    } finally {
      setBusy(false);
    }
  };
  if (u.state === 'done')
    return (
      <Group gap={6} wrap="wrap">
        <IconCloudCheck size={16} aria-hidden />
        <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
          <Anchor href={u.url} target="_blank" rel="noopener noreferrer" size="sm">
            {u.fileName}
          </Anchor>{' '}
          on Google Drive · {uploadSize(u.bytes)}, uploaded in {uploadLength(u.activeMs)}
        </Text>
      </Group>
    );

  const active = releaseUploadActive(u);
  const quiet = releaseUploadQuiet(u, now);
  const percent = releaseUploadPercent(u);
  const left = releaseUploadLeftMs(u);
  const title = quiet
    ? `Waiting for ${r.machine}`
    : u.state === 'waiting'
      ? 'Upload starting'
      : u.state === 'uploading'
        ? 'Uploading to Google Drive'
        : u.state === 'failed'
          ? 'Upload failed'
          : 'Upload cancelled';
  const facts = [
    `${uploadSize(u.sent)} of ${uploadSize(u.bytes)}`,
    ...(!quiet && u.state === 'uploading' && u.bytesPerSecond ? [`${uploadSize(u.bytesPerSecond)}/s`] : []),
    ...(!quiet && left !== null ? [`about ${uploadLength(left)} left`] : []),
    ...(u.activeMs >= 60_000 ? [`${uploadLength(u.activeMs)} so far`] : []),
  ];
  return (
    <Paper withBorder radius="md" p="sm">
      <Stack gap={6}>
        <Group justify="space-between" wrap="wrap" gap="xs">
          <Group gap="xs" wrap="nowrap" miw={0}>
            {active && !quiet ? <Loader size={16} aria-hidden /> : <IconCloudOff size={16} aria-hidden />}
            <Text size="sm" fw={600} role="status">
              {title}
              {u.state === 'uploading' && !quiet ? ` · ${percent}%` : ''}
            </Text>
          </Group>
          {active ? (
            <Button size="xs" variant="default" leftSection={<IconX size={14} />} loading={busy} onClick={() => void say('stop')}>
              Cancel upload
            </Button>
          ) : (
            <Button size="xs" leftSection={<IconCloudUpload size={14} />} loading={busy} onClick={() => void say('go')}>
              Upload now
            </Button>
          )}
        </Group>
        <Progress
          value={percent}
          animated={u.state === 'uploading' && !quiet}
          color={u.state === 'failed' ? 'red' : active ? 'blue' : 'gray'}
          aria-label={`${u.fileName} uploaded`}
        />
        <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
          {u.fileName} · {facts.join(' · ')}
        </Text>
        {u.note && (
          <Text size="xs" c={u.state === 'failed' ? 'red' : 'orange'} style={{ overflowWrap: 'anywhere' }}>
            {u.note}
          </Text>
        )}
        {quiet ? (
          <Text size="xs" c="dimmed">
            Last heard from <RelativeTime iso={u.updatedAt} span size="xs" />. It goes on by itself once {r.machine} is on with a Claude Code session open.
          </Text>
        ) : u.state === 'waiting' ? (
          <Text size="xs" c="dimmed">
            {r.machine} starts it within a minute or so.
          </Text>
        ) : u.state === 'cancelled' ? (
          <Text size="xs" c="dimmed">
            Upload it whenever you like{u.sent > 0 ? ': Google Drive keeps the part it has for about a week, then it starts over' : ''}. The file must still be
            on {r.machine}.
          </Text>
        ) : null}
      </Stack>
    </Paper>
  );
}

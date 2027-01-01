// The Assets tab's line on the videos going to YouTube: how far they are, pause, and what failed.
import { Anchor, Button, Group, Paper, Progress, Stack, Text } from '@mantine/core';
import { IconBrandYoutube } from '@tabler/icons-react';
import { useEffect, useRef } from 'react';
import { useYouTubeQueue, youtubeQueue } from '../lib/youtubeQueue';

const videos = (n: number) => `${n} ${n === 1 ? 'video' : 'videos'}`;

/** `onDone` runs as each video is over, so the page can show it. */
export function YouTubeQueueStrip({ onDone }: { onDone: () => void }) {
  const q = useYouTubeQueue();
  const count = (s: string) => q.items.filter((i) => i.state === s).length;
  const over = count('done') + count('failed');
  const seen = useRef(over);
  useEffect(() => {
    if (over > seen.current) onDone();
    seen.current = over;
  }, [over, onDone]);
  if (!q.items.length) return null;
  const waiting = count('waiting');
  const failed = q.items.filter((i) => i.state === 'failed');
  const up = q.current?.youtubeUpload;
  const part = up ? up.sent / Math.max(1, up.bytes) : 0;
  const channels = [...new Set(q.items.map((i) => i.channel))].join(' and ');
  const title = !waiting
    ? `${videos(count('done'))} uploaded to ${channels}`
    : q.paused
      ? `YouTube uploads paused: ${over} of ${q.items.length} done`
      : `Uploading to ${channels}: ${over} of ${q.items.length} done`;
  return (
    <Paper withBorder radius="md" p="sm" mb="md">
      <Stack gap={6}>
        <Group justify="space-between" wrap="wrap">
          <Group gap="xs">
            <IconBrandYoutube size={18} aria-hidden />
            <Text size="sm" fw={600}>
              {title}
            </Text>
          </Group>
          <Group gap="xs">
            {waiting > 0 && !q.paused && (
              <Button size="xs" variant="default" onClick={() => youtubeQueue.pause()}>
                Pause
              </Button>
            )}
            {((waiting > 0 && q.paused) || (!waiting && failed.length > 0)) && (
              <Button size="xs" loading={q.status === 'pausing'} onClick={() => void youtubeQueue.resume()}>
                {waiting ? 'Continue' : 'Try those again'}
              </Button>
            )}
            <Button
              size="xs"
              variant="subtle"
              color={waiting ? 'red' : 'gray'}
              onClick={() => {
                if (!waiting || window.confirm('Leave out the videos not uploaded yet? The ones already on YouTube stay.')) youtubeQueue.clear();
              }}
            >
              {waiting ? 'Cancel the rest' : 'Close'}
            </Button>
          </Group>
        </Group>
        {waiting > 0 && <Progress value={((over + part) / q.items.length) * 100} aria-label="All the videos" />}
        {waiting > 0 && !q.paused && (
          <Text size="xs" c="dimmed">
            {q.status === 'elsewhere'
              ? 'Another tab of this site is uploading them. Keep that one open.'
              : `${up ? `Now: ${up.title}, ${Math.round(part * 100)}%. ` : ''}Keep this site open; if you close it, it goes on when you come back.`}
          </Text>
        )}
        {q.problem && (
          <Text size="sm" c="orange">
            {q.problem}
          </Text>
        )}
        {failed.slice(0, 5).map((i) => (
          <Text key={i.id} size="sm" c="red" style={{ overflowWrap: 'anywhere' }}>
            {i.name}: {i.error}
          </Text>
        ))}
        {failed.length > 5 && <Text size="sm">and {failed.length - 5} more</Text>}
        {!waiting && count('done') > 0 && (
          <Anchor href="https://studio.youtube.com" target="_blank" size="sm">
            Open YouTube Studio
          </Anchor>
        )}
      </Stack>
    </Paper>
  );
}

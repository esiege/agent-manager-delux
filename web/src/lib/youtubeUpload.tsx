// Sends a video to YouTube, a part at a time, with a notice that shows how far it is. It runs
// outside any page's component, so it goes on while the person uses other tabs of the site.

import { youtubeStudioUrl, youtubeUrl, YOUTUBE_PRIVACY_LABEL, type Asset } from '@agent-manager-delux/shared';
import { Anchor, Group, Progress, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useSyncExternalStore } from 'react';
import { api, toRequestError } from './api';

const TRIES = 4;
const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

/** Assets this page is sending now. */
let active: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const warn = (e: BeforeUnloadEvent) => e.preventDefault();
function setActive(id: string, on: boolean) {
  const next = new Set(active);
  if (on) next.add(id);
  else next.delete(id);
  if (next.size && !active.size) window.addEventListener('beforeunload', warn);
  if (!next.size) window.removeEventListener('beforeunload', warn);
  active = next;
  listeners.forEach((l) => l());
}

export function useYouTubeSending(): ReadonlySet<string> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => active,
  );
}

/** Ends this page's sending of the asset; the answer to a part on its way is ignored. */
export function leaveYouTubeUpload(id: string) {
  setActive(id, false);
  notifications.hide(`youtube-${id}`);
}

function Sending({ asset }: { asset: Asset }) {
  const up = asset.youtubeUpload;
  return (
    <Stack gap={4}>
      <Text size="sm">
        {Math.round(((up?.sent ?? 0) / Math.max(1, up?.bytes ?? 1)) * 100)}% of "{up?.title ?? asset.name}". Keep this site open until it's done.
      </Text>
      <Progress value={((up?.sent ?? 0) / Math.max(1, up?.bytes ?? 1)) * 100} size="sm" />
    </Stack>
  );
}

/** How sending ended; left: stopped or paused here, before the end. */
export type SendResult = 'done' | 'left' | { error: string };

/**
 * Sends the asset's upload (started, or left part way) to the end. `onChange` gets the asset after
 * each part. `place` ("3 of 27"): it's one of several (youtubeQueue.ts), which says itself how each went.
 */
export async function sendToYouTube(start: Asset, onChange: (a: Asset) => void, place?: string): Promise<SendResult> {
  const up = start.youtubeUpload;
  if (!up) return { error: "The upload didn't start" };
  if (active.has(start.id)) return { error: 'This video is being uploaded already' };
  const id = `youtube-${start.id}`;
  const ref = { id: start.id, startedAt: up.startedAt };
  setActive(start.id, true);
  const show = (asset: Asset) => ({
    id,
    loading: true,
    autoClose: false as const,
    withCloseButton: false,
    title: place ? `Uploading to YouTube: ${place}` : 'Uploading to YouTube',
    message: <Sending asset={asset} />,
  });
  notifications.show(show(start));
  let failures = 0;
  while (active.has(start.id)) {
    try {
      const { asset, done } = await api.sendYouTubePart(ref);
      if (!active.has(start.id)) return 'left';
      failures = 0;
      onChange(asset);
      if (!done) {
        notifications.update(show(asset));
        continue;
      }
      setActive(start.id, false);
      if (place) {
        notifications.hide(id);
        return 'done';
      }
      const video = asset.youtube?.find((v) => v.startedAt === up.startedAt);
      notifications.update({
        id,
        loading: false,
        color: 'teal',
        autoClose: false,
        withCloseButton: true,
        title: `On YouTube: ${video?.title ?? up.title}`,
        message: video && (
          <Stack gap={4}>
            <Text size="sm">
              {YOUTUBE_PRIVACY_LABEL[video.privacy]} on {video.channel}
              {video.privacy !== up.privacy ? ` (you asked for ${YOUTUBE_PRIVACY_LABEL[up.privacy]}, but YouTube set this)` : ''}. YouTube may still be
              processing it.
            </Text>
            <Group gap="md">
              <Anchor size="sm" href={youtubeUrl(video.videoId)} target="_blank">
                Watch
              </Anchor>
              <Anchor size="sm" href={youtubeStudioUrl(video.videoId)} target="_blank">
                Edit in YouTube Studio
              </Anchor>
            </Group>
          </Stack>
        ),
      });
      return 'done';
    } catch (e) {
      const error = toRequestError(e);
      const again = error.status === 0 || error.status === 429 || error.status >= 500;
      if (again && ++failures < TRIES) {
        await wait(2000 * 2 ** failures);
        continue;
      }
      if (!active.has(start.id)) return 'left';
      setActive(start.id, false);
      if (place) {
        notifications.hide(id);
        return { error: error.message };
      }
      notifications.update({
        id,
        loading: false,
        color: 'red',
        autoClose: false,
        withCloseButton: true,
        title: 'The upload to YouTube stopped',
        message: `${error.message}${again ? '. Choose "Resume YouTube upload" in the video\'s menu to go on where it stopped.' : ''}`,
      });
      // It may have ended on the server too.
      void api.assets().then(
        (r) => r.assets.filter((a) => a.id === start.id).forEach(onChange),
        () => {},
      );
      return { error: error.message };
    }
  }
  return 'left';
}

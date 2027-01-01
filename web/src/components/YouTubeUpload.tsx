// The dialog that puts videos from the Assets tab, one or many, on one of the owner's YouTube channels. Another
// channel is picked, or connected, without leaving it: Google's pages open in a tab of their own.
import {
  checkYouTubeDetails,
  YOUTUBE_LIMITS,
  YOUTUBE_PRIVACIES,
  YOUTUBE_PRIVACY_LABEL,
  youtubeUrl,
  type Asset,
  type YouTubeChannel,
  type YouTubeDetails,
  type YouTubePrivacy,
} from '@agent-manager-delux/shared';
import { Alert, Anchor, Button, Checkbox, Group, List, Modal, Radio, SegmentedControl, Stack, TagsInput, Text, Textarea, TextInput } from '@mantine/core';
import { IconBrandYoutube } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, youtubeConnectTabUrl } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';
import { youtubeQueue } from '../lib/youtubeQueue';
import { LoadError, TableSkeleton } from './States';

const load = (signal: AbortSignal) => api.youtube(signal);

const WHO_SEES: Record<YouTubePrivacy, string> = {
  private: 'Only you can watch it. You can change this later in YouTube Studio.',
  unlisted: "Anyone with the link can watch it; it isn't listed on your channel.",
  public: 'Everyone can watch it as soon as YouTube has processed it.',
};

/** The steps to connect a channel. `onOpen` runs when Google's page opens. */
function ConnectSteps({ waiting, onOpen }: { waiting: boolean; onOpen: () => void }) {
  return (
    <Stack gap="sm">
      <List type="ordered" size="sm" spacing={6}>
        <List.Item>
          The channel has to exist already. To see yours or make one, open{' '}
          <Anchor href="https://www.youtube.com/channel_switcher" target="_blank" size="sm">
            your YouTube channels
          </Anchor>
          .
        </List.Item>
        <List.Item>Press the button below. Google opens in a new tab: pick the Google account that owns the channel, then the channel if it asks.</List.Item>
        <List.Item>If Google says the app isn't verified, that's your own app: choose Advanced and go on. Then tick both YouTube boxes.</List.Item>
        <List.Item>Come back to this tab. The channel is picked for you, and what you filled in is still here.</List.Item>
      </List>
      <Button
        component="a"
        href={youtubeConnectTabUrl(false)}
        target="_blank"
        onClick={onOpen}
        leftSection={<IconBrandYoutube size={16} />}
        style={{ alignSelf: 'flex-start' }}
      >
        {waiting ? 'Open Google again' : 'Connect a channel'}
      </Button>
      {waiting && (
        <Text size="sm" c="dimmed" role="status">
          Waiting for you to finish on Google's page...
        </Text>
      )}
      <Text size="xs" c="dimmed">
        Google says "Access blocked"? Press Publish app on your project's{' '}
        <Anchor href="https://console.cloud.google.com/auth/audience" target="_blank" size="xs">
          Audience page
        </Anchor>
        , then try again.
      </Text>
    </Stack>
  );
}

/** What was last filled in for each project, in this browser, uploaded or not: all but the title. */
const LAST_KEY = 'youtube-channel';
interface LastUpload {
  channelId?: string;
  description?: string;
  /** Without the video's own: the next one has its own. */
  tags?: string[];
  privacy?: YouTubePrivacy;
  kids?: string;
  syntheticMedia?: boolean;
}
function lastUploads(): Record<string, LastUpload> {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}') as Record<string, LastUpload | string>;
    // v1.55.0 kept only the channel.
    return Object.fromEntries(Object.entries(saved).map(([project, v]) => [project, typeof v === 'string' ? { channelId: v } : v]));
  } catch {
    return {};
  }
}

const titleOf = (a: Asset) => a.name.replace(/[<>]/g, '').slice(0, YOUTUBE_LIMITS.titleLength);

/** `onStarted`: one video's upload began. `onQueued`: several were put in line (youtubeQueue.ts). */
export function YouTubeUpload({
  assets,
  onClose,
  onStarted,
  onQueued,
}: {
  assets: Asset[];
  onClose: () => void;
  onStarted: (a: Asset) => void;
  onQueued: () => void;
}) {
  const asset = assets[0]!;
  const many = assets.length > 1;
  const [last] = useState<LastUpload>(() => lastUploads()[asset.project ?? ''] ?? {});
  /** While Google's page is open: when each channel was connected before it. */
  const [before, setBefore] = useState<Record<string, string | null> | null>(null);
  const { data, error, refresh } = usePolling('youtube', load, { intervalMs: before ? 3000 : null });
  const [channelId, setChannelId] = useState(last.channelId);
  const [choosing, setChoosing] = useState(false);
  const [title, setTitle] = useState(titleOf(asset));
  const [description, setDescription] = useState(last.description ?? '');
  const [tags, setTags] = useState<string[]>([...new Set([...(many ? [] : asset.tags), ...(last.tags ?? [])])]);
  const [privacy, setPrivacy] = useState<YouTubePrivacy>(last.privacy ?? 'private');
  const [kids, setKids] = useState<string | null>(last.kids ?? null);
  const [syntheticMedia, setSynthetic] = useState(last.syntheticMedia ?? false);
  const [busy, setBusy] = useState(false);
  const details: YouTubeDetails = { title, description, tags, privacy, madeForKids: kids === 'yes', syntheticMedia };
  const earlier = asset.youtube?.[0];
  const channels = data?.channels ?? [];
  const channel: YouTubeChannel | undefined = channels.find((c) => c.id === channelId) ?? channels[0];
  /** Several at once: those this channel has already are left out. */
  const todo = many ? assets.filter((a) => !a.youtube?.some((v) => v.channel === channel?.title)) : assets;
  const detailsOf = (a: Asset): YouTubeDetails => (many ? { ...details, title: titleOf(a), tags: [...new Set([...a.tags, ...tags])] } : details);
  const bad = todo.find((a) => checkYouTubeDetails(detailsOf(a)));
  const wrong = bad ? `${many ? `${bad.name}: ` : ''}${checkYouTubeDetails(detailsOf(bad))}` : null;

  const opened = () => setBefore(Object.fromEntries(channels.map((c) => [c.id, c.connectedAt])));
  // Back from Google's page: the channel that was just connected is the one to use.
  useEffect(() => {
    const fresh = before && data?.channels.find((c) => before[c.id] !== c.connectedAt);
    if (!fresh) return;
    setBefore(null);
    setChannelId(fresh.id);
    setChoosing(false);
    notifySuccess(`${fresh.title} is connected`);
  }, [before, data]);

  const remember = (id: string | undefined) => {
    const now: LastUpload = {
      channelId: id,
      description,
      tags: many ? tags : tags.filter((t) => !asset.tags.includes(t)),
      privacy,
      kids: kids ?? undefined,
      syntheticMedia,
    };
    try {
      localStorage.setItem(LAST_KEY, JSON.stringify({ ...lastUploads(), [asset.project ?? '']: now }));
    } catch {
      // Private windows may refuse: the form just starts empty next time.
    }
  };
  // Kept as it's typed, so closing the dialog loses nothing.
  useEffect(() => remember(channelId), [channelId, description, tags, privacy, kids, syntheticMedia]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    if (!channel) return;
    remember(channel.id);
    if (many) {
      if (privacy === 'public' && !window.confirm(`Publish ${todo.length} videos for everyone to see on ${channel.title}?`)) return;
      void youtubeQueue.add(
        todo.map((a) => ({
          id: a.id,
          name: a.name,
          details: detailsOf(a),
          channelId: channel.id,
          channel: channel.title,
          had: (a.youtube ?? []).map((v) => v.videoId),
          state: 'waiting',
        })),
      );
      onQueued();
      onClose();
      return;
    }
    setBusy(true);
    try {
      onStarted((await api.startYouTubeUpload({ id: asset.id, ...details, channelId: channel.id })).asset);
      onClose();
    } catch (e) {
      notifyError(e, "Couldn't start the upload to YouTube");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened
      onClose={onClose}
      title={choosing ? 'Upload to a different channel' : many ? `Upload ${assets.length} videos to YouTube` : 'Upload to YouTube'}
      size="lg"
      centered
    >
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={3} />
        )
      ) : !data.clientReady ? (
        <Stack gap="sm">
          <Text size="sm">Set up YouTube once in Settings; after that, any video here can go to your channels from this menu.</Text>
          <Button component={Link} to="/settings#youtube" leftSection={<IconBrandYoutube size={16} />} style={{ alignSelf: 'flex-start' }}>
            Set up YouTube
          </Button>
        </Stack>
      ) : !channel ? (
        <ConnectSteps waiting={before !== null} onOpen={opened} />
      ) : choosing ? (
        <Stack gap="md">
          {channels.length > 1 && (
            <Stack gap={6}>
              <Text size="sm" fw={500}>
                Your channels
              </Text>
              {channels.map((c) => (
                <Button
                  key={c.id}
                  variant={c.id === channel.id ? 'light' : 'default'}
                  justify="flex-start"
                  leftSection={<IconBrandYoutube size={16} />}
                  aria-pressed={c.id === channel.id}
                  onClick={() => {
                    setChannelId(c.id);
                    setBefore(null);
                    setChoosing(false);
                  }}
                >
                  {c.title}
                  {c.id === channel.id ? ' (picked now)' : ''}
                </Button>
              ))}
            </Stack>
          )}
          <Text size="sm" fw={500}>
            {channels.length > 1 ? 'Connect another one' : `Connect a channel besides ${channel.title}`}
          </Text>
          <ConnectSteps waiting={before !== null} onOpen={opened} />
          <Button
            variant="subtle"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => {
              setBefore(null);
              setChoosing(false);
            }}
          >
            Back, and keep {channel.title}
          </Button>
        </Stack>
      ) : (
        <Stack gap="md">
          {channel.error && (
            <Alert color="orange" title={`${channel.title} needs connecting again`}>
              {channel.error}.{' '}
              <Anchor href={youtubeConnectTabUrl(channel.playlists)} target="_blank" size="sm" onClick={opened}>
                Connect it again
              </Anchor>{' '}
              in a new tab, then come back here.
            </Alert>
          )}
          {many && (
            <Text size="sm">
              Each video's title is its name on the Assets tab. The rest here goes for all of them.
              {todo.length < assets.length && (
                <>
                  {' '}
                  <b>
                    {assets.length - todo.length} {assets.length - todo.length === 1 ? 'is' : 'are'} on {channel.title} already and left out.
                  </b>
                </>
              )}
            </Text>
          )}
          {!many && earlier && (
            <Alert color="orange" title="Already on YouTube">
              {earlier.version === (asset.version ?? 1) ? 'This video' : `Version ${earlier.version} of this video`} is on {earlier.channel} as{' '}
              <Anchor href={youtubeUrl(earlier.videoId)} target="_blank" size="sm">
                {earlier.title}
              </Anchor>
              . Uploading adds a second video: YouTube can't replace one.
            </Alert>
          )}
          {!many && (
            <TextInput
              label="Title"
              value={title}
              onChange={(e) => setTitle(e.currentTarget.value)}
              maxLength={YOUTUBE_LIMITS.titleLength}
              description={`${title.length} of ${YOUTUBE_LIMITS.titleLength}`}
              inputWrapperOrder={['label', 'input', 'description', 'error']}
              data-autofocus
            />
          )}
          <Textarea label="Description" value={description} onChange={(e) => setDescription(e.currentTarget.value)} autosize minRows={3} maxRows={10} />
          <TagsInput label={many ? "Tags, besides each video's own" : 'Tags'} value={tags} onChange={setTags} placeholder="Type a tag and press Enter" />
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Who can watch
            </Text>
            <SegmentedControl
              value={privacy}
              onChange={(p) => setPrivacy(p as YouTubePrivacy)}
              data={YOUTUBE_PRIVACIES.map((p) => ({ value: p, label: YOUTUBE_PRIVACY_LABEL[p] }))}
              style={{ alignSelf: 'flex-start' }}
            />
            <Text size="xs" c="dimmed">
              {WHO_SEES[privacy]}
            </Text>
          </Stack>
          <Radio.Group
            label={many ? 'Are they made for kids?' : 'Is it made for kids?'}
            description="YouTube needs an answer for every video."
            value={kids}
            onChange={setKids}
          >
            <Group mt={6}>
              <Radio value="no" label="No" />
              <Radio value="yes" label="Yes" />
            </Group>
          </Radio.Group>
          <Checkbox
            checked={syntheticMedia}
            onChange={(e) => setSynthetic(e.currentTarget.checked)}
            label={`${many ? 'They have' : 'It has'} realistic content made or changed with AI`}
          />
          {todo.some((a) => (a.duration ?? 0) > YOUTUBE_LIMITS.unverifiedSeconds) && (
            <Text size="xs" c="dimmed">
              Over 15 minutes: YouTube only takes this from a channel that's verified by phone.
            </Text>
          )}
          {wrong && (
            <Text size="sm" c="red">
              {wrong}
            </Text>
          )}
          <Group justify="space-between">
            <Text size="sm">
              To <b>{channel.title}</b> ·{' '}
              <Anchor component="button" type="button" size="sm" onClick={() => setChoosing(true)}>
                Different channel
              </Anchor>
            </Text>
            <Button leftSection={<IconBrandYoutube size={16} />} onClick={start} loading={busy} disabled={Boolean(wrong) || kids === null || !todo.length}>
              Upload{many ? ` ${todo.length} ${todo.length === 1 ? 'video' : 'videos'}` : ''} as {YOUTUBE_PRIVACY_LABEL[privacy].toLowerCase()}
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

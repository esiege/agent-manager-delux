// The dialog that puts a video from the Assets tab on the owner's YouTube channel.
import {
  checkYouTubeDetails,
  YOUTUBE_LIMITS,
  YOUTUBE_PRIVACIES,
  YOUTUBE_PRIVACY_LABEL,
  youtubeUrl,
  type Asset,
  type YouTubeDetails,
  type YouTubePrivacy,
} from '@agent-manager-delux/shared';
import { Alert, Anchor, Button, Checkbox, Group, Modal, Radio, SegmentedControl, Stack, TagsInput, Text, Textarea, TextInput } from '@mantine/core';
import { IconBrandYoutube } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';
import { usePolling } from '../lib/usePolling';
import { LoadError, TableSkeleton } from './States';

const load = (signal: AbortSignal) => api.youtube(signal);

const WHO_SEES: Record<YouTubePrivacy, string> = {
  private: 'Only you can watch it. You can change this later in YouTube Studio.',
  unlisted: "Anyone with the link can watch it; it isn't listed on your channel.",
  public: 'Everyone can watch it as soon as YouTube has processed it.',
};

export function YouTubeUpload({ asset, onClose, onStarted }: { asset: Asset; onClose: () => void; onStarted: (a: Asset) => void }) {
  const { data, error, refresh } = usePolling('youtube', load, { intervalMs: null });
  const [title, setTitle] = useState(asset.name.replace(/[<>]/g, '').slice(0, YOUTUBE_LIMITS.titleLength));
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<string[]>(asset.tags);
  const [privacy, setPrivacy] = useState<YouTubePrivacy>('private');
  const [kids, setKids] = useState<string | null>(null);
  const [syntheticMedia, setSynthetic] = useState(false);
  const [busy, setBusy] = useState(false);
  const details: YouTubeDetails = { title, description, tags, privacy, madeForKids: kids === 'yes', syntheticMedia };
  const wrong = checkYouTubeDetails(details);
  const before = asset.youtube?.[0];

  const start = async () => {
    setBusy(true);
    try {
      onStarted((await api.startYouTubeUpload({ id: asset.id, ...details })).asset);
      onClose();
    } catch (e) {
      notifyError(e, "Couldn't start the upload to YouTube");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title="Upload to YouTube" size="lg" centered>
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={3} />
        )
      ) : !data.connected || !data.channel ? (
        <Stack gap="sm">
          <Text size="sm">Connect your YouTube channel once in Settings; after that, any video here can go to it from this menu.</Text>
          <Button component={Link} to="/settings#youtube" leftSection={<IconBrandYoutube size={16} />} style={{ alignSelf: 'flex-start' }}>
            Connect YouTube
          </Button>
        </Stack>
      ) : (
        <Stack gap="md">
          {before && (
            <Alert color="orange" title="Already on YouTube">
              {before.version === (asset.version ?? 1) ? 'This video' : `Version ${before.version} of this video`} is on {before.channel} as{' '}
              <Anchor href={youtubeUrl(before.videoId)} target="_blank" size="sm">
                {before.title}
              </Anchor>
              . Uploading adds a second video: YouTube can't replace one.
            </Alert>
          )}
          <TextInput
            label="Title"
            value={title}
            onChange={(e) => setTitle(e.currentTarget.value)}
            maxLength={YOUTUBE_LIMITS.titleLength}
            description={`${title.length} of ${YOUTUBE_LIMITS.titleLength}`}
            inputWrapperOrder={['label', 'input', 'description', 'error']}
            data-autofocus
          />
          <Textarea label="Description" value={description} onChange={(e) => setDescription(e.currentTarget.value)} autosize minRows={3} maxRows={10} />
          <TagsInput label="Tags" value={tags} onChange={setTags} placeholder="Type a tag and press Enter" />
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
          <Radio.Group label="Is it made for kids?" description="YouTube needs an answer for every video." value={kids} onChange={setKids}>
            <Group mt={6}>
              <Radio value="no" label="No" />
              <Radio value="yes" label="Yes" />
            </Group>
          </Radio.Group>
          <Checkbox checked={syntheticMedia} onChange={(e) => setSynthetic(e.currentTarget.checked)} label="It has realistic content made or changed with AI" />
          {(asset.duration ?? 0) > YOUTUBE_LIMITS.unverifiedSeconds && (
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
              To <b>{data.channel.title}</b>
            </Text>
            <Button leftSection={<IconBrandYoutube size={16} />} onClick={start} loading={busy} disabled={Boolean(wrong) || kids === null}>
              Upload as {YOUTUBE_PRIVACY_LABEL[privacy].toLowerCase()}
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

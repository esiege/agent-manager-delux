// Settings: the YouTube channel videos from the Assets tab go to. It signs in with the same Google
// client as Drive (AssetStorageSettings, which draws this), but on its own.
import type { AssetStorageView, YouTubeView } from '@agent-manager-delux/shared';
import { Alert, Anchor, Button, Group, List, Paper, Stack, Text, Title } from '@mantine/core';
import { IconBrandYoutube } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, YOUTUBE_CONNECT_URL, YOUTUBE_PLAYLISTS_URL } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';
import { GoogleClientSetup } from './AssetStorageSettings';
import { LoadError, TableSkeleton } from './States';

const load = (signal: AbortSignal) => api.youtube(signal);

export function YouTubeSettings({ storage, onSaved }: { storage: AssetStorageView | undefined; onSaved: (v: AssetStorageView) => void }) {
  const { data, error, refresh } = usePolling('youtube', load, { intervalMs: null });
  const [view, setView] = useState<YouTubeView | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [params, setParams] = useSearchParams();
  const v = view ?? data;

  // Back from Google: say how it went, once.
  useEffect(() => {
    const outcome = params.get('youtube');
    if (!outcome) return;
    if (outcome === 'connected') notifySuccess('YouTube is connected');
    else notifyError(new Error(params.get('why') ?? 'Google said no'), "Couldn't connect YouTube");
    const next = new URLSearchParams(params);
    next.delete('youtube');
    next.delete('why');
    setParams(next, { replace: true });
    document.getElementById('youtube')?.scrollIntoView();
  }, [params, setParams]);

  const disconnect = async () => {
    if (!window.confirm('Disconnect YouTube? Videos already there stay.')) return;
    setBusy(true);
    try {
      setView(await api.disconnectYouTube());
      notifySuccess('YouTube is disconnected');
    } catch (e) {
      notifyError(e, "Couldn't disconnect YouTube");
    } finally {
      setBusy(false);
    }
  };

  const clientReady = Boolean(storage?.drive?.clientId && storage.drive.hasSecret);
  return (
    <>
      <Title order={2} size="h4" mt="xl" mb={4} id="youtube">
        YouTube
      </Title>
      <Text size="sm" c="dimmed" mb="sm">
        The channel that videos on the{' '}
        <Anchor component={Link} to="/assets">
          Assets
        </Anchor>{' '}
        tab go to when you choose <b>Upload to YouTube</b> in a video's menu. Only you can upload; agents can't.
      </Text>
      {!v || !storage ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={1} />
        )
      ) : (
        <Paper withBorder p="md" radius="md">
          <Stack gap="sm">
            {v.error && (
              <Alert color="orange" title="YouTube stopped working">
                {v.error}
              </Alert>
            )}
            {v.connected && clientReady ? (
              <Group gap="sm" wrap="wrap">
                <IconBrandYoutube size={18} aria-hidden />
                <Text size="sm">
                  Uploads go to <b>{v.channel?.title}</b>
                  {v.email ? `, signed in as ${v.email}` : ''}
                </Text>
                <Button size="xs" variant="default" component="a" href={YOUTUBE_CONNECT_URL}>
                  Connect again or switch channel
                </Button>
                {!v.playlists && (
                  <Button size="xs" variant="default" component="a" href={YOUTUBE_PLAYLISTS_URL}>
                    Allow playlists
                  </Button>
                )}
                <Button size="xs" variant="subtle" color="red" disabled={busy} onClick={() => void disconnect()}>
                  Disconnect
                </Button>
              </Group>
            ) : clientReady ? (
              <>
                <List type="ordered" size="sm" spacing={4}>
                  <List.Item>
                    Turn on the{' '}
                    <Anchor href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank">
                      YouTube Data API v3
                    </Anchor>{' '}
                    in the Google Cloud project you made for Drive. It uses the same client, so there's nothing else to set up there.
                  </List.Item>
                  <List.Item>
                    Press Connect YouTube, pick the channel, and tick both YouTube boxes. Google will say the app isn't verified: it's your own app, so choose
                    Advanced and go on.
                  </List.Item>
                </List>
                <Button component="a" href={YOUTUBE_CONNECT_URL} leftSection={<IconBrandYoutube size={16} />} style={{ alignSelf: 'flex-start' }}>
                  Connect YouTube
                </Button>
              </>
            ) : (
              <>
                <Text size="sm" fw={600}>
                  Set up YouTube (once, about 5 minutes)
                </Text>
                <GoogleClientSetup view={storage} onSaved={onSaved} service="youtube" />
              </>
            )}
          </Stack>
        </Paper>
      )}
    </>
  );
}

// Settings: the YouTube channels videos from the Assets tab can go to. It signs in with the same Google
// client as Drive (AssetStorageSettings, which draws this), but on its own.
import type { AssetStorageView, YouTubeChannel, YouTubeView } from '@agent-manager-delux/shared';
import { Alert, Anchor, Badge, Button, Group, List, Paper, Stack, Text, Title } from '@mantine/core';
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
    if (outcome === 'connected') notifySuccess(`${params.get('channel') ?? 'YouTube'} is connected`);
    else notifyError(new Error(params.get('why') ?? 'Google said no'), "Couldn't connect YouTube");
    const next = new URLSearchParams(params);
    next.delete('youtube');
    next.delete('why');
    next.delete('channel');
    setParams(next, { replace: true });
    document.getElementById('youtube')?.scrollIntoView();
  }, [params, setParams]);

  const disconnect = (c: YouTubeChannel) => {
    if (!window.confirm(`Disconnect ${c.title}? Videos already there stay.`)) return;
    void change(() => api.disconnectYouTube(c.id), `${c.title} is disconnected`, `Couldn't disconnect ${c.title}`);
  };
  const change = async (what: () => Promise<YouTubeView>, done: string, failed: string) => {
    setBusy(true);
    try {
      setView(await what());
      notifySuccess(done);
    } catch (e) {
      notifyError(e, failed);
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
        The channels that videos on the{' '}
        <Anchor component={Link} to="/assets">
          Assets
        </Anchor>{' '}
        tab can go to when you choose <b>Upload to YouTube</b> in a video's menu. Batches go to the default one. Only you can upload; agents can't.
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
            {v.connected && clientReady ? (
              <>
                {v.channels.map((c, i) => (
                  <Stack key={c.id} gap={6}>
                    {c.error && (
                      <Alert color="orange" title={`${c.title} needs connecting again`}>
                        {c.error}
                      </Alert>
                    )}
                    <Group gap="sm" wrap="wrap">
                      <IconBrandYoutube size={18} aria-hidden />
                      <Text size="sm">
                        <b>{c.title}</b>
                        {c.email ? `, signed in as ${c.email}` : ''}
                      </Text>
                      {i === 0 ? (
                        v.channels.length > 1 && <Badge variant="light">Default</Badge>
                      ) : (
                        <Button
                          size="xs"
                          variant="default"
                          disabled={busy}
                          onClick={() => void change(() => api.defaultYouTube(c.id), `${c.title} is the default now`, "Couldn't change the default")}
                        >
                          Make default
                        </Button>
                      )}
                      {i === 0 && !c.playlists && (
                        <Button size="xs" variant="default" component="a" href={YOUTUBE_PLAYLISTS_URL}>
                          Allow playlists
                        </Button>
                      )}
                      <Button size="xs" variant="subtle" color="red" disabled={busy} onClick={() => disconnect(c)}>
                        Disconnect
                      </Button>
                    </Group>
                  </Stack>
                ))}
                <Group gap="sm">
                  <Button size="xs" variant="default" component="a" href={YOUTUBE_CONNECT_URL}>
                    Connect another channel, or one of these again
                  </Button>
                </Group>
              </>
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

// Where Google's page ends when a channel was connected from the upload dialog, in a tab of its own.
import { Anchor, Button, Stack, Text } from '@mantine/core';
import { useSearchParams } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { youtubeConnectTabUrl } from '../lib/api';

export function YouTubeConnectedPage() {
  const [params] = useSearchParams();
  const ok = params.get('youtube') === 'connected';
  return (
    <>
      <PageHeader title={ok ? 'Channel connected' : "The channel isn't connected"} />
      <Stack gap="sm" align="flex-start">
        {ok ? (
          <Text>
            <b>{params.get('channel') ?? 'Your channel'}</b> is ready. Close this tab and go back to the one with your video: the channel is picked there.
          </Text>
        ) : (
          <>
            <Text>{params.get('why') ?? 'Google said no'}.</Text>
            <Button component="a" href={youtubeConnectTabUrl(false)}>
              Try again
            </Button>
            <Text size="sm" c="dimmed">
              Or <Anchor href="/settings#youtube">look at YouTube in Settings</Anchor>. Your upload is still open in the other tab.
            </Text>
          </>
        )}
      </Stack>
    </>
  );
}

// Settings: offline changes. Whether changes made offline are kept and sent later, whether the sync
// icon always shows, and everything still kept in this browser, to retry or discard.

import { Paper, Stack, Switch, Text, Title } from '@mantine/core';
import { setOfflineSettings, useOfflineState } from '../lib/offlineQueue';
import { OfflineQueueList } from './OfflineSync';

export function OfflineSettings() {
  const { settings } = useOfflineState();
  return (
    <>
      <Title order={2} size="h4" mt="xl" mb={4} id="offline">
        Offline changes
      </Title>
      <Text size="sm" c="dimmed" mb="sm">
        Changes you make while the manager can't be reached are kept in this browser and sent, in order, when the connection is back.
        The sync icon in the bottom-left corner shows while any wait; changes the server turns down stay here until you retry or discard them.
      </Text>
      <Stack gap="sm" maw={560}>
        <Switch
          checked={settings.enabled}
          onChange={(e) => setOfflineSettings({ enabled: e.currentTarget.checked })}
          label="Keep changes made offline and send them later"
          description="Off, a change made offline fails as before. Changes already kept stay below either way."
        />
        <Switch
          checked={settings.alwaysShowIcon}
          onChange={(e) => setOfflineSettings({ alwaysShowIcon: e.currentTarget.checked })}
          label="Always show the sync icon"
          description="Otherwise it shows only while you're offline or changes wait, fail or just went out."
        />
        <Paper withBorder radius="md" p="sm">
          <OfflineQueueList />
        </Paper>
      </Stack>
    </>
  );
}

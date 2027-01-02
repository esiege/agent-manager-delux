// The Steam branch the next upload goes live on, in a panel of its own beside the upload in Deploy to Steam: its name,
// Change, and what's left to do for it in Steamworks after the first upload (Steam can't make a
// branch from here).

import type { SteamConfig, SteamUploadView } from '@agent-manager-delux/shared';
import { Anchor, Button, Group, Modal, Paper, Stack, Text, TextInput } from '@mantine/core';
import { IconExternalLink } from '@tabler/icons-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';

export function SteamBranchPanel({
  config,
  todo,
  locked,
  onChanged,
}: {
  config: SteamConfig;
  todo: SteamUploadView['branchToMake'];
  locked: boolean;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  /** The branch as typed, while its dialog is open. */
  const [typed, setTyped] = useState<string | null>(null);
  const { game, stagingBranch } = config;
  const builds = `https://partner.steamgames.com/apps/builds/${config.appId}`;

  const act = async (work: () => Promise<unknown>, done: string, failed: string) => {
    setBusy(true);
    try {
      await work();
      notifySuccess(done);
      setTyped(null);
    } catch (e) {
      notifyError(e, failed);
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  return (
    <Paper withBorder radius="md" p="md">
      <Group justify="space-between" gap="xs" wrap="nowrap">
        <Text size="sm" c="dimmed">
          Steam branch
        </Text>
        <Button size="compact-xs" variant="subtle" aria-label="Change the Steam branch" disabled={locked} onClick={() => setTyped(stagingBranch)}>
          Change
        </Button>
      </Group>
      <Text fw={700} size="lg" style={{ overflowWrap: 'anywhere' }}>
        {stagingBranch}
      </Text>
      {todo && (
        <Stack gap="xs" mt="sm">
          <Text size="sm" c="orange">
            To do in Steamworks: make this branch with a password, then set {todo.buildId ? `build ${todo.buildId}` : 'the new build'} live on it, not on
            default.
          </Text>
          <Group gap="xs">
            <Button component="a" href={builds} target="_blank" rel="noreferrer" size="xs" variant="default" rightSection={<IconExternalLink size={14} />}>
              Open Steamworks
            </Button>
            <Button
              size="xs"
              variant="subtle"
              loading={busy}
              onClick={() => void act(() => api.steamBranchMade(game, todo.run), 'Reminder put away', "Couldn't put the reminder away")}
            >
              Done
            </Button>
          </Group>
        </Stack>
      )}

      <Modal opened={typed !== null} onClose={() => !busy && setTyped(null)} title={<Text fw={600}>Change the Steam branch</Text>} centered>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const to = typed?.trim();
            if (!to || to === stagingBranch) return;
            const { appId, steamId, promotions } = config;
            void act(
              () => api.saveSteamSettings({ game, config: { appId, steamId, promotions, stagingBranch: to } }),
              `The next upload goes to ${to}`,
              "Couldn't change the branch",
            );
          }}
        >
          <Stack gap="sm">
            <TextInput
              label="Branch"
              description="Its exact name in Steamworks"
              value={typed ?? ''}
              onChange={(e) => setTyped(e.currentTarget.value)}
              data-autofocus
            />
            <Text size="sm" c="dimmed">
              For the next upload only. A new branch has to be made on the{' '}
              <Anchor href={builds} target="_blank" rel="noreferrer" size="sm">
                Builds page
              </Anchor>{' '}
              first, with a password.
            </Text>
            <Group justify="flex-end" gap="xs">
              <Button variant="default" onClick={() => setTyped(null)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" loading={busy} disabled={!typed?.trim() || typed.trim() === stagingBranch}>
                Save
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </Paper>
  );
}

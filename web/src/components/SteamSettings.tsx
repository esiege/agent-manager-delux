// Steam settings, from the Releases tab's header: which Steam app a game is, its staging branch, the
// account that approves on its phone, and whether promotions are on. Turning them on checks Steam
// first. The publisher key is never typed here: scripts/set-steam-key.ps1 puts it in the site's settings.

import type { SteamResponse } from '@agent-manager-delux/shared';
import { Alert, Button, Code, Group, Modal, Select, Stack, Switch, Text, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { draftOf, NEW_UPLOAD, SteamUploadForm, uploadOf, type UploadDraft } from './SteamUploadForm';

const EMPTY = { appId: '', steamId: '', stagingBranch: 'staging', promotions: false, upload: null as UploadDraft | null };

export function SteamSettings({
  opened,
  onClose,
  games,
  initialGame,
  data,
  onSaved,
}: {
  opened: boolean;
  onClose: () => void;
  games: string[];
  initialGame: string | null;
  data: SteamResponse | undefined;
  onSaved: () => void;
}) {
  const [game, setGame] = useState<string | null>(null);
  const [draft, setDraft] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const narrow = useMediaQuery('(max-width: 36em)') ?? false;
  const saved = data?.games.find((g) => g.config.game === game)?.config ?? null;

  const pick = (g: string | null) => {
    setGame(g);
    const c = data?.games.find((x) => x.config.game === g)?.config;
    setDraft(
      c
        ? { appId: String(c.appId), steamId: c.steamId, stagingBranch: c.stagingBranch, promotions: c.promotions, upload: c.upload ? draftOf(c.upload) : null }
        : EMPTY,
    );
  };
  useEffect(() => {
    if (opened) pick(initialGame ?? data?.games[0]?.config.game ?? null);
    // Only as it opens: a poll behind it must not undo what's being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  const save = async (remove: boolean) => {
    if (!game) return;
    setBusy(true);
    try {
      await api.saveSteamSettings({
        game,
        config: remove
          ? null
          : {
              appId: Number(draft.appId),
              steamId: draft.steamId.trim(),
              stagingBranch: draft.stagingBranch.trim(),
              promotions: draft.promotions,
              upload: draft.upload && uploadOf(draft.upload),
            },
      });
      notifySuccess(remove ? `${game} is no longer set up for Steam` : `Saved ${game}'s Steam settings`);
      onSaved();
      onClose();
    } catch (e) {
      notifyError(e, "Couldn't save the Steam settings");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title={<Text fw={600}>Steam settings</Text>} size="md" fullScreen={narrow}>
      <Stack gap="md">
        {data && !data.keySet && (
          <Alert color="gray" variant="light" title="The publisher key isn't set">
            <Text size="sm">
              Only promotions need it, not uploads. Make one in Steamworks (Users &amp; Permissions, Manage Groups), then run{' '}
              <Code>./scripts/set-steam-key.ps1</Code> in this site's repo. It asks for the key and puts it in the site's settings; it never shows here.
            </Text>
          </Alert>
        )}
        <Select
          label="Game"
          data={[...new Set([...games, ...(data?.games ?? []).map((g) => g.config.game)])]}
          value={game}
          onChange={pick}
          allowDeselect={false}
          searchable
        />
        <TextInput
          label="Steam app ID"
          description="The number in its Steam store address"
          value={draft.appId}
          onChange={(e) => setDraft({ ...draft, appId: e.currentTarget.value.replace(/\D/g, '') })}
          inputMode="numeric"
        />
        <TextInput
          label="Staging branch"
          description="Its name in Steamworks, under Builds. The upload's scripts get it as STEAM_BRANCH"
          value={draft.stagingBranch}
          onChange={(e) => setDraft({ ...draft, stagingBranch: e.currentTarget.value })}
        />
        <Switch
          label="Upload from a PC"
          description="Runs the project's own scripts there, in order, when you press Start upload"
          checked={draft.upload !== null}
          onChange={(e) => setDraft({ ...draft, upload: e.currentTarget.checked ? (saved?.upload ? draftOf(saved.upload) : NEW_UPLOAD) : null })}
        />
        {draft.upload && <SteamUploadForm draft={draft.upload} onChange={(upload) => setDraft({ ...draft, upload })} />}
        <TextInput
          label="Approving account's SteamID"
          description="Only for promotions. 17 digits. It approves on its phone, and needs the Edit App and Publish permissions"
          value={draft.steamId}
          onChange={(e) => setDraft({ ...draft, steamId: e.currentTarget.value.replace(/\D/g, '') })}
          inputMode="numeric"
        />
        <Switch
          label="Allow promotions"
          description="Turning this on checks that Steam can be read first"
          checked={draft.promotions}
          disabled={!data?.keySet && !draft.promotions}
          onChange={(e) => setDraft({ ...draft, promotions: e.currentTarget.checked })}
        />
        <Group justify="space-between">
          {saved ? (
            <Button variant="subtle" color="red" onClick={() => void save(true)} disabled={busy}>
              Remove
            </Button>
          ) : (
            <span />
          )}
          <Button
            onClick={() => void save(false)}
            loading={busy}
            disabled={!game || !draft.appId || (draft.promotions && !draft.steamId) || !draft.stagingBranch.trim()}
          >
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

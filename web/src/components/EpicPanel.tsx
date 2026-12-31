// Epic, on the Releases tab (shared/src/epic.ts): the newest build, the version players have on the
// Epic Games Store, and the steps to get from one to the other. Epic makes a build live only from its
// own portal, after its review, so Release on Epic walks through that and then records it.

import type { EpicGameView, EpicResponse } from '@agent-manager-delux/shared';
import { Anchor, Badge, Button, Collapse, Group, List, Modal, Paper, SimpleGrid, Stack, Text, TextInput, Typography } from '@mantine/core';
import { IconExternalLink, IconRocket, IconSettings } from '@tabler/icons-react';
import { useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { RelativeTime } from './Time';

function EpicCard({ view: v, onChanged }: { view: EpicGameView; onChanged: () => void }) {
  const [step, setStep] = useState<'release' | 'settings' | null>(null);
  const [busy, setBusy] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [portalUrl, setPortalUrl] = useState('');
  const [storeUrl, setStoreUrl] = useState('');
  const { game } = v.config;
  const same = Boolean(v.latest && v.latest.version === v.live?.version);

  const run = async (work: () => Promise<unknown>, done: string, failed: string) => {
    setBusy(true);
    try {
      await work();
      notifySuccess(done);
      setStep(null);
    } catch (e) {
      notifyError(e, failed);
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  return (
    <Paper withBorder radius="md" p="md">
      <Stack gap="sm">
        <Group gap="xs" justify="space-between">
          <Text fw={600}>{game} on Epic</Text>
          <Button
            size="compact-xs"
            variant="subtle"
            color="gray"
            leftSection={<IconSettings size={12} />}
            onClick={() => {
              setPortalUrl(v.config.portalUrl);
              setStoreUrl(v.config.storeUrl ?? '');
              setStep('settings');
            }}
          >
            Epic settings
          </Button>
        </Group>
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
          <Paper withBorder radius="sm" p="sm">
            <Badge variant="light" color="blue" tt="none">
              Newest build
            </Badge>
            <Text fw={700} size="lg" mt={6}>
              {v.latest?.version ?? 'Nothing yet'}
            </Text>
            <Text size="xs" c="dimmed">
              {v.latest?.title}
            </Text>
          </Paper>
          <Paper withBorder radius="sm" p="sm">
            <Badge variant="light" color="teal" tt="none">
              Production
            </Badge>
            <Text fw={700} size="lg" mt={6}>
              {v.live?.version ?? 'Nothing yet'}
            </Text>
            <Text size="xs" c="dimmed">
              {v.live ? (
                <>
                  You marked it live <RelativeTime iso={v.live.at} span size="xs" c="dimmed" />
                </>
              ) : (
                'Mark a version live to start'
              )}
            </Text>
          </Paper>
        </SimpleGrid>
        {v.changes && (
          <div>
            <Anchor component="button" type="button" size="sm" onClick={() => setNotesOpen((o) => !o)}>
              {notesOpen ? 'Hide' : 'Show'} what players would get ({v.changesCount} {v.changesCount === 1 ? 'release' : 'releases'})
            </Anchor>
            <Collapse in={notesOpen}>
              <Typography mt="xs" fz="sm" style={{ maxHeight: 360, overflowY: 'auto' }}>
                <Markdown remarkPlugins={[remarkGfm]} components={{ h1: 'h4', h2: 'h4', h3: 'h5' }}>
                  {v.changes}
                </Markdown>
              </Typography>
            </Collapse>
          </div>
        )}
        <Group gap="xs">
          <Button size="xs" leftSection={<IconRocket size={14} />} disabled={!v.latest || same} onClick={() => setStep('release')}>
            Release on Epic
          </Button>
          {same && (
            <Text size="xs" c="dimmed">
              Players have the newest build.
            </Text>
          )}
        </Group>
      </Stack>

      <Modal opened={step === 'release'} onClose={() => !busy && setStep(null)} title={<Text fw={600}>Release {v.latest?.version} on Epic</Text>} centered>
        <Stack gap="sm">
          <Text size="sm">Epic only makes a build live from its own portal, after its team reviews it.</Text>
          <List type="ordered" size="sm" spacing="xs">
            <List.Item>
              <Anchor href={v.config.portalUrl} target="_blank" rel="noreferrer" size="sm">
                Open the Dev Portal <IconExternalLink size={12} />
              </Anchor>{' '}
              and go to Epic Games Store, Release Management.
            </List.Item>
            <List.Item>
              Under Artifacts and Binaries, check it&apos;s <b>{v.latest?.version}</b>, then click Push to Stage and test it.
            </List.Item>
            <List.Item>Click Submit to Review, and wait for Ready for Live.</List.Item>
            <List.Item>Click Push to Live.</List.Item>
          </List>
          <Text size="sm" c="dimmed">
            You can close this while Epic reviews it. Come back once it&apos;s live.
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={() => setStep(null)} disabled={busy}>
              Not yet
            </Button>
            <Button
              loading={busy}
              onClick={() =>
                v.latest &&
                void run(() => api.markEpicLive({ game, version: v.latest!.version }), `Recorded ${v.latest.version} as live on Epic`, "Couldn't record it")
              }
            >
              It&apos;s live now
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Modal opened={step === 'settings'} onClose={() => !busy && setStep(null)} title={<Text fw={600}>{game}: Epic settings</Text>} centered>
        <Stack gap="sm">
          <TextInput
            label="Dev Portal page"
            description="The game's page on dev.epicgames.com"
            value={portalUrl}
            onChange={(e) => setPortalUrl(e.currentTarget.value)}
          />
          <TextInput
            label="Store page"
            description="On store.epicgames.com. Leave it empty until there is one"
            value={storeUrl}
            onChange={(e) => setStoreUrl(e.currentTarget.value)}
          />
          <Group justify="space-between">
            <Button
              variant="subtle"
              color="red"
              disabled={busy}
              onClick={() => void run(() => api.saveEpicSettings({ game, config: null }), `${game} is off the Epic panel`, "Couldn't remove it")}
            >
              Remove
            </Button>
            <Button
              loading={busy}
              onClick={() =>
                void run(
                  () => api.saveEpicSettings({ game, config: { portalUrl, storeUrl: storeUrl.trim() || null } }),
                  `Saved ${game}'s Epic settings`,
                  "Couldn't save the Epic settings",
                )
              }
            >
              Save
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Paper>
  );
}

export function EpicPanel({ data, game, onChanged }: { data: EpicResponse | undefined; game: string | null; onChanged: () => void }) {
  const shown = (data?.games ?? []).filter((g) => !game || g.config.game.toLowerCase() === game.toLowerCase());
  if (!shown.length) return null;
  return (
    <Stack gap="sm" maw={960} mb="md">
      {shown.map((g) => (
        <EpicCard key={g.config.game} view={g} onChanged={onChanged} />
      ))}
    </Stack>
  );
}

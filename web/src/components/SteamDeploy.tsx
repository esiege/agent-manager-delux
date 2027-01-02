// Deploy to Steam, in the card of each release of a game set up for it (shared/src/steam.ts,
// steamByRelease): a button, with a tag when something is under way, needs the owner, or is on Steam.
// It opens that release's upload and the branch it goes to (SteamUploadPanel.tsx, SteamBranchPanel.tsx)
// and, on the release staging has, Promote to production, which makes that build live for players with
// no rebuild. Roll back is on the release it puts back. Both ask first, naming the version. For a
// released game Steam then asks for approval on the owner's phone, and the promotion waits here until
// Steam shows it live.

import { steamRunActive, steamRunUploaded, type SteamBuild, type SteamGameView, type SteamOfRelease } from '@agent-manager-delux/shared';
import { Alert, Anchor, Badge, Button, Collapse, Group, Modal, SimpleGrid, Stack, Text, Typography } from '@mantine/core';
import { IconAlertTriangle, IconArrowBackUp, IconBrandSteam, IconChevronDown, IconChevronRight, IconDeviceMobile, IconRocket } from '@tabler/icons-react';
import { useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { SteamBranchPanel } from './SteamBranchPanel';
import { SteamUploadPanel } from './SteamUploadPanel';
import { RelativeTime } from './Time';

const buildName = (b: { buildId: number; version?: string | null; release?: SteamBuild['release'] }) => b.release?.version ?? b.version ?? `build ${b.buildId}`;

type Ask = { kind: 'promote' | 'rollback'; buildId: number; name: string; known: boolean };

export interface SteamDeployProps {
  view: SteamGameView;
  of: SteamOfRelease;
  version: string;
  keySet: boolean;
  onChanged: () => void;
}

/** Where a release is with Steam, for its card, open or folded. */
export function SteamTag({ view: v, of }: Pick<SteamDeployProps, 'view' | 'of'>) {
  const { run } = of;
  let tag: [text: string, color: string] | null = null;
  if (run && steamRunActive(run)) tag = [run.scope === 'upload' ? 'Uploading to Steam' : 'Checking for Steam', 'blue'];
  else if (of.pending) tag = ['Waiting for Steam', 'orange'];
  else if (run?.state === 'failed') tag = [run.scope === 'upload' ? 'Steam upload failed' : 'Steam checks failed', 'red'];
  else if (of.branchToMake) tag = ['Steam branch to set up', 'orange'];
  else if (of.live) tag = ['Live on Steam', 'teal'];
  else if (of.staged) tag = [`On Steam: ${v.config.stagingBranch}`, 'teal'];
  else if (run && steamRunUploaded(run)) tag = ['Uploaded to Steam', 'teal'];
  return (
    tag && (
      <Badge variant="light" size="sm" color={tag[1]} tt="none" style={{ flexShrink: 0 }}>
        {tag[0]}
      </Badge>
    )
  );
}

export function SteamDeploy({ view: v, of, version, keySet, onChanged }: SteamDeployProps) {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const { game, promotions } = v.config;
  // Uploads need no key: with promotions off too, there's nothing to read from Steam and nothing wrong.
  const uploadsOnly = Boolean(v.upload) && !keySet && !promotions && !v.pending;
  const uploadActive = Boolean(v.upload?.runs.some(steamRunActive));
  const { promote, rollback } = of;

  const run = async (work: () => Promise<SteamGameView>, done: (after: SteamGameView) => string, failed: string) => {
    setBusy(true);
    try {
      const after = await work();
      notifySuccess(done(after));
    } catch (e) {
      notifyError(e, failed);
    } finally {
      setAsk(null);
      setBusy(false);
      onChanged();
    }
  };
  const confirm = (a: Ask) =>
    run(
      () => api.promoteSteam({ game, kind: a.kind, buildId: a.buildId, liveBuildId: v.production?.buildId ?? null }),
      (after) => (after.pending ? `Sent ${a.name} to Steam` : `${a.name} is live for players`),
      `Couldn't make ${a.name} live`,
    );

  return (
    <div>
      <Group gap="xs">
        <Button
          size="xs"
          variant={open ? 'light' : 'default'}
          leftSection={<IconBrandSteam size={16} />}
          rightSection={open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          Deploy to Steam
        </Button>
        <SteamTag view={v} of={of} />
      </Group>
      {open && (
        <Stack gap="sm" pt="sm">
          {v.upload && (
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm" style={{ alignItems: 'start' }}>
              <SteamUploadPanel config={v.config} view={v.upload} version={version} of={of} onChanged={onChanged} />
              <SteamBranchPanel config={v.config} todo={of.branchToMake ? v.upload.branchToMake : null} locked={uploadActive} onChanged={onChanged} />
            </SimpleGrid>
          )}

          {uploadsOnly ? null : v.error ? (
            <Alert color="red" variant="light" p="xs" icon={<IconAlertTriangle size={16} />} title="Can't read Steam">
              <Text size="sm">{v.error}</Text>
            </Alert>
          ) : (
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              Players have <b>{v.production ? buildName(v.production) : 'nothing yet'}</b>. {v.config.stagingBranch} has{' '}
              <b>{v.staging ? buildName(v.staging) : 'nothing yet'}</b>.
            </Text>
          )}

          {of.pending && (
            <Alert
              color="orange"
              variant="light"
              p="sm"
              icon={<IconDeviceMobile size={18} />}
              title={`Waiting for Steam: ${buildName(of.pending)}${of.pending.kind === 'rollback' ? ' (roll back)' : ''}`}
            >
              <Group justify="space-between" gap="sm">
                <Text size="sm" style={{ flex: '1 1 260px' }}>
                  {of.pending.note ?? 'Steam took it, but doesn’t show it live yet.'} Asked <RelativeTime iso={of.pending.at} span size="sm" />.
                </Text>
                <Button
                  size="xs"
                  variant="default"
                  loading={busy}
                  onClick={() =>
                    void run(
                      () => api.stopSteamWait(game),
                      () => 'Stopped waiting. Decline it in the Steam app too, or it can still go live.',
                      "Couldn't stop waiting",
                    )
                  }
                >
                  Stop waiting
                </Button>
              </Group>
            </Alert>
          )}

          {of.promote && v.changes && (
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

          {!v.error && !v.pending && (promote || rollback) && (
            <Group gap="xs">
              {promote && (
                <Button
                  size="xs"
                  leftSection={<IconRocket size={14} />}
                  disabled={!promotions}
                  onClick={() => setAsk({ kind: 'promote', buildId: promote.buildId, name: buildName(promote), known: Boolean(promote.release) })}
                >
                  Promote {promote.release ? '' : `${buildName(promote)} `}to production
                </Button>
              )}
              {rollback && (
                <Button
                  size="xs"
                  variant="default"
                  leftSection={<IconArrowBackUp size={14} />}
                  disabled={!promotions}
                  onClick={() => setAsk({ kind: 'rollback', buildId: rollback.buildId, name: buildName(rollback), known: true })}
                >
                  Roll back to {buildName(rollback)}
                </Button>
              )}
              {!promotions && (
                <Text size="xs" c="dimmed">
                  Promotions are off. Turn them on in Steam settings.
                </Text>
              )}
            </Group>
          )}
        </Stack>
      )}

      <Modal
        opened={ask !== null}
        onClose={() => !busy && setAsk(null)}
        title={<Text fw={600}>{ask?.kind === 'rollback' ? 'Roll back' : 'Promote to production'}</Text>}
        centered
      >
        {ask && (
          <Stack gap="sm">
            <Text>
              Make <b>{ask.name}</b> (build {ask.buildId}) live for every {game} player?
            </Text>
            <Text size="sm" c="dimmed">
              They have {v.production ? `${buildName(v.production)} (build ${v.production.buildId})` : 'nothing'} now. If the game is out, Steam asks you to
              approve this in its mobile app.
            </Text>
            {!ask.known && (
              <Alert color="orange" variant="light" p="xs">
                No release here matches this build, so check the build number in Steamworks first.
              </Alert>
            )}
            <Group justify="flex-end" gap="xs">
              <Button variant="default" onClick={() => setAsk(null)} disabled={busy}>
                Cancel
              </Button>
              <Button color={ask.kind === 'rollback' ? 'orange' : undefined} loading={busy} onClick={() => void confirm(ask)}>
                {ask.kind === 'rollback' ? 'Roll back' : 'Make it live'}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </div>
  );
}

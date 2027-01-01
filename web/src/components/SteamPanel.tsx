// Steam, on the Releases tab: a Deploy to Steam button for each game set up for it, with a tag when
// something is under way or needs the owner. It opens the upload and its branch (SteamUploadPanel.tsx,
// SteamBranchPanel.tsx), and the build on staging and the one players have, as Steam has them now
// (shared/src/steam.ts). Promote to production makes staging's build live for players, with no rebuild;
// Roll back puts the build before it back. Both ask first, naming the version. For a released game Steam
// then asks for approval on the owner's phone, and the promotion waits here until Steam shows it live.

import { steamRunActive, type SteamBuild, type SteamGameView, type SteamResponse } from '@agent-manager-delux/shared';
import { Alert, Anchor, Badge, Button, Collapse, Group, Modal, Paper, SimpleGrid, Stack, Text, Typography } from '@mantine/core';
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

function BuildBox({ label, build, color }: { label: string; build: SteamBuild | null; color: string }) {
  return (
    <Paper withBorder radius="sm" p="sm">
      <Badge variant="light" color={color} tt="none">
        {label}
      </Badge>
      <Text fw={700} size="lg" mt={6} style={{ overflowWrap: 'anywhere' }}>
        {build ? buildName(build) : 'Nothing yet'}
      </Text>
      {build && (
        <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
          {build.release ? `${build.release.title ? `${build.release.title} · ` : ''}build ${build.buildId}` : (build.description ?? 'No description')}
        </Text>
      )}
      {build && !build.release && (
        <Text size="xs" c="orange">
          No release here matches it: its Steam description doesn't name a version.
        </Text>
      )}
    </Paper>
  );
}

type Ask = { kind: 'promote' | 'rollback'; buildId: number; name: string; known: boolean };

/** What the closed button has to say: work under way, or something only the owner can do. */
function steamTag(v: SteamGameView, readError: boolean): { text: string; color: string } | null {
  const run = v.upload?.runs[0];
  if (run && steamRunActive(run)) return { text: run.scope === 'upload' ? 'Uploading' : 'Checking', color: 'blue' };
  if (v.pending) return { text: 'Waiting for Steam', color: 'orange' };
  if (run?.state === 'failed') return { text: run.scope === 'upload' ? 'Upload failed' : 'Checks failed', color: 'red' };
  if (readError) return { text: "Can't read Steam", color: 'red' };
  if (v.upload?.branchToMake) return { text: 'Branch to set up', color: 'orange' };
  return null;
}

function SteamCard({ view: v, keySet, named, onChanged }: { view: SteamGameView; keySet: boolean; named: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const { game, promotions, stagingBranch } = v.config;
  const same = Boolean(v.staging && v.staging.buildId === v.production?.buildId);
  const last = v.history[0];
  // Uploads need no key: with promotions off too, there's nothing to read from Steam and nothing wrong.
  const uploadsOnly = Boolean(v.upload) && !keySet && !promotions && !v.pending;

  const tag = steamTag(v, Boolean(v.error) && !uploadsOnly);
  const panelId = `steam-${v.config.appId}`;
  const uploadActive = Boolean(v.upload?.runs[0] && steamRunActive(v.upload.runs[0]));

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
          variant={open ? 'light' : 'filled'}
          leftSection={<IconBrandSteam size={18} />}
          rightSection={open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((o) => !o)}
        >
          {named ? `Deploy ${game} to Steam` : 'Deploy to Steam'}
        </Button>
        {tag && (
          <Badge variant="light" color={tag.color} tt="none">
            {tag.text}
          </Badge>
        )}
      </Group>
      <Collapse in={open} id={panelId}>
        <Stack gap="sm" pt="sm">
          {v.upload && (
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm" style={{ alignItems: 'start' }}>
              <SteamUploadPanel config={v.config} view={v.upload} onChanged={onChanged} />
              <SteamBranchPanel config={v.config} view={v.upload} locked={uploadActive} onChanged={onChanged} />
            </SimpleGrid>
          )}

          {uploadsOnly ? null : v.error ? (
            <Alert color="red" variant="light" p="xs" icon={<IconAlertTriangle size={16} />} title="Can't read Steam">
              <Text size="sm">{v.error}</Text>
            </Alert>
          ) : (
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
              <BuildBox label={stagingBranch.toLowerCase() === 'staging' ? 'Staging' : `Staging (${stagingBranch})`} build={v.staging} color="blue" />
              <BuildBox label={same ? 'Production, same as staging' : 'Production'} build={v.production} color="teal" />
            </SimpleGrid>
          )}

          {v.pending && (
            <Alert
              color="orange"
              variant="light"
              p="sm"
              icon={<IconDeviceMobile size={18} />}
              title={`Waiting for Steam: ${buildName(v.pending)}${v.pending.kind === 'rollback' ? ' (roll back)' : ''}`}
            >
              <Group justify="space-between" gap="sm">
                <Text size="sm" style={{ flex: '1 1 260px' }}>
                  {v.pending.note ?? 'Steam took it, but doesn’t show it live yet.'} Asked <RelativeTime iso={v.pending.at} span size="sm" />.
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

          {!v.error && !v.pending && (
            <Group gap="xs">
              <Button
                size="xs"
                leftSection={<IconRocket size={14} />}
                disabled={!promotions || !v.staging || same}
                onClick={() =>
                  v.staging && setAsk({ kind: 'promote', buildId: v.staging.buildId, name: buildName(v.staging), known: Boolean(v.staging.release) })
                }
              >
                Promote to production
              </Button>
              {v.previous && (
                <Button
                  size="xs"
                  variant="default"
                  leftSection={<IconArrowBackUp size={14} />}
                  disabled={!promotions}
                  onClick={() => v.previous && setAsk({ kind: 'rollback', buildId: v.previous.buildId, name: buildName(v.previous), known: true })}
                >
                  Roll back to {buildName(v.previous)}
                </Button>
              )}
              {!promotions && (
                <Text size="xs" c="dimmed">
                  Promotions are off. Turn them on in Steam settings.
                </Text>
              )}
            </Group>
          )}

          {last && (
            <Text size="xs" c="dimmed">
              Last: {last.kind === 'rollback' ? 'rolled back to' : 'promoted'} {buildName(last)}
              {last.state === 'stopped' ? ' (stopped waiting)' : ''} <RelativeTime iso={last.endedAt ?? last.at} span size="xs" c="dimmed" />
            </Text>
          )}
        </Stack>
      </Collapse>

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

export function SteamPanel({ data, game, onChanged }: { data: SteamResponse | undefined; game: string | null; onChanged: () => void }) {
  const shown = (data?.games ?? []).filter((g) => !game || g.config.game.toLowerCase() === game.toLowerCase());
  if (!shown.length) return null;
  return (
    <Stack gap="sm" maw={960} mb="md">
      {shown.map((g) => (
        <SteamCard key={g.config.game} view={g} keySet={data!.keySet} named={shown.length > 1} onChanged={onChanged} />
      ))}
    </Stack>
  );
}

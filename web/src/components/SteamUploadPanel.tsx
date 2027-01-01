// The upload part of a game's Steam panel (shared/src/steamUpload.ts): the build that's next,
// its steps with how each went, Start upload and Run the checks, and what's left to do in Steamworks
// after the first one. The work happens in a window on the PC, where Steam asks for the sign-in.

import {
  instructionsFor,
  steamRunActive,
  steamRunSteps,
  type ReleaseInstructionFile,
  type SteamConfig,
  type SteamRunScope,
  type SteamStepState,
  type SteamUploadView,
} from '@agent-manager-delux/shared';
import { Alert, Anchor, Badge, Button, Group, Loader, Modal, Stack, Text, TextInput, ThemeIcon } from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconCircleDashed, IconListCheck, IconPlayerStop, IconUpload, IconX } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { RelativeTime } from './Time';

const ACTIVE_POLL_MS = 5000;
const STATE_TEXT: Record<SteamStepState, string> = { waiting: 'Not run', running: 'Running', ok: 'Passed', failed: 'Failed' };

function StepIcon({ state, skipped }: { state: SteamStepState; skipped: boolean }) {
  const label = skipped ? 'Not part of the checks' : STATE_TEXT[state];
  if (state === 'running') return <Loader size={18} aria-label={label} />;
  const color = state === 'ok' ? 'teal' : state === 'failed' ? 'red' : 'gray';
  return (
    <ThemeIcon size={18} radius="xl" variant="light" color={color} title={label} aria-label={label}>
      {state === 'ok' ? <IconCheck size={12} /> : state === 'failed' ? <IconX size={12} /> : <IconCircleDashed size={12} />}
    </ThemeIcon>
  );
}

export function SteamUploadPanel({ config, view, onChanged }: { config: SteamConfig; view: SteamUploadView; onChanged: () => void }) {
  const [ask, setAsk] = useState<SteamRunScope | null>(null);
  const [busy, setBusy] = useState(false);
  /** The branch as typed, while its dialog is open. */
  const [branch, setBranch] = useState<string | null>(null);
  const [wanted, setWanted] = useState<ReleaseInstructionFile[]>([]);
  const upload = config.upload!;
  const { game } = config;
  useEffect(() => {
    if (ask !== 'upload') return;
    const ctl = new AbortController();
    api
      .releaseInstructions(game, ctl.signal)
      .then((r) => setWanted(instructionsFor(r.files, upload.name)))
      .catch(() => {});
    return () => ctl.abort();
  }, [ask, game, upload.name]);
  const run = view.runs[0] ?? null;
  const active = run !== null && steamRunActive(run);
  // What ran is shown by its own steps, which may not be the profile's of now.
  const steps = run ? run.upload.steps : upload.steps;
  const uploading = active && steps.some((s, i) => s.kind === 'upload' && run.steps[i]?.state === 'running');
  const builds = `https://partner.steamgames.com/apps/builds/${config.appId}`;
  const signIns = upload.steps.some((s) => s.kind === 'preview' || (ask === 'upload' && s.kind === 'upload'));

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(onChanged, ACTIVE_POLL_MS);
    return () => clearInterval(timer);
  }, [active, onChanged]);

  const act = async (work: () => Promise<unknown>, done: string, failed: string) => {
    setBusy(true);
    try {
      await work();
      notifySuccess(done);
    } catch (e) {
      notifyError(e, failed);
    } finally {
      setAsk(null);
      setBranch(null);
      setBusy(false);
      onChanged();
    }
  };

  return (
    <Stack gap="xs">
      <div>
        <Text fw={600} size="sm">
          {upload.name}
        </Text>
        <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
          {view.build ?? 'No finished build yet'} from {upload.machine}
        </Text>
        <Group gap={6}>
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
            Steam branch: <b>{config.stagingBranch}</b>
          </Text>
          <Button size="compact-xs" variant="subtle" aria-label="Change the Steam branch" disabled={active} onClick={() => setBranch(config.stagingBranch)}>
            Change
          </Button>
        </Group>
        {view.builtAt && (
          <Text size="xs" c="dimmed">
            The newest finished build there, made <RelativeTime iso={view.builtAt} span size="xs" c="dimmed" />
          </Text>
        )}
        <Text size="xs" c="dimmed">
          App {config.appId}, depot {upload.depotId}. {view.first ? 'Steam has no build yet.' : 'Steam has a build.'}
        </Text>
      </div>

      {view.branchToMake && (
        <Alert color="orange" variant="light" p="sm" icon={<IconAlertTriangle size={18} />} title="Next, in Steamworks">
          <Stack gap="xs">
            <Text size="sm">
              On the{' '}
              <Anchor href={builds} target="_blank" rel="noreferrer" size="sm">
                Builds page
              </Anchor>
              , make the branch <b>{config.stagingBranch}</b> with a password, then set{' '}
              {view.branchToMake.buildId ? `build ${view.branchToMake.buildId}` : 'the new build'} live on it. Never on default.
            </Text>
            <Group>
              <Button
                size="xs"
                variant="default"
                loading={busy}
                onClick={() => void act(() => api.steamBranchMade(config.game, view.branchToMake!.run), 'Reminder put away', "Couldn't put the reminder away")}
              >
                Done
              </Button>
            </Group>
          </Stack>
        </Alert>
      )}

      {run && (
        <Group gap="xs">
          <Badge variant="light" color={run.state === 'done' ? 'teal' : active ? 'blue' : run.state === 'stopped' ? 'gray' : 'red'} tt="none">
            {run.state === 'asked'
              ? `Opening a window on ${run.upload.machine}`
              : run.state === 'running'
                ? run.scope === 'upload'
                  ? 'Upload under way'
                  : 'Checks under way'
                : run.state === 'done'
                  ? run.scope === 'upload'
                    ? 'Uploaded'
                    : 'Checks passed'
                  : run.state === 'stopped'
                    ? 'Stopped'
                    : 'Stopped at a failure'}
          </Badge>
          <Text size="xs" c="dimmed">
            {run.upload.build}, started by {run.by} <RelativeTime iso={run.askedAt} span size="xs" c="dimmed" />
          </Text>
        </Group>
      )}
      {run?.buildId && (
        <Text size="sm">
          Steam build ID: <b>{run.buildId}</b>
        </Text>
      )}
      {run?.error && (
        <Text size="sm" c="red" style={{ overflowWrap: 'anywhere' }}>
          {run.error}
        </Text>
      )}

      <Stack gap={6} component="ol" m={0} p={0} style={{ listStyle: 'none' }}>
        {steps.map((s, i) => {
          const at = run?.steps[i] ?? null;
          const skipped = run !== null && i >= steamRunSteps(run);
          return (
            <Group key={i} component="li" gap="xs" wrap="nowrap" align="flex-start">
              <StepIcon state={at?.state ?? 'waiting'} skipped={skipped} />
              <div style={{ minWidth: 0 }}>
                <Text size="sm">
                  {i + 1}. {s.title}
                  {s.kind !== 'check' && (
                    <Text span size="xs" c="dimmed">
                      {' '}
                      {s.kind === 'upload' ? 'Only you can start this. ' : ''}Steam asks for your sign-in
                    </Text>
                  )}
                </Text>
                {at?.note && (
                  <Text size="xs" c={at.state === 'failed' ? 'red' : 'dimmed'} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {at.note}
                  </Text>
                )}
              </div>
            </Group>
          );
        })}
      </Stack>

      {active ? (
        <Group gap="xs">
          <Button
            size="xs"
            variant="default"
            leftSection={<IconPlayerStop size={14} />}
            loading={busy}
            disabled={uploading}
            onClick={() => void act(() => api.stopSteamUpload(config.game), 'Stopped. Its window can be closed.', "Couldn't stop it")}
          >
            Stop
          </Button>
          <Text size="xs" c="dimmed">
            {uploading ? `To stop the upload itself, close its window on ${run.upload.machine}.` : `Look at the window on ${run.upload.machine}.`}
          </Text>
        </Group>
      ) : (
        <Group gap="xs">
          <Button size="xs" leftSection={<IconUpload size={14} />} disabled={view.why !== null || !view.build} onClick={() => setAsk('upload')}>
            Start upload
          </Button>
          <Button size="xs" variant="default" leftSection={<IconListCheck size={14} />} disabled={view.why !== null || !view.build} onClick={() => setAsk('checks')}>
            Run the checks only
          </Button>
          {view.why && (
            <Text size="xs" c="orange">
              {view.why}
            </Text>
          )}
        </Group>
      )}

      <Modal
        opened={ask !== null}
        onClose={() => !busy && setAsk(null)}
        title={<Text fw={600}>{ask === 'upload' ? 'Start the upload' : 'Run the checks'}</Text>}
        centered
      >
        <Stack gap="sm">
          <Text>
            {ask === 'upload' ? (
              <>
                Upload <b>{view.build}</b> to Steam app {config.appId}?
              </>
            ) : (
              <>
                Check <b>{view.build}</b>? Nothing is uploaded.
              </>
            )}
          </Text>
          <Text size="sm">
            A window opens on <b>{upload.machine}</b> within a minute and runs the steps in order. It stops at the first that fails.
            {signIns && ' Steam asks for your sign-in there, so be at that PC.'}
          </Text>
          {ask === 'upload' && (
            <Text size="sm" c="dimmed">
              {view.first
                ? 'Steam has no build yet, so this one goes live nowhere. You then make the branch and set it live there.'
                : `When it's up, it goes live on ${config.stagingBranch}, and on no other branch.`}
            </Text>
          )}
          {ask === 'upload' && view.branchToMake && !view.first && (
            <Alert color="orange" variant="light" p="xs">
              Make the branch {config.stagingBranch} in Steamworks first: without it, this upload can't go live there.
            </Alert>
          )}
          {ask === 'upload' && wanted.length > 0 && (
            <Alert color="blue" variant="light" p="xs" title="Does this build follow your instructions?">
              <Text size="xs">The manager can't check that for you.</Text>
              {wanted.map((f) => (
                <div key={f.name}>
                  <Text size="xs" fw={600} mt={6}>
                    {f.name} (changed {new Date(f.updatedAt).toLocaleString()})
                  </Text>
                  <Text size="xs" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 180, overflowY: 'auto' }}>
                    {f.text}
                  </Text>
                </div>
              ))}
            </Alert>
          )}
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={() => setAsk(null)} disabled={busy}>
              Cancel
            </Button>
            <Button
              loading={busy}
              onClick={() =>
                ask &&
                void act(
                  () => api.startSteamUpload({ game: config.game, scope: ask, build: view.build!, first: view.first }),
                  `Asked ${upload.machine} to open the window`,
                  "Couldn't start it",
                )
              }
            >
              {ask === 'upload' ? 'Start upload' : 'Run the checks'}
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Modal opened={branch !== null} onClose={() => !busy && setBranch(null)} title={<Text fw={600}>Change the Steam branch</Text>} centered>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const to = branch?.trim();
            if (!to || to === config.stagingBranch) return;
            const { appId, steamId, promotions } = config;
            void act(
              () => api.saveSteamSettings({ game, config: { appId, steamId, promotions, stagingBranch: to } }),
              `The next upload goes to ${to}`,
              "Couldn't change the branch",
            );
          }}
        >
          <Stack gap="sm">
            <TextInput label="Branch" description="Its exact name in Steamworks" value={branch ?? ''} onChange={(e) => setBranch(e.currentTarget.value)} data-autofocus />
            <Text size="sm">
              Steam can't make a branch from here: if it's new, make it on the{' '}
              <Anchor href={builds} target="_blank" rel="noreferrer" size="sm">
                Builds page
              </Anchor>{' '}
              first, with a password.
            </Text>
            <Text size="sm" c="dimmed">
              This is for the next upload. Builds already on Steam stay on the branch they're on.
            </Text>
            <Group justify="flex-end" gap="xs">
              <Button variant="default" onClick={() => setBranch(null)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" loading={busy} disabled={!branch?.trim() || branch.trim() === config.stagingBranch}>
                Save
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </Stack>
  );
}

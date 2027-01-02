// The upload part of a release's Deploy to Steam (shared/src/steamUpload.ts): its build, Start
// upload and Check only, and how the last run went. The steps show while they run or when one failed,
// and before a start in its dialog. The work happens in a window on the PC, where Steam asks for the
// sign-in. The branch is a panel of its own (SteamBranchPanel.tsx).

import {
  instructionsFor,
  steamRunActive,
  steamRunSteps,
  type ReleaseInstructionFile,
  type SteamConfig,
  type SteamOfRelease,
  type SteamRunScope,
  type SteamRunState,
  type SteamStepState,
  type SteamUploadView,
} from '@agent-manager-delux/shared';
import { Alert, Button, Group, List, Loader, Modal, Paper, Stack, Text, ThemeIcon } from '@mantine/core';
import { IconCheck, IconCircleDashed, IconListCheck, IconPlayerStop, IconUpload, IconX } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { RelativeTime } from './Time';

const STATE_TEXT: Record<SteamStepState, string> = { waiting: 'Not run', running: 'Running', ok: 'Passed', failed: 'Failed' };

const LAST_TEXT: Record<SteamRunScope, Record<SteamRunState, string>> = {
  upload: { asked: 'asked', running: 'uploading', done: 'uploaded', failed: 'failed', stopped: 'stopped' },
  checks: { asked: 'asked', running: 'checking', done: 'passed its checks', failed: 'failed its checks', stopped: 'stopped' },
};

function StepIcon({ state }: { state: SteamStepState }) {
  const label = STATE_TEXT[state];
  if (state === 'running') return <Loader size={18} aria-label={label} />;
  const color = state === 'ok' ? 'teal' : state === 'failed' ? 'red' : 'gray';
  return (
    <ThemeIcon size={18} radius="xl" variant="light" color={color} title={label} aria-label={label}>
      {state === 'ok' ? <IconCheck size={12} /> : state === 'failed' ? <IconX size={12} /> : <IconCircleDashed size={12} />}
    </ThemeIcon>
  );
}

export function SteamUploadPanel({
  config,
  view,
  version,
  of,
  onChanged,
}: {
  config: SteamConfig;
  view: SteamUploadView;
  version: string;
  of: SteamOfRelease;
  onChanged: () => void;
}) {
  const [ask, setAsk] = useState<SteamRunScope | null>(null);
  const [busy, setBusy] = useState(false);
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
  const { run } = of;
  const active = run !== null && steamRunActive(run);
  // What ran is shown by its own steps, which may not be the profile's of now.
  const steps = run ? run.upload.steps : upload.steps;
  const uploading = active && steps.some((s, i) => s.kind === 'upload' && run.steps[i]?.state === 'running');
  const signIns = upload.steps.some((s) => s.kind === 'preview' || (ask === 'upload' && s.kind === 'upload'));

  const blocked = of.otherRun ? `${of.otherRun.upload.build} is under way on ${upload.machine}.` : view.why;

  const act = async (work: () => Promise<unknown>, done: string, failed: string) => {
    setBusy(true);
    try {
      await work();
      notifySuccess(done);
    } catch (e) {
      notifyError(e, failed);
    } finally {
      setAsk(null);
      setBusy(false);
      onChanged();
    }
  };

  // A run that went well is one line; its steps are only worth the room while they run or when one failed.
  const stepList = run && (active || run.state === 'failed') && (
    <Stack gap={6} mt="sm" mb={0} component="ol" p={0} style={{ listStyle: 'none' }}>
      {steps.slice(0, steamRunSteps(run)).map((s, i) => {
        const at = run.steps[i] ?? null;
        return (
          <Group key={i} component="li" gap="xs" wrap="nowrap" align="flex-start">
            <StepIcon state={at?.state ?? 'waiting'} />
            <div style={{ minWidth: 0 }}>
              <Text size="sm">{s.title}</Text>
              {at?.note && at.state !== 'ok' && (
                <Text size="xs" c={at.state === 'failed' ? 'red' : 'dimmed'} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {at.note}
                </Text>
              )}
            </div>
          </Group>
        );
      })}
    </Stack>
  );
  // A failed step says what went wrong itself.
  const stepSays = run !== null && run.steps.some((s) => s.state === 'failed' && s.note);

  return (
    <Paper withBorder radius="md" p="md">
      <Text size="sm" c="dimmed">
        {active ? (run.scope === 'upload' ? 'Uploading' : 'Checking') : 'Build'}
      </Text>
      <Text fw={700} size="lg" style={{ overflowWrap: 'anywhere' }}>
        {active ? run.upload.build : of.packaged ? view.build : 'Not ready for Steam'}
      </Text>
      {!active && of.packaged && view.builtAt && (
        <Text size="xs" c="dimmed">
          Built <RelativeTime iso={view.builtAt} span size="xs" c="dimmed" /> on {upload.machine}
        </Text>
      )}
      {!active && !of.packaged && (
        <Text size="sm">
          {view.build
            ? `The Steam package on ${upload.machine} is ${of.packagedVersion ?? view.build}${of.packagedVersion ? '' : ', which has no release here'}.`
            : `${upload.machine} has no finished Steam package yet.`}{' '}
          Ask an agent to package {version}.
        </Text>
      )}

      {active && stepList}

      {active ? (
        <Group gap="xs" mt="sm">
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
      ) : of.packaged ? (
        <Group gap="xs" mt="sm">
          <Button size="xs" leftSection={<IconUpload size={14} />} disabled={blocked !== null} onClick={() => setAsk('upload')}>
            Start upload
          </Button>
          <Button size="xs" variant="default" leftSection={<IconListCheck size={14} />} disabled={blocked !== null} onClick={() => setAsk('checks')}>
            Check only
          </Button>
          {blocked && (
            <Text size="xs" c="orange">
              {blocked}
            </Text>
          )}
        </Group>
      ) : null}
      {run && !active && (
        <Text size="xs" c={run.state === 'failed' ? 'red' : 'dimmed'} mt="sm" style={{ overflowWrap: 'anywhere' }}>
          Last: {run.upload.build} {LAST_TEXT[run.scope][run.state]} <RelativeTime iso={run.endedAt ?? run.askedAt} span size="xs" c="dimmed" />
          {run.buildId ? `, Steam build ${run.buildId}` : ''}
        </Text>
      )}

      {!active && stepList}
      {run?.error && !stepSays && (
        <Text size="sm" c="red" mt="xs" style={{ overflowWrap: 'anywhere' }}>
          {run.error}
        </Text>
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
          <List type="ordered" size="sm">
            {upload.steps
              .filter((s) => ask === 'upload' || s.kind !== 'upload')
              .map((s, i) => (
                <List.Item key={i}>{s.title}</List.Item>
              ))}
          </List>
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
    </Paper>
  );
}

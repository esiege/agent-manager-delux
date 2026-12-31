// Settings: where the Assets tab's files are kept (the manager's Azure storage or Google Drive),
// connecting Drive, and moving files from one to the other.
import { ASSET_STORAGE_LABEL, type Asset, type AssetStorage, type AssetStorageView } from '@agent-manager-delux/shared';
import { Alert, Anchor, Button, Code, Group, List, Paper, PasswordInput, Progress, SegmentedControl, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconBrandGoogleDrive, IconRefresh } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { CopyIcon } from './Copy';
import { api, DRIVE_CONNECT_URL } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';
import { LoadError, TableSkeleton } from './States';
import { YouTubeSettings } from './YouTubeSettings';

const load = (signal: AbortSignal) => api.assetStorage(signal);

function size(bytes: number): string {
  return bytes < 1024 ** 3 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

const where = (a: Asset): AssetStorage => a.storage ?? 'manager';

/** Moves every file not where Settings says new files go, a part at a time; stoppable. */
function MoveFiles({ view, onDone }: { view: AssetStorageView; onDone: () => void }) {
  const [progress, setProgress] = useState<{ done: number; total: number; name: string } | null>(null);
  const stop = useRef(false);
  const other: AssetStorage = view.use === 'drive' ? 'manager' : 'drive';
  const count = view.counts[other];
  if (count === 0 && !progress) return null;
  const run = async () => {
    stop.current = false;
    try {
      const all = (await api.assets()).assets.filter((a) => a.status === 'ready' && where(a) !== view.use);
      const total = all.reduce((n, a) => n + a.bytes, 0);
      let done = 0;
      for (const a of all) {
        setProgress({ done, total, name: a.name });
        for (;;) {
          if (stop.current) throw new Error('stopped');
          const res = await api.moveAsset(a.id);
          setProgress({ done: done + (res.done ? a.bytes : (res.asset.moving?.sent ?? 0)), total, name: a.name });
          if (res.done) break;
        }
        done += a.bytes;
      }
      notifySuccess(`Moved ${all.length} files to ${ASSET_STORAGE_LABEL[view.use]}`);
    } catch (e) {
      if ((e as Error).message !== 'stopped') notifyError(e, "Couldn't move every file");
    } finally {
      setProgress(null);
      onDone();
    }
  };
  return (
    <Stack gap={4}>
      {progress ? (
        <>
          <Group justify="space-between">
            <Text size="sm">
              Moving {progress.name}: {size(progress.done)} of {size(progress.total)}
            </Text>
            <Button size="xs" variant="default" onClick={() => (stop.current = true)}>
              Stop
            </Button>
          </Group>
          <Progress value={(progress.done / Math.max(1, progress.total)) * 100} />
          <Text size="xs" c="dimmed">
            Keep this page open until it's done. Stopped part way, a file stays where it was.
          </Text>
        </>
      ) : (
        <Group gap="sm">
          <Button size="xs" variant="light" onClick={run}>
            Move {count} {count === 1 ? 'file' : 'files'} to {ASSET_STORAGE_LABEL[view.use]}
          </Button>
          <Text size="xs" c="dimmed">
            Optional: files stay playable where they are. Moved ones leave {ASSET_STORAGE_LABEL[other]}{other === 'drive' ? " (to Drive's trash)" : ''}.
          </Text>
        </Group>
      )}
    </Stack>
  );
}

/** Making the Google client that Drive and YouTube share, for whichever is set up first. */
export function GoogleClientSetup({ view, onSaved, service }: { view: AssetStorageView; onSaved: (v: AssetStorageView) => void; service: 'drive' | 'youtube' }) {
  const button = service === 'drive' ? 'Connect Google Drive' : 'Connect YouTube';
  const [clientId, setClientId] = useState(view.drive?.clientId ?? '');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      onSaved(await api.saveAssetStorage({ clientId, clientSecret: secret }));
      setSecret('');
      notifySuccess(`Saved. Now press ${button}.`);
    } catch (e) {
      notifyError(e, "Couldn't save the client");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack gap="xs">
      <List type="ordered" size="sm" spacing={4}>
        <List.Item>
          In <Anchor href="https://console.cloud.google.com/projectcreate" target="_blank">Google Cloud</Anchor>, make a project (free), and turn on the{' '}
          {service === 'drive' ? (
            <Anchor href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank">Google Drive API</Anchor>
          ) : (
            <Anchor href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank">YouTube Data API v3</Anchor>
          )}{' '}
          for it.
        </List.Item>
        <List.Item>
          Set up the <Anchor href="https://console.cloud.google.com/auth/overview" target="_blank">OAuth consent screen</Anchor>: External, any app name, your email. On its Branding page, fill in the home page and privacy policy links with{' '}
          <Code>{`${window.location.origin}/privacy`}</Code> and add <Code>{window.location.host}</Code> as an authorized domain. Then, under
          Audience, press <b>Publish app</b>. While it's in Testing, Google says "Access blocked" to anyone not listed as a test user, and ends the sign-in every 7 days.
        </List.Item>
        <List.Item>
          Under <Anchor href="https://console.cloud.google.com/apis/credentials" target="_blank">Credentials</Anchor>, create an <b>OAuth client ID</b> of type{' '}
          <b>Web application</b>, with this as an <b>Authorized redirect URI</b>:
          <Group gap={4} mt={4} wrap="nowrap">
            <Code style={{ overflowWrap: 'anywhere' }}>{view.redirectUri}</Code>
            <CopyIcon value={view.redirectUri} label="Copy the redirect URI" />
          </Group>
        </List.Item>
        <List.Item>Paste its client ID and secret here, save, and press {button}.</List.Item>
      </List>
      <Group align="flex-end" gap="sm" wrap="wrap">
        <TextInput label="Client ID" placeholder="1234-abc.apps.googleusercontent.com" value={clientId} onChange={(e) => setClientId(e.currentTarget.value)} w={360} />
        <PasswordInput
          label="Client secret"
          placeholder={view.drive?.hasSecret ? 'Saved; type to replace it' : 'GOCSPX-...'}
          value={secret}
          onChange={(e) => setSecret(e.currentTarget.value)}
          w={260}
        />
        <Button onClick={save} loading={busy} disabled={!clientId.trim() || (!secret.trim() && !view.drive?.hasSecret)}>
          Save
        </Button>
      </Group>
      <Text size="xs" c="dimmed">
        Google will say the app isn't verified: it's your own app. Choose Advanced, then go on to it.{' '}
        {service === 'drive'
          ? 'The manager asks for your whole Drive so files you put in its folder show up too, but it only reads and changes that one folder.'
          : "The manager asks to upload videos and to see your channel's name; it can't change or delete videos."}
      </Text>
    </Stack>
  );
}

export function AssetStorageSettings() {
  const { data, error, refresh } = usePolling('assetStorage', load, { intervalMs: null });
  const [view, setView] = useState<AssetStorageView | undefined>(undefined);
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const v = view ?? data;

  // Back from Google: say how it went, once.
  useEffect(() => {
    const outcome = params.get('drive');
    if (!outcome) return;
    if (outcome === 'connected') notifySuccess('Google Drive is connected');
    else notifyError(new Error(params.get('why') ?? 'Google said no'), "Couldn't connect Google Drive");
    const next = new URLSearchParams(params);
    next.delete('drive');
    next.delete('why');
    setParams(next, { replace: true });
    document.getElementById('asset-storage')?.scrollIntoView();
  }, [params, setParams]);

  const save = async (input: Parameters<typeof api.saveAssetStorage>[0], done?: string) => {
    setBusy(true);
    try {
      setView(await api.saveAssetStorage(input));
      if (done) notifySuccess(done);
    } catch (e) {
      notifyError(e, "Couldn't change asset storage");
    } finally {
      setBusy(false);
    }
  };

  const d = v?.drive;
  return (
    <>
      <Title order={2} size="h4" mt="xl" mb={4} id="asset-storage">
        Asset storage
      </Title>
      <Text size="sm" c="dimmed" mb="sm">
        Where the files on the{' '}
        <Anchor component={Link} to="/assets">
          Assets
        </Anchor>{' '}
        tab are kept: the manager's own Azure storage, or a folder in your Google Drive. In Drive, each subfolder is a category, and files you put there show up on the tab.
      </Text>
      {!v ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={2} />
        )
      ) : (
        <Paper withBorder p="md" radius="md">
          <Stack gap="md">
            <Stack gap={4}>
              <Text size="sm" fw={600}>
                New files go to
              </Text>
              <SegmentedControl
                value={v.use}
                disabled={busy}
                onChange={(use) => void save({ use: use as AssetStorage }, `New files go to ${ASSET_STORAGE_LABEL[use as AssetStorage]}`)}
                data={[
                  { value: 'manager', label: ASSET_STORAGE_LABEL.manager, disabled: !v.managerAvailable },
                  { value: 'drive', label: ASSET_STORAGE_LABEL.drive, disabled: !d?.connected },
                ]}
                style={{ alignSelf: 'flex-start' }}
              />
              <Text size="xs" c="dimmed">
                {v.counts.manager} files in {ASSET_STORAGE_LABEL.manager} · {v.counts.drive} in Google Drive
              </Text>
            </Stack>
            <MoveFiles view={v} onDone={() => { setView(undefined); refresh(); }} />

            <Stack gap="xs">
              <Group gap="xs">
                <IconBrandGoogleDrive size={18} aria-hidden />
                <Text size="sm" fw={600}>
                  Google Drive
                </Text>
              </Group>
              {d?.error && (
                <Alert color="orange" title="Google Drive stopped working">
                  {d.error}
                </Alert>
              )}
              {d?.connected ? (
                <Group gap="sm" wrap="wrap">
                  <Text size="sm">
                    Connected as {d.email ?? 'your Google account'}
                    {d.folderUrl && (
                      <>
                        {' · '}
                        <Anchor href={d.folderUrl} target="_blank">
                          Open the folder
                        </Anchor>
                      </>
                    )}
                    {d.syncedAt ? ` · read ${new Date(d.syncedAt).toLocaleTimeString()}` : ''}
                  </Text>
                  <Button size="xs" variant="default" leftSection={<IconRefresh size={14} />} loading={busy} onClick={async () => {
                    setBusy(true);
                    try {
                      setView(await api.syncDrive());
                      notifySuccess('Read the Drive folder');
                    } catch (e) {
                      notifyError(e, "Couldn't read the Drive folder");
                    } finally {
                      setBusy(false);
                    }
                  }}>
                    Read the folder now
                  </Button>
                  <Button size="xs" variant="default" component="a" href={DRIVE_CONNECT_URL}>
                    Connect again
                  </Button>
                  <Button
                    size="xs"
                    variant="subtle"
                    color="red"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm('Disconnect Google Drive? The files stay in your Drive, but leave the Assets tab until you connect again.')) void save({ disconnect: true }, 'Google Drive is disconnected');
                    }}
                  >
                    Disconnect
                  </Button>
                </Group>
              ) : (
                <Paper
                  withBorder
                  p="md"
                  radius="md"
                  style={{ background: 'light-dark(var(--mantine-color-gray-0), var(--mantine-color-dark-6))' }}
                >
                  <Stack gap="xs">
                    <Text size="sm" fw={600}>
                      Set up Google Drive (once, about 5 minutes)
                    </Text>
                    <GoogleClientSetup view={v} onSaved={setView} service="drive" />
                    {d?.clientId && d.hasSecret && (
                      <Button component="a" href={DRIVE_CONNECT_URL} leftSection={<IconBrandGoogleDrive size={16} />} style={{ alignSelf: 'flex-start' }}>
                        Connect Google Drive
                      </Button>
                    )}
                  </Stack>
                </Paper>
              )}
            </Stack>
          </Stack>
        </Paper>
      )}
      <YouTubeSettings storage={v} onSaved={setView} />
    </>
  );
}

// Many videos to YouTube at once, from a folder on one of the PCs (shared/src/youtubeBatch.ts). The
// PC does the uploading, so this page only starts, watches, pauses and stops it.
import {
  checkYouTubeBatch,
  YOUTUBE_BATCH,
  YOUTUBE_PRIVACIES,
  YOUTUBE_PRIVACY_LABEL,
  batchTitle,
  youtubeStudioUrl,
  type YouTubeBatchControl,
  type YouTubeBatchesView,
  type YouTubeBatchView,
  type YouTubePrivacy,
  type YouTubeScan,
} from '@agent-manager-delux/shared';
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  Paper,
  Progress,
  Radio,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Table,
  TagsInput,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { IconBrandYoutube, IconFolderSearch } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { LoadError, TableSkeleton } from '../components/States';
import { api, YOUTUBE_PLAYLISTS_URL } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';

const load = (signal: AbortSignal) => api.youtubeBatches(signal);
const loadPlaylists = (signal: AbortSignal) => api.youtubePlaylists(signal);
const PLACE_KEY = 'youtube-batch-place';
const NEW = 'new';

const size = (bytes: number) => (bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`);
const videos = (n: number) => `${n} ${n === 1 ? 'video' : 'videos'}`;
const time = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

type Run = (what: () => Promise<YouTubeBatchesView>, failed: string, done?: string) => Promise<boolean>;

/** Batches wait until the owner has seen one upload that YouTube didn't lock to private. */
function TestFirst({ view, run }: { view: YouTubeBatchesView; run: Run }) {
  if (view.testConfirmedAt) {
    return (
      <Text size="xs" c="dimmed">
        You confirmed on {new Date(view.testConfirmedAt).toLocaleDateString()} that uploads aren't locked to private.{' '}
        <Anchor component="button" size="xs" onClick={() => void run(() => api.confirmYouTubeTest(false), "Couldn't undo it")}>
          Undo
        </Anchor>
      </Text>
    );
  }
  return (
    <Alert color="orange" title="Test one video first">
      <Stack gap="xs" align="flex-start">
        <Text size="sm">
          YouTube can lock a new app's uploads to private. Upload one short video from the{' '}
          <Anchor component={Link} to="/assets" size="sm">
            Assets tab
          </Anchor>
          , then change it to Unlisted in YouTube Studio. If that works, batches can start.
        </Text>
        <Button size="xs" onClick={() => void run(() => api.confirmYouTubeTest(true), "Couldn't save it", 'Batches can start now')}>
          It worked: my test wasn't locked
        </Button>
      </Stack>
    </Alert>
  );
}

function FindVideos({ view, run }: { view: YouTubeBatchesView; run: Run }) {
  const saved = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem(PLACE_KEY) ?? '{}') as { machine?: string; folder?: string };
    } catch {
      return {};
    }
  }, []);
  const [machine, setMachine] = useState<string | null>(view.scan?.machine ?? saved.machine ?? null);
  const [folder, setFolder] = useState(view.scan?.folder ?? saved.folder ?? '');
  const why = view.machines.find((m) => m.machine === machine)?.why;
  const looking = view.scan?.status === 'asked';
  return (
    <Stack gap="xs">
      <Group align="flex-end" gap="sm" wrap="wrap">
        <Select label="PC" data={view.machines.map((m) => m.machine)} value={machine} onChange={setMachine} placeholder="Pick one" w={200} />
        <TextInput
          label="Folder on that PC"
          placeholder="D:\Videos"
          value={folder}
          onChange={(e) => setFolder(e.currentTarget.value)}
          style={{ flex: '1 1 260px' }}
        />
        <Button
          variant="default"
          leftSection={<IconFolderSearch size={16} />}
          loading={looking}
          disabled={!machine || !folder.trim() || Boolean(why)}
          onClick={() => {
            localStorage.setItem(PLACE_KEY, JSON.stringify({ machine, folder }));
            void run(() => api.scanForYouTube(machine!, folder), "Couldn't ask the PC");
          }}
        >
          Find videos
        </Button>
      </Group>
      {why && (
        <Text size="sm" c="orange">
          {why}
        </Text>
      )}
      {looking && (
        <Text size="sm" c="dimmed">
          Waiting for {view.scan!.machine} to list the folder. It picks this up within about a minute.
        </Text>
      )}
      {view.scan?.status === 'failed' && (
        <Text size="sm" c="red">
          {view.scan.error}
        </Text>
      )}
    </Stack>
  );
}

function NewBatch({ view, scan, run }: { view: YouTubeBatchesView; scan: YouTubeScan; run: Run }) {
  const free = useMemo(() => scan.files.filter((f) => !f.skip), [scan]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(free.map((f) => f.path)));
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [privacy, setPrivacy] = useState<YouTubePrivacy>('private');
  const [kids, setKids] = useState<string | null>(null);
  const [syntheticMedia, setSynthetic] = useState(false);
  const [playlist, setPlaylist] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const { data: lists } = usePolling('youtubePlaylists', loadPlaylists, { intervalMs: null });

  const chosen = free.filter((f) => picked.has(f.path));
  const known = scan.files.filter((f) => f.skip);
  const toggle = (paths: string[], on: boolean) =>
    setPicked((now) => {
      const next = new Set(now);
      for (const p of paths)
        if (on) next.add(p);
        else next.delete(p);
      return next;
    });
  const settings = { description, tags, privacy, madeForKids: kids === 'yes', syntheticMedia };
  const wrong = checkYouTubeBatch(settings);
  const days = Math.ceil(chosen.length / YOUTUBE_BATCH.perDay);
  const missing = !chosen.length
    ? 'Pick at least one video'
    : kids === null
      ? 'Say whether they are made for kids'
      : playlist === NEW && !newName.trim()
        ? 'Name the new playlist'
        : null;

  const start = async () => {
    if (privacy === 'public' && !window.confirm(`Publish ${videos(chosen.length)} for everyone to see on ${view.channel}?`)) return;
    setBusy(true);
    const existing = lists?.playlists.find((p) => p.id === playlist);
    await run(
      () =>
        api.startYouTubeBatch({
          scan: scan.id,
          paths: chosen.map((f) => f.path),
          ...settings,
          playlist: playlist === NEW ? { create: newName } : (existing ?? null),
        }),
      "Couldn't start the batch",
      `Started: ${scan.machine} uploads ${videos(chosen.length)}. You can close this page.`,
    );
    setBusy(false);
  };

  return (
    <Stack gap="md">
      <Stack gap={6}>
        <Group justify="space-between">
          <Checkbox
            label={`${chosen.length} of ${videos(free.length)} picked, ${size(chosen.reduce((n, f) => n + f.bytes, 0))}`}
            checked={free.length > 0 && chosen.length === free.length}
            indeterminate={chosen.length > 0 && chosen.length < free.length}
            onChange={(e) =>
              toggle(
                free.map((f) => f.path),
                e.currentTarget.checked,
              )
            }
          />
          <Text size="xs" c="dimmed">
            {[known.length ? `${known.length} already uploaded or queued` : '', scan.ignored ? `${scan.ignored} other files left out (.part files too)` : '']
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </Group>
        {!scan.channelChecked && (
          <Alert color="orange" p="xs">
            The channel's own list couldn't be read to the end, so only videos uploaded from here were compared. Check for ones you uploaded another way.
          </Alert>
        )}
        <Paper withBorder radius="md">
          <ScrollArea.Autosize mah={360}>
            <Table verticalSpacing={4}>
              <Table.Tbody>
                {scan.files.map((f) => (
                  <Table.Tr key={f.path}>
                    <Table.Td w={36}>
                      <Checkbox
                        size="xs"
                        checked={!f.skip && picked.has(f.path)}
                        disabled={Boolean(f.skip)}
                        onChange={(e) => toggle([f.path], e.currentTarget.checked)}
                        aria-label={`Pick ${f.path}`}
                      />
                    </Table.Td>
                    <Table.Td style={{ overflowWrap: 'anywhere' }}>
                      <Text size="sm" c={f.skip ? 'dimmed' : undefined}>
                        {batchTitle(f.path)}
                      </Text>
                      {f.path.includes('/') && (
                        <Text size="xs" c="dimmed">
                          {f.path.slice(0, f.path.lastIndexOf('/'))}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <Text size="xs" c="dimmed">
                        {f.skip?.why === 'queued' ? (
                          'In a batch'
                        ) : f.skip ? (
                          <Anchor size="xs" href={youtubeStudioUrl(f.skip.videoId!)} target="_blank">
                            Already on YouTube
                          </Anchor>
                        ) : (
                          size(f.bytes)
                        )}
                      </Text>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </ScrollArea.Autosize>
        </Paper>
      </Stack>

      {free.length > 0 && (
        <>
          <Title order={3} size="h5">
            For all of them
          </Title>
          <Text size="xs" c="dimmed" mt={-12}>
            Each title is its file's name.
          </Text>
          <Textarea label="Description" value={description} onChange={(e) => setDescription(e.currentTarget.value)} autosize minRows={3} maxRows={10} />
          <TagsInput label="Tags" value={tags} onChange={setTags} placeholder="Type a tag and press Enter" />
          {view.playlistsAllowed ? (
            <Group align="flex-end" gap="sm">
              <Select
                label="Playlist"
                placeholder="None"
                clearable
                searchable
                data={[{ value: NEW, label: 'New playlist...' }, ...(lists?.playlists ?? []).map((p) => ({ value: p.id, label: p.title }))]}
                value={playlist}
                onChange={setPlaylist}
                w={280}
              />
              {playlist === NEW && <TextInput label="Its name" value={newName} onChange={(e) => setNewName(e.currentTarget.value)} maxLength={150} w={280} />}
            </Group>
          ) : (
            <Text size="sm">
              Playlist: Google has to allow that first.{' '}
              <Anchor href={YOUTUBE_PLAYLISTS_URL} size="sm">
                Allow playlists
              </Anchor>{' '}
              <Text span size="xs" c="dimmed">
                (Google's permission for it also covers editing videos; this site never does that.)
              </Text>
            </Text>
          )}
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Who can watch
            </Text>
            <SegmentedControl
              value={privacy}
              onChange={(p) => setPrivacy(p as YouTubePrivacy)}
              data={YOUTUBE_PRIVACIES.map((p) => ({ value: p, label: YOUTUBE_PRIVACY_LABEL[p] }))}
              style={{ alignSelf: 'flex-start' }}
            />
          </Stack>
          <Radio.Group label="Are they made for kids?" value={kids} onChange={setKids}>
            <Group mt={6}>
              <Radio value="no" label="No" />
              <Radio value="yes" label="Yes" />
            </Group>
          </Radio.Group>
          <Checkbox
            checked={syntheticMedia}
            onChange={(e) => setSynthetic(e.currentTarget.checked)}
            label="They have realistic content made or changed with AI"
          />
          <Group justify="space-between">
            <Text size="sm" c={wrong ? 'red' : 'dimmed'}>
              {wrong ?? missing ?? `To ${view.channel}${days > 1 ? `, over ${days} days: ${YOUTUBE_BATCH.perDay} a day at most` : ''}`}
            </Text>
            <Button
              leftSection={<IconBrandYoutube size={16} />}
              loading={busy}
              disabled={Boolean(wrong ?? missing) || !view.testConfirmedAt}
              onClick={() => void start()}
            >
              Upload {videos(chosen.length)} as {YOUTUBE_PRIVACY_LABEL[privacy].toLowerCase()}
            </Button>
          </Group>
        </>
      )}
    </Stack>
  );
}

const STATE = { running: ['blue', 'Uploading'], paused: ['orange', 'Paused'], stopped: ['gray', 'Stopped'], finished: ['teal', 'Finished'] } as const;

function Batch({ b, view, run }: { b: YouTubeBatchView; view: YouTubeBatchesView; run: Run }) {
  const [all, setAll] = useState(false);
  const count = (s: string) => b.items.filter((i) => i.status === s).length;
  const done = count('done') + count('skipped');
  const failed = b.items.filter((i) => i.status === 'failed');
  const unlisted = b.items.filter((i) => i.playlistError);
  const now = b.items.find((i) => i.status === 'uploading');
  const bytes = b.items.reduce((n, i) => n + (i.status === 'done' || i.status === 'skipped' ? i.bytes : i.status === 'uploading' ? i.sent : 0), 0);
  const waiting = b.state === 'running' && !now && (view.today.waitUntil !== null || view.today.count >= view.today.most);
  // The uploader reports every half minute; while it waits, every five.
  const quiet = b.state === 'running' && Date.parse(view.now) - Date.parse(b.seenAt ?? b.createdAt) > 12 * 60_000;
  // Nothing has begun: the PC picks a batch up at its next heartbeat, then sends its first part.
  const starting = b.state === 'running' && !now && !waiting && !quiet && b.items.every((i) => i.status === 'queued');
  const [color, label] = STATE[b.state];
  const act = (action: YouTubeBatchControl['action'], failedWhat: string) => void run(() => api.controlYouTubeBatch({ id: b.id, action }), failedWhat);
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="xs">
        <Group justify="space-between" wrap="wrap">
          <Group gap="xs">
            <Badge color={waiting ? 'gray' : color}>{waiting ? 'Waiting for tomorrow' : starting ? 'Starting' : label}</Badge>
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              {b.folder} on {b.machine}
            </Text>
          </Group>
          <Group gap="xs">
            {b.state === 'running' && (
              <Button size="xs" variant="default" onClick={() => act('pause', "Couldn't pause it")}>
                Pause
              </Button>
            )}
            {b.state === 'paused' && (
              <Button size="xs" onClick={() => act('resume', "Couldn't resume it")}>
                Resume
              </Button>
            )}
            {b.state !== 'stopped' && b.state !== 'paused' && (failed.length > 0 || unlisted.length > 0) && (
              <Button size="xs" variant="default" onClick={() => act('retry', "Couldn't retry them")}>
                Retry failed
              </Button>
            )}
            {(b.state === 'running' || b.state === 'paused') && (
              <Button
                size="xs"
                variant="subtle"
                color="red"
                onClick={() => {
                  if (window.confirm('Stop this batch for good? Videos already uploaded stay on YouTube.')) act('stop', "Couldn't stop it");
                }}
              >
                Stop
              </Button>
            )}
          </Group>
        </Group>
        <Progress
          value={starting ? 100 : (bytes / Math.max(1, b.bytes)) * 100}
          animated={starting}
          color={starting ? 'gray' : failed.length ? 'orange' : undefined}
          aria-label={starting ? 'Starting' : 'The whole batch'}
        />
        <Text size="sm">
          {done} of {b.count} uploaded, {size(bytes)} of {size(b.bytes)} · {YOUTUBE_PRIVACY_LABEL[b.settings.privacy]} on {b.channel}
          {b.settings.playlist ? ` · in ${b.settings.playlist.title}` : ''}
        </Text>
        {starting && (
          <Text size="sm" c="dimmed">
            Waiting for {b.machine} to start. The first progress shows within a minute or two.
          </Text>
        )}
        {now && b.state === 'running' && (
          <Stack gap={4}>
            <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
              Now: {now.title}, {Math.round((now.sent / now.bytes) * 100)}% of {size(now.bytes)}
            </Text>
            <Progress size="xs" value={(now.sent / now.bytes) * 100} aria-label="This video" />
          </Stack>
        )}
        {waiting && (
          <Text size="sm" c="dimmed">
            {view.today.why ?? `Today's ${view.today.most} uploads are used up`}. It goes on by itself
            {view.today.waitUntil ? ` ${time(view.today.waitUntil)}` : ' after midnight, Pacific time'}.
          </Text>
        )}
        {quiet && (
          <Text size="sm" c="orange">
            {b.machine} {b.seenAt ? `hasn't said anything since ${time(b.seenAt)}` : "hasn't started yet"}. Is it on and signed in? It goes on where it was.
          </Text>
        )}
        {b.why && <Alert color="orange">{b.why}</Alert>}
        {failed.map((i) => (
          <Text key={i.n} size="sm" c="red" style={{ overflowWrap: 'anywhere' }}>
            {i.title}: {i.error}
          </Text>
        ))}
        {unlisted.length > 0 && (
          <Text size="sm" c="orange">
            {videos(unlisted.length)} uploaded but not added to the playlist: {unlisted[0]!.playlistError}
          </Text>
        )}
        {done > 0 && (
          <Anchor component="button" size="xs" onClick={() => setAll(!all)} style={{ alignSelf: 'flex-start' }}>
            {all ? 'Hide' : 'Show'} the uploaded videos
          </Anchor>
        )}
        {all &&
          b.items
            .filter((i) => i.videoId)
            .map((i) => (
              <Text key={i.n} size="sm" style={{ overflowWrap: 'anywhere' }}>
                <Anchor size="sm" href={youtubeStudioUrl(i.videoId!)} target="_blank">
                  {i.title}
                </Anchor>
                {i.status === 'skipped' ? ' (was on YouTube already)' : i.privacy ? ` · ${YOUTUBE_PRIVACY_LABEL[i.privacy]}` : ''}
              </Text>
            ))}
      </Stack>
    </Paper>
  );
}

export function YouTubeBatchPage() {
  const { data, error, refresh } = usePolling('youtubeBatches', load, { intervalMs: 15_000 });
  const [changed, setChanged] = useState<YouTubeBatchesView | null>(null);
  // A change's own answer shows at once; the next reading takes over.
  useEffect(() => setChanged(null), [data]);
  const view = changed ?? data;
  const run: Run = async (what, failed, done) => {
    try {
      setChanged(await what());
      if (done) notifySuccess(done);
      return true;
    } catch (e) {
      notifyError(e, failed);
      return false;
    }
  };
  return (
    <>
      <PageHeader title="YouTube, from a PC folder">
        <Button variant="default" component={Link} to="/assets">
          Back to Assets
        </Button>
      </PageHeader>
      {!view ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={6} />
        )
      ) : (
        <Stack gap="lg" maw={960}>
          <Text size="sm" c="dimmed">
            Upload a folder of videos straight from the PC they're on. That PC does the work, so you can close this site; after a restart it goes on once you
            sign in to Windows.
          </Text>
          {!view.connected ? (
            <Button component={Link} to="/settings#youtube" leftSection={<IconBrandYoutube size={16} />} style={{ alignSelf: 'flex-start' }}>
              Connect YouTube first
            </Button>
          ) : (
            <>
              <TestFirst view={view} run={run} />
              {view.batches.map((b) => (
                <Batch key={b.id} b={b} view={view} run={run} />
              ))}
              <Paper withBorder p="md" radius="md">
                <Stack gap="md">
                  <Group justify="space-between">
                    <Title order={2} size="h4">
                      New batch
                    </Title>
                    <Text size="xs" c="dimmed">
                      {view.today.count} of {view.today.most} uploads used today
                    </Text>
                  </Group>
                  <FindVideos view={view} run={run} />
                  {view.scan?.status === 'done' &&
                    (view.scan.files.length ? (
                      <NewBatch key={`${view.scan.id} ${view.batches[0]?.id ?? ''}`} view={view} scan={view.scan} run={run} />
                    ) : (
                      <Text size="sm">No finished videos in that folder{view.scan.ignored ? ` (${view.scan.ignored} other files)` : ''}.</Text>
                    ))}
                </Stack>
              </Paper>
            </>
          )}
        </Stack>
      )}
    </>
  );
}

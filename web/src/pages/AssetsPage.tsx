// The Assets tab: music, sound effects, pictures and videos kept for a game project. Every file
// sits in a category the person names; music plays in the bar at the bottom, videos and pictures
// open full size. Files are kept in the manager's own storage until deleted.

import {
  ASSET_KIND_LABEL,
  ASSET_LIMITS,
  assetTypeFromName,
  type Asset,
  type AssetKind,
} from '@agent-manager-delux/shared';
import {
  ActionIcon,
  Alert,
  Anchor,
  Autocomplete,
  Badge,
  Button,
  Card,
  Chip,
  CloseButton,
  Group,
  Menu,
  Modal,
  Paper,
  Progress,
  SegmentedControl,
  Select,
  SimpleGrid,
  Slider,
  Stack,
  TagsInput,
  Text,
  Textarea,
  TextInput,
  Title,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  IconCloudUpload,
  IconDots,
  IconDownload,
  IconFile,
  IconLink,
  IconMusic,
  IconPencil,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconPlayerSkipBackFilled,
  IconPlayerSkipForwardFilled,
  IconRepeat,
  IconRepeatOnce,
  IconSearch,
  IconTrash,
  IconVolume,
} from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type RefObject } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { PictureViewer } from '../components/PictureViewer';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { api, assetFileUrl } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';

const load = (signal: AbortSignal) => api.assets(signal);
const ALL = '*';

function fileSize(bytes: number): string {
  if (bytes === 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

/** A length to show beside a file: tenths of a second for short sounds. */
function clock(seconds: number | undefined): string {
  if (seconds !== undefined && seconds < 10) return `${seconds.toFixed(1)} s`;
  return mmss(seconds);
}

function mmss(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return '';
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** How long a sound or clip runs, read by the browser before it goes up; undefined if it can't tell in a few seconds. */
function measure(file: File, kind: 'audio' | 'video'): Promise<number | undefined> {
  return new Promise((resolve) => {
    const el = document.createElement(kind);
    const url = URL.createObjectURL(file);
    const done = (value: number | undefined) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      el.removeAttribute('src');
      resolve(value !== undefined && Number.isFinite(value) ? value : undefined);
    };
    const timer = setTimeout(() => done(undefined), 4000);
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(el.duration);
    el.onerror = () => done(undefined);
    el.src = url;
  });
}

// ---- Uploads ----

interface Upload {
  key: string;
  name: string;
  sent: number;
  total: number;
  state: 'waiting' | 'sending' | 'done' | 'failed';
  error?: string;
}

function useUploads(onDone: () => void) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const queue = useRef<{ key: string; file: File; category?: string; project?: string | null }[]>([]);
  const running = useRef(false);

  const patch = (key: string, next: Partial<Upload>) => setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...next } : u)));

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    while (queue.current.length > 0) {
      const { key, file, category, project } = queue.current.shift()!;
      patch(key, { state: 'sending' });
      try {
        const contentType = file.type || assetTypeFromName(file.name);
        const kind = contentType.split('/')[0];
        const duration = kind === 'audio' || kind === 'video' ? await measure(file, kind) : undefined;
        const made = await api.createAsset({ fileName: file.name, contentType, bytes: file.size, category, project, duration });
        for (let i = 0; i < made.parts; i++) {
          await api.assetPart(made.asset.id, i, file.slice(i * made.partBytes, (i + 1) * made.partBytes));
          patch(key, { sent: Math.min(file.size, (i + 1) * made.partBytes) });
        }
        await api.finishAsset(made.asset.id);
        patch(key, { state: 'done', sent: file.size });
        onDone();
      } catch (e) {
        patch(key, { state: 'failed', error: (e as Error).message });
      }
    }
    running.current = false;
  }, [onDone]);

  const add = useCallback(
    (files: File[], category?: string, project?: string | null) => {
      const big = files.filter((f) => f.size > ASSET_LIMITS.bytes);
      if (big.length) notifyError(new Error(`${big.map((f) => f.name).join(', ')}: over ${ASSET_LIMITS.bytes / 1024 ** 3} GB`), 'Too big to add');
      const fresh = files
        .filter((f) => f.size > 0 && f.size <= ASSET_LIMITS.bytes)
        .map((file) => ({ key: `${Date.now()}-${Math.random()}`, file, category, project }));
      if (fresh.length === 0) return;
      queue.current.push(...fresh);
      setUploads((list) => [...list, ...fresh.map((f) => ({ key: f.key, name: f.file.name, sent: 0, total: f.file.size, state: 'waiting' as const }))]);
      void run();
    },
    [run],
  );

  const clear = () => setUploads((list) => list.filter((u) => u.state === 'waiting' || u.state === 'sending'));
  return { uploads, add, clear };
}

function UploadList({ uploads, onClear }: { uploads: Upload[]; onClear: () => void }) {
  if (uploads.length === 0) return null;
  const finished = uploads.every((u) => u.state === 'done' || u.state === 'failed');
  return (
    <Paper withBorder p="sm" radius="md" mb="md">
      <Group justify="space-between" mb={6}>
        <Text size="sm" fw={600}>
          {finished ? 'Added' : `Adding ${uploads.filter((u) => u.state !== 'done' && u.state !== 'failed').length} files`}
        </Text>
        {finished && <CloseButton size="sm" onClick={onClear} aria-label="Clear the list" />}
      </Group>
      <Stack gap={6}>
        {uploads.map((u) => (
          <div key={u.key}>
            <Group justify="space-between" gap="xs" wrap="nowrap">
              <Text size="xs" truncate>
                {u.name}
              </Text>
              <Text size="xs" c={u.state === 'failed' ? 'red' : 'dimmed'} style={{ flexShrink: 0 }}>
                {u.state === 'failed' ? u.error : u.state === 'done' ? 'Done' : u.state === 'waiting' ? 'Waiting' : `${fileSize(u.sent)} of ${fileSize(u.total)}`}
              </Text>
            </Group>
            <Progress size="xs" value={(u.sent / u.total) * 100} color={u.state === 'failed' ? 'red' : u.state === 'done' ? 'green' : 'blue'} />
          </div>
        ))}
      </Stack>
    </Paper>
  );
}

// ---- The music bar ----

interface Player {
  current: Asset | null;
  playing: boolean;
  play: (asset: Asset, list: Asset[]) => void;
  toggle: () => void;
}

function MusicBar({ track, list, onTrack, playing, onPlaying, audio }: {
  track: Asset;
  list: Asset[];
  onTrack: (a: Asset | null) => void;
  playing: boolean;
  onPlaying: (p: boolean) => void;
  audio: RefObject<HTMLAudioElement | null>;
}) {
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(track.duration ?? 0);
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('am:assetVolume') ?? 0.8));
  const [repeat, setRepeat] = useState<'off' | 'all' | 'one'>('off');
  const at = list.findIndex((a) => a.id === track.id);
  const step = (by: number) => {
    if (list.length === 0) return;
    const next = list[(at + by + list.length) % list.length]!;
    onTrack(next);
  };

  useEffect(() => {
    if (audio.current) audio.current.volume = volume;
    localStorage.setItem('am:assetVolume', String(volume));
  }, [volume, audio]);

  return (
    <Paper
      withBorder
      shadow="md"
      p="xs"
      radius="md"
      style={{ position: 'sticky', bottom: 8, zIndex: 20, marginTop: 16 }}
      aria-label="Music player"
    >
      <audio
        ref={audio}
        src={assetFileUrl(track.id)}
        autoPlay
        loop={repeat === 'one'}
        onPlay={() => onPlaying(true)}
        onPause={() => onPlaying(false)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          setLength(e.currentTarget.duration);
          e.currentTarget.volume = volume;
        }}
        onEnded={() => {
          if (repeat === 'all' || at < list.length - 1) step(1);
          else onPlaying(false);
        }}
      />
      <Group gap="sm" wrap="nowrap">
        <Group gap={2} wrap="nowrap">
          <ActionIcon variant="subtle" onClick={() => step(-1)} aria-label="Previous">
            <IconPlayerSkipBackFilled size={16} />
          </ActionIcon>
          <ActionIcon size="lg" radius="xl" onClick={() => (playing ? audio.current?.pause() : void audio.current?.play())} aria-label={playing ? 'Pause' : 'Play'}>
            {playing ? <IconPlayerPauseFilled size={18} /> : <IconPlayerPlayFilled size={18} />}
          </ActionIcon>
          <ActionIcon variant="subtle" onClick={() => step(1)} aria-label="Next">
            <IconPlayerSkipForwardFilled size={16} />
          </ActionIcon>
        </Group>
        <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
          <Group justify="space-between" gap="xs" wrap="nowrap">
            <Text size="sm" fw={600} truncate>
              {track.name}
            </Text>
            <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
              {mmss(time)} / {mmss(length)}
            </Text>
          </Group>
          <Slider
            size="xs"
            min={0}
            max={length || 1}
            step={0.1}
            value={Math.min(time, length || 1)}
            label={(v) => mmss(v)}
            onChange={(v) => {
              if (audio.current) audio.current.currentTime = v;
              setTime(v);
            }}
            aria-label="Seek"
          />
        </Stack>
        <Tooltip label={repeat === 'off' ? 'Repeat: off' : repeat === 'all' ? 'Repeat: the list' : 'Repeat: this one'}>
          <ActionIcon
            variant={repeat === 'off' ? 'subtle' : 'light'}
            color={repeat === 'off' ? 'gray' : 'blue'}
            onClick={() => setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')}
            aria-label="Repeat"
          >
            {repeat === 'one' ? <IconRepeatOnce size={16} /> : <IconRepeat size={16} />}
          </ActionIcon>
        </Tooltip>
        <Group gap={4} wrap="nowrap" visibleFrom="sm" w={110}>
          <IconVolume size={16} aria-hidden />
          <Slider size="xs" min={0} max={1} step={0.01} value={volume} onChange={setVolume} label={null} style={{ flex: 1 }} aria-label="Volume" />
        </Group>
        <CloseButton
          onClick={() => {
            audio.current?.pause();
            onTrack(null);
          }}
          aria-label="Close the player"
        />
      </Group>
    </Paper>
  );
}

// ---- One asset ----

function AssetMenu({ asset, onEdit, onDelete }: { asset: Asset; onEdit: () => void; onDelete: () => void }) {
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" aria-label={`More for ${asset.name}`} onClick={(e) => e.stopPropagation()}>
          <IconDots size={16} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
        <Menu.Item leftSection={<IconPencil size={14} />} onClick={onEdit}>
          Edit
        </Menu.Item>
        <Menu.Item leftSection={<IconDownload size={14} />} component="a" href={assetFileUrl(asset.id, true)}>
          Download ({fileSize(asset.bytes)})
        </Menu.Item>
        <Menu.Item
          leftSection={<IconLink size={14} />}
          onClick={() => {
            void navigator.clipboard.writeText(`${location.origin}${assetFileUrl(asset.id)}`);
            notifySuccess('Link copied: it opens for you signed in, and for agents with a key');
          }}
        >
          Copy link
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item leftSection={<IconTrash size={14} />} color="red" onClick={onDelete}>
          Delete
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

function Meta({ asset }: { asset: Asset }) {
  const bits = [clock(asset.duration), fileSize(asset.bytes), asset.project ?? '', asset.storage === 'drive' ? 'Drive' : ''].filter(Boolean);
  return (
    <Text size="xs" c="dimmed" truncate>
      {bits.join(' · ')}
      {asset.source.type === 'feedback' ? ' · from feedback' : ''}
      {asset.moving ? ` · moving, ${Math.round((asset.moving.sent / asset.bytes) * 100)}%` : ''}
    </Text>
  );
}

function SoundRow({ asset, player, list, onEdit, onDelete }: { asset: Asset; player: Player; list: Asset[]; onEdit: () => void; onDelete: () => void }) {
  const on = player.current?.id === asset.id;
  return (
    <Paper withBorder p={6} radius="md" bg={on ? 'var(--mantine-color-blue-light)' : undefined}>
      <Group gap="sm" wrap="nowrap">
        <ActionIcon
          radius="xl"
          size="lg"
          variant={on ? 'filled' : 'light'}
          onClick={() => (on ? player.toggle() : player.play(asset, list))}
          aria-label={on && player.playing ? `Pause ${asset.name}` : `Play ${asset.name}`}
        >
          {on && player.playing ? <IconPlayerPauseFilled size={16} /> : <IconPlayerPlayFilled size={16} />}
        </ActionIcon>
        <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
          <Text size="sm" fw={500} truncate>
            {asset.name}
          </Text>
          <Meta asset={asset} />
        </Stack>
        <Group gap={4} visibleFrom="sm" wrap="nowrap">
          {asset.tags.slice(0, 3).map((t) => (
            <Badge key={t} size="xs" variant="default">
              {t}
            </Badge>
          ))}
        </Group>
        <AssetMenu asset={asset} onEdit={onEdit} onDelete={onDelete} />
      </Group>
    </Paper>
  );
}

function Tile({ asset, onOpen, onEdit, onDelete }: { asset: Asset; onOpen: () => void; onEdit: () => void; onDelete: () => void }) {
  const src = assetFileUrl(asset.id);
  return (
    <Card withBorder padding={0} radius="md">
      <UnstyledButton onClick={onOpen} aria-label={`Open ${asset.name}`} style={{ display: 'block', position: 'relative', aspectRatio: '16 / 10', overflow: 'hidden', background: 'var(--mantine-color-dark-7)' }}>
        {asset.kind === 'image' ? (
          <img src={src} alt={asset.name} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
        ) : asset.kind === 'video' ? (
          <>
            <video src={`${src}#t=0.5`} preload="metadata" muted playsInline style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
            <IconPlayerPlayFilled size={36} color="white" style={{ position: 'absolute', inset: 0, margin: 'auto', opacity: 0.85, filter: 'drop-shadow(0 0 4px #000)' }} />
          </>
        ) : (
          <IconFile size={40} color="gray" style={{ position: 'absolute', inset: 0, margin: 'auto' }} />
        )}
      </UnstyledButton>
      <Group gap={4} p={8} wrap="nowrap">
        <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
          <Text size="sm" fw={500} truncate>
            {asset.name}
          </Text>
          <Meta asset={asset} />
        </Stack>
        <AssetMenu asset={asset} onEdit={onEdit} onDelete={onDelete} />
      </Group>
    </Card>
  );
}

function EditAsset({ asset, categories, projects, onClose, onSaved }: { asset: Asset; categories: string[]; projects: string[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(asset.name);
  const [category, setCategory] = useState(asset.category);
  const [project, setProject] = useState(asset.project ?? '');
  const [tags, setTags] = useState(asset.tags);
  const [notes, setNotes] = useState(asset.notes);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.updateAsset({ id: asset.id, name, category, project: project || null, tags, notes });
      onSaved();
      onClose();
    } catch (e) {
      notifyError(e, "Couldn't save the asset");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title="Edit asset">
      <Stack gap="sm">
        <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={ASSET_LIMITS.nameLength} />
        <Autocomplete label="Category" description="Pick one, or type a new one" data={categories} value={category} onChange={setCategory} maxLength={ASSET_LIMITS.categoryLength} />
        <Autocomplete label="Project" description="The game it's for; empty for any" data={projects} value={project} onChange={setProject} maxLength={ASSET_LIMITS.projectLength} />
        <TagsInput label="Tags" value={tags} onChange={setTags} maxTags={ASSET_LIMITS.tags} clearable />
        <Textarea label="Notes" autosize minRows={2} value={notes} onChange={(e) => setNotes(e.currentTarget.value)} maxLength={ASSET_LIMITS.notesLength} />
        <Text size="xs" c="dimmed">
          {asset.storage === 'drive' ? 'In Google Drive: a new category moves the file to that subfolder. ' : ''}
          {asset.fileName} · {asset.contentType} · added by {asset.by} on {new Date(asset.createdAt).toLocaleDateString()}
          {asset.source.type === 'feedback' ? ` · from the feedback request "${asset.source.title}"` : ''}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy} disabled={!name.trim()}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

// ---- The page ----

export function AssetsPage() {
  const { data, error, loading, refresh } = usePolling('assets', load, { intervalMs: 60_000 });
  const { uploads, add, clear } = useUploads(refresh);
  const [kind, setKind] = useState<AssetKind | typeof ALL>(ALL);
  const [category, setCategory] = useState<string>(ALL);
  const [project, setProject] = useState<string>(ALL);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Asset | null>(null);
  const [video, setVideo] = useState<Asset | null>(null);
  const [pictureAt, setPictureAt] = useState<number | null>(null);
  const [track, setTrack] = useState<Asset | null>(null);
  const [trackList, setTrackList] = useState<Asset[]>([]);
  const [playing, setPlaying] = useState(false);
  const [dragging, setDragging] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);

  const all = useMemo(() => data?.assets ?? [], [data]);
  const ready = useMemo(() => all.filter((a) => a.status === 'ready'), [all]);
  const stuck = useMemo(() => all.filter((a) => a.status === 'uploading' && Date.now() - Date.parse(a.createdAt) > 3_600_000), [all]);
  const categories = useMemo(() => [...new Set(ready.map((a) => a.category))].sort((a, b) => a.localeCompare(b)), [ready]);
  const projects = useMemo(() => [...new Set(ready.map((a) => a.project).filter((p): p is string => Boolean(p)))].sort(), [ready]);

  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return ready
      .filter((a) => kind === ALL || a.kind === kind)
      .filter((a) => category === ALL || a.category === category)
      .filter((a) => project === ALL || a.project === project)
      .filter((a) => {
        const hay = `${a.name} ${a.fileName} ${a.category} ${a.tags.join(' ')} ${a.notes}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [ready, kind, category, project, search]);

  const groups = useMemo(() => {
    const by = new Map<string, Asset[]>();
    for (const a of shown) by.set(a.category, [...(by.get(a.category) ?? []), a]);
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [shown]);
  const pictures = useMemo(() => shown.filter((a) => a.kind === 'image'), [shown]);
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const a of ready) if ((kind === ALL || a.kind === kind) && (project === ALL || a.project === project)) c.set(a.category, (c.get(a.category) ?? 0) + 1);
    return c;
  }, [ready, kind, project]);

  const player: Player = {
    current: track,
    playing,
    play: (asset, list) => {
      setTrackList(list);
      setTrack(asset);
    },
    toggle: () => (playing ? audio.current?.pause() : void audio.current?.play()),
  };

  const remove = async (asset: Asset) => {
    if (!window.confirm(`Delete "${asset.name}"? Its file goes too.`)) return;
    try {
      await api.deleteAsset(asset.id);
      if (track?.id === asset.id) setTrack(null);
      refresh();
    } catch (e) {
      notifyError(e, "Couldn't delete the asset");
    }
  };

  const addFiles = (files: File[]) => add(files, category === ALL ? undefined : category, project === ALL ? undefined : project);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    addFiles([...e.dataTransfer.files]);
  };

  const totalBytes = ready.reduce((sum, a) => sum + a.bytes, 0);

  return (
    <div
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={onDrop}
      style={{ position: 'relative', minHeight: '70vh' }}
    >
      <PageHeader title="Assets">
        <TextInput leftSection={<IconSearch size={14} />} placeholder="Search names, tags, notes" value={search} onChange={(e) => setSearch(e.currentTarget.value)} w={240} />
        <Button leftSection={<IconCloudUpload size={16} />} onClick={() => picker.current?.click()} disabled={data?.storage === null}>
          Add files
        </Button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles([...(e.currentTarget.files ?? [])]);
            e.currentTarget.value = '';
          }}
        />
      </PageHeader>

      {dragging && (
        <Paper
          withBorder
          radius="md"
          style={{ position: 'absolute', inset: 0, zIndex: 30, borderStyle: 'dashed', borderWidth: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'color-mix(in srgb, var(--mantine-color-body) 85%, transparent)', pointerEvents: 'none' }}
        >
          <Stack align="center" gap={4}>
            <IconCloudUpload size={48} />
            <Text fw={600}>Drop to add{category !== ALL ? ` to ${category}` : ''}</Text>
          </Stack>
        </Paper>
      )}

      {data?.storage === null && (
        <Alert color="orange" mb="md" title="No storage">
          This Agent Manager Delux has no file storage set up (BLOB_ACCOUNT), so assets can't be added.
        </Alert>
      )}
      <UploadList uploads={uploads} onClear={clear} />

      <Stack gap="xs" mb="md">
        <Group gap="sm" wrap="wrap">
          <SegmentedControl
            size="xs"
            value={kind}
            onChange={(v) => setKind(v as AssetKind | typeof ALL)}
            data={[{ value: ALL, label: 'All' }, ...(['audio', 'video', 'image', 'other'] as const).map((k) => ({ value: k, label: ASSET_KIND_LABEL[k] }))]}
          />
          {projects.length > 0 && (
            <Select size="xs" w={180} value={project} onChange={(v) => setProject(v ?? ALL)} data={[{ value: ALL, label: 'Every project' }, ...projects]} allowDeselect={false} aria-label="Project" />
          )}
          {data && (
            <Text size="xs" c="dimmed">
              {ready.length} files · {fileSize(totalBytes)} · new files go to{' '}
              {data.storage === 'drive' ? 'Google Drive' : data.storage === 'azure' ? "the manager's Azure storage" : 'a local folder'} (
              <Anchor component={Link} to="/settings#asset-storage" size="xs">
                change
              </Anchor>
              )
              {data.drive && (
                <>
                  {' · '}
                  <Anchor href={data.drive.folderUrl} target="_blank" size="xs">
                    Drive folder
                  </Anchor>
                  {data.drive.error ? ` · Drive: ${data.drive.error}` : ''}
                </>
              )}
            </Text>
          )}
        </Group>
        {categories.length > 0 && (
          <Chip.Group multiple={false} value={category} onChange={setCategory}>
            <Group gap={6}>
              <Chip size="xs" value={ALL}>
                Every category
              </Chip>
              {categories
                .filter((c) => (counts.get(c) ?? 0) > 0 || c === category)
                .map((c) => (
                  <Chip key={c} size="xs" value={c}>
                    {c} ({counts.get(c) ?? 0})
                  </Chip>
                ))}
            </Group>
          </Chip.Group>
        )}
      </Stack>

      {error && !data && <LoadError message={error.message} onRetry={refresh} />}
      {!data && loading && <TableSkeleton rows={6} />}
      {data && ready.length === 0 && uploads.length === 0 && (
        <EmptyState title="No assets yet">
          Drop music, sound effects, pictures or videos anywhere on this page, or use Add files. Each file lands in a category (music, sound effects, videos,
          pictures) that you can rename or change. On the Feedback tab, "Keep as asset" saves a recorded clip here for good.
        </EmptyState>
      )}
      {data && ready.length > 0 && shown.length === 0 && <EmptyState title="Nothing matches">Try another category, kind or search.</EmptyState>}

      {stuck.length > 0 && (
        <Alert color="gray" mb="md" title={`${stuck.length} upload${stuck.length > 1 ? 's' : ''} didn't finish`}>
          <Group gap="xs">
            {stuck.map((a) => (
              <Badge key={a.id} variant="default" rightSection={<CloseButton size="xs" onClick={() => void remove(a)} aria-label={`Delete ${a.name}`} />}>
                {a.name}
              </Badge>
            ))}
          </Group>
        </Alert>
      )}

      <Stack gap="lg">
        {groups.map(([name, items]) => {
          const sounds = items.filter((a) => a.kind === 'audio');
          const tiles = items.filter((a) => a.kind !== 'audio');
          return (
            <section key={name}>
              <Group gap="xs" mb="xs">
                {sounds.length > 0 && tiles.length === 0 && <IconMusic size={18} aria-hidden />}
                <Title order={2} size="h4">
                  {name}
                </Title>
                <Text size="sm" c="dimmed">
                  {items.length}
                </Text>
                {sounds.length > 1 && (
                  <Button size="compact-xs" variant="light" leftSection={<IconPlayerPlayFilled size={12} />} onClick={() => player.play(sounds[0]!, sounds)}>
                    Play all
                  </Button>
                )}
              </Group>
              {sounds.length > 0 && (
                <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing={6} mb={tiles.length ? 'sm' : 0}>
                  {sounds.map((a) => (
                    <SoundRow key={a.id} asset={a} player={player} list={sounds} onEdit={() => setEditing(a)} onDelete={() => void remove(a)} />
                  ))}
                </SimpleGrid>
              )}
              {tiles.length > 0 && (
                <SimpleGrid cols={{ base: 2, sm: 3, md: 4, xl: 6 }} spacing="sm">
                  {tiles.map((a) => (
                    <Tile
                      key={a.id}
                      asset={a}
                      onOpen={() => {
                        if (a.kind === 'video') setVideo(a);
                        else if (a.kind === 'image') setPictureAt(pictures.indexOf(a));
                        else window.location.href = assetFileUrl(a.id, true);
                      }}
                      onEdit={() => setEditing(a)}
                      onDelete={() => void remove(a)}
                    />
                  ))}
                </SimpleGrid>
              )}
            </section>
          );
        })}
      </Stack>

      {track && (
        <MusicBar
          track={track}
          list={trackList}
          onTrack={setTrack}
          playing={playing}
          onPlaying={setPlaying}
          audio={audio}
        />
      )}

      <Modal opened={video !== null} onClose={() => setVideo(null)} title={video?.name} size="xl" centered>
        {video && (
          <Stack gap="xs">
            <video src={assetFileUrl(video.id)} controls autoPlay playsInline style={{ width: '100%', maxHeight: '75vh', background: '#000', borderRadius: 4 }} />
            <Group justify="space-between">
              <Meta asset={video} />
              <Button size="xs" variant="default" component="a" href={assetFileUrl(video.id, true)} leftSection={<IconDownload size={14} />}>
                Download
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
      <PictureViewer pictures={pictures.map((a) => ({ id: a.id, src: assetFileUrl(a.id), title: a.name }))} at={pictureAt} onAt={setPictureAt} />
      {editing && <EditAsset asset={editing} categories={categories} projects={projects} onClose={() => setEditing(null)} onSaved={refresh} />}
    </div>
  );
}

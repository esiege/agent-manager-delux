// The Assets tab: music, sound effects, pictures and videos kept for a game project. Every file
// sits in a category the person names; music plays in the bar at the bottom, videos and pictures
// open full size. Files are kept in the manager's own storage until deleted.

import {
  ASSET_KIND_LABEL,
  ASSET_LIMITS,
  assetTypeFromName,
  YOUTUBE_PRIVACY_LABEL,
  youtubeUrl,
  type Asset,
  type AssetKind,
} from '@agent-manager-delux/shared';
import {
  ActionIcon,
  Affix,
  Alert,
  Anchor,
  Autocomplete,
  Badge,
  Button,
  Card,
  Checkbox,
  Chip,
  CloseButton,
  Group,
  Menu,
  Modal,
  Paper,
  Portal,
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
  IconBrandYoutube,
  IconChevronDown,
  IconChevronRight,
  IconChevronUp,
  IconCircleCheckFilled,
  IconCloudUpload,
  IconCopy,
  IconDots,
  IconDownload,
  IconFile,
  IconFolder,
  IconFolderPlus,
  IconFolderSymlink,
  IconHistory,
  IconLink,
  IconMusic,
  IconPencil,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconPlayerSkipBackFilled,
  IconPlayerSkipForwardFilled,
  IconPlus,
  IconReplace,
  IconRepeat,
  IconRepeatOnce,
  IconSearch,
  IconTrash,
  IconUpload,
  IconVolume,
} from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent, type RefObject } from 'react';
import { Link } from 'react-router';
import { AssetMoveStrip } from '../components/AssetMove';
import { PageHeader } from '../components/PageHeader';
import { PictureViewer } from '../components/PictureViewer';
import { YouTubeQueueStrip } from '../components/YouTubeQueueStrip';
import { YouTubeUpload } from '../components/YouTubeUpload';
import { leaveYouTubeUpload, sendToYouTube, useYouTubeSending } from '../lib/youtubeUpload';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { api, assetFileUrl, assetLinkUrl } from '../lib/api';
import { copyAssetImage, downloadAsset } from '../lib/assetDownload';
import { convertsTo, PICTURE_FORMATS, usePictureFormat } from '../lib/pictureFormat';
import { replacementFile } from '../lib/assetReplace';
import { notifyError, notifyInfo, notifySuccess, notifyUndo } from '../lib/notify';
import { usePolling } from '../lib/usePolling';
import { NO_PROJECT, setSiteProject, spelledAs, usePageProjects, useSiteProject } from '../lib/siteProject';

const load = (signal: AbortSignal) => api.assets(signal);
const ALL = '*';
/** The project picker's value for Shared: files of no project. */
const SHARED = '';
/** Where the browser remembers the project picked. */
const PROJECT_KEY = 'am:assetProject';
const OPEN_KEY = 'am:assetOpenFolders';
const sameProject = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
const projectOptions = (projects: string[]) => [...projects.map((p) => ({ value: p, label: p })), { value: SHARED, label: 'Shared (no project)' }];
/** What assets being dragged carry: their ids. */
const DRAG_TYPE = 'application/x-am-assets';

/** Picking assets to move together, and dragging them to a folder. */
interface Picking {
  picked: Set<string>;
  toggle: (id: string) => void;
  dragStart: (e: DragEvent, id: string) => void;
  /** The asset shown briefly lit, after its name in the upload list is clicked. */
  flash: string | null;
  /** Files from the computer are being dragged over the page: each asset shows its Replace zone. */
  fileDrag: boolean;
  /** Files dropped on an asset: one becomes its new version; several are added to its folder. */
  replaceWith: (asset: Asset, files: File[]) => void;
  /** The pointer is on a Replace zone, not on its folder. */
  overZone: () => void;
}

/** Whether files from outside the page are being dragged, not the page's own assets (a dragged picture carries its file too). */
function dragsFiles(data: DataTransfer | null): boolean {
  const types = [...(data?.types ?? [])];
  return types.includes('Files') && !types.includes(DRAG_TYPE);
}

/**
 * The part of an asset (a picture's whole preview) that shows while files are dragged over the page:
 * drop a file on it and it becomes the asset's new version (same name, same folder).
 */
function ReplaceZone({ asset, picking, style }: { asset: Asset; picking: Picking; style: CSSProperties }) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!picking.fileDrag) setOver(false);
  }, [picking.fileDrag]);
  if (!picking.fileDrag) return null;
  return (
    <div
      aria-label={`Replace ${asset.name}`}
      onDragOver={(e) => {
        if (!dragsFiles(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        picking.overZone();
        if (!over) setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        picking.replaceWith(asset, [...e.dataTransfer.files]);
      }}
      style={{
        position: 'absolute',
        zIndex: 3,
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        padding: 4,
        borderRadius: 6,
        border: `2px dashed ${over ? 'var(--mantine-color-green-5)' : 'var(--mantine-color-orange-5)'}`,
        background: over ? 'color-mix(in srgb, var(--mantine-color-green-9) 60%, transparent)' : undefined,
        ...style,
      }}
    >
      <span
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '2px 8px',
          borderRadius: 4,
          background: 'color-mix(in srgb, var(--mantine-color-dark-8) 85%, transparent)',
          color: 'white',
          fontSize: 12,
          fontWeight: 600,
          pointerEvents: 'none',
        }}
      >
        <IconReplace size={14} />
        {over ? 'Drop to replace' : 'Replace'}
      </span>
    </div>
  );
}

/** The outline of a picked asset, or of the one just jumped to. */
function outlineOf(picked: boolean, flash: boolean): string | undefined {
  if (flash) return '3px solid var(--mantine-color-yellow-5)';
  return picked ? '2px solid var(--mantine-color-blue-filled)' : undefined;
}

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
  /** The file is a new version of an asset already there (same name in the same folder, or picked). */
  version?: number;
  /** The asset it made, once it is there. */
  asset?: Asset;
}

function useUploads(onDone: () => void, onReplaced?: (asset: Asset) => void) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const queue = useRef<{ key: string; file: File; category?: string; project?: string | null; replaces?: string }[]>([]);
  const running = useRef(false);

  const patch = (key: string, next: Partial<Upload>) => setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...next } : u)));

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    while (queue.current.length > 0) {
      const { key, file, category, project, replaces } = queue.current.shift()!;
      patch(key, { state: 'sending' });
      try {
        const contentType = file.type || assetTypeFromName(file.name);
        const kind = contentType.split('/')[0];
        const duration = kind === 'audio' || kind === 'video' ? await measure(file, kind) : undefined;
        const made = await api.createAsset({ fileName: file.name, contentType, bytes: file.size, category, project, duration, replaces });
        for (let i = 0; i < made.parts; i++) {
          await api.assetPart(made.asset.id, i, file.slice(i * made.partBytes, (i + 1) * made.partBytes));
          patch(key, { sent: Math.min(file.size, (i + 1) * made.partBytes) });
        }
        const done = await api.finishAsset(made.asset.id);
        patch(key, { state: 'done', sent: file.size, asset: done.asset, ...(made.asset.replaces ? { version: done.asset.version } : {}) });
        // A file put in place of a picked asset can be taken back.
        if (replaces && done.asset.id === replaces && done.asset.history?.length) onReplaced?.(done.asset);
        onDone();
      } catch (e) {
        patch(key, { state: 'failed', error: (e as Error).message });
      }
    }
    running.current = false;
  }, [onDone, onReplaced]);

  const add = useCallback(
    (files: File[], category?: string, project?: string | null, replaces?: string) => {
      const big = files.filter((f) => f.size > ASSET_LIMITS.bytes);
      if (big.length) notifyError(new Error(`${big.map((f) => f.name).join(', ')}: over ${ASSET_LIMITS.bytes / 1024 ** 3} GB`), 'Too big to add');
      const fresh = files
        .filter((f) => f.size > 0 && f.size <= ASSET_LIMITS.bytes)
        .map((file) => ({ key: `${Date.now()}-${Math.random()}`, file, category, project, replaces }));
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

/** The files being added, in a small panel in the bottom right corner (above the music bar when it shows). */
function UploadList({ uploads, onClear, onShow, raised }: { uploads: Upload[]; onClear: () => void; onShow: (asset: Asset) => void; raised: boolean }) {
  const [open, setOpen] = useState(true);
  if (uploads.length === 0) return null;
  const left = uploads.filter((u) => u.state !== 'done' && u.state !== 'failed').length;
  const failed = uploads.filter((u) => u.state === 'failed').length;
  const title = left > 0
    ? `Adding ${left} file${left > 1 ? 's' : ''}`
    : `${uploads.length - failed} file${uploads.length - failed === 1 ? '' : 's'} added${failed ? `, ${failed} failed` : ''}`;
  return (
    <Affix position={{ bottom: raised ? 88 : 16, right: 16 }} zIndex={150}>
      <Paper withBorder shadow="lg" radius="md" w={340} style={{ overflow: 'hidden' }} aria-label="Files being added">
        <Group justify="space-between" wrap="nowrap" px="sm" py={8} bg="var(--mantine-color-default-hover)">
          <Text size="sm" fw={600} truncate>
            {title}
          </Text>
          <Group gap={2} wrap="nowrap">
            <ActionIcon variant="subtle" color="gray" size="sm" onClick={() => setOpen((o) => !o)} aria-label={open ? 'Collapse' : 'Expand'}>
              {open ? <IconChevronDown size={16} /> : <IconChevronUp size={16} />}
            </ActionIcon>
            {left === 0 && <CloseButton size="sm" onClick={onClear} aria-label="Close" />}
          </Group>
        </Group>
        {open && (
          <Stack gap={8} p="sm" mah={260} style={{ overflowY: 'auto' }}>
            {uploads.map((u) => (
              <div key={u.key}>
                <Group justify="space-between" gap="xs" wrap="nowrap">
                  <Text
                    size="xs"
                    truncate
                    {...(u.asset
                      ? {
                          component: 'button' as const,
                          type: 'button' as const,
                          onClick: () => onShow(u.asset!),
                          title: 'Show it on the page',
                          style: { background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left' as const, color: 'inherit', textDecoration: 'underline dotted' },
                        }
                      : {})}
                  >
                    {u.name}
                    {u.version ? (
                      <Text span size="xs" c="dimmed">
                        {' '}
                        · version {u.version}
                      </Text>
                    ) : null}
                  </Text>
                  {u.state === 'done' ? (
                    <IconCircleCheckFilled size={16} color="var(--mantine-color-green-6)" style={{ flexShrink: 0 }} />
                  ) : (
                    <Text size="xs" c={u.state === 'failed' ? 'red' : 'dimmed'} style={{ flexShrink: 0 }}>
                      {u.state === 'failed' ? u.error : u.state === 'waiting' ? 'Waiting' : `${fileSize(u.sent)} of ${fileSize(u.total)}`}
                    </Text>
                  )}
                </Group>
                {u.state !== 'done' && (
                  <Progress size="xs" mt={2} value={(u.sent / u.total) * 100} color={u.state === 'failed' ? 'red' : 'blue'} />
                )}
              </div>
            ))}
          </Stack>
        )}
      </Paper>
    </Affix>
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
        src={assetFileUrl(track.id, false, track.version ?? 1)}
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

/** What can be done to one asset, from its ⋯ menu. */
interface AssetActions {
  onEdit: () => void;
  onMove: () => void;
  onDelete: () => void;
  /** Pick a file that becomes the asset's new version. */
  onReplace: () => void;
  /** Its earlier versions, to look at or restore. */
  onVersions: () => void;
  /** For a video: the dialog that uploads it to YouTube. */
  onYouTube: () => void;
  /** Goes on with an upload to YouTube that stopped part way. */
  onYouTubeResume: () => void;
  onYouTubeStop: () => void;
}

/** Where a right-click opened the menu, on the screen. */
type MenuPoint = { x: number; y: number };

/** Right-click on an asset opens its menu there. With Shift, the browser's own menu comes. */
function useRightClick() {
  const [at, setAt] = useState<MenuPoint | null>(null);
  const onContextMenu = (e: MouseEvent) => {
    if (e.shiftKey) return;
    e.preventDefault();
    setAt({ x: e.clientX, y: e.clientY });
  };
  return { at, onContextMenu, closeMenu: () => setAt(null) };
}

function AssetMenu({
  asset,
  at,
  onCloseAt,
  onEdit,
  onMove,
  onDelete,
  onReplace,
  onVersions,
  onYouTube,
  onYouTubeResume,
  onYouTubeStop,
}: { asset: Asset; at: MenuPoint | null; onCloseAt: () => void } & AssetActions) {
  const sending = useYouTubeSending().has(asset.id);
  const format = usePictureFormat();
  const converts = convertsTo(asset.contentType, format) !== null;
  const items = (
        <Menu.Dropdown onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
          <Menu.Item leftSection={<IconPencil size={14} />} onClick={onEdit}>
            Edit
          </Menu.Item>
          <Menu.Item leftSection={<IconFolderSymlink size={14} />} onClick={onMove}>
            Move to folder
          </Menu.Item>
          <Menu.Item leftSection={<IconUpload size={14} />} onClick={onReplace}>
            Upload new version
          </Menu.Item>
          <Menu.Item leftSection={<IconHistory size={14} />} onClick={onVersions}>
            Versions{asset.history?.length ? ` (${asset.history.length + 1})` : ''}
          </Menu.Item>
          <Menu.Item leftSection={<IconDownload size={14} />} onClick={() => void downloadAsset(asset.id, asset.name, asset.bytes)}>
            {converts ? `Download as ${PICTURE_FORMATS.find((f) => f.value === format)!.label}` : `Download (${fileSize(asset.bytes)})`}
          </Menu.Item>
          {converts && (
            <Menu.Item leftSection={<IconDownload size={14} />} onClick={() => void downloadAsset(asset.id, asset.name, asset.bytes, undefined, 'original')}>
              Download as uploaded ({fileSize(asset.bytes)})
            </Menu.Item>
          )}
          <Menu.Item
            leftSection={<IconLink size={14} />}
            onClick={() => {
              void navigator.clipboard.writeText(assetLinkUrl(asset.id));
              notifySuccess('Link copied: it opens for you signed in, and for agents with a key');
            }}
          >
            Copy link
          </Menu.Item>
          {asset.kind === 'video' &&
            (asset.youtubeUpload ? (
              <>
                {!sending && (
                  <Menu.Item leftSection={<IconBrandYoutube size={14} />} onClick={onYouTubeResume}>
                    Resume YouTube upload
                  </Menu.Item>
                )}
                <Menu.Item leftSection={<IconBrandYoutube size={14} />} onClick={onYouTubeStop}>
                  Stop YouTube upload
                </Menu.Item>
              </>
            ) : (
              <Menu.Item leftSection={<IconBrandYoutube size={14} />} onClick={onYouTube}>
                Upload to YouTube
              </Menu.Item>
            ))}
          {asset.youtube?.[0] && (
            <Menu.Item leftSection={<IconBrandYoutube size={14} />} component="a" href={youtubeUrl(asset.youtube[0].videoId)} target="_blank">
              Watch on YouTube
            </Menu.Item>
          )}
          <Menu.Divider />
          <Menu.Item leftSection={<IconTrash size={14} />} color="red" onClick={onDelete}>
            Delete
          </Menu.Item>
        </Menu.Dropdown>
  );
  return (
    <Group gap={2} wrap="nowrap">
      {asset.kind === 'image' && (
        <Tooltip label="Copy image">
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label={`Copy ${asset.name}`}
            onClick={(e) => {
              e.stopPropagation();
              void copyAssetImage(asset.id, asset.name, asset.bytes, asset.version);
            }}
          >
            <IconCopy size={16} />
          </ActionIcon>
        </Tooltip>
      )}
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <ActionIcon variant="subtle" color="gray" aria-label={`More for ${asset.name}`} onClick={(e) => e.stopPropagation()}>
            <IconDots size={16} />
          </ActionIcon>
        </Menu.Target>
        {items}
      </Menu>
      {at && (
        <Portal>
          <Menu key={`${at.x},${at.y}`} opened onClose={onCloseAt} position="bottom-start" offset={2} withinPortal>
            <Menu.Target>
              <div style={{ position: 'fixed', left: at.x, top: at.y, width: 1, height: 1 }} />
            </Menu.Target>
            {items}
          </Menu>
        </Portal>
      )}
    </Group>
  );
}

function Meta({ asset }: { asset: Asset }) {
  const sending = useYouTubeSending().has(asset.id);
  const bits = [asset.history?.length ? `v${asset.version ?? 1}` : '', clock(asset.duration), fileSize(asset.bytes), asset.storage === 'drive' ? 'Drive' : ''].filter(Boolean);
  return (
    <Text size="xs" c="dimmed" truncate>
      {bits.join(' · ')}
      {asset.source.type === 'feedback' ? ' · from feedback' : ''}
      {asset.moving ? ` · moving, ${Math.round((asset.moving.sent / asset.bytes) * 100)}%` : ''}
      {asset.youtubeUpload ? ` · to YouTube, ${Math.round((asset.youtubeUpload.sent / asset.youtubeUpload.bytes) * 100)}%${sending ? '' : ' (stopped)'}` : ''}
      {asset.youtube?.[0] && (
        <>
          {' · '}
          <Anchor href={youtubeUrl(asset.youtube[0].videoId)} target="_blank" size="xs" title={`${asset.youtube[0].title}, uploaded as ${YOUTUBE_PRIVACY_LABEL[asset.youtube[0].privacy].toLowerCase()}`}>
            YouTube
          </Anchor>
        </>
      )}
    </Text>
  );
}

function SoundRow({ asset, player, list, picking, ...actions }: { asset: Asset; player: Player; list: Asset[]; picking: Picking } & AssetActions) {
  const on = player.current?.id === asset.id;
  const picked = picking.picked.has(asset.id);
  const { at, onContextMenu, closeMenu } = useRightClick();
  return (
    <Paper
      withBorder
      p={6}
      radius="md"
      bg={on ? 'var(--mantine-color-blue-light)' : undefined}
      draggable
      onDragStart={(e) => picking.dragStart(e, asset.id)}
      onContextMenu={onContextMenu}
      id={`asset-${asset.id}`}
      style={{ position: 'relative', outline: outlineOf(picked, picking.flash === asset.id), transition: 'outline-color 0.3s' }}
    >
      <ReplaceZone asset={asset} picking={picking} style={{ top: 4, bottom: 4, right: 4, width: '45%', alignItems: 'center' }} />
      <Group gap="sm" wrap="nowrap">
        <Checkbox size="xs" checked={picked} onChange={() => picking.toggle(asset.id)} aria-label={`Pick ${asset.name}`} />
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
        <AssetMenu asset={asset} at={at} onCloseAt={closeMenu} {...actions} />
      </Group>
    </Paper>
  );
}

function Tile({ asset, picking, onOpen, ...actions }: { asset: Asset; picking: Picking; onOpen: () => void } & AssetActions) {
  // By version: the browser keeps each one's file, and shows a new version as soon as it's there.
  const src = assetFileUrl(asset.id, false, asset.version ?? 1);
  const picked = picking.picked.has(asset.id);
  const { at, onContextMenu, closeMenu } = useRightClick();
  return (
    <Card
      withBorder
      padding={0}
      radius="md"
      draggable
      onDragStart={(e) => picking.dragStart(e, asset.id)}
      onContextMenu={onContextMenu}
      id={`asset-${asset.id}`}
      style={{ position: 'relative', outline: outlineOf(picked, picking.flash === asset.id), transition: 'outline-color 0.3s' }}
    >
      <Checkbox
        size="xs"
        checked={picked}
        onChange={() => picking.toggle(asset.id)}
        aria-label={`Pick ${asset.name}`}
        style={{ position: 'absolute', top: 6, left: 6, zIndex: 2 }}
      />
      <div style={{ position: 'relative' }}>
      <ReplaceZone asset={asset} picking={picking} style={{ inset: 0 }} />
      <UnstyledButton onClick={onOpen} aria-label={`Open ${asset.name}`} style={{ display: 'block', width: '100%', position: 'relative', aspectRatio: '16 / 10', overflow: 'hidden', background: 'var(--mantine-color-dark-7)' }}>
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
      </div>
      <Group gap={4} p={8} wrap="nowrap">
        <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
          <Text size="sm" fw={500} truncate>
            {asset.name}
          </Text>
          <Meta asset={asset} />
        </Stack>
        <AssetMenu asset={asset} at={at} onCloseAt={closeMenu} {...actions} />
      </Group>
    </Card>
  );
}

/** An asset's file now and its earlier versions, newest first: open, download, restore or delete each. */
function Versions({ asset, onClose, onChanged, onReplace }: { asset: Asset; onClose: () => void; onChanged: () => void; onReplace: (a: Asset) => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  const current = asset.version ?? 1;
  const rows = [
    { version: current, fileName: asset.fileName, contentType: asset.contentType, bytes: asset.bytes, by: asset.versionBy ?? asset.by, createdAt: asset.versionAt ?? asset.createdAt },
    ...(asset.history ?? []),
  ];
  const change = async (version: number, what: 'restore' | 'remove') => {
    if (what === 'remove' && !window.confirm(`Delete version ${version} of "${asset.name}" for good?`)) return;
    setBusy(version);
    try {
      await api.assetVersion({ id: asset.id, version, [what]: true });
      notifySuccess(what === 'restore' ? `Version ${version} is current again` : `Version ${version} deleted`);
      onChanged();
    } catch (e) {
      notifyError(e, what === 'restore' ? "Couldn't restore that version" : "Couldn't delete that version");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal opened onClose={onClose} title={`Versions of ${asset.name}`} size="lg">
      <Stack gap="sm">
        <Group justify="space-between" wrap="nowrap">
          <Text size="sm" c="dimmed">
            Adding a file with the same name to this folder makes a new version; the one it replaces is kept here.
          </Text>
          <Button size="xs" variant="light" leftSection={<IconUpload size={14} />} onClick={() => onReplace(asset)} style={{ flexShrink: 0 }}>
            Upload new version
          </Button>
        </Group>
        {rows.map((v) => {
          const now = v.version === current;
          return (
            <Paper key={v.version} withBorder radius="md" p="xs" bg={now ? 'var(--mantine-color-blue-light)' : undefined}>
              <Group gap="sm" wrap="nowrap">
                <Anchor href={assetFileUrl(asset.id, false, v.version)} target="_blank" rel="noreferrer" style={{ flexShrink: 0 }}>
                  {v.contentType.startsWith('image/') ? (
                    <img src={assetFileUrl(asset.id, false, v.version)} alt={`Version ${v.version}`} style={{ width: 72, height: 48, objectFit: 'contain', background: 'var(--mantine-color-dark-7)', borderRadius: 4, display: 'block' }} />
                  ) : (
                    <Group w={72} h={48} justify="center" style={{ background: 'var(--mantine-color-dark-7)', borderRadius: 4 }}>
                      <IconFile size={20} color="gray" />
                    </Group>
                  )}
                </Anchor>
                <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
                  <Group gap={6} wrap="nowrap">
                    <Text size="sm" fw={600}>
                      Version {v.version}
                    </Text>
                    {now && (
                      <Badge size="xs" variant="filled">
                        Current
                      </Badge>
                    )}
                  </Group>
                  <Text size="xs" c="dimmed" truncate>
                    {v.fileName} · {fileSize(v.bytes)} · {new Date(v.createdAt).toLocaleString()} · {v.by}
                  </Text>
                </Stack>
                <Group gap={4} wrap="nowrap">
                  <Tooltip label="Download">
                    <ActionIcon variant="subtle" color="gray" onClick={() => void downloadAsset(asset.id, asset.name, v.bytes, v.version)} aria-label={`Download version ${v.version}`}>
                      <IconDownload size={16} />
                    </ActionIcon>
                  </Tooltip>
                  {!now && (
                    <>
                      <Button size="xs" variant="light" loading={busy === v.version} onClick={() => void change(v.version, 'restore')}>
                        Restore
                      </Button>
                      <Tooltip label="Delete this version">
                        <ActionIcon variant="subtle" color="red" disabled={busy !== null} onClick={() => void change(v.version, 'remove')} aria-label={`Delete version ${v.version}`}>
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Tooltip>
                    </>
                  )}
                </Group>
              </Group>
            </Paper>
          );
        })}
      </Stack>
    </Modal>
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
        {/* What is being edited: the picture, the clip or the sound itself. */}
        {asset.kind === 'image' && (
          <img
            src={assetFileUrl(asset.id, false, asset.version ?? 1)}
            alt={asset.name}
            style={{ width: '100%', maxHeight: 260, objectFit: 'contain', background: 'var(--mantine-color-dark-7)', borderRadius: 6, display: 'block' }}
          />
        )}
        {asset.kind === 'video' && (
          <video
            src={assetFileUrl(asset.id, false, asset.version ?? 1)}
            controls
            preload="metadata"
            playsInline
            style={{ width: '100%', maxHeight: 260, background: '#000', borderRadius: 6, display: 'block' }}
          />
        )}
        {asset.kind === 'audio' && <audio src={assetFileUrl(asset.id, false, asset.version ?? 1)} controls preload="none" style={{ width: '100%' }} />}
        <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={ASSET_LIMITS.nameLength} />
        <Autocomplete label="Folder" description="Pick one, or type a new one" data={categories} value={category} onChange={setCategory} maxLength={ASSET_LIMITS.categoryLength} />
        <Autocomplete label="Project" description="The game it's for; empty for Shared (no project)" data={projects} value={project} onChange={setProject} maxLength={ASSET_LIMITS.projectLength} />
        <TagsInput label="Tags" value={tags} onChange={setTags} maxTags={ASSET_LIMITS.tags} clearable />
        <Textarea label="Notes" autosize minRows={2} value={notes} onChange={(e) => setNotes(e.currentTarget.value)} maxLength={ASSET_LIMITS.notesLength} />
        <Text size="xs" c="dimmed">
          {asset.storage === 'drive' ? 'In Google Drive: another folder moves the file to that subfolder. ' : ''}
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

/** Moves picked assets to a folder, in this project or another; a new folder is made. */
function MoveAssets({ ids, project, projects, foldersOf, onClose, onMove }: {
  ids: string[];
  project: string;
  projects: string[];
  foldersOf: (project: string | null) => string[];
  onClose: () => void;
  onMove: (project: string | null, folder: string) => Promise<void>;
}) {
  const [to, setTo] = useState(project);
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await onMove(to === SHARED ? null : to, folder.trim());
      onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={ids.length === 1 ? 'Move to folder' : `Move ${ids.length} files to folder`}>
      <Stack gap="sm">
        <Select label="Project" data={projectOptions(projects)} value={to} onChange={(v) => setTo(v ?? project)} allowDeselect={false} />
        <Autocomplete
          label="Folder"
          description="Pick one, or type a new one"
          data={foldersOf(to === SHARED ? null : to).sort((a, b) => a.localeCompare(b))}
          value={folder}
          onChange={setFolder}
          maxLength={ASSET_LIMITS.categoryLength}
          data-autofocus
          onKeyDown={(e) => {
            if (e.key === 'Enter' && folder.trim()) void go();
          }}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={go} loading={busy} disabled={!folder.trim()}>
            Move
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Names a new folder, or a folder's new name. */
function NameFolder({ project, renaming, onClose, onDone }: { project: string | null; renaming: string | null; onClose: () => void; onDone: (name: string | null) => void }) {
  const [name, setName] = useState(renaming ?? '');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const res = renaming ? await api.assetFolder({ project, name: renaming, renameTo: name }) : await api.assetFolder({ project, name });
      onDone(res.name);
      onClose();
    } catch (e) {
      notifyError(e, renaming ? "Couldn't rename the folder" : "Couldn't make the folder");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={renaming ? `Rename "${renaming}"` : `New folder in ${project ?? 'Shared'}`}>
      <Stack gap="sm">
        <TextInput
          label="Name"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          maxLength={ASSET_LIMITS.categoryLength}
          data-autofocus
          onKeyDown={(e) => {
            if (e.key === 'Enter' && name.trim()) void save();
          }}
        />
        {renaming && (
          <Text size="xs" c="dimmed">
            Its files move along. The name of another folder puts the two together.
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy} disabled={!name.trim() || name.trim() === renaming}>
            {renaming ? 'Rename' : 'Make folder'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Makes a project on the Assets tab. */
function NameProject({ onClose, onDone }: { onClose: () => void; onDone: (name: string) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      onDone((await api.assetProject(name.trim())).name);
      onClose();
    } catch (e) {
      notifyError(e, "Couldn't make the project");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title="New project">
      <Stack gap="sm">
        <TextInput
          label="Name"
          description="The game's name, as agents give it with --game"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          maxLength={ASSET_LIMITS.projectLength}
          data-autofocus
          onKeyDown={(e) => {
            if (e.key === 'Enter' && name.trim()) void save();
          }}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy} disabled={!name.trim()}>
            Make project
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** A name for a pasted picture, which comes as "image.png". */
function pastedName(file: File): string {
  const at = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const ext = (file.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg').replace(/\W.*$/, '');
  return `Pasted ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}.${ext}`;
}

// ---- The page ----

export function AssetsPage() {
  const { data, error, loading, refresh } = usePolling('assets', load, { intervalMs: 60_000 });
  /** After a file replaced an asset: a notice whose Undo brings back the version it replaced and drops the new one. */
  const onReplaced = useCallback(
    (a: Asset) => {
      const before = a.history?.[0]?.version;
      const now = a.version ?? 1;
      if (before === undefined) return;
      notifyUndo(`Replaced "${a.name}" (now version ${now})`, () => {
        void (async () => {
          try {
            await api.assetVersion({ id: a.id, version: before, restore: true });
            await api.assetVersion({ id: a.id, version: now, remove: true });
            notifySuccess(`"${a.name}" is back to version ${before}`);
          } catch (e) {
            notifyError(e, "Couldn't undo the replace");
          } finally {
            refresh();
          }
        })();
      });
    },
    [refresh],
  );
  const { uploads, add, clear } = useUploads(refresh, onReplaced);
  /** Files from the computer are being dragged somewhere over the page. */
  const [fileDrag, setFileDrag] = useState(false);
  const [kind, setKind] = useState<AssetKind | typeof ALL>(ALL);
  const [category, setCategory] = useState<string>(ALL);
  /** The project picked in the header (SHARED for files of no project), else the one last open here. */
  const site = useSiteProject();
  const [lastProject] = useState<string | null>(() => localStorage.getItem(PROJECT_KEY));
  const pickedProject = site === NO_PROJECT ? SHARED : (site ?? lastProject);
  const [newProject, setNewProject] = useState(false);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Asset | null>(null);
  const [video, setVideo] = useState<Asset | null>(null);
  const [pictureAt, setPictureAt] = useState<number | null>(null);
  const [track, setTrack] = useState<Asset | null>(null);
  const [trackList, setTrackList] = useState<Asset[]>([]);
  const [playing, setPlaying] = useState(false);
  const [dragging, setDragging] = useState(false);
  /** The folder something is being dragged over. */
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [moving, setMoving] = useState<string[] | null>(null);
  /** The folder dialog: a new folder (''), or the folder being renamed. */
  const [naming, setNaming] = useState<string | null>(null);
  /** The folder last used (opened, closed, added to, clicked in): a pasted picture goes there. */
  const [current, setCurrent] = useState<string | null>(null);
  /** The asset just jumped to from the upload list, lit for a moment. */
  const [flash, setFlash] = useState<string | null>(null);
  /** The asset to scroll to once its folder shows. */
  const [goTo, setGoTo] = useState<string | null>(null);
  /** The asset whose versions show. */
  const [versionsOf, setVersionsOf] = useState<string | null>(null);
  /** The videos being put on YouTube. */
  const [toYouTube, setToYouTube] = useState<Asset[] | null>(null);
  /** Picking videos for YouTube: only videos show, each folder open. */
  const [forYouTube, setForYouTube] = useState(false);
  const stopYouTube = async (a: Asset) => {
    if (!a.youtubeUpload || !window.confirm(`Stop uploading "${a.youtubeUpload.title}" to YouTube? What's sent so far is dropped, and nothing shows on your channel.`)) return;
    leaveYouTubeUpload(a.id);
    try {
      await api.stopYouTubeUpload({ id: a.id, startedAt: a.youtubeUpload.startedAt });
    } catch (e) {
      notifyError(e, "Couldn't stop the upload");
    } finally {
      refresh();
    }
  };
  /** The asset a picked file becomes the new version of. */
  const replacing = useRef<Asset | null>(null);
  const versionPicker = useRef<HTMLInputElement | null>(null);
  const pickVersion = (a: Asset) => {
    replacing.current = a;
    versionPicker.current?.click();
  };
  const audio = useRef<HTMLAudioElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  /** The folder the file picker adds to; undefined: the one picked above, if any. */
  const pickInto = useRef<string | undefined>(undefined);

  const all = useMemo(() => data?.assets ?? [], [data]);
  const ready = useMemo(() => all.filter((a) => a.status === 'ready'), [all]);
  const projects = useMemo(() => data?.projects ?? [], [data]);
  // The project shown: the one picked, else the one with the most files, else Shared.
  const project = useMemo(() => {
    if (pickedProject === SHARED) return SHARED;
    const found = spelledAs(pickedProject, projects);
    // One picked in the header that has no files yet shows empty, ready for its first.
    if (found && (site || projects.includes(found))) return found;
    const most = new Map<string, number>();
    for (const a of ready) if (a.project) most.set(a.project, (most.get(a.project) ?? 0) + 1);
    return [...most.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? SHARED;
  }, [pickedProject, site, projects, ready]);
  const proj = project === SHARED ? null : project;
  const setProject = (p: string) => {
    setSiteProject(p === SHARED ? NO_PROJECT : p);
  };
  usePageProjects({ projects, one: project === SHARED ? NO_PROJECT : project, none: true });
  // Another project, picked here or in the header: its folders and files, with nothing ticked.
  useEffect(() => {
    setCategory(ALL);
    setPicked(new Set());
  }, [project]);
  useEffect(() => {
    if (site) localStorage.setItem(PROJECT_KEY, project);
  }, [site, project]);
  const inProject = useMemo(() => ready.filter((a) => sameProject(a.project, proj)), [ready, proj]);
  const categories = useMemo(
    () =>
      [...new Set([...(data?.folders ?? []).filter((f) => sameProject(f.project, proj)).map((f) => f.name), ...inProject.map((a) => a.category)])].sort((a, b) =>
        a.localeCompare(b),
      ),
    [data, inProject, proj],
  );
  /** Folders by project, for moving files to another project. */
  const foldersOf = (p: string | null) => [
    ...new Set([...(data?.folders ?? []).filter((f) => sameProject(f.project, p)).map((f) => f.name), ...ready.filter((a) => sameProject(a.project, p)).map((a) => a.category)]),
  ];

  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return inProject
      .filter((a) => kind === ALL || a.kind === kind)
      .filter((a) => category === ALL || a.category === category)
      .filter((a) => {
        const hay = `${a.name} ${a.fileName} ${a.category} ${a.tags.join(' ')} ${a.notes}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [inProject, kind, category, search]);

  /** The ticked videos that can go: not one on its way already. In the order they show. */
  const videosPicked = ready
    .filter((a) => picked.has(a.id) && a.kind === 'video' && !a.youtubeUpload)
    .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const pickForYouTube = (on: boolean) => {
    setForYouTube(on);
    setKind(on ? 'video' : ALL);
    // Ticked already, for moving: the videos among them stay ticked.
    setPicked(on ? new Set(videosPicked.map((a) => a.id)) : new Set());
  };
  const filtering = kind !== ALL || search.trim() !== '';
  const groups = useMemo(() => {
    const by = new Map<string, Asset[]>();
    // Empty folders show too, unless a filter is on.
    if (!filtering) for (const f of categories) if (category === ALL || f === category) by.set(f, []);
    for (const a of shown) by.set(a.category, [...(by.get(a.category) ?? []), a]);
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [shown, filtering, categories, category]);
  /** Folders opened by hand ("project/folder"), remembered; the rest start collapsed. */
  const [opened, setOpened] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const folderKey = (name: string) => `${project}/${name}`.toLowerCase();
  // A search, a kind filter or one folder picked above shows its files without opening by hand.
  const isOpen = (name: string) => filtering || category !== ALL || opened.has(folderKey(name));
  const setOpen = (name: string, on: boolean) =>
    setOpened((prev) => {
      const next = new Set(prev);
      if (on) next.add(folderKey(name));
      else next.delete(folderKey(name));
      localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
      return next;
    });
  const pictures = useMemo(() => shown.filter((a) => a.kind === 'image' && isOpen(a.category)), [shown, opened, filtering, category]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const a of inProject) if (kind === ALL || a.kind === kind) c.set(a.category, (c.get(a.category) ?? 0) + 1);
    return c;
  }, [inProject, kind]);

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

  const addFiles = (files: File[], into?: string) => {
    const folder = into ?? (category === ALL ? undefined : category);
    if (folder) {
      setOpen(folder, true);
      setCurrent(folder);
    }
    add(files, folder, proj);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    setDropOn(null);
    addFiles([...e.dataTransfer.files]);
  };

  // A picture pasted on the page (a snip, a copied image) is added like a dropped file.
  const pasteInto = useRef(addFiles);
  pasteInto.current = addFiles;
  // Into the folder last used, if it is still in this project.
  const pasteFolder = useRef<string | undefined>(undefined);
  pasteFolder.current = current && categories.includes(current) ? current : undefined;
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, [contenteditable="true"]') || t.isContentEditable)) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      pasteInto.current(
        files.map((f) => (f.type.startsWith('image/') && /^image\.\w+$/i.test(f.name) ? new File([f], pastedName(f), { type: f.type }) : f)),
        pasteFolder.current,
      );
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const picking: Picking = {
    picked,
    toggle: (id) =>
      setPicked((p) => {
        const next = new Set(p);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    dragStart: (e, id) => {
      const ids = picked.has(id) ? [...picked] : [id];
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
      e.dataTransfer.effectAllowed = 'move';
    },
    flash,
    fileDrag,
    overZone: () => {
      setDropOn(null);
      setDragging(false);
    },
    replaceWith: (a, files) => {
      setFileDrag(false);
      const file = files[0];
      if (!file) return;
      if (files.length > 1) {
        addFiles(files, a.category);
        notifyInfo(`Added ${files.length} files to ${a.category}. To replace "${a.name}", drop one file on it.`);
        return;
      }
      // It keeps the asset's file name, so nothing needs renaming.
      const named = replacementFile(a, file);
      if (typeof named === 'string') {
        notifyError(new Error(named), "Didn't replace it");
        return;
      }
      add([named], a.category, a.project, a.id);
    },
  };

  /** Shows an asset just added: its project and folder, scrolled to and lit for a moment. */
  const showAsset = (a: Asset) => {
    if (!sameProject(a.project, proj)) setProject(a.project ?? SHARED);
    setKind(ALL);
    setSearch('');
    setCategory(ALL);
    setOpen(a.category, true);
    setCurrent(a.category);
    setGoTo(a.id);
  };
  useEffect(() => {
    if (!goTo) return;
    const el = document.getElementById(`asset-${goTo}`);
    if (!el) return; // Not drawn yet: the next refresh or render brings it.
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setFlash(goTo);
    setGoTo(null);
  });
  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), 2500);
    return () => window.clearTimeout(t);
  }, [flash]);

  const moveTo = async (ids: string[], toProject: string | null, folder: string) => {
    const going = ids
      .map((id) => ready.find((a) => a.id === id))
      .filter((a): a is Asset => Boolean(a) && (a!.category !== folder || !sameProject(a!.project, toProject)));
    let done = 0;
    try {
      for (const a of going) {
        await api.updateAsset({ id: a.id, category: folder, ...(sameProject(a.project, toProject) ? {} : { project: toProject }) });
        done++;
      }
      const where = sameProject(toProject, proj) ? folder : `${toProject ?? 'Shared'} / ${folder}`;
      if (going.length) notifySuccess(`Moved ${going.length === 1 ? `"${going[0]!.name}"` : `${going.length} files`} to ${where}`);
      setPicked(new Set());
    } catch (e) {
      notifyError(e, done ? `Moved ${done} of ${going.length}, then stopped` : "Couldn't move the files");
    } finally {
      refresh();
    }
  };

  const removeFolder = async (name: string) => {
    if (!window.confirm(`Delete the empty folder "${name}"?`)) return;
    try {
      await api.assetFolder({ project: proj, name, remove: true });
      if (category === name) setCategory(ALL);
      refresh();
    } catch (e) {
      notifyError(e, "Couldn't delete the folder");
    }
  };

  /** Lets a folder (a section or a chip) take dragged assets, and, for a section, files from the computer. */
  const dropTarget = (folder: string, files: boolean) => ({
    onDragOver: (e: DragEvent) => {
      const types = [...e.dataTransfer.types];
      if (!types.includes(DRAG_TYPE) && !(files && types.includes('Files'))) return;
      e.preventDefault();
      e.stopPropagation();
      setDragging(false);
      setDropOn(folder);
    },
    onDrop: (e: DragEvent) => {
      const ids = e.dataTransfer.getData(DRAG_TYPE);
      if (!ids && !(files && e.dataTransfer.files.length)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropOn(null);
      setDragging(false);
      if (ids) void moveTo(JSON.parse(ids) as string[], proj, folder);
      else addFiles([...e.dataTransfer.files], folder);
    },
  });

  // Whether files are being dragged over the page, so each asset can show its Replace zone.
  useEffect(() => {
    const enter = (e: globalThis.DragEvent) => {
      if (dragsFiles(e.dataTransfer)) setFileDrag(true);
    };
    const leave = (e: globalThis.DragEvent) => {
      if (!e.relatedTarget) setFileDrag(false); // Left the window.
    };
    // After the drop's own handlers: hiding the zones first would remove the one dropped on before it
    // handles the drop, and the browser would open the file instead.
    const stop = () => void window.setTimeout(() => setFileDrag(false));
    // A file dropped where nothing takes it does nothing, rather than opening in place of the page.
    const guard = (e: globalThis.DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', guard);
    window.addEventListener('drop', guard);
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    // Capturing: a drop handled (and stopped) by a folder or a Replace zone still ends it.
    window.addEventListener('drop', stop, true);
    window.addEventListener('dragend', stop, true);
    return () => {
      window.removeEventListener('dragover', guard);
      window.removeEventListener('drop', guard);
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', stop, true);
      window.removeEventListener('dragend', stop, true);
    };
  }, []);

  useEffect(() => {
    const end = () => {
      setDropOn(null);
      setDragging(false);
    };
    window.addEventListener('dragend', end);
    window.addEventListener('drop', end);
    return () => {
      window.removeEventListener('dragend', end);
      window.removeEventListener('drop', end);
    };
  }, []);

  const totalBytes = inProject.reduce((sum, a) => sum + a.bytes, 0);

  return (
    <div
      onDragOver={(e) => {
        setDropOn(null);
        if (!dragsFiles(e.dataTransfer)) return;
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
        <Group gap={4} wrap="nowrap">
          <Tooltip label="New project">
            <ActionIcon variant="default" size="lg" onClick={() => setNewProject(true)} aria-label="New project">
              <IconPlus size={16} />
            </ActionIcon>
          </Tooltip>
        </Group>
        <TextInput leftSection={<IconSearch size={14} />} placeholder="Search names, tags, notes" value={search} onChange={(e) => setSearch(e.currentTarget.value)} w={240} />
        <Button variant={forYouTube ? 'light' : 'default'} aria-pressed={forYouTube} leftSection={<IconBrandYoutube size={16} />} onClick={() => pickForYouTube(!forYouTube)}>
          Upload to YouTube
        </Button>
        <Button variant="default" leftSection={<IconFolderPlus size={16} />} onClick={() => setNaming('')}>
          New folder
        </Button>
        <Button
          leftSection={<IconCloudUpload size={16} />}
          onClick={() => {
            pickInto.current = undefined;
            picker.current?.click();
          }}
          disabled={data?.storage === null}
        >
          Add files
        </Button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles([...(e.currentTarget.files ?? [])], pickInto.current);
            e.currentTarget.value = '';
          }}
        />
        <input
          ref={versionPicker}
          type="file"
          hidden
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            const a = replacing.current;
            if (file && a) add([file], a.category, a.project, a.id);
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
      <AssetMoveStrip />
      <YouTubeQueueStrip onDone={refresh} />
      <UploadList uploads={uploads} onClear={clear} onShow={showAsset} raised={Boolean(track)} />

      <Stack gap="xs" mb="md">
        <Group gap="sm" wrap="wrap">
          <SegmentedControl
            size="xs"
            value={kind}
            onChange={(v) => setKind(v as AssetKind | typeof ALL)}
            data={[{ value: ALL, label: 'All' }, ...(['audio', 'video', 'image', 'other'] as const).map((k) => ({ value: k, label: ASSET_KIND_LABEL[k] }))]}
          />
          {data && (
            <Text size="xs" c="dimmed">
              {inProject.length} files · {fileSize(totalBytes)} · new files go to{' '}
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
                Every folder
              </Chip>
              {categories
                .filter((c) => !filtering || (counts.get(c) ?? 0) > 0 || c === category)
                .map((c) => (
                  <span key={c} {...dropTarget(c, false)} style={{ borderRadius: 16, outline: dropOn === c ? '2px dashed var(--mantine-color-blue-filled)' : undefined }}>
                    <Chip size="xs" value={c}>
                      {c} ({counts.get(c) ?? 0})
                    </Chip>
                  </span>
                ))}
            </Group>
          </Chip.Group>
        )}
      </Stack>

      {error && !data && <LoadError message={error.message} onRetry={refresh} />}
      {!data && loading && <TableSkeleton rows={6} />}
      {data && ready.length === 0 && categories.length === 0 && uploads.length === 0 && (
        <EmptyState title="No assets yet">
          Drop music, sound effects, pictures or videos anywhere on this page, paste a picture, or use Add files. Each file lands in a folder (music, sound
          effects, videos, pictures) that you can rename or change. On the Feedback tab, "Keep as asset" saves a recorded clip here for good.
        </EmptyState>
      )}
      {data && ready.length > 0 && shown.length === 0 && filtering && <EmptyState title="Nothing matches">Try another folder, kind or search.</EmptyState>}

      {(picked.size > 0 || forYouTube) && (
        <Paper
          withBorder
          shadow="sm"
          radius="md"
          p="xs"
          mb="md"
          style={{ position: 'sticky', top: 'calc(var(--app-shell-header-height, 0px) + 8px)', zIndex: 20 }}
        >
          <Group gap="sm">
            <Text size="sm" fw={600}>
              {forYouTube && picked.size === 0 ? 'Tick the videos to upload' : `${picked.size} picked`}
            </Text>
            {(forYouTube || videosPicked.length > 0) && (
              <Button size="xs" leftSection={<IconBrandYoutube size={14} />} disabled={!videosPicked.length} onClick={() => setToYouTube(videosPicked)}>
                Upload {videosPicked.length} {videosPicked.length === 1 ? 'item' : 'items'}
                {forYouTube ? '' : ' to YouTube'}
              </Button>
            )}
            {forYouTube ? (
              <Anchor component={Link} to="/assets/youtube" size="xs">
                Videos still in a folder on a PC?
              </Anchor>
            ) : (
              <>
                <Button size="xs" variant="default" leftSection={<IconFolderSymlink size={14} />} onClick={() => setMoving([...picked])}>
                  Move to folder
                </Button>
                <Text size="xs" c="dimmed" visibleFrom="sm">
                  or drag them onto a folder
                </Text>
              </>
            )}
            <Button
              size="xs"
              variant="subtle"
              color="gray"
              onClick={() => {
                if (forYouTube) pickForYouTube(false);
                else setPicked(new Set());
              }}
              ml="auto"
            >
              {forYouTube ? 'Cancel' : 'Clear'}
            </Button>
          </Group>
        </Paper>
      )}

      <Stack gap="lg">
        {groups.map(([name, items]) => {
          const sounds = items.filter((a) => a.kind === 'audio');
          const tiles = items.filter((a) => a.kind !== 'audio');
          const open = isOpen(name);
          return (
            <section
              key={name}
              {...dropTarget(name, data?.storage !== null)}
              onMouseDown={() => setCurrent(name)}
              style={{
                borderRadius: 8,
                outline: dropOn === name ? '2px dashed var(--mantine-color-blue-filled)' : undefined,
                outlineOffset: 6,
              }}
            >
              <Group gap="xs" mb={open ? 'xs' : 0}>
                <UnstyledButton
                  onClick={() => setOpen(name, !open)}
                  disabled={filtering || category !== ALL}
                  aria-expanded={open}
                  aria-label={`${open ? 'Collapse' : 'Expand'} the folder ${name}`}
                >
                  <Group gap="xs" wrap="nowrap">
                    {open ? <IconChevronDown size={16} aria-hidden /> : <IconChevronRight size={16} aria-hidden />}
                    {sounds.length > 0 && tiles.length === 0 ? <IconMusic size={18} aria-hidden /> : <IconFolder size={18} aria-hidden />}
                    <Title
                      order={2}
                      size="h4"
                      td={current === name ? 'underline' : undefined}
                      title={current === name ? 'A pasted picture goes here' : undefined}
                    >
                      {name}
                    </Title>
                    <Text size="sm" c="dimmed">
                      {items.length}
                    </Text>
                  </Group>
                </UnstyledButton>
                {forYouTube && items.length > 0 && (
                  <Checkbox
                    size="xs"
                    label="All"
                    aria-label={`Pick every video in ${name}`}
                    checked={items.every((a) => picked.has(a.id))}
                    indeterminate={items.some((a) => picked.has(a.id)) && !items.every((a) => picked.has(a.id))}
                    onChange={(e) => {
                      const on = e.currentTarget.checked;
                      setPicked((p) => new Set(on ? [...p, ...items.map((a) => a.id)] : [...p].filter((id) => !items.some((a) => a.id === id))));
                    }}
                  />
                )}
                {sounds.length > 1 && (
                  <Button size="compact-xs" variant="light" leftSection={<IconPlayerPlayFilled size={12} />} onClick={() => player.play(sounds[0]!, sounds)}>
                    Play all
                  </Button>
                )}
                <Button
                  size="compact-xs"
                  variant="subtle"
                  leftSection={<IconCloudUpload size={12} />}
                  disabled={data?.storage === null}
                  onClick={() => {
                    pickInto.current = name;
                    picker.current?.click();
                  }}
                >
                  Add files
                </Button>
                <Menu position="bottom-start" withinPortal>
                  <Menu.Target>
                    <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`More for the folder ${name}`}>
                      <IconDots size={14} />
                    </ActionIcon>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => setNaming(name)}>
                      Rename folder
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<IconTrash size={14} />}
                      color="red"
                      disabled={ready.some((a) => a.category === name)}
                      onClick={() => void removeFolder(name)}
                    >
                      Delete folder{ready.some((a) => a.category === name) ? ' (only when empty)' : ''}
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
                {dropOn === name && (
                  <Text size="sm" c="blue">
                    Drop to put it here
                  </Text>
                )}
              </Group>
              {open && items.length === 0 && (
                <Paper withBorder radius="md" p="md" style={{ borderStyle: 'dashed' }}>
                  <Text size="sm" c="dimmed">
                    Empty. Drop files here from your computer, drag files in from other folders, or use Add files.
                  </Text>
                </Paper>
              )}
              {open && sounds.length > 0 && (
                <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing={6} mb={tiles.length ? 'sm' : 0}>
                  {sounds.map((a) => (
                    <SoundRow
                      key={a.id}
                      asset={a}
                      player={player}
                      list={sounds}
                      picking={picking}
                      onEdit={() => setEditing(a)}
                      onReplace={() => pickVersion(a)}
                      onVersions={() => setVersionsOf(a.id)}
                      onYouTube={() => setToYouTube(picked.has(a.id) && videosPicked.length > 1 ? videosPicked : [a])}
                      onYouTubeResume={() => void sendToYouTube(a, refresh)}
                      onYouTubeStop={() => void stopYouTube(a)}
                      onMove={() => setMoving(picked.has(a.id) ? [...picked] : [a.id])}
                      onDelete={() => void remove(a)}
                    />
                  ))}
                </SimpleGrid>
              )}
              {open && tiles.length > 0 && (
                <SimpleGrid cols={{ base: 2, sm: 3, md: 4, xl: 6 }} spacing="sm">
                  {tiles.map((a) => (
                    <Tile
                      key={a.id}
                      asset={a}
                      picking={picking}
                      onMove={() => setMoving(picked.has(a.id) ? [...picked] : [a.id])}
                      onOpen={() => {
                        if (a.kind === 'video') setVideo(a);
                        else if (a.kind === 'image') setPictureAt(pictures.indexOf(a));
                        else void downloadAsset(a.id, a.name, a.bytes);
                      }}
                      onEdit={() => setEditing(a)}
                      onReplace={() => pickVersion(a)}
                      onVersions={() => setVersionsOf(a.id)}
                      onYouTube={() => setToYouTube(picked.has(a.id) && videosPicked.length > 1 ? videosPicked : [a])}
                      onYouTubeResume={() => void sendToYouTube(a, refresh)}
                      onYouTubeStop={() => void stopYouTube(a)}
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
            <video src={assetFileUrl(video.id, false, video.version ?? 1)} controls autoPlay playsInline style={{ width: '100%', maxHeight: '75vh', background: '#000', borderRadius: 4 }} />
            <Group justify="space-between">
              <Meta asset={video} />
              <Group gap="xs">
                {!video.youtubeUpload && (
                  <Button
                    size="xs"
                    variant="default"
                    onClick={() => {
                      setToYouTube([video]);
                      setVideo(null);
                    }}
                    leftSection={<IconBrandYoutube size={14} />}
                  >
                    Upload to YouTube
                  </Button>
                )}
                <Button size="xs" variant="default" onClick={() => void downloadAsset(video.id, video.name, video.bytes)} leftSection={<IconDownload size={14} />}>
                  Download
                </Button>
              </Group>
            </Group>
          </Stack>
        )}
      </Modal>
      <PictureViewer pictures={pictures.map((a) => ({ id: a.id, src: assetFileUrl(a.id, false, a.version ?? 1), title: a.name }))} at={pictureAt} onAt={setPictureAt} />
      {versionsOf && all.some((a) => a.id === versionsOf) && (
        <Versions asset={all.find((a) => a.id === versionsOf)!} onClose={() => setVersionsOf(null)} onChanged={refresh} onReplace={pickVersion} />
      )}
      {toYouTube && (
        <YouTubeUpload
          assets={toYouTube}
          onClose={() => setToYouTube(null)}
          onQueued={() => pickForYouTube(false)}
          onStarted={(a) => {
            refresh();
            void sendToYouTube(a, refresh);
          }}
        />
      )}
      {editing && <EditAsset asset={editing} categories={foldersOf(editing.project)} projects={projects} onClose={() => setEditing(null)} onSaved={refresh} />}
      {moving && (
        <MoveAssets
          ids={moving}
          project={project}
          projects={projects}
          foldersOf={foldersOf}
          onClose={() => setMoving(null)}
          onMove={(to, folder) => moveTo(moving, to, folder)}
        />
      )}
      {newProject && (
        <NameProject
          onClose={() => setNewProject(false)}
          onDone={(name) => {
            setProject(name);
            refresh();
          }}
        />
      )}
      {naming !== null && (
        <NameFolder
          project={proj}
          renaming={naming || null}
          onClose={() => setNaming(null)}
          onDone={(name) => {
            if (naming && category === naming && name) setCategory(name);
            refresh();
          }}
        />
      )}
    </div>
  );
}

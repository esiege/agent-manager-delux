// Where the assets are, Azure and Google Drive side by side, and the move from one to the other as
// it happens (lib/assetMover.ts). AssetMovePanel is in Settings; AssetMoveStrip shows on the Assets tab.
import { ASSET_KIND_LABEL, type Asset, type AssetStorage, type AssetStorageView } from '@agent-manager-delux/shared';
import { Alert, Anchor, Badge, Box, Button, Group, Paper, Progress, ScrollArea, Stack, Text } from '@mantine/core';
import { IconArrowRight, IconBrandAzure, IconBrandGoogleDrive, IconCheck, IconPlayerPause, IconPlayerPlay, IconRefresh } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { assetMover, bytesIn, bytesLeft, other, storageSplit, toMove, useAssetMover, type MoveState } from '../lib/assetMover';
import { notifyError } from '../lib/notify';
import { usePolling } from '../lib/usePolling';

const NAME: Record<AssetStorage, string> = { manager: 'Azure', drive: 'Google Drive' };
const COLOR: Record<AssetStorage, string> = { manager: 'blue', drive: 'teal' };

export function size(bytes: number): string {
  return bytes < 1024 ** 3 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function timeLeft(bytes: number, speed: number | null): string | null {
  if (!speed) return null;
  const minutes = Math.ceil(bytes / speed / 60);
  return minutes < 60 ? `about ${minutes} min left` : `about ${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

const count = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'file' : 'files'}`;
const busy = (s: MoveState) => s.status === 'starting' || s.status === 'running' || s.status === 'pausing';

function Place({ storage, files, bytes, note }: { storage: AssetStorage; files: number; bytes: number; note?: string }) {
  const Icon = storage === 'manager' ? IconBrandAzure : IconBrandGoogleDrive;
  return (
    <Paper withBorder p="md" radius="md" className="am-move-place" style={{ '--am-move-color': `var(--mantine-color-${COLOR[storage]}-6)` } as React.CSSProperties}>
      <Group gap="xs" wrap="nowrap">
        <Icon size={20} aria-hidden />
        <Text size="sm" fw={600}>
          {NAME[storage]}
        </Text>
      </Group>
      <Text fz={26} fw={700} lh={1.2} mt={6} className="am-move-number">
        {size(bytes)}
      </Text>
      <Text size="xs" c="dimmed">
        {count(files)}
        {note ? ` · ${note}` : ''}
      </Text>
    </Paper>
  );
}

function Running({ asset, to }: { asset: Asset; to: AssetStorage }) {
  const total = bytesIn(asset);
  const all = total.manager + total.drive;
  const done = all - bytesLeft(asset, to);
  return (
    <Box>
      <Group justify="space-between" gap="sm" wrap="nowrap">
        <Text size="xs" truncate>
          {asset.name}
          <Text span size="xs" c="dimmed">
            {' '}
            · {asset.project ?? 'Shared'} / {asset.category}
          </Text>
        </Text>
        <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
          {size(done)} of {size(all)}
        </Text>
      </Group>
      <Progress value={(done / Math.max(1, all)) * 100} size="xs" color={COLOR[to]} mt={2} aria-label={`${asset.name}: moved`} />
    </Box>
  );
}

export function AssetMovePanel({ view, onChange }: { view: AssetStorageView; onChange: () => void }) {
  const move = useAssetMover();
  const { data, error, refresh } = usePolling('assets', (signal) => api.assets(signal), { intervalMs: null });
  const [starting, setStarting] = useState(false);
  const going = busy(move);

  // Over or paused: the counts above and the Assets tab read it again.
  const was = useRef(going);
  useEffect(() => {
    if (was.current && !going) {
      refresh();
      onChange();
    }
    was.current = going;
  }, [going, refresh, onChange]);

  const assets = going || (move.status !== 'idle' && move.assets.length) ? move.assets : data?.assets;
  if (error && !assets) return null;
  if (!assets?.length) return null;
  const split = storageSplit(assets);
  // Toward Drive, unless the person keeps files in Azure and some are in Drive.
  const to: AssetStorage = going ? move.to : view.use === 'manager' && split.bytes.drive > 0 ? 'manager' : 'drive';
  const from = other(to);
  const left = toMove(assets, to);
  const bytes = assets.reduce((n, a) => n + bytesLeft(a, to), 0);
  const all = split.bytes.manager + split.bytes.drive;
  const connected = Boolean(view.drive?.connected);
  const free = view.drive?.freeBytes ?? null;
  const full = to === 'drive' && connected && free !== null && free < bytes && !going;

  const start = async () => {
    setStarting(true);
    try {
      // The server moves files to where new ones go, so that's set first.
      if (view.use !== to) {
        await api.saveAssetStorage({ use: to });
        onChange();
      }
      void assetMover.start(to);
    } catch (e) {
      notifyError(e, "Couldn't start the move");
    } finally {
      setStarting(false);
    }
  };

  return (
    <Stack gap="md">
      <Box className="am-move">
        <Place storage={from} files={split.files[from]} bytes={split.bytes[from]} />
        <Box className={`am-move-arrow${move.status === 'running' ? ' am-move-arrow-on' : ''}`} aria-hidden>
          <IconArrowRight size={22} />
        </Box>
        <Place storage={to} files={split.files[to]} bytes={split.bytes[to]} note={to === 'drive' && free !== null ? `${size(free)} free` : undefined} />
      </Box>

      <Stack gap={6}>
        {split.kinds.map((k) => {
          const sum = k.bytes.manager + k.bytes.drive;
          return (
            <Box key={k.kind} className="am-move-kind">
              <Text size="xs">{ASSET_KIND_LABEL[k.kind]}</Text>
              <Progress.Root size="md" aria-label={`${ASSET_KIND_LABEL[k.kind]}: ${size(k.bytes.drive)} in Google Drive, ${size(k.bytes.manager)} in Azure`}>
                <Progress.Section value={(k.bytes[to] / Math.max(1, sum)) * 100} color={COLOR[to]} />
                <Progress.Section value={(k.bytes[from] / Math.max(1, sum)) * 100} color={COLOR[from]} />
              </Progress.Root>
              <Text size="xs" c="dimmed" ta="right">
                {k.files.toLocaleString()} · {size(sum)}
              </Text>
            </Box>
          );
        })}
        <Group gap="md">
          {(['manager', 'drive'] as const).map((s) => (
            <Group key={s} gap={6}>
              <Box w={10} h={10} style={{ borderRadius: 3, background: `var(--mantine-color-${COLOR[s]}-filled)` }} />
              <Text size="xs" c="dimmed">
                {NAME[s]}
              </Text>
            </Group>
          ))}
        </Group>
      </Stack>

      {move.problem && !going && (
        <Alert color="orange" title="The move paused itself">
          {move.problem}
        </Alert>
      )}
      {full && (
        <Alert color="orange" title="Not enough room in Google Drive">
          The files need {size(bytes)} and the account has {size(free!)} free.
        </Alert>
      )}

      {going ? (
        <Stack gap="xs">
          <Group justify="space-between" gap="sm">
            <Text size="sm" role="status">
              {move.status === 'starting' ? 'Starting' : move.status === 'pausing' ? 'Pausing after the parts on their way' : `${count(left.length)} to go, ${size(bytes)}`}
              {move.status === 'running' && move.speed ? ` · ${size(move.speed)}/s, ${timeLeft(bytes, move.speed)}` : ''}
            </Text>
            <Button size="xs" variant="default" leftSection={<IconPlayerPause size={14} />} disabled={move.status === 'pausing'} onClick={() => assetMover.pause()}>
              Pause
            </Button>
          </Group>
          <Progress value={((all - bytes) / Math.max(1, all)) * 100} color={COLOR[to]} size="lg" aria-label="All files: moved" />
          {move.running.map((a) => (
            <Running key={a.id} asset={a} to={to} />
          ))}
          <Text size="xs" c="dimmed">
            Keep the site open in a tab; you can use its other pages. Closed, it carries on when you open it again in this browser.
          </Text>
        </Stack>
      ) : move.status === 'elsewhere' ? (
        <Text size="sm">Another tab of this browser is moving the files. See its progress there.</Text>
      ) : left.length === 0 ? (
        <Group gap={6}>
          <IconCheck size={16} color="var(--mantine-color-teal-6)" aria-hidden />
          <Text size="sm">All files are in {NAME[to]}.</Text>
        </Group>
      ) : (
        <Group gap="sm">
          <Button
            leftSection={move.status === 'paused' ? <IconPlayerPlay size={16} /> : <IconArrowRight size={16} />}
            loading={starting}
            disabled={full || (to === 'drive' && !connected) || (to === 'manager' && !view.managerAvailable)}
            onClick={() => void start()}
          >
            {move.status === 'paused' ? 'Resume' : `Move ${count(left.length)} (${size(bytes)}) to ${NAME[to]}`}
          </Button>
          <Text size="xs" c="dimmed" maw={460}>
            {to === 'drive' && !connected
              ? 'Connect Google Drive below first.'
              : `New files go to ${NAME[to]} from then on. Each file leaves ${NAME[from]}${from === 'drive' ? " (to Drive's trash)" : ' for good'} once ${NAME[to]} has all of it. Links to it keep working.`}
          </Text>
        </Group>
      )}

      {move.failed.length > 0 && (
        <Stack gap={6}>
          <Group gap="xs">
            <Badge color="orange" variant="light">
              {count(move.failed.length)} not moved
            </Badge>
            <Text size="xs" c="dimmed">
              They're still where they were.
            </Text>
            {!going && (
              <Button size="compact-xs" variant="default" leftSection={<IconRefresh size={12} />} onClick={() => void start()}>
                Try again
              </Button>
            )}
          </Group>
          <ScrollArea.Autosize mah={160}>
            {move.failed.map((f) => (
              <Text key={f.asset.id} size="xs">
                {f.asset.name}
                <Text span size="xs" c="dimmed">
                  {' '}
                  · {f.error}
                </Text>
              </Text>
            ))}
          </ScrollArea.Autosize>
        </Stack>
      )}
    </Stack>
  );
}

/** One line on the Assets tab while files move. */
export function AssetMoveStrip() {
  const move = useAssetMover();
  if (!busy(move) && !(move.status === 'paused' && move.assets.length)) return null;
  const left = move.assets.reduce((n, a) => n + bytesLeft(a, move.to), 0);
  const split = storageSplit(move.assets);
  const all = split.bytes.manager + split.bytes.drive;
  return (
    <Paper withBorder p="xs" radius="md" mb="md">
      <Group justify="space-between" gap="sm" mb={6}>
        <Text size="xs">
          {busy(move) ? 'Moving files' : 'Move paused'} to {NAME[move.to]}: {size(all - left)} of {size(all)} there
          {move.failed.length ? ` · ${count(move.failed.length)} not moved` : ''}
        </Text>
        <Anchor component={Link} to="/settings#asset-storage" size="xs">
          See the move
        </Anchor>
      </Group>
      <Progress value={((all - left) / Math.max(1, all)) * 100} color={COLOR[move.to]} size="sm" aria-label="All files: moved" />
    </Paper>
  );
}

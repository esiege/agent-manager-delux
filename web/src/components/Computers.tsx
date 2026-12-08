// The Reporting tab's Computers subtab: a tile for each PC across the top, with its CPU, RAM and
// GPU at a glance, and below it the PC picked: what used its CPU over the last minute
// (CpuBreakdown.tsx), what uses its memory (MemoryBreakdown.tsx), then its GPU and disks. The PC
// picked is kept in the URL as `pc`.

import type { AgentctlStatusResponse, SystemUsage } from '@agent-manager-delux/shared';
import { Badge, Group, Progress, SimpleGrid, Stack, Text, Title, Tooltip, UnstyledButton } from '@mantine/core';
import type { ReactNode } from 'react';
import { cpuView } from '../lib/cpu';
import { plural } from '../lib/labels';
import type { Polled } from '../lib/usePolling';
import { colorFor, isLive, Meter, measuredMachines, size, usedShare, type MeasuredMachine } from './ComputerUsage';
import { CpuDetails } from './CpuBreakdown';
import { MachineName, machineLabel } from './MachineName';
import { MemoryDetails } from './MemoryBreakdown';
import { LoadError, TableSkeleton } from './States';
import { RelativeTime } from './Time';
import './Computers.css';

/** The CPU's use as the PC's details show it: over the last minute when its agentctl sends that, else over a second. */
const cpuPercent = (s: SystemUsage) => cpuView(s)?.percent ?? s.cpu.percent;

function TileBar({ label, percent, live }: { label: string; percent: number; live: boolean }) {
  return (
    <Group gap={6} wrap="nowrap">
      <Text size="xs" c="dimmed" w={28} style={{ flex: 'none' }}>
        {label}
      </Text>
      <Progress value={percent} color={colorFor(percent, live)} size="sm" radius="xl" style={{ flex: 1 }} aria-label={`${label} ${Math.round(percent)}%`} />
      <Text size="xs" w={34} ta="right" style={{ flex: 'none', fontVariantNumeric: 'tabular-nums' }}>
        {Math.round(percent)}%
      </Text>
    </Group>
  );
}

function Tile({ m, names, now, selected, onSelect }: { m: MeasuredMachine; names: Record<string, string>; now: number; selected: boolean; onSelect: () => void }) {
  const s = m.system;
  const live = isLive(m, now);
  const sessions = s.memory.uses?.filter((u) => u.kind === 'session').length;
  return (
    <UnstyledButton className="am-pc-tile" data-selected={selected || undefined} onClick={onSelect} aria-pressed={selected}>
      <Group justify="space-between" gap={6} wrap="nowrap">
        <Text fw={600} size="sm" truncate title={m.machine}>
          {machineLabel(m.machine, names)}
        </Text>
        {live && (
          <Tooltip label="Live: its heartbeat came in the last few minutes">
            <span className="am-pc-live-dot" aria-label="Live" />
          </Tooltip>
        )}
      </Group>
      <Stack gap={4} mt={8}>
        <TileBar label="CPU" percent={cpuPercent(s)} live={live} />
        <TileBar label="RAM" percent={usedShare(s.memory.usedBytes, s.memory.totalBytes)} live={live} />
        {s.gpu && s.gpu.percent !== null && <TileBar label="GPU" percent={s.gpu.percent} live={live} />}
      </Stack>
      <Text size="xs" c="dimmed" mt={6} truncate>
        {live ? (
          sessions === undefined ? (
            'Live'
          ) : (
            `${plural(sessions, 'Claude Code session')} open`
          )
        ) : (
          <>
            Last heard <RelativeTime iso={m.beatAt} size="xs" c="dimmed" span />
          </>
        )}
      </Text>
    </UnstyledButton>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stack gap="xs">
      <Title order={3} size="h6">
        {title}
      </Title>
      {children}
    </Stack>
  );
}

function GpuAndDisks({ system: s, live }: { system: SystemUsage; live: boolean }) {
  const gpu = s.gpu;
  return (
    <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }} spacing="lg" verticalSpacing="sm">
      {gpu && gpu.percent !== null ? (
        <Meter
          label="GPU"
          percent={gpu.percent}
          live={live}
          note={gpu.memTotalBytes ? `${size(gpu.memUsedBytes ?? 0)} of ${size(gpu.memTotalBytes)} VRAM` : undefined}
          tip={gpu.names.length ? `Busiest of: ${gpu.names.join(', ')}` : undefined}
        />
      ) : (
        <Text size="sm" c="dimmed">
          GPU: {gpu?.names.length ? 'not readable' : 'none found'}
        </Text>
      )}
      {s.disks.map((d) => (
        <Meter
          key={d.name}
          label={d.name}
          percent={usedShare(d.usedBytes, d.totalBytes)}
          live={live}
          note={`${size(d.totalBytes - d.usedBytes)} free`}
          tip={`${size(d.usedBytes)} used of ${size(d.totalBytes)}`}
        />
      ))}
    </SimpleGrid>
  );
}

function Details({ m, names, now }: { m: MeasuredMachine; names: Record<string, string>; now: number }) {
  const live = isLive(m, now);
  return (
    <Stack gap="lg" style={live ? undefined : { opacity: 0.6 }}>
      <Group justify="space-between" gap="xs">
        <Group gap="xs">
          <MachineName machine={m.machine} names={names} />
          {live ? (
            <Badge size="xs" variant="light" color="teal">
              Live
            </Badge>
          ) : (
            <Text size="xs" c="dimmed">
              Last heard <RelativeTime iso={m.beatAt} size="xs" c="dimmed" span />
            </Text>
          )}
        </Group>
        <Text size="xs" c="dimmed">
          Measured <RelativeTime iso={m.system.at} size="xs" c="dimmed" span />
        </Text>
      </Group>
      <Part title="CPU">
        <CpuDetails system={m.system} live={live} />
      </Part>
      <Part title="Memory">
        <MemoryDetails system={m.system} live={live} />
      </Part>
      <Part title="GPU and disks">
        <GpuAndDisks system={m.system} live={live} />
      </Part>
    </Stack>
  );
}

export function Computers({ computers, picked, onPick }: { computers: Polled<AgentctlStatusResponse>; picked: string | null; onPick: (machine: string) => void }) {
  const { data, error, refresh } = computers;
  if (!data) return error ? <LoadError message={error.message} onRetry={refresh} /> : <TableSkeleton rows={4} />;
  const names = data.machineNames ?? {};
  const { measured, without, now } = measuredMachines(data);
  // The PC in the link, else the first: live ones come first.
  const shown = measured.find((m) => m.machine === picked) ?? measured[0];
  return (
    <Stack gap="lg">
      {measured.length === 0 ? (
        <Text size="sm" c="dimmed">
          No PC has sent its usage yet.
        </Text>
      ) : (
        <div className="am-pc-tiles" role="group" aria-label="PCs">
          {measured.map((m) => (
            <Tile key={m.machine} m={m} names={names} now={now} selected={m === shown} onSelect={() => onPick(m.machine)} />
          ))}
        </div>
      )}
      {shown && <Details m={shown} names={names} now={now} />}
      {without.length > 0 && (
        <Text size="xs" c="dimmed">
          Not measured yet: {without.map((m) => machineLabel(m, names)).join(', ')}. They send it once they run the latest agentctl (Instructions tab, Update all PCs).
        </Text>
      )}
    </Stack>
  );
}

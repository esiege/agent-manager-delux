// The Reporting tab's "Computer usage": each PC's CPU, memory, GPU and disks, as its heartbeat
// last measured them (reporter/src/system.ts). A PC's heartbeat runs while a Claude Code session
// is open on it, so a PC with none shows its last reading, dimmed. The page loads the PCs once
// (useComputers) for this and for the memory breakdown (MemoryBreakdown.tsx).

import type { AgentctlStatusResponse, MachineRecord, SystemUsage } from '@agent-manager-delux/shared';
import { Badge, Group, Progress, Stack, Table, Text, Tooltip } from '@mantine/core';
import type { ReactNode } from 'react';
import { api } from '../lib/api';
import { usePolling, type Polled } from '../lib/usePolling';
import { MachineName, machineLabel } from './MachineName';
import { LoadError, TableSkeleton } from './States';
import { RelativeTime } from './Time';

const POLL_MS = 30_000;
/** A heartbeat comes every minute; past this the PC is taken to be off, or without a session open. */
const LIVE_MS = 3 * 60_000;

/** The PCs and what their heartbeats measured, reloaded every 30 s. */
export function useComputers(): Polled<AgentctlStatusResponse> {
  return usePolling<AgentctlStatusResponse>('computer-usage', (signal) => api.agentctl(signal), { intervalMs: POLL_MS });
}

export type MeasuredMachine = MachineRecord & { system: SystemUsage };

export const isLive = (m: MachineRecord, now: number) => now - Date.parse(m.beatAt) < LIVE_MS;

/** Each PC once, at its latest heartbeat: those measured (live first, then by name), and those that send no usage yet. */
export function measuredMachines(data: AgentctlStatusResponse): { measured: MeasuredMachine[]; without: string[]; now: number } {
  // The server's clock, as of this load: a reload comes every 30 s.
  const now = Date.parse(data.now);
  const names = data.machineNames ?? {};
  const seen = new Set<string>();
  const measured: MeasuredMachine[] = [];
  const without: string[] = [];
  for (const m of [...data.machines].sort((a, b) => b.beatAt.localeCompare(a.beatAt))) {
    if (seen.has(m.machine)) continue;
    seen.add(m.machine);
    if (m.system) measured.push(m as MeasuredMachine);
    else without.push(m.machine);
  }
  measured.sort((a, b) => Number(!isLive(a, now)) - Number(!isLive(b, now)) || machineLabel(a.machine, names).localeCompare(machineLabel(b.machine, names)));
  return { measured, without, now };
}

const GB = 1024 ** 3;
export function size(bytes: number): string {
  if (bytes < GB) return `${Math.round(bytes / 1024 ** 2)} MB`;
  if (bytes >= 1024 * GB) return `${(bytes / (1024 * GB)).toFixed(1)} TB`;
  return `${bytes >= 100 * GB ? Math.round(bytes / GB) : (bytes / GB).toFixed(1)} GB`;
}

/** Busy is fine; nearly full is worth a look. */
function colorFor(percent: number, live: boolean): string {
  if (!live) return 'gray';
  if (percent >= 90) return 'red';
  if (percent >= 75) return 'orange';
  return 'blue';
}

function Meter({ percent, live, label, note, tip }: { percent: number; live: boolean; label?: string; note?: ReactNode; tip?: ReactNode }) {
  const bar = (
    <Stack gap={2} miw={110}>
      <Group justify="space-between" gap={6} wrap="nowrap">
        <Text size="sm" fw={500}>
          {label ? `${label} ` : ''}
          {Math.round(percent)}%
        </Text>
        {note && (
          <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
            {note}
          </Text>
        )}
      </Group>
      <Progress value={percent} color={colorFor(percent, live)} size="sm" radius="xl" aria-label={`${label ?? ''} ${Math.round(percent)}%`} />
    </Stack>
  );
  return tip ? (
    <Tooltip label={tip} multiline maw={320}>
      {bar}
    </Tooltip>
  ) : (
    bar
  );
}

const share = (used: number, total: number) => (total > 0 ? (used / total) * 100 : 0);

function Row({ m, names, now }: { m: MeasuredMachine; names: Record<string, string>; now: number }) {
  const s = m.system;
  const live = isLive(m, now);
  const gpu = s.gpu;
  return (
    <Table.Tr style={live ? undefined : { opacity: 0.6 }}>
      <Table.Td>
        <Stack gap={2}>
          <MachineName machine={m.machine} names={names} />
          {live ? (
            <Badge size="xs" variant="light" color="teal" w="fit-content">
              Live
            </Badge>
          ) : (
            <Text size="xs" c="dimmed">
              Last heard <RelativeTime iso={m.beatAt} size="xs" c="dimmed" span />
            </Text>
          )}
        </Stack>
      </Table.Td>
      <Table.Td>
        <Meter percent={s.cpu.percent} live={live} note={`${s.cpu.cores} threads`} tip={s.cpu.model || undefined} />
      </Table.Td>
      <Table.Td>
        <Meter
          percent={share(s.memory.usedBytes, s.memory.totalBytes)}
          live={live}
          note={`${size(s.memory.usedBytes)} of ${size(s.memory.totalBytes)}`}
        />
      </Table.Td>
      <Table.Td>
        {gpu && gpu.percent !== null ? (
          <Meter
            percent={gpu.percent}
            live={live}
            note={gpu.memTotalBytes ? `${size(gpu.memUsedBytes ?? 0)} of ${size(gpu.memTotalBytes)} VRAM` : undefined}
            tip={gpu.names.length ? `Busiest of: ${gpu.names.join(', ')}` : undefined}
          />
        ) : (
          <Text size="sm" c="dimmed">
            {gpu?.names.length ? 'Not readable' : 'None found'}
          </Text>
        )}
      </Table.Td>
      <Table.Td>
        <Stack gap={6}>
          {s.disks.length === 0 && (
            <Text size="sm" c="dimmed">
              –
            </Text>
          )}
          {s.disks.map((d) => (
            <Meter
              key={d.name}
              label={d.name}
              percent={share(d.usedBytes, d.totalBytes)}
              live={live}
              note={`${size(d.totalBytes - d.usedBytes)} free`}
              tip={`${size(d.usedBytes)} used of ${size(d.totalBytes)}`}
            />
          ))}
        </Stack>
      </Table.Td>
      <Table.Td>
        <RelativeTime iso={s.at} />
      </Table.Td>
    </Table.Tr>
  );
}

export function ComputerUsage({ computers }: { computers: Polled<AgentctlStatusResponse> }) {
  const { data, error, refresh } = computers;
  if (!data) return error ? <LoadError message={error.message} onRetry={refresh} /> : <TableSkeleton rows={2} />;
  const names = data.machineNames ?? {};
  const { measured, without, now } = measuredMachines(data);

  return (
    <Stack gap="xs">
      {measured.length > 0 ? (
        <Table.ScrollContainer minWidth={760}>
          <Table verticalSpacing="sm" layout="fixed">
            <Table.Thead>
              <Table.Tr>
                <Table.Th w="16%">PC</Table.Th>
                <Table.Th>CPU</Table.Th>
                <Table.Th>Memory</Table.Th>
                <Table.Th>GPU</Table.Th>
                <Table.Th>Disks</Table.Th>
                <Table.Th w={100}>Measured</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {measured.map((m) => (
                <Row key={m.machine} m={m} names={names} now={now} />
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      ) : (
        <Text size="sm" c="dimmed">
          No PC has sent its usage yet.
        </Text>
      )}
      {without.length > 0 && (
        <Text size="xs" c="dimmed">
          Not measured yet: {without.map((m) => machineLabel(m, names)).join(', ')}. They send it once they run the latest agentctl (Instructions tab, Update all PCs).
        </Text>
      )}
    </Stack>
  );
}

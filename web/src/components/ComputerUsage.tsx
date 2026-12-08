// The PCs and what their heartbeats last measured (reporter/src/system.ts), for the Reporting
// tab's Computers subtab (Computers.tsx): loading them, which are live, and the meters. A PC's
// heartbeat runs while a Claude Code session is open on it, so a PC with none shows its last
// reading, dimmed.

import type { AgentctlStatusResponse, MachineRecord, SystemUsage } from '@agent-manager-delux/shared';
import { Group, Progress, Stack, Text, Tooltip } from '@mantine/core';
import type { ReactNode } from 'react';
import { api } from '../lib/api';
import { usePolling, type Polled } from '../lib/usePolling';
import { machineLabel } from './MachineName';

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
export function colorFor(percent: number, live: boolean): string {
  if (!live) return 'gray';
  if (percent >= 90) return 'red';
  if (percent >= 75) return 'orange';
  return 'blue';
}

export function Meter({ percent, live, label, note, tip }: { percent: number; live: boolean; label?: string; note?: ReactNode; tip?: ReactNode }) {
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

export const usedShare = (used: number, total: number) => (total > 0 ? (used / total) * 100 : 0);

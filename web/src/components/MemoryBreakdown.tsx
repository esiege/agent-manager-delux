// The Computers subtab's memory, for the PC picked (Computers.tsx): what uses its memory, as its
// heartbeat last measured it (reporter/src/memory.ts): a bar split into Claude Code, other
// programs, Windows and free RAM, then each session and program with its RAM and committed
// memory. Committed is what a program asked for; what doesn't fit in RAM is compressed or sits in
// the page file, which slows the PC.

import type { MemoryUse, SystemUsage } from '@agent-manager-delux/shared';
import { Anchor, Badge, Box, Group, SimpleGrid, Stack, Table, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { IconAlertTriangle, IconChevronDown, IconChevronRight, IconInfoCircle } from '@tabler/icons-react';
import { useMediaQuery } from '@mantine/hooks';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { agentPath, plural } from '../lib/labels';
import { memoryView, programLabel, rowSize, type MemoryGroup, type MemoryRow, type MemoryView } from '../lib/memory';
import { size } from './ComputerUsage';
import { SortTh, useTableSort } from './SortTh';

/** Colors by the job they do: Claude Code and other programs are the palette's first two slots; Windows is muted ink. */
export const GROUP_COLOR: Record<MemoryGroup, string> = {
  claude: 'var(--am-series-1)',
  programs: 'var(--am-series-2)',
  system: 'var(--am-series-other)',
};
export const FREE_COLOR = 'var(--mantine-color-default-border)';
/** The light part of a row's bar: committed but not in RAM. */
const light = (color: string) => `color-mix(in srgb, ${color} 32%, transparent)`;

export const share = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

export interface SplitPart {
  key: string;
  label: string;
  value: number;
  /** The value as the legend shows it. */
  text: string;
  color: string;
}

/** The whole of a PC's RAM or CPU, split into its groups and the free part. Thin: the legend beside it gives the figures. Also the CPU's (CpuBreakdown.tsx). */
export function SplitBar({ name, parts: all }: { name: string; parts: SplitPart[] }) {
  const parts = all.filter((p) => p.value > 0);
  // Working sets count shared pages once per process, so the parts can add up to a little more than the RAM.
  const whole = parts.reduce((n, p) => n + p.value, 0);
  const label = parts.map((p) => `${p.label} ${p.text}`).join(', ');
  return (
    <Stack gap={6}>
      <Box role="img" aria-label={`${name}: ${label}`} style={{ display: 'flex', gap: 2, height: 8 }}>
        {parts.map((p) => (
          <Tooltip key={p.key} label={`${p.label}: ${p.text} (${Math.round(share(p.value, whole))}%)`}>
            <Box style={{ width: `${share(p.value, whole)}%`, minWidth: 2, background: p.color, borderRadius: 999 }} />
          </Tooltip>
        ))}
      </Box>
      <Group gap="md" style={{ rowGap: 2 }}>
        {parts.map((p) => (
          <Group key={p.key} gap={6} wrap="nowrap">
            <Box w={10} h={10} style={{ borderRadius: 3, background: p.color, flex: 'none' }} />
            <Text size="xs">
              {p.label} <Text span size="xs" c="dimmed">{p.text}</Text>
            </Text>
          </Group>
        ))}
      </Group>
    </Stack>
  );
}

function ramParts(view: MemoryView): SplitPart[] {
  return [
    { key: 'claude', label: `Claude Code (${plural(view.sessions, 'session')})`, value: view.ram.claude, color: GROUP_COLOR.claude },
    { key: 'programs', label: 'Other programs', value: view.ram.programs, color: GROUP_COLOR.programs },
    { key: 'system', label: view.commit ? 'Windows and drivers' : 'System', value: view.ram.system, color: GROUP_COLOR.system },
    { key: 'free', label: 'Free', value: view.freeBytes, color: FREE_COLOR },
  ].map((p) => ({ ...p, text: size(p.value) }));
}

/** A row's two amounts on one scale: solid for what's in RAM, light for what's committed beyond it. */
function RowBar({ ramBytes, committedBytes, max, color }: { ramBytes: number; committedBytes: number | null; max: number; color: string }) {
  const outside = committedBytes !== null ? Math.max(0, committedBytes - ramBytes) : 0;
  const tip =
    committedBytes === null
      ? `${size(ramBytes)} in RAM`
      : `${size(ramBytes)} in RAM, ${size(committedBytes)} committed${outside > 0 ? `: ${size(outside)} of it compressed or in the page file` : ''}`;
  return (
    <Tooltip label={tip}>
      <Box style={{ display: 'flex', height: 4, marginTop: 4 }} aria-hidden>
        <Box style={{ width: `${share(ramBytes, max)}%`, background: color, borderRadius: outside > 0 ? '999px 0 0 999px' : 999 }} />
        {outside > 0 && <Box style={{ width: `${share(outside, max)}%`, background: light(color), borderRadius: ramBytes > 0 ? '0 999px 999px 0' : 999 }} />}
      </Box>
    </Tooltip>
  );
}

function Amount({ bytes }: { bytes: number | null }) {
  return <Table.Td ta="right">{bytes === null ? '–' : size(bytes)}</Table.Td>;
}

/** A session's processes by program, as one line: "Claude Code 570 MB · PowerShell 80 MB". */
function partsLine(u: MemoryUse): string {
  return (u.parts ?? [])
    .filter((p) => rowSize(p) >= 10 * 1024 ** 2)
    .map((p) => `${p.name.toLowerCase() === 'claude' ? 'Claude Code' : programLabel(p.name)} ${size(p.committedBytes ?? p.ramBytes)}`)
    .join(' · ');
}

function SessionRow({ u, max, wide }: { u: MemoryUse; max: number; wide: boolean }) {
  const detail = [u.project && u.project !== u.name ? u.project : '', partsLine(u)].filter(Boolean).join(' · ');
  return (
    <Table.Tr>
      <Table.Td pl={wide ? 36 : 'md'}>
        {u.agentId ? (
          <Anchor component={Link} to={agentPath(u.agentId)} size="sm" display="block" truncate>
            {u.name}
          </Anchor>
        ) : (
          <Text size="sm" truncate>
            {u.name}
          </Text>
        )}
        {detail && (
          <Text size="xs" c="dimmed" truncate title={detail}>
            {detail}
          </Text>
        )}
        <RowBar ramBytes={u.ramBytes} committedBytes={u.committedBytes ?? null} max={max} color={GROUP_COLOR.claude} />
      </Table.Td>
      {wide && <Table.Td ta="right">{u.processes}</Table.Td>}
      <Amount bytes={u.ramBytes} />
      <Amount bytes={u.committedBytes ?? null} />
    </Table.Tr>
  );
}

function Label({ row, open, onToggle }: { row: MemoryRow; open: boolean; onToggle: () => void }) {
  if (row.sessions) {
    const each = row.committedBytes ?? row.ramBytes;
    return (
      <UnstyledButton onClick={onToggle} aria-expanded={open} style={{ display: 'block', width: '100%' }}>
        <Group gap={4} wrap="nowrap">
          {open ? <IconChevronDown size={14} style={{ flex: 'none' }} /> : <IconChevronRight size={14} style={{ flex: 'none' }} />}
          <Text size="sm" fw={500} truncate>
            {row.label}
          </Text>
        </Group>
        <Text size="xs" c="dimmed" pl={18} truncate>
          {row.sessions.length} open, about {size(each / row.sessions.length)} each
        </Text>
      </UnstyledButton>
    );
  }
  const note =
    row.key === 'system'
      ? 'RAM and commit that no program holds: the Windows kernel, drivers, and pages on their way to the page file.'
      : row.key === 'rest'
        ? 'All the smaller programs together.'
        : null;
  return (
    <Group gap={4} wrap="nowrap">
      <Text size="sm" truncate title={row.program ? `Process name: ${row.program}` : undefined}>
        {row.label}
      </Text>
      {note && (
        <Tooltip label={note} multiline maw={300}>
          <IconInfoCircle size={14} color="var(--mantine-color-dimmed)" style={{ flex: 'none' }} aria-label={note} />
        </Tooltip>
      )}
    </Group>
  );
}

/** Rows shown before "Show more": the catch-alls (the rest, Windows) always show. */
const ROWS_SHOWN = 10;

function Rows({ view }: { view: MemoryView }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  // On a phone the process counts are left out, so the names and amounts fit.
  const wide = useMediaQuery('(min-width: 36em)') ?? true;
  const max = Math.max(1, ...view.rows.map(rowSize));
  // The catch-alls stay at the bottom whatever the order.
  const { rows: ranked, sort } = useTableSort(
    view.rows.filter((r) => r.key !== 'rest' && r.key !== 'system'),
    { what: (r) => r.label, processes: (r) => r.processes || null, ram: (r) => r.ramBytes, committed: (r) => r.committedBytes },
  );
  const hidden = all ? 0 : Math.max(0, ranked.length - ROWS_SHOWN);
  const shown = [...ranked.slice(0, ranked.length - hidden), ...view.rows.filter((r) => r.key === 'rest' || r.key === 'system')];
  return (
    <Table.ScrollContainer minWidth={360}>
      <Table verticalSpacing={6} layout="fixed" fz="sm" aria-label="What uses the memory">
        <Table.Thead>
          <Table.Tr>
            <SortTh sort={sort} col="what">
              What
            </SortTh>
            {wide && (
              <SortTh sort={sort} col="processes" w={104} ta="right">
                Processes
              </SortTh>
            )}
            <SortTh sort={sort} col="ram" w={94} ta="right">
              In RAM
            </SortTh>
            <SortTh sort={sort} col="committed" w={110} ta="right">
              <Tooltip label="What it asked for: in RAM, compressed, or in the page file" multiline maw={260}>
                <span>Committed</span>
              </Tooltip>
            </SortTh>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {shown.map((row) => [
            <Table.Tr key={row.key}>
              <Table.Td>
                <Label row={row} open={open} onToggle={() => setOpen((o) => !o)} />
                <RowBar ramBytes={row.ramBytes} committedBytes={row.committedBytes} max={max} color={GROUP_COLOR[row.group]} />
              </Table.Td>
              {wide && <Table.Td ta="right">{row.processes || '–'}</Table.Td>}
              <Amount bytes={row.ramBytes} />
              <Amount bytes={row.committedBytes} />
            </Table.Tr>,
            ...(row.sessions && open ? row.sessions.map((u) => <SessionRow key={`s:${u.agentId ?? u.name}`} u={u} max={max} wide={wide} />) : []),
            ...(row.key === ranked[ranked.length - hidden - 1]?.key && (hidden > 0 || (all && ranked.length > ROWS_SHOWN))
              ? [
                  <Table.Tr key="more">
                    <Table.Td colSpan={wide ? 4 : 3}>
                      <Anchor component="button" type="button" size="xs" onClick={() => setAll((a) => !a)}>
                        {hidden > 0 ? `Show ${plural(hidden, 'more program')}` : 'Show fewer'}
                      </Anchor>
                    </Table.Td>
                  </Table.Tr>,
                ]
              : []),
          ])}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

export function Figure({ label, value, note }: { label: string; value: string; note?: ReactNode }) {
  return (
    <Stack gap={0}>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text size="lg" fw={600}>
        {value}
      </Text>
      {note && (
        <Text size="xs" c="dimmed">
          {note}
        </Text>
      )}
    </Stack>
  );
}

export function Warning({ children, tip, color }: { children: ReactNode; tip: string; color: string }) {
  return (
    <Tooltip label={tip} multiline maw={300}>
      <Badge variant="light" color={color} leftSection={<IconAlertTriangle size={12} />} w="fit-content">
        {children}
      </Badge>
    </Tooltip>
  );
}

/** What a PC's agentctl sends once it's up to date, for a PC whose reading has no breakdown yet. */
export function NotBrokenDown({ what, when = 'once it runs' }: { what: string; when?: string }) {
  return (
    <Text size="xs" c="dimmed">
      This PC doesn&apos;t send {what} yet: it does {when} the latest agentctl (Instructions tab, Update all PCs).
    </Text>
  );
}

/** One PC's memory, as its heartbeat last measured it: the Computers subtab shows it for the PC picked. */
export function MemoryDetails({ system, live }: { system: SystemUsage; live: boolean }) {
  const view = memoryView(system);
  const { usedBytes, totalBytes } = system.memory;
  const ramFull = usedBytes / totalBytes >= 0.9;
  const ram = (
    <Figure
      label="RAM in use"
      value={`${size(usedBytes)} of ${size(totalBytes)}`}
      note={
        ramFull && live ? (
          <Warning color="orange" tip="Windows is compressing memory and moving it to the page file to make room, which slows everything down.">
            RAM nearly full
          </Warning>
        ) : (
          `${Math.round(share(usedBytes, totalBytes))}%`
        )
      }
    />
  );
  if (!view) {
    return (
      <Stack gap="sm">
        {ram}
        <NotBrokenDown what="what uses its memory" />
      </Stack>
    );
  }
  const { commit } = view;
  const commitFull = commit !== null && commit.usedBytes / commit.limitBytes >= 0.9;
  const claude = view.rows.find((r) => r.sessions);
  return (
    <Stack gap="sm">
      <SimpleGrid cols={{ base: 1, xs: 3 }} spacing="md">
        {ram}
        {commit && (
          <Figure
            label="Committed"
            value={size(commit.usedBytes)}
            note={
              commitFull && live ? (
                <Warning color="red" tip={`${size(commit.usedBytes)} of the ${size(commit.limitBytes)} RAM and page file allow: programs that ask for more may fail.`}>
                  Near the limit
                </Warning>
              ) : (
                `${(commit.usedBytes / view.totalBytes).toFixed(1)}× the RAM, of ${size(commit.limitBytes)} at most`
              )
            }
          />
        )}
        {claude && (
          <Figure
            label="Claude Code sessions"
            value={size(claude.committedBytes ?? claude.ramBytes)}
            note={`${plural(view.sessions, 'session')}, ${size(claude.ramBytes)} of it in RAM`}
          />
        )}
      </SimpleGrid>
      <SplitBar name="RAM" parts={ramParts(view)} />
      <Rows view={view} />
    </Stack>
  );
}

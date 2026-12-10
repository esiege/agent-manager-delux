// The Computers subtab's CPU, for the PC picked (Computers.tsx): what used its CPU over its last
// heartbeat's span, about a minute (reporter/src/cpu.ts): a bar split into Claude Code, other
// programs, what no running program accounts for and idle, then each session and program with its
// share of the whole PC and how many cores' worth that is. Laid out like the memory
// (MemoryBreakdown.tsx).

import type { CpuUse, SystemUsage } from '@agent-manager-delux/shared';
import { Anchor, Box, Group, SimpleGrid, Stack, Table, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { IconChevronDown, IconChevronRight, IconInfoCircle } from '@tabler/icons-react';
import { useMediaQuery } from '@mantine/hooks';
import { useState } from 'react';
import { Link } from 'react-router';
import { coresLabel, cpuView, percentLabel, type CpuRow, type CpuView } from '../lib/cpu';
import { agentPath, plural } from '../lib/labels';
import { programLabel } from '../lib/memory';
import { FREE_COLOR, Figure, GROUP_COLOR, NotBrokenDown, SplitBar, Warning, share } from './MemoryBreakdown';
import { SortTh, useTableSort } from './SortTh';

/** "the last 61 s", "the last 4 min": the span the shares cover. */
function spanLabel(seconds: number): string {
  return seconds < 90 ? `the last ${seconds} s` : `the last ${Math.round(seconds / 60)} min`;
}

function RowBar({ percent, max, color }: { percent: number; max: number; color: string }) {
  return (
    <Box style={{ display: 'flex', height: 4, marginTop: 4 }} aria-hidden>
      <Box style={{ width: `${share(percent, max)}%`, background: color, borderRadius: 999 }} />
    </Box>
  );
}

function Amounts({ percent, cores, wide }: { percent: number; cores: number; wide: boolean }) {
  return (
    <>
      {wide && (
        <Table.Td ta="right" c="dimmed">
          {coresLabel(percent, cores).replace(/ cores?$/, '')}
        </Table.Td>
      )}
      <Table.Td ta="right">{percentLabel(percent)}</Table.Td>
    </>
  );
}

/** A session's processes by program, as one line: "Node.js 15% · Claude Code 5%". */
function partsLine(u: CpuUse): string {
  return (u.parts ?? [])
    .filter((p) => p.percent >= 0.1)
    .map((p) => `${p.name.toLowerCase() === 'claude' ? 'Claude Code' : programLabel(p.name)} ${percentLabel(p.percent)}`)
    .join(' · ');
}

function SessionRow({ u, max, cores, wide }: { u: CpuUse; max: number; cores: number; wide: boolean }) {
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
        <RowBar percent={u.percent} max={max} color={GROUP_COLOR.claude} />
      </Table.Td>
      {wide && <Table.Td ta="right">{u.processes}</Table.Td>}
      <Amounts percent={u.percent} cores={cores} wide={wide} />
    </Table.Tr>
  );
}

function Label({ row, open, onToggle }: { row: CpuRow; open: boolean; onToggle: () => void }) {
  if (row.sessions) {
    return (
      <UnstyledButton onClick={onToggle} aria-expanded={open} style={{ display: 'block', width: '100%' }}>
        <Group gap={4} wrap="nowrap">
          {open ? <IconChevronDown size={14} style={{ flex: 'none' }} /> : <IconChevronRight size={14} style={{ flex: 'none' }} />}
          <Text size="sm" fw={500} truncate>
            {row.label}
          </Text>
        </Group>
        <Text size="xs" c="dimmed" pl={18} truncate>
          {row.sessions.length} open, about {percentLabel(row.percent / row.sessions.length)} each
        </Text>
      </UnstyledButton>
    );
  }
  const note =
    row.key === 'system'
      ? 'CPU time no running program accounts for: drivers and interrupts, and programs that started and ended within the span, such as the quick commands a session runs.'
      : row.key === 'rest'
        ? 'All the less busy programs together.'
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

/** Rows shown before "Show more": the catch-alls (the rest, the unaccounted) always show. */
const ROWS_SHOWN = 10;

function Rows({ view }: { view: CpuView }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  // On a phone the process counts and cores are left out, so the names and shares fit.
  const wide = useMediaQuery('(min-width: 36em)') ?? true;
  const max = Math.max(0.1, ...view.rows.map((r) => r.percent));
  // The catch-alls stay at the bottom whatever the order.
  const { rows: ranked, sort } = useTableSort(
    view.rows.filter((r) => r.key !== 'rest' && r.key !== 'system'),
    { what: (r) => r.label, processes: (r) => r.processes || null, cpu: (r) => r.percent },
  );
  const hidden = all ? 0 : Math.max(0, ranked.length - ROWS_SHOWN);
  const shown = [...ranked.slice(0, ranked.length - hidden), ...view.rows.filter((r) => r.key === 'rest' || r.key === 'system')];
  return (
    <Table.ScrollContainer minWidth={320}>
      <Table verticalSpacing={6} layout="fixed" fz="sm" aria-label="What uses the CPU">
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
            {wide && (
              <SortTh sort={sort} col="cpu" w={84} ta="right">
                <Tooltip label="How many cores' worth of work: 1 is one core kept busy the whole time" multiline maw={260}>
                  <span>Cores</span>
                </Tooltip>
              </SortTh>
            )}
            <SortTh sort={sort} col="cpu" w={84} ta="right">
              <Tooltip label={`Share of the whole PC's CPU, all ${view.cores} threads, over ${spanLabel(view.seconds)}`} multiline maw={260}>
                <span>CPU</span>
              </Tooltip>
            </SortTh>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {shown.map((row) => [
            <Table.Tr key={row.key}>
              <Table.Td>
                <Label row={row} open={open} onToggle={() => setOpen((o) => !o)} />
                <RowBar percent={row.percent} max={max} color={GROUP_COLOR[row.group]} />
              </Table.Td>
              {wide && <Table.Td ta="right">{row.processes || '–'}</Table.Td>}
              <Amounts percent={row.percent} cores={view.cores} wide={wide} />
            </Table.Tr>,
            ...(row.sessions && open ? row.sessions.map((u) => <SessionRow key={`s:${u.agentId ?? u.name}`} u={u} max={max} cores={view.cores} wide={wide} />) : []),
            ...(row.key === ranked[ranked.length - hidden - 1]?.key && (hidden > 0 || (all && ranked.length > ROWS_SHOWN))
              ? [
                  <Table.Tr key="more">
                    <Table.Td colSpan={wide ? 4 : 2}>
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

/** One PC's CPU over its last heartbeat's span: the Computers subtab shows it for the PC picked. */
export function CpuDetails({ system, live }: { system: SystemUsage; live: boolean }) {
  const view = cpuView(system);
  const { cores, model } = system.cpu;
  const percent = view?.percent ?? system.cpu.percent;
  const inUse = (
    <Figure
      label="CPU in use"
      value={percentLabel(percent)}
      note={
        percent >= 90 && live ? (
          <Warning color="orange" tip="Every program waits its turn for the CPU, so sessions, builds and the PC itself slow down.">
            CPU nearly maxed
          </Warning>
        ) : view ? (
          `on average over ${spanLabel(view.seconds)}`
        ) : (
          'over one second'
        )
      }
    />
  );
  const processor = <Figure label="Processor" value={plural(cores, 'thread')} note={model || undefined} />;
  if (!view) {
    return (
      <Stack gap="sm">
        <SimpleGrid cols={{ base: 1, xs: 3 }} spacing="md">
          {inUse}
          {processor}
        </SimpleGrid>
        <NotBrokenDown what="what uses its CPU" when="a minute after it starts running" />
      </Stack>
    );
  }
  const claude = view.rows.find((r) => r.sessions);
  const parts = [
    { key: 'claude', label: `Claude Code (${plural(view.sessions, 'session')})`, value: view.groups.claude, color: GROUP_COLOR.claude },
    { key: 'programs', label: 'Other programs', value: view.groups.programs, color: GROUP_COLOR.programs },
    { key: 'system', label: view.rows.find((r) => r.key === 'system')?.label ?? 'Not accounted for', value: view.groups.system, color: GROUP_COLOR.system },
    { key: 'idle', label: 'Idle', value: view.idle, color: FREE_COLOR },
  ].map((p) => ({ ...p, text: percentLabel(p.value) }));
  return (
    <Stack gap="sm">
      <SimpleGrid cols={{ base: 1, xs: 3 }} spacing="md">
        {inUse}
        {processor}
        {claude && (
          <Figure label="Claude Code sessions" value={percentLabel(claude.percent)} note={`${plural(view.sessions, 'session')}, ${coresLabel(claude.percent, view.cores)}`} />
        )}
      </SimpleGrid>
      <SplitBar name="CPU" parts={parts} />
      <Rows view={view} />
    </Stack>
  );
}

// What the Token usage subtab's views share (TokenUsage.tsx, TokenStories.tsx): panels, tiles, a
// share with its bar, and a table's rows that open.

import { TOKEN_DIMENSIONS } from '@agent-manager-delux/shared';
import { Box, Group, Paper, Stack, Text, Title, Tooltip } from '@mantine/core';
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import { formatCount } from '../lib/reporting';

export const pct = (part: number, whole: number) => {
  if (!whole) return '–';
  const p = (part / whole) * 100;
  return `${p > 0 && p < 0.1 ? '<0.1' : p < 10 ? p.toFixed(1) : Math.round(p)}%`;
};
export const orDash = (n: number) => (n ? formatCount(n) : '–');

export function Panel({ title, description, side, children }: { title: string; description: ReactNode; side?: ReactNode; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md" component="section" aria-label={title}>
      <Group justify="space-between" align="flex-start" gap="sm" mb="sm">
        <Stack gap={4} style={{ flex: '1 1 320px' }}>
          <Title order={2} size="h5">
            {title}
          </Title>
          <Text size="xs" c="dimmed">
            {description}
          </Text>
        </Stack>
        {side}
      </Group>
      {children}
    </Paper>
  );
}

export function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Text size="sm" c="dimmed">
        {label}
      </Text>
      <Text fz={28} fw={650} lh={1.25}>
        {value}
      </Text>
      <Text size="xs" c="dimmed">
        {note}
      </Text>
    </Paper>
  );
}

/** A share as a number with a thin bar under it. */
export function Share({ part, whole, color = 'var(--am-series-1)' }: { part: number; whole: number; color?: string }) {
  return (
    <Box miw={64}>
      <Text span fz="sm">
        {pct(part, whole)}
      </Text>
      <Box h={4} mt={2} style={{ borderRadius: 2, background: 'var(--mantine-color-default-border)' }} aria-hidden>
        <Box h={4} w={`${whole ? Math.min(100, (part / whole) * 100) : 0}%`} style={{ borderRadius: 2, background: color }} />
      </Box>
    </Box>
  );
}

export function Name({
  depth,
  open,
  onToggle,
  tip,
  color,
  children,
}: {
  depth: number;
  open: boolean | null;
  onToggle?: () => void;
  tip?: string;
  color?: string;
  children: ReactNode;
}) {
  const text = (
    <Text span fz="sm" fw={depth ? undefined : 500} truncate="end" maw={420}>
      {children}
    </Text>
  );
  const body = (
    <Group gap={6} wrap="nowrap" pl={depth * 20}>
      {open === null ? (
        <Box w={14} style={{ flex: 'none' }} />
      ) : open ? (
        <IconChevronDown size={14} style={{ flex: 'none' }} />
      ) : (
        <IconChevronRight size={14} style={{ flex: 'none' }} />
      )}
      {color && <Box w={10} h={10} style={{ borderRadius: 3, background: color, flex: 'none' }} aria-hidden />}
      {tip ? (
        <Tooltip label={tip} multiline maw={320} openDelay={300}>
          {text}
        </Tooltip>
      ) : (
        text
      )}
    </Group>
  );
  if (!onToggle) return body;
  return (
    <Box component="button" type="button" onClick={onToggle} aria-expanded={open ?? undefined} style={{ all: 'unset', cursor: 'pointer', display: 'block' }}>
      {body}
    </Box>
  );
}

/** Which rows are open, by key. */
export function useOpen(initial: string[] = []) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(initial));
  const toggle = (key: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return { open, toggle };
}

export const DIMENSION_OPTIONS = TOKEN_DIMENSIONS.map((d) => ({ value: d.id, label: d.label }));

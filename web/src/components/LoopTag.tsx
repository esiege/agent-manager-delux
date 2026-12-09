// A loop as a small violet tag that opens it on the Loops tab and highlights it there. Where there's
// nothing to link to (the answer page), it's the same tag without the link.

import { Badge, Tooltip, type MantineColor } from '@mantine/core';
import { IconRepeat } from '@tabler/icons-react';
import { Link } from 'react-router';
import { flashState } from '../lib/flash';

export type TagLoop = { id: string; name: string; project?: string | null };

/** The Loops tab, filtered to the loop's project, with the loop highlighted. */
export const loopPath = (loop: TagLoop) => `/loops?${new URLSearchParams({ ...(loop.project ? { project: loop.project } : {}), id: loop.id })}`;

export function LoopTag({
  loop,
  label,
  tip,
  link = true,
  color = 'violet',
  variant = 'light',
  maw,
}: {
  loop: TagLoop;
  /** What the tag says; the loop's name when left out. */
  label?: string;
  tip: string;
  link?: boolean;
  color?: MantineColor;
  variant?: 'light' | 'outline';
  maw?: number;
}) {
  const props = { size: 'sm', variant, color, tt: 'none', maw, leftSection: <IconRepeat size={11} aria-hidden /> } as const;
  return (
    <Tooltip label={tip} multiline maw={300}>
      {link ? (
        <Badge component={Link} to={loopPath(loop)} state={flashState([`loop-${loop.id}`])} style={{ cursor: 'pointer' }} {...props}>
          {label ?? loop.name}
        </Badge>
      ) : (
        <Badge {...props}>{label ?? loop.name}</Badge>
      )}
    </Tooltip>
  );
}

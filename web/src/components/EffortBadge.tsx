// A task's effort points as a numbered badge, from deep green (1) to red (21), and a change of effort
// as the old badge turning into the new one. The colors are in styles.css (.am-effort).

import { TASK_POINTS_ABOUT, type TaskPoints } from '@agent-manager-delux/shared';
import { Tooltip } from '@mantine/core';

export function EffortBadge({ points, guessed, label, from, className }: { points: TaskPoints | null; guessed?: boolean; label?: boolean; from?: TaskPoints | null; className?: string }) {
  const tip = points ? `Effort ${points}. ${TASK_POINTS_ABOUT[points] ?? ''}${guessed ? '. A guess from its title and description.' : ''}` : 'No effort set';
  return (
    <span className={`am-effort-wrap${className ? ` ${className}` : ''}`}>
      {label && <span className="am-effort-label">Effort</span>}
      <Tooltip label={tip} multiline maw={320}>
        <span className="am-effort" data-points={points ?? 'none'} data-from={from ?? undefined} aria-label={tip} role="img">
          {points ?? '?'}
        </span>
      </Tooltip>
    </span>
  );
}

/** Effort going from one size to another: the new badge starts in the old one's color. */
export function EffortChange({ from, to }: { from: TaskPoints | null; to: TaskPoints | null }) {
  return (
    <span className="am-effort-wrap">
      <EffortBadge points={from} label />
      <span aria-label="to" className="am-effort-label">
        →
      </span>
      <EffortBadge points={to} from={from} />
    </span>
  );
}

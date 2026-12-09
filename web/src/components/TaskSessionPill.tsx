import type { AgentView } from '@agent-manager-delux/shared';
import { Anchor, Tooltip } from '@mantine/core';
import type { CSSProperties } from 'react';
import { Link } from 'react-router';
import { agentPath, STATE_COLOR, STATE_LABEL } from '../lib/labels';

/** A session on a task, as a pill: its name and a dot in its state's color, linking to the session. */
export function SessionPill({ agent }: { agent: AgentView }) {
  const color = STATE_COLOR[agent.effectiveState];
  return (
    <Tooltip label={`${agent.name} on ${agent.machine}: ${STATE_LABEL[agent.effectiveState]}${agent.activity ? `. ${agent.activity}` : ''}`} multiline maw={320}>
      <Anchor
        component={Link}
        to={agentPath(agent.id)}
        className="am-task-session"
        data-state={agent.effectiveState}
        style={{ '--am-session-color': `var(--mantine-color-${color}-filled)` } as CSSProperties}
        onClick={(e) => e.stopPropagation()}
        draggable={false}
      >
        <span className="am-task-session-dot" />
        {agent.name}
      </Anchor>
    </Tooltip>
  );
}

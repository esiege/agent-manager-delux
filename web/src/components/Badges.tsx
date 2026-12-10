import { INSTRUCTIONS_VERSION, type AgentState } from '@agent-manager-delux/shared';
import { Badge, Tooltip } from '@mantine/core';
import { STATE_COLOR, STATE_LABEL } from '../lib/labels';

export function StateBadge({ state }: { state: AgentState }) {
  return (
    <Badge color={STATE_COLOR[state]} variant="light" radius="sm" tt="none" style={{ flexShrink: 0, minWidth: 'max-content' }}>
      {STATE_LABEL[state]}
    </Badge>
  );
}

/** I-05: set up from an older instructions page. A sub-agent only ran once and is never updated, so it shows the version it ran on. */
export function OldSetupBadge({ agent }: { agent: { instructionsVersion: number | null; parentId: string | null } }) {
  const version = agent.instructionsVersion;
  if (agent.parentId) {
    return (
      <Tooltip label={`Ran on instructions v${version ?? '?'}. The current version is v${INSTRUCTIONS_VERSION}.`} multiline maw={320}>
        <Badge color="gray" variant="outline" radius="sm" size="sm" tt="none" style={{ flexShrink: 0, minWidth: 'max-content' }}>
          v{version ?? '?'}
        </Badge>
      </Tooltip>
    );
  }
  return (
    <Tooltip
      label={`Set up from instructions v${version ?? '?'}. The current version is v${INSTRUCTIONS_VERSION}: press Update all PCs on the Instructions tab, or send its agent the update sentence (PCs set up before v6 need the sentence once).`}
      multiline
      maw={320}
    >
      <Badge color="yellow" variant="outline" radius="sm" size="sm" tt="none" style={{ flexShrink: 0, minWidth: 'max-content' }}>
        old version
      </Badge>
    </Tooltip>
  );
}

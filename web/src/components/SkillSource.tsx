// A skill's own text: its SKILL.md (or command file) as the PCs that have it sent it, with the
// other files in its folder. GET /connectors/source; the list leaves the text out.

import { CONNECTOR_LIMITS, type ConnectorSource } from '@agent-manager-delux/shared';
import { Alert, Badge, Button, Code, CopyButton, Group, Loader, Modal, ScrollArea, Stack, Text } from '@mantine/core';
import { IconCode } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { RelativeTime } from './Time';

const SCOPE: Record<string, string> = {
  project: "the repo's",
  local: "this PC's, for the repo",
  user: "the PC's own",
  plugin: 'from a plugin',
  synced: "claude.ai's",
  builtin: "Claude Code's",
  'claude.ai': "claude.ai's",
};

export function SkillSourceButton({
  skillKey,
  name,
  project,
  size = 'xs',
}: {
  skillKey: string;
  name: string;
  project: string | null;
  size?: 'xs' | 'compact-xs';
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size={size} variant="default" leftSection={<IconCode size={14} />} onClick={() => setOpen(true)}>
        View source
      </Button>
      {open && <SkillSourceModal skillKey={skillKey} name={name} project={project} onClose={() => setOpen(false)} />}
    </>
  );
}

export function SkillSourceModal({ skillKey, name, project, onClose }: { skillKey: string; name: string; project: string | null; onClose: () => void }) {
  const [sources, setSources] = useState<ConnectorSource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    api
      .connectorSource(skillKey, project, ctl.signal)
      .then((r) => setSources(r.sources))
      .catch((e: Error) => {
        if (!ctl.signal.aborted) setError(e.message);
      });
    return () => ctl.abort();
  }, [skillKey, project]);
  return (
    <Modal opened onClose={onClose} title={`/${name}`} size="xl">
      {error ? (
        <Alert color="red">{error}</Alert>
      ) : !sources ? (
        <Loader size="sm" />
      ) : sources.length === 0 ? (
        <Text size="sm" c="dimmed">
          No PC has sent this skill's text yet. Each PC sends it with its next scan (when a session starts) once its agentctl is up to date. "Update all PCs" on
          the Instructions tab gets it there sooner. A built-in skill has no file to show.
        </Text>
      ) : (
        <Stack gap="lg">
          {sources.length > 1 && (
            <Text size="sm" c="dimmed">
              The PCs have {sources.length} different versions of it: each is shown below.
            </Text>
          )}
          {sources.map((s, i) => (
            <Stack key={i} gap={6}>
              <Group gap="xs" justify="space-between" wrap="wrap">
                <Group gap="xs" wrap="wrap">
                  <Badge variant="light" color="violet" tt="none">
                    {SCOPE[s.scope] ?? s.scope}
                  </Badge>
                  <Text size="xs" c="dimmed">
                    on {s.machine}
                    {s.project ? ` · ${s.project}` : ''}
                    {s.addedAt ? (
                      <>
                        {' · added '}
                        <RelativeTime iso={s.addedAt} span size="xs" />
                      </>
                    ) : null}
                  </Text>
                </Group>
                <CopyButton value={s.source}>
                  {({ copied, copy }) => (
                    <Button size="compact-xs" variant="subtle" onClick={copy}>
                      {copied ? 'Copied' : 'Copy'}
                    </Button>
                  )}
                </CopyButton>
              </Group>
              <ScrollArea.Autosize mah="60vh" type="auto">
                <Code block style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {s.source}
                </Code>
              </ScrollArea.Autosize>
              {s.source.length >= CONNECTOR_LIMITS.source && (
                <Text size="xs" c="dimmed">
                  Cut at {CONNECTOR_LIMITS.source.toLocaleString()} characters: the rest is in the file on {s.machine}.
                </Text>
              )}
              {s.files?.length ? (
                <Text size="xs" c="dimmed">
                  Also in its folder: {s.files.join(', ')}
                </Text>
              ) : null}
            </Stack>
          ))}
        </Stack>
      )}
    </Modal>
  );
}

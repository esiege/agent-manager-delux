// The Overview's notice of a new Claude model: which models came out with which Claude Code, where
// each PC stands (its Claude Code CLI and editor extensions, and the models its sessions ran this
// week), a button that has every PC update Claude Code at its next heartbeat, and one that moves
// loops pinned to the older model onto the new one. Dismissing hides it in this browser until the
// next model comes out.

import {
  claudeCodeReadiness,
  compareVersions,
  modelLabel,
  type ClaudeCodeMachine,
  type ClaudeCodeReadiness,
  type ClaudeReleasesResponse,
} from '@agent-manager-delux/shared';
import { Alert, Anchor, Badge, Button, CloseButton, Group, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { IconDownload, IconRepeat, IconSparkles } from '@tabler/icons-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { usePolling } from '../lib/usePolling';
import { machineLabel } from './MachineName';
import { RelativeTime } from './Time';

const DISMISSED_KEY = 'am-new-model-dismissed';
const CHANGELOG = 'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md';

const EDITOR_NAMES: Record<string, string> = { vscode: 'VS Code', 'vscode-insiders': 'VS Code Insiders', cursor: 'Cursor', windsurf: 'Windsurf' };

function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

function StatusBadge({ r, needs }: { r: ClaudeCodeReadiness; needs: string }) {
  switch (r.kind) {
    case 'ready':
      return <Badge color="teal" variant="light">Ready</Badge>;
    case 'unknown':
      return (
        <Tooltip label="Its agentctl doesn't say which Claude Code it runs yet. Update agentctl (Settings, Update all PCs), or Claude Code isn't on its PATH." multiline w={280}>
          <Badge color="gray" variant="light">Not known</Badge>
        </Tooltip>
      );
    case 'off':
      return (
        <Tooltip label={`Self-updates are off on that PC (agentctl install --no-auto-update). Run claude update there, or claude install ${needs}.`} multiline w={280}>
          <Badge color="gray" variant="light">Self-updates off</Badge>
        </Tooltip>
      );
    case 'waiting':
      return (
        <Tooltip label="It updates at its next heartbeat, within about a minute while a session is open there." multiline w={260}>
          <Badge color="blue" variant="light">Waiting</Badge>
        </Tooltip>
      );
    case 'updating':
      return <Badge color="blue" variant="light">Updating</Badge>;
    case 'failed':
      return (
        <Tooltip label={r.error} multiline w={320}>
          <Badge color="red" variant="light">Update failed</Badge>
        </Tooltip>
      );
    case 'behind':
      return <Badge color="yellow" variant="light">Needs {needs}</Badge>;
  }
}

function versions(m: ClaudeCodeMachine): string {
  const parts: string[] = [];
  if (m.claudeCode?.version) parts.push(`CLI ${m.claudeCode.version}`);
  for (const e of m.claudeCode?.extensions ?? []) parts.push(`${EDITOR_NAMES[e.editor] ?? e.editor} ${e.version}`);
  return parts.join(' · ') || '–';
}

export function NewModelNotice() {
  const { data, refresh } = usePolling<ClaudeReleasesResponse>('claude-releases', (signal) => api.claudeReleases(signal), { intervalMs: 60_000 });
  const [dismissed, setDismissed] = useState(readDismissed);
  const [busy, setBusy] = useState<'update' | 'loops' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [moved, setMoved] = useState<string | null>(null);

  const newest = data?.newModels[0];
  if (!data || !newest || !data.needs || dismissed === newest.id) return null;
  const needs = data.needs;

  // The models the newest Claude Code version added, together; older new ones show as well.
  const names = data.newModels.map((m) => m.name.replace(/^Claude /, ''));
  const rows = data.machines.map((m) => ({ m, r: claudeCodeReadiness(m, needs, data.request) }));
  const behind = rows.filter((x) => x.r.kind !== 'ready');
  const target = data.info?.latest && compareVersions(data.info.latest.version, needs) > 0 ? data.info.latest.version : needs;
  const asked = data.request && compareVersions(data.request.version, needs) >= 0;

  const dismiss = () => {
    setDismissed(newest.id);
    try {
      localStorage.setItem(DISMISSED_KEY, newest.id);
    } catch {
      // Private mode: hidden until the page reloads.
    }
  };

  const update = async () => {
    setBusy('update');
    setFailure(null);
    try {
      await api.updateClaudeCode(target);
      refresh();
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const moveLoops = async () => {
    setBusy('loops');
    setFailure(null);
    try {
      // One change per new model: each loop moves to the newer model of its own family.
      const byModel = new Map<string, string[]>();
      for (const l of data.pinnedLoops) byModel.set(l.newer, [...(byModel.get(l.newer) ?? []), l.id]);
      let restarting = 0;
      for (const [model, ids] of byModel) restarting += (await api.setAllLoops({ ids, model, restart: true })).restarting;
      setMoved(`${data.pinnedLoops.length} loop${data.pinnedLoops.length === 1 ? '' : 's'} moved${restarting ? `; ${restarting} restart${restarting === 1 ? 's' : ''} between runs to take it` : ''}.`);
      refresh();
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Alert variant="light" color="violet" radius="md" p="lg" mb="lg" icon={<IconSparkles size={32} />} styles={{ icon: { width: 40, height: 40 } }} aria-label="New Claude model">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <Stack gap={8} style={{ minWidth: 0, flex: 1 }}>
          <Title order={3}>New model{names.length > 1 ? 's' : ''}: {names.join(', ')}</Title>
          <Text size="sm">
            Claude Code {newest.claudeCode} added {names.length > 1 ? 'them' : 'it'} <RelativeTime iso={newest.at} span inherit />. A PC runs {names.length > 1 ? 'them' : 'it'} once its Claude Code is {needs} or later; sessions open before an update keep their old version until
            they restart.{' '}
            <Anchor href={CHANGELOG} target="_blank" rel="noreferrer" size="sm">
              What changed
            </Anchor>
          </Text>

          {rows.length > 0 && (
            <Table withRowBorders={false} verticalSpacing={4} horizontalSpacing="sm" fz="sm" style={{ width: 'auto' }}>
              <Table.Tbody>
                {rows.map(({ m, r }) => (
                  <Table.Tr key={m.machine}>
                    <Table.Td fw={500}>{machineLabel(m.machine, data.machineNames)}</Table.Td>
                    <Table.Td c="dimmed">{versions(m)}</Table.Td>
                    <Table.Td>
                      <StatusBadge r={r} needs={needs} />
                    </Table.Td>
                    <Table.Td c="dimmed">{m.models.length ? `Ran ${m.models.map(modelLabel).join(', ')}` : ''}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}

          <Group gap="xs" mt={4}>
            {behind.length > 0 && (
              <Tooltip label={`Each PC with self-updates on moves its Claude Code CLI and editor extensions to ${target} at its next heartbeat.`} multiline w={300}>
                <Button size="sm" leftSection={<IconDownload size={16} />} loading={busy === 'update'} onClick={update} variant={asked ? 'light' : 'filled'}>
                  {asked ? 'Ask again' : `Update Claude Code on ${behind.length === rows.length ? 'all PCs' : `${behind.length} PC${behind.length === 1 ? '' : 's'}`}`}
                </Button>
              </Tooltip>
            )}
            {data.pinnedLoops.length > 0 && (
              <Tooltip label={data.pinnedLoops.map((l) => `${l.name}: ${modelLabel(l.model)} → ${modelLabel(l.newer)}`).join(' · ')} multiline w={320}>
                <Button size="sm" variant="light" leftSection={<IconRepeat size={16} />} loading={busy === 'loops'} onClick={moveLoops}>
                  Move {data.pinnedLoops.length} pinned loop{data.pinnedLoops.length === 1 ? '' : 's'} to the new model
                </Button>
              </Tooltip>
            )}
            {behind.length === 0 && data.pinnedLoops.length === 0 && (
              <Text size="sm" c="teal">
                Every PC is ready. Loops on a family alias (opus, sonnet) or the default move to it as their sessions restart.
              </Text>
            )}
          </Group>
          {moved && (
            <Text size="sm" c="dimmed">
              {moved}
            </Text>
          )}
          {failure && (
            <Text size="sm" c="red">
              {failure}
            </Text>
          )}
          {data.info?.error && (
            <Text size="xs" c="dimmed">
              The last check of Claude Code's releases failed ({data.info.error}); it's tried again within the hour.
            </Text>
          )}
        </Stack>
        <CloseButton aria-label="Hide the new model notice" onClick={dismiss} />
      </Group>
    </Alert>
  );
}

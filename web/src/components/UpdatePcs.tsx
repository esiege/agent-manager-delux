// "Update all PCs": every PC with self-updates on installs the agentctl deployed now, at its next
// heartbeat (about a minute); Auto-update does that for every deploy. Lists each PC with where its agentctl stands, and since when.

import type { AgentctlStatusResponse } from '@agent-manager-delux/shared';
import { Anchor, Badge, Button, Checkbox, Collapse, CopyButton, Group, Stack, Text, Tooltip } from '@mantine/core';
import { IconCheck, IconCopy, IconRefresh } from '@tabler/icons-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { useAgo } from '../lib/time';
import { usePolling } from '../lib/usePolling';
import { RelativeTime } from './Time';

type Machine = AgentctlStatusResponse['machines'][number];

/** "3m ago" as plain text, for inside a tooltip. */
function Ago({ iso }: { iso: string }) {
  return <>{useAgo(iso)}</>;
}

/** A PC that hasn't sent a heartbeat for this long has no session open: it can't update until one opens. */
const QUIET_MS = 5 * 60_000;

interface Status {
  label: string;
  color: string;
  tip?: string;
  /** Why the update failed: clicking the status copies it. */
  error?: string;
  /** When it got to this status, where that's known. */
  at?: string;
}

function machineStatus(m: Machine, s: AgentctlStatusResponse): Status {
  const attempt = m.agentctl.update;
  if (m.upToDate) {
    return { label: 'Up to date', color: 'teal', at: m.agentctlSince ?? (attempt?.status === 'updated' && attempt.sha256 === s.latest ? attempt.at : undefined) };
  }
  const request = s.request && (s.request.sha256 === s.latest || s.request.auto) ? s.request : null;
  if (request && attempt?.requestedAt === request.requestedAt) {
    if (attempt.status === 'failed') {
      const error = attempt.error ?? 'No reason given';
      return { label: 'Update failed', color: 'red', tip: error, error, at: attempt.at };
    }
    if (attempt.status === 'updating') {
      return { label: 'Updating', color: 'blue', tip: 'It has the new agentctl and is restarting its reporting. That takes under a minute.', at: attempt.at };
    }
  }
  if (!m.agentctl.autoUpdate) {
    return { label: 'Self-updates off', color: 'gray', tip: 'Turned off on that PC (agentctl install --no-auto-update). Send its agent the update sentence instead.' };
  }
  if (request) {
    const quiet = Date.parse(s.now) - Date.parse(m.beatAt) > QUIET_MS;
    return {
      label: 'Waiting',
      color: 'blue',
      tip: quiet ? 'No session is open on that PC. It updates when one opens.' : 'It updates at its next heartbeat, within about a minute while a session is open.',
      at: request.requestedAt,
    };
  }
  return { label: 'Out of date', color: 'yellow' };
}

export function UpdatePcs() {
  const { data, error, refresh } = usePolling('agentctl', (signal) => api.agentctl(signal), { intervalMs: 15_000 });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  if (!data) {
    return error ? (
      <Text size="xs" c="red">
        Couldn&apos;t load the PCs: {error.message}
      </Text>
    ) : null;
  }

  const machines = data.machines;
  const current = machines.filter((m) => m.upToDate).length;
  // What the rest are doing, counted: "2 updating, 1 update failed". A PC waiting for its next
  // heartbeat is on its way, so it counts as updating.
  const others = new Map<string, number>();
  for (const m of machines) {
    if (m.upToDate) continue;
    const label = machineStatus(m, data).label;
    const what = label === 'Waiting' ? 'updating' : label.toLowerCase();
    others.set(what, (others.get(what) ?? 0) + 1);
  }
  const rest = [...others].map(([what, count]) => `${count} ${what}`).join(', ');
  const auto = Boolean(data.request?.auto);
  const requested = data.request && (data.request.sha256 === data.latest || auto) ? data.request : null;

  const press = async (setAuto?: boolean) => {
    setBusy(true);
    setFailure(null);
    try {
      await api.updateAllPcs(setAuto);
      refresh();
      if (setAuto !== false) setOpen(true);
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack gap={6} mt={8}>
      <Group gap="sm" wrap="wrap">
        <Tooltip
          label={data.latest ? 'Each PC installs the agentctl deployed now at its next heartbeat, then restarts its reporting.' : 'This build has no agentctl to offer.'}
          multiline
          maw={300}
        >
          <Button
            size="xs"
            leftSection={<IconRefresh size={14} />}
            onClick={() => press()}
            loading={busy}
            disabled={!data.latest || (machines.length > 0 && current === machines.length)}
          >
            Update all PCs
          </Button>
        </Tooltip>
        {machines.length > 0 && (
          <Anchor component="button" type="button" size="xs" onClick={() => setOpen((o) => !o)}>
            {current} of {machines.length} PC{machines.length === 1 ? '' : 's'} up to date
            {rest ? `, ${rest}` : ''}
          </Anchor>
        )}
      </Group>
      <Checkbox
        size="xs"
        label="Auto-update"
        description="Every PC moves to each new agentctl as soon as it's deployed, without pressing Update."
        checked={auto}
        disabled={busy || !data.latest}
        onChange={(e) => void press(e.currentTarget.checked)}
      />
      {failure && (
        <Text size="xs" c="red">
          {failure}
        </Text>
      )}
      {requested && !auto && (
        <Text size="xs" c="dimmed">
          Requested <RelativeTime iso={requested.requestedAt} c="dimmed" size="xs" /> by {requested.by}
        </Text>
      )}
      <Collapse in={open}>
        <Stack gap={4}>
          {machines.map((m) => {
            const st = machineStatus(m, data);
            return (
              <Group key={`${m.kind}:${m.machine}`} gap={6} wrap="nowrap" justify="space-between">
                <Text size="xs" truncate>
                  {m.machine}
                </Text>
                <Group gap={6} wrap="nowrap">
                  {st.at && (
                    <Text size="xs" c="dimmed">
                      <RelativeTime iso={st.at} c="dimmed" size="xs" />
                    </Text>
                  )}
                  <CopyButton value={st.error ? `${m.machine}: ${st.error}` : ''} timeout={2000}>
                    {({ copied, copy }) => (
                      <Tooltip
                        label={
                          <>
                            {st.tip && <div>{st.tip}</div>}
                            <div>
                              Last heard from <Ago iso={m.beatAt} />
                            </div>
                            {st.error && <div>{copied ? 'Copied' : 'Click to copy the error'}</div>}
                          </>
                        }
                        multiline
                        maw={300}
                      >
                        {st.error ? (
                          <Badge
                            component="button"
                            type="button"
                            onClick={copy}
                            aria-label={`Copy the error from ${m.machine}`}
                            color={copied ? 'teal' : st.color}
                            variant="light"
                            radius="sm"
                            tt="none"
                            size="sm"
                            style={{ cursor: 'pointer' }}
                            leftSection={copied ? <IconCheck size={11} /> : <IconCopy size={11} />}
                          >
                            {copied ? 'Copied' : st.label}
                          </Badge>
                        ) : (
                          <Badge color={st.color} variant="light" radius="sm" tt="none" size="sm">
                            {st.label}
                          </Badge>
                        )}
                      </Tooltip>
                    )}
                  </CopyButton>
                </Group>
              </Group>
            );
          })}
        </Stack>
      </Collapse>
    </Stack>
  );
}

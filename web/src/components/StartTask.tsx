// Start task, on a task's page: one of your PCs opens a new Claude Code session that does this task
// and nothing else, past the loops (shared/src/taskStart.ts). StartTaskButton asks for it;
// StartTaskStatus says where it got to.

import {
  isOpenStatus,
  describeLoopRunSettings,
  type AgentView,
  type StartCapped,
  type Task,
  type TaskStartMachine,
  type TaskStartsResponse,
} from '@agent-manager-delux/shared';
import { ActionIcon, Alert, Anchor, Button, Group, Loader, Menu, Modal, Text, Tooltip } from '@mantine/core';
import { IconChevronDown, IconPlayerPlay } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifyInfo, notifySuccess } from '../lib/notify';
import { usePolling, type Polled } from '../lib/usePolling';

/** While a PC is being asked, look often; else now and then, for PCs that come on. */
const GOING_MS = 5_000;
const QUIET_MS = 60_000;

/** The task's latest start and the PCs that can start it. */
export function useTaskStart(taskId: string | null): Polled<TaskStartsResponse | null> {
  const load = useCallback((signal: AbortSignal) => (taskId ? api.taskStarts(taskId, signal) : Promise.resolve(null)), [taskId]);
  const [going, setGoing] = useState(false);
  const poll = usePolling<TaskStartsResponse | null>(`task-start:${taskId ?? ''}`, load, { intervalMs: taskId ? (going ? GOING_MS : QUIET_MS) : null });
  const asked = poll.data?.start?.status === 'asked';
  useEffect(() => setGoing(asked), [asked]);
  return poll;
}

const at = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** The PC a start goes to unless you pick one: the latest on the project with an account under its cap, else the latest that can. */
const defaultMachine = (machines: readonly TaskStartMachine[]) => machines.find((m) => m.canStart && !m.capped) ?? machines.find((m) => m.canStart);

/** "Otter is on it now, and won't stop by itself." */
const onItNow = (sessions: readonly AgentView[]) =>
  `${sessions.map((s) => s.name).join(', ')} ${sessions.length === 1 ? "is on it now, and won't stop by itself" : "are on it now, and won't stop by themselves"}.`;

/** "Main account is at 85%, over the 80% limit you set." */
const overLimit = ({ room }: StartCapped) => (room ? `${room.name} is at ${Math.round(room.used)}%, over the ${room.cap}% limit you set.` : '');

export function StartTaskButton({
  task,
  starts,
  sessions,
  loop,
  onStarted,
}: {
  task: Task;
  starts: Polled<TaskStartsResponse | null>;
  /** The running loop it's assigned to, which takes it, so there's no button; undefined while that isn't known yet. */
  loop: string | null | undefined;
  /** The sessions on it now: starting another asks first. */
  sessions: readonly AgentView[];
  onStarted: (task: Task) => void;
}) {
  const [busy, setBusy] = useState(false);
  /** The PC picked, while the question before it starts is open. */
  const [asking, setAsking] = useState<string | null>(null);
  // Busy until the next look at its start is in, so the button never comes back for a moment.
  useEffect(() => setBusy(false), [starts.data]);
  if (!isOpenStatus(task.status)) return null;
  if (loop)
    return (
      <Text size="sm" c="dimmed">
        Assigned to {loop}, which is running
      </Text>
    );
  // Not until it's known whether it can be started, nor while a press is on its way.
  if (loop === undefined || (!starts.data && !starts.error)) return null;
  // Its PC is opening the session: StartTaskStatus says so.
  const going = starts.data?.start?.status === 'asked';
  if (going && !busy) return null;
  if (busy)
    return (
      <Group gap={6} role="status">
        <Loader size={14} />
        <Text size="sm" c="dimmed">
          Starting…
        </Text>
      </Group>
    );

  const machines = starts.data?.machines ?? [];
  const able = machines.filter((m) => m.canStart);
  const first = defaultMachine(machines);
  const why = !starts.data
    ? null
    : first
      ? null
      : (machines[0]?.why ?? `No PC has had a session of ${task.project} in the last 30 days: open one there first`);
  const disabled = !starts.data || !first;

  async function start(machine: string) {
    setAsking(null);
    setBusy(true);
    try {
      const res = await api.startTask({ id: task.id, machine });
      onStarted(res.task);
      notifySuccess(`${res.start.machine} opens a new session for ${task.key} within a minute or so`);
    } catch (e) {
      notifyError(e, "Couldn't start the task");
      setBusy(false);
    } finally {
      starts.refresh();
    }
  }
  const press = (m: TaskStartMachine) => (sessions.length ? setAsking(m.machine) : void start(m.machine));

  return (
    <>
      <Group gap={2} wrap="nowrap" style={{ flexShrink: 0 }}>
        <Tooltip
          multiline
          maw={320}
          label={
            why ??
            `Opens a new session${first ? ` on ${first.machine}` : ''} that works on this task only. No loop is involved.${first?.capped ? ` ${overLimit(first.capped)} It starts anyway.` : ''}`
          }
        >
          <Button
            leftSection={<IconPlayerPlay size={16} />}
            data-disabled={disabled || undefined}
            aria-disabled={disabled}
            onClick={() => (disabled ? why && notifyInfo(why, "Can't start it now") : press(first!))}
          >
            Start task
          </Button>
        </Tooltip>
        {able.length > 1 && (
          <Menu position="bottom-end">
            <Menu.Target>
              <ActionIcon size={36} aria-label="Pick the PC to start it on">
                <IconChevronDown size={16} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Label>Start it on</Menu.Label>
              {able.map((m) => (
                <Menu.Item key={m.machine} onClick={() => press(m)}>
                  {m.machine}
                  {m.capped ? ' (over your limit)' : ''}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        )}
      </Group>
      <Modal className="am-confirm" opened={asking !== null} onClose={() => setAsking(null)} title={`${task.key} is being worked on`} centered>
        <Text size="sm">{onItNow(sessions)} Start another session on it anyway?</Text>
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={() => setAsking(null)}>
            Cancel
          </Button>
          <Button onClick={() => void start(asking!)}>Start another</Button>
        </Group>
      </Modal>
    </>
  );
}

/** Where the start got to: waiting for the PC, open, or why it couldn't. */
export function StartTaskStatus({
  task,
  starts,
  sessions,
  onStarted,
}: {
  task: Task;
  starts: Polled<TaskStartsResponse | null>;
  sessions: readonly AgentView[];
  onStarted: (task: Task) => void;
}) {
  const [retrying, setRetrying] = useState(false);
  const s = starts.data?.start;
  if (!isOpenStatus(task.status)) return null;
  /** Starts it again on the PC that failed. */
  async function retry(m: TaskStartMachine) {
    setRetrying(true);
    try {
      onStarted((await api.startTask({ id: task.id, machine: m.machine })).task);
    } catch (e) {
      notifyError(e, "Couldn't start the task");
      starts.refresh();
    } finally {
      setRetrying(false);
    }
  }
  if (!s) return null;
  if (s.status === 'failed') {
    // Since then it moved on: old news.
    if ((task.ownSession && task.ownSession.at > s.askedAt) || (task.startedAt && s.at && task.startedAt > s.at)) return null;
    const pc = starts.data!.machines.find((m) => m.machine === s.machine);
    return (
      <Alert color="red" variant="light" p="sm" title={`${s.machine} couldn't start it`}>
        <Text size="sm">{s.reason}</Text>
        {pc?.canStart ? (
          <Anchor component="button" type="button" size="sm" fw={600} mt={4} disabled={retrying} onClick={() => void retry(pc)}>
            {retrying ? 'Trying again…' : 'Try again'}
          </Anchor>
        ) : (
          pc && (
            <Text size="sm" fw={600} mt={4}>
              You can't try again yet: {pc.why}.
            </Text>
          )
        )}
      </Alert>
    );
  }
  if (task.ownSession?.start !== s.id) return null;
  const runs = describeLoopRunSettings(s.runSettings);
  const capped = starts.data!.machines.find((m) => m.machine === s.machine)?.capped;
  return (
    <Alert
      color="blue"
      variant="light"
      p="sm"
      icon={s.status === 'asked' ? <Loader size={16} /> : <IconPlayerPlay size={16} />}
      title={s.status === 'asked' ? `Starting on ${s.machine}` : `In a session of its own on ${s.machine}`}
    >
      <Text size="sm">
        {s.status === 'asked'
          ? s.sentAt
            ? `${s.machine} is opening a Claude Code window in the project's folder.`
            : `Waiting for ${s.machine}'s next heartbeat, within a minute or so.`
          : sessions.length
            ? 'It shows under On it now.'
            : 'Its window is open there. It shows under On it now while it works.'}
        {runs ? ` It runs on ${runs}.` : ''} Loops leave this task alone; move it back to New to give it to them.
      </Text>
      {s.pastCap && (
        <Text size="xs" c="yellow" mt={4}>
          {capped ? overLimit(capped) : 'It runs over the limit you set.'} It runs anyway: the limit only holds back loops.
        </Text>
      )}
    </Alert>
  );
}

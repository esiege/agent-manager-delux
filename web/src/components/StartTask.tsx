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

/**
 * The panel for a PC at your limit. When only your own limit is in the way and the account has
 * tokens left, a link runs this one task past it, once you confirm.
 */
function CappedPanel({
  task,
  machine,
  capped,
  sessions,
  onStarted,
}: {
  task: Task;
  machine: string;
  capped: StartCapped;
  sessions: readonly AgentView[];
  onStarted: (task: Task) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const { room, until } = capped;
  if (!room) {
    return (
      <Alert color="red" variant="light" p="sm" title={`${machine} has no tokens left`}>
        <Text size="sm">
          Every account it can use has reached its real limit{until ? `, until ${at(until)}` : ''}. Wait for a reset, or sign another account in on the
          Subscriptions tab.
        </Text>
      </Alert>
    );
  }
  async function override() {
    setBusy(true);
    try {
      const res = await api.startTask({ id: task.id, machine, pastCap: true });
      setConfirming(false);
      onStarted(res.task);
      notifySuccess(`${res.start.machine} opens a new session for ${task.key} within a minute or so`);
    } catch (e) {
      notifyError(e, "Couldn't start the task");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Alert color="yellow" variant="light" p="sm" title={`Not started: ${machine} is at the limit you set`}>
      <Text size="sm">
        Your limit for {room.name} is set to {room.cap}%, and it's at {Math.round(room.used)}%. You still have tokens to run this task.{' '}
        <Anchor component="button" type="button" size="sm" fw={600} onClick={() => setConfirming(true)}>
          Override the limit for this task
        </Anchor>
      </Text>
      <Modal className="am-confirm" opened={confirming} onClose={() => setConfirming(false)} title={`Run ${task.key} past your limit?`} centered>
        <Text size="sm">
          It runs on {room.name}, which is at {Math.round(room.used)}%, and can use what's left of it. Your {room.cap}% limit stays as it is for loops.
          {sessions.length > 0 && ` ${onItNow(sessions)}`}
        </Text>
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button loading={busy} onClick={() => void override()}>
            Override and start
          </Button>
        </Group>
      </Modal>
    </Alert>
  );
}

export function StartTaskButton({
  task,
  starts,
  sessions,
  onStarted,
  onCapped,
}: {
  task: Task;
  starts: Polled<TaskStartsResponse | null>;
  /** The sessions on it now: starting another asks first. */
  sessions: readonly AgentView[];
  onStarted: (task: Task) => void;
  /** The PC is at your limit, so nothing was started: the panel says so, with the way past it. Null once one starts. */
  onCapped: (machine: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  /** The PC picked, while the question before it starts is open. */
  const [asking, setAsking] = useState<string | null>(null);
  if (!isOpenStatus(task.status)) return null;

  const machines = starts.data?.machines ?? [];
  const able = machines.filter((m) => m.canStart);
  const first = defaultMachine(machines);
  const going = starts.data?.start?.status === 'asked';
  const why = !starts.data
    ? null
    : going
      ? `${starts.data.start!.machine} is opening its session`
      : first
        ? null
        : (machines[0]?.why ?? `No PC has had a session of ${task.project} in the last 30 days: open one there first`);
  const disabled = !starts.data || going || !first;

  async function start(machine: string) {
    setAsking(null);
    onCapped(null);
    setBusy(true);
    try {
      const res = await api.startTask({ id: task.id, machine });
      onStarted(res.task);
      notifySuccess(`${res.start.machine} opens a new session for ${task.key} within a minute or so`);
    } catch (e) {
      notifyError(e, "Couldn't start the task");
    } finally {
      setBusy(false);
      starts.refresh();
    }
  }
  const press = (m: TaskStartMachine) => (m.capped ? onCapped(m.machine) : sessions.length ? setAsking(m.machine) : void start(m.machine));

  return (
    <>
      <Group gap={2} wrap="nowrap" style={{ flexShrink: 0 }}>
        <Tooltip
          multiline
          maw={320}
          label={why ?? `Opens a new session${first ? ` on ${first.machine}` : ''} that works on this task only. No loop is involved.`}
        >
          <Button
            leftSection={<IconPlayerPlay size={16} />}
            loading={busy}
            data-disabled={disabled || undefined}
            aria-disabled={disabled}
            onClick={() => (disabled ? why && notifyInfo(why, "Can't start it now") : press(first!))}
          >
            Start task
          </Button>
        </Tooltip>
        {able.length > 1 && !going && (
          <Menu position="bottom-end">
            <Menu.Target>
              <ActionIcon size={36} aria-label="Pick the PC to start it on" disabled={busy}>
                <IconChevronDown size={16} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Label>Start it on</Menu.Label>
              {able.map((m) => (
                <Menu.Item key={m.machine} onClick={() => press(m)}>
                  {m.machine}
                  {m.capped ? (m.capped.room ? ' (at your limit)' : ' (used up)') : ''}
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
  cappedOn,
  onStarted,
  onCapped,
}: {
  task: Task;
  starts: Polled<TaskStartsResponse | null>;
  sessions: readonly AgentView[];
  /** The PC you just pressed Start task for that is at your limit, if any. */
  cappedOn: string | null;
  onStarted: (task: Task) => void;
  onCapped: (machine: string | null) => void;
}) {
  const [retrying, setRetrying] = useState(false);
  const s = starts.data?.start;
  if (!isOpenStatus(task.status)) return null;
  const panel = (machine: string | null) => {
    const capped = starts.data?.machines.find((m) => m.machine === machine)?.capped;
    return machine && capped ? <CappedPanel task={task} machine={machine} capped={capped} sessions={sessions} onStarted={onStarted} /> : null;
  };
  /** Starts it again on the PC that failed; at your limit, the panel asks first. */
  async function retry(m: TaskStartMachine) {
    if (m.capped) return onCapped(m.machine);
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
  if (cappedOn && s?.status !== 'asked') {
    const shown = panel(cappedOn);
    if (shown) return shown;
  }
  if (!s) return null;
  if (s.status === 'failed') {
    // Since then it moved on: old news.
    if ((task.ownSession && task.ownSession.at > s.askedAt) || (task.startedAt && s.at && task.startedAt > s.at)) return null;
    // It failed on your limit (before the page checked that first): the same panel, with the way past it.
    const pc = starts.data!.machines.find((m) => m.machine === s.machine);
    const shown = s.reason?.startsWith('Every account') ? panel(s.machine) : null;
    if (shown) return shown;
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
        {runs ? ` It runs on ${runs}.` : ''}
        {s.pastCap ? ' You let it run past your limit.' : ''} Loops leave this task alone; move it back to New to give it to them.
      </Text>
    </Alert>
  );
}

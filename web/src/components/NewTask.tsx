// A new task, typed as text: the first line is its title, the rest its description. The Tasks tab
// opens it for the project shown; a loop's card opens it for that loop, which then owns the task.
// Its effort points are required: picked here, or said in the text ("Effort: 3").

import { Badge, Button, Chip, Group, Input, Modal, Paper, Select, Stack, Text, Textarea } from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';
import { TASK_LIMITS, TASK_POINTS, TASK_POINTS_ABOUT, TASK_PRIORITIES, TASK_PRIORITY_LABEL, type Task, type TaskPoints, type TaskPriority } from '@agent-manager-delux/shared';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { PRIORITY_COLOR, draftTask } from '../lib/tasks';

/** The loop a task is added for: `name` goes on the task as its owner, `label` is what the card shows. */
export interface NewTaskLoop {
  name: string;
  label: string;
}

export function NewTask({
  opened,
  onClose,
  project,
  projects,
  groups,
  loop,
  onAdded,
}: {
  opened: boolean;
  onClose: () => void;
  project: string | null;
  projects: string[];
  groups: string[];
  /** Added for this loop: it owns the task, and the project is the loop's. */
  loop?: NewTaskLoop;
  onAdded: (t: Task) => void;
}) {
  const [text, setText] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [picked, setPicked] = useState<TaskPoints | null>(null);
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (opened) {
      setText('');
      setPriority('normal');
      setPicked(null);
      setTried(false);
    }
  }, [opened]);
  // What the text gives, shown as it's typed: the person sees how it was read before adding it.
  const draft = useMemo(() => draftTask(text, { project, projects, groups }), [text, project, projects, groups]);
  // A loop's task stays in the loop's project, whatever project the text names.
  const target = loop ? project : (draft?.project ?? null);
  // Picked here, else what the text says.
  const points = picked ?? draft?.points ?? null;

  async function add() {
    if (!draft || !target || saving) return;
    if (!points) {
      setTried(true);
      return;
    }
    setSaving(true);
    try {
      const res = await api.saveTask({
        project: target,
        title: draft.title,
        create: true,
        ...(draft.key ? { key: draft.key } : {}),
        ...(draft.body ? { body: draft.body } : {}),
        ...(draft.group ? { group: draft.group } : {}),
        ...(draft.type ? { type: draft.type } : {}),
        ...(priority !== 'normal' ? { priority } : {}),
        points,
        ...(loop ? { loop: loop.name } : {}),
      });
      notifySuccess(loop ? `Added ${res.stored.key} for ${loop.label}: its next run finds it among its tasks` : `Added ${res.stored.key}`);
      onAdded(res.stored);
      onClose();
    } catch (e) {
      notifyError(e, "Couldn't add the task");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal opened={opened} onClose={onClose} title={loop ? `New task for ${loop.label}` : 'New task'} size="lg">
      <Stack gap="sm">
        <Textarea
          aria-label="The task"
          placeholder={'What needs doing? The first line is the title, the rest the description.\nSay "Kind: art", "Group: Sprint 24" or "Effort: 3" on a line of its own to set those.'}
          autosize
          minRows={5}
          maxRows={16}
          value={text}
          maxLength={TASK_LIMITS.bodyLength}
          onChange={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void add();
            }
          }}
          data-autofocus
        />
        {draft ? (
          <Paper withBorder radius="md" p="xs" className="am-task-draft" aria-live="polite">
            <Group gap={6} wrap="wrap">
              <Text size="xs" c="dimmed">
                Adds to {target ?? 'no project'} as {draft.key ?? 'the next T-number'}
                {loop ? `, owned by ${loop.label}` : ''}:
              </Text>
              {draft.type && (
                <Badge size="xs" variant="outline" color="gray" radius="sm">
                  {draft.type}
                </Badge>
              )}
              {draft.group && (
                <Badge size="xs" variant="default" radius="sm">
                  {draft.group}
                </Badge>
              )}
              {points && (
                <Badge size="xs" variant="light" color="grape" radius="sm">
                  {points} pt{points === 1 ? '' : 's'}
                </Badge>
              )}
              {PRIORITY_COLOR[priority] && (
                <Badge size="xs" variant="light" color={PRIORITY_COLOR[priority]!} radius="sm">
                  {TASK_PRIORITY_LABEL[priority]}
                </Badge>
              )}
            </Group>
            <Text size="sm" fw={600} mt={4}>
              {draft.title}
            </Text>
            {draft.body && (
              <Text size="xs" c="dimmed" lineClamp={3} style={{ whiteSpace: 'pre-wrap' }}>
                {draft.body}
              </Text>
            )}
          </Paper>
        ) : (
          <Text size="xs" c="dimmed">
            {loop
              ? `Ctrl+Enter adds it to ${project ?? 'the project'}'s tasks, owned by ${loop.label}: its runs see it among the tasks it owns.`
              : 'Ctrl+Enter adds it. Agents pick it up with agentctl tasks list.'}
          </Text>
        )}
        <Input.Wrapper
          label="Effort"
          withAsterisk
          description="How much work it is, next to other tasks. Metrics count these points."
          error={tried && !points ? 'Pick its effort to add it' : undefined}
        >
          <Chip.Group multiple={false} value={points ? String(points) : null} onChange={(v) => setPicked(v ? (Number(v) as TaskPoints) : null)}>
            <Group gap={6} mt={6}>
              {TASK_POINTS.map((p) => (
                <Chip key={p} value={String(p)} size="sm" variant="outline" title={TASK_POINTS_ABOUT[p]}>
                  {p}
                </Chip>
              ))}
            </Group>
          </Chip.Group>
          <Text size="xs" c="dimmed" mt={6} mih={18}>
            {points ? `${points}: ${TASK_POINTS_ABOUT[points]}` : '1 tiny · 2 small · 3 medium · 5 large · 8 very large · 13 too big: split it'}
          </Text>
        </Input.Wrapper>
        <Group justify="space-between" align="flex-end" wrap="nowrap" gap="md">
          <Select
            label="Priority"
            data={TASK_PRIORITIES.map((p) => ({ value: p, label: TASK_PRIORITY_LABEL[p] }))}
            value={priority}
            onChange={(v) => setPriority((v as TaskPriority | null) ?? 'normal')}
            allowDeselect={false}
            w={150}
          />
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => void add()} loading={saving} disabled={!draft || !target || (tried && !points)}>
              Add task
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}

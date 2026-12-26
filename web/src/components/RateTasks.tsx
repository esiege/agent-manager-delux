// Rating finished tasks (good, okay, poor), so Metrics can compare how well each model and effort
// did. What a task ran at isn't shown while rating it: knowing would color the rating.

import { TASK_RATINGS, TASK_RATING_LABEL, type TaskRating, type TaskSummary } from '@agent-manager-delux/shared';
import { Anchor, Button, Group, Modal, Stack, Text } from '@mantine/core';
import { IconStar } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';
import { taskPath } from '../lib/tasks';
import { RelativeTime } from './Time';

export const RATING_COLOR: Record<TaskRating, string> = { good: 'teal', okay: 'yellow', poor: 'red' };

/** The three choices; the one given is filled, and picking it again takes it back. */
export function RatingButtons({ value, disabled, size = 'xs', onRate }: { value: TaskRating | null; disabled?: boolean; size?: 'xs' | 'sm'; onRate: (rating: TaskRating | null) => void }) {
  return (
    <Button.Group aria-label="How well it was done">
      {TASK_RATINGS.map((r) => (
        <Button key={r} size={size} fullWidth variant={value === r ? 'filled' : 'default'} color={RATING_COLOR[r]} aria-pressed={value === r} disabled={disabled} onClick={() => onRate(value === r ? null : r)}>
          {TASK_RATING_LABEL[r]}
        </Button>
      ))}
    </Button.Group>
  );
}

/** "Rate tasks (12)": goes through finished tasks with no rating yet, one at a time. */
export function RateTasksButton({ tasks, onRated }: { tasks: readonly TaskSummary[]; onRated: () => void }) {
  /** The tasks as they were when it was opened, so a reload meanwhile doesn't shuffle them. */
  const [queue, setQueue] = useState<TaskSummary[] | null>(null);
  const [at, setAt] = useState(0);
  const [rated, setRated] = useState(0);
  const [saving, setSaving] = useState(false);
  const task = queue?.[at];

  const close = () => {
    setQueue(null);
    if (rated) onRated();
  };
  const rate = async (rating: TaskRating | null) => {
    if (!task || !rating) return;
    setSaving(true);
    try {
      await api.rateTask(task.id, rating);
      setRated((v) => v + 1);
      setAt((v) => v + 1);
    } catch (e) {
      notifyError(e, "Couldn't save the rating");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Button
        size="xs"
        variant="light"
        leftSection={<IconStar size={14} />}
        disabled={!tasks.length}
        onClick={() => {
          setAt(0);
          setRated(0);
          setQueue([...tasks]);
        }}
      >
        {tasks.length ? `Rate tasks (${tasks.length.toLocaleString()})` : 'All rated'}
      </Button>
      <Modal opened={queue !== null} onClose={close} centered title={<Text fw={600}>How well was it done?</Text>}>
        {task ? (
          <Stack gap="md">
            <div>
              <Text size="xs" c="dimmed">
                {at + 1} of {queue!.length} · {task.project}
                {task.loop ? ` · ${task.loop}` : ''}
                {task.doneAt && (
                  <>
                    {' '}
                    · done <RelativeTime iso={task.doneAt} inherit />
                  </>
                )}
              </Text>
              <Text fw={500} mt={4}>
                {task.title}
              </Text>
              {task.note && (
                <Text size="sm" c="dimmed" mt={4} lineClamp={6}>
                  {task.note}
                </Text>
              )}
              <Anchor component={Link} to={taskPath(task.project, task.key)} target="_blank" size="sm">
                Open {task.key} in a new tab
              </Anchor>
            </div>
            <RatingButtons value={null} size="sm" disabled={saving} onRate={(r) => void rate(r)} />
            <Group justify="space-between">
              <Text size="xs" c="dimmed">
                What it ran at stays hidden, so it can't sway you.
              </Text>
              <Button size="xs" variant="subtle" color="gray" disabled={saving} onClick={() => setAt((v) => v + 1)}>
                Skip
              </Button>
            </Group>
          </Stack>
        ) : (
          <Stack gap="md">
            <Text size="sm">That's all of them. You rated {rated}.</Text>
            <Group justify="flex-end">
              <Button size="xs" onClick={close}>
                Done
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </>
  );
}

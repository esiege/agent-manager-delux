// Rate finished work, on the Efficiency subtab: one finished task at a time, scored 0 to 5. The
// model and effort it ran at aren't shown, so the score is of the work and not of the model.

import { TASK_RATING_ABOUT, type TaskSummary } from '@agent-manager-delux/shared';
import { Anchor, Badge, Button, Group, Image, Loader, SimpleGrid, Stack, Text, Tooltip } from '@mantine/core';
import { IconStarFilled } from '@tabler/icons-react';
import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import { api, taskMediaUrl } from '../lib/api';
import { notifyError } from '../lib/notify';
import { taskPath } from '../lib/tasks';
import { usePolling } from '../lib/usePolling';
import { Panel } from './TokenUsageParts';

const BODY_SHOWN = 700;

function Work({ task }: { task: TaskSummary }) {
  const load = useCallback((signal: AbortSignal) => api.task(task.id, signal), [task.id]);
  const { data, error } = usePolling(`task:rate:${task.id}`, load, { intervalMs: null });
  if (!data) {
    return error ? (
      <Text size="sm" c="dimmed">
        Its description didn't load: open the task to see it.
      </Text>
    ) : (
      <Loader size="xs" />
    );
  }
  const body = data.task.body?.trim() ?? '';
  const pictures = (data.task.media ?? []).filter((m) => m.contentType.startsWith('image/'));
  const commits = (data.commits ?? []).slice(0, 5);
  return (
    <Stack gap="xs">
      {body && (
        <div>
          <Text size="xs" c="dimmed">
            What was asked
          </Text>
          <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {body.length > BODY_SHOWN ? `${body.slice(0, BODY_SHOWN)}…` : body}
          </Text>
        </div>
      )}
      {(data.task.note || commits.length > 0) && (
        <div>
          <Text size="xs" c="dimmed">
            What was done
          </Text>
          {data.task.note && (
            <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {data.task.note}
            </Text>
          )}
          {commits.map((c) => (
            <Text key={c.sha} size="sm">
              {c.subject}
            </Text>
          ))}
        </div>
      )}
      {pictures.length > 0 && (
        <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
          {pictures.map((m) => (
            <Image key={m.id} src={taskMediaUrl(data.task.project, data.task.key, m.id)} alt={m.name ?? "Attached picture"} radius="sm" h={120} fit="contain" />
          ))}
        </SimpleGrid>
      )}
    </Stack>
  );
}

export function RateWork({ queue, tasks, onRated }: { queue: readonly string[]; tasks: ReadonlyMap<string, TaskSummary>; onRated: () => void }) {
  // Rated or put off since the page opened: the list itself catches up when the tasks load again.
  const [passed, setPassed] = useState<ReadonlySet<string>>(() => new Set());
  const [held, setHeld] = useState<string | null>(null);
  const [last, setLast] = useState<{ id: string; key: string; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // One whose rating was just taken back: the list has it again only once the tasks load.
  const [undone, setUndone] = useState<string | null>(null);
  const listed = undone && !queue.includes(undone) ? [undone, ...queue] : queue;
  const left = listed.filter((id) => !passed.has(id) && tasks.has(id));
  // The one on screen stays there when the list loads again.
  const current = held && left.includes(held) ? held : (left[0] ?? null);
  if (current !== held) setHeld(current);
  const task = current ? tasks.get(current)! : null;

  const pass = (id: string) => setPassed((was) => new Set(was).add(id));
  const rate = async (t: TaskSummary, result: number | 'cant-tell') => {
    setBusy(String(result));
    try {
      await api.rateTask({ id: t.id, result });
      setLast({ id: t.id, key: t.key, text: result === 'cant-tell' ? "can't tell" : `${result} of 5` });
      pass(t.id);
      onRated();
    } catch (err) {
      notifyError(err, "Couldn't save the rating");
    } finally {
      setBusy(null);
    }
  };
  const undo = async () => {
    if (!last) return;
    setBusy('undo');
    try {
      await api.rateTask({ id: last.id, result: null });
      setPassed((was) => new Set([...was].filter((id) => id !== last.id)));
      setUndone(last.id);
      setHeld(last.id);
      setLast(null);
      onRated();
    } catch (err) {
      notifyError(err, "Couldn't take the rating back");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel
      title="Rate finished work"
      description="How did it come out? The model isn't shown, so you score the work and not the model. Tasks come in like sizes from each model: some that used the most tokens, some at random."
      side={
        <Text size="xs" c="dimmed">
          {left.length ? `${left.length} to rate, as many as you like` : ''}
        </Text>
      }
    >
      <Stack gap="sm">
        {task ? (
          <>
            <Group gap="xs">
              <Anchor component={Link} to={taskPath(task.project, task.key)} fw={600} size="sm">
                {task.key}: {task.title}
              </Anchor>
              <Badge size="sm" variant="default" tt="none">
                {task.project}
              </Badge>
            </Group>
            <Work key={task.id} task={task} />
            <Group gap={6} role="group" aria-label={`Rate ${task.key}`}>
              {TASK_RATING_ABOUT.map((about, score) => (
                <Tooltip key={score} label={about}>
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconStarFilled size={12} />}
                    loading={busy === String(score)}
                    disabled={busy !== null}
                    onClick={() => void rate(task, score)}
                    aria-label={`${score} of 5: ${about}`}
                  >
                    {score}
                  </Button>
                </Tooltip>
              ))}
              <Button size="xs" variant="subtle" loading={busy === 'cant-tell'} disabled={busy !== null} onClick={() => void rate(task, 'cant-tell')}>
                Can't tell
              </Button>
              <Button size="xs" variant="subtle" color="gray" disabled={busy !== null} onClick={() => pass(task.id)}>
                Later
              </Button>
            </Group>
            <Text size="xs" c="dimmed">
              0 is "{TASK_RATING_ABOUT[0]}", 5 is "{TASK_RATING_ABOUT[5]}".
            </Text>
          </>
        ) : (
          <Text size="sm" c="dimmed">
            Nothing to rate in this period.
          </Text>
        )}
        {last && (
          <Group gap="xs">
            <Text size="xs" c="dimmed">
              {last.key} rated: {last.text}.
            </Text>
            <Button size="compact-xs" variant="subtle" loading={busy === 'undo'} disabled={busy !== null} onClick={() => void undo()}>
              Undo
            </Button>
          </Group>
        )}
      </Stack>
    </Panel>
  );
}

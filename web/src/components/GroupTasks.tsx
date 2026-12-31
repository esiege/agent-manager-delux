// "Find tasks to group": a one-time run over a project's open tasks, like a review with a single
// question. A fresh, read-only session reads the tasks and the code they'd change, and answers with
// groups worth doing together, by the code they share or by their subject. They land among the
// project's reviews (TaskProjectReview), each with a button that links its tasks: a loop that starts
// on one then takes the others along, in one build.

import type { TaskProjectResponse } from '@agent-manager-delux/shared';
import { Anchor, Button, Stack, Text, type MantineSpacing } from '@mantine/core';
import { IconSparkles } from '@tabler/icons-react';
import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';

const POLL_MS = 60_000;

export function GroupTasksButton({ project, mt }: { project: string; mt?: MantineSpacing }) {
  const load = useCallback((signal: AbortSignal) => api.taskProject(project, true, signal), [project]);
  const { data, refresh } = usePolling<TaskProjectResponse>(`tasks:project:${project.toLowerCase()}`, load, { intervalMs: POLL_MS });
  const [asking, setAsking] = useState(false);
  const reviews = data?.project.reviews ?? [];
  const running = reviews.some((r) => !r.answeredAt && !r.failed);
  const undecided = reviews.reduce((n, r) => n + (r.undecided ?? 0), 0);

  async function ask() {
    setAsking(true);
    try {
      const res = await api.askTaskReview({
        project,
        questions: ['related'],
        extra: 'This run is only to find tasks to group: give relate suggestions, the most worthwhile first, and keep every other part short or empty.',
      });
      notifySuccess(res.delivery);
      refresh();
    } catch (e) {
      notifyError(e, "Couldn't start it");
    } finally {
      setAsking(false);
    }
  }

  return (
    <Stack gap={4} mt={mt} align="flex-start">
      <Button size="xs" variant="default" leftSection={<IconSparkles size={14} />} loading={asking} disabled={!data || running} onClick={() => void ask()}>
        {running ? 'Looking through the tasks…' : 'Find tasks to group'}
      </Button>
      <Text size="xs" c="dimmed">
        {running ? 'A review of these tasks is under way. ' : <>Claude reads {project}&apos;s open tasks and code once, and suggests which to do together. </>}
        <Anchor component={Link} to={`/tasks?${new URLSearchParams({ project, reviews: '1' })}`} size="xs">
          {undecided ? `See its suggestions (${undecided})` : 'See the reviews'}
        </Anchor>
      </Text>
    </Stack>
  );
}

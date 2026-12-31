// The feedback that has to do with a task, on its page: requests waiting on you first, then the
// newest. Each links to its card on the Feedback tab, and shows your answer and how it's related.

import { feedbackStatusLabel, type TaskFeedback, type TaskFeedbackWhy } from '@agent-manager-delux/shared';
import { Anchor, Badge, Box, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { IconMessageQuestion } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useBlocked } from '../hooks/useBlocked';
import { feedbackMediaUrl } from '../lib/api';
import { BLOCKED_LABEL, blockedFeedback } from '../lib/blocked';
import { AnswerSummary } from './FeedbackCard';
import { feedbackStatusColor } from './FeedbackProgress';
import { RelativeTime } from './Time';

/** Rows shown before "Show all". */
const FIRST_ROWS = 5;

const WHY: Record<TaskFeedbackWhy, string> = {
  waiting: 'the task waits on this answer',
  filed: 'filed as this task',
  cited: "cited in the task's description",
  named: 'names this task',
};

/** A held task's request only holds it while it's open. */
const whyText = ({ feedback, why }: TaskFeedback) => (why === 'waiting' && feedback.status !== 'open' ? 'the task waited on this answer' : WHY[why]);

export function TaskFeedbackPanel({ items }: { items: readonly TaskFeedback[] }) {
  const [all, setAll] = useState(false);
  const blockedNow = useBlocked();
  const open = items.filter((i) => i.feedback.status === 'open');
  const sorted = [...open, ...items.filter((i) => i.feedback.status !== 'open')];
  const rows = all ? sorted : sorted.slice(0, FIRST_ROWS);
  return (
    <Paper withBorder radius="md" p="md">
      <Group gap={6} mb="xs" wrap="nowrap">
        <IconMessageQuestion size={16} aria-hidden />
        <Title order={2} size="h6">
          Feedback
        </Title>
        <Text size="xs" c="dimmed">
          {items.length}
          {open.length > 0 && ` · ${open.length} waiting on you`}
        </Text>
      </Group>
      <Stack gap="md">
        {rows.map((item) => {
          const f = item.feedback;
          const stopped = blockedFeedback(f, blockedNow) !== null;
          return (
            <Group key={f.id} gap={8} wrap="nowrap" align="flex-start">
              <Badge size="xs" variant="light" color={stopped ? 'orange' : feedbackStatusColor(f)} tt="none" mt={3} style={{ flexShrink: 0 }}>
                {stopped ? BLOCKED_LABEL : feedbackStatusLabel(f)}
              </Badge>
              <Box style={{ minWidth: 0, flex: 1 }}>
                <Anchor component={Link} to={`/feedback?id=${encodeURIComponent(f.id)}`} size="sm" style={{ overflowWrap: 'anywhere' }}>
                  {f.title}
                </Anchor>
                <Text size="xs" c="dimmed" mb={4}>
                  {f.release ? 'Playtest note' : f.artifact ? 'Comment on an artifact' : `Asked by ${f.agentName}`} <RelativeTime iso={f.createdAt} inherit /> · {whyText(item)}
                </Text>
                {f.status !== 'open' && <AnswerSummary feedback={f} lines={3} mediaUrl={(mediaId) => feedbackMediaUrl(f.id, mediaId)} />}
              </Box>
            </Group>
          );
        })}
      </Stack>
      {sorted.length > FIRST_ROWS && !all && (
        <Anchor component="button" type="button" size="xs" mt="sm" onClick={() => setAll(true)}>
          Show all {sorted.length}
        </Anchor>
      )}
    </Paper>
  );
}

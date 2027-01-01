// Where a feedback request has got to after you answered: a small panel per step (sent, agent
// viewed, planning, implementing, closed), then the step expected next, dashed. Steps that arrive
// while the page is open slide in, so you notice when the agent picks your answer up.

import { FEEDBACK_CHAT_LABEL, FEEDBACK_STATUS_LABEL, TASK_STATUS_LABEL, feedbackStatusLabel, type Feedback, type FeedbackRelease, type FeedbackStatus, type FeedbackStep, type TaskSummary } from '@agent-manager-delux/shared';
import { Badge, Group, Text, Tooltip } from '@mantine/core';
import { IconFilePlus, IconLink, IconTag } from '@tabler/icons-react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { taskPath } from '../lib/tasks';
import { formatAbsolute } from '../lib/time';
import { RelativeTime } from './Time';

/** Badge colors for each status, as Mantine colors. */
export const FEEDBACK_STATUS_COLOR: Record<FeedbackStatus, string> = {
  open: 'orange',
  sent: 'blue',
  dismissed: 'gray',
  viewed: 'blue',
  planning: 'violet',
  implementing: 'violet',
  filed: 'blue',
  closed: 'teal',
  followup: 'violet',
  skipped: 'gray',
};

/** A request's badge color: its status's, and cyan for a filed one whose tasks were all there before it ("Task already exists"). */
export function feedbackStatusColor(f: Pick<Feedback, 'status' | 'tasks' | 'chat'>): string {
  return feedbackStatusLabel(f) === FEEDBACK_STATUS_LABEL[f.status] ? FEEDBACK_STATUS_COLOR[f.status] : 'cyan';
}

/** The step's panel color: the ones styles.css has a tone for. Blue is the default. */
function tone(status: FeedbackStatus): string | undefined {
  const color = FEEDBACK_STATUS_COLOR[status];
  return color === 'blue' ? undefined : color;
}

/** What usually comes after each status, for the dashed panel. Done requests have none. */
const NEXT: Partial<Record<FeedbackStatus, FeedbackStatus>> = {
  sent: 'viewed',
  dismissed: 'viewed',
  viewed: 'planning',
  planning: 'implementing',
  implementing: 'closed',
};

const stepKey = (s: FeedbackStep) => `${s.status}@${s.at}`;

/** How a task a request was filed as is found among task summaries: its project and key, any case. */
export const taskLinkKey = (project: string, key: string) => `${project.trim().toLowerCase()}
${key.trim().toLowerCase()}`;

/**
 * The tasks a request was filed as, each a link to it on the Tasks tab, with where the task is now
 * when `tasks` has it (the Releases tab reads them), so a note on an old release shows its progress.
 * A task that was there before the request has a link icon and says so; one made from it, a new-file
 * icon. A playtest note has one from the moment it's sent: the task the manager made for it.
 */
export function FeedbackTaskLinks({ feedback, tasks }: { feedback: Feedback; tasks?: ReadonlyMap<string, TaskSummary> }) {
  const links = feedback.tasks ?? [];
  if (links.length === 0) return null;
  return (
    <Group gap={4} wrap="wrap" aria-label="Its tasks">
      {links.map((l) => {
        const task = tasks?.get(taskLinkKey(l.project, l.key));
        const status = task ? TASK_STATUS_LABEL[task.status] : null;
        const color = task?.status === 'done' ? 'teal' : task?.status === 'dropped' ? 'gray' : 'blue';
        return (
          <Tooltip
            key={taskLinkKey(l.project, l.key)}
            label={`${l.existing ? 'Already a task before this: ' : l.made ? 'Made for this note when it was sent: ' : ''}${l.key}: ${task?.title ?? l.title} (${l.project}${status ? `, ${status}` : ''})`}
            multiline
            maw={360}
            openDelay={300}
          >
            <Badge
              component={Link}
              to={taskPath(l.project, l.key)}
              size="xs"
              variant="outline"
              color={color}
              tt="none"
              leftSection={l.existing ? <IconLink size={11} aria-hidden /> : <IconFilePlus size={11} aria-hidden />}
              style={{ cursor: 'pointer' }}
            >
              {l.key}
              {status ? ` · ${status}` : ''}
            </Badge>
          </Tooltip>
        );
      })}
    </Group>
  );
}

/** `blockedSince`: its session is stopped on a prompt since then, so nothing goes on until you answer that. */
export function FeedbackProgress({ feedback, blockedSince = null }: { feedback: Feedback; blockedSince?: string | null }) {
  // The steps there on first render are old news; anything later is new and animates.
  const seen = useRef<Set<string> | null>(null);
  const steps = feedback.history.filter((s) => s.status !== 'open');
  if (seen.current === null) seen.current = new Set(steps.map(stepKey));
  const next = NEXT[feedback.status];
  // Remember them after they've been shown once, so the animation runs once.
  useEffect(() => {
    for (const s of steps) seen.current!.add(stepKey(s));
  });

  return (
    <>
    <div className="am-feedback-steps" role="list" aria-label="Progress">
      {steps.map((s, i) => {
        const key = stepKey(s);
        const isNew = !seen.current!.has(key);
        return (
          <div key={key} className="am-feedback-step" role="listitem" data-tone={tone(s.status)} data-new={isNew || undefined}>
            <Tooltip label={`${formatAbsolute(s.at)} · ${s.by}`}>
              <Text size="xs" fw={600} c="inherit">
                {s.status === 'closed' && i === steps.length - 1 && feedback.chat?.moved ? FEEDBACK_CHAT_LABEL : FEEDBACK_STATUS_LABEL[s.status]}
              </Text>
            </Tooltip>
            <RelativeTime iso={s.at} size="xs" c="inherit" style={{ opacity: 0.8 }} />
            {s.note && (
              <Text size="xs" c="inherit" lineClamp={3} style={{ overflowWrap: 'anywhere' }} title={s.note}>
                {s.note}
              </Text>
            )}
          </div>
        );
      })}
      {blockedSince && (
        <div className="am-feedback-step" role="listitem" data-tone="orange">
          <Text size="xs" fw={600} c="inherit">
            Stopped, waiting on you
          </Text>
          <RelativeTime iso={blockedSince} size="xs" c="inherit" style={{ opacity: 0.8 }} />
        </div>
      )}
      {next && (
        <div className="am-feedback-step" role="listitem" data-next aria-label={`Next: ${FEEDBACK_STATUS_LABEL[next]}`}>
          <Text size="xs" fw={500} c="inherit">
            {FEEDBACK_STATUS_LABEL[next]}
          </Text>
          <Text size="xs" c="inherit">
            next
          </Text>
        </div>
      )}
    </div>
    <FeedbackTaskLinks feedback={feedback} />
    </>
  );
}

/**
 * Whether a request's change is in a release: its version, a link to it on the Releases tab, or
 * "Not released yet" for a done one whose game has releases but none with it. Nothing when unknown.
 */
export function FeedbackReleaseTag({ release, size = 'xs' }: { release: FeedbackRelease | null | undefined; size?: 'xs' | 'sm' }) {
  if (release === undefined) return null;
  if (release === null) {
    return (
      <Tooltip label="Done, and not in a release yet: it goes out with the next one">
        <Badge size={size} variant="outline" color="gray" tt="none" leftSection={<IconTag size={10} />} style={{ flexShrink: 0 }}>
          Not released yet
        </Badge>
      </Tooltip>
    );
  }
  const what = release.product ? `${release.product} ${release.version}` : release.version;
  return (
    <Tooltip label={`In release ${what}, out ${formatAbsolute(release.releasedAt)}`}>
      <Badge
        component={Link}
        to={`/releases?id=${encodeURIComponent(release.id)}`}
        size={size}
        variant="light"
        color="grape"
        tt="none"
        leftSection={<IconTag size={10} />}
        style={{ flexShrink: 0, cursor: 'pointer' }}
        aria-label={`In release ${what}`}
      >
        {what}
      </Badge>
    </Tooltip>
  );
}

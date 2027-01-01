// A project's comments and reviews on the Tasks tab: each project works like a loop.
//   Comments: what the person writes to the project's agents; a running session of the project gets
//   it at once (else the next one that starts a story), and its answer shows under it.
//   Reviews: what the manager's numbers show about the tasks, with no one asked; then a fresh,
//   read-only session in the project's folder answers questions about direction, delays and recent
//   work; its suggestions are asked of the project's agent (a comment) or skipped, one by one.

import {
  TASK_DAYS_TO_COMPARE,
  TASK_REVIEW_QUESTIONS,
  shortSpan,
  taskFindings,
  taskReviewMetrics,
  withoutMoney,
  withoutMoneyDeep,
  type LoopsResponse,
  type TaskProject,
  type TaskProjectComment,
  type TaskReview,
  type TaskReviewMetrics,
  type TaskReviewQuestionId,
  type TaskReviewSuggestion,
  type TaskSummary,
} from '@agent-manager-delux/shared';
import { Accordion, Alert, Anchor, Badge, Box, Button, Checkbox, Code, Group, Loader, Modal, Paper, ScrollArea, SimpleGrid, Stack, Tabs, Text, Textarea, ThemeIcon, Tooltip, UnstyledButton } from '@mantine/core';
import { IconAlertTriangle, IconBug, IconBulb, IconCircleCheck, IconMessages } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';
import { Findings, Part, Refs, Tile } from './LoopReview';
import { AgentAnswer, LiveReply, liveMessages } from './LiveReply';
import { RelativeTime } from './Time';
import { AnswerLine, EffectTable, UndoesBadge, filedNotDone, suggestionDoneAt } from './SuggestionOutcome';
import { useDraft } from '../lib/useDraft';

const POLL_MS = 30_000;
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const EFFORT_LABEL = { small: 'Small', medium: 'Medium', large: 'Large' } as const;
const KIND_LABEL = { task: 'Tasks', priority: 'Priority', loop: 'Loop', process: 'Process', relate: 'Related tasks', other: 'Other' } as const;
const PICKED_KEY = 'am-task-review-questions';

function savedQuestions(): string[] {
  const known = TASK_REVIEW_QUESTIONS.map((q) => q.id as string);
  try {
    const raw = JSON.parse(localStorage.getItem(PICKED_KEY) ?? 'null') as unknown;
    if (Array.isArray(raw)) return raw.filter((id): id is string => typeof id === 'string' && known.includes(id));
  } catch {
    // Unreadable: start from all of them.
  }
  return known;
}

const reviewOpen = (r: TaskReview) => !r.answeredAt && !r.failed;
const stamp = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The button by the view toggle, for the project the board shows, and the modal it opens. */
export function ProjectReviewButton({ project, tasks, startOpen = false, onClosed, onOpenTask }: { project: string; tasks: TaskSummary[]; /** Open on its reviews: a link to them. */ startOpen?: boolean; onClosed?: () => void; onOpenTask: (key: string) => void }) {
  const [opened, setOpened] = useState(startOpen);
  const poll = usePolling(`tasks:project:${project.toLowerCase()}`, (signal) => api.taskProject(project, true, signal), { intervalMs: POLL_MS });
  const brief = poll.data?.project ?? null;
  const waiting = (brief?.reviews ?? []).some(reviewOpen);
  const undecided = (brief?.reviews ?? []).reduce((n, r) => n + (r.undecided ?? 0), 0);
  const unanswered = (brief?.comments ?? []).filter((c) => !c.byAgent && !c.reply).length;
  const hint = waiting
    ? 'A review of these tasks is under way'
    : undecided
      ? `${plural(undecided, 'suggestion')} from a review to do or skip`
      : unanswered
        ? `${plural(unanswered, 'comment')} not answered yet`
        : `Write to ${project}'s agents, or have its tasks reviewed: direction, delays, recent work`;
  return (
    <>
      <Tooltip label={hint} multiline maw={260}>
        <Button
          variant={waiting ? 'light' : 'default'}
          leftSection={waiting ? <Loader size={12} /> : <IconMessages size={16} />}
          rightSection={
            undecided > 0 && !waiting ? (
              <Badge size="xs" circle color="orange">
                {undecided}
              </Badge>
            ) : undefined
          }
          onClick={() => setOpened(true)}
          className={waiting ? 'am-review-waiting' : undefined}
        >
          Comments and reviews
        </Button>
      </Tooltip>
      <Modal opened={opened} 
        onClose={() => {
          setOpened(false);
          onClosed?.();
        }}
        title={`${project}: comments and reviews`}
        size="min(1280px, 94vw)" scrollAreaComponent={ScrollArea.Autosize}>
        {opened && brief && (
          <ProjectPanel
            project={project}
            tasks={tasks}
            brief={brief}
            startOn={startOpen ? 'review' : 'comments'}
            onChanged={poll.refresh}
            onOpenTask={(key) => {
              setOpened(false);
              onOpenTask(key);
            }}
          />
        )}
        {opened && !brief && (poll.error ? <Text c="red">Couldn't load them: {poll.error.message}</Text> : <Loader size="sm" />)}
      </Modal>
    </>
  );
}

function ProjectPanel({ project, tasks, brief, startOn, onChanged, onOpenTask }: { project: string; tasks: TaskSummary[]; brief: TaskProject; startOn: 'comments' | 'review'; onChanged: () => void; onOpenTask: (key: string) => void }) {
  // The poll leaves the reviews' bodies out: they're read here, again when one changes.
  const [full, setFull] = useState<TaskProject | null>(null);
  const [loops, setLoops] = useState<LoopsResponse | null>(null);
  const change = [...brief.reviews.map((r) => `${r.id}:${r.answeredAt}:${r.failed}:${r.startedAt}:${r.launch.status}:${r.undecided}`), ...brief.comments.map((c) => `${c.id}:${c.repliedAt}:${c.deliveredAt}`)].join('|');
  useEffect(() => {
    const ctl = new AbortController();
    api
      .taskProject(project, false, ctl.signal)
      .then((res) => setFull(res.project))
      .catch((err: Error) => !ctl.signal.aborted && notifyError(err, "Couldn't load the reviews"));
    return () => ctl.abort();
  }, [project, change]);
  useEffect(() => {
    const ctl = new AbortController();
    api
      .loops(ctl.signal)
      .then(setLoops)
      .catch(() => undefined);
    return () => ctl.abort();
  }, []);

  const p = full ?? brief;
  const reviews = p.reviews;
  const answered = reviews.filter((r) => r.answer);
  const pending = reviews.find(reviewOpen) ?? null;
  const broken = !pending && reviews[0]?.failed ? reviews[0] : null;
  const [shown, setShown] = useState<string | null>(null);
  const review = answered.find((r) => r.id === shown) ?? answered[0];
  const [tab, setTab] = useState<string | null>(null);
  const active = tab ?? (startOn === 'review' && reviews.length ? 'review' : 'comments');
  // Counted when the tasks change: a review is about them as they are.
  const now = useMemo(() => Date.now(), [tasks]);
  const metrics = useMemo(() => taskReviewMetrics(tasks, now), [tasks, now]);
  const findings = useMemo(() => taskFindings(project, tasks, loops?.loops ?? [], now), [project, tasks, loops, now]);
  const unanswered = p.comments.filter((c) => !c.byAgent && !c.reply).length;

  const remove = async (r: TaskReview, done: string) => {
    try {
      const res = await api.cancelTaskReview(project, r.id);
      setFull(res.project);
      notifySuccess(done);
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't take the review off");
    }
  };

  return (
    <Tabs value={active} onChange={setTab}>
      <Tabs.List mb="md">
        <Tabs.Tab value="comments" rightSection={unanswered ? <Badge size="xs" variant="light">{unanswered}</Badge> : undefined}>
          Comments
        </Tabs.Tab>
        <Tabs.Tab value="now">The numbers now</Tabs.Tab>
        <Tabs.Tab value="review" disabled={!reviews.length}>
          {reviews.length ? `Reviews (${reviews.length})` : 'No review yet'}
        </Tabs.Tab>
      </Tabs.List>

      <Tabs.Panel value="comments">
        <Comments
          project={p}
          onRefresh={onChanged}
          onSend={async (text) => {
            try {
              const res = await api.commentOnProject(project, text);
              setFull((f) => (f ? { ...f, comments: res.project.comments } : f));
              notifySuccess(res.delivery);
              onChanged();
            } catch (err) {
              notifyError(err, "Couldn't send the comment");
              throw err;
            }
          }}
        />
      </Tabs.Panel>

      <Tabs.Panel value="now">
        <Stack gap="md">
          <Numbers m={metrics} />
          <Findings findings={findings} empty="Nothing stands out in its numbers. A review can still look at where the work is heading." />
          {pending ? (
            <Pending review={pending} onCancel={() => void remove(pending, 'Review called off')} />
          ) : (
            <>
              {broken && (
                <Alert color="red" variant="light" title="The last review got no answer" p="sm">
                  <Text size="sm">{broken.failed}</Text>
                  <Anchor component="button" type="button" size="xs" mt={4} onClick={() => void remove(broken, 'Removed')}>
                    Remove it
                  </Anchor>
                </Alert>
              )}
              <AskForm project={project} findings={findings.length} again={answered.length > 0} onAsked={(next) => (setFull(next), onChanged())} />
            </>
          )}
        </Stack>
      </Tabs.Panel>

      <Tabs.Panel value="review">
        <Stack gap="md">
          <ReviewList project={p} shown={review?.id ?? null} onShow={setShown} />
          {review?.answer && full && <Answer project={full} review={review} onProject={(next) => (setFull(next), onChanged())} onOpenTask={onOpenTask} />}
        </Stack>
      </Tabs.Panel>
    </Tabs>
  );
}

// ---- Comments ----

function commentState(c: TaskProjectComment): { label: string; color: string } {
  if (c.byAgent) return { label: 'From an agent', color: 'gray' };
  if (c.reply) return { label: 'Answered', color: 'teal' };
  if (c.deliveredAt) return { label: `With ${c.sentToName ?? 'a session'}`, color: 'violet' };
  return { label: 'Waiting for a session', color: 'gray' };
}

function CommentItem({ c, project, live, onRefresh }: { c: TaskProjectComment; project: string; live?: string; onRefresh: () => void }) {
  const state = commentState(c);
  return (
    <div className="am-loop-comment">
      <Group gap="xs" wrap="wrap">
        <Text size="xs" fw={600}>
          {c.byAgent ? `${c.from} (agent)` : c.from}
        </Text>
        <RelativeTime iso={c.at} size="xs" c="dimmed" />
        <Badge size="xs" variant="light" color={state.color} tt="none">
          {state.label}
        </Badge>
        {c.review && (
          <Badge size="xs" variant="default" tt="none">
            From a review
          </Badge>
        )}
      </Group>
      <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {c.text}
      </Text>
      {c.reply && (
        <Box className="am-loop-reply" mt={6}>
          <Group gap="xs">
            <Text size="xs" fw={600}>
              {c.repliedBy ?? 'Agent'}
            </Text>
            {c.repliedAt && <RelativeTime iso={c.repliedAt} size="xs" c="dimmed" />}
          </Group>
          <AgentAnswer text={withoutMoney(c.reply)} refs={c.refs} project={project} />
        </Box>
      )}
      {live && (
        <Box mt={6}>
          <LiveReply messageId={live} who={c.sentToName ?? 'the agent'} project={project} onOver={onRefresh} />
        </Box>
      )}
    </div>
  );
}

function Comments({ project, onSend, onRefresh }: { project: TaskProject; onSend: (text: string) => Promise<void>; onRefresh: () => void }) {
  const live = liveMessages(project.comments.map((c) => ({ id: c.id, messageId: c.messageId, answered: c.byAgent || Boolean(c.reply), sentAt: c.deliveredAt })), Date.now());
  const [text, setText] = useDraft(`project.comment.${project.project}`);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await onSend(text.trim());
      setText('');
    } catch {
      // onSend said why; the text stays to try again.
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack gap="sm">
      {project.comments.length === 0 && (
        <Text size="sm" c="dimmed">
          Nothing written yet. Ask how the work is going, change the order, or give the project's agents something to do: a running session of {project.project} gets it at once if
          its PC takes messages, and the next one that starts a story otherwise. It answers here.
        </Text>
      )}
      {project.comments.map((c) => (
        <CommentItem key={c.id} c={c} project={project.project} live={live.get(c.id)} onRefresh={onRefresh} />
      ))}
      <Textarea
        aria-label={`Comment on the tasks of ${project.project}`}
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void send();
          }
        }}
        placeholder="Where are we on the snow tasks? · Do the boss fights before the levels. · Ctrl+Enter sends."
        autosize
        minRows={2}
        maxLength={4000}
      />
      <Group justify="flex-end">
        <Button size="xs" disabled={!text.trim()} loading={busy} onClick={() => void send()}>
          Send to the project's agent
        </Button>
      </Group>
    </Stack>
  );
}

// ---- The numbers, asking and waiting ----

function Numbers({ m }: { m: TaskReviewMetrics }) {
  const lead = m.leadHours === null ? '–' : m.leadHours < 48 ? `${Math.round(m.leadHours)} h` : `${Math.round(m.leadHours / 24)} days`;
  const unseen = [
    m.undated ? ` ${plural(m.undated, 'task')} came in already done with no date, and count in neither.` : '',
    m.imported ? ` ${plural(m.imported, 'task')} came in by an import that didn't say when they were added, and count as added in neither.` : '',
  ].join('');
  const unpointed = m.unestimated ? ` ${plural(m.unestimated, 'task')} have no points yet and count 0.` : '';
  return (
    <SimpleGrid cols={{ base: 2, sm: 3, md: 6 }} spacing="xs">
      <Tile label="Open" value={m.open.toLocaleString()} hint={`New ${m.newCount}, in progress ${m.doing}, blocked ${m.blocked}`} />
      {m.points7 !== undefined && m.points30 !== undefined ? (
        <>
          <Tile
            label="Points closed in 7 days"
            value={m.points7.toLocaleString()}
            hint={`Effort points of the ${plural(m.done7, 'task')} closed; ${m.added7} added in the same 7 days.${unpointed}${unseen}`}
          />
          <Tile
            label="Points closed in 30 days"
            value={m.points30.toLocaleString()}
            hint={`Effort points of the ${plural(m.done30, 'task')} closed; ${m.added30} added and ${m.dropped30} dropped in the same 30 days.${unpointed}${unseen}`}
          />
        </>
      ) : (
        <>
          <Tile label="Closed in 7 days" value={m.done7.toLocaleString()} hint={`${m.added7} added in the same 7 days.${unseen}`} />
          <Tile label="Closed in 30 days" value={m.done30.toLocaleString()} hint={`${m.added30} added and ${m.dropped30} dropped in the same 30 days.${unseen}`} />
        </>
      )}
      <Tile label="Added to done" value={lead} hint="From added to done, the median over the tasks done in 30 days" />
      <Tile label="Stuck" value={m.stuck.toLocaleString()} hint="In progress with no change for 3 days or more" />
      <Tile label="Blocked" value={m.blocked.toLocaleString()} />
    </SimpleGrid>
  );
}

function AskForm({ project, findings, again, onAsked }: { project: string; findings: number; again: boolean; onAsked: (p: TaskProject) => void }) {
  const [picked, setPickedState] = useState<string[]>(savedQuestions);
  const setPicked = (next: string[]) => {
    setPickedState(next);
    try {
      localStorage.setItem(PICKED_KEY, JSON.stringify(next));
    } catch {
      // Storage full or off: the pick still holds for now.
    }
  };
  const [extra, setExtra] = useDraft(`review.tasks.${project}`);
  const [busy, setBusy] = useState(false);
  const ask = async () => {
    setBusy(true);
    try {
      const res = await api.askTaskReview({ project, questions: picked as TaskReviewQuestionId[], ...(extra.trim() ? { extra: extra.trim() } : {}) });
      notifySuccess(res.delivery);
      setExtra('');
      onAsked(res.project);
    } catch (err) {
      notifyError(err, "Couldn't start the review");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Paper withBorder p="sm" radius="md">
      <Stack gap="sm">
        <Text fw={600} size="sm">
          {again ? 'Review the tasks again' : 'Have the tasks reviewed'}
        </Text>
        <Text size="sm">
          A fresh Claude Code session reviews the tasks from the project's folder, on the PC of its latest session. It can only read: it changes nothing. It gets these numbers,
          the open and recent tasks, and the project's recent commits, and reads the plans and code they point to.
          {findings > 0 ? ` It is asked about each of the ${plural(findings, 'thing')} above.` : ''}
        </Text>
        <Accordion variant="contained" chevronPosition="left">
          <Accordion.Item value="questions">
            <Accordion.Control>
              <Text size="sm">
                Standing questions ({picked.length} of {TASK_REVIEW_QUESTIONS.length})
              </Text>
            </Accordion.Control>
            <Accordion.Panel>
              <Checkbox.Group value={picked} onChange={setPicked}>
                <Stack gap={6}>
                  {TASK_REVIEW_QUESTIONS.map((q) => (
                    <Checkbox key={q.id} value={q.id} label={q.title} description={q.text} />
                  ))}
                </Stack>
              </Checkbox.Group>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
        <Textarea label="Anything else to ask" placeholder="Why has the lake been blocked all week?" autosize minRows={2} maxRows={6} value={extra} onChange={(e) => setExtra(e.currentTarget.value)} />
        <Group justify="flex-end">
          <Button size="xs" loading={busy} leftSection={<IconBulb size={14} />} onClick={() => void ask()}>
            Start the review
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}

function Pending({ review, onCancel }: { review: TaskReview; onCancel: () => void }) {
  const steps: { label: string; at: string | null }[] = [
    { label: 'Asked', at: review.askedAt },
    { label: `${review.machine} took it`, at: review.launch.sentAt },
    { label: 'Reviewer started', at: review.startedAt },
    { label: 'Answered', at: review.answeredAt },
  ];
  return (
    <Paper withBorder p="sm" radius="md">
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap">
          <Text fw={600} size="sm">
            A review is under way
          </Text>
          <Button size="compact-xs" variant="default" onClick={onCancel}>
            Call it off
          </Button>
        </Group>
        <div className="am-feedback-steps" role="list" aria-label="Review progress">
          {steps.map((s, i) =>
            s.at ? (
              <div key={s.label} className="am-feedback-step" role="listitem" data-tone={i === 0 ? undefined : 'violet'}>
                <Text size="xs" fw={600} c="inherit">
                  {s.label}
                </Text>
                <RelativeTime iso={s.at} size="xs" c="inherit" style={{ opacity: 0.8 }} />
              </div>
            ) : (
              <div key={s.label} className="am-feedback-step" role="listitem" data-next>
                <Text size="xs" fw={500} c="inherit">
                  {s.label}
                </Text>
              </div>
            ),
          )}
        </div>
        <Text size="xs" c="dimmed">
          {review.startedAt
            ? 'The reviewer is reading the project. A review takes a few minutes; this shows it when it arrives.'
            : `Waiting for ${review.machine} to check in, which it does every minute while a session is open there. It reads from ${review.agentName}'s folder.`}
        </Text>
      </Stack>
    </Paper>
  );
}

// ---- The answer ----

function suggestionTally(p: TaskProject, r: TaskReview): string {
  const all = r.answer?.suggestions ?? [];
  if (!all.length) return r.undecided ? `${plural(r.undecided, 'suggestion')} to do or skip` : 'no suggestions';
  let done = 0;
  let filed = 0;
  let waiting = 0;
  let skipped = 0;
  for (const s of all) {
    if (s.state === 'skipped') skipped++;
    else if (s.state === 'linked') done++;
    else if (s.state === 'asked') {
      const c = p.comments.find((x) => x.id === s.commentId);
      if (c?.reply && suggestionDoneAt(s, c.repliedAt)) done++;
      else if (filedNotDone(s)) filed++;
      else waiting++;
    }
  }
  const open = all.length - done - filed - waiting - skipped;
  const parts = [done && `${done} done`, filed && `${filed} filed as tasks`, waiting && `${waiting} with the agent`, skipped && `${skipped} skipped`, open && `${open} not acted on`].filter(Boolean);
  return `${plural(all.length, 'suggestion')}: ${parts.join(', ')}`;
}

function ReviewList({ project, shown, onShow }: { project: TaskProject; shown: string | null; onShow: (id: string) => void }) {
  const sorted = [...project.reviews].sort((a, b) => b.askedAt.localeCompare(a.askedAt));
  return (
    <Stack gap={4}>
      {sorted.map((r) => {
        const picked = r.id === shown;
        const done = Boolean(r.answeredAt && !r.failed);
        return (
          <Paper
            key={r.id}
            withBorder
            radius="sm"
            px="sm"
            py={6}
            component={done ? 'button' : 'div'}
            onClick={done ? () => onShow(r.id) : undefined}
            className={`am-review-row${picked ? ' am-review-row-picked' : ''}${r.failed ? ' am-review-row-failed' : ''}`}
            aria-pressed={done ? picked : undefined}
          >
            <Group gap="xs" wrap="nowrap" align="baseline">
              <Text span size="sm" fw={picked ? 700 : 500} style={{ whiteSpace: 'nowrap' }}>
                {stamp(r.answeredAt ?? r.askedAt)}
              </Text>
              <Text span size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                {r.metrics.open} open · {r.metrics.done7} closed in 7 days
              </Text>
              {r.failed ? (
                <Text span size="xs" c="dimmed">
                  No answer: {r.failed}
                </Text>
              ) : !r.answeredAt ? (
                <Group gap={6} wrap="nowrap">
                  <Loader size={10} />
                  <Text span size="xs" c="dimmed">
                    Under way
                  </Text>
                </Group>
              ) : (
                <Text span size="xs" c="dimmed">
                  {suggestionTally(project, r)}
                </Text>
              )}
            </Group>
          </Paper>
        );
      })}
    </Stack>
  );
}

function TaskKeys({ keys, onOpenTask }: { keys?: string[]; onOpenTask: (key: string) => void }) {
  if (!keys?.length) return null;
  return (
    <Group gap={4} mt={4} wrap="wrap">
      {keys.map((k) => (
        <UnstyledButton key={k} onClick={() => onOpenTask(k)} aria-label={`Open ${k}`}>
          <Badge size="sm" variant="outline" tt="none" style={{ cursor: 'pointer' }}>
            {k}
          </Badge>
        </UnstyledButton>
      ))}
    </Group>
  );
}

function Suggestion({ project, review, index, s, onProject, onOpenTask }: { project: TaskProject; review: TaskReview; index: number; s: TaskReviewSuggestion; onProject: (p: TaskProject) => void; onOpenTask: (key: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  /** A relate suggestion links its tasks here, with no agent. */
  const links = s.kind === 'relate' && (s.tasks?.length ?? 0) >= 2;
  const act = async (action: 'do' | 'skip' | 'reset') => {
    setBusy(action);
    try {
      const res = await api.taskReviewSuggestion({ project: project.project, review: review.id, index, action });
      if (action === 'do') notifySuccess(links ? `Linked. ${res.delivery}` : `Asked the project's agent to do it. ${res.delivery}`);
      onProject(res.project);
    } catch (err) {
      notifyError(err, "Couldn't do that");
    } finally {
      setBusy(null);
    }
  };
  const comment = s.commentId ? project.comments.find((c) => c.id === s.commentId) : undefined;
  // Done once the change is in: an answer that filed it as tasks isn't, until they are.
  const done = (s.state === 'asked' && comment?.reply && suggestionDoneAt(s, comment.repliedAt)) || s.state === 'linked';
  return (
    <div className="am-review-suggestion" data-state={done ? 'done' : s.state}>
      <Group gap="sm" wrap="nowrap" align="flex-start">
        <Text fw={700} c="dimmed" style={{ flexShrink: 0, width: 18 }}>
          {index + 1}
        </Text>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Text size="sm" fw={500} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {s.text}
          </Text>
          {s.why && (
            <Text size="xs" c="dimmed" mt={2} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {s.why}
            </Text>
          )}
          <Group gap={6} mt={6} wrap="wrap">
            {s.saves && (
              <Badge size="sm" variant="light" color="teal" tt="none">
                {s.saves}
              </Badge>
            )}
            {s.effort && (
              <Badge size="sm" variant="default" tt="none">
                {EFFORT_LABEL[s.effort]} effort
              </Badge>
            )}
            {s.kind && (
              <Badge size="sm" variant="default" tt="none">
                {KIND_LABEL[s.kind]}
              </Badge>
            )}
            <UndoesBadge undoes={s.undoes} />
          </Group>
          <TaskKeys keys={s.tasks} onOpenTask={onOpenTask} />
          <Refs refs={s.refs} source={review.source} />
          {s.state === 'linked' && (
            <Text size="xs" mt={6} c="teal">
              Linked as related: a loop that starts on one of them takes the open others along. Unlink one on its task page.
            </Text>
          )}
          {s.state === 'asked' && (
            <AnswerLine
              reply={comment?.reply}
              by={comment?.repliedBy ?? 'The agent'}
              progress={s.progress}
              waiting={`The project's agent was asked to do it${comment ? '' : ' (its comment is no longer kept)'}. Its answer shows here.`}
            />
          )}
          {s.effect && (
            <EffectTable
              effect={s.effect}
              tooSoon={s.effect.until ? 'Too little time passed between this being done and the next review to show its effect.' : `Its effect shows once ${plural(TASK_DAYS_TO_COMPARE, 'day')} have passed since it was done.`}
            />
          )}
        </div>
        <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
          {!s.state && (
            <>
              <Tooltip
                label={links ? 'Links these tasks as related, now: a loop that starts on one takes the open others along, in the same build' : "Asks the project's agent to do it: a comment on the project, which it answers when it's done"}
                multiline
                maw={240}
              >
                <Button size="compact-xs" loading={busy === 'do'} onClick={() => void act('do')}>
                  {links ? 'Link them' : 'Do it'}
                </Button>
              </Tooltip>
              <Button size="compact-xs" variant="default" loading={busy === 'skip'} onClick={() => void act('skip')}>
                Skip
              </Button>
            </>
          )}
          {s.state === 'skipped' && (
            <Button size="compact-xs" variant="subtle" loading={busy === 'reset'} onClick={() => void act('reset')}>
              Skipped · undo
            </Button>
          )}
        </Group>
      </Group>
    </div>
  );
}

function Answer({ project, review, onProject, onOpenTask }: { project: TaskProject; review: TaskReview; onProject: (p: TaskProject) => void; onOpenTask: (key: string) => void }) {
  const a = useMemo(() => withoutMoneyDeep(review.answer!), [review.answer]);
  const issues = [...a.issues].sort((x, y) => SEVERITY_ORDER[x.severity ?? 'low'] - SEVERITY_ORDER[y.severity ?? 'low']);
  const toDo = a.suggestions.map((s, i) => [s, i] as const).filter(([s]) => !s.state);
  const [doingAll, setDoingAll] = useState(false);
  const doAll = async () => {
    setDoingAll(true);
    let asked = 0;
    try {
      // One at a time: each answer carries the project as it is after it.
      for (const [, index] of toDo) {
        const res = await api.taskReviewSuggestion({ project: project.project, review: review.id, index, action: 'do' });
        onProject(res.project);
        asked++;
      }
      notifySuccess(`Acted on ${plural(asked, 'suggestion')}: related tasks linked, the rest asked of the project's agent`);
    } catch (err) {
      notifyError(err, asked ? `Asked for ${asked} of ${toDo.length}, then couldn't go on` : "Couldn't ask for them");
    } finally {
      setDoingAll(false);
    }
  };
  return (
    <Stack gap="md">
      <Paper radius="md" p="sm" className="am-review-summary">
        <Text size="xs" c="dimmed" mb={4}>
          Answered <RelativeTime iso={review.answeredAt!} size="xs" c="dimmed" /> by a fresh session on {review.machine}
          {review.cost?.seconds ? ` · took ${shortSpan(review.cost.seconds)}` : ''}
          {review.refsDropped ? ` · ${plural(review.refsDropped, 'reference')} left out (not files in the project)` : ''}
        </Text>
        <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
          {a.summary}
        </Text>
      </Paper>

      <div>
        <Group gap="xs" mb="xs">
          <ThemeIcon variant="light" color="blue" size="sm">
            <IconBulb size={14} />
          </ThemeIcon>
          <Text fw={600} size="sm" style={{ flex: 1 }}>
            What to change, most worth doing first
          </Text>
          {toDo.length > 0 && (
            <Tooltip label={`Asks the project's agent to do the ${plural(toDo.length, 'suggestion')} not acted on yet`} multiline maw={280}>
              <Button size="compact-sm" loading={doingAll} onClick={() => void doAll()}>
                Do all ({toDo.length})
              </Button>
            </Tooltip>
          )}
        </Group>
        {a.suggestions.length === 0 ? (
          <Text size="xs" c="dimmed">
            It suggests no change.
          </Text>
        ) : (
          <Stack gap={0}>
            {a.suggestions.map((s, i) => (
              <Suggestion key={i} project={project} review={review} index={i} s={s} onProject={onProject} onOpenTask={onOpenTask} />
            ))}
          </Stack>
        )}
      </div>

      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
        <Part title="Issues found" color="red" icon={<IconBug size={14} />} items={issues} empty="None found." source={review.source} />
        <Part title="What's not working" color="orange" icon={<IconAlertTriangle size={14} />} items={a.notWorking} empty="Nothing named." source={review.source} />
      </SimpleGrid>
      <Part title="What's working: keep it" color="teal" icon={<IconCircleCheck size={14} />} items={a.working} empty="Nothing named." source={review.source} />

      <Accordion variant="separated" multiple>
        {a.answers.length > 0 && (
          <Accordion.Item value="answers">
            <Accordion.Control>
              <Text size="sm" fw={600}>
                Answers to the questions ({a.answers.length})
              </Text>
            </Accordion.Control>
            <Accordion.Panel>
              <Stack gap="md">
                {a.answers.map((x, i) => (
                  <div key={i}>
                    <Text size="sm" fw={600}>
                      {x.question}
                    </Text>
                    <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                      {x.answer}
                    </Text>
                    <Refs refs={x.refs} source={review.source} />
                  </div>
                ))}
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        )}
        <Accordion.Item value="facts">
          <Accordion.Control>
            <Text size="sm" fw={600}>
              What the reviewer was given
            </Text>
          </Accordion.Control>
          <Accordion.Panel>
            <Stack gap="xs">
              {review.findings.length > 0 && <Findings findings={review.findings} />}
              <Code block style={{ whiteSpace: 'pre-wrap' }}>
                {review.facts}
              </Code>
              {review.earlier && (
                <>
                  <Text size="xs" fw={600}>
                    Earlier reviews and what came of them: it was asked to keep what worked and may suggest undoing what didn't
                  </Text>
                  <Code block style={{ whiteSpace: 'pre-wrap' }}>
                    {review.earlier}
                  </Code>
                </>
              )}
              <Text size="xs" c="dimmed">
                It also had the project's recent commits, which stay on {review.machine}.
              </Text>
            </Stack>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </Stack>
  );
}

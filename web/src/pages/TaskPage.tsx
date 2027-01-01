// One task on a page of its own: /tasks/task?project=<project>&key=<key>. Its description, status,
// priority, comments and history; edit it, move it to another project or delete it here. The board's cards open it, and so do
// the links agentctl prints and the Feedback and Releases tabs show (old /tasks?task=<key> links
// land here too).

import {
  TASK_LIMITS,
  TASK_POINTS,
  TASK_LEVELS,
  TASK_LEVEL_ENGINE,
  TASK_LEVEL_LABEL,
  suggestedLevel,
  type TaskLevel,
  TASK_POINTS_ABOUT,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABEL,
  TASK_STATUSES,
  TASK_STATUS_LABEL,
  WORK_TYPES,
  compareTaskKeys,
  type AgentView,
  type LoopsResponse,
  type Task,
  type TaskComment,
  type TaskInput,
  type TaskPoints,
  type TaskPriority,
  type TaskStatus,
  type TaskSummary,
  type TasksResponse,
  type WorkType,
  sameSubjectTasks,
  dependencyCircle,
  dependentsOf,
  isOpenStatus,
  openDependencies,
  tasksByKey,
  loopAtWork,
  loopQueueing,
} from '@agent-manager-delux/shared';
import {
  ActionIcon,
  Anchor,
  Autocomplete,
  Badge,
  Box,
  Button,
  Code,
  Grid,
  Group,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
  Timeline,
  Title,
  Tooltip,
  Typography,
} from '@mantine/core';
import { IconArrowLeft, IconHourglass, IconLink, IconPencil, IconSend, IconTrash, IconX } from '@tabler/icons-react';
import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import remarkGfm from 'remark-gfm';
import { EffortBadge } from '../components/EffortBadge';
import { MediaStrip } from '../components/FeedbackCard';
import { GroupTasksButton } from '../components/GroupTasks';
import { HoldReason } from '../components/HoldReason';
import { PictureRow, pasteImages, usePictures } from '../components/Pictures';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { LoopTag } from '../components/LoopTag';
import { ThreadScroll } from '../components/ChatParts';
import { AgentAnswer, LiveReply, liveMessages } from '../components/LiveReply';
import { BlockedSessions } from '../components/BlockedSessions';
import { useBlocked } from '../hooks/useBlocked';
import { READ_AFTER_ANSWER, unreadUntilAnswered, withBlocked, type BlockedNow } from '../lib/blocked';
import { StartTaskButton, StartTaskStatus, useTaskStart } from '../components/StartTask';
import { SessionPill } from '../components/TaskSessionPill';
import { TaskCommits } from '../components/TaskCommits';
import { TaskFeedbackPanel } from '../components/TaskFeedbackPanel';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { api, taskMediaUrl } from '../lib/api';
import { STATE_LABEL, engineLabel } from '../lib/labels';
import { notifyError, notifyInfo, notifySuccess } from '../lib/notify';
import { flashState } from '../lib/flash';
import { TASK_COLOR, awaitedInNote, groupsOf, projectSessions, sessionsOnTasks, taskPath, taskRef } from '../lib/tasks';
import { loopIndex, loopName, taskWorkers } from '../lib/taskLoops';
import { usePolling } from '../lib/usePolling';
import './TasksPage.css';
import { useDraft } from '../lib/useDraft';

/** A place in a loop's queue: 1st, 2nd, 3rd. */
const ordinal = (n: number) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;

const POLL_MS = 30_000;
const loadAgents = (signal: AbortSignal) => api.agents(2, signal);
const loadTasks = (signal: AbortSignal): Promise<TasksResponse | null> => api.tasks(signal);
const loadLoops = (signal: AbortSignal): Promise<LoopsResponse> => api.loops(signal);
/** The loops change slowly next to the task: once a minute is enough to say which worked on it. */
const LOOPS_POLL_MS = 60_000;

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
const byWho = (by: string, loopOf: (session: string) => string | null) => (by === 'owner' ? 'You' : (loopOf(by) ?? by));

/** What the board passes when it opens a task: its query string, so Back returns to the same view. */
export interface TaskPageState {
  board?: string;
}

// ---- Comments ----

const AUTO = 'auto';

/** Where one of your comments got to: which session has it, whether it answered. */
function commentStatus(c: TaskComment, blocked: BlockedNow): string {
  if (c.answeredAt) return `Answered by ${c.answeredBy ?? 'an agent'}`;
  if (c.sentTo && unreadUntilAnswered(c.deliveredAt, blocked.byId.get(c.sentTo))) return READ_AFTER_ANSWER;
  if (c.deliveredAt) return `Sent to ${c.sentToName ?? 'an agent'}`;
  return 'Waiting for an agent to start on the task';
}

/**
 * The task's comments, oldest first, as a conversation: yours on the right, agents' on the left.
 * Yours goes into an agent's session: the one on the task (or that last changed it) unless you pick one.
 */
function TaskComments({ task, sessions, onPosted, onRefresh }: { task: Task; sessions: AgentView[]; onPosted: (t: Task) => void; onRefresh: () => void }) {
  const [text, setText] = useDraft(`task.comment.${task.id}`);
  const [to, setTo] = useState<string>(AUTO);
  const [sending, setSending] = useState(false);
  const blocked = useBlocked();
  const comments = task.comments ?? [];
  const live = liveMessages(comments.map((c) => ({ id: c.id, messageId: c.messageId, answered: c.byAgent || Boolean(c.answeredAt), sentAt: c.deliveredAt })), Date.now());
  const { pictures, add: addPictures, remove: removePicture, clear: clearPictures, upload } = usePictures(TASK_LIMITS.commentMedia);
  // A session picked that has stopped since falls back to automatic.
  const target = to !== AUTO && sessions.some((s) => s.id === to) ? to : AUTO;

  async function send() {
    const body = text.trim();
    if ((!body && !pictures.length) || sending) return;
    setSending(true);
    try {
      const media: string[] = [];
      for (const p of pictures) media.push(await upload(task, p));
      const res = await api.commentOnTask({ id: task.id, text: body, ...(media.length ? { media } : {}), ...(target !== AUTO ? { to: target } : {}) });
      setText('');
      clearPictures();
      onPosted(res.task);
      if (res.comment.deliveredAt) notifySuccess(res.delivery);
      else notifyInfo(res.delivery, 'Saved: nobody has it yet');
    } catch (e) {
      notifyError(e, "Couldn't post the comment");
    } finally {
      setSending(false);
    }
  }

  return (
    <Box>
      <Title order={2} size="h5" mb="xs">
        Comments{comments.length > 0 && ` (${comments.length})`}
      </Title>
      {comments.length > 0 && (
        <Box mb="sm">
          <ThreadScroll id={task.id} sent={comments.filter((c) => !c.byAgent).length}>
            <Stack gap={8} className="am-task-comments">
              {comments.map((c) => (
                <Fragment key={c.id}>
                  <div className="am-task-comment" data-by={c.byAgent ? 'agent' : 'person'} data-open={(!c.byAgent && !c.answeredAt) || undefined}>
                    <Group gap={6} justify="space-between" wrap="nowrap">
                      <Text size="xs" fw={600} truncate>
                        {c.byAgent ? c.from : 'You'}
                      </Text>
                      <RelativeTime iso={c.at} size="xs" c="dimmed" />
                    </Group>
                    {c.byAgent ? (
                      <AgentAnswer text={c.text} refs={c.refs} project={task.project} />
                    ) : (
                      <Typography className="am-markdown" fz="sm">
                        <Markdown remarkPlugins={[remarkGfm]} skipHtml>
                          {c.text}
                        </Markdown>
                      </Typography>
                    )}
                    {c.media && (
                      <Box my={4}>
                        <MediaStrip items={(task.media ?? []).filter((m) => c.media!.includes(m.id))} mediaUrl={(mediaId) => taskMediaUrl(task.project, task.key, mediaId)} captions={{}} />
                      </Box>
                    )}
                    {!c.byAgent && (
                      <Text size="xs" c="dimmed">
                        {commentStatus(c, blocked)}
                      </Text>
                    )}
                  </div>
                  {live.has(c.id) && <LiveReply messageId={live.get(c.id)!} who={c.sentToName ?? 'the agent'} project={task.project} onOver={onRefresh} />}
                </Fragment>
              ))}
            </Stack>
          </ThreadScroll>
        </Box>
      )}
      <Stack gap={6}>
        <Textarea
          placeholder={sessions.length ? 'Ask the agent something, or say what to change' : 'Ask about it, or say what to change: it goes to the next agent that starts on it'}
          autosize
          minRows={2}
          maxRows={10}
          maxLength={TASK_LIMITS.commentLength}
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          onPaste={pasteImages(addPictures, sending)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send();
            }
          }}
          aria-label={`Comment on ${task.key}`}
        />
        <PictureRow pictures={pictures} onAdd={addPictures} onRemove={removePicture} disabled={sending} />
        <Group gap={8} justify="space-between" wrap="nowrap">
          <Select
            size="xs"
            aria-label="Send it to"
            value={target}
            onChange={(v) => setTo(v ?? AUTO)}
            allowDeselect={false}
            data={[
              { value: AUTO, label: 'To the agent on it' },
              ...sessions.map((s) => ({ value: s.id, label: `To ${s.name} (${STATE_LABEL[s.effectiveState].toLowerCase()}, ${s.machine})` })),
            ]}
            style={{ flex: 1, minWidth: 0 }}
          />
          <Tooltip label="Ctrl+Enter">
            <Button size="xs" leftSection={<IconSend size={14} />} loading={sending} disabled={!text.trim() && !pictures.length} onClick={() => void send()}>
              Send
            </Button>
          </Tooltip>
        </Group>
      </Stack>
    </Box>
  );
}

// ---- The page ----

/** A task on a list in the side column: its status, key and title, and a button to take it off. */
function TaskRow({ project, taskKey, task, removeLabel, saving, onRemove }: { project: string; taskKey: string; task: TaskSummary | undefined; removeLabel?: string; saving?: boolean; onRemove?: () => void }) {
  return (
    <Group gap={6} wrap="nowrap" justify="space-between">
      <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
        {task && (
          <Badge size="xs" variant="light" color={TASK_COLOR[task.status]} style={{ flexShrink: 0 }}>
            {TASK_STATUS_LABEL[task.status]}
          </Badge>
        )}
        <Anchor component={Link} to={taskPath(project, taskKey)} size="sm" truncate td={task?.status === 'dropped' ? 'line-through' : undefined}>
          {taskKey}
          {task ? ` · ${task.title}` : ''}
        </Anchor>
      </Group>
      {onRemove && (
        <Tooltip label={removeLabel}>
          <ActionIcon size="sm" variant="subtle" color="gray" aria-label={removeLabel} disabled={saving} onClick={onRemove}>
            <IconX size={14} />
          </ActionIcon>
        </Tooltip>
      )}
    </Group>
  );
}

/**
 * The tasks that have to be done before this one, with a picker to add another of the project's, and
 * the open ones that wait for this one. Loops aren't given a task while one it depends on is open.
 */
function DependsOn({ task, board, saving, onChange }: { task: Task; board: readonly TaskSummary[]; saving: boolean; onChange: (depend: string[], undepend: string[], done: string) => void }) {
  const dependsOn = task.dependsOn ?? [];
  const byKey = useMemo(() => tasksByKey(board), [board]);
  const needing = useMemo(() => dependentsOf(task.key, board).filter((t) => isOpenStatus(t.status)), [task.key, board]);
  // Open ones only, and none that already waits for this one.
  const choices = useMemo(
    () =>
      board
        .filter((t) => t.key !== task.key && !dependsOn.includes(t.key) && isOpenStatus(t.status) && !dependencyCircle(task.key, t.key, board))
        .sort((a, b) => compareTaskKeys(b.key, a.key))
        .map((t) => ({ value: t.key, label: `${t.key} · ${t.title}` })),
    [board, task.key, dependsOn],
  );
  return (
    <Paper withBorder radius="md" p="md">
      <Group gap={6} mb="xs" wrap="nowrap">
        <IconHourglass size={16} />
        <Title order={2} size="h6">
          Depends on
        </Title>
      </Group>
      {dependsOn.length > 0 ? (
        <Stack gap={6} mb="sm">
          {dependsOn.map((k) => (
            <TaskRow
              key={k}
              project={task.project}
              taskKey={k}
              task={byKey.get(k.toUpperCase())}
              removeLabel={`Doesn't depend on ${k}`}
              saving={saving}
              onRemove={() => onChange([], [k], `${task.key} no longer depends on ${k}`)}
            />
          ))}
        </Stack>
      ) : (
        <Text size="xs" c="dimmed" mb="sm">
          None. Add the tasks that must be done first: loops leave this one until they are.
        </Text>
      )}
      <Select
        aria-label="Add a task it depends on"
        size="xs"
        placeholder="Add a task it depends on…"
        searchable
        clearable
        nothingFoundMessage="No such open task"
        data={choices}
        value={null}
        disabled={saving}
        onChange={(v) => v && onChange([v], [], `${task.key} depends on ${v}`)}
      />
      {needing.length > 0 && (
        <>
          <Text size="xs" fw={600} c="dimmed" mt="md" mb={4}>
            Waiting for this one
          </Text>
          <Stack gap={6}>
            {needing.map((t) => (
              <TaskRow key={t.key} project={task.project} taskKey={t.key} task={t} />
            ))}
          </Stack>
        </>
      )}
    </Paper>
  );
}

/**
 * The tasks it's technically related to (the same code or system), each a link with its status, and
 * a picker to relate another of the project's. A loop that starts on one is told the open others, to
 * ship them in the same build.
 */
function RelatedTasks({ task, board, saving, onChange }: { task: Task; board: readonly TaskSummary[]; saving: boolean; onChange: (relate: string[], unrelate: string[], done: string) => void }) {
  const related = task.related ?? [];
  const subject = useMemo(() => (task.status === 'done' || task.status === 'dropped' ? [] : sameSubjectTasks(task, board)), [task, board]);
  const byKey = useMemo(() => new Map(board.map((t) => [t.key.toUpperCase(), t])), [board]);
  const choices = useMemo(
    () =>
      board
        .filter((t) => t.key !== task.key && !related.includes(t.key) && t.status !== 'dropped')
        .sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || compareTaskKeys(b.key, a.key))
        .map((t) => ({ value: t.key, label: `${t.key} · ${t.title}${t.status === 'done' ? ' (done)' : ''}` })),
    [board, task.key, related],
  );
  return (
    <Paper withBorder radius="md" p="md">
      <Group gap={6} mb={related.length ? 'xs' : 4} wrap="nowrap">
        <IconLink size={16} />
        <Title order={2} size="h6">
          Related tasks
        </Title>
      </Group>
      <Text size="xs" fw={600} c="dimmed" mb={4}>
        Done together
      </Text>
      {related.length > 0 ? (
        <Stack gap={6} mb="sm">
          {related.map((k) => (
            <TaskRow
              key={k}
              project={task.project}
              taskKey={k}
              task={byKey.get(k.toUpperCase())}
              removeLabel={`Not related to ${k}`}
              saving={saving}
              onRemove={() => onChange([], [k], `${task.key} is no longer related to ${k}`)}
            />
          ))}
        </Stack>
      ) : (
        <Text size="xs" c="dimmed" mb="sm">
          None. A loop that starts on this task takes the open ones linked here along, and ships them in the same build. Link those that touch the same code, or the same thing.
        </Text>
      )}
      <Select
        aria-label="Relate a task"
        size="xs"
        placeholder="Relate a task…"
        searchable
        clearable
        nothingFoundMessage="No such task"
        data={choices}
        value={null}
        disabled={saving}
        onChange={(v) => v && onChange([v], [], `${task.key} is related to ${v}`)}
      />
      {subject.length > 0 && (
        <>
          <Text size="xs" fw={600} c="dimmed" mt="md" mb={4}>
            Same subject
          </Text>
          <Stack gap={6}>
            {subject.map(({ task: t, why }) => (
              <Group key={t.key} gap={6} wrap="nowrap" justify="space-between">
                <Tooltip label={why === 'group' ? `Also in ${t.group}` : why === 'both' ? `Alike in words, and also in ${t.group}` : 'Alike in words'}>
                  <Anchor component={Link} to={taskPath(task.project, t.key)} size="sm" truncate style={{ minWidth: 0 }}>
                    {t.key} · {t.title}
                  </Anchor>
                </Tooltip>
                <Tooltip label={`Do it together with ${task.key}: one loop, one build`}>
                  <Button size="compact-xs" variant="light" style={{ flexShrink: 0 }} aria-label={`Link ${t.key}`} disabled={saving} onClick={() => onChange([t.key], [], `${task.key} and ${t.key} are done together now`)}>
                    Link
                  </Button>
                </Tooltip>
              </Group>
            ))}
          </Stack>
        </>
      )}
      <GroupTasksButton project={task.project} mt="md" />
    </Paper>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <Text size="xs" c="dimmed" mb={2}>
        {label}
      </Text>
      {children}
    </div>
  );
}

export function TaskPage() {
  const [params] = useSearchParams();
  const project = (params.get('project') ?? '').trim();
  const key = (params.get('key') ?? '').trim().toUpperCase();
  const location = useLocation();
  const navigate = useNavigate();
  const fromBoard = (location.state as TaskPageState | null)?.board;
  const boardPath = fromBoard !== undefined ? `/tasks${fromBoard}` : project ? `/tasks?${new URLSearchParams({ project }).toString()}` : '/tasks';

  const load = useCallback((signal: AbortSignal) => api.taskByKey(project, key, signal), [project, key]);
  const poll = usePolling(`task:${fold(project)}\n${key}`, load, { intervalMs: project && key ? POLL_MS : null, quietStatuses: [404] });
  const agentsPoll = usePolling('agents:2', loadAgents, { intervalMs: POLL_MS });

  /** A save's answer, shown until the next load (which has it) arrives. */
  const [saved, setSaved] = useState<Task | null>(null);
  useEffect(() => setSaved(null), [poll.data]);
  const loaded = poll.data?.task ?? null;
  const task = saved && loaded && saved.id === loaded.id ? saved : loaded;
  const commits = poll.data?.commits ?? [];
  const feedback = poll.data?.feedback ?? [];
  const awaited = awaitedInNote(task?.note, feedback);

  const starts = useTaskStart(loaded?.id ?? null);
  const onStarted = (t: Task) => {
    setSaved(t);
    starts.refresh();
    poll.refresh();
  };
  // Its session opened, or couldn't: the task changed with it.
  const startStatus = starts.data?.start?.status;
  useEffect(() => {
    if (startStatus === 'opened' || startStatus === 'failed') poll.refresh();
  }, [startStatus]);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: '', body: '', group: '', type: '' as WorkType | '', note: '' });
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** Pictures added while editing: they go on the task when it's saved. */
  const { pictures, add: addPictures, remove: removePicture, clear: clearPictures, upload } = usePictures(TASK_LIMITS.media);
  useEffect(() => {
    setEditing(false);
    setConfirmDelete(false);
    clearPictures();
  }, [project, key]);

  // The project's tasks: its sprints for the edit form's suggestions, and the tasks to relate it to.
  const tasksPoll = usePolling('tasks', loadTasks, { intervalMs: null });
  const board = useMemo(() => (tasksPoll.data?.tasks ?? []).filter((t) => fold(t.project) === fold(project)), [tasksPoll.data, project]);
  const groups = useMemo(() => groupsOf(board), [board]);
  const waitsOn = useMemo(() => (task ? openDependencies(task, tasksByKey(board)) : []), [task, board]);
  // The projects it can move to: every project with tasks, and its own.
  const projects = useMemo(
    () => [...new Set([...(task ? [task.project] : []), ...(tasksPoll.data?.tasks ?? []).map((t) => t.project)])].sort((a, b) => a.localeCompare(b)),
    [tasksPoll.data, task],
  );

  const blocked = useBlocked();
  const agents = useMemo(() => withBlocked(agentsPoll.data?.agents ?? [], blocked, agentsPoll.data?.now ?? ''), [agentsPoll.data, blocked]);
  const sessions = useMemo(() => (task ? (sessionsOnTasks(agents).get(taskRef(task.project, task.key)) ?? []) : []), [agents, task]);
  // Whatever the task's own status says, a session on it that's stopped comes first.
  const stopped = useMemo(() => blocked.list.filter((b) => task && b.taskKey && b.project && taskRef(b.project, b.taskKey) === taskRef(task.project, task.key)), [blocked.list, task]);
  const commentTo = useMemo(() => (task ? projectSessions(agents, task.project) : []), [agents, task]);
  // The loops that worked on it, and each of the project's loops by its session's name, for the history.
  const loopsPoll = usePolling<LoopsResponse>('loops', loadLoops, { intervalMs: LOOPS_POLL_MS });
  // The running loop with it in its queue: it's about to do the task, so Start task isn't shown. Undefined until the loops are in.
  const startLoop = useMemo(() => {
    if (!task?.loop?.trim() || (!loopsPoll.data && loopsPoll.error)) return null;
    if (!loopsPoll.data) return undefined;
    const at = loopQueueing(task, loopsPoll.data.loops);
    return at && loopAtWork(at, Date.now()) ? loopName(at) : null;
  }, [loopsPoll.data, loopsPoll.error, task]);
  const { workers, loopOf, queuedIn } = useMemo(() => {
    const loops = (loopsPoll.data?.loops ?? []).filter((l) => task && fold(l.project) === fold(task.project));
    const bySession = new Map(loops.map((l) => [l.agentName, loopName(l)]));
    // The loop whose queue holds it (one at most), and its place there.
    const key = task?.key.toUpperCase();
    const inQueue = loops.flatMap((l) => {
      const at = (l.queue ?? []).findIndex((q) => q.key.toUpperCase() === key);
      return at >= 0 ? [{ loop: l, place: at + 1, of: l.queue!.length, item: l.queue![at]! }] : [];
    })[0];
    return { workers: task ? taskWorkers(task, loopIndex(loops), Date.now()) : [], loopOf: (session: string) => bySession.get(session) ?? null, queuedIn: inQueue ?? null };
  }, [loopsPoll.data, task]);

  function back() {
    // Came from the board: go back to it, scrolled and filtered as it was.
    if (fromBoard !== undefined) navigate(-1);
    else navigate(boardPath);
  }

  const [holding, setHolding] = useState(false);

  async function save(change: Partial<Pick<Task, 'title' | 'body' | 'group' | 'type' | 'note' | 'status' | 'priority' | 'points' | 'level'>>, done?: string) {
    if (!task) return;
    setSaving(true);
    try {
      const res = await api.saveTask({ project: task.project, key: task.key, ...change });
      setSaved(res.stored);
      setEditing(false);
      poll.refresh();
      if (done) notifySuccess(done);
    } catch (e) {
      notifyError(e, "Couldn't save the task");
    } finally {
      setSaving(false);
    }
  }

  /** Changes the tasks it's related to (kept both ways) or depends on. */
  async function saveLinks(links: Pick<TaskInput, 'relate' | 'unrelate' | 'depend' | 'undepend'>, done: string) {
    if (!task) return;
    setSaving(true);
    try {
      const res = await api.saveTask({ project: task.project, key: task.key, ...links });
      setSaved(res.stored);
      poll.refresh();
      tasksPoll.refresh();
      for (const w of res.warnings) notifyInfo(w);
      notifySuccess(done);
    } catch (e) {
      notifyError(e, "Couldn't change the tasks it's linked to");
    } finally {
      setSaving(false);
    }
  }

  async function saveEdit() {
    if (!task) return;
    setSaving(true);
    try {
      const res = await api.saveTask({
        project: task.project,
        key: task.key,
        title: draft.title.trim(),
        body: draft.body.trim() || null,
        group: draft.group.trim() || null,
        type: draft.type || null,
        note: draft.note.trim() || null,
      });
      setSaved(res.stored);
      // One that fails stays in the form, so Save again tries it.
      for (const p of pictures) {
        await upload(res.stored, p);
        removePicture(p);
      }
      setEditing(false);
    } catch (e) {
      notifyError(e, "Couldn't save the task");
    } finally {
      poll.refresh();
      setSaving(false);
    }
  }

  function startEditing(t: Task) {
    clearPictures();
    setDraft({ title: t.title, body: t.body ?? '', group: t.group ?? '', type: t.type ?? '', note: t.note ?? '' });
    setEditing(true);
  }

  /** Moves it to another project: its page there, under the key it got. */
  async function moveTo(to: string) {
    if (!task || fold(to) === fold(task.project)) return;
    setSaving(true);
    try {
      const res = await api.moveTask(task.id, to);
      for (const w of res.warnings) notifyInfo(w);
      notifySuccess(res.rekeyed ? `Moved to ${res.task.project} as ${res.task.key}: it had a ${task.key} already` : `Moved ${task.key} to ${res.task.project}`);
      setSaved(null);
      tasksPoll.refresh();
      navigate(taskPath(res.task.project, res.task.key), { replace: true, state: location.state });
    } catch (e) {
      notifyError(e, "Couldn't move the task");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!task) return;
    try {
      await api.deleteTask(task.id);
      notifySuccess(`Deleted ${task.key}`);
      navigate(fromBoard !== undefined ? `/tasks${fromBoard}` : `/tasks?${new URLSearchParams({ project: task.project }).toString()}`, { replace: true });
    } catch (e) {
      notifyError(e, "Couldn't delete the task");
    }
  }

  const backLink = (
    <Anchor
      component={Link}
      to={boardPath}
      size="sm"
      onClick={(e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        back();
      }}
    >
      <Group gap={4} wrap="nowrap">
        <IconArrowLeft size={14} /> Tasks{project ? ` · ${task?.project ?? project}` : ''}
      </Group>
    </Anchor>
  );

  if (!project || !key) {
    return (
      <>
        <title>Task · Agent Manager Delux</title>
        <Box mb="md">{backLink}</Box>
        <EmptyState title="No task chosen">Open one from the board on the Tasks tab.</EmptyState>
      </>
    );
  }

  if (!task) {
    return (
      <>
        <title>{`${key} · Agent Manager Delux`}</title>
        <Box mb="md">{backLink}</Box>
        {poll.error?.status === 404 ? (
          <EmptyState title="Task not found">
            {project} has no task {key}. It may have been deleted.
          </EmptyState>
        ) : poll.error ? (
          <LoadError message={poll.error.message} onRetry={poll.refresh} />
        ) : (
          <TableSkeleton rows={8} />
        )}
      </>
    );
  }

  // Comments' pictures show in their comment, not under the description.
  const inComments = new Set((task.comments ?? []).flatMap((c) => c.media ?? []));
  const ownMedia = (task.media ?? []).filter((m) => !inComments.has(m.id));

  return (
    <div className="am-task-page">
      <title>{`${task.key}: ${task.title} · Agent Manager Delux`}</title>
      <Group justify="space-between" mb="md">
        {backLink}
        <UpdatedAgo updatedAt={poll.updatedAt} error={poll.error} />
      </Group>

      <Code className="am-task-key" mb={6} display="inline-block">
        {task.key}
      </Code>

      {editing ? (
        <Paper withBorder radius="md" p="md" mb="lg">
          <Stack gap="sm">
            <TextInput label="Title" value={draft.title} maxLength={TASK_LIMITS.titleLength} onChange={(e) => setDraft({ ...draft, title: e.currentTarget.value })} data-autofocus autoFocus />
            <Textarea label="Description" description="Markdown" autosize minRows={8} maxRows={30} value={draft.body} maxLength={TASK_LIMITS.bodyLength} onChange={(e) => setDraft({ ...draft, body: e.currentTarget.value })} onPaste={pasteImages(addPictures, saving)} />
            <PictureRow pictures={pictures} onAdd={addPictures} onRemove={removePicture} disabled={saving} hint="Paste a screenshot into the description, or:" />
            <Group grow>
              <Autocomplete label="Sprint or group" data={groups} value={draft.group} maxLength={TASK_LIMITS.groupLength} onChange={(v) => setDraft({ ...draft, group: v })} />
              <Select label="Kind of work" data={[...WORK_TYPES]} value={draft.type || null} clearable onChange={(v) => setDraft({ ...draft, type: (v ?? '') as WorkType | '' })} />
            </Group>
            <TextInput label="Note" description="What it's waiting on, or what's left" value={draft.note} maxLength={TASK_LIMITS.noteLength} onChange={(e) => setDraft({ ...draft, note: e.currentTarget.value })} />
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button
                loading={saving}
                disabled={!draft.title.trim()}
                onClick={() => void saveEdit()}
              >
                Save
              </Button>
            </Group>
          </Stack>
        </Paper>
      ) : (
        <Group justify="space-between" align="flex-start" mb="md">
          <Title order={1} size="h2" style={{ flex: '1 1 280px', minWidth: 0 }} td={task.status === 'dropped' ? 'line-through' : undefined}>
            {task.title}
          </Title>
          <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
            <StartTaskButton task={task} starts={starts} loop={startLoop} sessions={sessions} onStarted={onStarted} />
            <Button variant="default" leftSection={<IconPencil size={16} />} onClick={() => startEditing(task)}>
              Edit
            </Button>
          </Group>
        </Group>
      )}

      <Grid gutter="xl">
        <Grid.Col span={{ base: 12, md: 8 }}>
          <Stack gap="lg">
            {task && stopped.length > 0 && (
              <BlockedSessions
                only={stopped.map((b) => b.id)}
                mb="0"
                title={isOpenStatus(task.status) ? `${task.key} is stopped, waiting on you` : `Marked ${TASK_STATUS_LABEL[task.status]}, but a session on it is stopped, waiting on you`}
                onChange={agentsPoll.refresh}
              />
            )}
            {stopped.length === 0 && !isOpenStatus(task.status) && sessions.some((s) => s.effectiveState === 'working') && (
              <Text size="sm" c="blue">
                Marked {TASK_STATUS_LABEL[task.status]}, but {sessions.find((s) => s.effectiveState === 'working')!.name} is still working on it.
              </Text>
            )}
            <StartTaskStatus task={task} starts={starts} sessions={sessions} onStarted={onStarted} />
            <SegmentedControl
              fullWidth
              value={task.status}
              disabled={saving}
              onChange={(v) => (v === 'hold' ? setHolding(true) : save({ status: v as TaskStatus }))}
              data={TASK_STATUSES.map((s) => ({ value: s, label: TASK_STATUS_LABEL[s] }))}
              color={TASK_COLOR[task.status]}
              aria-label="Status"
            />
            {waitsOn.length > 0 && (
              <Text size="sm" c="orange">
                Waits for{' '}
                {waitsOn.map((t, i) => (
                  <span key={t.key}>
                    {i > 0 && ', '}
                    <Anchor component={Link} to={taskPath(task.project, t.key)} inherit>
                      {t.key}
                    </Anchor>
                  </span>
                ))}
                : loops leave it until {waitsOn.length === 1 ? "that's" : 'those are'} done.
              </Text>
            )}
            <HoldReason taskKey={holding ? task.key : null} onCancel={() => setHolding(false)} onHold={async (note) => {
              setHolding(false);
              await save({ status: 'hold', note }, `${task.key} is on hold`);
            }} />
            {task.note && (
              <Paper withBorder p="sm" radius="md" className="am-task-note" data-status={task.status}>
                {task.status === 'hold' && (
                  <Text size="xs" fw={600} c="yellow.8">
                    Hold reason
                  </Text>
                )}
                <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                  {awaited ? (
                    <>
                      {awaited.before}
                      <Anchor component={Link} to={`/feedback?id=${encodeURIComponent(awaited.id)}`} state={flashState([`feedback-${awaited.id}`])} inherit>
                        {awaited.title}
                      </Anchor>
                      {awaited.after}
                    </>
                  ) : (
                    task.note
                  )}
                </Text>
              </Paper>
            )}
            {!editing && (
              <Paper withBorder radius="md" p="lg">
                {task.body ? (
                  <Typography className="am-markdown">
                    <Markdown remarkPlugins={[remarkGfm]} skipHtml>
                      {task.body}
                    </Markdown>
                  </Typography>
                ) : (
                  <Text size="sm" c="dimmed">
                    No description.{' '}
                    <Anchor component="button" type="button" size="sm" onClick={() => startEditing(task)}>
                      Add one
                    </Anchor>
                  </Text>
                )}
                {ownMedia.length > 0 && (
                  <Box mt="md">
                    <MediaStrip items={ownMedia} mediaUrl={(mediaId) => taskMediaUrl(task.project, task.key, mediaId)} captions={{}} />
                  </Box>
                )}
              </Paper>
            )}
            {!editing && feedback.length > 0 && <TaskFeedbackPanel key={task.id} items={feedback} />}
            {!editing && commits.length > 0 && <TaskCommits commits={commits} taskKey={task.key} />}
            {!editing && (
              <TaskComments
                task={task}
                sessions={commentTo}
                onRefresh={poll.refresh}
                onPosted={(t) => {
                  setSaved(t);
                  poll.refresh();
                }}
              />
            )}
          </Stack>
        </Grid.Col>

        <Grid.Col span={{ base: 12, md: 4 }}>
          <Stack gap="lg">
            <Paper withBorder radius="md" p="md">
              <Stack gap="md">
                <Detail label="Project">
                  <Select
                    aria-label="Project"
                    size="xs"
                    data={projects}
                    value={task.project}
                    disabled={saving}
                    allowDeselect={false}
                    searchable
                    onChange={(v) => v && void moveTo(v)}
                  />
                </Detail>
                <Detail label="Priority">
                  <Select
                    aria-label="Priority"
                    size="xs"
                    data={TASK_PRIORITIES.map((p) => ({ value: p, label: TASK_PRIORITY_LABEL[p] }))}
                    value={task.priority ?? 'normal'}
                    disabled={saving}
                    allowDeselect={false}
                    onChange={(v) => v && v !== (task.priority ?? 'normal') && save({ priority: v as TaskPriority })}
                  />
                </Detail>
                <Detail label="Effort">
                  <Select
                    aria-label="Effort points"
                    size="xs"
                    placeholder="Not set: counts 0 points"
                    data={TASK_POINTS.map((p) => ({ value: String(p), label: TASK_POINTS_ABOUT[p] }))}
                    value={task.points ? String(task.points) : null}
                    leftSection={task.points ? <EffortBadge points={task.points} guessed={task.pointsGuessed} /> : undefined}
                    renderOption={({ option }) => (
                      <Group gap={8} wrap="nowrap">
                        <EffortBadge points={Number(option.value) as TaskPoints} />
                        <span>{TASK_POINTS_ABOUT[Number(option.value) as TaskPoints]}</span>
                      </Group>
                    )}
                    disabled={saving}
                    allowDeselect={false}
                    onChange={(v) => v && (Number(v) !== task.points || task.pointsGuessed) && save({ points: Number(v) as TaskPoints })}
                  />
                  {task.pointsGuessed && (
                    <Text size="xs" c="dimmed" mt={4}>
                      A guess from its title and description. Pick the points it is to replace it.
                    </Text>
                  )}
                </Detail>
                <Detail label="Level">
                  <Select
                    aria-label="Level"
                    size="xs"
                    data={[
                      { value: '', label: `Suggested: ${TASK_LEVEL_LABEL[suggestedLevel(task).level]}` },
                      ...TASK_LEVELS.map((l) => ({ value: l, label: `${TASK_LEVEL_LABEL[l]} · ${TASK_LEVEL_ENGINE[l].label}` })),
                    ]}
                    value={task.level ?? ''}
                    disabled={saving}
                    allowDeselect={false}
                    onChange={(v) => v !== null && v !== (task.level ?? '') && save({ level: (v || null) as TaskLevel })}
                  />
                  <Text size="xs" c="dimmed" mt={4}>
                    {task.level ? 'You picked it: it stays until you change it.' : `${TASK_LEVEL_LABEL[suggestedLevel(task).level]} because ${suggestedLevel(task).why}.`}
                    {task.ranAt?.length ? ` Its sub-agents ran on ${[...new Set(task.ranAt.map((e) => `${e.model}${e.effort ? ` at ${e.effort} effort` : ''}`))].join(', ')}.` : ''}
                  </Text>
                </Detail>
                <Detail label="On it now">
                  {sessions.length > 0 ? (
                    <Group gap={6}>
                      {sessions.map((s) => (
                        <SessionPill key={s.id} agent={s} />
                      ))}
                    </Group>
                  ) : (
                    <Text size="sm" c="dimmed">
                      Nobody
                    </Text>
                  )}
                </Detail>
                {(workers.length > 0 || task.loop) && (
                  <Detail label={task.status === 'done' ? 'Done by' : task.status === 'doing' || task.status === 'blocked' ? 'Worked on by' : 'Loop'}>
                    {workers.length > 0 ? (
                      <Group gap={6}>
                        {workers.map((w, i) => (
                          <LoopTag
                            key={w.loop.id}
                            loop={w.loop}
                            label={loopName(w.loop)}
                            variant={i === 0 ? 'light' : 'outline'}
                            tip={w.work ? `Its run finished, ${new Date(w.work.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}: ${w.work.title}` : `Open ${loopName(w.loop)} on the Loops tab`}
                          />
                        ))}
                      </Group>
                    ) : (
                      <Text size="sm" fw={500}>
                        {task.loop}
                      </Text>
                    )}
                  </Detail>
                )}
                {task.engines && (
                  <Detail label="Ran at">
                    <Text size="sm">{task.engines.map(engineLabel).join(', ')}</Text>
                  </Detail>
                )}
                {queuedIn && task.status !== 'done' && task.status !== 'dropped' && (
                  <Detail label="Queue">
                    <Group gap={6} wrap="wrap">
                      <LoopTag loop={queuedIn.loop} label={loopName(queuedIn.loop)} tip={`Open ${loopName(queuedIn.loop)} on the Loops tab: its card shows its queue`} />
                      <Text size="sm">
                        {ordinal(queuedIn.place)} of {queuedIn.of} in its queue, queued by {queuedIn.item.by === 'owner' ? 'you' : queuedIn.item.by} <RelativeTime iso={queuedIn.item.at} inherit />
                      </Text>
                    </Group>
                  </Detail>
                )}
                {(task.group || task.type) && (
                  <Group gap="xl">
                    {task.group && (
                      <Detail label="Sprint or group">
                        <Badge variant="default" radius="sm">
                          {task.group}
                        </Badge>
                      </Detail>
                    )}
                    {task.type && (
                      <Detail label="Kind of work">
                        <Badge variant="outline" color="gray" radius="sm">
                          {task.type}
                        </Badge>
                      </Detail>
                    )}
                  </Group>
                )}
                {task.commit && (
                  <Detail label={commits.length > 1 ? 'Last linked commit' : 'Commit'}>
                    <Text size="sm">
                      {task.commitUrl ? (
                        <Anchor href={task.commitUrl} target="_blank" rel="noreferrer">
                          <Code fz="xs">{task.commit.slice(0, 7)}</Code>
                        </Anchor>
                      ) : (
                        <Code fz="xs">{task.commit.slice(0, 7)}</Code>
                      )}{' '}
                      <Text span size="xs" c="dimmed">
                        (the work: <Code fz="xs">git show {task.commit.slice(0, 7)}</Code>)
                      </Text>
                    </Text>
                  </Detail>
                )}
                <Detail label="Added">
                  <Text size="sm">
                    <RelativeTime iso={task.createdAt} inherit />
                    {task.keyName ? ` by ${task.keyName}` : ' by you'}
                    {task.source && (
                      <>
                        {' '}
                        from <Code fz="xs">{task.source}</Code>
                      </>
                    )}
                  </Text>
                </Detail>
                <Text size="xs" c="dimmed">
                  Agents start it with <Code fz="xs">agentctl story "{task.key}: …"</Code>
                </Text>
              </Stack>
            </Paper>

            <DependsOn task={task} board={board} saving={saving} onChange={(depend, undepend, done) => saveLinks({ depend, undepend }, done)} />

            <RelatedTasks
              task={task}
              board={board}
              saving={saving}
              onChange={(relate, unrelate, done) => saveLinks({ relate, unrelate }, done)}
            />

            {task.history.length > 0 && (
              <Box>
                <Title order={2} size="h5" mb="xs">
                  History
                </Title>
                <Timeline bulletSize={12} lineWidth={2} active={task.history.length - 1}>
                  {[...task.history].reverse().map((step, i) => (
                    <Timeline.Item key={`${step.at}-${i}`} color={TASK_COLOR[step.status]} title={<Text size="sm">{TASK_STATUS_LABEL[step.status]}</Text>}>
                      <Text size="xs" c="dimmed">
                        {byWho(step.by, loopOf)} · <RelativeTime iso={step.at} inherit />
                      </Text>
                      {step.note && <Text size="xs">{step.note}</Text>}
                    </Timeline.Item>
                  ))}
                </Timeline>
              </Box>
            )}

            {!editing && (
              <Group justify="flex-start" gap="xs">
                {confirmDelete ? (
                  <>
                    <Text size="sm">Delete {task.key} for good?</Text>
                    <Button size="xs" variant="default" onClick={() => setConfirmDelete(false)}>
                      Keep it
                    </Button>
                    <Button size="xs" color="red" onClick={remove}>
                      Delete
                    </Button>
                  </>
                ) : (
                  <Button size="xs" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={() => setConfirmDelete(true)}>
                    Delete task
                  </Button>
                )}
              </Group>
            )}
          </Stack>
        </Grid.Col>
      </Grid>
    </div>
  );
}

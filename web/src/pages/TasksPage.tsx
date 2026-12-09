// Tasks: each project's backlog as a board (New, In progress, Done), kept here instead of task files
// in folders. Agents add and move tasks with agentctl tasks; you can too: drag a card to another
// column, or open it to change its status, edit it or delete it. A session whose story starts with a
// task's key ("O-008: ...") shows on that card while it works, and a project tile shows how far its
// backlog has got (in Metrics, the period's tasks only). The project, search and sprint filter live
// in the URL; ?task=<key> opens one.

import {
  TASK_LIMITS,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABEL,
  TASK_STATUSES,
  TASK_STATUS_LABEL,
  WORK_TYPES,
  type AgentView,
  type LoopsResponse,
  type TaskEffortResponse,
  type Task,
  type TaskComment,
  type TaskPriority,
  type TaskStatus,
  type TaskSummary,
  type WorkType,
} from '@agent-manager-delux/shared';
import {
  ActionIcon,
  Anchor,
  Autocomplete,
  Badge,
  Box,
  Button,
  Code,
  Drawer,
  Group,
  Menu,
  Modal,
  Paper,
  Progress,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  Timeline,
  Title,
  Tooltip,
  Typography,
  UnstyledButton,
} from '@mantine/core';
import { IconChartBar, IconDots, IconGripVertical, IconLayoutKanban, IconMessageCircle, IconPencil, IconPlus, IconSearch, IconSend, IconTrash, IconX } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import Markdown from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';
import { DebouncedTextInput } from '../components/DebouncedTextInput';
import { FilterBar } from '../components/FilterBar';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { TaskMetrics } from '../components/TaskMetrics';
import { ProjectReviewButton } from '../components/TaskProjectReview';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { api } from '../lib/api';
import { formatAbsolute, formatStamp, useAgo } from '../lib/time';
import { agentPath, plural, STATE_COLOR, STATE_LABEL } from '../lib/labels';
import { notifyError, notifyInfo, notifySuccess } from '../lib/notify';
import {
  COLUMNS,
  PRIORITY_COLOR,
  TASK_COLOR,
  nextPriority,
  draftTask,
  columnOf,
  columnTasks,
  groupsOf,
  matchesSearch,
  projectSessions as projectSessionsOf,
  sessionsOnTasks,
  summarizeProjects,
  taskRef,
  type ColumnId,
  type ProjectSummary,
} from '../lib/tasks';
import { DEFAULT_TASK_PERIOD, hasTopic, periodStart, TASK_PERIODS, taskMetrics } from '../lib/taskMetrics';
import { taskLoopMetrics } from '../lib/taskLoops';
import { usePolling } from '../lib/usePolling';
import { useUrlState } from '../lib/urlState';
import './TasksPage.css';

const POLL_MS = 30_000;
/** Done cards shown before "Show all". */
const DONE_SHOWN = 15;
const DRAG_TYPE = 'application/x-am-task';
/** A priority clicked on a card is saved once the clicks have stopped this long. */
const PRIORITY_SAVE_MS = 800;

const loadTasks = (signal: AbortSignal) => api.tasks(signal);
const loadLoops = (signal: AbortSignal): Promise<LoopsResponse | null> => api.loops(signal);
const noLoops = async (): Promise<LoopsResponse | null> => null;
/** Loops change slower than the board, and their list is big: the Metrics view loads them less often. */
const LOOPS_POLL_MS = 60_000;
const loadAgents = (signal: AbortSignal) => api.agents(2, signal);
/** Agent time reads every request of the period: the Metrics view asks for it now and then. */
const EFFORT_POLL_MS = 5 * 60_000;
const noEffort = async (): Promise<TaskEffortResponse | null> => null;

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
const byWho = (by: string) => (by === 'owner' ? 'You' : by);

// ---- Projects ----

/** A project's tile: its tasks of all time, or with `periodText`, only those touched in that period (summarizeProjects). */
function ProjectTile({ project, selected, onSelect, periodText }: { project: ProjectSummary; selected: boolean; onSelect: () => void; periodText?: string }) {
  const { counts } = project;
  const counted = project.total - counts.dropped;
  const pct = (n: number) => (counted ? (n / counted) * 100 : 0);
  const line =
    periodText && counted === 0 ? (
      `Nothing in the last ${periodText}`
    ) : (
      <>
        {counts.done}/{counted} done · {counts.doing + counts.blocked} going · {counts.new} new
      </>
    );
  return (
    <UnstyledButton className="am-task-project" data-selected={selected || undefined} onClick={onSelect} aria-pressed={selected}>
      <Group justify="space-between" gap={6} wrap="nowrap">
        <Text fw={600} size="sm" truncate>
          {project.name}
        </Text>
        {project.live > 0 && (
          <Tooltip label={`${plural(project.live, 'task')} being worked on now`}>
            <span className="am-task-live-dot" aria-label={`${project.live} being worked on`} />
          </Tooltip>
        )}
      </Group>
      <Progress.Root size={6} mt={8} aria-label={`${Math.round(project.progress * 100)}% done`}>
        <Progress.Section value={pct(counts.done)} color={TASK_COLOR.done} />
        <Progress.Section value={pct(counts.doing)} color={TASK_COLOR.doing} />
        <Progress.Section value={pct(counts.blocked)} color={TASK_COLOR.blocked} />
      </Progress.Root>
      {periodText ? (
        <Tooltip label={`Tasks added, started, finished or changed in the last ${periodText}, and ones being worked on now, by where they are now`} multiline maw={300} openDelay={400}>
          <Text size="xs" c="dimmed" mt={6}>
            {line}
          </Text>
        </Tooltip>
      ) : (
        <Text size="xs" c="dimmed" mt={6}>
          {line}
        </Text>
      )}
    </UnstyledButton>
  );
}

// ---- Cards ----

function SessionPill({ agent }: { agent: AgentView }) {
  const color = STATE_COLOR[agent.effectiveState];
  return (
    <Tooltip label={`${agent.name} on ${agent.machine}: ${STATE_LABEL[agent.effectiveState]}${agent.activity ? `. ${agent.activity}` : ''}`} multiline maw={320}>
      <Anchor
        component={Link}
        to={agentPath(agent.id)}
        className="am-task-session"
        data-state={agent.effectiveState}
        style={{ '--am-session-color': `var(--mantine-color-${color}-filled)` } as CSSProperties}
        onClick={(e) => e.stopPropagation()}
        draggable={false}
      >
        <span className="am-task-session-dot" />
        {agent.name}
      </Anchor>
    </Tooltip>
  );
}

function MoveMenu({ task, onMove }: { task: TaskSummary; onMove: (status: TaskStatus) => void }) {
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`Move ${task.key}`} onClick={(e) => e.stopPropagation()}>
          <IconDots size={16} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
        <Menu.Label>Move to</Menu.Label>
        {TASK_STATUSES.map((s) => (
          <Menu.Item key={s} disabled={s === task.status} onClick={() => onMove(s)} leftSection={<span className="am-task-swatch" style={{ background: `var(--mantine-color-${TASK_COLOR[s]}-filled)` }} />}>
            {TASK_STATUS_LABEL[s]}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

/** A card's priority, always shown: a click steps it on (Low, Medium, High). */
function PriorityTag({ task, onPriority }: { task: TaskSummary; onPriority: (p: TaskPriority) => void }) {
  const p = task.priority ?? 'normal';
  const next = nextPriority(p);
  return (
    <Tooltip label={`${TASK_PRIORITY_LABEL[p]} priority: click for ${TASK_PRIORITY_LABEL[next]}`} openDelay={400}>
      <Badge
        component="button"
        type="button"
        size="xs"
        radius="sm"
        color={PRIORITY_COLOR[p] ?? 'gray'}
        variant={p === 'low' ? 'outline' : p === 'normal' ? 'default' : 'light'}
        className="am-task-priority"
        data-priority={p}
        aria-label={`${task.key}: ${TASK_PRIORITY_LABEL[p]} priority. Set it to ${TASK_PRIORITY_LABEL[next]}`}
        onClick={(e: MouseEvent) => {
          e.stopPropagation();
          onPriority(next);
        }}
        onKeyDown={(e: KeyboardEvent) => e.stopPropagation()}
      >
        {TASK_PRIORITY_LABEL[p]}
      </Badge>
    </Tooltip>
  );
}

function TaskCard({
  task,
  sessions,
  onOpen,
  onMove,
  onPriority,
  dragging,
  onDragStart,
  onDragEnd,
}: {
  task: TaskSummary;
  sessions: AgentView[];
  onOpen: () => void;
  onMove: (status: TaskStatus) => void;
  onPriority: (p: TaskPriority) => void;
  dragging: boolean;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
}) {
  const working = sessions.some((s) => s.effectiveState === 'working');
  return (
    <div
      className="am-task-card"
      data-status={task.status}
      data-working={working || undefined}
      data-dragging={dragging || undefined}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      onKeyDown={(e) => {
        // Not when the key went to the menu button or a session link inside the card.
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`${task.key}: ${task.title}, ${TASK_STATUS_LABEL[task.status]}`}
    >
      <Group justify="space-between" gap={4} wrap="nowrap" align="center">
        <Group gap={4} wrap="nowrap" style={{ minWidth: 0 }}>
          <IconGripVertical size={14} className="am-task-grip" aria-hidden />
          <Code className="am-task-key">{task.key}</Code>
          {task.status === 'blocked' && (
            <Badge size="xs" color="red" variant="light">
              Blocked
            </Badge>
          )}
          {task.status === 'dropped' && (
            <Badge size="xs" color="gray" variant="light">
              Dropped
            </Badge>
          )}
          <PriorityTag task={task} onPriority={onPriority} />
        </Group>
        <MoveMenu task={task} onMove={onMove} />
      </Group>
      <Text size="sm" fw={500} lineClamp={3} mt={4} td={task.status === 'dropped' ? 'line-through' : undefined}>
        {task.title}
      </Text>
      {task.status === 'blocked' && task.note && (
        <Text size="xs" c="red" mt={4} lineClamp={2}>
          {task.note}
        </Text>
      )}
      {sessions.length > 0 && (
        <Group gap={4} mt={6}>
          {sessions.map((s) => (
            <SessionPill key={s.id} agent={s} />
          ))}
        </Group>
      )}
      {(task.group || task.type || (task.commentCount ?? 0) > 0) && (
        <Group gap={6} mt={6} wrap="wrap" align="center">
          {task.group && (
            <Badge size="xs" variant="default" radius="sm" className="am-task-group" title={task.group}>
              {task.group}
            </Badge>
          )}
          {task.type && (
            <Badge size="xs" variant="outline" color="gray" radius="sm">
              {task.type}
            </Badge>
          )}
          {(task.commentCount ?? 0) > 0 && (
            <Tooltip label={task.openComments ? `${plural(task.openComments, 'comment')} of yours waiting for an answer` : `${plural(task.commentCount!, 'comment')}, all answered`}>
              <Badge
                size="xs"
                radius="sm"
                variant={task.openComments ? 'filled' : 'light'}
                color={task.openComments ? 'blue' : 'gray'}
                leftSection={<IconMessageCircle size={11} />}
                className="am-task-comment-count"
                data-open={task.openComments ? true : undefined}
              >
                {task.commentCount}
              </Badge>
            </Tooltip>
          )}
        </Group>
      )}
      <Group gap={12} mt={6} wrap="wrap">
        <Stamp label="Created" iso={task.createdAt} />
        <Stamp label="Modified" iso={task.updatedAt} />
      </Group>
    </div>
  );
}

/** How long ago, for a stamp's tooltip: only counts while the tooltip is open. */
function StampTip({ iso }: { iso: string }) {
  return (
    <>
      {formatAbsolute(iso)} · {useAgo(iso)}
    </>
  );
}

/** "Created Dec 8, 2:05 PM" on a card; the full time and how long ago on hover. */
function Stamp({ label, iso }: { label: string; iso: string }) {
  const stamp = formatStamp(iso);
  if (!stamp) return null;
  return (
    <Tooltip label={<StampTip iso={iso} />} openDelay={300}>
      <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
        {label} <time dateTime={iso}>{stamp}</time>
      </Text>
    </Tooltip>
  );
}

// ---- The board ----

function Column({
  id,
  label,
  tasks,
  on,
  dragId,
  setDragId,
  onOpen,
  onMove,
  onPriority,
}: {
  id: ColumnId;
  label: string;
  tasks: TaskSummary[];
  on: Map<string, AgentView[]>;
  dragId: string | null;
  setDragId: (id: string | null) => void;
  onOpen: (t: TaskSummary) => void;
  onMove: (t: TaskSummary, status: TaskStatus) => void;
  onPriority: (t: TaskSummary, p: TaskPriority) => void;
}) {
  const [over, setOver] = useState(false);
  const [all, setAll] = useState(false);
  const shown = id === 'done' && !all ? tasks.slice(0, DONE_SHOWN) : tasks;
  const target: TaskStatus = id;
  const blocked = id === 'doing' ? tasks.filter((t) => t.status === 'blocked').length : 0;
  return (
    <Paper
      className="am-task-column"
      data-column={id}
      data-over={over || undefined}
      withBorder
      radius="lg"
      onDragOver={(e) => {
        if (!dragId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const taskId = e.dataTransfer.getData(DRAG_TYPE) || dragId;
        // Dropped back on its own column: nothing changes.
        if (!taskId || tasks.some((t) => t.id === taskId)) return;
        onMove({ id: taskId } as TaskSummary, target);
      }}
      style={{ '--am-column-color': `var(--mantine-color-${TASK_COLOR[target]}-filled)` } as CSSProperties}
    >
      <Group justify="space-between" mb="sm" px={4}>
        <Group gap={8}>
          <span className="am-task-column-dot" />
          <Title order={2} size="h5">
            {label}
          </Title>
          <Badge variant="light" color={TASK_COLOR[target]} size="sm">
            {tasks.length}
          </Badge>
          {blocked > 0 && (
            <Badge variant="light" color="red" size="sm">
              {blocked} blocked
            </Badge>
          )}
        </Group>
      </Group>
      <Stack gap={8} className="am-task-stack">
        {shown.map((t) => (
          <TaskCard
            key={t.id}
            task={t}
            sessions={on.get(taskRef(t.project, t.key)) ?? []}
            onOpen={() => onOpen(t)}
            onMove={(s) => onMove(t, s)}
            onPriority={(p) => onPriority(t, p)}
            dragging={dragId === t.id}
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_TYPE, t.id);
              e.dataTransfer.effectAllowed = 'move';
              setDragId(t.id);
            }}
            onDragEnd={() => setDragId(null)}
          />
        ))}
        {tasks.length === 0 && (
          <Text size="sm" c="dimmed" ta="center" py="lg" className="am-task-empty">
            {dragId ? 'Drop here' : id === 'new' ? 'Nothing waiting' : id === 'doing' ? 'Nothing in progress' : 'Nothing done yet'}
          </Text>
        )}
        {id === 'done' && tasks.length > DONE_SHOWN && (
          <Button variant="subtle" size="xs" onClick={() => setAll((a) => !a)}>
            {all ? 'Show the latest only' : `Show all ${tasks.length}`}
          </Button>
        )}
      </Stack>
    </Paper>
  );
}

// ---- Comments ----

const AUTO = 'auto';

/** Where one of your comments got to: which session has it, whether it answered. */
function commentStatus(c: TaskComment): string {
  if (c.answeredAt) return `Answered by ${c.answeredBy ?? 'an agent'}`;
  if (c.deliveredAt) return `Sent to ${c.sentToName ?? 'an agent'}`;
  return 'Waiting for an agent to start on the task';
}

/**
 * The task's comments, oldest first, as a conversation: yours on the right, agents' on the left.
 * Yours goes into an agent's session: the one on the task (or that last changed it) unless you pick one.
 */
function TaskComments({ task, sessions, onPosted }: { task: Task; sessions: AgentView[]; onPosted: (t: Task) => void }) {
  const [text, setText] = useState('');
  const [to, setTo] = useState<string>(AUTO);
  const [sending, setSending] = useState(false);
  const comments = task.comments ?? [];
  const thread = useRef<HTMLDivElement>(null);
  // The newest is at the bottom: show it when the task opens and when one comes in.
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [task.id, comments.length]);
  // A session picked that has stopped since falls back to automatic.
  const target = to !== AUTO && sessions.some((s) => s.id === to) ? to : AUTO;

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const res = await api.commentOnTask({ id: task.id, text: body, ...(target !== AUTO ? { to: target } : {}) });
      setText('');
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
      <Text size="sm" fw={600} mb="xs">
        Comments{comments.length > 0 && ` (${comments.length})`}
      </Text>
      {comments.length > 0 && (
        <Stack gap={8} mb="sm" className="am-task-comments" ref={thread}>
          {comments.map((c) => (
            <div key={c.id} className="am-task-comment" data-by={c.byAgent ? 'agent' : 'person'} data-open={(!c.byAgent && !c.answeredAt) || undefined}>
              <Group gap={6} justify="space-between" wrap="nowrap">
                <Text size="xs" fw={600} truncate>
                  {c.byAgent ? c.from : 'You'}
                </Text>
                <RelativeTime iso={c.at} size="xs" c="dimmed" />
              </Group>
              <Typography className="am-markdown" fz="sm">
                <Markdown remarkPlugins={[remarkGfm]} skipHtml>
                  {c.text}
                </Markdown>
              </Typography>
              {!c.byAgent && (
                <Text size="xs" c="dimmed">
                  {commentStatus(c)}
                </Text>
              )}
            </div>
          ))}
        </Stack>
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
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send();
            }
          }}
          aria-label={`Comment on ${task.key}`}
        />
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
            <Button size="xs" leftSection={<IconSend size={14} />} loading={sending} disabled={!text.trim()} onClick={() => void send()}>
              Send
            </Button>
          </Tooltip>
        </Group>
      </Stack>
    </Box>
  );
}

// ---- One task ----

function TaskDrawer({
  summary,
  sessions,
  projectSessions,
  groups,
  onClose,
  onChanged,
}: {
  summary: TaskSummary | null;
  sessions: AgentView[];
  /** The project's running sessions, to send a comment to. */
  projectSessions: AgentView[];
  groups: string[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [task, setTask] = useState<Task | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: '', body: '', group: '', type: '' as WorkType | '', note: '' });
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const id = summary?.id ?? null;
  const version = summary?.updatedAt;
  const editingRef = useRef(editing);
  editingRef.current = editing;

  useEffect(() => {
    setEditing(false);
    setConfirmDelete(false);
    if (!id) setTask(null);
  }, [id]);

  // Loaded when it opens, and again when the list shows it changed (an agent moved it), unless
  // you're editing it.
  useEffect(() => {
    if (!id || editingRef.current) return;
    const controller = new AbortController();
    api
      .task(id, controller.signal)
      .then((r) => setTask(r.task))
      .catch((e) => {
        if (!controller.signal.aborted) notifyError(e, "Couldn't load the task");
      });
    return () => controller.abort();
  }, [id, version]);

  const shown: Task | null = task && task.id === id ? task : null;

  async function save(change: Partial<Pick<Task, 'title' | 'body' | 'group' | 'type' | 'note' | 'status' | 'priority'>>, done?: string) {
    if (!shown) return;
    setSaving(true);
    try {
      const res = await api.saveTask({ project: shown.project, key: shown.key, ...change });
      setTask(res.stored);
      setEditing(false);
      onChanged();
      if (done) notifySuccess(done);
    } catch (e) {
      notifyError(e, "Couldn't save the task");
    } finally {
      setSaving(false);
    }
  }

  function startEditing(t: Task) {
    setDraft({ title: t.title, body: t.body ?? '', group: t.group ?? '', type: t.type ?? '', note: t.note ?? '' });
    setEditing(true);
  }

  async function remove() {
    if (!shown) return;
    try {
      await api.deleteTask(shown.id);
      notifySuccess(`Deleted ${shown.key}`);
      onChanged();
      onClose();
    } catch (e) {
      notifyError(e, "Couldn't delete the task");
    }
  }

  const head = shown ?? summary;
  return (
    <Drawer
      opened={Boolean(summary)}
      onClose={onClose}
      position="right"
      size="lg"
      title={
        head && (
          <Group gap={8}>
            <Code className="am-task-key">{head.key}</Code>
            <Text size="sm" c="dimmed">
              {head.project}
            </Text>
          </Group>
        )
      }
    >
      {head && (
        <Stack gap="md">
          {editing && shown ? (
            <Stack gap="sm">
              <TextInput label="Title" value={draft.title} maxLength={TASK_LIMITS.titleLength} onChange={(e) => setDraft({ ...draft, title: e.currentTarget.value })} data-autofocus />
              <Textarea label="Description" description="Markdown" autosize minRows={6} maxRows={20} value={draft.body} maxLength={TASK_LIMITS.bodyLength} onChange={(e) => setDraft({ ...draft, body: e.currentTarget.value })} />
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
                  onClick={() =>
                    save({
                      title: draft.title.trim(),
                      body: draft.body.trim() || null,
                      group: draft.group.trim() || null,
                      type: draft.type || null,
                      note: draft.note.trim() || null,
                    })
                  }
                >
                  Save
                </Button>
              </Group>
            </Stack>
          ) : (
            <>
              <Group justify="space-between" align="flex-start" wrap="nowrap">
                <Title order={2} size="h3">
                  {head.title}
                </Title>
                {shown && (
                  <Tooltip label="Edit">
                    <ActionIcon variant="subtle" onClick={() => startEditing(shown)} aria-label="Edit the task">
                      <IconPencil size={18} />
                    </ActionIcon>
                  </Tooltip>
                )}
              </Group>
              <SegmentedControl
                fullWidth
                size="xs"
                value={head.status}
                disabled={!shown || saving}
                onChange={(v) => save({ status: v as TaskStatus })}
                data={TASK_STATUSES.map((s) => ({ value: s, label: TASK_STATUS_LABEL[s] }))}
                color={TASK_COLOR[head.status]}
              />
              <Group gap={6}>
                <Select
                  aria-label="Priority"
                  size="xs"
                  w={140}
                  data={TASK_PRIORITIES.map((p) => ({ value: p, label: `${TASK_PRIORITY_LABEL[p]} priority` }))}
                  value={head.priority ?? 'normal'}
                  disabled={!shown || saving}
                  allowDeselect={false}
                  onChange={(v) => v && v !== (head.priority ?? 'normal') && save({ priority: v as TaskPriority })}
                />
                {head.group && (
                  <Badge variant="default" radius="sm">
                    {head.group}
                  </Badge>
                )}
                {head.type && (
                  <Badge variant="outline" color="gray" radius="sm">
                    {head.type}
                  </Badge>
                )}
              </Group>
              {head.note && (
                <Paper withBorder p="xs" radius="md" className="am-task-note" data-status={head.status}>
                  <Text size="sm">{head.note}</Text>
                </Paper>
              )}
              {sessions.length > 0 && (
                <Group gap={6}>
                  <Text size="sm" c="dimmed">
                    On it now:
                  </Text>
                  {sessions.map((s) => (
                    <SessionPill key={s.id} agent={s} />
                  ))}
                </Group>
              )}
              {shown?.body ? (
                <Typography className="am-markdown" fz="sm">
                  <Markdown remarkPlugins={[remarkGfm]} skipHtml>
                    {shown.body}
                  </Markdown>
                </Typography>
              ) : (
                shown && (
                  <Text size="sm" c="dimmed">
                    No description.
                  </Text>
                )
              )}
            </>
          )}

          {shown && !editing && (
            <TaskComments
              task={shown}
              sessions={projectSessions}
              onPosted={(t) => {
                setTask(t);
                onChanged();
              }}
            />
          )}

          {shown && shown.history.length > 0 && (
            <Box>
              <Text size="sm" fw={600} mb="xs">
                History
              </Text>
              <Timeline bulletSize={12} lineWidth={2} active={shown.history.length - 1}>
                {[...shown.history].reverse().map((step, i) => (
                  <Timeline.Item key={`${step.at}-${i}`} color={TASK_COLOR[step.status]} title={<Text size="sm">{TASK_STATUS_LABEL[step.status]}</Text>}>
                    <Text size="xs" c="dimmed">
                      {byWho(step.by)} · <RelativeTime iso={step.at} inherit />
                    </Text>
                    {step.note && <Text size="xs">{step.note}</Text>}
                  </Timeline.Item>
                ))}
              </Timeline>
            </Box>
          )}

          {shown && (shown.loop || shown.commit) && (
            <Text size="sm">
              {shown.loop && (
                <>
                  Loop: <b>{shown.loop}</b>
                  {shown.commit ? ' · ' : ''}
                </>
              )}
              {shown.commit && (
                <>
                  Commit:{' '}
                  {shown.commitUrl ? (
                    <Anchor href={shown.commitUrl} target="_blank" rel="noreferrer">
                      <Code fz="xs">{shown.commit.slice(0, 7)}</Code>
                    </Anchor>
                  ) : (
                    <Code fz="xs">{shown.commit.slice(0, 7)}</Code>
                  )}{' '}
                  <Text span size="xs" c="dimmed">
                    (the work: <Code fz="xs">git show {shown.commit.slice(0, 7)}</Code>)
                  </Text>
                </>
              )}
            </Text>
          )}

          {shown && (
            <Text size="xs" c="dimmed">
              Added <RelativeTime iso={shown.createdAt} inherit />
              {shown.keyName ? ` by ${shown.keyName}` : ' by you'}
              {shown.source && (
                <>
                  {' '}
                  from <Code fz="xs">{shown.source}</Code>
                </>
              )}
              . Agents start it with <Code fz="xs">agentctl story "{shown.key}: …"</Code>
            </Text>
          )}

          {shown && !editing && (
            <Group justify="flex-end">
              {confirmDelete ? (
                <>
                  <Text size="sm">Delete {shown.key} for good?</Text>
                  <Button size="xs" variant="default" onClick={() => setConfirmDelete(false)}>
                    Keep it
                  </Button>
                  <Button size="xs" color="red" onClick={remove}>
                    Delete
                  </Button>
                </>
              ) : (
                <Button size="xs" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={() => setConfirmDelete(true)}>
                  Delete
                </Button>
              )}
            </Group>
          )}
        </Stack>
      )}
    </Drawer>
  );
}

// ---- A new task ----

function NewTask({ opened, onClose, project, projects, groups, onAdded }: { opened: boolean; onClose: () => void; project: string | null; projects: string[]; groups: string[]; onAdded: (t: Task) => void }) {
  const [text, setText] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (opened) {
      setText('');
      setPriority('normal');
    }
  }, [opened]);
  // What the text gives, shown as it's typed: the person sees how it was read before adding it.
  const draft = useMemo(() => draftTask(text, { project, projects, groups }), [text, project, projects, groups]);

  async function add() {
    if (!draft?.project || saving) return;
    setSaving(true);
    try {
      const res = await api.saveTask({
        project: draft.project,
        title: draft.title,
        create: true,
        ...(draft.key ? { key: draft.key } : {}),
        ...(draft.body ? { body: draft.body } : {}),
        ...(draft.group ? { group: draft.group } : {}),
        ...(draft.type ? { type: draft.type } : {}),
        ...(priority !== 'normal' ? { priority } : {}),
      });
      notifySuccess(`Added ${res.stored.key}`);
      onAdded(res.stored);
      onClose();
    } catch (e) {
      notifyError(e, "Couldn't add the task");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal opened={opened} onClose={onClose} title="New task" size="lg">
      <Stack gap="sm">
        <Textarea
          aria-label="The task"
          placeholder={'What needs doing? The first line is the title, the rest the description.\nSay "Kind: art" or "Group: Sprint 24" on a line of its own to set those.'}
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
                Adds to {draft.project ?? 'no project'} as {draft.key ?? 'the next T-number'}:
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
            Ctrl+Enter adds it. Agents pick it up with agentctl tasks list.
          </Text>
        )}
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
            <Button onClick={() => void add()} loading={saving} disabled={!draft?.project}>
              Add task
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}

// ---- The page ----

/** Every project's tasks together, as one tile: the Metrics view's default. */
function allProjectsSummary(projects: ProjectSummary[]): ProjectSummary {
  const counts = { new: 0, doing: 0, blocked: 0, done: 0, dropped: 0 } as Record<TaskStatus, number>;
  for (const p of projects) for (const s of TASK_STATUSES) counts[s] += p.counts[s];
  const total = projects.reduce((sum, p) => sum + p.total, 0);
  const counted = total - counts.dropped;
  return {
    name: 'All projects',
    total,
    counts,
    progress: counted ? counts.done / counted : 0,
    updatedAt: projects[0]?.updatedAt ?? '',
    live: projects.reduce((sum, p) => sum + p.live, 0),
  };
}

export function TasksPage() {
  const { params, update } = useUrlState();
  const { data, error, loading, updatedAt, refresh } = usePolling('tasks', loadTasks, { intervalMs: POLL_MS });
  const agentsPoll = usePolling('tasks:agents', loadAgents, { intervalMs: POLL_MS });
  /** Moves made here and not yet in a load: the board shows them at once. */
  const [moved, setMoved] = useState<Record<string, TaskStatus>>({});
  /** Priorities clicked here and not yet in a load, the same way. */
  const [prioritized, setPrioritized] = useState<Record<string, TaskPriority>>({});
  /** Each card's save waiting for the clicks on its tag to stop. */
  const prioritySaves = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [dragId, setDragId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const metricsView = params.get('view') === 'metrics';
  const period = TASK_PERIODS.find((p) => p.value === params.get('period')) ?? TASK_PERIODS.find((p) => p.value === DEFAULT_TASK_PERIOD)!;

  // A load that has the move drops it from the pending ones.
  useEffect(() => {
    if (!data) return;
    setMoved((m) => {
      const left = Object.fromEntries(Object.entries(m).filter(([id, s]) => data.tasks.find((t) => t.id === id)?.status !== s));
      return Object.keys(left).length === Object.keys(m).length ? m : left;
    });
  }, [data]);

  // A load that has the priority drops it too, unless more clicks are still to be saved.
  useEffect(() => {
    if (!data) return;
    setPrioritized((m) => {
      const left = Object.fromEntries(
        Object.entries(m).filter(([id, p]) => prioritySaves.current.has(id) || (data.tasks.find((t) => t.id === id)?.priority ?? 'normal') !== p),
      );
      return Object.keys(left).length === Object.keys(m).length ? m : left;
    });
  }, [data]);
  useEffect(() => {
    const saves = prioritySaves.current;
    return () => saves.forEach((timer) => clearTimeout(timer));
  }, []);

  const tasks = useMemo(
    () =>
      (data?.tasks ?? []).map((t) => {
        const status = moved[t.id];
        const priority = prioritized[t.id];
        return status || priority ? { ...t, ...(status ? { status } : {}), ...(priority ? { priority } : {}) } : t;
      }),
    [data, moved, prioritized],
  );
  const on = useMemo(() => sessionsOnTasks(agentsPoll.data?.agents ?? []), [agentsPoll.data]);
  // The Metrics view's tiles count the period's tasks; the board's, all of them.
  const projects = useMemo(() => {
    const now = Date.now();
    return summarizeProjects(tasks, on, metricsView ? { since: periodStart(Number(period.value), now), now } : undefined);
  }, [tasks, on, metricsView, period]);

  const wanted = params.get('project');
  const chosen = projects.find((p) => fold(p.name) === fold(wanted)) ?? null;
  // The board shows one project (the latest changed, when none is picked); Metrics can show them all.
  const project = metricsView ? chosen : (chosen ?? projects[0] ?? null);
  const allProjects = useMemo(() => allProjectsSummary(projects), [projects]);
  const search = params.get('q') ?? '';
  const group = params.get('group');
  const topic = params.get('topic');
  const showDropped = params.get('dropped') === '1';
  const openKey = params.get('task');
  const openIn = params.get('taskProject') ?? project?.name ?? null;

  const projectTasks = useMemo(() => (project ? tasks.filter((t) => fold(t.project) === fold(project.name)) : metricsView ? tasks : []), [tasks, project, metricsView]);
  const groups = useMemo(() => groupsOf(projectTasks), [projectTasks]);
  const filtered = useMemo(
    () => projectTasks.filter((t) => matchesSearch(t, search) && (!group || t.group === group) && (!topic || hasTopic(t.title, topic))),
    [projectTasks, search, group, topic],
  );
  const open = openKey ? (tasks.find((t) => t.key === openKey.toUpperCase() && (!openIn || fold(t.project) === fold(openIn))) ?? null) : null;
  const openGroups = useMemo(() => (open ? groupsOf(tasks.filter((t) => fold(t.project) === fold(open.project))) : groups), [open, tasks, groups]);
  const metrics = useMemo(() => (metricsView ? taskMetrics(filtered, Number(period.value), Date.now()) : null), [metricsView, filtered, period]);
  const loopsPoll = usePolling(metricsView ? 'tasks:loops' : 'tasks:no-loops', metricsView ? loadLoops : noLoops, { intervalMs: metricsView ? LOOPS_POLL_MS : null });
  const effortPoll = usePolling(
    metricsView ? `tasks:effort:${period.value}` : 'tasks:no-effort',
    metricsView ? (signal) => api.taskEffort(Number(period.value), signal) : noEffort,
    { intervalMs: metricsView ? EFFORT_POLL_MS : null },
  );
  const loopMetrics = useMemo(
    () => (metricsView && loopsPoll.data ? taskLoopMetrics(filtered, loopsPoll.data.loops, Number(period.value), Date.now()) : null),
    [metricsView, loopsPoll.data, filtered, period],
  );

  async function move(task: TaskSummary, status: TaskStatus) {
    const current = tasks.find((t) => t.id === task.id);
    if (!current || current.status === status) return;
    // Dropped on In progress: a blocked task stays blocked.
    if (columnOf(current.status) === columnOf(status) && status === 'doing' && current.status === 'blocked') return;
    setMoved((m) => ({ ...m, [current.id]: status }));
    try {
      await api.saveTask({ project: current.project, key: current.key, status });
      refresh();
    } catch (e) {
      setMoved(({ [current.id]: _gone, ...rest }) => rest);
      notifyError(e, `Couldn't move ${current.key}`);
    }
  }

  /**
   * A click on a card's tag: the card shows the new priority at once and keeps its place; it's saved
   * once the clicks stop, and then sorts as the latest change, as any edit does.
   */
  function setPriority(task: TaskSummary, priority: TaskPriority) {
    setPrioritized((m) => ({ ...m, [task.id]: priority }));
    const saves = prioritySaves.current;
    clearTimeout(saves.get(task.id));
    saves.set(
      task.id,
      setTimeout(async () => {
        saves.delete(task.id);
        try {
          await api.saveTask({ project: task.project, key: task.key, priority });
          refresh();
        } catch (e) {
          if (!saves.has(task.id)) setPrioritized(({ [task.id]: _gone, ...rest }) => rest);
          notifyError(e, `Couldn't change the priority of ${task.key}`);
        }
      }, PRIORITY_SAVE_MS),
    );
  }

  const activeFilters = (search ? 1 : 0) + (group ? 1 : 0) + (topic ? 1 : 0);
  const shownProjects = metricsView ? [allProjects, ...projects] : projects;

  return (
    <>
      <PageHeader title="Tasks">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        {metricsView && (
          <SegmentedControl
            aria-label="Period"
            data={TASK_PERIODS.map(({ value, label }) => ({ value, label }))}
            value={period.value}
            onChange={(v) => update({ period: v === DEFAULT_TASK_PERIOD ? null : v })}
          />
        )}
        <SegmentedControl
          aria-label="View"
          value={metricsView ? 'metrics' : 'board'}
          onChange={(v) => update({ view: v === 'metrics' ? 'metrics' : null })}
          data={[
            {
              value: 'board',
              label: (
                <Group gap={6} wrap="nowrap">
                  <IconLayoutKanban size={16} />
                  Board
                </Group>
              ),
            },
            {
              value: 'metrics',
              label: (
                <Group gap={6} wrap="nowrap">
                  <IconChartBar size={16} />
                  Metrics
                </Group>
              ),
            },
          ]}
        />
        {project && <ProjectReviewButton project={project.name} tasks={projectTasks} onOpenTask={(key) => update({ task: key, taskProject: null })} />}
        <Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>
          New task
        </Button>
      </PageHeader>

      {error && !data ? (
        <LoadError message={error.message} onRetry={refresh} />
      ) : loading && !data ? (
        <TableSkeleton rows={8} />
      ) : projects.length === 0 ? (
        <EmptyState title="No tasks yet">
          <Text size="sm" c="dimmed" maw={560} ta="center">
            Each project's backlog shows here as a board: New, In progress and Done. Add one with New task, or have an agent do it with{' '}
            <Code>agentctl tasks add "&lt;title&gt;"</Code>, or bring in a folder of task files with <Code>agentctl tasks import &lt;folder&gt;</Code>.
          </Text>
        </EmptyState>
      ) : (
        <>
          <div className="am-task-projects" role="group" aria-label="Projects">
            {shownProjects.map((p) => {
              const isAll = p === allProjects;
              return (
                <ProjectTile
                  key={isAll ? ' all projects' : p.name}
                  project={p}
                  selected={isAll ? project === null : p === project}
                  periodText={metricsView ? period.text : undefined}
                  onSelect={() => update({ project: isAll ? null : p.name, group: null, task: null, taskProject: null })}
                />
              );
            })}
          </div>

          <FilterBar activeCount={activeFilters}>
            <DebouncedTextInput
              value={search}
              onCommit={(v: string) => update({ q: v || null })}
              placeholder="Search tasks"
              leftSection={<IconSearch size={14} />}
              aria-label="Search tasks"
              w={240}
            />
            {groups.length > 0 && (
              <Select
                placeholder="Every sprint"
                aria-label="Sprint or group"
                data={groups}
                value={group}
                onChange={(v) => update({ group: v })}
                clearable
                searchable
                w={260}
              />
            )}
            {topic && (
              <Tooltip label="Tasks whose title has this word, singular or plural">
                <Button variant="light" size="xs" rightSection={<IconX size={14} />} onClick={() => update({ topic: null })} mb={4} aria-label={`Stop filtering by the topic ${topic}`}>
                  Topic: {topic}
                </Button>
              </Tooltip>
            )}
            {!metricsView && <Switch label="Show dropped" checked={showDropped} onChange={(e) => update({ dropped: e.currentTarget.checked ? '1' : null })} mb={6} />}
            {activeFilters > 0 && (
              <Button variant="subtle" size="xs" leftSection={<IconX size={14} />} onClick={() => update({ q: null, group: null, topic: null })} mb={4}>
                Clear
              </Button>
            )}
          </FilterBar>

          {metrics ? (
            <TaskMetrics
              m={metrics}
              loops={loopMetrics}
              effort={effortPoll.data ?? null}
              periodText={period.text}
              allProjects={!project}
              topic={topic}
              onTopic={(stem) => update({ topic: stem })}
              onGroup={(g) => update({ group: g === group ? null : g })}
              onProject={(name) => update({ project: name, group: null })}
              onOpen={(t) => update({ task: t.key, taskProject: project ? null : t.project })}
            />
          ) : (
            <div className="am-task-board">
              {COLUMNS.map((c) => (
                <Column
                  key={c.id}
                  id={c.id}
                  label={c.label}
                  tasks={columnTasks(c.id, filtered, showDropped)}
                  on={on}
                  dragId={dragId}
                  setDragId={setDragId}
                  onOpen={(t) => update({ task: t.key })}
                  onMove={(t, s) => void move(t, s)}
                  onPriority={setPriority}
                />
              ))}
            </div>
          )}
        </>
      )}

      <TaskDrawer
        summary={open}
        sessions={open ? (on.get(taskRef(open.project, open.key)) ?? []) : []}
        projectSessions={open ? projectSessionsOf(agentsPoll.data?.agents ?? [], open.project) : []}
        groups={openGroups}
        onClose={() => update({ task: null, taskProject: null })}
        onChanged={refresh}
      />
      <NewTask
        opened={adding}
        onClose={() => setAdding(false)}
        project={project?.name ?? null}
        projects={projects.map((p) => p.name)}
        groups={groups}
        onAdded={(t) => {
          refresh();
          update({ project: t.project, task: t.key });
        }}
      />
    </>
  );
}

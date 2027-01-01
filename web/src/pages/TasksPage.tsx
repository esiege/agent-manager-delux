// Tasks: each project's backlog as a board (New, In progress, Done), kept here instead of task files
// in folders. Agents add and move tasks with agentctl tasks; you can too: drag a card to another
// column, or open it to change its status, edit it or delete it. A session whose story starts with a
// task's key ("O-008: ...") shows on that card while it works, and the bar on top shows how far the
// backlog of the project picked in the header has got. A period (15 min to a year, or a custom length) shows only the tasks touched in it,
// on the board too, where All is the default; Metrics always has one. The project, period, search and
// sprint, loop, status and assignment filters live in the URL (the Loops tab's Dispatch map links here with them). A card opens the task's own page (TaskPage); old ?task=<key> links land there too.

import {
  blockedOn,
  TASK_LEVEL_ENGINE,
  isOpenStatus,
  TASK_LEVEL_LABEL,
  taskLevel,
  countTasks,
  TASK_PRIORITY_LABEL,
  TASK_STATUSES,
  TASK_STATUS_LABEL,
  type AgentView,
  type LoopsResponse,
  type TaskEffortResponse,
  type Task,
  type TaskMeasure,
  type TaskPriority,
  type TaskStatus,
  type TaskSearchHit,
  type TaskSummary,
  loopWords,
  searchWords,
  openDependencies,
  tasksByKey,
} from '@agent-manager-delux/shared';
import {
  ActionIcon,
  Badge,
  Button,
  Code,
  Group,
  Highlight,
  Menu,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { IconChartBar, IconDots, IconGripVertical, IconLayoutKanban, IconLink, IconMessageCircle, IconPlus, IconSearch, IconX } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { Navigate, useHref, useLocation, useNavigate } from 'react-router';
import { DebouncedTextInput } from '../components/DebouncedTextInput';
import { HoldReason } from '../components/HoldReason';
import { NewTask } from '../components/NewTask';
import { FilterBar } from '../components/FilterBar';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { TaskMetrics } from '../components/TaskMetrics';
import type { LoopSegment } from '../components/TaskLoops';
import { ALL_PERIOD, TaskPeriodPicker } from '../components/TaskPeriodPicker';
import { TaskSearchResults } from '../components/TaskSearchResults';
import { ProjectReviewButton } from '../components/TaskProjectReview';
import { EffortBadge } from '../components/EffortBadge';
import { SessionPill } from '../components/TaskSessionPill';
import { UpdatedAgo } from '../components/Time';
import { api } from '../lib/api';
import { formatAbsolute, formatStamp, useAgo } from '../lib/time';
import { plural } from '../lib/labels';
import { notifyError } from '../lib/notify';
import {
  COLUMNS,
  PRIORITY_COLOR,
  TASK_COLOR,
  nextPriority,
  boardSortAt,
  type HeldPlace,
  columnOf,
  columnTasks,
  groupsOf,
  assignmentTest,
  matchesSearch,
  parseAssignment,
  inTaskWindow,
  sessionsOnTasks,
  summarizeProjects,
  taskPath,
  taskRef,
  type ColumnId,
  type ProjectSummary,
} from '../lib/tasks';
import { DEFAULT_TASK_PERIOD, hasTopic, parsePeriod, periodStart, taskMetrics } from '../lib/taskMetrics';
import { OTHER, closedSeriesOf, loopName, taskLoopMetrics } from '../lib/taskLoops';
import { useBlocked } from '../hooks/useBlocked';
import { withBlocked } from '../lib/blocked';
import { usePolling } from '../lib/usePolling';
import { useKnownProjects, withKnownProjects } from '../hooks/useKnownProjects';
import { useTaskSearch } from '../lib/useTaskSearch';
import { useUrlState } from '../lib/urlState';
import { spelledAs, usePageProjects } from '../lib/siteProject';
import type { TaskPageState } from './TaskPage';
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

// ---- Projects ----

/** How far the project picked in the header has got (or all of them, in Metrics): its tasks of all time, or with `periodText`, only those touched in that period (summarizeProjects). By effort points, or one each. */
function ProjectBar({ project, measure, periodText }: { project: ProjectSummary; measure: TaskMeasure; periodText?: string }) {
  const inPoints = measure === 'points';
  const counts = inPoints ? project.points : project.counts;
  const counted = TASK_STATUSES.reduce((sum, s) => sum + (s === 'dropped' ? 0 : counts[s]), 0);
  const tasks = project.total - project.counts.dropped;
  const percent = counted ? Math.floor((counts.done / counted) * 100) : 0;
  const done = `${percent}% done`;
  const unit = inPoints ? ' pts' : '';
  // In the board's order and by its columns: what's on hold is among the new, what's blocked among those in progress.
  const parts = [
    { id: 'new', label: 'new', count: counts.new + counts.hold, inner: counts.hold, innerLabel: 'on hold', innerColor: TASK_COLOR.hold },
    { id: 'doing', label: 'in progress', count: counts.doing + counts.blocked, inner: counts.blocked, innerLabel: 'blocked', innerColor: TASK_COLOR.blocked },
    { id: 'done', label: 'done', count: counts.done, inner: 0, innerLabel: '', innerColor: '' },
  ] as const;
  const fill = (color: string) => `var(--mantine-color-${color}-filled)`;
  return (
    <section className="am-task-progress" aria-label={`${project.name}: ${done}`}>
      {counted === 0 ? (
        <Text size="sm" c="dimmed" mb={8}>
          {tasks > 0
            ? `${plural(tasks, 'task')} here, none with points yet: switch to Tasks to count them.`
            : periodText
              ? `Nothing in the last ${periodText}`
              : 'No tasks yet: add the first with New task'}
        </Text>
      ) : (
        <div className="am-task-progress-legend">
          {parts.map((p) => (
            <div key={p.id} className="am-task-progress-group">
              <Text size="sm" c="dimmed" className="am-task-progress-part">
                <span className="am-task-progress-dot" style={{ background: fill(TASK_COLOR[p.id]) }} aria-hidden />
                {p.id === 'done' ? `${p.count.toLocaleString()} of ${counted.toLocaleString()}${unit} done` : `${p.count.toLocaleString()}${unit} ${p.label}`}
              </Text>
              {p.inner > 0 && (
                <Text size="sm" c="dimmed" className="am-task-progress-part">
                  <span className="am-task-progress-dot" style={{ background: fill(p.innerColor) }} aria-hidden />
                  {p.inner.toLocaleString()}
                  {unit} {p.innerLabel}
                </Text>
              )}
              {p.id === 'doing' && project.live > 0 && (
                <Text size="sm" c="dimmed" className="am-task-progress-part">
                  <span className="am-task-live-dot" aria-hidden />
                  {plural(project.live, 'task')} being worked on now
                </Text>
              )}
              {p.id === 'done' && inPoints && project.unestimated > 0 && (
                <Tooltip label="Tasks with no effort points aren't in the bar. Switch to Tasks to count every task as one." multiline maw={300} openDelay={400}>
                  <Text size="sm" c="dimmed">
                    {plural(project.unestimated, 'task')} without points
                  </Text>
                </Tooltip>
              )}
              {p.id === 'done' && periodText && (
                <Tooltip label={`Tasks added, started, finished or changed in the last ${periodText}, and ones being worked on now, by where they are now`} multiline maw={300} openDelay={400}>
                  <Text size="sm" c="dimmed">
                    last {periodText}
                  </Text>
                </Tooltip>
              )}
              {p.id === 'done' && <Text fw={700}>{percent}%</Text>}
            </div>
          ))}
        </div>
      )}
      <div className="am-task-progress-bar" aria-hidden>
        {parts
          .filter((p) => p.count > 0)
          .map((p) => (
            <div key={p.id} className="am-task-progress-segment" style={{ flexGrow: p.count, background: fill(TASK_COLOR[p.id]) }}>
              {p.inner > 0 && <div className="am-task-progress-inner" style={{ width: `${(p.inner / p.count) * 100}%`, background: fill(p.innerColor) }} />}
            </div>
          ))}
      </div>
    </section>
  );
}

// ---- Cards ----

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
  waitsOn,
  sessions,
  href,
  onOpen,
  onMove,
  onPriority,
  dragging,
  onDragStart,
  onDragEnd,
  words,
  snippet,
}: {
  task: TaskSummary;
  /** The open tasks it depends on. */
  waitsOn: TaskSummary[];
  sessions: AgentView[];
  /** The task's page, for Ctrl+click and middle-click to open in a new tab. */
  href: string;
  onOpen: () => void;
  onMove: (status: TaskStatus) => void;
  onPriority: (p: TaskPriority) => void;
  dragging: boolean;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
  /** A search's words, marked in the title and the snippet. */
  words: string[];
  /** For a task the search found with its description: the part round the words. */
  snippet: string | null;
}) {
  const working = sessions.some((s) => s.effectiveState === 'working');
  const stopped = sessions.find((s) => s.effectiveState === 'waiting');
  const url = useHref(href);
  const open = (newTab: boolean) => (newTab ? window.open(url, '_blank', 'noopener') : onOpen());
  return (
    <div
      className="am-task-card"
      data-status={task.status}
      data-working={working || undefined}
      data-dragging={dragging || undefined}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={(e) => open(e.ctrlKey || e.metaKey)}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        open(true);
      }}
      onKeyDown={(e) => {
        // Not when the key went to the menu button or a session link inside the card.
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open(e.ctrlKey || e.metaKey);
        }
      }}
      role="link"
      tabIndex={0}
      aria-label={`${task.key}: ${task.title}, ${TASK_STATUS_LABEL[task.status]}`}
    >
      <Group justify="space-between" gap={4} wrap="nowrap" align="center">
        <Group gap={4} wrap="nowrap" style={{ minWidth: 0 }}>
          <IconGripVertical size={14} className="am-task-grip" aria-hidden />
          <Code className="am-task-key">{task.key}</Code>
          {stopped && (
            <Tooltip label={`${stopped.name} is stopped: ${blockedOn({ permissions: stopped.permissions ?? [], activity: stopped.activity })}. Open the task to answer.`} multiline maw={320}>
              <Badge size="xs" color="orange" variant="filled">
                Waiting on you
              </Badge>
            </Tooltip>
          )}
          {task.status === 'blocked' && (
            <Badge size="xs" color="red" variant="light">
              Blocked
            </Badge>
          )}
          {task.status === 'hold' && (
            <Badge size="xs" color="yellow" variant="light">
              On hold
            </Badge>
          )}
          {task.status === 'dropped' && (
            <Badge size="xs" color="gray" variant="light">
              Dropped
            </Badge>
          )}
          {waitsOn.length > 0 && (
            <Tooltip label={`Depends on ${waitsOn.map((t) => `${t.key} (${TASK_STATUS_LABEL[t.status].toLowerCase()})`).join(', ')}: loops leave it until ${waitsOn.length === 1 ? "that's" : 'those are'} done`} multiline maw={320}>
              <Badge size="xs" color="orange" variant="light" tt="none">
                Waits for {waitsOn[0]!.key}
                {waitsOn.length > 1 ? ` +${waitsOn.length - 1}` : ''}
              </Badge>
            </Tooltip>
          )}
          <PriorityTag task={task} onPriority={onPriority} />
        </Group>
        <MoveMenu task={task} onMove={onMove} />
      </Group>
      <Highlight highlight={words} size="sm" fw={500} lineClamp={3} mt={4} td={task.status === 'dropped' ? 'line-through' : undefined}>
        {task.title}
      </Highlight>
      {snippet && (
        <Highlight highlight={words} size="xs" c="dimmed" lineClamp={3} mt={4} className="am-task-snippet">
          {snippet}
        </Highlight>
      )}
      {(task.status === 'blocked' || task.status === 'hold') && task.note && (
        <Text size="xs" c={task.status === 'hold' ? 'yellow.8' : 'red'} mt={4} lineClamp={2}>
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
      {(task.group || task.type || task.points || (task.commentCount ?? 0) > 0 || (task.related?.length ?? 0) > 0) && (
        <Group gap={6} mt={6} wrap="wrap" align="center">
          {task.points && (
            <EffortBadge points={task.points} guessed={task.pointsGuessed} />
          )}
          {task.points && isOpenStatus(task.status) && (
            <Tooltip label={`${TASK_LEVEL_LABEL[taskLevel(task).level]} (${TASK_LEVEL_ENGINE[taskLevel(task).level].label}): ${task.level ? 'you picked it' : `suggested because ${taskLevel(task).why}`}`}>
              <Badge size="xs" variant={task.level ? 'light' : 'outline'} color="gray" radius="sm">
                {TASK_LEVEL_LABEL[taskLevel(task).level]}
              </Badge>
            </Tooltip>
          )}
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
          {(task.related?.length ?? 0) > 0 && (
            <Tooltip label={`Related to ${task.related!.join(', ')}: a loop ships them in the same build`}>
              <Badge size="xs" radius="sm" variant="light" color="teal" leftSection={<IconLink size={11} />}>
                {task.related!.length}
              </Badge>
            </Tooltip>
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
  waitsOnOf,
  on,
  dragId,
  setDragId,
  onOpen,
  onMove,
  onPriority,
  words,
  hits,
}: {
  id: ColumnId;
  label: string;
  tasks: TaskSummary[];
  /** The open tasks a task depends on. */
  waitsOnOf: (t: TaskSummary) => TaskSummary[];
  on: Map<string, AgentView[]>;
  dragId: string | null;
  setDragId: (id: string | null) => void;
  onOpen: (t: TaskSummary) => void;
  onMove: (t: TaskSummary, status: TaskStatus) => void;
  onPriority: (t: TaskSummary, p: TaskPriority) => void;
  words: string[];
  /** What the search of descriptions found, by task id. */
  hits: Map<string, TaskSearchHit> | null;
}) {
  const [over, setOver] = useState(false);
  const [all, setAll] = useState(false);
  // While searching, every match shows: one done long ago too.
  const capped = id === 'done' && !all && words.length === 0;
  const shown = capped ? tasks.slice(0, DONE_SHOWN) : tasks;
  const target: TaskStatus = id;
  const blocked = id === 'doing' ? tasks.filter((t) => t.status === 'blocked').length : 0;
  const onHold = id === 'new' ? tasks.filter((t) => t.status === 'hold').length : 0;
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
          {onHold > 0 && (
            <Badge variant="light" color="yellow" size="sm">
              {onHold} on hold
            </Badge>
          )}
        </Group>
      </Group>
      <Stack gap={8} className="am-task-stack">
        {shown.map((t) => (
          <TaskCard
            key={t.id}
            task={t}
            waitsOn={waitsOnOf(t)}
            sessions={on.get(taskRef(t.project, t.key)) ?? []}
            href={taskPath(t.project, t.key)}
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
            words={words}
            snippet={hits?.get(t.id)?.in === 'description' ? (hits.get(t.id)!.snippet ?? null) : null}
          />
        ))}
        {tasks.length === 0 && (
          <Text size="sm" c="dimmed" ta="center" py="lg" className="am-task-empty">
            {dragId ? 'Drop here' : id === 'new' ? 'Nothing waiting' : id === 'doing' ? 'Nothing in progress' : 'Nothing done yet'}
          </Text>
        )}
        {id === 'done' && words.length === 0 && tasks.length > DONE_SHOWN && (
          <Button variant="subtle" size="xs" onClick={() => setAll((a) => !a)}>
            {all ? 'Show the latest only' : `Show all ${tasks.length}`}
          </Button>
        )}
      </Stack>
    </Paper>
  );
}

// ---- The page ----

/** Every project's tasks together, as one tile: the Metrics view's default. */
function allProjectsSummary(projects: ProjectSummary[]): ProjectSummary {
  const counts = countTasks([]);
  const points = countTasks([]);
  for (const p of projects) {
    for (const s of TASK_STATUSES) {
      counts[s] += p.counts[s];
      points[s] += p.points[s];
    }
  }
  const total = projects.reduce((sum, p) => sum + p.total, 0);
  const counted = total - counts.dropped;
  return {
    name: 'All projects',
    total,
    counts,
    points,
    unestimated: projects.reduce((sum, p) => sum + p.unestimated, 0),
    progress: counted ? counts.done / counted : 0,
    updatedAt: projects[0]?.updatedAt ?? '',
    live: projects.reduce((sum, p) => sum + p.live, 0),
  };
}

export function TasksPage() {
  const { params, update } = useUrlState();
  const here = useLocation();
  const navigate = useNavigate();
  const { data, error, loading, updatedAt, refresh } = usePolling('tasks', loadTasks, { intervalMs: POLL_MS });
  const agentsPoll = usePolling('agents:2', loadAgents, { intervalMs: POLL_MS });
  /** Moves made here and not yet in a load: the board shows them at once. */
  const [moved, setMoved] = useState<Record<string, TaskStatus>>({});
  /** The task waiting for its hold reason. */
  const [holding, setHolding] = useState<TaskSummary | null>(null);
  /** Priorities clicked here and not yet in a load, the same way. */
  const [prioritized, setPrioritized] = useState<Record<string, TaskPriority>>({});
  /** Cards whose priority was clicked here: they keep their place on the board until a reload. */
  const [held, setHeld] = useState<Record<string, HeldPlace>>({});
  const sortAt = useMemo(() => boardSortAt(held), [held]);
  /** Each card's save waiting for the clicks on its tag to stop. */
  const prioritySaves = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [dragId, setDragId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /** The assignment filter was opened: it lists the loops, so they're loaded from then on. */
  const [assigning, setAssigning] = useState(false);
  const metricsView = params.get('view') === 'metrics';
  const periodParam = params.get('period');
  const picked = useMemo(() => parsePeriod(periodParam), [periodParam]);
  // Metrics always has a period (30 days unless one is picked); the board only when one is: All shows every card.
  const period = useMemo(() => picked ?? parsePeriod(DEFAULT_TASK_PERIOD)!, [picked]);
  const shownPeriod = metricsView ? period : picked;
  // Metrics count effort points, unless asked to count tasks.
  const measure: TaskMeasure = params.get('measure') === 'tasks' ? 'tasks' : 'points';
  // Agent time is asked for by whole days: a day for any period shorter.
  const effortDays = Math.max(1, Math.ceil(period.days));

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
  const blocked = useBlocked();
  const on = useMemo(() => sessionsOnTasks(withBlocked(agentsPoll.data?.agents ?? [], blocked, agentsPoll.data?.now ?? '')), [agentsPoll.data, blocked]);
  // The period's window, as of the latest load: each load (tasks) moves it on to now.
  const periodWindow = useMemo(() => {
    if (!shownPeriod || !tasks) return undefined;
    const now = Date.now();
    return { since: periodStart(shownPeriod.days, now), now };
  }, [shownPeriod, tasks]);
  // The bar counts the period's tasks, when there is one.
  // Projects agents reported from without a task yet come after, empty, so they can get their first.
  const known = useKnownProjects();
  const wanted = params.get('project');
  const projects = useMemo(() => {
    const have = summarizeProjects(tasks, on, periodWindow);
    const names = withKnownProjects(
      have.map((p) => p.name),
      known,
    );
    // The project picked in the header, when it has no tasks yet: its own empty board, not another project's.
    const spelled = spelledAs(wanted, names);
    const empty = (spelled && data && !names.includes(spelled) && !names.some((n) => fold(n) === fold(spelled)) ? [...names, spelled] : names)
      .slice(have.length)
      .map((name): ProjectSummary => ({ name, total: 0, counts: countTasks([]), points: countTasks([]), unestimated: 0, progress: 0, updatedAt: '', live: 0 }));
    return [...have, ...empty];
  }, [tasks, on, periodWindow, known, wanted, data]);

  const names = useMemo(() => projects.map((p) => p.name), [projects]);
  const chosenName = spelledAs(wanted, names);
  const chosen = projects.find((p) => fold(p.name) === fold(chosenName)) ?? null;
  // The board shows one project (the latest changed, when none is picked); Metrics can show them all.
  const project = metricsView ? chosen : (chosen ?? projects[0] ?? null);
  usePageProjects({ projects: names, one: metricsView ? undefined : (project?.name ?? null) });
  const allProjects = useMemo(() => allProjectsSummary(projects), [projects]);
  const search = params.get('q') ?? '';
  const words = useMemo(() => searchWords(search), [search]);
  const found = useTaskSearch(search);
  const group = params.get('group');
  const topic = params.get('topic');
  const showDropped = params.get('dropped') === '1';
  // A loop's tasks (their Loop: line, by the loop's name or title) and one status: the Loops tab's map links here with them.
  const loopParam = params.get('loop');
  const statusParam = TASK_STATUSES.find((s) => s === params.get('status')) ?? null;
  // Who a task is assigned to: anyone, no one, or one session or loop (assignmentTest).
  const assignment = parseAssignment(params.get('assigned'));
  // One segment of the Metrics view's loops chart (a click there): the tasks a loop (its id, or Other) closed in a window, "<from ms>-<to ms>".
  const closedParam = useMemo(() => {
    const m = /^(\d+)-(\d+)$/.exec(params.get('closed') ?? '');
    return m ? { from: Number(m[1]), to: Number(m[2]), by: params.get('closer') } : null;
  }, [params]);
  // Links from before tasks had a page of their own: ?task=<key>, in ?taskProject= or the board's project.
  const openKey = params.get('task');
  const openIn = params.get('taskProject') ?? project?.name ?? null;

  // A search's matches, every project's: by their summaries here, and by their descriptions from the API.
  const matched = useMemo(() => {
    if (!words.length) return null;
    const ids = new Set(tasks.filter((t) => matchesSearch(t, search)).map((t) => t.id));
    for (const id of found?.hits.keys() ?? []) ids.add(id);
    return ids;
  }, [tasks, search, words, found]);
  const projectTasks = useMemo(() => (project ? tasks.filter((t) => fold(t.project) === fold(project.name)) : metricsView ? tasks : []), [tasks, project, metricsView]);
  const groups = useMemo(() => groupsOf(projectTasks), [projectTasks]);
  // The loops are read for Metrics, for the assignment filter, and to know a filtered loop's other name (its title, or its name).
  const wantLoops = metricsView || assigning || !!assignment || !!loopParam || !!closedParam?.by;
  const loopsPoll = usePolling(wantLoops ? 'loops' : 'tasks:no-loops', wantLoops ? loadLoops : noLoops, { intervalMs: wantLoops ? LOOPS_POLL_MS : null });
  const loopNames = useMemo(() => {
    if (!loopParam) return null;
    const w = loopWords(loopParam);
    const names = new Set([w]);
    for (const l of loopsPoll.data?.loops ?? []) {
      if (project && fold(l.project) !== fold(project.name)) continue;
      const own = [l.name, l.title].filter((n): n is string => !!n?.trim()).map(loopWords);
      if (own.includes(w)) for (const n of own) names.add(n);
    }
    return names;
  }, [loopParam, loopsPoll.data, project]);
  // The loop filter's choices: the loops the project's tasks name, one per loop, and the one picked.
  const loopChoices = useMemo(() => {
    const seen = new Map<string, string>();
    for (const t of projectTasks) if (t.loop?.trim() && !seen.has(loopWords(t.loop))) seen.set(loopWords(t.loop), t.loop.trim());
    const picked = loopParam && [...seen.keys()].find((w) => loopNames?.has(w));
    if (loopParam && !picked) seen.set(loopWords(loopParam), loopParam);
    return { data: [...seen.values()].sort((a, b) => a.localeCompare(b)), value: loopParam ? (picked ? seen.get(picked)! : loopParam) : null };
  }, [projectTasks, loopParam, loopNames]);
  const ofLoop = (t: TaskSummary) => !loopNames || (!!t.loop && loopNames.has(loopWords(t.loop)));
  // The chart's series of each finished task, worked out over the same tasks the chart weighed.
  const seriesOf = useMemo(
    () => (closedParam?.by && loopsPoll.data ? closedSeriesOf(projectTasks.filter((t) => (!group || t.group === group) && (!topic || hasTopic(t.title, topic))), loopsPoll.data.loops, Date.now()) : null),
    [closedParam, loopsPoll.data, projectTasks, group, topic],
  );
  // The segment filters the board only, as status does.
  const ofClosed = (t: TaskSummary) => {
    if (metricsView || !closedParam) return true;
    const at = t.status === 'done' && t.doneAt ? Date.parse(t.doneAt) : NaN;
    if (!(at >= closedParam.from && at < closedParam.to)) return false;
    return !closedParam.by || (!!seriesOf && seriesOf(t) === closedParam.by);
  };
  const closedText = useMemo(() => {
    if (!closedParam) return null;
    const by = !closedParam.by ? null : closedParam.by === OTHER ? 'others' : (loopsPoll.data?.loops.find((l) => l.id === closedParam.by) ?? null);
    const who = by === null ? '' : typeof by === 'string' ? ` by ${by}` : ` by ${loopName(by)}`;
    const span = (closedParam.to - closedParam.from) / 3_600_000;
    const to = new Date(closedParam.to);
    const toText = span < 24 ? to.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : formatStamp(to.toISOString());
    return `Closed${who}, ${formatStamp(new Date(closedParam.from).toISOString())} to ${toText}`;
  }, [closedParam, loopsPoll.data]);
  // Status filters the board only: Metrics weighs every status.
  const ofStatus = (t: TaskSummary) => metricsView || !statusParam || t.status === statusParam;
  // So does the assignment.
  const ofAssignment = useMemo(() => assignmentTest(metricsView ? null : assignment, on, loopsPoll.data?.loops ?? null), [metricsView, assignment, on, loopsPoll.data]);
  // Its choices: the sessions on the project's open tasks now and the project's loops, and the one picked even when it's gone.
  const assignmentChoices = useMemo(() => {
    const sessions = new Map<string, AgentView>();
    for (const t of projectTasks) if (isOpenStatus(t.status)) for (const a of on.get(taskRef(t.project, t.key)) ?? []) sessions.set(a.id, a);
    const list = [...sessions.values()];
    const agents = list.map((a) => ({ value: `agent:${a.id}`, label: list.some((b) => b !== a && b.name === a.name) ? `${a.name} (${a.machine})` : a.name }));
    const loops = (loopsPoll.data?.loops ?? []).filter((l) => project && fold(l.project) === fold(project.name)).map((l) => ({ value: `loop:${l.id}`, label: loopName(l) }));
    if (assignment?.startsWith('agent:') && !agents.some((a) => a.value === assignment)) {
      const gone = agentsPoll.data?.agents.find((a) => `agent:${a.id}` === assignment);
      agents.push({ value: assignment, label: gone?.name ?? 'An agent not on a task now' });
    }
    if (assignment?.startsWith('loop:') && !loops.some((l) => l.value === assignment)) loops.push({ value: assignment, label: loopsPoll.data ? 'A loop not in this project' : 'Loading the loop' });
    const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
    return [
      { value: 'yes', label: 'Assigned' },
      { value: 'no', label: 'Not assigned' },
      ...(agents.length ? [{ group: 'Agents on a task now', items: agents.sort(byLabel) }] : []),
      ...(loops.length ? [{ group: 'Loops', items: loops.sort(byLabel) }] : []),
    ];
  }, [projectTasks, on, loopsPoll.data, agentsPoll.data, project, assignment]);
  // The board's cards are the period's too; Metrics weighs the period itself (open ones count whenever they came).
  const filtered = useMemo(() => {
    const inPeriod = metricsView ? () => true : inTaskWindow(periodWindow, on);
    return projectTasks.filter((t) => inPeriod(t) && (!matched || matched.has(t.id)) && (!group || t.group === group) && (!topic || hasTopic(t.title, topic)) && ofLoop(t) && ofStatus(t) && ofAssignment(t) && ofClosed(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ofLoop, ofStatus and ofClosed go by loopNames, statusParam, closedParam, seriesOf and metricsView
  }, [projectTasks, matched, group, topic, metricsView, periodWindow, on, loopNames, statusParam, closedParam, seriesOf, ofAssignment]);
  // The board's search matches it doesn't show: other projects', and this one's outside the period.
  const elsewhere = useMemo(() => {
    if (!matched || metricsView || !project) return [];
    const inPeriod = inTaskWindow(periodWindow, on);
    const here = (t: TaskSummary) => fold(t.project) === fold(project.name);
    const byDescription = (t: TaskSummary) => (found?.hits.get(t.id)?.in === 'description' ? 1 : 0);
    return tasks
      .filter((t) => matched.has(t.id) && (!here(t) || (!inPeriod(t) && (!group || t.group === group) && (!topic || hasTopic(t.title, topic)) && ofLoop(t) && ofStatus(t) && ofAssignment(t))))
      .sort((a, b) => Number(here(b)) - Number(here(a)) || a.project.localeCompare(b.project) || byDescription(a) - byDescription(b) || b.updatedAt.localeCompare(a.updatedAt));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ofLoop and ofStatus go by loopNames, statusParam and metricsView
  }, [tasks, matched, metricsView, project, periodWindow, on, found, group, topic, loopNames, statusParam, ofAssignment]);
  const oldLink = openKey ? (tasks.find((t) => t.key === openKey.toUpperCase() && (!openIn || fold(t.project) === fold(openIn))) ?? null) : null;
  const metrics = useMemo(() => (metricsView ? taskMetrics(filtered, period.days, Date.now(), measure) : null), [metricsView, filtered, period, measure]);
  const effortPoll = usePolling(
    metricsView ? `tasks:effort:${effortDays}` : 'tasks:no-effort',
    metricsView ? (signal) => api.taskEffort(effortDays, signal) : noEffort,
    { intervalMs: metricsView ? EFFORT_POLL_MS : null },
  );
  const loopMetrics = useMemo(
    () => (metricsView && loopsPoll.data ? taskLoopMetrics(filtered, loopsPoll.data.loops, period.days, Date.now(), measure) : null),
    [metricsView, loopsPoll.data, filtered, period, measure],
  );

  /** Every project's tasks by key, for what a card waits for: the filters don't count. */
  const byProject = useMemo(() => {
    const lists = new Map<string, TaskSummary[]>();
    for (const t of tasks) {
      const list = lists.get(fold(t.project));
      if (list) list.push(t);
      else lists.set(fold(t.project), [t]);
    }
    return new Map([...lists].map(([p, list]) => [p, tasksByKey(list)]));
  }, [tasks]);
  const waitsOnOf = (t: TaskSummary) => (t.dependsOn?.length ? openDependencies(t, byProject.get(fold(t.project)) ?? new Map<string, TaskSummary>()) : []);

  async function move(task: TaskSummary, status: TaskStatus, note?: string) {
    const current = tasks.find((t) => t.id === task.id);
    if (!current || current.status === status) return;
    // Dropped on its own column: a blocked task stays blocked, a held one held.
    if (columnOf(current.status) === columnOf(status) && ((status === 'doing' && current.status === 'blocked') || (status === 'new' && current.status === 'hold'))) return;
    // On hold asks for its reason first.
    if (status === 'hold' && !note) return setHolding(current);
    setMoved((m) => ({ ...m, [current.id]: status }));
    try {
      await api.saveTask({ project: current.project, key: current.key, status, ...(note ? { note } : {}) });
      refresh();
    } catch (e) {
      setMoved(({ [current.id]: _gone, ...rest }) => rest);
      notifyError(e, `Couldn't move ${current.key}`);
    }
  }

  /**
   * A click on a card's tag: the card shows the new priority at once and is saved once the clicks
   * stop. It keeps its place while the board is open (the person's call: no shuffling under them);
   * a reload, or a later change by anyone, sorts it as the latest change again.
   */
  function setPriority(task: TaskSummary, priority: TaskPriority) {
    setPrioritized((m) => ({ ...m, [task.id]: priority }));
    setHeld((h) => (h[task.id] ? h : { ...h, [task.id]: { at: task.updatedAt, until: task.updatedAt } }));
    const saves = prioritySaves.current;
    clearTimeout(saves.get(task.id));
    saves.set(
      task.id,
      setTimeout(async () => {
        saves.delete(task.id);
        try {
          const res = await api.saveTask({ project: task.project, key: task.key, priority });
          setHeld((h) => (h[task.id] ? { ...h, [task.id]: { ...h[task.id]!, until: res.stored.updatedAt } } : h));
          refresh();
        } catch (e) {
          if (!saves.has(task.id)) setPrioritized(({ [task.id]: _gone, ...rest }) => rest);
          notifyError(e, `Couldn't change the priority of ${task.key}`);
        }
      }, PRIORITY_SAVE_MS),
    );
  }

  const activeFilters = (search ? 1 : 0) + (group ? 1 : 0) + (topic ? 1 : 0) + (loopParam ? 1 : 0) + (statusParam && !metricsView ? 1 : 0) + (assignment && !metricsView ? 1 : 0) + (closedParam && !metricsView ? 1 : 0);

  /** A click on a segment of the loops chart: the board with its tasks; Back returns to Metrics. */
  function openSegment(seg: LoopSegment) {
    const q = new URLSearchParams(params);
    for (const k of ['view', 'status', 'assigned', 'period']) q.delete(k);
    q.set('closed', `${seg.from}-${seg.to}`);
    q.set('closer', seg.series);
    navigate({ search: q.toString() });
  }

  /** Opens a task's page; Back there returns to the board as it is now. */
  function openTask(t: { project: string; key: string }) {
    const state: TaskPageState = { board: here.search };
    navigate(taskPath(t.project, t.key), { state });
  }

  // An old link to a task: its page, once it's known which project the task is in.
  if (openKey) {
    const linkProject = params.get('taskProject') ?? params.get('project');
    const target = oldLink ?? (linkProject || data ? { project: linkProject ?? openIn ?? '', key: openKey } : null);
    if (target) return <Navigate to={taskPath(target.project, target.key)} replace />;
  }

  return (
    <>
      <PageHeader title="Tasks">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        <SegmentedControl
          aria-label="Count"
          value={measure}
          onChange={(v) => update({ measure: v === 'tasks' ? 'tasks' : null })}
          data={[
            { value: 'points', label: 'Points' },
            { value: 'tasks', label: 'Tasks' },
          ]}
        />
        {metricsView && (
          <TaskPeriodPicker period={period} onChange={(v) => update({ period: v === DEFAULT_TASK_PERIOD ? null : v })} />
        )}
        {!metricsView && (
          <TaskPeriodPicker period={picked} withAll onChange={(v) => update({ period: v === ALL_PERIOD ? null : v })} />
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
        {project && <ProjectReviewButton key={project.name} project={project.name} tasks={projectTasks} startOpen={params.get('reviews') === '1'} onClosed={() => params.has('reviews') && update({ reviews: null })} onOpenTask={(key) => openTask({ project: project.name, key })} />}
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
            <Code>agentctl tasks add "&lt;title&gt;" --effort 3</Code>, or bring in a folder of task files with <Code>agentctl tasks import &lt;folder&gt;</Code>.
          </Text>
        </EmptyState>
      ) : (
        <>
          <ProjectBar project={project ?? allProjects} measure={measure} periodText={shownPeriod?.text} />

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
            {(loopChoices.data.length > 0 || loopParam) && (
              <Select
                placeholder="Every loop"
                aria-label="Loop"
                data={loopChoices.data}
                value={loopChoices.value}
                onChange={(v) => update({ loop: v })}
                clearable
                searchable
                w={200}
              />
            )}
            {!metricsView && (
              <Select
                placeholder="Every status"
                aria-label="Status"
                data={TASK_STATUSES.filter((s) => s !== 'dropped' || showDropped).map((s) => ({ value: s, label: TASK_STATUS_LABEL[s] }))}
                value={statusParam}
                onChange={(v) => update({ status: v })}
                clearable
                w={160}
              />
            )}
            {!metricsView && (
              <Select
                placeholder="Any assignment"
                aria-label="Assignment"
                data={assignmentChoices}
                value={assignment}
                onChange={(v) => update({ assigned: v })}
                onDropdownOpen={() => setAssigning(true)}
                clearable
                searchable
                w={200}
              />
            )}
            {topic && (
              <Tooltip label="Tasks whose title has this word, singular or plural">
                <Button variant="light" size="xs" rightSection={<IconX size={14} />} onClick={() => update({ topic: null })} mb={4} aria-label={`Stop filtering by the topic ${topic}`}>
                  Topic: {topic}
                </Button>
              </Tooltip>
            )}
            {!metricsView && closedText && (
              <Tooltip label="The tasks in one segment of the Metrics view's loops chart">
                <Button variant="light" size="xs" rightSection={<IconX size={14} />} onClick={() => update({ closed: null, closer: null })} mb={4} aria-label={`Stop showing only tasks ${closedText.toLowerCase()}`}>
                  {closedText}
                </Button>
              </Tooltip>
            )}
            {!metricsView && <Switch label="Show dropped" checked={showDropped} onChange={(e) => update({ dropped: e.currentTarget.checked ? '1' : null })} mb={6} />}
            {activeFilters > 0 && (
              <Button variant="subtle" size="xs" leftSection={<IconX size={14} />} onClick={() => update({ q: null, group: null, topic: null, loop: null, status: null, assigned: null, closed: null, closer: null })} mb={4}>
                Clear
              </Button>
            )}
          </FilterBar>

          {!metricsView && found && (
            <TaskSearchResults
              search={search}
              words={words}
              onBoard={filtered.filter((t) => showDropped || t.status !== 'dropped').length}
              dropped={showDropped ? 0 : filtered.filter((t) => t.status === 'dropped').length}
              onShowDropped={() => update({ dropped: '1' })}
              elsewhere={elsewhere}
              project={project?.name ?? null}
              hits={found.hits}
              loading={found.loading}
              failed={found.failed}
              truncated={found.truncated}
              onOpen={openTask}
            />
          )}

          {metrics ? (
            <TaskMetrics
              m={metrics}
              tasks={filtered}
              loops={loopMetrics}
              effort={effortPoll.data ?? null}
              periodText={period.text}
              allProjects={!project}
              topic={topic}
              onTopic={(stem) => update({ topic: stem })}
              onGroup={(g) => update({ group: g === group ? null : g })}
              onProject={(name) => update({ project: name, group: null })}
              onOpen={openTask}
              onLoopSegment={openSegment}
            />
          ) : (
            <div className="am-task-board">
              {COLUMNS.map((c) => (
                <Column
                  key={c.id}
                  id={c.id}
                  label={c.label}
                  tasks={columnTasks(c.id, filtered, showDropped, sortAt)}
                  waitsOnOf={waitsOnOf}
                  on={on}
                  dragId={dragId}
                  setDragId={setDragId}
                  onOpen={openTask}
                  onMove={(t, s) => void move(t, s)}
                  onPriority={setPriority}
                  words={words}
                  hits={found?.hits ?? null}
                />
              ))}
            </div>
          )}
        </>
      )}

      <HoldReason
        taskKey={holding?.key ?? null}
        onCancel={() => setHolding(null)}
        onHold={async (reason) => {
          const t = holding;
          setHolding(null);
          if (t) await move(t, 'hold', reason);
        }}
      />

      <NewTask
        opened={adding}
        onClose={() => setAdding(false)}
        project={project?.name ?? null}
        projects={projects.map((p) => p.name)}
        groups={groups}
        tasks={tasks}
        onAdded={(t) => {
          refresh();
          update({ project: t.project });
        }}
      />
    </>
  );
}

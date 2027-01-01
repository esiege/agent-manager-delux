// Loops: work agents repeat on a schedule. Each loop is a card around its ring: the run going now
// (or the last one), filling in the colors of the statuses it names, and beside it the runs before
// as columns split the same way. The card shows what the last runs did, and opens to the loop's
// instructions (editable: the agent
// gets the latest at its next run), comments to the agent, its runs and its finished work.
// Filters live in the URL, and ?id= opens on one loop.

import {
  CADENCE_STEP_LABEL,
  LIMITS,
  LOOP_CADENCES,
  LOOP_TITLE_LENGTH,
  LOOP_SUMMARY_LENGTH,
  loopSummary,
  isFiledResult,
  autoCadenceSeconds,
  parseCadenceInput,
  cadenceAllowedGapSeconds,
  type CadenceChange,
  type CadenceStep,
  type CadenceStepName,
  cadenceFlag,
  idleSettingsOf,
  loopEverySeconds,
  formatCadence,
  loopJobEnd,
  loopJobStretches,
  lostLoopRun,
  loopRunGoing,
  loopOpenJob,
  LOOP_JOB_MAX_SECONDS,
  LOOP_JOB_LONG_SECONDS,
  shownLoopStatus,
  ballparkTokens,
  CACHE_READ_FACTOR,
  managerKinds,
  runManagerBySource,
  runManagerTokens,
  totalTokens,
  wholeRunUsage,
  type LoopIdleSettings,
  type LoopComment,
  type LoopRun,
  type RunEngine,
  LOOP_MODELS,
  LOOP_EFFORTS,
  type LoopEffort,
  type LoopSetAllInput,
  type LoopRunDetailResponse,
  type LoopView,
  type LoopsResponse,
  type Feedback,
  type FeedbackListResponse,
  type TasksResponse,
  type TaskSummary,
  TASK_PRIORITY_LABEL,
  TASK_STATUS_LABEL,
  loopQueues,
  loopWords,
  offQueueTask,
  queueCandidates,
  queueOrder,
  staleHours,
  loopAsks,
  type TokenUsage,
  isOpenStatus,
} from '@agent-manager-delux/shared';
import { ActionIcon, Alert, Anchor, Autocomplete, Badge, Box, Button, Checkbox, Divider, FocusTrap, Group, Indicator, Menu, Modal, Pagination, Paper, Popover, SegmentedControl, Select, SimpleGrid, Stack, Table, Tabs, Text, Textarea, TextInput, Title, Tooltip, UnstyledButton } from '@mantine/core';
import { IconAdjustmentsHorizontal, IconAlertOctagon, IconAlertTriangle, IconChartBar, IconCircleCheck, IconClock, IconCopy, IconExclamationMark, IconExternalLink, IconFilePlus, IconFileText, IconHistory, IconMessage, IconPencil, IconMessageQuestion, IconPlayerPauseFilled, IconPlayerPlayFilled } from '@tabler/icons-react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { IconArrowUp, IconChevronDown, IconChevronRight, IconCrown, IconListNumbers, IconPlaylistAdd, IconRefresh, IconSettings, IconTrash, IconX } from '@tabler/icons-react';
import { useMediaQuery } from '@mantine/hooks';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { LeadMap, type LoopLook } from '../components/LeadMap';
import { DEFAULT_METRIC_PERIOD, LoopMetrics, loopsTotals, jobNow, runGoing, runParts, runSpanSeconds, runSections, UNNAMED, type LoopsTotals, type Section } from '../components/LoopMetrics';
import { LoopReviewButton, ReviewAllLoops } from '../components/LoopReview';
import { LoopIdleItems, LoopIdleNote, LoopIdleNumbers } from '../components/LoopIdle';
import { LoopContextLine, LoopSubAgentsLine, LoopRunSettingsButton, restartState } from '../components/LoopRunSettings';
import { NewTask } from '../components/NewTask';
import { NewLoopButton, PendingLoops } from '../components/NewLoop';
import { PROJECT_LIST, projectChoices, useKnownProjects, withKnownProjects } from '../hooks/useKnownProjects';
import { PermissionPrompts } from '../components/PermissionPrompts';
import { PageHeader } from '../components/PageHeader';
import { AgentAnswer, LiveReply, liveMessages } from '../components/LiveReply';
import { useBlocked } from '../hooks/useBlocked';
import { loopsWithBlocked } from '../lib/blocked';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { api } from '../lib/api';
import { askInChatPath } from '../lib/askInChat';
import { flashState } from '../lib/flash';
import { agentPath, modelLabel } from '../lib/labels';
import { settingLabel, switchedModel, type ModelSwitch } from '../lib/loopModel';
import { notifyError, notifySuccess } from '../lib/notify';
import { taskPath, taskRef, tasksNamedIn } from '../lib/tasks';
import { parsePeriod } from '../lib/taskMetrics';
import { formatCount } from '../lib/reporting';
import { useClientNow } from '../lib/time';
import { usePolling } from '../lib/usePolling';
import { useUrlState } from '../lib/urlState';
import { useDraft } from '../lib/useDraft';

const POLL_MS = 15_000;
/** A loop shows as Working (busy elsewhere) once it's this far past when its next run was due. */
const LATE_FACTOR = 1.25;
const LATE_GRACE_MS = 60_000;
const NUMERIC = { fontVariantNumeric: 'tabular-nums' } as const;

const loadLoops = (signal: AbortSignal) => api.loops(signal);
const loadTasks = (signal: AbortSignal) => api.tasks(signal);
/** The board changes slowly next to the loops: every two minutes is enough to know which tasks there are. */
const TASKS_POLL_MS = 120_000;

/** Whether a project has a task, by key; null until the tasks are loaded. Read once by the page, for every card's finished work. */
const TaskKeysContext = createContext<((project: string, key: string) => boolean) | null>(null);

/** The tasks there are, by project and key (taskRef), for the queues; null until they're loaded. */
const BoardContext = createContext<Map<string, TaskSummary> | null>(null);

/** The task a loop's finished work names (tasksNamedIn), the first if several, or null. */
function useNamedTask(loop: LoopView): (title: string) => string | null {
  const has = useContext(TaskKeysContext);
  const project = loop.project;
  return (title) => (project ? (tasksNamedIn(title, has ? (key) => has(project, key) : null)[0] ?? null) : null);
}
const loadFeedback = (signal: AbortSignal) => api.feedback(signal);
/** The Feedback tab's list, for the questions each loop waits on the person for: as often as the tab's badge. */
const FEEDBACK_POLL_MS = 20_000;

type LoopStatus = 'running' | 'lost' | 'waiting' | 'working' | 'paused' | 'resting' | 'stopped' | 'untimed';

const STATUS: Record<LoopStatus, { label: string; color: string; about: string }> = {
  running: { label: 'Running', color: 'green', about: 'A run is going now: the ring fills with what it is doing.' },
  lost: {
    label: 'Not reporting',
    color: 'orange',
    about: "A run is open, but its session went on without it: what it does now isn't counted for the run. The run ends at the loop's next run.",
  },
  waiting: { label: 'Waiting', color: 'blue', about: 'Between runs. The ring shows what the last run was doing.' },
  working: { label: 'Working', color: 'blue', about: 'Its next run was due a while ago: the agent is likely busy with something else and will run it when it can.' },
  paused: { label: 'Paused', color: 'gray', about: 'You paused it: it does nothing until you resume it, then runs at once.' },
  resting: { label: 'Stopped: nothing to do', color: 'gray', about: 'It had nothing to do for a while, so it stopped. New work, or Run now, starts it again.' },
  stopped: { label: 'Stopped', color: 'gray', about: 'The session that ran it has ended or stopped reporting, so nothing runs it until it starts again.' },
  untimed: { label: 'No cadence', color: 'gray', about: "The agent hasn't said how often it runs." },
};
// A waiting loop whose Run now was asked, until its session starts the run.
const STARTING_ABOUT = 'Run now was asked: its session starts the run when it reads the message.';

function statusOf(loop: LoopView, now: number): LoopStatus {
  const alive = loop.agentState === 'working' || loop.agentState === 'waiting' || loop.agentState === 'idle';
  // Open, but its session finished requests since without it: not running, whatever it last said.
  if (alive && lostLoopRun(loop, now)) return 'lost';
  // Shutdowns ask the same (loopRunGoing), so a shutdown waits on what shows Running here.
  if (loopRunGoing(loop, now)) return 'running';
  if (!alive) return 'stopped';
  if (loop.paused) return 'paused';
  if (loop.idleStop) return 'resting';
  if (!loop.cadenceSeconds || !loop.lastRunAt) return 'untimed';
  // Just resumed: its session is being asked to run it, however long ago it last ran.
  if (loop.resumeWait?.sentAt) return 'waiting';
  const elapsed = now - Date.parse(loop.lastRunAt);
  return elapsed > loopEverySeconds(loop)! * 1000 * LATE_FACTOR + LATE_GRACE_MS ? 'working' : 'waiting';
}

/**
 * A loop far behind its cadence has something wrong that won't clear by
 * itself: it goes to the top of the page with what's wrong and, from its agent's state and its last
 * run, the manager's guess at why. Errors: nothing will start its next run. Warnings: it runs once
 * something else clears. The guess is a way in: Ask why has a session look into it.
 */
interface LoopProblem {
  level: 'error' | 'warning';
  title: string;
  /** What's wrong, then why: the first line says what, the rest are the guess. */
  why: string[];
}

/**
 * The cadence change the owner (or auto) made, while it's the one in force. Its last step says
 * whether its agent follows it: on time, late, or not shown by a run yet.
 */
function cadenceSet(loop: LoopView): { change: CadenceChange; last: CadenceStep } | null {
  const c = loop.cadenceChange;
  if (!c || c.seconds !== loop.cadenceSeconds || (loop.cadenceBy !== 'owner' && loop.cadenceBy !== 'auto')) return null;
  const last = c.steps[c.steps.length - 1];
  return last ? { change: c, last } : null;
}

/** Behind this many cadences, and at least this long past due, a loop is checked for a cause. */
const STALL_CADENCES = 3;
const STALL_MIN_MS = 60 * 60_000;

/** Why a stopped loop's session isn't running it, for its badge. */
function stoppedWhy(loop: LoopView): string {
  return loop.agentState === 'failed'
    ? "Its session's last request failed (an API error or a crash), and nothing has started it again."
    : loop.agentState === 'stopped'
      ? 'Its session ended (closed, or the loop was stopped in it), so nothing starts its runs.'
      : 'Its session stopped reporting (its window closed, or the PC is off or asleep), so nothing starts its runs.';
}

function loopProblem(loop: LoopView, status: LoopStatus, now: number): LoopProblem | null {
  return scheduleProblem(loop, status, now) ?? longJobProblem(loop, now);
}

const LONG_JOB = 'Long job';

/** A job it queued (in any run) going for hours without saying it's done: most likely finished unsaid, or stuck. */
function longJobProblem(loop: LoopView, now: number): LoopProblem | null {
  const job = loopOpenJob(loop, now);
  if (!job) return null;
  const since = Date.parse(job.startedAt ?? job.queuedAt);
  if (now - since < LOOP_JOB_LONG_SECONDS * 1000) return null;
  const what = `${job.task ? ` for ${job.task}` : ''}${job.reason ? ` (${job.reason})` : ''}`;
  const doing = job.state === 'queued' ? `has waited for ${job.lock ? `the ${job.lock} lock` : 'its lock'}` : 'has been running';
  const later = loop.runs[0] && loop.runs[0].id !== job.runId ? ` Its loop has run since (the last at ${clock(Date.parse(loop.runs[0].startedAt))}) without ending it.` : '';
  const capAt = Date.parse(job.queuedAt) + LOOP_JOB_MAX_SECONDS * 1000;
  return {
    level: 'warning',
    title: LONG_JOB,
    why: [
      `Its ${job.name} job${what} ${doing} for ${span(now - since)}, since ${clock(since)}, and hasn't said it's done.`,
      `Most likely it finished and its session never ran agentctl loop job done, or it's stuck.${later} A shutdown on ${loop.machine} waits for it; it counts as done at ${clock(capAt)} if it never says so.`,
    ],
  };
}

function scheduleProblem(loop: LoopView, status: LoopStatus, now: number): LoopProblem | null {
  if (loop.paused || status === 'running' || status === 'resting' || loop.resumeWait?.sentAt) return null;
  const run = loop.runs[0];
  const sinceRun = loop.lastRunAt ? now - Date.parse(loop.lastRunAt) : null;
  const lost = status === 'lost' ? lostLoopRun(loop, now) : null;
  if (lost) {
    const word = Date.parse(lost.lastWord);
    const named = loop.status && !loop.status.auto ? shownLoopStatus(loop.status.name) : null;
    return {
      level: 'warning',
      title: 'Not reporting',
      why: [
        `Its run from ${clock(Date.parse(lost.run.startedAt))} is still open, but nothing has come in for it since ${clock(word)} (${span(now - word)} ago): its session has finished requests since without ending it, so what it does now (its tokens, finished work and statuses) isn't counted for the loop.`,
        `Its session most likely never noted the run: loop run's output was cut short (piped into Select-Object -First 1 or head) before agentctl could note it (agentctl now notes it before printing anything).${named ? ` The ${named} it named says only how the run began.` : ''} The run ends at the loop's next run.`,
      ],
    };
  }
  // A loop whose session ended is just stopped: nothing to fix, and its badge says why.
  if (status === 'stopped') return null;
  if (!loop.cadenceSeconds || sinceRun === null) return null;
  const set = cadenceSet(loop);
  // Until its agent follows a new cadence, its runs may still come on the old one.
  const following = !set || set.last.step === 'onTime' || set.last.step === 'rescheduled';
  const cadence = !following && set.change.fromSeconds ? Math.max(set.change.fromSeconds, loop.cadenceSeconds) : loopEverySeconds(loop)!;
  const due = cadence * 1000;
  const setAgo = set ? `${span(now - Date.parse(set.change.steps[0]!.at))} ago` : '';
  if (sinceRun < due * STALL_CADENCES || sinceRun - due < STALL_MIN_MS) {
    // Not stalled, but its runs don't keep the cadence set: its schedule never changed.
    if (set?.last.step !== 'late') return null;
    return {
      level: 'warning',
      title: 'Cadence not kept',
      why: [
        `Set to every ${formatCadence(set.change.seconds)} ${setAgo}. ${set.last.note ?? 'Its runs still come further apart'}.`,
        "Its agent hasn't changed the schedule that wakes its session, though each run is told the cadence in force.",
      ],
    };
  }
  const behind = `No run for ${span(sinceRun)}: it runs every ${formatCadence(cadence)}, so about ${Math.floor(sinceRun / due)} runs were missed.`;
  const pending =
    set && !following ? [`It was set to every ${formatCadence(set.change.seconds)} ${setAgo}, and its agent ${set.last.step === 'asked' ? 'is told at its next run' : set.last.step === 'seen' ? 'was told at its last run' : "hasn't followed it yet"}.`] : [];
  if (loop.agentState === 'waiting') {
    // Its session's own words for what it's stopped on, when it said.
    const on = loop.agentWaitingOn?.trim();
    const stopped = on && on !== 'Waiting for you' ? `Its session on ${loop.machine} is stopped on: "${on}".` : `Its session on ${loop.machine} is stopped at a permission prompt or a question.`;
    return { level: 'warning', title: 'Waiting on you', why: [behind, `${stopped} It carries on once that is answered.`, ...pending] };
  }
  if (loop.agentState === 'working')
    return { level: 'warning', title: 'Busy elsewhere', why: [behind, 'Its session is busy with other work: the next run comes when that request ends.', ...pending] };
  return {
    level: 'error',
    title: 'Stalled',
    why: [behind, `Its session is open but idle, and has been since its last run ${span(sinceRun)} ago: nothing is going to wake it, so its schedule has stopped.`, ...lastRunWhy(loop, run, now), ...pending],
  };
}

/** What the last run says about why nothing came after it. */
function lastRunWhy(loop: LoopView, run: LoopRun | undefined, now: number): string[] {
  if (!run) return [];
  const doing = run.segments?.at(-1)?.name;
  const at = `${clock(Date.parse(run.startedAt))}${doing ? `, in ${shownLoopStatus(doing)}` : ''}`;
  const job = (loop.jobs ?? []).filter((j) => j.runId === run.id).at(-1);
  const out: string[] = [];
  if (run.endedByTurn && !run.note) out.push(`Its last run (${at}) never said it ended (a Run: line or loop end): its request ended mid-run, so it most likely never set up its next run.`);
  if (job) {
    const end = loopJobEnd(job, now);
    out.push(
      job.state === 'failed'
        ? `It was waiting on a ${job.name} job that failed${end ? ` ${span(now - end)} ago` : ''}, and nothing brought it back after.`
        : end
          ? `It was waiting on a ${job.name} job that ended ${span(now - end)} ago${job.endedAt ? '' : ' (it never said it was done)'}, and nothing brought it back after.`
          : `It is waiting on a ${job.name} job that is still ${job.state === 'queued' ? 'queued for the lock' : 'running'}.`,
    );
  }
  return out;
}

/** "42s", "12m 04s", "3h 12m", "2d 4h". */
function span(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const tokensOf = (usage: TokenUsage[]) => usage.reduce((sum, u) => sum + totalTokens(u), 0);
const cachedOf = (usage: TokenUsage[]) => usage.reduce((sum, u) => sum + u.cacheRead, 0);
/**
 * A run's tokens (cache reads left out), and apart from them its cache reads: its conversation read
 * again at every step, so a short run with a long history counts a lot of them.
 */
function tokenLine(usage: TokenUsage[]): string {
  const total = tokensOf(usage);
  const cached = cachedOf(usage);
  return cached > 0 ? `${formatCount(total)} tokens, and ${formatCount(cached)} cache reads` : `${formatCount(total)} tokens`;
}

/**
 * All a run used, and the part counted after its requests: its session's work until the next run,
 * and its sub-agents that finished later. Null when it reported none.
 */
function runTokenLine(run: LoopRun): string | null {
  const whole = wholeRunUsage(run);
  if (!whole.length) return null;
  const after = tokensOf(run.after ?? []);
  return `${tokenLine(whole)}${after ? `, ${formatCount(after)} of them after its requests` : ''}`;
}

/** "Opus 5.5 · max": a run's model and effort, as its replies really ran. */
function engineText(e: RunEngine): string {
  const model = LOOP_MODELS.find((m) => m.value === e.model)?.label ?? e.model.replace(/^claude-/, '');
  return e.effort ? `${model} · ${e.effort}` : model;
}

const enginesText = (run: LoopRun) => (run.engines?.length ? run.engines.map(engineText).join(', ') : null);

/** Where its runs by model and effort, and its sub-agents, are: the Reporting tab's row for it. */
function ByModelLink({ loop }: { loop: LoopView }) {
  return (
    <Text size="xs">
      <Anchor
        component={Link}
        to={`/reporting?${new URLSearchParams({ period: '10080', ...(loop.project ? { project: loop.project } : {}), view: 'loops' })}`}
        state={flashState([`loop-cost-${loop.id}`])}
        size="xs"
      >
        Its runs by model and effort, its sub-agents and what each part costs, on the Reporting tab
      </Anchor>
    </Text>
  );
}

/**
 * "Extra, from Agent Manager Delux: 12K, 0.9% of the run with cache reads calculated: extra requests 8K, …";
 * null where not counted apart. A ballpark: its new tokens and its cache reads (calculated).
 */
function runManagerLine(run: LoopRun): string | null {
  const tokens = runManagerTokens(run);
  const bySource = runManagerBySource(run);
  const all = wholeRunUsage(run).reduce((sum, u) => sum + ballparkTokens(u), 0);
  if (tokens === null || !bySource || all <= 0) return null;
  const kinds = managerKinds({ tokens, requests: (run.managerRequests ?? 0) * CACHE_READ_FACTOR, bySource: Object.entries(bySource) });
  return `Extra, from Agent Manager Delux: ${formatCount(tokens)}, ${((tokens / all) * 100).toFixed(1)}% of the run with cache reads calculated: ${kinds.map(([k, t]) => `${k} ${formatCount(t)}`).join(', ')}`;
}

/** "40% on Sonnet 5.5 71%, Opus 5.5 29%": the sub-agents' part of `all` tokens, and their models; null with none. */
function subText(byModel: Record<string, number>, all: number): string | null {
  const models = Object.entries(byModel)
    .map(([m, t]) => [m.replace(/\[[^\]]*\]$/, ''), t] as const)
    .reduce<Record<string, number>>((acc, [m, t]) => ({ ...acc, [m]: (acc[m] ?? 0) + t }), {});
  const tokens = Object.values(models).reduce((a, b) => a + b, 0);
  if (tokens <= 0 || all <= 0) return null;
  const on = Object.entries(models)
    .sort((a, b) => b[1] - a[1])
    .filter(([, t]) => t >= 0.01 * tokens)
    .map(([m, t]) => `${modelLabel(m)} ${Math.round((t / tokens) * 100)}%`)
    .join(', ');
  return `${Math.round((tokens / all) * 100)}% on ${on}`;
}

/** "3 sub-agents, 42m of their time: 1.2M tokens, 40% on Sonnet 5.5 71%, Opus 5.5 29%"; null with none. */
function runSubagentLine(run: LoopRun): string | null {
  const s = run.subagents;
  if (!s || (!s.count && !s.usage.length)) return null;
  const byModel: Record<string, number> = {};
  for (const u of s.usage) byModel[u.model] = (byModel[u.model] ?? 0) + tokensOf([u]);
  const share = subText(byModel, tokensOf(wholeRunUsage(run)));
  const who = `${s.count} sub-agent${s.count === 1 ? '' : 's'}${s.seconds ? `, ${span(s.seconds * 1000)} of their time in all` : ''}`;
  return `${who}${s.usage.length ? `: ${formatCount(tokensOf(s.usage))} tokens, ${share ?? 'none'} of the run's` : ''}`;
}

const RING = 74;
const STROKE = 6;
const RADIUS = (RING - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** A cadence's clock hand: from just outside the time in the middle to a little past the ring. */
const HAND_FROM = RADIUS - STROKE / 2 - 8;
const HAND_OUT = 4;
const HAND_WIDTH = 4;

type ColorOf = (name: string) => string;

/** "Build 4m 10s, Tests 1m 02s". */
const describeParts = (parts: [string, number][]) => parts.map(([name, seconds]) => `${name} ${span(seconds * 1000)}`).join(', ');

/** Typical run length: the median of the finished runs kept. */
function typicalRunSeconds(loop: LoopView, now: number): number | null {
  const ended = loop.runs.filter((r) => !runGoing(loop, r, now)).map((r) => runSpanSeconds(loop, r, now));
  if (ended.length === 0) return null;
  const sorted = ended.sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * What the loop's going run is in now, and since when: the status its agent named while its request
 * goes, else what its jobs are doing (Locked while one waits for the lock). Null between runs.
 */
function runNow(loop: LoopView, status: LoopStatus, now: number): { name: string; since: number } | null {
  const run = loop.runs[0];
  if (status !== 'running' || !run || !runGoing(loop, run, now)) return null;
  if (!run.endedAt && loop.status) return { name: shownLoopStatus(loop.status.name), since: Date.parse(loop.status.since) };
  const job = loopJobStretches(run, loop.jobs, now).at(-1);
  return job && Date.parse(job.to) >= now - 1000 ? { name: job.name, since: Date.parse(job.from) } : null;
}

/**
 * The loop's ring: the run going now, or the last one, split by what it was doing. While a run goes
 * the ring fills, in the colors of its statuses, against how long its runs usually take; once it
 * ends the ring is full, and the next run starts a new one.
 */
function Ring({ loop, status, now, colorOf, onOpen, starting = false }: { loop: LoopView; status: LoopStatus; now: number; colorOf: ColorOf; onOpen: (run: string) => void; starting?: boolean }) {
  const [hover, setHover] = useState<string | null>(null);
  const ringBox = useRef<HTMLDivElement>(null);
  // Run now was clicked: an empty ring at 0:00 until its session starts the run.
  if (starting) return <StartingRing />;
  const run = loop.runs[0];
  const going = status === 'running' && run && runGoing(loop, run, now);
  // A run its session lost is still the one shown: open, with its time since unnamed.
  const lost = status === 'lost' && run ? run : null;
  const shown = going || lost ? run : loop.runs.find((r) => !runGoing(loop, r, now));
  const parts = shown ? runParts(loop, shown, now) : [];
  // What a going run is in now, as the ring's text says it: drawn last, under the hand.
  const current = runNow(loop, status, now)?.name ?? null;
  const currentAt = current ? parts.findIndex(([name]) => name === current) : -1;
  if (currentAt >= 0) parts.push(...parts.splice(currentAt, 1));
  // Between runs, the ring goes on in black for the time it's been idle since the last one.
  const idle = !going && !lost && shown && status !== 'paused' && status !== 'resting' && status !== 'stopped' ? idleAfter(loop, shown, now) : null;
  if (idle) parts.push([IDLE, (idle.to - idle.from) / 1000]);
  const total = parts.reduce((sum, [, s]) => sum + s, 0);
  // Beside its idle time the run is drawn on a square-root scale, as in the Runs tab, so a few
  // seconds' work after minutes idle still shows. The text and tooltip keep the real times.
  const idleSeconds = idle ? (idle.to - idle.from) / 1000 : 0;
  const runSeconds = total - idleSeconds;
  const runShare = idleSeconds > 0 && runSeconds > 0 ? Math.sqrt(runSeconds / total) : 1;
  const drawn: [string, number][] = runShare < 1 ? parts.map(([name, s]) => [name, name === IDLE ? 1 - runShare : (s / runSeconds) * runShare]) : parts;
  const drawnTotal = drawn.reduce((sum, [, s]) => sum + s, 0);
  const sinceRun = loop.lastRunAt ? now - Date.parse(loop.lastRunAt) : 0;
  const hand = cadenceHand(loop, status, sinceRun);
  let fraction = shown ? 1 : 0;
  if (hand && shown) {
    // The hand writes the ring: its run, then its idle time, laid along the cadence up to the hand.
    fraction = Math.max(0.015, hand.fraction);
  } else if (going) {
    // With no cadence it fills against a usual run, and stays short of full until the run ends.
    const typical = typicalRunSeconds(loop, now) ?? 600;
    fraction = Math.min(0.92, Math.max(0.03, total / typical));
  }
  let big = '–';
  let small = '';
  if (going) {
    big = span(runSpanSeconds(loop, run, now) * 1000);
    small = current ?? 'running';
  } else if (lost) {
    big = span(runSpanSeconds(loop, lost, now) * 1000);
    small = 'not reporting';
  } else if (status === 'paused' || status === 'resting' || status === 'stopped') {
    big = status === 'paused' ? 'Paused' : status === 'resting' ? 'Resting' : 'Stopped';
    small = loop.lastRunAt ? `ran ${span(sinceRun)} ago` : 'never ran';
  } else if (shown) {
    const ran = span(runSpanSeconds(loop, shown, now) * 1000);
    big = idle ? span(idle.to - idle.from) : ran;
    small = idle ? `idle · last run took ${ran}` : `last run, ${span(sinceRun)} ago`;
  } else {
    small = 'never ran';
  }
  // Each status an arc of the ring, in turn, with a hairline between them. The hairline never
  // takes a status's whole arc: a short one keeps a sliver.
  const gap = drawn.length > 1 ? 1.5 : 0;
  let at = 0;
  const arcs = drawn.map(([name, weight]) => {
    const length = drawnTotal > 0 ? (weight / drawnTotal) * fraction * CIRCUMFERENCE : 0;
    const arc = { name, start: at, full: length, length: Math.max(name === IDLE ? 0 : Math.min(length, 2), length - gap) };
    at += length;
    return arc;
  });
  // Past its cadence the ring turns into a spiral, a turn inward for each cadence gone by.
  const turns = hand ? Math.min(SPIRAL_TURNS, sinceRun / ((loopEverySeconds(loop) ?? 1) * 1000)) : 0;
  const spiral = shown && turns > 1 ? spiralArcs(drawn, drawnTotal, turns) : null;
  // The hand is the pen: it takes the color of the status the loop is in now, black while it's idle.
  const drawing = current ?? (parts.length ? parts[parts.length - 1]![0] : null);
  const pen = drawing ? (drawing === IDLE ? IDLE_COLOR : colorOf(drawing)) : null;
  const which = going || lost ? 'This run so far' : 'Last run';
  const label = `${STATUS[status].label}: ${big}${small ? ` ${small}` : ''}${parts.length ? `. ${which}: ${describeParts(parts)}` : ''}${hand ? `. ${hand.about}` : ''}`;
  // Which arc is under the pointer, by its angle round the ring: a sliver gets a few degrees of it.
  const pick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (spiral) return;
    const box = ringBox.current?.getBoundingClientRect();
    if (!box?.width) return;
    const scale = box.width / RING;
    const dx = (e.clientX - box.left - box.width / 2) / scale;
    const dy = (e.clientY - box.top - box.height / 2) / scale;
    if (Math.abs(Math.hypot(dx, dy) - RADIUS) > STROKE + 3) return setHover(null);
    const angle = Math.atan2(dx, -dy);
    const pos = ((angle < 0 ? angle + 2 * Math.PI : angle) / (2 * Math.PI)) * CIRCUMFERENCE;
    const hits = arcs.filter((a) => a.full > 0 && Math.abs(pos - (a.start + a.full / 2)) <= Math.max(a.full, 6) / 2).sort((a, b) => a.full - b.full);
    setHover(hits[0]?.name ?? null);
  };
  const hovered = hover && shown ? parts.find(([name]) => name === hover) : undefined;
  let callout: ReactNode = null;
  if (hovered && shown) {
    const [name, seconds] = hovered;
    const color = name === IDLE ? IDLE_COLOR : colorOf(name);
    // It starts at the ring's left edge; its pointer goes over the middle of the arc.
    const width = ringBox.current?.offsetWidth ?? RING;
    const arc = spiral ? undefined : arcs.find((a) => a.name === name);
    const x = arc ? ((RING / 2 + RADIUS * Math.sin(((arc.start + arc.full / 2) / CIRCUMFERENCE) * 2 * Math.PI)) / RING) * width : width / 2;
    const half = RING_CALLOUT_WIDTH / 2;
    callout = (
      <div className="am-run-callout am-ring-callout" style={{ left: `${half}px`, ['--am-callout-color' as string]: color, ['--am-pointer-dx' as string]: `${x - half}px` }} role="status">
        {name === IDLE && idle ? (
          <>
            <div className="am-run-callout-head">
              <span className="am-share-dot" data-idle style={{ background: IDLE_COLOR }} aria-hidden />
              <strong>{IDLE}</strong>
              <span className="am-run-callout-time">{span(idle.to - idle.from)}</span>
            </div>
            <div className="am-run-callout-note">Since the last run ended, at {clock(idle.from)}</div>
            {hand && <div className="am-run-callout-note">{hand.about}</div>}
          </>
        ) : (
          <StatusCallout loop={loop} run={shown} name={name} seconds={seconds} share={runSeconds > 0 ? (seconds / runSeconds) * 100 : null} now={now} colorOf={colorOf} more="click the ring to see them" />
        )}
      </div>
    );
  }
  return (
    <Tooltip label={`${parts.length ? `${which}: ${describeParts(parts)}` : STATUS[status].about}${hand ? ` ${hand.about}` : ''}`} multiline maw={300} openDelay={150} disabled={Boolean(callout)}>
      <div
        className="am-loop-timer"
        role="img"
        aria-label={label}
        data-dim={status === 'paused' || status === 'resting' || status === 'stopped' || undefined}
        data-hovering={callout ? true : undefined}
        onMouseMove={pick}
        onMouseLeave={() => setHover(null)}
        onClick={shown ? () => onOpen(shown.id) : undefined}
      >
        <div className="am-loop-ring" ref={ringBox}>
          {callout}
          <svg width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`} aria-hidden>
            {!spiral && <circle cx={RING / 2} cy={RING / 2} r={RADIUS} fill="none" stroke="var(--mantine-color-default-border)" strokeWidth={STROKE} />}
            {spiral?.map((a, i) => (
              <path
                key={`${a.name}-${i}`}
                className="am-loop-arc"
                d={a.d}
                fill="none"
                stroke={a.name === IDLE ? IDLE_COLOR : colorOf(a.name)}
                strokeWidth={(a.name === IDLE ? SPIRAL_STROKE : SPIRAL_STROKE * WORK_THICKER) * (hover === a.name ? 1.6 : 1)}
                strokeLinecap="butt"
                data-hover={hover === a.name || undefined}
                onMouseEnter={() => setHover(a.name)}
              />
            ))}
            {!spiral && arcs.map((a) => (
              <circle
                key={a.name}
                className="am-loop-arc"
                cx={RING / 2}
                cy={RING / 2}
                r={RADIUS}
                fill="none"
                stroke={a.name === IDLE ? IDLE_COLOR : colorOf(a.name)}
                strokeWidth={(a.name === IDLE ? STROKE : STROKE * WORK_THICKER) * (hover === a.name ? 1.6 : 1)}
                data-hover={hover === a.name || undefined}
                strokeDasharray={`${a.length} ${CIRCUMFERENCE}`}
                strokeDashoffset={-a.start}
              />
            ))}
            {hand && (
              // A clock hand from inside the ring out past it: where the loop is in its cadence now.
              <g className="am-loop-hand" data-over={(hand.over && !pen) || undefined} style={{ ...(pen ? { stroke: pen } : {}), transform: `rotate(${(spiral ? (sinceRun / ((loopEverySeconds(loop) ?? 1) * 1000)) % 1 : hand.fraction) * 360}deg)`, transformOrigin: `${RING / 2}px ${RING / 2}px` }}>
                <line x1={RING / 2 + HAND_FROM} y1={RING / 2} x2={RING / 2 + RADIUS + STROKE / 2 + HAND_OUT} y2={RING / 2} strokeWidth={HAND_WIDTH} strokeLinecap="round" />
              </g>
            )}
          </svg>
          <div className="am-loop-ring-text">
            <Text fw={700} fz={big.length > 7 ? 10 : 12} lh={1.1} style={NUMERIC}>
              {big}
            </Text>
          </div>
        </div>
      </div>
    </Tooltip>
  );
}

/** The ring of a loop asked to run now, before its session starts the run: empty, at 0:00. */
function StartingRing() {
  return (
    <Tooltip label="Asked its session to run now: the run shows here when it starts." multiline maw={260} openDelay={150}>
      <div className="am-loop-timer" role="img" aria-label="Starting: asked its session to run now">
        <div className="am-loop-ring">
          <svg width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`} aria-hidden>
            <circle cx={RING / 2} cy={RING / 2} r={RADIUS} fill="none" stroke="var(--mantine-color-default-border)" strokeWidth={STROKE} />
          </svg>
          <div className="am-loop-ring-text">
            <Text fw={700} fz={12} lh={1.1} style={NUMERIC}>
              0:00
            </Text>
          </div>
        </div>
      </div>
    </Tooltip>
  );
}

/** At most this many turns of the spiral, a cadence each, before it stops growing. */
const SPIRAL_TURNS = 3;
/** How far in each turn of the spiral sits, and how thick its line is. */
const SPIRAL_PITCH = 5;
const SPIRAL_STROKE = 3.2;
/** A run's statuses are drawn this much thicker than its idle time, so the work stands out. */
const WORK_THICKER = 1.5;

/** A point of the spiral `u` turns along: each turn sits SPIRAL_PITCH further in. */
function spiralPoint(u: number): string {
  const r = RADIUS + (STROKE - SPIRAL_STROKE) / 2 - u * SPIRAL_PITCH;
  const a = u * 2 * Math.PI;
  return `${(RING / 2 + r * Math.cos(a)).toFixed(2)} ${(RING / 2 + r * Math.sin(a)).toFixed(2)}`;
}

/** The ring's parts laid along a spiral of `turns` turns, each as a path. */
function spiralArcs(parts: [string, number][], total: number, turns: number): { name: string; d: string }[] {
  const out: { name: string; d: string }[] = [];
  const gap = parts.length > 1 ? 0.008 : 0;
  let at = 0;
  for (const [name, seconds] of parts) {
    const length = total > 0 ? (seconds / total) * turns : 0;
    const from = at;
    const to = Math.max(from, at + length - gap);
    at += length;
    if (to - from < 0.001) continue;
    const steps = Math.max(2, Math.ceil((to - from) * 120));
    const points: string[] = [];
    for (let i = 0; i <= steps; i++) points.push(spiralPoint(from + ((to - from) * i) / steps));
    out.push({ name, d: `M ${points.join(' L ')}` });
  }
  return out;
}

/**
 * The ring's clock hand: the time since the last run started against the cadence the agent runs on
 * now, a full turn at its next run. Past due, it stays at the top.
 */
function cadenceHand(loop: LoopView, status: LoopStatus, sinceRun: number): { fraction: number; over: boolean; about: string } | null {
  const cadenceNow = loopEverySeconds(loop);
  if (status === 'paused' || status === 'resting' || status === 'stopped' || !loop.lastRunAt || !cadenceNow) return null;
  const left = cadenceNow * 1000 - sinceRun;
  const every = formatCadence(cadenceNow);
  return {
    fraction: Math.min(1, Math.max(0, sinceRun / (cadenceNow * 1000))),
    over: left < 0,
    about: left < 0 ? `Runs every ${every}: its next run is ${span(-left)} past due.` : `Runs every ${every}: next run in about ${span(left)}.`,
  };
}

/** One run as a bar split by what it was doing: the ring unrolled. */
function RunBar({ loop, run, now, colorOf, longest, plain }: { loop: LoopView; run: LoopRun; now: number; colorOf: ColorOf; longest: number; plain?: boolean }) {
  const parts = runParts(loop, run, now);
  const seconds = runSpanSeconds(loop, run, now);
  return (
    <div className="am-loop-statusbar" data-running={runGoing(loop, run, now) || undefined} style={{ width: `${Math.max(3, (seconds / longest) * 100)}%` }} role="img" aria-label={describeParts(parts)}>
      {parts.map(([name, s]) =>
        plain ? (
          <span key={name} style={{ flexGrow: s, background: colorOf(name) }} />
        ) : (
          <Tooltip key={name} label={`${name}: ${span(s * 1000)}`} openDelay={100}>
            <span style={{ flexGrow: s, background: colorOf(name) }} />
          </Tooltip>
        ),
      )}
    </div>
  );
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** How wide a run bar's callout is (styles.css .am-run-callout). */
const CALLOUT_WIDTH = 300;

/** The legend's name for the time between runs. */
const IDLE = 'Idle';
const IDLE_COLOR = '#000000';

/**
 * The agent's time idle after a run: from the end of the run and its jobs to the start of the next
 * run, or to now after the latest one. None while the run is going.
 */
function idleAfter(loop: LoopView, run: LoopRun, now: number): { from: number; to: number } | null {
  if (runGoing(loop, run, now)) return null;
  const from = Date.parse(run.startedAt) + runSpanSeconds(loop, run, now) * 1000;
  const i = loop.runs.indexOf(run);
  const to = i > 0 ? Date.parse(loop.runs[i - 1]!.startedAt) : now;
  return to - from > 1000 ? { from, to } : null;
}

/** Runs' activity loaded for their bars' callouts: an ended run's stays; a run going is loaded again on each hover. */
const runDetails = new Map<string, Promise<LoopRunDetailResponse>>();

function loadRunDetail(loop: LoopView, run: LoopRun, going: boolean): Promise<LoopRunDetailResponse> {
  const key = `${loop.id}/${run.id}`;
  const known = runDetails.get(key);
  if (known && !going) return known;
  const load = api.loopRun(loop.id, run.id);
  runDetails.set(key, load);
  load.catch(() => runDetails.delete(key));
  return load;
}

/** How wide the last-runs chart's callout is (styles.css .am-bars-callout), and the ring's (.am-ring-callout). */
const BARS_CALLOUT_WIDTH = 260;
const RING_CALLOUT_WIDTH = 260;

/** Lines of a stretch shown in its callout. */
const CALLOUT_LINES = 3;

/**
 * One run as its stretches in order of time. Hovering a stretch grows it, so even a sliver can be
 * read, and a callout above says what it was, when, and what the agent did in it.
 */
function RunTimeline({ loop, run, now, colorOf, longest, showIdle }: { loop: LoopView; run: LoopRun; now: number; colorOf: ColorOf; longest: number; showIdle: boolean }) {
  const [hover, setHover] = useState<number | 'idle' | null>(null);
  const [detail, setDetail] = useState<LoopRunDetailResponse | null>(null);
  const [detailFailed, setDetailFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const hovering = hover !== null;
  const runIsGoing = runGoing(loop, run, now);
  // What it did is loaded on the first hover, not for every bar on the page.
  useEffect(() => {
    if (!hovering) return;
    let live = true;
    loadRunDetail(loop, run, runIsGoing)
      .then((d) => live && (setDetail(d), setDetailFailed(false)))
      .catch(() => live && setDetailFailed(true));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hovering, loop.id, run.id]);
  const sections = runSections(loop, run, detail?.events ?? [], now).filter((s) => s.to > s.from);
  const seconds = runSpanSeconds(loop, run, now);
  const idle = showIdle ? idleAfter(loop, run, now) : null;
  // Beside its idle time a run is drawn on a square-root scale, so a minute's work in an hour's
  // cycle still shows what it did; longer runs still draw longer. Alone, it's to scale.
  const share = Math.min(1, seconds / longest);
  const width = showIdle ? Math.max(12, Math.min(100, Math.sqrt(share) * 100)) : Math.max(3, share * 100);
  // The idle line runs on to the next run, in the room the bar has left.
  const idleShare = idle ? (idle.to - idle.from) / 1000 / longest : 0;
  const idleWidth = idle ? Math.max(0.5, Math.min(100 - width, (idleShare / Math.max(1e-6, 1 - share)) * (100 - width))) : 0;
  const total = sections.reduce((sum, s) => sum + (s.to - s.from), 0) || 1;
  // The hovered stretch takes at least a fifth of the bar.
  const grow = (i: number, s: Section) => Math.max(s.to - s.from, hover === i ? total * 0.2 : 0);
  const grown = sections.reduce((sum, s, i) => sum + grow(i, s), 0) || 1;
  let center = 0;
  if (hover === 'idle') center = width + idleWidth / 2;
  else if (hover !== null) {
    const before = sections.slice(0, hover).reduce((sum, s, i) => sum + grow(i, s), 0);
    center = ((before + grow(hover, sections[hover]!) / 2) / grown) * width;
  }
  const shown = hover === 'idle' && idle ? { name: IDLE, ...idle } : hover !== null && hover !== 'idle' ? sections[hover] : null;
  const shade = (name: string) => (name === IDLE ? '#6b6b6b' : colorOf(name));
  const going = runGoing(loop, run, now);
  const about = going ? 'Running' : run.idle && !run.note ? 'Nothing to do' : (run.note ?? 'No note');
  // The callout stays inside the row; its pointer moves to stay over the stretch.
  const rowWidth = box.current?.offsetWidth ?? 0;
  const at = (center / 100) * rowWidth;
  const half = CALLOUT_WIDTH / 2;
  const left = rowWidth > CALLOUT_WIDTH ? Math.min(Math.max(at, half), rowWidth - half) : at;
  return (
    <div className="am-run-timeline" ref={box} onMouseLeave={() => setHover(null)}>
      {shown && (
        <div
          className="am-run-callout"
          style={{ left: rowWidth ? `${left}px` : `${center}%`, ['--am-callout-color' as string]: shade(shown.name), ['--am-pointer-dx' as string]: `${at - left}px` }}
          role="status"
        >
          <div className="am-run-callout-head">
            <span className="am-share-dot" style={{ background: shown.name === IDLE ? IDLE_COLOR : colorOf(shown.name) }} aria-hidden />
            <strong>{shown.name}</strong>
            <span className="am-run-callout-time">
              {span(shown.to - shown.from)} · {clock(shown.from)}–{clock(shown.to)}
            </span>
          </div>
          {shown.name === IDLE ? (
            <div className="am-run-callout-note">{loop.runs.indexOf(run) > 0 ? 'Until the next run' : 'Since this run, so far'}</div>
          ) : (
            <CalloutLines lines={'lines' in shown ? shown.lines : []} loaded={detail !== null} failed={detailFailed} fallback={run.note ?? (going ? 'Running' : run.idle ? 'Nothing to do' : null)} />
          )}
        </div>
      )}
      <div className="am-loop-run-track am-run-track">
        <div className="am-loop-statusbar am-run-segments" data-running={going || undefined} style={{ width: `${width}%` }} role="img" aria-label={`${new Date(run.startedAt).toLocaleString()}, ${span(seconds * 1000)}: ${describeParts(runParts(loop, run, now))}. ${about}`}>
          {sections.map((s, i) => (
            <span key={`${s.name}-${s.from}`} data-hover={hover === i || undefined} onMouseEnter={() => setHover(i)} style={{ flexGrow: grow(i, s), background: colorOf(s.name) }} />
          ))}
        </div>
        {idle && <div className="am-run-idle" data-hover={hover === 'idle' || undefined} onMouseEnter={() => setHover('idle')} style={{ width: `${idleWidth}%` }} aria-label={`Idle ${span(idle.to - idle.from)} after it`} />}
      </div>
    </div>
  );
}

/** What the agent did in a hovered stretch: its first lines, and how many more the opened run shows. */
function CalloutLines({ lines, loaded, failed, fallback, more: moreHint = 'click the bar to see them' }: { lines: Section['lines']; loaded: boolean; failed: boolean; fallback: string | null; more?: string }) {
  if (!loaded) return <div className="am-run-callout-note">{failed ? (fallback ?? "Couldn't load what it did") : 'Loading what it did…'}</div>;
  if (lines.length === 0) return <div className="am-run-callout-note">{fallback ?? 'Nothing reported in this stretch'}</div>;
  const more = lines.length - CALLOUT_LINES;
  return (
    <div className="am-run-callout-note">
      {lines.slice(0, CALLOUT_LINES).map((l) => (
        <div key={l.key} className="am-run-callout-line">
          {l.finished && <IconCircleCheck size={12} className="am-run-callout-done" aria-label="Finished" />}
          {l.text}
          {l.times > 1 ? ` ×${l.times}` : ''}
        </div>
      ))}
      {more > 0 && (
        <div className="am-run-callout-more">
          and {more} more: {moreHint}
        </div>
      )}
    </div>
  );
}

/** What a run did, loaded while it's hovered: a run that's over once, a run going at each hover. */
function useRunDetail(loop: LoopView, run: LoopRun, now: number): { detail: LoopRunDetailResponse | null; failed: boolean } {
  const [got, setGot] = useState<{ run: string; detail: LoopRunDetailResponse | null; failed: boolean } | null>(null);
  const going = runGoing(loop, run, now);
  useEffect(() => {
    let live = true;
    loadRunDetail(loop, run, going)
      .then((detail) => live && setGot({ run: run.id, detail, failed: false }))
      .catch(() => live && setGot({ run: run.id, detail: null, failed: true }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loop.id, run.id]);
  return got?.run === run.id ? got : { detail: null, failed: false };
}

/** When a run was in a status: "10:05–10:12", or "3 stretches, 10:05–10:40"; with the day when it wasn't today. */
function stretchTimes(sections: Section[], now: number): string | null {
  const first = sections[0];
  const last = sections.at(-1);
  if (!first || !last) return null;
  const day = new Date(first.from).toDateString() === new Date(now).toDateString() ? '' : `${new Date(first.from).toLocaleDateString([], { month: 'short', day: 'numeric' })}, `;
  return `${day}${sections.length > 1 ? `${sections.length} stretches, ` : ''}${clock(first.from)}–${clock(last.to)}`;
}

/**
 * A callout's say on one status of a run: how long the run was in it, when, and what the agent did
 * in it, as the run shows it opened on the Runs tab.
 */
function StatusCallout({ loop, run, name, seconds, share, now, colorOf, more }: { loop: LoopView; run: LoopRun; name: string; seconds: number; share: number | null; now: number; colorOf: ColorOf; more: string }) {
  const { detail, failed } = useRunDetail(loop, run, now);
  const sections = runSections(loop, run, detail?.events ?? [], now).filter((s) => s.name === name && s.to > s.from);
  const times = stretchTimes(sections, now);
  return (
    <>
      <span className="am-run-callout-head">
        <span className="am-share-dot" style={{ background: colorOf(name) }} aria-hidden />
        <strong>{name}</strong>
        <span className="am-run-callout-time">
          {span(seconds * 1000)}
          {share !== null ? ` · ${share < 1 ? '<1' : Math.round(share)}%` : ''}
        </span>
      </span>
      {times && <span className="am-run-callout-note">{times}</span>}
      {sections.length === 0 && !run.segments && run.statusSeconds ? (
        <span className="am-run-callout-note">From before the order of its statuses was kept: {more.replace(/ them$/, ' what it did')}</span>
      ) : (
        <CalloutLines lines={sections.flatMap((s) => s.lines)} loaded={detail !== null} failed={failed} fallback={null} more={more} />
      )}
    </>
  );
}

/**
 * The latest runs, oldest on the left, each a column split by what it was doing: how tall is how
 * long it took. Hovering a part of a bar lights it up, with a callout above in its color saying
 * which status it was, how long the run spent in it and what the agent did in it. A click opens the
 * Runs tab, with the run of the bar clicked open in it.
 */
function RunHistory({ loop, now, colorOf, onOpen }: { loop: LoopView; now: number; colorOf: ColorOf; onOpen: (run: string | null) => void }) {
  const [hover, setHover] = useState<{ run: string; name: string; x: number } | null>(null);
  const box = useRef<HTMLButtonElement>(null);
  const shown = loop.runs.slice(0, 24).reverse();
  if (shown.length === 0) return null;
  const bars = shown.map((run) => ({ run, parts: runParts(loop, run, now), seconds: runSpanSeconds(loop, run, now), going: runGoing(loop, run, now) }));
  const longest = Math.max(1, ...bars.map((b) => b.seconds));
  // The callout's pointer goes to the middle of the part hovered, as the bar lays it out.
  const enter = (run: string, name: string) => (e: ReactMouseEvent<HTMLElement>) => {
    const part = e.currentTarget.getBoundingClientRect();
    const all = box.current?.getBoundingClientRect();
    setHover({ run, name, x: all ? part.left + part.width / 2 - all.left : 0 });
  };
  const bar = hover ? bars.find((b) => b.run.id === hover.run) : undefined;
  const part = bar?.parts.find(([name]) => name === hover?.name);
  let callout: ReactNode = null;
  if (hover && bar && part) {
    const total = bar.parts.reduce((sum, [, sec]) => sum + sec, 0) || 1;
    // It stays inside the chart; its pointer moves to stay over the part.
    const width = box.current?.offsetWidth ?? 0;
    const half = BARS_CALLOUT_WIDTH / 2;
    const left = width > BARS_CALLOUT_WIDTH ? Math.min(Math.max(hover.x, half), width - half) : width / 2;
    callout = (
      <span
        className="am-run-callout am-bars-callout"
        style={{ left: `${left}px`, ['--am-callout-color' as string]: colorOf(part[0]), ['--am-pointer-dx' as string]: `${hover.x - left}px` }}
        role="status"
      >
        <StatusCallout loop={loop} run={bar.run} name={part[0]} seconds={part[1]} share={(part[1] / total) * 100} now={now} colorOf={colorOf} more="click the bar to see them" />
      </span>
    );
  }
  return (
    <UnstyledButton
      ref={box}
      className="am-loop-bars"
      data-hovering={callout ? true : undefined}
      onMouseLeave={() => setHover(null)}
      onClick={(e) => onOpen((e.target as HTMLElement).closest<HTMLElement>('[data-run]')?.dataset.run ?? null)}
      aria-label={`The last ${shown.length} runs: open the runs`}
    >
      {callout}
      {bars.map(({ run: r, parts, seconds, going }) => {
        const total = parts.reduce((sum, [, s]) => sum + s, 0);
        return (
          <span key={r.id} className="am-loop-bar" data-run={r.id} data-running={going || undefined} style={{ height: `${Math.max(12, Math.round((seconds / longest) * 100))}%` }}>
            {parts.map(([name, s]) => {
              const on = hover?.run === r.id && hover.name === name;
              // The hovered part takes at least a fifth of its bar, so even a sliver can be read.
              return <span key={name} data-hover={on || undefined} onMouseEnter={enter(r.id, name)} style={{ flexGrow: on ? Math.max(s, total * 0.2) : s, background: colorOf(name) }} />;
            })}
          </span>
        );
      })}
    </UnstyledButton>
  );
}

/** One cell of a card's stats strip: a small label, its value, and a line under it. */
function Stat({ label, children, note, className }: { label: ReactNode; children: ReactNode; note?: ReactNode; className?: string }) {
  return (
    <div className={`am-loop-stat${className ? ` ${className}` : ''}`}>
      <Text size="xs" c="dimmed" className="am-loop-stat-label">
        {label}
      </Text>
      <div className="am-loop-stat-value">{children}</div>
      {note && <div className="am-loop-stat-note">{note}</div>}
    </div>
  );
}

/**
 * A loop whose agent is gone: copies what to type into a new Claude Code session in the project.
 * The loop is the project's and its name's, so that session carries on with its instructions,
 * comments and history. Gives its buttons, for the card's actions, and a line on how a resume is
 * going, which the card shows across its width so the name keeps its room.
 */
function useRestartLoop(loop: LoopView, onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  // The order just made, until a reload shows it: without it the button goes back for a moment.
  const [asked, setAsked] = useState<LoopView['resume']>(null);
  const cadence = cadenceFlag(loop.cadenceSeconds ?? 1800);
  const prompt =
    `/loop ${cadence} Carry on the Agent Manager loop "${loop.name}": start each run with ` +
    `agentctl loop run "${loop.name}" --every ${cadence} and do what it prints (its instructions, comments and status steps).`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      notifySuccess(`Copied. Paste it into a Claude Code session in ${loop.project ?? 'the project'}: it carries on this loop, history and all.`);
    } catch (err) {
      notifyError(err, "Couldn't copy");
    }
  };
  const resume = async (cancel = false) => {
    setBusy(true);
    try {
      const res = await api.resumeLoop(loop.id, cancel);
      setAsked(res.loop.resume ?? null);
      notifySuccess(cancel ? 'Resume called off' : `Asked ${loop.machine} to reopen the session: it opens in a window there once a Claude Code session is running on that PC`);
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't resume it");
    } finally {
      setBusy(false);
    }
  };
  const r = asked && (!loop.resume || loop.resume.at < asked.at) ? asked : loop.resume;
  const waiting = r && r.status === null;
  const state = !r
    ? null
    : r.status === 'opened'
      ? `Reopened on ${r.machine}: it shows as running at its first run.`
      : r.status === 'failed'
        ? `Couldn't resume: ${r.reason ?? 'no reason given'}`
        : r.waiting
          ? `${r.machine} reopens it once it can: ${r.waiting.reason}.`
          : r.sentAt
            ? `${r.machine} is reopening it…`
          : `Waiting for ${r.machine} to pick it up. If nothing happens, open a Claude Code session there: after a restart, that starts what listens for this.`;
  return {
    buttons: (
      <Group gap={4} wrap="nowrap">
        <Tooltip label={`Reopens the session that ran it on ${loop.machine}, in a window of its own, and asks it to carry on. Needs messages on there (agentctl install --allow-messages).`} multiline maw={280}>
          <Button size="xs" variant="light" loading={busy || Boolean(waiting)} leftSection={<IconPlayerPlayFilled size={14} />} onClick={() => void resume()}>
            Resume
          </Button>
        </Tooltip>
        <Tooltip label="Copy a /loop prompt to paste into a session yourself">
          <ActionIcon size="lg" variant="default" onClick={() => void copy()} aria-label="Copy a /loop prompt">
            <IconCopy size={14} />
          </ActionIcon>
        </Tooltip>
      </Group>
    ),
    note: state && (
      <Text size="xs" c={r?.status === 'failed' ? 'red' : 'dimmed'}>
        {state}{' '}
        {waiting && (
          <Anchor component="button" type="button" size="xs" onClick={() => void resume(true)}>
            Call off
          </Anchor>
        )}
      </Text>
    ),
  };
}

/** The loop's name, which the owner can change: the agent still runs it by its own name, and is shown this one at each run as what the loop is for. */
function LoopTitle({ loop, busy, onRename }: { loop: LoopView; busy: boolean; onRename: (title: string | null) => Promise<void> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = loop.title ?? loop.name;
  const save = async () => {
    if (draft === null) return;
    const next = draft.trim();
    if (next === shown) return setDraft(null);
    try {
      await onRename(next && next !== loop.name ? next : null);
      setDraft(null);
    } catch {
      // The error's shown; the edit stays open to try again.
    }
  };
  if (draft !== null) {
    return (
      <TextInput
        size="xs"
        autoFocus
        value={draft}
        maxLength={LOOP_TITLE_LENGTH}
        disabled={busy}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save();
          if (e.key === 'Escape') setDraft(null);
        }}
        placeholder={loop.name}
        aria-label="The loop's name"
        description={`Empty goes back to "${loop.name}". The agent still runs it by that name, and is shown yours at each run as what the loop is for.`}
        styles={{ input: { fontWeight: 700, fontSize: 16 } }}
      />
    );
  }
  return (
    <Group gap={4} wrap="nowrap" className="am-loop-title">
      <Title order={2} size="h4" style={{ overflowWrap: 'anywhere' }}>
        {shown}
      </Title>
      <Tooltip label={loop.title ? `Rename (the agent runs it as "${loop.name}")` : 'Rename'}>
        <ActionIcon variant="subtle" size="sm" color="gray" onClick={() => setDraft(shown)} aria-label={`Rename ${shown}`}>
          <IconPencil size={14} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}

/**
 * The loop's tagline, under its name and shown whole: the owner's own line on what it does, which
 * its agent is shown at each run; else one its agent proposed, or one taken from the instructions,
 * each marked so, since the agent wrote those. Click to change it; Enter on a marked line makes it
 * the owner's.
 */
function LoopSummary({ loop, busy, onSave }: { loop: LoopView; busy: boolean; onSave: (summary: string | null) => Promise<void> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = loopSummary(loop);
  const taken = !loop.summary && shown !== null;
  const proposed = taken && !!loop.proposedSummary;
  // Enter keeps a taken line as the owner's own; leaving the field doesn't.
  const save = async (keep: boolean) => {
    if (draft === null) return;
    const next = draft.trim().replace(/\s+/g, ' ');
    if (next === (shown ?? '') && !(keep && taken && next)) return setDraft(null);
    // Too long to keep (a whole sentence taken from the instructions): Enter waits for it to be shortened.
    if (next.length > LOOP_SUMMARY_LENGTH) return keep ? undefined : setDraft(null);
    try {
      await onSave(next || null);
      setDraft(null);
    } catch {
      // The error's shown; the edit stays open to try again.
    }
  };
  if (draft !== null) {
    return (
      <TextInput
        size="xs"
        autoFocus
        value={draft}
        maxLength={Math.max(LOOP_SUMMARY_LENGTH, draft.length)}
        disabled={busy}
        error={draft.trim().length > LOOP_SUMMARY_LENGTH ? `${draft.trim().length} characters: shorten it to ${LOOP_SUMMARY_LENGTH} to keep it` : undefined}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={() => void save(false)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save(true);
          if (e.key === 'Escape') setDraft(null);
        }}
        placeholder="One line on what it does"
        aria-label="What the loop does, in one line"
        description={
          loop.summary
            ? 'Its agent is shown this at each run as what the loop is for. Empty goes back to a line from its instructions.'
            : taken
              ? 'Its agent is shown this at each run as what the loop is for. Enter keeps it as yours, as it is or changed; Escape leaves it.'
              : 'Its agent is shown this at each run as what the loop is for. Enter to keep it; Escape to leave it.'
        }
      />
    );
  }
  return (
    <Tooltip
      label={
        loop.summary
          ? 'Your line on what it does, shown to its agent at each run: click to change'
          : proposed
            ? 'Its agent wrote this for you: click and press Enter to keep it as yours (or change it first), so its agent is shown it at each run'
            : taken
              ? 'Taken from its instructions, which its agent wrote: click to make it yours, so its agent is shown it at each run'
              : 'Click to say what it does'
      }
      multiline
      maw={300}
      openDelay={400}
    >
      <UnstyledButton className="am-loop-summary" onClick={() => setDraft(shown ?? '')} disabled={busy} aria-label={shown ? `What it does: ${shown}${proposed ? " (its agent's proposal)" : taken ? ' (taken from its instructions)' : ''}. Change it` : 'Say what it does'}>
        <Text size="sm" c={shown ? undefined : 'dimmed'} fs={shown ? undefined : 'italic'}>
          {shown ?? 'Add a line on what it does'}
          {taken && (
            <Text span size="xs" c="dimmed" fs="italic" className="am-loop-summary-taken">
              {proposed ? "its agent's proposal" : 'from its instructions'}
            </Text>
          )}
        </Text>
      </UnstyledButton>
    </Tooltip>
  );
}

/** What the agent was told of a cadence set, by its last step. */
const CADENCE_TOLD: Partial<Record<CadenceStepName, string>> = {
  asked: 'its agent is told at its next run',
  seen: 'its agent was told at its last run',
  rescheduled: 'its agent says it rescheduled',
};

/**
 * The cadence picker. Picking one sets it: it's the cadence in force at once, its agent is told to
 * reschedule, and its --every can't change it. An orange dot shows until a run comes on time; a
 * red one when its runs still come late.
 */
function Cadence({ loop, busy, onPick, onAuto }: { loop: LoopView; busy: boolean; onPick: (seconds: number) => void; onAuto: () => void }) {
  const actual = loop.cadenceSeconds;
  const set = cadenceSet(loop);
  const late = set?.last.step === 'late' ? set.last : null;
  const pending = set && !late && set.last.step !== 'onTime' ? set : null;
  const selected = loop.autoCadence ? 'auto' : actual ? String(actual) : '';
  // A cadence off the list shows among the others; on auto, Auto stands for the one it set.
  const options = [...new Set([...LOOP_CADENCES, ...(actual && !loop.autoCadence ? [actual] : [])])].sort((a, b) => a - b);
  const fit = autoCadenceSeconds(loop.runs);
  const pick = (value: string | null) => {
    if (!value) return;
    if (value === 'auto') return loop.autoCadence ? undefined : onAuto();
    // The one in force, and already the owner's: nothing changes. Its agent's own becomes the owner's.
    if (value === selected && loop.cadenceBy === 'owner') return;
    onPick(Number(value));
  };
  const autoLabel = loop.autoCadence && actual ? `Auto · ${cadenceFlag(actual)}` : 'Auto';
  // Typed freehand ("20m", "90 minutes", "2h"), checked when it's entered.
  const [typed, setTyped] = useState<string | null>(null);
  const [typedError, setTypedError] = useState<string | null>(null);
  const shownText = selected === 'auto' ? autoLabel : selected ? cadenceFlag(Number(selected)) : '';
  const submit = (raw: string) => {
    if (/^auto/i.test(raw.trim())) {
      setTyped(null);
      if (fit !== null || loop.autoCadence) pick('auto');
      return;
    }
    const read = parseCadenceInput(raw);
    if ('error' in read) return setTypedError(read.error);
    setTyped(null);
    setTypedError(null);
    pick(String(read.seconds));
  };
  let note: ReactNode = null;
  if (!actual) {
    note = (
      <Text size="xs" c="dimmed">
        not given yet
      </Text>
    );
  } else if (late) {
    note = (
      <Text size="xs" c="red">
        not kept{late.runs && late.runs > 1 ? ` · ${late.runs} runs` : ''}
      </Text>
    );
  } else if (loop.autoCadence) {
    note = (
      <Text size="xs" c="dimmed">
        follows its runs
      </Text>
    );
  }
  const since = set ? ` since ${clock(Date.parse(set.change.steps[0]!.at))}` : '';
  const was = set?.change.fromSeconds ? ` (was every ${formatCadence(set.change.fromSeconds)})` : '';
  const about = !actual
    ? ''
    : late
      ? `Every ${formatCadence(actual)}${since}${was}, but its runs don't keep it: ${late.note ?? 'they still come further apart'}.`
      : pending
        ? `Every ${formatCadence(actual)}${since}${was}: not taken yet. ${CADENCE_TOLD[pending.last.step] ?? ''}; a run on time shows it took.`
        : loop.autoCadence
          ? `Auto: every ${formatCadence(actual)}, from how long its runs take.`
          : loop.cadenceBy === 'owner'
            ? `Every ${formatCadence(actual)}, set by you: its agent's --every can't change it.`
            : `Every ${formatCadence(actual)}, as its agent gives it. Pick one to set it yourself.`;
  return (
    <Stat label="Every" note={note}>
      {/* The dot, as on the Model button: orange until a run shows its agent follows a new cadence, red while its runs come late. */}
      <Tooltip disabled={!about} label={about} multiline maw={280} openDelay={300}>
      <Indicator color={late ? 'red' : 'orange'} size={9} offset={3} zIndex={1} processing={!late} disabled={!pending && !late} style={{ display: 'inline-block' }}>
      <Autocomplete
        aria-label="How often it runs: pick one or type it, such as 20m or 2h"
        size="xs"
        w={124}
        disabled={busy}
        comboboxProps={{ withinPortal: true }}
        placeholder="20m"
        // Every choice shows while typing: what's typed is read as a cadence, not a search.
        filter={({ options }) => options}
        data={[...options.map((sec) => cadenceFlag(sec)), { value: fit === null && !loop.autoCadence ? 'Auto (needs 3 runs)' : autoLabel, disabled: fit === null && !loop.autoCadence }]}
        value={typed ?? shownText}
        error={typedError}
        onChange={(v) => {
          setTyped(v);
          setTypedError(null);
        }}
        onOptionSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && typed !== null) submit(typed);
          if (e.key === 'Escape') {
            setTyped(null);
            setTypedError(null);
          }
        }}
        onBlur={() => {
          if (typed !== null && typed !== shownText) submit(typed);
          else setTyped(null);
        }}
      />
      </Indicator>
      </Tooltip>
    </Stat>
  );
}

/** A cadence change on time stays shown this long, then goes. */
const CADENCE_DONE_SHOWN_MS = 2 * 3600_000;

const CADENCE_TONE: Record<CadenceStepName, string | undefined> = { asked: undefined, seen: undefined, rescheduled: 'violet', onTime: 'teal', late: 'red' };

const CADENCE_NEXT: Partial<Record<CadenceStepName, CadenceStepName>> = { asked: 'seen', seen: 'onTime', rescheduled: 'onTime', late: 'onTime' };

/**
 * Where the latest cadence change has got to, as the feedback steps show: set, seen by the agent
 * at a run, rescheduled, then on time or late from the gap before each run after it. With no run
 * long after the agent was told, the step expected next says it's overdue.
 */
function CadenceProgress({ loop }: { loop: LoopView }) {
  const now = useClientNow();
  const seen = useRef<Set<string> | null>(null);
  const change = loop.cadenceChange;
  const steps = change?.steps ?? [];
  const keyOf = (s: CadenceStep) => `${s.step}@${s.at}`;
  if (seen.current === null) seen.current = new Set(steps.map(keyOf));
  useEffect(() => {
    for (const s of steps) seen.current!.add(keyOf(s));
  });
  if (!change || steps.length === 0) return null;
  const last = steps[steps.length - 1]!;
  if (last.step === 'onTime' && now - Date.parse(last.at) > CADENCE_DONE_SHOWN_MS) return null;
  const next = CADENCE_NEXT[last.step];
  // Once the agent was told, a run is due within the cadence: past that, it's overdue now.
  let overdue: number | null = null;
  if ((last.step === 'seen' || last.step === 'rescheduled' || last.step === 'late') && !loop.paused) {
    const latest = loop.runs[0];
    const ran = latest && !latest.endedAt;
    const from = Math.max(Date.parse(last.at), latest?.endedAt ? Date.parse(latest.endedAt) : 0);
    const waited = now - from;
    if (!ran && waited > cadenceAllowedGapSeconds(change.seconds) * 1000) overdue = waited;
  }
  const label = (s: CadenceStep) => (s.step === 'asked' ? `Set to ${cadenceFlag(change.seconds)}${change.by === 'auto' ? ' (auto)' : ''}` : CADENCE_STEP_LABEL[s.step]);
  return (
    <div className="am-feedback-steps am-cadence-steps" role="list" aria-label="Cadence change">
      {steps.map((s) => (
        <div key={keyOf(s)} className="am-feedback-step" role="listitem" data-tone={CADENCE_TONE[s.step]} data-new={!seen.current!.has(keyOf(s)) || undefined}>
          <Tooltip label={new Date(s.at).toLocaleString()}>
            <Text size="xs" fw={600} c="inherit">
              {label(s)}
            </Text>
          </Tooltip>
          <RelativeTime iso={s.at} size="xs" c="inherit" style={{ opacity: 0.8 }} />
          {s.note && (
            <Text size="xs" c="inherit" lineClamp={3} style={{ overflowWrap: 'anywhere' }}>
              {s.note}
            </Text>
          )}
        </div>
      ))}
      {next && (
        <div className="am-feedback-step" role="listitem" data-next data-tone={overdue !== null ? 'red' : undefined}>
          <Text size="xs" fw={500} c="inherit">
            {overdue !== null ? `No run for ${span(overdue)}` : CADENCE_STEP_LABEL[next]}
          </Text>
          <Text size="xs" c="inherit">
            {overdue !== null ? `due every ${cadenceFlag(change.seconds)}: its schedule may not have changed` : last.step === 'late' ? "it's told again at each run" : 'next'}
          </Text>
        </div>
      )}
    </div>
  );
}

function Instructions({ loop, onSave }: { loop: LoopView; onSave: (text: string) => Promise<void> }) {
  const saved = loop.instructions ?? '';
  const [draft, setDraft] = useState(saved);
  const [busy, setBusy] = useState(false);
  const base = useRef(saved);
  const dirty = draft !== base.current;
  // A change from elsewhere (the agent, another tab) shows up unless you're mid-edit.
  useEffect(() => {
    if (saved === base.current) return;
    if (draft === base.current) setDraft(saved);
    base.current = saved;
  }, [saved, draft]);
  const save = async () => {
    setBusy(true);
    try {
      await onSave(draft);
    } finally {
      setBusy(false);
    }
  };
  const seen = loop.instructionsSeenRev >= loop.instructionsRev;
  return (
    <Stack gap="xs">
      <Textarea
        aria-label={`Instructions for ${loop.name}`}
        value={draft}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && dirty && !busy) {
            e.preventDefault();
            void save();
          }
        }}
        placeholder="What the agent does each run, in Markdown. The agent hasn't saved any yet: write them here and it gets them at its next run."
        autosize
        minRows={5}
        maxRows={28}
        maxLength={20_000}
        styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 'var(--mantine-font-size-sm)' } }}
      />
      <Group justify="space-between" gap="xs" wrap="wrap">
        <Text size="xs" c="dimmed">
          {loop.instructionsRev === 0 ? (
            'No instructions saved yet.'
          ) : (
            <>
              Revision {loop.instructionsRev}, edited by {loop.instructionsBy === 'owner' ? 'you' : 'the agent'} <RelativeTime iso={loop.instructionsAt} size="xs" c="dimmed" />.{' '}
              {seen ? 'The agent has it.' : 'The agent gets it at its next run.'}
            </>
          )}
        </Text>
        <Group gap="xs">
          <Button size="xs" variant="default" disabled={!dirty || busy} onClick={() => setDraft(base.current)}>
            Discard changes
          </Button>
          <Button size="xs" disabled={!dirty} loading={busy} onClick={() => void save()}>
            Save instructions
          </Button>
        </Group>
      </Group>
      <InstructionsHistory loop={loop} onRestore={(text) => setDraft(text)} />
    </Stack>
  );
}

/** The versions the instructions replaced, newest first. One opens to its text, and can be put back in the editor to save again. */
function InstructionsHistory({ loop, onRestore }: { loop: LoopView; onRestore: (text: string) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const history = loop.instructionsHistory ?? [];
  if (history.length === 0) {
    return loop.instructionsRev > 1 ? (
      <Text size="xs" c="dimmed">
        Earlier versions from before history was kept aren't stored.
      </Text>
    ) : null;
  }
  return (
    <div>
      <Text size="xs" fw={600} mb={4}>
        History
      </Text>
      <Stack gap={0}>
        {history.map((v) => {
          const expanded = open === v.rev;
          return (
            <div key={v.rev} className="am-loop-history">
              <UnstyledButton className="am-loop-history-row" onClick={() => setOpen(expanded ? null : v.rev)} aria-expanded={expanded}>
                <Text size="xs" style={NUMERIC}>
                  Revision {v.rev}
                </Text>
                <Text size="xs" c="dimmed">
                  by {v.by === 'owner' ? 'you' : v.by === 'agent' ? 'the agent' : 'unknown'}
                  {v.at ? (
                    <>
                      , <RelativeTime iso={v.at} size="xs" c="dimmed" />
                    </>
                  ) : null}
                </Text>
                <Text size="xs" c="dimmed" lineClamp={1} style={{ flex: 1, minWidth: 0 }}>
                  {v.text ? v.text.split('\n').find((l) => l.trim()) : '(empty)'}
                </Text>
              </UnstyledButton>
              {expanded && (
                <Stack gap={6} pb="xs" px={8}>
                  <Box component="pre" className="am-loop-history-text">
                    {v.text ?? ''}
                  </Box>
                  <Group gap="xs">
                    <Button size="xs" variant="default" onClick={() => onRestore(v.text ?? '')}>
                      Put back in the editor
                    </Button>
                    <Text size="xs" c="dimmed">
                      Then save to make it the instructions again.
                    </Text>
                  </Group>
                </Stack>
              )}
            </div>
          );
        })}
      </Stack>
    </div>
  );
}

function commentState(c: LoopComment): { label: string; color: string } {
  if (c.reply) return { label: 'Answered', color: 'green' };
  if (c.deliveredAt) return { label: 'Read at a run', color: 'blue' };
  return c.sentNow ? { label: 'Sent to the session', color: 'blue' } : { label: 'Waits for the next run', color: 'gray' };
}

/** The comments in order, the ones a review's suggestions asked for gathered into one entry per review, where its first one was. */
type CommentEntry = { kind: 'one'; comment: LoopComment } | { kind: 'review'; review: string; comments: LoopComment[] };

function commentEntries(comments: LoopComment[]): CommentEntry[] {
  const entries: CommentEntry[] = [];
  const groups = new Map<string, LoopComment[]>();
  for (const c of comments) {
    if (!c.review) {
      entries.push({ kind: 'one', comment: c });
      continue;
    }
    const group = groups.get(c.review);
    if (group) group.push(c);
    else {
      const first = [c];
      groups.set(c.review, first);
      entries.push({ kind: 'review', review: c.review, comments: first });
    }
  }
  return entries;
}

/** The line a review's comment starts with (the line it's folded under says it already), and the one every such comment ends with. */
const REVIEW_ASK = /^From the review of [^\n]*?, please do this:\s*/;
const REVIEW_TAIL = /\s*Check it against the code first;[^\n]*$/;

function CommentItem({ loop, c, inReview = false, onRefresh }: { loop: LoopView; c: LoopComment; inReview?: boolean; onRefresh: () => void }) {
  const live = liveMessages([{ id: c.id, messageId: c.messageId, answered: Boolean(c.reply), sentAt: c.at }], Date.now()).get(c.id);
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
      </Group>
      <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {inReview ? c.text.replace(REVIEW_ASK, '').replace(REVIEW_TAIL, '') : c.text}
      </Text>
      {c.reply && (
        <Box className="am-loop-reply" mt={6}>
          <Group gap="xs">
            <Text size="xs" fw={600}>
              {loop.agentName}
            </Text>
            <RelativeTime iso={c.repliedAt} size="xs" c="dimmed" />
          </Group>
          <AgentAnswer text={c.reply} refs={c.refs} project={loop.project ?? ''} />
        </Box>
      )}
      {live && (
        <Box mt={6}>
          <LiveReply messageId={live} who={loop.agentName} project={loop.project ?? ''} onOver={onRefresh} />
        </Box>
      )}
    </div>
  );
}

/** The comments one review's suggestions asked for: one line, folded until it's opened. */
function ReviewComments({ loop, review, comments, onRefresh }: { loop: LoopView; review: string; comments: LoopComment[]; onRefresh: () => void }) {
  const [open, setOpen] = useState(false);
  const answered = comments.filter((c) => c.reply).length;
  const all = answered === comments.length;
  const going = comments.some((c) => c.reply || c.deliveredAt || c.sentNow);
  const when = loop.reviews?.find((r) => r.id === review)?.answeredAt ?? comments[0]!.at;
  return (
    <div className="am-loop-comment">
      <UnstyledButton className="am-loop-review-comments" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <IconChevronDown size={14} aria-hidden /> : <IconChevronRight size={14} aria-hidden />}
        <Text size="xs" fw={600}>
          Review
        </Text>
        <RelativeTime iso={when} size="xs" c="dimmed" />
        <Text size="xs" c="dimmed">
          {comments.length} suggestion{comments.length === 1 ? '' : 's'} asked for
        </Text>
        <Badge size="xs" variant="light" color={all ? 'green' : going ? 'blue' : 'gray'} tt="none">
          {all ? 'All answered' : `${answered} of ${comments.length} answered`}
        </Badge>
      </UnstyledButton>
      {open && (
        <Stack gap="sm" mt="xs">
          {comments.map((c) => (
            <CommentItem key={c.id} loop={loop} c={c} inReview onRefresh={onRefresh} />
          ))}
        </Stack>
      )}
    </div>
  );
}

/** Comments (or a review's folded line) a page of the Comments tab shows. */
const COMMENTS_PER_PAGE = 10;

/** A loop's comments, newest first, in pages: the latest page opens first, and the box to write one is above them. */
function Comments({ loop, onSend, onRefresh }: { loop: LoopView; onSend: (text: string) => Promise<void>; onRefresh: () => void }) {
  const [text, setText] = useDraft(`loop.comment.${loop.id}`);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const entries = useMemo(() => commentEntries(loop.comments).reverse(), [loop.comments]);
  const pages = Math.max(1, Math.ceil(entries.length / COMMENTS_PER_PAGE));
  const shownPage = Math.min(page, pages);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await onSend(text.trim());
      setText('');
      // What was just sent is on top of the first page.
      setPage(1);
    } catch {
      // onSend said why; the text stays to try again.
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack gap="sm">
      <Textarea
        aria-label={`Comment on ${loop.name}`}
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void send();
          }
        }}
        placeholder="How did the last few runs go? · Skip the lake level from now on. · Ctrl+Enter sends."
        autosize
        minRows={2}
        maxLength={4000}
      />
      <Group justify="flex-end">
        <Button size="xs" disabled={!text.trim()} loading={busy} onClick={() => void send()}>
          Send to the agent
        </Button>
      </Group>
      {loop.comments.length === 0 && (
        <Text size="sm" c="dimmed">
          Nothing written yet. Ask how it's going, tell it what to change, or give it something to do: the agent gets it at once if its session takes messages, and at its next run either way.
          It may change the loop's instructions because of it.
        </Text>
      )}
      {entries.slice((shownPage - 1) * COMMENTS_PER_PAGE, shownPage * COMMENTS_PER_PAGE).map((e) =>
        e.kind === 'one' ? <CommentItem key={e.comment.id} loop={loop} c={e.comment} onRefresh={onRefresh} /> : <ReviewComments key={`review-${e.review}`} loop={loop} review={e.review} comments={e.comments} onRefresh={onRefresh} />,
      )}
      {pages > 1 && <Pagination size="sm" total={pages} value={shownPage} onChange={setPage} aria-label="Pages of comments" />}
      {loop.comments.length >= LIMITS.loopCommentsKept && (
        <Text size="xs" c="dimmed">
          The latest {LIMITS.loopCommentsKept} comments are kept.
        </Text>
      )}
    </Stack>
  );
}

const LINES_SHOWN = 8;

function SectionLines({ section }: { section: Section }) {
  const [all, setAll] = useState(false);
  const shown = all ? section.lines : section.lines.slice(0, LINES_SHOWN);
  if (section.lines.length === 0) {
    return (
      <Text size="xs" c="dimmed">
        Nothing reported in this stretch.
      </Text>
    );
  }
  return (
    <Stack gap={2}>
      {shown.map((l) => (
        <Group key={l.key} gap={6} wrap="nowrap" align="baseline">
          {l.finished && (
            <Badge size="xs" variant="light" color="teal" tt="none" style={{ flexShrink: 0 }}>
              Finished
            </Badge>
          )}
          {l.link ? (
            <Anchor href={l.link} target="_blank" rel="noreferrer" size="sm" style={{ overflowWrap: 'anywhere' }}>
              {l.text} <IconExternalLink size={12} style={{ verticalAlign: 'middle' }} aria-hidden />
            </Anchor>
          ) : (
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              {l.text}
              {l.times > 1 && (
                <Text span size="xs" c="dimmed">
                  {' '}
                  ×{l.times}
                </Text>
              )}
            </Text>
          )}
        </Group>
      ))}
      {section.lines.length > LINES_SHOWN && (
        <Anchor component="button" type="button" size="xs" onClick={() => setAll((a) => !a)} style={{ alignSelf: 'flex-start' }}>
          {all ? 'Show fewer' : `Show all ${section.lines.length}`}
        </Anchor>
      )}
    </Stack>
  );
}

/** One run opened: its stretches in order, each with what the agent did in it. */
function RunDetail({ loop, run, now, colorOf }: { loop: LoopView; run: LoopRun; now: number; colorOf: ColorOf }) {
  const [detail, setDetail] = useState<LoopRunDetailResponse | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const going = runGoing(loop, run, now);
  useEffect(() => {
    const ctl = new AbortController();
    const load = () =>
      api
        .loopRun(loop.id, run.id, ctl.signal)
        .then((d) => {
          setDetail(d);
          setFailed(null);
        })
        .catch((err: Error) => {
          if (!ctl.signal.aborted) setFailed(err.message);
        });
    void load();
    // A run still going keeps adding to itself.
    const timer = going ? window.setInterval(load, POLL_MS) : undefined;
    return () => {
      ctl.abort();
      window.clearInterval(timer);
    };
  }, [loop.id, run.id, going]);
  const sections = runSections(loop, run, detail?.events ?? [], now);
  const idle = idleAfter(loop, run, now);
  const clock =(ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const lostNow = lostLoopRun(loop, now);
  // Lost by its session: what it did after isn't on the tab, so the run says when, and why its time has no status.
  const lostLine = run.lostAt
    ? `Its session lost this run at ${clock(Date.parse(run.lostAt))}: the request it ran in ended there, and nothing after was reported against it (its tokens, finished work and statuses), so the rest of the run has no status.`
    : lostNow?.run === run
      ? `Nothing has come in for this run since ${clock(Date.parse(lostNow.lastWord))}: its session has finished requests since without ending it, so what it does isn't counted for it. It ends at the loop's next run.`
      : null;
  return (
    <Stack gap="sm" className="am-loop-run-detail">
      <Group gap="lg" wrap="wrap">
        <Text size="xs" c="dimmed" style={NUMERIC}>
          {new Date(run.startedAt).toLocaleString()} · {span(runSpanSeconds(loop, run, now) * 1000)}
          {enginesText(run) ? ` · ${enginesText(run)}` : ''}
          {runTokenLine(run) ? ` · ${runTokenLine(run)}` : ''}
          {run.results ? ` · ${run.results} finished${run.afterResults ? ` (${run.afterResults} after its request)` : ''}` : ''}
        </Text>
      </Group>
      {run.note && <Text size="sm">{run.note}</Text>}
      {runSubagentLine(run) && (
        <Text size="xs" c="dimmed" style={NUMERIC}>
          {runSubagentLine(run)}
        </Text>
      )}
      {runManagerLine(run) && (
        <Text size="xs" c="dimmed" style={NUMERIC}>
          {runManagerLine(run)}
        </Text>
      )}
      {lostLine && (
        <Text size="xs" c="orange">
          {lostLine}
        </Text>
      )}
      {failed && (
        <Text size="xs" c="red">
          Couldn't load what it did: {failed}
        </Text>
      )}
      {sections.map((s, i) => (
        <div key={`${s.name}-${s.from}-${i}`} className="am-loop-section" style={{ borderLeftColor: colorOf(s.name) }}>
          <Group gap="xs" wrap="wrap" mb={4}>
            <Text size="sm" fw={600}>
              {s.name}
            </Text>
            <Text size="xs" c="dimmed" style={NUMERIC}>
              {clock(s.from)}–{clock(s.to)} · {span(s.to - s.from)}
            </Text>
          </Group>
          {detail ? (
            <SectionLines section={s} />
          ) : (
            !failed && (
              <Text size="xs" c="dimmed">
                Loading…
              </Text>
            )
          )}
        </div>
      ))}
      {idle && (
        <div className="am-loop-section" style={{ borderLeftColor: IDLE_COLOR }}>
          <Group gap="xs" wrap="wrap">
            <Text size="sm" fw={600}>
              {IDLE}
            </Text>
            <Text size="xs" c="dimmed" style={NUMERIC}>
              {clock(idle.from)}–{clock(idle.to)} · {span(idle.to - idle.from)} · {loop.runs.indexOf(run) > 0 ? 'until the next run' : 'so far'}
            </Text>
          </Group>
        </div>
      )}
      {!run.segments && run.statusSeconds && (
        <Text size="xs" c="dimmed">
          This run is from before the order of its statuses was kept, so it shows as one stretch.
        </Text>
      )}
      {detail?.truncated && (
        <Text size="xs" c="dimmed">
          Only the first {detail.events.length} reports of this run are shown.
        </Text>
      )}
    </Stack>
  );
}

/** How long a run bar is for a loop with no cadence, unless the run went longer. */
const BAR_SECONDS = 3600;
/** Runs on one page of the Runs tab, newest first. */
const RUNS_PER_PAGE = 10;
/** Where the Runs tab keeps its "Hide idle" tick, across loops and visits. */
const HIDE_IDLE_KEY = 'am-loop-runs-hide-idle';

/**
 * The runs, newest first: each a bar of the loop's cadence (an hour without one; the whole run, if longer), filled from the left
 * by what it was doing and empty for the rest. The run going now sits in a panel at the top. A bar
 * opens to what the run did in each stretch.
 */
/** A run to open on the Runs tab, from a click on its bar on the card; `at` tells clicks apart. */
type RunFocus = { run: string; at: number };

function Runs({ loop, now, colorOf, focus }: { loop: LoopView; now: number; colorOf: ColorOf; focus: RunFocus | null }) {
  const [open, setOpen] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  // A bar clicked on the card: its run open, on its page, in sight.
  useEffect(() => {
    if (!focus) return;
    const i = loop.runs.findIndex((r) => r.id === focus.run);
    if (i < 0) return;
    setOpen(focus.run);
    setPage(Math.floor(i / RUNS_PER_PAGE) + 1);
    const frame = requestAnimationFrame(() => document.getElementById(`loop-run-${loop.id}-${focus.run}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    return () => cancelAnimationFrame(frame);
    // Only a new click: the runs' list changes at every poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);
  const [hideIdle, setHideIdle] = useState(() => localStorage.getItem(HIDE_IDLE_KEY) === '1');
  if (loop.runs.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        No runs yet.
      </Text>
    );
  }
  const pages = Math.ceil(loop.runs.length / RUNS_PER_PAGE);
  // A new run can shorten nothing, but a loop's runs can drop out: stay on a page that exists.
  const shownPage = Math.min(page, pages);
  const totals: Record<string, number> = {};
  for (const r of loop.runs) for (const [name, s] of runParts(loop, r, now)) totals[name] = (totals[name] ?? 0) + s;
  const legend = Object.entries(totals).sort((a, b) => (a[0] === UNNAMED ? 1 : b[0] === UNNAMED ? -1 : b[1] - a[1]));
  // The time between runs, last: the black line after each bar.
  const idleSeconds = loop.runs.reduce((sum, r) => {
    const idle = idleAfter(loop, r, now);
    return sum + (idle ? (idle.to - idle.from) / 1000 : 0);
  }, 0);
  if (!hideIdle && idleSeconds > 0) legend.push([IDLE, idleSeconds]);
  return (
    <Stack gap="sm">
      <Group gap="md" wrap="wrap" aria-label="What the colors mean">
        {legend.map(([name, s]) => (
          <Group key={name} gap={6} wrap="nowrap">
            <span className="am-share-dot" data-idle={name === IDLE || undefined} style={{ background: name === IDLE ? IDLE_COLOR : colorOf(name) }} aria-hidden />
            <Text size="xs">{name}</Text>
            <Text size="xs" c="dimmed" style={NUMERIC}>
              {span(s * 1000)}
            </Text>
          </Group>
        ))}
      </Group>
      <ByModelLink loop={loop} />
      <Checkbox
        size="xs"
        label="Hide idle"
        description="Each bar is just its run, stretched to fill it, without the rest of the cycle"
        checked={hideIdle}
        onChange={(e) => {
          const on = e.currentTarget.checked;
          setHideIdle(on);
          localStorage.setItem(HIDE_IDLE_KEY, on ? '1' : '0');
        }}
      />
      <Stack gap={2}>
        {loop.runs.slice((shownPage - 1) * RUNS_PER_PAGE, shownPage * RUNS_PER_PAGE).map((r) => {
          const expanded = open === r.id;
          const going = runGoing(loop, r, now);
          // The newest run always sits in the panel at the top, going or idle since.
          const current = r === loop.runs[0];
          const seconds = runSpanSeconds(loop, r, now);
          const idle = current ? idleAfter(loop, r, now) : null;
          const lost = current ? lostLoopRun(loop, now) : null;
          // A bar is the loop's cycle (an hour without a cadence), or the whole run when it went longer; the run going now always has room left.
          // With idle hidden, the run fills its bar.
          const scale = Math.max(hideIdle ? 0 : (loop.cadenceSeconds ?? BAR_SECONDS), going ? seconds * 1.15 : seconds, 1);
          return (
            <div key={r.id} id={`loop-run-${loop.id}-${r.id}`} className="am-loop-run" data-open={expanded || undefined} data-current={current ? (lost ? 'lost' : going ? 'going' : 'idle') : undefined}>
              {current && (
                <Text size="xs" c={lost ? 'orange' : 'dimmed'} px={8} pt={4} style={NUMERIC}>
                  {going
                    ? `Current run · ${span(seconds * 1000)} so far${lost ? ` · nothing reported for it since ${clock(Date.parse(lost.lastWord))}` : ''}`
                    : `Current run · took ${span(seconds * 1000)}${idle ? ` · idle for ${span(idle.to - idle.from)}` : ''}`}
                </Text>
              )}
              <UnstyledButton className="am-loop-run-row" onClick={() => setOpen(expanded ? null : r.id)} aria-expanded={expanded} aria-label={`Run started ${new Date(r.startedAt).toLocaleString()}: ${expanded ? 'hide' : 'show'} what it did`}>
                <RunTimeline loop={loop} run={r} now={now} colorOf={colorOf} longest={scale} showIdle={!hideIdle} />
              </UnstyledButton>
              {expanded && <RunDetail loop={loop} run={r} now={now} colorOf={colorOf} />}
            </div>
          );
        })}
      </Stack>
      {pages > 1 && <Pagination size="sm" total={pages} value={shownPage} onChange={setPage} aria-label="Pages of runs" />}
      {loop.runCount > loop.runs.length && (
        <Text size="xs" c="dimmed">
          The latest {loop.runs.length} of {loop.runCount} runs.
        </Text>
      )}
    </Stack>
  );
}

function FinishedWork({ loop }: { loop: LoopView }) {
  const named = useNamedTask(loop);
  if (loop.results.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        Nothing reported yet. Work the agent reports during a run (a commit, or <code>agentctl done</code>) is listed here.
      </Text>
    );
  }
  return (
    <Stack gap={6}>
      {loop.results.map((r, i) => {
        const key = named(r.title);
        return (
        <Group key={`${r.at}-${i}`} gap="xs" wrap="nowrap" align="baseline">
          <RelativeTime iso={r.at} size="xs" c="dimmed" style={{ flexShrink: 0, whiteSpace: 'nowrap' }} />
          <ResultMark title={r.title} />
          {loop.project && key ? (
            // Work on a task opens the task; its commit is the icon after it.
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              <Anchor component={Link} to={taskPath(loop.project, key)} inherit title={`Open ${key}`}>
                {r.title}
              </Anchor>
              {r.commitUrl && (
                <Anchor href={r.commitUrl} target="_blank" rel="noreferrer" ml={6} c="dimmed" aria-label="Its commit" title="Its commit">
                  <IconExternalLink size={12} style={{ verticalAlign: 'middle' }} aria-hidden />
                </Anchor>
              )}
            </Text>
          ) : r.commitUrl ? (
            <Anchor href={r.commitUrl} target="_blank" rel="noreferrer" size="sm" style={{ overflowWrap: 'anywhere' }}>
              {r.title} <IconExternalLink size={12} style={{ verticalAlign: 'middle' }} aria-hidden />
            </Anchor>
          ) : (
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              {r.title}
            </Text>
          )}
        </Group>
        );
      })}
      {loop.resultCount > loop.results.length && (
        <Text size="xs" c="dimmed">
          The latest {loop.results.length} of {loop.resultCount}.
        </Text>
      )}
    </Stack>
  );
}

const PROBLEM_COLOR = { error: 'red', warning: 'orange' } as const;

/**
 * What's wrong with a loop and the manager's guess at why, from its numbers. Ask why opens the Chat
 * tab with the question about it, sent as a new chat, so the answer and any follow-up are there.
 */
function ProblemAlert({ loop, problem, onChanged }: { loop: LoopView; problem: LoopProblem; onChanged: () => void }) {
  const question =
    `Ask why, from the Loops tab: it flags the loop "${loop.title ?? loop.name}" (${loop.agentName} on ${loop.machine}) as "${problem.title}". What it sees: ${problem.why.join(' ')} ` +
    'What really happened (its session, the last run, the schedule, what it waited on)? Is that guess right, and what would stop it happening again?';
  return (
    <Alert
      color={PROBLEM_COLOR[problem.level]}
      variant="light"
      radius="sm"
      mb="sm"
      icon={problem.level === 'error' ? <IconAlertOctagon size={18} /> : <IconAlertTriangle size={18} />}
      title={problem.title}
    >
      <Stack gap={4}>
        {problem.why.map((line) => (
          <Text key={line} size="sm">
            {line}
          </Text>
        ))}
        {loop.agentState === 'waiting' && loop.kind === 'claude-code' && (
          <Box mt={4}>
            <PermissionPrompts bare agent={{ id: loop.agentId, kind: loop.kind, machine: loop.machine, effectiveState: 'waiting', permissions: loop.agentPermissions ?? [] }} onChange={onChanged} />
          </Box>
        )}
        <Group gap="xs" mt={4} wrap="nowrap">
          <Tooltip label="Opens the Chat tab and asks there; follow up in the same chat." multiline maw={280}>
            <Button component={Link} to={askInChatPath(loop.project, question)} size="compact-xs" variant="default" style={{ flexShrink: 0 }}>
              Ask why
            </Button>
          </Tooltip>
        </Group>
      </Stack>
    </Alert>
  );
}

/**
 * Its session was switched to another model in place (/model) after running on the one saved for
 * it: a restart or resume by the manager would switch it back. One click saves the one it runs on.
 */
function ModelSwitchNote({ loop, switched, busy, onKeep }: { loop: LoopView; switched: ModelSwitch; busy: boolean; onKeep: () => void }) {
  return (
    <Alert variant="light" color="orange" p="xs" mt="xs" icon={<IconAlertTriangle size={16} />} aria-label="Model switched in its session">
      <Group gap="xs" justify="space-between" wrap="wrap">
        <Text size="xs">
          Runs on <b>{modelLabel(switched.running)}</b>, but its settings say <b>{settingLabel(switched.saved)}</b>: when the manager restarts or resumes {loop.title ?? loop.name}, it goes back to {settingLabel(switched.saved)}.
        </Text>
        <Button size="compact-xs" variant="light" color="orange" onClick={onKeep} loading={busy}>
          Keep {modelLabel(switched.running)}
        </Button>
      </Group>
    </Alert>
  );
}

/** A filed task (put on the board) next to finished work: its own icon and color, so neither reads as the other. */
function ResultMark({ title }: { title: string }) {
  return isFiledResult(title) ? (
    <IconFilePlus size={13} color="var(--mantine-color-blue-filled)" style={{ flexShrink: 0, alignSelf: 'center' }} aria-label="Filed a task" />
  ) : (
    <IconCircleCheck size={13} color="var(--mantine-color-teal-filled)" style={{ flexShrink: 0, alignSelf: 'center' }} aria-label="Finished" />
  );
}

/** At most this many of a run's finished work on its card; the rest are on its Finished work tab. */
const FINISHED_SHOWN = 6;

/**
 * What the loop's latest run finished, as badges over its last-run panel: the work counted on the
 * run (LoopRun.results), in its request or after it, newest first. Work on a task (its title starts
 * with the task's key) opens the task; other work opens its commit.
 */
function RunFinished({ loop, now, onAll }: { loop: LoopView; now: number; onAll: () => void }) {
  const named = useNamedTask(loop);
  const run = loop.runs[0];
  const list = run ? loop.results.slice(0, Math.min(run.results, loop.results.length)) : [];
  if (!list.length) return null;
  const more = run!.results - Math.min(list.length, FINISHED_SHOWN);
  return (
    <Group gap={6} wrap="wrap" aria-label="What its latest run finished">
      {list.slice(0, FINISHED_SHOWN).map((r, i) => {
        const filed = isFiledResult(r.title);
        const key = named(r.title);
        const look = {
          size: 'sm',
          variant: filed ? 'outline' : 'light',
          color: filed ? 'blue' : 'teal',
          tt: 'none',
          maw: 360,
          leftSection: filed ? <IconFilePlus size={12} aria-hidden /> : <IconCircleCheck size={12} aria-hidden />,
          children: r.title,
        } as const;
        const badge = key ? (
          <Badge {...look} component={Link} to={taskPath(loop.project!, key)} style={{ cursor: 'pointer' }} />
        ) : r.commitUrl ? (
          <Badge {...look} component="a" href={r.commitUrl} target="_blank" rel="noreferrer" style={{ cursor: 'pointer' }} rightSection={<IconExternalLink size={10} aria-hidden />} />
        ) : (
          <Badge {...look} />
        );
        return (
          <Tooltip key={`${r.at}-${i}`} label={`${filed ? 'Filed a task' : 'Finished'} ${span(now - Date.parse(r.at))} ago: ${r.title}${key ? `. Opens ${key}` : r.commitUrl ? '. Opens its commit' : ''}`} multiline maw={360} openDelay={300}>
            {badge}
          </Tooltip>
        );
      })}
      {more > 0 && (
        <Badge component="button" type="button" size="sm" variant="default" tt="none" onClick={onAll} style={{ cursor: 'pointer' }}>
          +{more} more
        </Badge>
      )}
    </Group>
  );
}

/** An idle run's note that puts its idling on the person: their answer, go or decision. */
const WAITS_ON_PERSON = /\b(answers?|repl(y|ies)|feedback|your (go|call|decision|pick|ok|okay|approval|input)|waiting (on|for) (you|the person|a decision|approval)|needs? (you|your))\b/i;

/**
 * Since when the loop's runs have all been idle, from the newest back, counting only runs after it
 * asked: two or more, and one of them saying it waits on the person, and it's held up on the
 * answer. Idle for its own reasons (nothing due yet), it isn't. Null when it isn't.
 */
function idleSinceAsked(loop: LoopView, asks: Feedback[]): string | null {
  const asked = asks[0]?.createdAt;
  if (!asked) return null;
  let since: string | null = null;
  let idle = 0;
  let waits = false;
  for (const r of loop.runs) {
    if (!r.endedAt) continue;
    if (!r.idle || r.startedAt < asked) break;
    since = r.startedAt;
    idle++;
    if (r.note && WAITS_ON_PERSON.test(r.note)) waits = true;
  }
  return idle >= 2 && waits ? since : null;
}

/**
 * The loop's questions on the Feedback tab still waiting on the person, each a link to answer it
 * there: folded to its title line, which opens the list. Its runs going idle since it asked show
 * it's held up on them: a loop shouldn't be, and each run is told so.
 */
function LoopAsks({ loop, asks, now }: { loop: LoopView; asks: Feedback[]; now: number }) {
  if (!asks.length) return null;
  const held = idleSinceAsked(loop, asks);
  const one = asks.length === 1;
  const color = held ? 'orange' : 'yellow';
  const title = held ? `Held up on your answer: its runs have been idle for ${span(now - Date.parse(held))}` : one ? 'It asks you, on the Feedback tab' : `It asks you ${asks.length} things, on the Feedback tab`;
  const answer = (f: Feedback) => ({ to: `/feedback?${new URLSearchParams({ id: f.id })}`, state: flashState([`feedback-${f.id}`]) });
  return (
    <Popover position="bottom-end" width={380} shadow="md" withArrow>
      <Popover.Target>
        <Tooltip label={title} multiline maw={260}>
          <Indicator label={asks.length} size={14} color={color} disabled={one} offset={3} zIndex={1}>
            <ActionIcon variant="default" size={30} aria-label={`${title}: show ${one ? 'it' : 'them'}`}>
              <IconExclamationMark size={16} stroke={3} color={`var(--mantine-color-${color}-5)`} />
            </ActionIcon>
          </Indicator>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap={6}>
          <Group gap={6} wrap="nowrap">
            <IconMessageQuestion size={16} color={`var(--mantine-color-${color}-5)`} style={{ flexShrink: 0 }} />
            <Text size="sm" fw={650}>
              {title}
            </Text>
          </Group>
          {asks.map((f) => (
            <Group key={f.id} gap="xs" wrap="nowrap" justify="space-between">
              <Anchor component={Link} {...answer(f)} size="sm" fw={600} truncate="end" style={{ minWidth: 0 }}>
                {f.title}
              </Anchor>
              <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
                <Text size="xs" c="dimmed" style={NUMERIC}>
                  asked {span(now - Date.parse(f.createdAt))} ago
                </Text>
                <Button component={Link} {...answer(f)} size="compact-xs" variant="light" color={color}>
                  Answer
                </Button>
              </Group>
            </Group>
          ))}
          {held && (
            <Text size="xs" c="dimmed">
              A loop shouldn't wait on you: each run is now told to go with its default, or take the next task.
            </Text>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/**
 * What the loop is doing now and what its last run said: tinted with the color of the status it's
 * in, as its ring and bars draw it, and black while it's idle (no run going). The note shows two
 * lines, and all of it on a click.
 */
function LastRunPanel({ tint, idle, current, last, children }: { tint: string | null; idle: boolean; current: string | null; last: string | null; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(false);
  const text = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = text.current;
    if (!el || open) return;
    const check = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    check();
    const watch = new ResizeObserver(check);
    watch.observe(el);
    return () => watch.disconnect();
  }, [children, open]);
  const more = open || clamped;
  return (
    <div className="am-loop-activity" data-tinted={tint ? '' : undefined} data-idle={idle && !tint ? '' : undefined} style={tint ? ({ '--am-activity': tint } as React.CSSProperties) : undefined}>
      <div className="am-loop-activity-head">
        {current && (
          <Text span size="xs" fw={650} className="am-loop-activity-now" style={NUMERIC}>
            <span className="am-loop-activity-dot" aria-hidden />
            {current}
          </Text>
        )}
        {last && (
          <Text span size="xs" c="dimmed" style={NUMERIC}>
            {last}
          </Text>
        )}
        {more && (
          <UnstyledButton className="am-loop-activity-more" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            <Text span size="xs" c="dimmed">
              {open ? 'Less' : 'All of it'}
            </Text>
            <IconChevronDown size={14} style={{ transform: open ? 'rotate(180deg)' : undefined, transition: 'transform 150ms' }} aria-hidden />
          </UnstyledButton>
        )}
      </div>
      <Text
        ref={text}
        size="sm"
        className="am-loop-activity-text"
        data-open={open || undefined}
        lineClamp={open ? undefined : 2}
        c={last ? undefined : 'dimmed'}
        onClick={clamped && !open ? () => setOpen(true) : undefined}
        style={clamped && !open ? { cursor: 'pointer' } : undefined}
      >
        {children}
      </Text>
    </div>
  );
}

/**
 * Folded cards: only their head shows. Stopped and paused loops start folded, the rest open; the
 * person's choice is kept per loop and per section, so a loop that runs again comes back open.
 */
const FOLDS_KEY = 'am-loops-folded';
let folds: Record<string, boolean> | null = null;
function foldsNow(): Record<string, boolean> {
  if (folds) return folds;
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(FOLDS_KEY) ?? '{}');
    folds = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, boolean>) : {};
  } catch {
    folds = {};
  }
  return folds;
}
function saveFold(key: string, folded: boolean, byDefault: boolean) {
  const next = { ...foldsNow() };
  if (folded === byDefault) delete next[key];
  else next[key] = folded;
  folds = next;
  try {
    if (Object.keys(next).length) localStorage.setItem(FOLDS_KEY, JSON.stringify(next));
    else localStorage.removeItem(FOLDS_KEY);
  } catch {
    // Storage full or off: the choice lasts until the page reloads.
  }
}

/** Tasks a queue's Add list offers from each group. */
const QUEUE_OFFERED = 40;

/**
 * The tasks queued for a loop, in the order to do them: its runs work them first to last, and its
 * project's lead keeps it full (in progress first, then by priority). The person can move one up,
 * take one out, or add one: its own tasks first, in the order the lead fills by, then tasks with no
 * owner (one added becomes the loop's). Done and dropped ones are left out: its next run drops them.
 */
function openQueue(loop: LoopView, board: Map<string, TaskSummary> | null) {
  return (loop.queue ?? [])
    .map((q) => ({ q, task: board?.get(taskRef(loop.project ?? '', q.key)) ?? null }))
    .filter(({ task }) => !task || (task.status !== 'done' && task.status !== 'dropped'));
}

/** A queued task's status: In progress (dimmed and saying so when no session worked it for QUEUE_WORKED_HOURS), or Blocked. */
function QueuedStatus({ task }: { task: TaskSummary }) {
  const stale = staleHours(task, Date.now());
  const badge = (
    <Badge size="xs" variant="light" color={task.status === 'blocked' ? 'orange' : stale !== null ? 'gray' : 'blue'} tt="none">
      {stale !== null ? `In progress, idle ${stale}h` : TASK_STATUS_LABEL[task.status]}
    </Badge>
  );
  return stale !== null ? (
    <Tooltip label={`No session has worked it for ${stale} hours: it's queued by its priority, like a new task, and the lead asks its loop whether it's still on it.`} multiline maw={280}>
      {badge}
    </Tooltip>
  ) : (
    badge
  );
}

function LoopQueue({ loop, loops, hasLead, onChanged }: { loop: LoopView; loops: LoopView[]; hasLead: boolean; onChanged: () => void }) {
  const board = useContext(BoardContext);
  const [busy, setBusy] = useState(false);
  const project = loop.project!;
  const items = openQueue(loop, board);
  const keys = items.map((i) => i.q.key);
  const onTask = loop.runs[0]?.task ? board?.get(taskRef(project, loop.runs[0].task)) : undefined;
  const off = onTask ? offQueueTask(loop.runs.slice(0, 1), keys.map((key) => ({ key })), [onTask]) : null;
  const left = LIMITS.loopQueue - items.length;
  const waitsFor = (t: TaskSummary) => (t.dependsOn ?? []).filter((k) => isOpenStatus(t.status) && isOpenStatus(board?.get(taskRef(project, k))?.status ?? 'done'));
  const options = useMemo(() => {
    if (!board) return [];
    const p = project.trim().toLowerCase();
    const tasks = [...board.values()].filter((t) => t.project.trim().toLowerCase() === p);
    const queued = new Set(loops.filter((l) => (l.project ?? '').trim().toLowerCase() === p).flatMap((l) => (l.queue ?? []).map((q) => q.key.toUpperCase())));
    const label = (t: TaskSummary) => {
      const stale = staleHours(t, Date.now());
      const marks = [t.status === 'doing' ? (stale !== null ? `in progress, not worked for ${stale}h` : 'in progress') : '', t.priority && t.priority !== 'normal' ? TASK_PRIORITY_LABEL[t.priority] : ''].filter(Boolean);
      return `${t.key}${marks.length ? ` (${marks.join(', ')})` : ''}: ${t.title}`;
    };
    const now = Date.now();
    const own = queueCandidates(loop, tasks, queued, now).slice(0, QUEUE_OFFERED);
    const unowned = tasks
      .filter((t) => (t.status === 'new' || t.status === 'doing') && !t.ownSession && (!t.loop || loopWords(t.loop) === 'none') && !queued.has(t.key.toUpperCase()))
      .sort(queueOrder(now))
      .slice(0, QUEUE_OFFERED);
    return [
      ...(own.length ? [{ group: 'Its tasks', items: own.map((t) => ({ value: t.key, label: label(t) })) }] : []),
      ...(unowned.length ? [{ group: 'No owner yet', items: unowned.map((t) => ({ value: t.key, label: label(t) })) }] : []),
    ];
  }, [board, project, loops, loop]);

  const save = async (next: string[], done: string) => {
    setBusy(true);
    try {
      const res = await api.setLoopQueue(loop.id, next);
      notifySuccess([done, ...res.warnings].join('. '));
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't change its queue");
    } finally {
      setBusy(false);
    }
  };
  const by = (q: { by: string; at: string }) => `Queued by ${q.by === 'owner' ? 'you' : q.by}, ${new Date(q.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`;

  return (
    <section className="am-loop-queue" aria-label={`${loop.title?.trim() || loop.name}'s queue`}>
      <Group justify="space-between" gap="xs" wrap="nowrap" mb={6} align="flex-start">
        <Text size="xs" c="dimmed">
          {items.length} of {LIMITS.loopQueue}{items.length > LIMITS.loopQueue ? ' (overloaded)' : ''}: the tasks its runs work next, first to last.
          {hasLead ? " The project's lead keeps it full: tasks worked in the last 6 hours first, then by priority." : ''}
        </Text>
        {left > 0 && (
          <Select
            size="xs"
            w={240}
            style={{ flexShrink: 0 }}
            placeholder={board ? 'Add a task' : 'Loading tasks…'}
            aria-label={`Add a task to ${loop.name}'s queue`}
            data={options}
            value={null}
            searchable
            disabled={busy || !board}
            nothingFoundMessage="No open task to add"
            onChange={(key) => key && void save([...keys, key], `${key} queued`)}
          />
        )}
      </Group>
      {items.length ? (
        <ol className="am-loop-queue-list">
          {items.map(({ q, task }, i) => (
            <li key={q.key} className="am-loop-queue-item">
              <Tooltip label={by(q)}>
                <Anchor component={Link} to={taskPath(project, q.key)} size="sm" fw={600} style={NUMERIC}>
                  {q.key}
                </Anchor>
              </Tooltip>
              <Text span size="sm" className="am-loop-queue-title" title={task?.title}>
                {task?.title ?? ''}
              </Text>
              {task && task.status !== 'new' && (
                <QueuedStatus task={task} />
              )}
              {task && waitsFor(task).length > 0 && (
                <Tooltip label="It depends on a task that isn't done: the loop works the others until it is">
                  <Badge size="xs" variant="light" color="orange" tt="none">
                    Waits for {waitsFor(task).join(', ')}
                  </Badge>
                </Tooltip>
              )}
              {task?.priority && task.priority !== 'normal' && (
                <Badge size="xs" variant="light" color={task.priority === 'low' ? 'gray' : task.priority === 'extra-high' ? 'red' : 'orange'} tt="none">
                  {TASK_PRIORITY_LABEL[task.priority]}
                </Badge>
              )}
              <Group gap={2} wrap="nowrap" className="am-loop-queue-actions">
                {i > 0 && (
                  <Tooltip label="Move it up">
                    <ActionIcon size="sm" variant="subtle" color="gray" disabled={busy} onClick={() => void save([...keys.slice(0, i - 1), q.key, keys[i - 1]!, ...keys.slice(i + 1)], `${q.key} moved up`)} aria-label={`Move ${q.key} up`}>
                      <IconArrowUp size={13} />
                    </ActionIcon>
                  </Tooltip>
                )}
                <Tooltip label="Take it out of the queue: it stays the loop's task">
                  <ActionIcon size="sm" variant="subtle" color="gray" disabled={busy} onClick={() => void save(keys.filter((k) => k !== q.key), `${q.key} taken out of the queue`)} aria-label={`Take ${q.key} out of the queue`}>
                    <IconX size={13} />
                  </ActionIcon>
                </Tooltip>
              </Group>
            </li>
          ))}
        </ol>
      ) : (
        <Text size="sm" c="dimmed">
          Nothing queued{hasLead ? ': the lead fills it at its next run' : ''}.
        </Text>
      )}
      {off && (
        <Text size="xs" c="orange" mt={4}>
          Its last run was on{' '}
          <Anchor component={Link} to={taskPath(project, off.key)} size="xs" fw={600}>
            {off.key}
          </Anchor>
          , which isn't in its queue: it's told to land what's in flight for it, then work its queue{hasLead ? ', and the lead to queue it or have it parked' : ''}.
        </Text>
      )}
      {items.length > 0 && left > 0 && hasLead && (
        <Text size="xs" c="dimmed" mt={2}>
          {left} to fill: the lead fills {left === 1 ? 'it' : 'them'} at its next run.
        </Text>
      )}
    </section>
  );
}

/** How long the ring waits at 0:00 for a run asked for with Run now before it shows the loop as it is again. */
const STARTING_MS = 10 * 60_000;

/** Under the ring of a loop waiting between runs: asks its session to start the next run now. */
function RunNow({ loop, onChanged, onStarted }: { loop: LoopView; onChanged: () => void; onStarted: () => void }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const res = await api.runLoopNow(loop.id);
      onStarted();
      notifySuccess(res.delivery);
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't start a run");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Tooltip label="Asks its session to start its next run now, as at a scheduled wake-up. Its schedule stays as it is." multiline maw={260}>
      <Button size="compact-xs" variant="light" mt={6} w={74} px={0} loading={busy} onClick={() => void run()} aria-label={`Run ${loop.name} now`}>
        Run now
      </Button>
    </Tooltip>
  );
}

/** Where the page's period starts, as loopTotals counts it: whole UTC days, or under a day from now. */
function periodStart(days: number, now: number): number {
  if (days < 1) return now - days * 86_400_000;
  return Date.parse(`${new Date(now - (days - 1) * 86_400_000).toISOString().slice(0, 10)}T00:00:00Z`);
}

/**
 * Effort points per hour of runs: the points of the tasks the loop owns that were done in the
 * page's period (matched to it as Dispatch does; a task with no points counts 0), over the hours
 * its runs ran then. Null without a board, a project or run time.
 */
function pointsPerHour(loop: LoopView, loops: LoopView[], board: Map<string, TaskSummary> | null, all: LoopsTotals, now: number) {
  if (!board || !loop.project) return null;
  const seconds = all.totals.find((t) => t.loop.id === loop.id)?.runSeconds ?? 0;
  const p = loop.project.trim().toLowerCase();
  const tasks = [...board.values()].filter((t) => t.project.trim().toLowerCase() === p);
  const mates = loops.filter((l) => l.project?.trim().toLowerCase() === p);
  const since = periodStart(all.days, now);
  const points = loopQueues(mates, tasks, since, (t) => t.points ?? 0).byLoop.get(loop.name)?.done ?? 0;
  const count = loopQueues(mates, tasks, since).byLoop.get(loop.name)?.done ?? 0;
  return { points, count, hours: seconds / 3600, rate: seconds >= 60 ? points / (seconds / 3600) : null };
}

/** Stopped at an account's limit: that it comes back by itself, and when that's known. */
function limitedText(loop: LoopView, now: number): string | null {
  const l = loop.limited;
  if (!l || loop.paused || (loop.resume && loop.resume.status === null)) return null;
  const until = l.until ? Date.parse(l.until) : NaN;
  const when = until > now ? `, at ${new Date(until).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })} or sooner` : '';
  return l.kind === 'account'
    ? 'Stopped by a billing or sign-in error on its account. It resumes by itself once the account works again.'
    : `Stopped at its account's limit. It resumes by itself once an account has room${when}.`;
}

/** On the card: a restart on its way (or why it failed), or that the loop waits for its account's limit to lift. */
function SessionNote({ loop, now, onCancel }: { loop: LoopView; now: number; onCancel: () => void }) {
  const limited = limitedText(loop, now);
  // Moves the manager makes by itself show on the Subscriptions tab.
  const restart = loop.resume && (loop.resume.fresh || loop.resume.by !== 'manager') ? restartState(loop) : null;
  const text = limited ?? restart?.text;
  if (!text) return null;
  return (
    <Text size="xs" c={limited ? 'orange' : restart!.color} className="am-loop-resume-note">
      {text}{' '}
      {(limited || restart!.waiting) && (
        <Anchor component="button" type="button" size="xs" onClick={onCancel}>
          {limited ? "Don't resume it" : 'Call off'}
        </Anchor>
      )}
    </Text>
  );
}

/** Restart in the card's menu: closes the loop's session and starts the loop in a new one. */
function RestartLoop({ loop, running, opened, onClose, onChanged }: { loop: LoopView; running: boolean; opened: boolean; onClose: () => void; onChanged: () => void }) {
  const [busy, setBusy] = useState<'now' | 'wait' | null>(null);
  const name = loop.title?.trim() || loop.name;
  const restart = async (wait: boolean) => {
    setBusy(wait ? 'wait' : 'now');
    try {
      const { loop: after } = await api.restartLoopFresh(loop.id, wait);
      if (after.resume?.status === 'failed') notifyError(new Error(after.resume.reason ?? 'no reason given'), "Couldn't restart it now");
      else notifySuccess(wait ? `${name} restarts once its run is over` : `${loop.machine} restarts ${name} within a minute or so`);
      onClose();
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't restart the loop");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal className="am-confirm" opened={opened} onClose={onClose} title={<Text fw={600}>Restart {name}?</Text>}>
      <Stack gap="sm">
        <Text size="sm">
          {loop.machine} closes its session and starts the loop in a new one, in a console window, with a new conversation. Its instructions, queue, comments and history stay.
        </Text>
        {running && (
          <Text size="sm" c="orange">
            A run is going. Restart now cuts it off, and what it hasn't committed stays in its folder unfinished.
          </Text>
        )}
        {loop.paused && <Text size="sm">It's paused: restarting also resumes it.</Text>}
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={onClose} disabled={busy !== null}>
            Cancel
          </Button>
          {running && (
            <Button variant="default" loading={busy === 'wait'} disabled={busy === 'now'} onClick={() => void restart(true)}>
              After this run
            </Button>
          )}
          <Button loading={busy === 'now'} disabled={busy === 'wait'} onClick={() => void restart(false)}>
            Restart now
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** The card's less used actions, in one menu: add a task, lead, cost and models, what it does when idle, restart, delete. */
function LoopOptions({ loop, busy, running, onAddTask, onLead, onIdle, onChanged }: { loop: LoopView; busy: boolean; running: boolean; onAddTask: () => void; onLead: () => void; onIdle: (settings: LoopIdleSettings | null) => void; onChanged: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [numbers, setNumbers] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const name = loop.title?.trim() || loop.name;
  const remove = async () => {
    setDeleting(true);
    try {
      await api.deleteLoop(loop.id);
      notifySuccess(`Deleted ${name}`);
      setConfirming(false);
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't delete the loop");
    } finally {
      setDeleting(false);
    }
  };
  return (
    <>
      <Menu position="bottom-end" withinPortal shadow="md">
        <Menu.Target>
          <Tooltip label="Options: add a task, lead, cost and models, stop when idle, restart, delete">
            <ActionIcon variant="default" size={30} aria-label={`Options for ${name}`}>
              <IconSettings size={14} />
            </ActionIcon>
          </Tooltip>
        </Menu.Target>
        <Menu.Dropdown>
          {loop.project && (
            <Menu.Item leftSection={<IconPlaylistAdd size={14} />} onClick={onAddTask}>
              Add a task for it
            </Menu.Item>
          )}
          {loop.project && (
            <Menu.Item leftSection={<IconCrown size={14} />} disabled={busy} onClick={onLead}>
              {loop.lead ? 'Make it a loop like the others' : `Make it ${loop.project}'s lead loop`}
            </Menu.Item>
          )}
          <Menu.Item
            leftSection={<IconChartBar size={14} />}
            component={Link}
            to={`/reporting?${new URLSearchParams({ period: '10080', ...(loop.project ? { project: loop.project } : {}), view: 'loops' })}`}
            state={flashState([`loop-cost-${loop.id}`])}
          >
            Cost and models
          </Menu.Item>
          {loop.kind === 'claude-code' && <LoopIdleItems loop={loop} busy={busy} onSave={onIdle} onNumbers={() => setNumbers(true)} />}
          <Menu.Divider />
          {loop.kind === 'claude-code' && (
            <Menu.Item leftSection={<IconRefresh size={14} />} onClick={() => setRestarting(true)}>
              Restart loop
            </Menu.Item>
          )}
          <Menu.Item leftSection={<IconTrash size={14} />} color="red" onClick={() => setConfirming(true)}>
            Delete loop
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <LoopIdleNumbers loop={loop} opened={numbers} busy={busy} onClose={() => setNumbers(false)} onSave={onIdle} />
      <RestartLoop loop={loop} running={running} opened={restarting} onClose={() => setRestarting(false)} onChanged={onChanged} />
      <Modal className="am-confirm" opened={confirming} onClose={() => setConfirming(false)} title={<Text fw={600}>Delete {name}?</Text>}>
        <Stack gap="sm">
          <Text size="sm">
            Its card, runs, instructions and comments go. Its session isn't closed: if it starts another run under this name, a new card appears, so stop its /loop there too.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirming(false)}>
              Keep it
            </Button>
            <Button color="red" loading={deleting} onClick={() => void remove()}>
              Delete
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

function LoopCard({ loop, loops, asks, now, open, all, onChanged }: { loop: LoopView; loops: LoopView[]; asks: Feedback[]; now: number; open: boolean; all: LoopsTotals; onChanged: () => void }) {
  const status = statusOf(loop, now);
  // A job an earlier run queued that still goes: the ring doesn't show it, but a shutdown waits for it.
  const openJob = loopOpenJob(loop, now);
  const leftJob = openJob && openJob.runId !== loop.runs[0]?.id ? openJob : null;
  const still = status === 'stopped' || status === 'paused' || status === 'resting';
  const foldKey = `${loop.id}:${still ? 'still' : 'running'}`;
  const [, refold] = useState(0);
  const folded = foldsNow()[foldKey] ?? still;
  const setFolded = (f: boolean) => {
    saveFold(foldKey, f, still);
    refold((n) => n + 1);
  };
  // Opened from a link or the Dispatch map: it unfolds.
  useEffect(() => {
    if (open && folded) setFolded(false);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const [addingTask, setAddingTask] = useState(false);
  // Run now was clicked: the ring shows 0:00 until a run starts (or it stops waiting), for at most STARTING_MS.
  const [askedAt, setAskedAt] = useState<{ at: number; lastRunAt: string | null } | null>(null);
  const starting = Boolean(askedAt) && status === 'waiting' && loop.lastRunAt === askedAt!.lastRunAt && now - askedAt!.at < STARTING_MS;
  // Its project has a lead, which keeps the loops' queues full.
  const hasLead = Boolean(loop.project) && loops.some((l) => l.lead && l.project === loop.project);
  // Every loop in a project but its lead has a queue: the tasks its runs work next.
  const queues = Boolean(loop.project) && !loop.lead;
  const board = useContext(BoardContext);
  const queued = queues ? openQueue(loop, board).length : 0;
  const pace = pointsPerHour(loop, loops, board, all, now);
  // A task added from the card joins the end of its queue, past the limit if need be (4/3).
  const queueAdded = async (key: string) => {
    if (queues) {
      const keys = (loop.queue ?? []).map((q) => q.key).filter((k) => {
        const t = board?.get(taskRef(loop.project!, k));
        return !t || t.status === 'new' || t.status === 'doing' || t.status === 'blocked';
      });
      try {
        await api.setLoopQueue(loop.id, [...keys.slice(0, LIMITS.loopQueueMost - 1), key], true);
        notifySuccess(`${key} added to ${loop.title?.trim() || loop.name}'s queue`);
      } catch (err) {
        notifyError(err, `${key} was added, but couldn't join the queue`);
      }
    }
    onChanged();
  };
  const problem = loopProblem(loop, status, now);
  const switched = switchedModel(loop);
  // With its agent gone, a new session in the project picks it up by its name, history and all.
  const restart = useRestartLoop(loop, onChanged);
  const restartable = status === 'stopped' && !loop.paused;
  // On a phone the card's padding is smaller; the layout itself follows the card's width (styles.css).
  const compact = useMediaQuery('(max-width: 36em)', false, { getInitialValueInEffect: false });
  const [tab, setTab] = useState<string | null>(open ? 'instructions' : null);
  const [runFocus, setRunFocus] = useState<RunFocus | null>(null);
  // The ring and the last-runs chart open the Runs tab, with the run clicked open in it.
  const openRun = (run: string | null) => {
    setTab('runs');
    if (run) setRunFocus({ run, at: Date.now() });
  };
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: 'start' });
  }, [open]);

  const change = async (what: Parameters<typeof api.updateLoop>[1], done: string, rethrow = false) => {
    setBusy(true);
    try {
      const { delivery } = await api.updateLoop(loop.id, what);
      notifySuccess(delivery ?? done);
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't change the loop");
      if (rethrow) throw err;
    } finally {
      setBusy(false);
    }
  };
  // Its session reopened with the loop's settings: a running one between runs (or now, forced), a stopped one now.
  const restartSession = async (cancel = false, force = false) => {
    const open = loop.agentState !== null && loop.agentState !== 'stopped';
    try {
      await api.resumeLoop(loop.id, cancel, !cancel && open, force);
      notifySuccess(
        cancel
          ? 'Called off'
          : open && force
            ? `${loop.machine} ends its session at its next beat, within a minute or so, and reopens it with these`
            : open
              ? `${loop.machine} restarts its session with these at a quiet moment between its runs, in a console window there`
              : `Asked ${loop.machine} to reopen its session with these: it opens in a window there within a minute or so`,
      );
      onChanged();
    } catch (err) {
      notifyError(err, cancel ? "Couldn't call it off" : "Couldn't restart it");
      throw err;
    }
  };
  const comment = async (text: string) => {
    try {
      const res = await api.commentOnLoop(loop.id, text);
      notifySuccess(res.delivery);
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't send the comment");
      throw err;
    }
  };

  // The last run that's over, and the latest that said what it did: often the same one. When the
  // last ended without its line, it says so, so an older run's line isn't taken for what it did.
  const ended = loop.runs.find((r) => r.endedAt);
  const noted = loop.runs.find((r) => r.note || r.idle);
  const agoOf = (r: LoopRun) => span(now - Date.parse(r.endedAt ?? r.startedAt));
  const said = (r: LoopRun) => (r.idle && !r.note ? 'Nothing to do' : r.note);
  // What its going run is in now, as its ring draws it: its status, or its job's (Locked while queued).
  const doing = runNow(loop, status, now);
  const unsaid = ended && ended !== noted ? (ended.lostAt ? 'no note: its session had stopped reporting against it' : ended.endedByTurn ? 'ended with its request, no note yet' : 'ended without a note') : null;
  const unanswered = loop.comments.filter((c) => !c.reply).length;
  // How long a run with work to do takes, with its jobs: on average, and the longest.
  const lengths = loop.runs.filter((r) => !r.idle && !runGoing(loop, r, now)).map((r) => runSpanSeconds(loop, r, now) * 1000);
  const average = lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : null;
  const longest = lengths.length ? Math.max(...lengths) : null;

  const shownRuns = Math.min(24, loop.runs.length);
  const cadence = (
    <Cadence
      loop={loop}
      busy={busy}
      onAuto={() => void change({ autoCadence: true }, 'Auto: it runs as often as its runs take, and follows them as they change')}
      onPick={(seconds) => void change({ cadenceSeconds: seconds }, `Every ${formatCadence(seconds)} now: its agent is told to reschedule, and its own --every can't change it`)}
    />
  );
  const count = (n: number) => (
    <span className="am-loop-tab-count" style={NUMERIC}>
      {formatCount(n)}
    </span>
  );

  return (
    <Paper ref={ref} id={`loop-${loop.id}`} withBorder radius="md" p={compact ? 'sm' : 'md'} className="am-loop" data-status={status} data-problem={problem?.level} data-folded={folded || undefined} component="article" aria-label={`Loop ${loop.name}`}>
      <div className="am-loop-head">
        <div className="am-loop-head-ring">
          <Ring loop={loop} status={status} now={now} colorOf={all.colorOf} onOpen={openRun} starting={starting} />
          {(status === 'waiting' || status === 'resting') && !loop.paused && !starting && <RunNow loop={loop} onChanged={onChanged} onStarted={() => setAskedAt({ at: Date.now(), lastRunAt: loop.lastRunAt })} />}
        </div>
        <div className="am-loop-ident">
          {/* Short on room, the badges go under the name rather than squeeze it. */}
          <Group gap={6} wrap="wrap" align="center" className="am-loop-name-row">
            <LoopTitle loop={loop} busy={busy} onRename={(title) => change({ title }, title ? `Renamed to ${title}` : `Back to ${loop.name}`, true)} />
            {loop.lead && (
              <Tooltip label={`${loop.project}'s lead loop: it gives every task an owner and hands work to the other loops, and doesn't build. The panel above the cards shows what it handed out.`} multiline maw={300}>
                <Badge variant="filled" color="indigo" tt="none" leftSection={<IconCrown size={11} />} style={{ flexShrink: 0 }}>
                  Lead
                </Badge>
              </Tooltip>
            )}
            <Tooltip label={problem ? (problem.why[1] ?? problem.why[0]) : starting ? STARTING_ABOUT : status === 'stopped' ? stoppedWhy(loop) : STATUS[status].about} multiline maw={280}>
              <Badge variant="light" color={problem ? PROBLEM_COLOR[problem.level] : STATUS[status].color} tt="none" style={{ flexShrink: 0 }}>
                {problem ? problem.title : starting ? 'Starting' : STATUS[status].label}
              </Badge>
            </Tooltip>
            {leftJob && problem?.title !== LONG_JOB && (
              <Tooltip
                label={`A ${leftJob.name} job${leftJob.task ? ` for ${leftJob.task}` : ''}${leftJob.reason ? ` (${leftJob.reason})` : ''}, queued by an earlier run at ${clock(Date.parse(leftJob.queuedAt))}, ${leftJob.state === 'queued' ? 'waits for its lock' : `started ${span(now - Date.parse(leftJob.startedAt ?? leftJob.queuedAt))} ago`} and hasn't said it's done. A shutdown on this PC waits for it; it counts as done ${span(LOOP_JOB_MAX_SECONDS * 1000 - (now - Date.parse(leftJob.queuedAt)))} from now if it never says so.`}
                multiline
                maw={320}
              >
                <Badge variant="light" color="orange" tt="none" style={{ flexShrink: 0 }}>
                  {leftJob.name} job · {span(now - Date.parse(leftJob.startedAt ?? leftJob.queuedAt))}
                </Badge>
              </Tooltip>
            )}
          </Group>
        </div>
        {/* The tagline gets the card's width, under the name, so it's read whole. */}
        <div className="am-loop-tagline">
          <LoopSummary loop={loop} busy={busy} onSave={(summary) => change({ summary }, summary ? 'Saved what it does' : 'Back to a line from its instructions', true)} />
        </div>
        <Text size="xs" c="dimmed" truncate="end" className="am-loop-where">
          {loop.project ? `${loop.project} · ` : ''}
          <Anchor component={Link} to={agentPath(loop.agentId)} size="xs">
            {loop.agentName}
          </Anchor>{' '}
          on {loop.machine}
        </Text>
        {restartable && restart.note && !loop.resume?.fresh && !limitedText(loop, now) ? (
          <div className="am-loop-resume-note">{restart.note}</div>
        ) : (
          <SessionNote loop={loop} now={now} onCancel={() => void restartSession(true).catch(() => undefined)} />
        )}
        <LoopIdleNote loop={loop} />
        <div className="am-loop-actions">
          {restartable && restart.buttons}
          <LoopAsks loop={loop} asks={asks} now={now} />
          <LoopReviewButton loop={loop} loops={loops} asks={asks} onChanged={onChanged} />
          {/* With its agent gone nothing runs it, so there's nothing to pause; a paused loop can still be resumed. */}
          {(loop.paused || status !== 'stopped') && (
            <Tooltip label={loop.paused ? 'Resume: it runs at once, then on its schedule' : 'Pause: it does nothing until you resume it'} multiline maw={260}>
              <ActionIcon
                variant={loop.paused ? 'filled' : 'default'}
                size={30}
                disabled={busy}
                onClick={() => void change({ paused: !loop.paused }, loop.paused ? 'Resumed: it carries on at its next run' : 'Paused: the agent is told at its next run')}
                aria-label={loop.paused ? `Resume ${loop.name}` : `Pause ${loop.name}`}
              >
                {loop.paused ? <IconPlayerPlayFilled size={14} /> : <IconPlayerPauseFilled size={14} />}
              </ActionIcon>
            </Tooltip>
          )}
          <LoopRunSettingsButton
            loop={loop}
            busy={busy}
            onSave={(runSettings, effortTest) => change({ runSettings, ...(effortTest !== undefined ? { effortTest } : {}) }, effortTest ? `Saved: it alternates ${effortTest.join(' and ')} by day, restarting between runs` : runSettings ? 'Saved: its session gets them the next time the manager starts, resumes or restarts it' : 'Back to the defaults', true)}
            onRestart={restartSession}
          />
          <LoopOptions loop={loop} busy={busy} running={status === 'running'} onAddTask={() => setAddingTask(true)} onLead={() => void change({ lead: !loop.lead }, loop.lead ? 'Not the lead now' : `${loop.project}'s lead loop now: its next run is told`)} onIdle={(idleSettings) => void change({ idleSettings }, idleSettings?.off ? 'Off: it keeps to its cadence with nothing to do too' : 'On: it slows down, then stops, when it has nothing to do')} onChanged={onChanged} />
          <Tooltip label={folded ? 'Unfold: its last run, stats and tabs' : 'Fold it to this row'}>
            <ActionIcon variant="subtle" color="gray" size={30} onClick={() => setFolded(!folded)} aria-expanded={!folded} aria-controls={`loop-${loop.id}-body`} aria-label={folded ? `Unfold ${loop.name}` : `Fold ${loop.name}`}>
              <IconChevronDown size={16} style={{ transform: folded ? 'rotate(-90deg)' : undefined, transition: 'transform 150ms' }} />
            </ActionIcon>
          </Tooltip>
        </div>
      </div>

      {!folded && (
      <div id={`loop-${loop.id}-body`} className="am-loop-body">

      {problem && <ProblemAlert loop={loop} problem={problem} onChanged={onChanged} />}
      {switched && (
        <ModelSwitchNote
          loop={loop}
          switched={switched}
          busy={busy}
          onKeep={() => void change({ runSettings: { ...(loop.runSettings ?? {}), model: switched.running } }, `Saved: it stays on ${modelLabel(switched.running)}`)}
        />
      )}
      <RunFinished loop={loop} now={now} onAll={() => setTab('work')} />
      <LastRunPanel
        tint={doing ? all.colorOf(doing.name) : null}
        // No run going (a lost one is a run its session went on from, not idle).
        idle={status !== 'running' && status !== 'lost'}
        current={doing ? `${doing.name} · ${span(now - doing.since)}` : null}
        last={ended ? `${ended === loop.runs[0] && doing ? 'This run' : 'Last run'}, ${agoOf(ended)} ago` : null}
      >
        {ended ? (
          unsaid ? (
            <>
              <Text span size="sm" fs="italic">
                {unsaid}.
              </Text>
              {noted && (
                <>
                  {' '}
                  <Text span c="dimmed" size="sm">
                    Before, {agoOf(noted)} ago:{' '}
                  </Text>
                  {said(noted)}
                </>
              )}
            </>
          ) : (
            said(ended)
          )
        ) : loop.runCount ? (
          'No run has said what it did yet.'
        ) : (
          'No runs yet.'
        )}
      </LastRunPanel>

      <div className="am-loop-stats">
        <div className="am-loop-stats-left">
        {cadence}
        <Stat label="Per run" note={longest !== null ? `longest ${span(longest)}` : undefined}>
          <Text fw={650} fz="md" lh={1.3} style={NUMERIC}>
            {average !== null ? span(average) : '–'}
          </Text>
        </Stat>
        {pace && (
          <Stat label="Pts / hour" note={`${pace.points} pts (${pace.count} ${pace.count === 1 ? 'task' : 'tasks'}) in ${pace.hours < 10 ? pace.hours.toFixed(1) : Math.round(pace.hours)}h of runs`}>
            <Tooltip label="Effort points of the tasks it owns that were done in the period picked above, per hour its runs ran then. A task with no points yet counts 0." multiline maw={280}>
              <Text fw={650} fz="md" lh={1.3} style={NUMERIC}>
                {pace.rate === null ? '–' : pace.rate < 10 ? pace.rate.toFixed(1) : Math.round(pace.rate)}
              </Text>
            </Tooltip>
          </Stat>
        )}
        </div>
        {shownRuns > 0 && (
          <Stat label={`Last ${shownRuns} runs${loop.idleCount ? ` · ${loop.idleCount} of ${loop.runCount} idle` : ''}`} className="am-loop-stat-bars">
            <RunHistory
              loop={loop}
              now={now}
              colorOf={all.colorOf}
              onOpen={openRun}
            />
          </Stat>
        )}
      </div>
      <CadenceProgress loop={loop} />

      <LoopSubAgentsLine loop={loop} overOnly />
      <Tabs
        value={tab}
        onChange={(t) => {
          // A tab picked by hand opens as it was, without a run a bar asked for before.
          setTab(t);
          setRunFocus(null);
        }}
        allowTabDeactivation
        keepMounted={false}
        variant="pills"
        radius="sm"
        className="am-loop-tabs-wrap"
      >
        <Tabs.List className="am-loop-tabs">
          {queues && (
            <Tabs.Tab
              value="queue"
              leftSection={<IconListNumbers size={14} />}
              rightSection={
                <span className="am-loop-tab-count" style={NUMERIC} data-over={queued > LIMITS.loopQueue || undefined} aria-label={`${queued} of ${LIMITS.loopQueue} queued`}>
                  {queued}/{LIMITS.loopQueue}
                </span>
              }
            >
              Queue
            </Tabs.Tab>
          )}
          <Tabs.Tab value="instructions" leftSection={<IconFileText size={14} />}>
            Instructions
          </Tabs.Tab>
          <Tabs.Tab
            value="comments"
            leftSection={<IconMessage size={14} />}
            rightSection={
              unanswered > 0 ? (
                <Badge size="xs" variant="filled" circle aria-label={`${unanswered} not answered`}>
                  {unanswered}
                </Badge>
              ) : undefined
            }
          >
            Comments
          </Tabs.Tab>
          <Tabs.Tab value="runs" leftSection={<IconHistory size={14} />} rightSection={count(loop.runCount)}>
            Runs
          </Tabs.Tab>
          <Tabs.Tab value="work" leftSection={<IconCircleCheck size={14} />} rightSection={count(loop.resultCount)}>
            Finished work
          </Tabs.Tab>
        </Tabs.List>
        {queues && (
          <Tabs.Panel value="queue" pt="sm">
            <LoopQueue loop={loop} loops={loops} hasLead={hasLead} onChanged={onChanged} />
          </Tabs.Panel>
        )}
        <Tabs.Panel value="instructions" pt="sm">
          <Instructions loop={loop} onSave={(text) => change({ instructions: text }, 'Instructions saved: the agent gets them at its next run', true).catch(() => {})} />
        </Tabs.Panel>
        <Tabs.Panel value="comments" pt="sm">
          <Comments loop={loop} onSend={comment} onRefresh={onChanged} />
        </Tabs.Panel>
        <Tabs.Panel value="runs" pt="sm">
          <LoopContextLine loop={loop} />
          <LoopSubAgentsLine loop={loop} />
          <Runs loop={loop} now={now} colorOf={all.colorOf} focus={runFocus} />
        </Tabs.Panel>
        <Tabs.Panel value="work" pt="sm">
          <FinishedWork loop={loop} />
        </Tabs.Panel>
      </Tabs>
      </div>
      )}
      {loop.project && (
        <NewTask
          opened={addingTask}
          onClose={() => setAddingTask(false)}
          project={loop.project}
          projects={[loop.project]}
          groups={[]}
          loop={{ name: loop.name, label: loop.title?.trim() || loop.name }}
          onAdded={(t) => void queueAdded(t.key)}
        />
      )}
    </Paper>
  );
}

/** "Default" in Set all loops' pickers: back to the project's setting, else the account's. */
const DEFAULT_PICK = 'default';

/**
 * A loop whose saved model or effort its open session doesn't run with yet, and no restart is on its
 * way for: what Set all loops' restart picks up (the API's rule).
 */
const settingsWaiting = (l: LoopView) =>
  l.kind === 'claude-code' &&
  l.agentState !== null &&
  l.agentState !== 'stopped' &&
  Boolean(l.runSettingsAt && !(l.runSettingsAppliedAt && l.runSettingsAppliedAt >= l.runSettingsAt)) &&
  !(l.resume && l.resume.status === null);

/**
 * Set all loops: the same cadence, model, effort or pause for every loop shown, each set as its
 * card would set it. A field left as is stays as each loop has it. A session keeps the model and
 * effort it started with, so restart (on unless unticked) puts them in between its runs.
 */
function SetAllLoops({ loops, project, onChanged }: { loops: LoopView[]; project: string | null; onChanged: () => void }) {
  const [opened, setOpened] = useState(false);
  const [typed, setTyped] = useState('');
  const [model, setModel] = useState<string | null>(null);
  const [effort, setEffort] = useState<string | null>(null);
  const [running, setRunning] = useState<'keep' | 'pause' | 'resume'>('keep');
  const [idle, setIdle] = useState<'keep' | 'on' | 'off'>('keep');
  const [restart, setRestart] = useState(true);
  const [renew, setRenew] = useState<'keep' | 'after-run' | 'now'>('keep');
  const [busy, setBusy] = useState(false);
  const read = typed.trim() ? parseCadenceInput(typed) : null;
  const seconds = read && 'seconds' in read ? read.seconds : null;
  const cadenceError = read && 'error' in read ? read.error : null;
  const change: Omit<LoopSetAllInput, 'ids'> = {
    ...(seconds !== null ? { cadenceSeconds: seconds } : {}),
    ...(model !== null ? { model: model === DEFAULT_PICK ? null : model } : {}),
    ...(effort !== null ? { effort: effort === DEFAULT_PICK ? null : (effort as LoopEffort) } : {}),
    ...(running !== 'keep' ? { paused: running === 'pause' } : {}),
    ...(idle !== 'keep' ? { idleStop: idle === 'on' } : {}),
  };
  const settings = model !== null || effort !== null;
  // Open sessions whose saved model or effort they don't run with yet: a restart alone puts it in.
  const waiting = loops.filter(settingsWaiting).length;
  // Restart all: a new session for each loop not paused (or being resumed here); it takes the model and effort too.
  const renewed = renew === 'keep' || running === 'pause' ? [] : loops.filter((l) => l.kind === 'claude-code' && (!l.paused || running === 'resume'));
  const renews = renewed.length > 0;
  const renewPcs = [...new Set(renewed.map((l) => l.machine))];
  const cutOff = renew === 'now' ? renewed.filter((l) => loopRunGoing(l, Date.now())).length : 0;
  const restarts = !renews && restart && (settings || waiting > 0);
  const onlyRestart = Object.keys(change).length === 0 && (restarts || renews);
  const ready = (Object.keys(change).length > 0 || restarts || renews) && !cadenceError;
  const paused = loops.filter((l) => l.paused).length;
  // Sessions that ended (a PC restart, say): Resume all reopens them, as each card's Resume does.
  const ended = loops.filter((l) => l.kind === 'claude-code' && !(l.agentState === 'working' || l.agentState === 'waiting' || l.agentState === 'idle') && !(l.resume && l.resume.status === null)).length;
  const which = project ? `all ${loops.length} loops of ${project}` : `all ${loops.length} loops`;
  const close = () => {
    setOpened(false);
    setTyped('');
    setModel(null);
    setEffort(null);
    setRunning('keep');
    setIdle('keep');
    setRestart(true);
    setRenew('keep');
  };
  const apply = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      const res = await api.setAllLoops({ ids: loops.map((l) => l.id), ...change, ...(restarts ? { restart: true } : {}), ...(renews && renew !== 'keep' ? { restartAll: renew } : {}) });
      const notes = [
        ...(onlyRestart ? [] : [`${res.changed} of ${loops.length} loops changed`]),
        ...(seconds !== null ? ['their agents are told to reschedule'] : []),
        ...(res.reopening ? [`${res.reopening} ended ${res.reopening === 1 ? 'session reopens' : 'sessions reopen'} on ${res.reopening === 1 ? 'its PC' : 'their PCs'}`] : []),
        ...(renews
          ? [res.renewing ? `${res.renewing} ${res.renewing === 1 ? 'loop restarts' : 'loops restart'} in a new session${renew === 'now' ? ' within a minute or so' : ' once no run is going'}` : 'no other loop restarts: each is on its way already, or has no account with room']
          : []),
        ...(res.restarting
          ? [`${res.restarting} ${res.restarting === 1 ? 'session restarts' : 'sessions restart'} between runs to use its model and effort`]
          : !renews && (settings || onlyRestart)
            ? ['no open session restarts: each uses the model and effort the next time it starts or resumes']
            : []),
      ];
      notifySuccess(notes.join('; '));
      close();
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't set the loops");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="compact-sm" variant="default" ml="auto" leftSection={<IconAdjustmentsHorizontal size={14} />} onClick={() => setOpened(true)}>
        Set all loops
      </Button>
      <Modal opened={opened} onClose={close} title={`Set ${which}`} size="md">
        {/* Nothing focused on opening: a focused cadence field opens its list over the rest. */}
        <FocusTrap.InitialFocus />
        <Stack gap="md">
          <Text size="sm" c="dimmed">
            Each change goes to every one of them, as its card would set it. Anything left as is stays as each loop has it.
          </Text>
          <Autocomplete
            label="Cadence"
            description="How often each runs, such as 20m or 2h. Its agent is told to reschedule."
            placeholder="Leave as is"
            size="sm"
            data={LOOP_CADENCES.map((c) => cadenceFlag(c))}
            // Every choice shows while typing: what's typed is read as a cadence, not a search.
            filter={({ options }) => options}
            maxDropdownHeight={220}
            value={typed}
            error={cadenceError}
            onChange={setTyped}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void apply();
            }}
          />
          <Group grow align="flex-start">
            <Select
              label="Model"
              placeholder="Leave as is"
              size="sm"
              clearable
              maxDropdownHeight={220}
              data={[{ value: DEFAULT_PICK, label: "Default (the project's, else your account's)" }, ...LOOP_MODELS]}
              value={model}
              onChange={setModel}
            />
            <Select
              label="Effort"
              placeholder="Leave as is"
              size="sm"
              clearable
              maxDropdownHeight={220}
              data={[{ value: DEFAULT_PICK, label: 'Default' }, ...LOOP_EFFORTS.map((e) => ({ value: e, label: e }))]}
              value={effort}
              onChange={setEffort}
            />
          </Group>
          {!renews && (settings || waiting > 0) && (
            <Checkbox
              label="Restart their open sessions between runs, so they use the model and effort now"
              description={
                (waiting > 0 ? `${waiting} of them ${waiting === 1 ? "has a model or effort its session doesn't" : "have a model or effort their sessions don't"} use yet. ` : '') +
                'A session keeps the model and effort it started with; unticked, each takes them the next time it starts or resumes.'
              }
              checked={restart}
              onChange={(e) => setRestart(e.currentTarget.checked)}
            />
          )}
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Runs
            </Text>
            <SegmentedControl
              aria-label="Pause or resume them all"
              value={running}
              onChange={(v) => setRunning(v as typeof running)}
              data={[
                { value: 'keep', label: 'Leave as is' },
                { value: 'pause', label: 'Pause all' },
                { value: 'resume', label: 'Resume all' },
              ]}
            />
            <Text size="xs" c="dimmed">
              {paused ? `${paused} of them ${paused === 1 ? 'is' : 'are'} paused now. ` : 'None of them is paused now. '}
              {ended ? `${ended} of them ${ended === 1 ? 'has a session that ended' : 'have sessions that ended'}: Resume all reopens ${ended === 1 ? 'it' : 'them'} on ${ended === 1 ? 'its PC' : 'their PCs'}. ` : ''}
              A paused loop does nothing until it's resumed, then runs at once.
            </Text>
          </Stack>
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Slow down and stop when idle
            </Text>
            <SegmentedControl
              aria-label="Slow down and stop them all when idle"
              value={idle}
              onChange={(v) => setIdle(v as typeof idle)}
              data={[
                { value: 'keep', label: 'Leave as is' },
                { value: 'on', label: 'On for all' },
                { value: 'off', label: 'Off for all' },
              ]}
            />
            <Text size="xs" c="dimmed">
              On for {loops.filter((l) => idleSettingsOf(l).on).length} of {loops.length} now. After a few idle runs in a row a loop waits longer between runs, then stops until there's work. Lead loops only slow down.
            </Text>
          </Stack>
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Restart
            </Text>
            <SegmentedControl
              aria-label="Restart them all"
              value={running === 'pause' ? 'keep' : renew}
              disabled={running === 'pause'}
              onChange={(v) => setRenew(v as typeof renew)}
              data={[
                { value: 'keep', label: 'Leave as is' },
                { value: 'after-run', label: 'After their runs' },
                { value: 'now', label: 'Restart all now' },
              ]}
            />
            <Text size="xs" c="dimmed">
              {renews
                ? `${renewed.length} ${renewed.length === 1 ? 'loop starts' : 'loops start'} in a new session with a new conversation, each in a console window on ${renewPcs.join(', ')}. Instructions, queue, comments and history stay.`
                : 'Closes each session and starts the loop in a new one.'}
              {paused > 0 && running === 'keep' ? ' Paused loops are left alone.' : ''}
            </Text>
            {cutOff > 0 && (
              <Text size="xs" c="orange">
                {cutOff} {cutOff === 1 ? 'has a run' : 'have runs'} going: restarting now cuts {cutOff === 1 ? 'it' : 'them'} off, and what's not committed stays in the folder unfinished.
              </Text>
            )}
          </Stack>
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              Cancel
            </Button>
            <Button loading={busy} disabled={!ready} onClick={() => void apply()}>
              {onlyRestart ? (renews ? `Restart ${renewed.length} ${renewed.length === 1 ? 'loop' : 'loops'}` : `Restart ${waiting} ${waiting === 1 ? 'session' : 'sessions'}`) : `Set ${loops.length} ${loops.length === 1 ? 'loop' : 'loops'}`}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

/** One of the page's two sections of loop cards: a divider with its name and count, then the cards. */
function LoopsSection({ title, count, about, mt, children }: { title: string; count: number; about: string; mt?: 'xl'; children: ReactNode }) {
  return (
    <Box component="section" aria-label={title} mt={mt}>
      <Divider
        mb="sm"
        labelPosition="left"
        label={
          <Group gap={8} wrap="nowrap">
            <Text size="sm" fw={650} c="var(--mantine-color-text)">
              {title}
            </Text>
            <Badge size="sm" variant="light" color="gray" tt="none" style={NUMERIC}>
              {count}
            </Badge>
            <Text size="xs" c="dimmed" visibleFrom="sm">
              {about}
            </Text>
          </Group>
        }
      />
      {children}
    </Box>
  );
}

export function LoopsPage() {
  const { params, update } = useUrlState();
  const project = params.get('project');
  const openId = params.get('id');
  // The chart's and Dispatch's period, the Tasks tab's kind (?days=: a preset, or a custom "45m", "6h", "3d").
  const metricPeriod = useMemo(() => parsePeriod(params.get('days')) ?? parsePeriod(DEFAULT_METRIC_PERIOD)!, [params]);
  const metricDays = metricPeriod.days;
  const { data: loaded, error, updatedAt, refresh } = usePolling<LoopsResponse>('loops', loadLoops, { intervalMs: POLL_MS });
  const blocked = useBlocked();
  const data = useMemo(() => loaded && { ...loaded, loops: loopsWithBlocked(loaded.loops, blocked, loaded.now) }, [loaded, blocked]);
  const { data: feedback } = usePolling<FeedbackListResponse>('feedback', loadFeedback, { intervalMs: FEEDBACK_POLL_MS });
  // The tasks there are, so a card's finished work can open the task it names.
  const { data: tasks } = usePolling<TasksResponse>('tasks', loadTasks, { intervalMs: TASKS_POLL_MS });
  const board = useMemo(() => (tasks ? new Map(tasks.tasks.map((t) => [taskRef(t.project, t.key), t])) : null), [tasks]);
  const hasTask = useMemo(() => (board ? (p: string, key: string) => board.has(taskRef(p, key)) : null), [board]);
  const clientNow = useClientNow();
  // Timers count against the server's clock, so a PC whose clock is off still shows them right.
  const offset = useMemo(() => (data && updatedAt ? Date.parse(data.now) - updatedAt : 0), [data, updatedAt]);
  const now = clientNow + offset;

  // The projects with loops, then those agents reported from without one yet, so they can get their first.
  const known = useKnownProjects();
  const projects = useMemo(() => {
    const have = [...new Set((data?.loops ?? []).map((l) => l.project).filter((p): p is string => Boolean(p)))].sort((a, b) => a.localeCompare(b));
    return withKnownProjects(have, known);
  }, [data, known]);
  const loops = useMemo(() => (data?.loops ?? []).filter((l) => !project || l.project === project), [data, project]);
  // New loops made here that haven't had their first run: placeholders above the cards.
  const pending = useMemo(() => (data?.pending ?? []).filter((d) => !project || d.project === project), [data, project]);
  const all = loopsTotals(loops, metricDays, now);
  const counts: Partial<Record<LoopStatus, number>> = {};
  for (const l of loops) counts[statusOf(l, now)] = (counts[statusOf(l, now)] ?? 0) + 1;
  // Loops with something wrong come first, errors before warnings; loops whose agent is gone go
  // last, since nothing runs them; the rest keep their order.
  const statuses = new Map(loops.map((l) => [l.id, statusOf(l, now)]));
  const problems = new Map(loops.map((l) => [l.id, loopProblem(l, statuses.get(l.id)!, now)?.level]));
  // What each loop asks the person on the Feedback tab, still unanswered: those come up with the warnings.
  const asks = useMemo(() => new Map(loops.map((l) => [l.id, loopAsks(l, feedback?.feedback ?? [])])), [loops, feedback]);
  const asking = loops.filter((l) => asks.get(l.id)?.length).length;
  const rank = (l: LoopView) =>
    statuses.get(l.id) === 'stopped' ? 3 : problems.get(l.id) === 'error' ? 0 : problems.get(l.id) === 'warning' || asks.get(l.id)?.length ? 1 : 2;
  // A project's lead comes right after loops that need the person, ahead of the loops it hands work to.
  const order = (l: LoopView) => (l.lead ? Math.min(rank(l), 1) - 0.5 : rank(l));
  const shownLoops = [...loops].sort((a, b) => order(a) - order(b));
  // Two sections: loops something runs (idle between runs too) on top; stopped and paused ones below.
  const still = (l: LoopView) => statuses.get(l.id) === 'stopped' || statuses.get(l.id) === 'paused' || statuses.get(l.id) === 'resting';
  // While the page is open the cards keep the order and section they first had, so none jumps
  // under the pointer; a new loop goes last in its section. Another project, or a reload, sorts again.
  const placed = useRef<{ project: string; at: Map<string, { i: number; still: boolean }> }>({ project: '', at: new Map() });
  if (placed.current.project !== (project ?? '')) placed.current = { project: project ?? '', at: new Map() };
  const at = placed.current.at;
  for (const l of shownLoops) if (!at.has(l.id)) at.set(l.id, { i: at.size, still: still(l) });
  const byPlace = [...shownLoops].sort((a, b) => at.get(a.id)!.i - at.get(b.id)!.i);
  const runningLoops = byPlace.filter((l) => !at.get(l.id)!.still);
  const stillLoops = byPlace.filter((l) => at.get(l.id)!.still);
  const card = (l: LoopView) => <LoopCard key={l.id} loop={l} loops={data?.loops ?? loops} asks={asks.get(l.id) ?? []} now={now} open={l.id === openId} all={all} onChanged={refresh} />;
  // Each project with a lead gets its map of the work the lead hands out, above the cards.
  const leads = loops.filter((l) => l.lead && l.project);
  const look = useCallback(
    (l: LoopView): LoopLook => {
      const s = statusOf(l, now);
      return { label: STATUS[s].label, color: STATUS[s].color, still: s === 'stopped' || s === 'paused' || s === 'resting', doing: runNow(l, s, now) };
    },
    [now],
  );
  const errors = [...problems.values()].filter((p) => p === 'error').length;
  const warnings = [...problems.values()].filter((p) => p === 'warning').length;
  // One cadence for all its loops, when those shown are one project's.
  const oneProject = loops[0]?.project && loops.every((l) => l.project === loops[0]!.project) ? loops[0].project : null;

  return (
    <TaskKeysContext.Provider value={hasTask}>
    <BoardContext.Provider value={board}>
      <PageHeader title="Loops">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        <NewLoopButton project={project} onChanged={refresh} />
        {projects.length > 1 && (
          <Select aria-label="Project" placeholder="All projects" data={projectChoices(projects, known, now)} value={project} onChange={(value) => update({ project: value })} clearable searchable w={200} {...PROJECT_LIST} />
        )}
      </PageHeader>
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={8} />
        )
      ) : loops.length === 0 ? (
        pending.length > 0 ? (
          <PendingLoops drafts={pending} now={now} onChanged={refresh} />
        ) : project ? (
          <EmptyState title={`No loops in ${project} yet`}>
            Make its first with New loop: a PC with a session open in {project} starts it.
          </EmptyState>
        ) : (
          <EmptyState title="No loops yet">
            A loop is work an agent repeats on a schedule. An agent reports one by starting each run with <code>agentctl loop run "&lt;name&gt;" --every 1h</code>: see "Running a loop" on the{' '}
            <Anchor component={Link} to="/instructions" size="sm">
              Instructions
            </Anchor>{' '}
            tab. PCs need agentctl version 9: press Update all PCs there first.
          </EmptyState>
        )
      ) : (
        <>
          <Group gap="xs" mb="md" wrap="wrap">
            <Text size="sm" c="dimmed">
              {loops.length} {loops.length === 1 ? 'loop' : 'loops'}
            </Text>
            {errors > 0 && (
              <Badge variant="filled" color={PROBLEM_COLOR.error} tt="none">
                {errors} {errors === 1 ? 'needs' : 'need'} you
              </Badge>
            )}
            {warnings > 0 && (
              <Badge variant="filled" color={PROBLEM_COLOR.warning} tt="none">
                {warnings} held up
              </Badge>
            )}
            {asking > 0 && (
              <Badge component={Link} to="/feedback?status=waiting" variant="light" color="orange" tt="none" leftSection={<IconMessageQuestion size={12} />} style={{ cursor: 'pointer' }}>
                {asking} {asking === 1 ? 'asks' : 'ask'} you on the Feedback tab
              </Badge>
            )}
            {(Object.keys(STATUS) as LoopStatus[])
              .filter((s) => counts[s])
              .map((s) => (
                <Badge key={s} variant="light" color={STATUS[s].color} tt="none">
                  {counts[s]} {STATUS[s].label.toLowerCase()}
                </Badge>
              ))}
            {pending.length > 0 && (
              <Badge variant="light" color="blue" tt="none">
                {pending.length} being set up
              </Badge>
            )}
            {loops.length > 0 && <SetAllLoops loops={loops} project={oneProject} onChanged={refresh} />}
            {loops.length > 0 && <ReviewAllLoops loops={byPlace} project={oneProject} onChanged={refresh} />}
          </Group>
          <LoopMetrics all={all} period={metricPeriod} onDays={(value) => update({ days: value === DEFAULT_METRIC_PERIOD ? null : value })} />
          <PendingLoops drafts={pending} now={now} onChanged={refresh} />
          {leads.map((lead) => (
            <LeadMap
              key={lead.id}
              project={lead.project!}
              lead={lead}
              loops={loops.filter((l) => l.project === lead.project)}
              now={now}
              look={look}
              colorOf={all.colorOf}
              days={all.days}
              periodText={metricPeriod.text}
              periodValue={metricPeriod.value}
              onOpen={(id) => update({ id })}
            />
          ))}
          <LoopsSection title="Running" count={runningLoops.length} about="Something runs these, including loops idle between runs.">
            {runningLoops.length ? (
              <SimpleGrid cols={{ base: 1, xl: 2 }} spacing="md" style={{ alignItems: 'start' }}>
                {runningLoops.map(card)}
              </SimpleGrid>
            ) : (
              <Text size="sm" c="dimmed">
                No loop is running.
              </Text>
            )}
          </LoopsSection>
          {stillLoops.length > 0 && (
            <LoopsSection title="Stopped or paused" count={stillLoops.length} about="Nothing runs these: their session ended or stopped reporting, or you paused them." mt="xl">
              <SimpleGrid cols={{ base: 1, xl: 2 }} spacing="md" style={{ alignItems: 'start' }}>
                {stillLoops.map(card)}
              </SimpleGrid>
            </LoopsSection>
          )}
        </>
      )}
    </BoardContext.Provider>
    </TaskKeysContext.Provider>
  );
}

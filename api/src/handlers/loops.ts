// Loops: work an agent repeats on a schedule. The agent says when each run starts and ends, with
// a machine key; the Loops tab shows each loop's timer, runs, tokens and finished work, and lets
// the owner edit its instructions, ask for another cadence, pause it and comment on it.
// The manager holds the instructions: the agent gets the latest at the start of every run, along
// with the comments it hasn't seen.

import { createHash, randomUUID } from 'node:crypto';
import {
  LIMITS,
  urgentTasksFor,
  urgentTasksNote,
  type UrgentTasks,
  TASK_STATUS_LABEL,
  leadQueuesNote,
  loopWords,
  offQueueTask,
  openDependencies,
  tasksByKey,
  idleStreak,
  idleSettingsOf,
  queueNote,
  queuedTasks,
  taskLevel,
  taskKeyOf,
  validateLoopQueue,
  type LoopQueueItem,
  type LoopQueueResponse,
  type QueuedTask,
  type Task,
  type TaskSummary,
  LOOP_ID,
  LOOP_STATUS_DEFAULT,
  LOOP_STATUS_MAX_SECONDS,
  LOOP_STATUS_OTHER,
  LOOP_STATUS_WAITING,
  autoCadenceSeconds,
  cadenceAllowedGapSeconds,
  type CadenceChange,
  type CadenceStep,
  LOOP_RESUME_WAIT_MS,
  MAIN_SUBSCRIPTION,
  LOOP_RESTART_WAIT_MS,
  LOOP_RESUME_KEEP_MS,
  LOOP_REVIEW_QUESTIONS,
  LOOP_REVIEWS_AT_ONCE,
  type LoopReview,
  type LoopReviewAskInput,
  type LoopReviewProblem,
  type RunEngine,
  type LoopReviewItem,
  validateLoopReviewAnswer,
  validateLoopReviewAsk,
  validateLoopReviewLaunch,
  validateLoopReviewSuggestion,
  withManagerUsage,
  withSubagent,
  afterShare,
  managerKinds,
  managerPart,
  modelShortName,
  subagentPart,
  managerSourceName,
  loopFindings,
  loopAsks,
  loopReviewMetrics,
  loopStatusTotals,
  shortSpan,
  percent,
  tokenCount,
  formatCadence,
  cadenceFlag,
  loopPurpose,
  type LoopReviewJob,
  type LoopReviewOrder,
  type LoopReviewSuggestion,
  type LoopResumeAckInput,
  type LoopResume,
  type LoopResumeOrder,
  effectiveState,
  isRunning,
  messageStatus,
  loopJobEnd,
  loopJobStretches,
  validateLoopJob,
  type LoopJob,
  maskSecrets,
  LOOP_SUMMARY_LENGTH,
  mergeUsage,
  totalTokens,
  validateLoopComment,
  validateLoopEnd,
  validateLoopStatus,
  validateLoopReply,
  validateLoopRun,
  validateLoopSet,
  validateLoopUpdate,
  validateLoopCadenceAll,
  validateLoopSetAll,
  type LoopCadenceAllResponse,
  type LoopRunSettings,
  type LoopUpdateInput,
  effortTestNow,
  type LoopSetAllResponse,
  type LoopApproveAllResponse,
  type SuggestionTitle,
  type UntitledSuggestion,
  type Agent,
  type AgentEvent,
  type Loop,
  type LoopComment,
  type LoopCommentResponse,
  type LoopDay,
  type LoopRun,
  type LoopRunEnd,
  type LoopRunDetailResponse,
  type LoopRunResponse,
  type LoopView,
  type LoopsResponse,
  type ManagerUsage,
  type TokenUsage,
  type WorkResult,
  type WriteResponse,
  reportTitle,
  EARLIER_REVIEWS_RULE,
  SUGGESTION_DONE_ASK,
  earlierFromOutcomes,
  earlierReviewsSection,
  loopSuggestionEffect,
  withOutcomes,
  type LoopReviewSuggestion as OutcomeLoopSuggestion,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { TAGS_NOTE, endLive, refsIn } from './live';
import { pendingLoopDrafts, takeLoopDraft } from './loopDrafts';
import { handOverFeedback, loopAsksNote } from './feedback';
import { recountAfter } from './loopAfter';
import { themesDueNote } from './retros';
import { calendarNotes, holdInstructions, loopHold, machineHold } from './calendar';
import { withSettledJobs } from './locks';
import { idleStep, idleStopInstructions, runCommand, withIdleSettings } from './loopIdle';
import { withJev } from './jev';
import { cappedReason, reviewerRunsOn, subscriptionFor, withLimit } from './subscriptions';
import { HttpError, fail, ok, publicOrigin, query, readJson, type Ctx, type Handler } from '../http';
import { preview, queueMessage, whyNoMessages } from './messages';
import { caller, markTaskWorked, projectTasks, relatedNoteFor, taskId, withDependencies } from './tasks';

const MAX_LOOPS = 500;
const MAX_BODY = 64 * 1024;
/** A review's answer: many points, each with references, and perhaps whole instructions. */
const LOOP_REVIEW_MAX_BODY = 256 * 1024;

/** One loop per project (or agent, without one) and name, whatever their case. */
export function loopId(project: string | null, agentName: string, name: string): string {
  const owner = (project ?? `agent:${agentName}`).trim().toLowerCase();
  return createHash('sha256').update(`loop\n${owner}\n${name.trim().toLowerCase()}`).digest('hex').slice(0, 32);
}

/**
 * The loop of this project and name, and its id. Usually the id they make; a loop whose project was
 * renamed (Settings) keeps the id it had, so that what it ran stays its own.
 */
export async function loopNamed(ctx: Ctx, project: string | null, agentName: string, name: string): Promise<{ id: string; found: Loop | null }> {
  const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
  const id = loopId(project, agentName, name);
  const direct = await ctx.store.getLoop(id);
  if (direct && same(direct.project, project)) return { id, found: direct };
  const found = project ? ((await ctx.store.listLoops(MAX_LOOPS)).find((l) => same(l.project, project) && same(l.name, maskSecrets(name))) ?? null) : null;
  if (found) return { id: found.id, found };
  // Another project's loop has the id: it was this project's once.
  return { id: direct ? randomUUID().replace(/-/g, '') : id, found: null };
}

export function loopPage(origin: string, id: string): string {
  return `${origin}/loops?id=${encodeURIComponent(id)}`;
}

function loopEvent(agentId: string, activity: string, at: string, link: string | null, loop: string): AgentEvent {
  return { id: randomUUID(), agentId, type: 'loop', at, receivedAt: at, state: null, activity: activity.slice(0, LIMITS.activityLength), loop, link, details: null };
}

async function agentFor(ctx: Ctx, agentId: string): Promise<Agent> {
  const agent = await ctx.store.getAgent(agentId);
  if (!agent) throw new HttpError(404, `No agent with id ${agentId}: report it first (POST /api/v1/report), then send the loop`);
  return agent;
}

async function loopOr404(ctx: Ctx, id: string): Promise<Loop> {
  const loop = await ctx.store.getLoop(id);
  if (!loop) throw new HttpError(404, `No loop with id ${id}`);
  return settleWanted(loop);
}

/**
 * From before what the owner picks was the cadence in force: a cadence they asked for, waiting on
 * its agent to confirm it (wantedCadenceSeconds), is the one in force now; one its agent confirmed
 * and still runs at stays theirs.
 */
function settleWanted(loop: Loop): Loop {
  const wanted = loop.wantedCadenceSeconds;
  const c = loop.cadenceChange;
  if (wanted) return { ...loop, cadenceSeconds: wanted, cadenceBy: c?.by === 'auto' ? 'auto' : 'owner', wantedCadenceSeconds: null };
  if (!loop.cadenceBy && c && c.seconds === loop.cadenceSeconds) return { ...loop, cadenceBy: c.by === 'auto' ? 'auto' : 'owner' };
  return loop;
}

/** The owner's cadence (or auto's) is the one in force: an agent's --every doesn't change it. */
const cadenceHeld = (loop: Loop) => loop.cadenceBy === 'owner' || loop.cadenceBy === 'auto';

/** Who set the cadence, for the agent: "the person set it" (on the Loops tab, or by asking an agent). */
function cadenceSetText(loop: Loop): string {
  return loop.cadenceBy === 'auto' ? 'the Loops tab set it to follow how long its runs take (auto)' : 'the person set it';
}

/** The loop with new instructions, counted as a new revision when they differ. */
export function withInstructions(loop: Loop, text: string, by: 'agent' | 'owner', at: string): Loop {
  const instructions = maskSecrets(text) || null;
  if (instructions === loop.instructions) return loop;
  // The version being replaced goes into the history, so no edit loses what was there.
  const history = loop.instructionsRev > 0
    ? [{ rev: loop.instructionsRev, text: loop.instructions, at: loop.instructionsAt, by: loop.instructionsBy }, ...(loop.instructionsHistory ?? [])].slice(0, LIMITS.loopInstructionsKept)
    : (loop.instructionsHistory ?? []);
  return { ...loop, instructions, instructionsRev: loop.instructionsRev + 1, instructionsAt: at, instructionsBy: by, instructionsHistory: history };
}

/** The cycle of a loop that gave no cadence. */
const DEFAULT_CYCLE_SECONDS = 1800;

const EMPTY_DAY: LoopDay = { runs: 0, idleRuns: 0, runSeconds: 0, statusSeconds: {}, statusCounts: {} };

/** Adds to the loop's totals for the day `at` falls on (UTC), keeping the latest days. */
export function countDay(loop: Loop, at: string, add: (day: LoopDay) => LoopDay): Loop {
  const key = at.slice(0, 10);
  const days = { ...loop.days, [key]: add(loop.days?.[key] ?? EMPTY_DAY) };
  const kept = Object.keys(days).sort().slice(-LIMITS.loopDaysKept);
  return { ...loop, days: Object.fromEntries(kept.map((k) => [k, days[k]!])) };
}

const secondsBetween = (from: string, to: string) => Math.min(LOOP_STATUS_MAX_SECONDS, Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000)));

/** Closes the run that's open, if one is. */
function closeRun(loop: Loop, at: string, note?: string, idle?: boolean, byTurn = false): Loop {
  const [latest, ...rest] = loop.runs;
  if (!latest) return loop;
  const wasIdle = latest.idle;
  const run: LoopRun = { ...latest, endedAt: latest.endedAt ?? at, note: note !== undefined ? maskSecrets(note) : latest.note, idle: idle ?? latest.idle };
  // The agent saying it's done settles it; a request that ended leaves the run open to its next request.
  const endedByTurn = latest.endedAt ? Boolean(latest.endedByTurn) && byTurn : byTurn;
  if (endedByTurn) run.endedByTurn = true;
  else delete run.endedByTurn;
  const becameIdle = (run.idle && !wasIdle ? 1 : 0) - (!run.idle && wasIdle ? 1 : 0);
  const ran = latest.endedAt ? 0 : secondsBetween(latest.resumedAt ?? latest.startedAt, at);
  // An idle run that named nothing spent its time checking for work: that's Orient, its default.
  // (A run with work that names nothing keeps its time unnamed: that was mostly work, not startup.)
  const checked = run.idle && !latest.endedAt && loop.status?.auto && !Object.keys(latest.statusSeconds ?? {}).length;
  const status = checked ? { name: loop.status!.name, since: loop.status!.since } : loop.status;
  // What it said it was doing ends with the run. Named after the run ended, it's a helper's still at
  // work: that ends now, not back when the run did.
  const later = latest.endedAt && status && status.since >= latest.endedAt;
  const next = settleStatus({ ...loop, status, runs: [run, ...rest], idleCount: loop.idleCount + becameIdle }, later ? at : (latest.endedAt ?? at));
  const counted = ran || becameIdle ? countDay(next, run.endedAt!, (d) => ({ ...d, runSeconds: d.runSeconds + ran, idleRuns: Math.max(0, d.idleRuns + becameIdle) })) : next;
  // A run with work puts a slowed loop back to its cadence.
  const slow = counted.idleSlow;
  const { over: _over, ...slowed } = slow ?? { seconds: 0, runs: 0, at };
  const paced = slow ? { ...counted, idleSlow: run.idle ? slowed : { ...slowed, over: true as const } } : counted;
  return countJobs(paced, at);
}

/** A day with `seconds` more in a status; past LIMITS.loopStatusesPerDay of them, the rest count as Other. */
function addDayStatus(d: LoopDay, status: string, seconds: number, times: number): LoopDay {
  const name = status in d.statusSeconds || Object.keys(d.statusSeconds).length < LIMITS.loopStatusesPerDay ? status : LOOP_STATUS_OTHER;
  return {
    ...d,
    statusSeconds: { ...d.statusSeconds, [name]: Math.max(0, (d.statusSeconds[name] ?? 0) + seconds) },
    statusCounts: { ...d.statusCounts, [name]: (d.statusCounts[name] ?? 0) + times },
  };
}

/** The parts of [from, to] that none of `cuts` covers. */
function without([from, to]: readonly [number, number], cuts: (readonly [number, number])[]): [number, number][] {
  let pieces: [number, number][] = [[from, to]];
  for (const [cf, ct] of cuts) {
    pieces = pieces.flatMap(([f, t]): [number, number][] => (ct <= f || cf >= t ? [[f, t]] : [...(cf > f ? [[f, cf] as [number, number]] : []), ...(ct < t ? [[ct, t] as [number, number]] : [])]));
  }
  return pieces;
}

/**
 * Counts the time of each ended run's jobs outside the agent's own into the days, once all of that
 * run's jobs are over. A run carried on and given more jobs adds only what's new.
 */
function countJobs(loop: Loop, at: string): Loop {
  const jobs = loop.jobs ?? [];
  if (jobs.length === 0) return loop;
  const now = Date.parse(at);
  const added: Record<string, number> = {};
  const runs = loop.runs.map((run) => {
    if (!run.endedAt) return run;
    const mine = jobs.filter((j) => j.runId === run.id);
    if (mine.length === 0 || mine.some((j) => loopJobEnd(j, now) === null)) return run;
    const totals: Record<string, number> = {};
    for (const s of loopJobStretches(run, mine, now)) totals[s.name] = (totals[s.name] ?? 0) + secondsBetween(s.from, s.to);
    const before = run.jobSeconds ?? {};
    let changed = false;
    for (const name of new Set([...Object.keys(totals), ...Object.keys(before)])) {
      const delta = (totals[name] ?? 0) - (before[name] ?? 0);
      if (delta !== 0) {
        added[name] = (added[name] ?? 0) + delta;
        changed = true;
      }
    }
    return changed ? { ...run, jobSeconds: totals } : run;
  });
  if (Object.keys(added).length === 0) return loop;
  return countDay({ ...loop, runs }, at, (d) => {
    let day = d;
    for (const [name, seconds] of Object.entries(added)) day = addDayStatus(day, name, seconds, seconds > 0 ? 1 : 0);
    const total = Object.values(added).reduce((a, b) => a + b, 0);
    return { ...day, runSeconds: Math.max(0, day.runSeconds + total) };
  });
}

/**
 * A loop on auto sets the cadence its runs take, when that's far enough from the one in force (a
 * quarter off, and at least a minute) to be worth the agent rescheduling.
 */
function followRuns(loop: Loop, at: string): Loop {
  if (!loop.autoCadence) return loop;
  const fit = autoCadenceSeconds(loop.runs);
  if (fit === null) return loop;
  const now = loop.cadenceSeconds;
  const close = now !== null && Math.abs(fit - now) < Math.max(60, now * 0.25);
  return close ? { ...loop, cadenceBy: 'auto' } : setCadence(loop, fit, 'auto', at);
}

const lastCadenceStep = (c: CadenceChange) => c.steps[c.steps.length - 1]!.step;

function withCadenceStep(loop: Loop, step: CadenceStep): Loop {
  const c = loop.cadenceChange!;
  return { ...loop, cadenceChange: { ...c, steps: [...c.steps, step].slice(-LIMITS.loopCadenceStepsKept) } };
}

/**
 * The owner (or auto) sets the cadence: it's the one in force at once, and a change starts its
 * steps for the agent to follow. Set back before the agent saw the change, the change is dropped.
 */
function setCadence(loop: Loop, seconds: number, by: 'owner' | 'auto', at: string): Loop {
  const set: Loop = { ...loop, cadenceSeconds: seconds, cadenceBy: by, wantedCadenceSeconds: null };
  if (seconds === loop.cadenceSeconds) return set;
  const c = loop.cadenceChange;
  if (c && c.seconds === loop.cadenceSeconds && lastCadenceStep(c) === 'asked' && c.fromSeconds === seconds) return { ...set, cadenceChange: null };
  return { ...set, cadenceChange: { seconds, fromSeconds: loop.cadenceSeconds, by, steps: [{ step: 'asked', at }] } };
}

/**
 * The agent says the cadence it runs at: the change asked for is rescheduled when that's the one.
 * After a late run only `loop set` counts (`afterLate`): a run repeats its --every each time, fixed or not.
 */
function confirmCadence(loop: Loop, at: string, afterLate = false): Loop {
  const c = loop.cadenceChange;
  if (!c || loop.cadenceSeconds !== c.seconds) return loop;
  const last = lastCadenceStep(c);
  return last === 'asked' || last === 'seen' || (afterLate && last === 'late') ? withCadenceStep(loop, { step: 'rescheduled', at }) : loop;
}

const gapText = (seconds: number) => (seconds < 120 ? `${seconds}s` : seconds < 7200 ? `${Math.round(seconds / 60)}m` : `${Math.round(seconds / 360) / 10}h`);

/**
 * A new run after the agent was told of a cadence change (it saw it at a run, or confirmed it): on
 * time when it came within the cadence (from the end of the run before, or the telling if later),
 * late otherwise. Late is checked again each run, and counted, until a run comes on time.
 */
function checkCadence(loop: Loop, prev: LoopRun | undefined, startedAt: string): { loop: Loop; late?: { seconds: number; gapSeconds: number; runs: number } } {
  const c = loop.cadenceChange;
  // A change since taken over by another cadence isn't the one to keep.
  if (!c || !prev || c.seconds !== loop.cadenceSeconds) return { loop };
  const lastStep = c.steps[c.steps.length - 1]!;
  if (lastStep.step === 'asked' || lastStep.step === 'onTime') return { loop };
  const told = [...c.steps].reverse().find((s) => s.step === 'rescheduled' || s.step === 'seen');
  if (!told) return { loop };
  const prevEnd = prev.endedAt ?? prev.startedAt;
  const from = prevEnd > told.at ? prevEnd : told.at;
  if (startedAt <= from) return { loop };
  const gap = Math.round((Date.parse(startedAt) - Date.parse(from)) / 1000);
  const note = `The next run came ${gapText(gap)} after`;
  // A paused loop's runs still come on its schedule, so one on time shows it took. A late one isn't
  // held against it: its agent may have stopped its schedule while there was nothing to do.
  if (gap <= cadenceAllowedGapSeconds(c.seconds)) return { loop: withCadenceStep(loop, { step: 'onTime', at: startedAt, note }) };
  if (loop.paused || loop.resumeWait || loop.idleSlow) return { loop };
  const runs = lastStep.step === 'late' ? (lastStep.runs ?? 1) + 1 : 1;
  const late = { seconds: c.seconds, gapSeconds: gap, runs };
  const step: CadenceStep = { step: 'late', at: startedAt, runs, note: `${note}, not ${gapText(c.seconds)}: its schedule didn't change${runs > 1 ? ` (${runs} runs in a row)` : ''}` };
  // Late again: the one step says so, with the latest gap.
  if (lastStep.step === 'late') return { loop: { ...loop, cadenceChange: { ...c, steps: [...c.steps.slice(0, -1), step] } }, late };
  return { loop: withCadenceStep(loop, step), late };
}

/**
 * When a run that never ended stopped: its agent's last report before the request it's in now
 * began (`cutoff`), or `at` when there's nothing to go on or the agent never stopped working. A
 * run left open by a session that died then doesn't count the hours until the next run as its own.
 */
async function lastActive(ctx: Ctx, loop: Loop, run: LoopRun, cutoff: string | null, at: string): Promise<string> {
  const from = run.resumedAt ?? run.startedAt;
  const to = cutoff && cutoff < at ? cutoff : at;
  if (to <= from) return at;
  const events = await ctx.store.listEvents(run.agentId, 50, { from, to }); // newest first
  // The agent's own reports: not what the manager logged for it, such as the run starting.
  const last = events.find((e) => e.at < to && e.type !== 'loop');
  if (!last) return at;
  // Never before what the run already said it was doing.
  let end = last.at;
  for (const s of run.segments ?? []) if (s.to > end) end = s.to;
  if (loop.status && loop.status.since > end) end = loop.status.since;
  return end < at ? end : at;
}

/** A session with no sign of life from its PC this long is taken for dead: its open run is closed. */
const DEAD_AFTER_MS = 30 * 60_000;
/** How often the heartbeats look for runs left open by sessions that died. */
const DEAD_SWEEP_MS = 5 * 60_000;
let lastDeadSweep = -Infinity;

/**
 * Closes the runs that sessions left open when they died, at each one's last report: those of the
 * sessions a heartbeat just found gone (`gone`, as they were before it), and now and then those of
 * sessions whose PC has been silent for half an hour. A session that's still alive keeps its run,
 * however quiet: its helper or a long command is at work.
 */
export async function closeDeadRuns(ctx: Ctx, gone: readonly Agent[]): Promise<void> {
  const now = ctx.now().getTime();
  if (!gone.length && now - lastDeadSweep < DEAD_SWEEP_MS && now >= lastDeadSweep) return;
  lastDeadSweep = now;
  const at = new Date(now).toISOString();
  const before = new Map(gone.map((a) => [a.id, a]));
  for (const { id, runs } of await ctx.store.listLoops(500)) {
    const run = runs[0];
    if (!run || run.endedAt) continue;
    const agent = before.get(run.agentId) ?? (await ctx.store.getAgent(run.agentId));
    if (!agent) continue;
    const silent = effectiveState(agent, now) === 'lost' && now - Date.parse(agent.lastSeen) > DEAD_AFTER_MS;
    if (!before.has(agent.id) && !silent) continue;
    // A fresh copy: a report may have closed it meanwhile.
    const loop = await ctx.store.getLoop(id);
    const open = loop?.runs[0];
    if (!loop || !open || open.id !== run.id || open.endedAt) continue;
    const children = await ctx.store.listChildren(agent.id);
    const signs = [open.resumedAt ?? open.startedAt, agent.lastReportAt, ...children.map((c) => (c.state === 'stopped' ? '' : c.lastReportAt)), loop.status && !loop.status.auto ? loop.status.since : '', ...(open.segments ?? []).map((s) => s.to)];
    const last = signs.reduce((a, b) => (b > a ? b : a));
    // As a request's end closes it: a session that turns out alive carries the run on.
    await ctx.store.putLoop({ ...closeRun(loop, last < at ? last : at, undefined, undefined, true), updatedAt: at });
  }
}

/** The loop with the status a helper named after its run ended closed at `at`, now that the last helper is done. */
export function endHelperStatus(loop: Loop, at: string): Loop {
  return loop.runs[0]?.endedAt && loop.status && !loop.status.auto ? settleStatus(loop, at) : loop;
}

/** Reports looked through for the end of a lost run's request. */
const REQUEST_END_EVENTS = 500;
/** A request's end counts only this long after the run (re)started in it: the PC's clock and the manager's can differ. */
const REQUEST_END_SLACK_MS = 10_000;

/**
 * When the request an open run was (re)started in ended, if it did before `until`: its agent's first
 * request end, or going idle, since. A session that knows its run ends it then, so a run still open
 * after that was lost by its session. Null when its request never ended.
 */
async function requestEnded(ctx: Ctx, run: LoopRun, until: string): Promise<string | null> {
  const from = new Date(Date.parse(run.resumedAt ?? run.startedAt) + REQUEST_END_SLACK_MS).toISOString();
  if (until <= from) return null;
  const events = await ctx.store.listEvents(run.agentId, REQUEST_END_EVENTS, { from, to: until }); // newest first
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === 'turn' || e.state === 'idle' || e.state === 'stopped') return e.at;
  }
  return null;
}

/** The open run marked as lost at `at`: the status it was in ends there, and the rest of it stays unnamed. */
function loseRun(loop: Loop, at: string): Loop {
  const since = loop.status && !loop.status.auto ? loop.status.since : null;
  const settled = settleStatus(loop, since && since > at ? since : at);
  const [run, ...rest] = settled.runs;
  return run ? { ...settled, runs: [{ ...run, lostAt: at }, ...rest] } : settled;
}

const utcTime = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/** What a run that started while the agent's last one was still open is told about it. */
function unendedRunWarning(open: LoopRun, lostAt: string | null): string {
  const started = utcTime(open.resumedAt ?? open.startedAt);
  const lost = lostAt
    ? ` Its request ended at ${utcTime(lostAt)}, but this session never reported against it after that, so its tokens, finished work and statuses since aren't on the Loops tab: the session hadn't noted the run, which happens when \`loop run\`'s output is cut short (piped into Select-Object -First or head).`
    : '';
  return `The run before this one (from ${started}) never ended.${lost} Start each request of the loop's work with \`loop run\` and read all it prints, name a status as each kind of work starts, and end the run with a line of its own in your final message: \`Run: <what it did>\` (or \`Idle: <why>\`).`;
}

/** Ends the status the loop is in, counting the time it spent in it. */
function settleStatus(loop: Loop, at: string): Loop {
  const status = loop.status;
  if (!status) return loop;
  // The default isn't something the run said: its time stays unnamed, for the next status it names
  // (or loop end --status) to take. Counted as Orient it read as startup, when it was mostly work.
  if (status.auto) return { ...loop, status: null };
  const spent = secondsBetween(status.since, at);
  // The run it was said in keeps its own share, for the ring and the run history.
  const [run, ...rest] = loop.runs;
  let runs = loop.runs;
  if (run) {
    const own = run.statusSeconds ?? {};
    const name = status.name in own || Object.keys(own).length < LIMITS.loopStatusesPerDay ? status.name : LOOP_STATUS_OTHER;
    const segments = run.segments ?? [];
    runs = [
      {
        ...run,
        statusSeconds: { ...own, [name]: (own[name] ?? 0) + spent },
        segments: segments.length < LIMITS.loopSegmentsKept ? [...segments, { name, from: status.since, to: at, ...(status.lock ? { lock: status.lock } : {}) }] : segments,
      },
      ...rest,
    ];
  }
  return countDay({ ...loop, runs, status: null }, at, (d) => {
    // A day takes so many statuses; past that, the rest count together.
    const name = status.name in d.statusSeconds || Object.keys(d.statusSeconds).length < LIMITS.loopStatusesPerDay ? status.name : LOOP_STATUS_OTHER;
    return {
      ...d,
      statusSeconds: { ...d.statusSeconds, [name]: (d.statusSeconds[name] ?? 0) + spent },
      statusCounts: { ...d.statusCounts, [name]: (d.statusCounts[name] ?? 0) + 1 },
    };
  });
}

async function view(ctx: Ctx, stored: Loop[]): Promise<LoopView[]> {
  const now = ctx.now().getTime();
  // A job whose end its loop's copy lost shows ended, as the history has it.
  const loops = await withSettledJobs(ctx, stored);
  const ids = [...new Set(loops.map((l) => l.agentId))];
  const agents = new Map((await Promise.all(ids.map((id) => ctx.store.getAgent(id)))).map((a, i) => [ids[i]!, a]));
  return loops.map((l) => {
    const agent = agents.get(l.agentId);
    // A review's body stays out of the list every tab polls: GET /loops/reviews has it.
    // It keeps how many of its suggestions still wait on a decision, for the Review button's count.
    const reviews = l.reviews?.map((r) => ({ ...r, facts: '', answer: null, undecided: r.answer?.suggestions.filter((s) => !s.state).length ?? 0 }));
    // A comment one of a review's suggestions asked for names that review, so they fold together (older
    // ones are found through the suggestion).
    const asked = new Map<string, string>();
    for (const r of l.reviews ?? []) for (const s of r.answer?.suggestions ?? []) if (s.commentId) asked.set(s.commentId, r.id);
    const comments = asked.size ? l.comments.map((c) => (c.review || !asked.has(c.id) ? c : { ...c, review: asked.get(c.id)! })) : l.comments;
    // When its agent last went idle and began a request: they tell a run still going from one its session lost (lostLoopRun).
    const timing = agent ? { agentIdleAt: agent.idleAt ?? null, agentTurnStartedAt: agent.turn?.startedAt ?? null } : {};
    const state = agent ? effectiveState(agent, now) : null;
    // Stopped on the person: what on, so the card can say it (and answer it, with approvals on).
    const waiting = agent && state === 'waiting' ? { agentWaitingOn: agent.activity, ...(agent.permissions?.length ? { agentPermissions: agent.permissions } : {}) } : {};
    return { ...l, comments, ...(reviews ? { reviews } : {}), agentState: state, ...timing, ...waiting };
  });
}

/** POST /api/v1/loops/run: a run starts. Makes the loop the first time, and answers with what the agent should know. */
export const startLoopRun: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const result = validateLoopRun(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const agent = await agentFor(ctx, input.agentId);
  const project = input.project ?? agent.project ?? null;
  const { id, found } = await loopNamed(ctx, project, agent.name, input.name);
  // A job end the loop's copy lost is put back here, so the stored loop heals at its next run.
  const existing = found ? (await withSettledJobs(ctx, [found]))[0]! : null;
  const at = ctx.now().toISOString();

  let loop: Loop = existing ? settleWanted(existing) : {
    id,
    name: maskSecrets(input.name),
    project,
    agentId: agent.id,
    agentName: agent.name,
    kind: agent.kind,
    machine: agent.machine,
    keyName: key.name,
    instructions: null,
    instructionsRev: 0,
    instructionsAt: null,
    instructionsBy: null,
    instructionsSeenRev: 0,
    cadenceSeconds: null,
    wantedCadenceSeconds: null,
    paused: false,
    runs: [],
    runCount: 0,
    idleCount: 0,
    lastRunAt: null,
    usageTotals: [],
    results: [],
    resultCount: 0,
    comments: [],
    // Nothing to recount: what its runs use after their requests is counted from the start.
    afterCountedAt: at,
    subCountedAt: at,
    createdAt: at,
    updatedAt: at,
  };
  // A loop made on the Loops tab: its first run takes the instructions written there.
  if (!existing) {
    const draft = await takeLoopDraft(ctx, project, input.name, id, at);
    if (draft) {
      // Written on the Loops tab they're the owner's; an agent the person asked for the loop wrote its own.
      const goal = draft.goal ? maskSecrets(draft.goal.slice(0, LOOP_SUMMARY_LENGTH)) : null;
      // An agent's goal is its proposed tagline, until the person keeps it.
      const tagline = draft.byAgent ? { proposedSummary: goal ?? loop.proposedSummary ?? null } : { summary: goal ?? loop.summary ?? null };
      loop = { ...withInstructions(loop, draft.instructions, draft.byAgent ? 'agent' : 'owner', at), ...tagline, runSettings: draft.runSettings ?? loop.runSettings ?? null, ...(draft.runSettings ? { runSettingsAt: at, runSettingsAppliedAt: draft.start ? at : null } : {}) };
      // The owner picked how often it runs when they made it; an agent's pick its runs can change.
      loop = { ...loop, cadenceSeconds: draft.cadenceSeconds, cadenceBy: draft.byAgent ? 'agent' : 'owner' };
      // Made as the project's lead: it takes over from the one before.
      if (draft.lead) loop = await withLead(ctx, loop, true, at);
      // Started by a PC: on the plan its order named, so failover knows where it is.
      if (draft.start?.subscription) loop = { ...loop, subscriptionNow: { id: draft.start.subscription, at, auto: false } };
    }
  }
  // The agent's instructions are kept only until there are some: after that the manager's are the ones in force.
  if (input.instructions && !loop.instructions) loop = withInstructions(loop, input.instructions, 'agent', at);
  const warnings = [...result.warnings];
  // Its --every is the loop's cadence, unless the owner (or auto) set one: that stays. Its --every
  // comes from the prompt or skill that starts each run, so it's told to change it there.
  // A slowed loop's longer wait isn't its cadence, whatever its --every says.
  const said = loop.idleSlow && input.cadenceSeconds === loop.idleSlow.seconds ? undefined : input.cadenceSeconds;
  const overruled = said !== undefined && cadenceHeld(loop) && loop.cadenceSeconds !== null && said !== loop.cadenceSeconds;
  if (overruled) {
    const every = cadenceFlag(loop.cadenceSeconds!);
    warnings.push(
      `This run says --every ${cadenceFlag(said)}, but the loop's cadence is every ${formatCadence(loop.cadenceSeconds!)}: ${cadenceSetText(loop)}, so --every ${cadenceFlag(said)} is ignored. ` +
        `Schedule the next run ${formatCadence(loop.cadenceSeconds!)} after this one, and change --every to ${every} (or drop it) in the prompt, skill or schedule that starts each run.`,
    );
  }
  // A cadence change is handed over with this run's answer.
  if (loop.cadenceChange && loop.cadenceChange.seconds === loop.cadenceSeconds && lastCadenceStep(loop.cadenceChange) === 'asked') {
    loop = withCadenceStep(loop, { step: 'seen', at, ...(overruled ? { note: `Its run still said --every ${cadenceFlag(said)}` } : {}) });
  }
  if (said !== undefined && !overruled) {
    loop = { ...loop, cadenceSeconds: said, cadenceBy: cadenceHeld(loop) ? loop.cadenceBy : 'agent' };
    loop = confirmCadence(loop, at);
  }
  let cadenceLate: LoopRunResponse['cadenceLate'];
  // Within this much of a run's start, its agent coming back is the same run, and its turn started
  // in it: by the cadence it runs at, as this run says it.
  const cycleMs = (said ?? loop.cadenceSeconds ?? DEFAULT_CYCLE_SECONDS) * 1000 * 0.8;
  const last = loop.runs[0];
  const carried =
    last && last.agentId === agent.id && !last.idle && (!last.endedAt || last.endedByTurn) && Date.parse(at) - Date.parse(last.startedAt) < cycleMs;
  let run: LoopRun;
  let runs: LoopRun[];
  if (carried) {
    // The agent ended its request to wait for a job and came back: the same run carries on, the wait counted.
    run = { ...loop.runs[0]!, endedAt: null };
    delete run.endedByTurn;
    if (last.endedAt) {
      // Its time away is Waiting, except where its jobs were queued or running: those show as themselves.
      const away = { from: last.endedAt, to: at };
      run = { ...run, resumedAt: at, away: [...(run.away ?? []), away] };
      const jobs = loopJobStretches(run, loop.jobs, Date.parse(at)).map((s) => [Date.parse(s.from), Date.parse(s.to)] as const);
      // A helper agent the session started works on while the session's turn is over, and names
      // statuses from inside it: that time is its own, not Waiting.
      const named = [
        ...(run.segments ?? []).filter((s) => s.to > away.from).map((s) => [Date.parse(s.from), Date.parse(s.to)] as const),
        ...(loop.status && !loop.status.auto ? [[Date.parse(loop.status.since), Date.parse(at)] as const] : []),
      ];
      const pieces = without([Date.parse(away.from), Date.parse(away.to)], [...jobs, ...named]).filter(([f, t]) => t - f >= 1000);
      const own = run.statusSeconds ?? {};
      const spent = pieces.reduce((sum, [f, t]) => sum + Math.round((t - f) / 1000), 0);
      const segments = [...(run.segments ?? []), ...pieces.map(([f, t]) => ({ name: LOOP_STATUS_WAITING, from: new Date(f).toISOString(), to: new Date(t).toISOString() }))];
      if (spent > 0) {
        run = { ...run, statusSeconds: { ...own, [LOOP_STATUS_WAITING]: (own[LOOP_STATUS_WAITING] ?? 0) + spent }, segments: segments.slice(0, LIMITS.loopSegmentsKept) };
      }
      loop = { ...loop, runs: [run, ...loop.runs.slice(1)] };
      if (spent > 0) loop = countDay(loop, at, (d) => ({ ...addDayStatus(d, LOOP_STATUS_WAITING, spent, 1), runSeconds: d.runSeconds + spent }));
    } else {
      loop = { ...loop, runs: [run, ...loop.runs.slice(1)] };
    }
    runs = loop.runs;
  } else {
    // A run that never said it ended is over: at its agent's last report before this request.
    const open = last && !last.endedAt ? last : null;
    if (open) {
      const cutoff =
        open.agentId !== agent.id ? null : agent.turn?.outcome === 'running' ? agent.turn.startedAt : await workStart(ctx, agent.id, at, cycleMs, open.resumedAt ?? open.startedAt);
      const ended = await lastActive(ctx, loop, open, cutoff, at);
      // Its request ended without it: its session had lost the run, so the status it named ends there.
      const lostAt = await requestEnded(ctx, open, ended);
      if (lostAt) loop = loseRun(loop, lostAt);
      loop = closeRun(loop, ended);
      if (open.agentId === agent.id) warnings.push(unendedRunWarning(open, lostAt));
    } else loop = closeRun(loop, at);
    loop = countDay(loop, at, (d) => ({ ...d, runs: d.runs + 1 }));
    // The work started with the request: count from there when it began after the last run. A
    // request that came without a start (a scheduled wake-up) starts at the agent's first report
    // since it was last idle.
    const prevEnd = loop.runs[0]?.endedAt ?? '';
    const turn = agent.turn?.outcome === 'running' ? agent.turn.startedAt : await workStart(ctx, agent.id, at, cycleMs, prevEnd);
    const startedAt = turn && turn < at && Date.parse(at) - Date.parse(turn) < cycleMs ? (turn > prevEnd ? turn : prevEnd < at ? prevEnd : at) : at;
    run = { id: randomUUID(), agentId: agent.id, startedAt, endedAt: null, note: null, idle: false, usage: [], results: 0 };
    const checked = checkCadence(loop, loop.runs[0], startedAt);
    loop = checked.loop;
    cadenceLate = checked.late;
    runs = [run, ...loop.runs].slice(0, LIMITS.loopRunsKept);
  }
  // The task its session is on (its story's key), for its queue: worked now, so not stale. Only a
  // story named during this run counts: a session's story stays until it names another.
  const onTask = loop.project && runs[0] ? runTaskOf(agent, runs[0]) : null;
  if (onTask && runs[0] && runs[0].task !== onTask) runs = [{ ...runs[0], task: onTask }, ...runs.slice(1)];
  if (onTask && !input.test) await markTaskWorked(ctx, loop.project!, onTask, at);
  // The status it starts in; a run carried on goes back to the one it was in unless it names another.
  loop = { ...loop, runs };
  const startStatus = input.status ? maskSecrets(input.status) : null;
  const resumeIn = carried && !startStatus && !loop.status ? lastNamed(run) : null;
  if (startStatus && !(loop.status?.name === startStatus && !loop.status.auto)) loop = enterStatus(settleStatus(loop, at), startStatus, at);
  else if (resumeIn) loop = { ...loop, status: { name: resumeIn, since: run.resumedAt ?? at } };
  runs = loop.runs;
  // Named none, it starts in the default, which the first status it names replaces.
  const status = loop.status ?? { name: LOOP_STATUS_DEFAULT, since: run.resumedAt ?? run.startedAt, auto: true };
  const waiting = loop.comments.filter((c) => !c.deliveredAt);
  // Reviews not handed over yet, oldest first: this run hands them over.
  const handOver = (r: LoopReview) => r.reviewer === 'loop' && !r.deliveredAt && !r.answer && !r.failed;
  const reviewsWaiting = (loop.reviews ?? []).filter(handOver).reverse();
  if (reviewsWaiting.length) loop = { ...loop, reviews: (loop.reviews ?? []).map((r) => (handOver(r) ? { ...r, deliveredAt: at } : r)) };
  const instructionsChanged = loop.instructionsRev !== loop.instructionsSeenRev && existing !== null;
  loop = {
    ...loop,
    agentId: agent.id,
    agentName: agent.name,
    kind: agent.kind,
    machine: agent.machine,
    keyName: key.name,
    runs,
    runCount: loop.runCount + (carried ? 0 : 1),
    lastRunAt: at,
    instructionsSeenRev: loop.instructionsRev,
    // Running again is what resuming was for; a restart still waiting for a quiet moment stays.
    resume: loop.resume?.restart && loop.resume.status === null ? loop.resume : null,
    // It runs again: whatever limit stopped it is over (a run stopped at one is marked again below).
    limited: null,
    comments: loop.comments.map((c) => (c.deliveredAt ? c : { ...c, deliveredAt: at })),
    status,
    updatedAt: at,
  };
  if (!input.test) {
    // Feedback its earlier sessions couldn't take comes to this one, printed in the run's output.
    const handed = await handOverFeedback(ctx, loop, existing, agent, key.name, ctx.now());
    loop = handed.loop;
    warnings.push(...handed.lines);
    // Its questions still waiting on the person: it carries on without them.
    warnings.push(...(await loopAsksNote(ctx, loop, key.name, ctx.now())));
  }
  if (loop.lead && loop.project) warnings.push(leadNote(loop.project));
  // The loops' retros are in: the lead writes the team's themes. Best effort.
  const themes = await themesDueNote(ctx, loop).catch(() => null);
  if (themes) warnings.push(themes);
  const endNote = loop.paused ? null : loopEndNote(loop, run.id);
  if (endNote) warnings.push(endNote);
  const urgent = await urgentFor(ctx, loop);
  if (urgent) warnings.push(urgent.note);
  // Its queue (a lead: the others'), with the tasks done since its last run taken out.
  const queue = await queueFor(ctx, loop);
  loop = queue.loop;
  if (queue.note) warnings.push(queue.note);
  // Events on or coming for its PC (calendar.ts): first, since a hold overrides the rest.
  warnings.unshift(...(await calendarNotes(ctx, loop, agent)));
  const loopUrl = loopPage(publicOrigin(req, ctx.env), id);
  // Held for a shutdown: the run is given only the hold, nothing to work on (a loop given its queue too kept working through one).
  // What it would have been handed (comments, reviews) waits for the first run after.
  const hold = input.test ? null : await loopHold(ctx, loop, agent);
  if (hold) {
    loop = { ...loop, comments: found?.comments ?? loop.comments, reviews: found?.reviews ?? loop.reviews };
    await ctx.store.putLoop(loop);
    await ctx.store.addEvents([loopEvent(agent.id, `Held its run of the loop ${loop.name} for ${hold.title}`, at, loopUrl, id)]);
    const held: LoopRunResponse = {
      ok: true,
      test: false,
      stored: { ...loop, instructions: holdInstructions(hold), comments: [], queue: [] },
      runId: run.id,
      loopUrl,
      instructionsChanged: false,
      comments: [],
      warnings: warnings.filter((w) => w.startsWith('HOLD')),
    };
    return ok(held, existing ? 200 : 201);
  }
  // Its plan is at its cap and there's no other to move it to: an error, and the run does nothing,
  // rather than carry on past the owner's cap. The manager resumes it once a plan has room (reviveLoops).
  const capped = input.test ? null : await cappedReason(ctx, loop);
  if (capped) {
    loop = withLimit({ ...loop, limited: found?.limited ?? null, comments: found?.comments ?? loop.comments, reviews: found?.reviews ?? loop.reviews }, at);
    await ctx.store.putLoop(loop);
    await ctx.store.addEvents([loopEvent(agent.id, `Stopped the loop ${loop.name}: ${capped}`, at, loopUrl, id)]);
    const stopped: LoopRunResponse = {
      ok: true,
      test: false,
      stored: { ...loop, instructions: cappedInstructions(capped), comments: [], queue: [] },
      runId: run.id,
      loopUrl,
      instructionsChanged: false,
      comments: [],
      capped,
      warnings: [`CAPPED: ${capped}`],
    };
    return ok(stopped, existing ? 200 : 201);
  }
  // Started again by the person, or asked to: the idle runs before don't count.
  const by = existing?.resume?.by;
  if (input.wake || existing?.limited || (by && by !== 'manager' && by !== 'its agent')) loop = { ...loop, idleFrom: run.startedAt };
  // After idle runs in a row it waits longer, then stops. Best effort: a run never fails over it.
  if (!input.test && !loop.paused) {
    const given = Boolean(input.wake || waiting.length || reviewsWaiting.length || found?.feedbackWaiting?.length);
    const step = await idleStep(ctx, loop, agent, given).catch(() => null);
    if (step?.stopped) {
      loop = step.loop;
      await ctx.store.putLoop(loop);
      await ctx.store.addEvents([loopEvent(agent.id, `Stopped the loop ${loop.name}: ${loop.idleStop!.runs} runs in a row with nothing to do`, at, loopUrl, id)]);
      const rest: LoopRunResponse = {
        ok: true,
        test: false,
        stored: { ...loop, instructions: idleStopInstructions(loop), comments: [], queue: [] },
        runId: run.id,
        loopUrl,
        instructionsChanged: false,
        comments: [],
        resumeMessage: true,
        idleStopped: true,
        warnings: [`STOPPED: ${loop.idleStop!.runs} runs in a row had nothing to do. Cancel this loop's schedule: a message starts it again when there's work.`],
      };
      return ok(rest, 200);
    }
    if (step) {
      loop = step.loop;
      warnings.unshift(...step.notes);
    }
  }
  // Paused, it needs no schedule when a message can start it again.
  const resumeMessage = loop.paused && !(await messageRefusal(ctx, agent));
  loop = { ...loop, idleStop: null, resumeWait: resumeMessage ? { since: at } : null };
  const body: LoopRunResponse = {
    ok: true,
    test: Boolean(input.test),
    stored: loop,
    runId: run.id,
    loopUrl,
    instructionsChanged,
    comments: waiting,
    ...(cadenceLate ? { cadenceLate } : {}),
    ...(resumeMessage ? { resumeMessage } : {}),
    ...(reviewsWaiting.length ? { reviews: reviewsWaiting.map((r) => ({ id: r.id, prompt: reviewPrompt(loop, r) })) } : {}),
    ...(urgent ? { urgentTasks: urgent.tasks } : {}),
    ...(queue.tasks ? { queue: queue.tasks } : {}),
    warnings,
  };
  if (input.test) return ok(body);
  await ctx.store.putLoop(loop);
  await ctx.store.addEvents([loopEvent(agent.id, `${carried ? 'Carried on its run of' : existing ? 'Started a run of' : 'Started'} the loop ${loop.name}`, at, loopUrl, id)]);
  return ok(body, existing ? 200 : 201);
};

/** What a run on a plan at its cap is told: stop, and don't schedule another. */
export function cappedInstructions(reason: string): string {
  return `STOP: ${reason}\n\nDo no work this run and schedule no next run: end your reply with the line\n  Idle: Account at its cap\nand stop. The manager resumes the loop by itself once an account has room.`;
}

/** POST /api/v1/loops/end: the run is over, with a line on what it did. */
export const endLoopRun: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateLoopEnd(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.loop);
  if (found.runs.length === 0) throw new HttpError(409, 'The loop has no run to end: start one with POST /api/v1/loops/run');
  const at = ctx.now().toISOString();
  const open = found.runs[0]!.endedAt ? null : found.runs[0]!;
  const warnings = [...result.warnings];
  // A run with nothing to do needs no status: its time is Orient, the check it made (closeRun).
  let named = found;
  if (open && !(input.idle ?? open.idle)) {
    // Waiting is the manager's word for its time away, not something the run said.
    const said = Object.keys(open.statusSeconds ?? {}).some((s) => s !== LOOP_STATUS_WAITING) || Boolean(found.status && !found.status.auto);
    if (!said && !input.status) {
      throw new HttpError(
        409,
        'This run named no status, so the Loops tab can\'t show what it did. Say which status its time was, then end it: ' +
          '`agentctl loop end "<note>" --status <Build|Tests|...>` (POST /api/v1/loops/end with "status"). ' +
          'Next run, name one as you start each kind of work with `agentctl loop status <name>`, or start in one with `loop run ... --status <name>`.',
      );
    }
    if (input.status) named = nameUnnamed(found,maskSecrets(input.status), at);
    else {
      const unnamed = unnamedSeconds(settleStatus(found, at).runs[0]!, at);
      const total = secondsBetween(open.startedAt, at);
      if (unnamed > 120 && unnamed > total / 2) {
        warnings.push(
          `${Math.round(unnamed / 60)} of this run's ${Math.round(total / 60)} minutes had no status. Name one as you start each kind of work (\`agentctl loop status <name>\`), or give \`--status <name>\` to loop end for the time left unnamed.`,
        );
      }
    }
  }
  const loop = followRuns({ ...closeRun(named, at, input.note, input.idle), updatedAt: at }, at);
  await ctx.store.putLoop(loop);
  const body: WriteResponse<Loop> = { ok: true, test: false, stored: loop, warnings };
  return ok(body);
};

/**
 * When the agent started working, from its reports: the first one since its last idle moment (a
 * request ended, or it went idle), within the last `withinMs` and after `after`. Null when it was
 * idle just now, or there's nothing to go on.
 */
async function workStart(ctx: Ctx, agentId: string, at: string, withinMs: number, after: string): Promise<string | null> {
  const lower = new Date(Date.parse(at) - withinMs).toISOString();
  const from = after > lower ? after : lower;
  if (from >= at) return null;
  const events = await ctx.store.listEvents(agentId, 200, { from, to: at }); // newest first
  let start: string | null = null;
  for (const e of events) {
    if (e.type === 'turn' || e.state === 'idle' || e.state === 'stopped') break;
    start = e.at;
  }
  return start && start < at ? start : null;
}

/**
 * The stretches of an open run, up to `at`, that no status covers. Its time away (between its
 * requests) isn't among them: that's Waiting, or its jobs.
 */
function unnamedStretches(run: LoopRun, at: string): { from: string; to: string }[] {
  const covered = [...(run.segments ?? []), ...(run.away ?? [])].sort((a, b) => a.from.localeCompare(b.from));
  const stretches: { from: string; to: string }[] = [];
  let from = run.startedAt;
  for (const s of covered) {
    if (Date.parse(s.from) - Date.parse(from) > 1000) stretches.push({ from, to: s.from });
    if (s.to > from) from = s.to;
  }
  if (Date.parse(at) - Date.parse(from) > 1000) stretches.push({ from, to: at });
  return stretches;
}

const unnamedSeconds = (run: LoopRun, at: string) => unnamedStretches(run, at).reduce((sum, s) => sum + secondsBetween(s.from, s.to), 0);

/** Gives the open run's time that no status covered to `name`, as if the run had said it then. */
function nameUnnamed(loop: Loop, name: string, at: string): Loop {
  const settled = settleStatus(loop, at);
  const run = settled.runs[0];
  return run ? nameStretches(settled, name, unnamedStretches(run, at), at) : settled;
}

/**
 * The loop in status `name` from `at`, which also takes the open run's time no status covered: the
 * run was at it before it said so (its start, or a stretch before its request ended unnamed).
 */
function enterStatus(loop: Loop, name: string, at: string): Loop {
  const run = loop.runs[0];
  if (!run || run.endedAt) return { ...loop, status: { name, since: at } };
  const stretches = unnamedStretches(run, at);
  const tail = stretches.length && stretches[stretches.length - 1]!.to === at ? stretches[stretches.length - 1]! : null;
  const named = nameStretches(loop, name, tail ? stretches.slice(0, -1) : stretches, at);
  return { ...named, status: { name, since: tail ? tail.from : at } };
}

/** The status a run carried on goes back to: the last it named before its request ended, if any. */
function lastNamed(run: LoopRun): string | null {
  const said = (run.segments ?? []).filter((s) => s.name !== LOOP_STATUS_WAITING);
  return said.length ? [...said].sort((a, b) => a.to.localeCompare(b.to))[said.length - 1]!.name : null;
}

function nameStretches(settled: Loop, name: string, stretches: { from: string; to: string }[], at: string): Loop {
  const [run, ...rest] = settled.runs;
  if (!run || stretches.length === 0) return settled;
  const spent = stretches.reduce((sum, s) => sum + secondsBetween(s.from, s.to), 0);
  const own = run.statusSeconds ?? {};
  const key = name in own || Object.keys(own).length < LIMITS.loopStatusesPerDay ? name : LOOP_STATUS_OTHER;
  const segments = [...(run.segments ?? []), ...stretches.map((s) => ({ name: key, ...s }))]
    .sort((a, b) => a.from.localeCompare(b.from))
    .slice(0, LIMITS.loopSegmentsKept);
  const next = { ...settled, runs: [{ ...run, statusSeconds: { ...own, [key]: (own[key] ?? 0) + spent }, segments }, ...rest] };
  return countDay(next, at, (d) => {
    const dayKey = name in d.statusSeconds || Object.keys(d.statusSeconds).length < LIMITS.loopStatusesPerDay ? name : LOOP_STATUS_OTHER;
    return {
      ...d,
      statusSeconds: { ...d.statusSeconds, [dayKey]: (d.statusSeconds[dayKey] ?? 0) + spent },
      statusCounts: { ...d.statusCounts, [dayKey]: (d.statusCounts[dayKey] ?? 0) + 1 },
    };
  });
}

/** POST /api/v1/loops/set: the agent changes its loop's instructions, or says the cadence it runs at now. */
export const setLoop: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateLoopSet(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const agent = await agentFor(ctx, input.agentId);
  const { found } = await loopNamed(ctx, input.project ?? agent.project ?? null, agent.name, input.name);
  if (!found) throw new HttpError(404, `No loop named "${input.name}" in this project yet: start a run of it first (POST /api/v1/loops/run)`);
  const at = ctx.now().toISOString();
  let loop = settleWanted(found);
  const warnings = [...result.warnings];
  if (input.instructions) {
    loop = withInstructions(loop, input.instructions, 'agent', at);
    // The agent wrote them, so it has them.
    loop = { ...loop, instructionsSeenRev: loop.instructionsRev };
  }
  if (input.summary) {
    const summary = maskSecrets(input.summary);
    // The person's words, given in a session, are theirs; an agent's own line is a proposal they keep or not.
    if (input.asked) loop = { ...loop, summary, proposedSummary: null };
    else if (loop.summary && loop.summary !== summary)
      warnings.push(
        `Not changed: the loop's tagline is the person's ("${loop.summary}"), so an agent's can't replace it. ` +
          `If the person gave you this one, in their own words or by asking you to set it, run the same loop set with --asked: it becomes theirs.`,
      );
    else if (!loop.summary) loop = { ...loop, proposedSummary: summary };
  }
  // Only with asked (validateLoopSet): the person picks the lead.
  if (input.lead !== undefined) loop = await withLead(ctx, loop, input.lead, at);
  if (input.cadenceSeconds !== undefined) {
    if (input.asked) {
      loop = await askedCadence(ctx, loop, input.cadenceSeconds, agent, at);
    } else if (cadenceHeld(loop) && loop.cadenceSeconds !== null && input.cadenceSeconds !== loop.cadenceSeconds) {
      // The person's cadence is theirs to change: on the Loops tab, or by asking an agent (--asked).
      warnings.push(
        `Not changed: the loop's cadence is every ${formatCadence(loop.cadenceSeconds)}, and ${cadenceSetText(loop)}, so an agent's --every can't change it. ` +
          `If the person asked you for every ${formatCadence(input.cadenceSeconds)}, in their own words (not the interval in a loop's prompt, skill or schedule), run the same loop set with --asked: it becomes their cadence. ` +
          `Otherwise run it every ${formatCadence(loop.cadenceSeconds)}.`,
      );
    } else {
      loop = { ...loop, cadenceSeconds: input.cadenceSeconds, cadenceBy: cadenceHeld(loop) ? loop.cadenceBy : 'agent' };
      loop = confirmCadence(loop, at, true);
    }
  }
  loop = { ...loop, updatedAt: at };
  await ctx.store.putLoop(loop);
  const body: WriteResponse<Loop> = { ok: true, test: false, stored: loop, warnings };
  return ok(body);
};

/** POST /api/v1/loops/status: what the loop is doing now. The time in each status is added up for the Loops tab. */
export const setLoopStatus: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateLoopStatus(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.loop);
  const at = ctx.now().toISOString();
  const name = input.status ? maskSecrets(input.status) : null;
  const lock = input.lock ? maskSecrets(input.lock) : undefined;
  // Saying the same status again changes nothing: it's still in it. Locked on another lock is a new wait.
  let loop = found;
  if (found.status?.name !== name || found.status?.auto || (lock && found.status?.lock !== lock)) {
    loop = settleStatus(found, at);
    // Out of the default it takes the time before; after a --clear, that gap stays the run's own.
    if (name) loop = found.status?.auto ? enterStatus(loop, name, at) : { ...loop, status: { name, since: at } };
    if (lock && loop.status) loop = { ...loop, status: { ...loop.status, lock } };
  }
  loop = { ...loop, updatedAt: at };
  await ctx.store.putLoop(loop);
  const body: WriteResponse<Loop> = { ok: true, test: false, stored: loop, warnings: result.warnings };
  return ok(body);
};

/**
 * POST /api/v1/loops/job: work a run handed to a queue. Queued (with the loop and a name) it belongs
 * to the loop's latest run; after that the queue says when it runs and when it's done, by its id.
 */
export const loopJob: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateLoopJob(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.job ? input.job.slice(0, 32) : input.loop!);
  const at = ctx.now().toISOString();
  const jobs = found.jobs ?? [];
  // A PC being shut down or upgraded starts nothing new: queuing or starting a job waits for it to be over. Ending one is always fine.
  if (input.state === 'queued' || input.state === 'running') {
    const startsWork = !input.job || jobs.find((j) => j.id === input.job)?.state === 'queued';
    const hold = startsWork ? await machineHold(ctx, found.machine) : null;
    if (hold) {
      throw new HttpError(
        409,
        `${found.machine} is held for "${hold.title}" (event ${hold.id}, in Settings): no job is queued or started there until it's over. ` +
          `Stop here; the job can be queued again after the restart.`,
      );
    }
  }
  let job: LoopJob;
  if (input.job) {
    const had = jobs.find((j) => j.id === input.job);
    if (!had) throw new HttpError(404, `No job ${input.job} on this loop: it may be one of the oldest, past the ${LIMITS.loopJobsKept} kept`);
    job = { ...had, ...(input.reason ? { reason: maskSecrets(input.reason) } : {}) };
    if (!had.endedAt) {
      if (input.state === 'running') job = { ...job, state: 'running', startedAt: had.startedAt ?? at };
      if (input.state === 'done' || input.state === 'failed') job = { ...job, state: input.state, endedAt: at };
    }
  } else {
    // The task it's for: the queue's word, else the story its loop's session is on now.
    const story = input.task ? null : ((await ctx.store.getAgent(found.agentId))?.story ?? null);
    const task = input.task ? { task: maskSecrets(input.task), taskFrom: 'queue' as const } : story ? { task: maskSecrets(story), taskFrom: 'story' as const } : {};
    job = {
      id: `${found.id}-${randomUUID().replace(/-/g, '').slice(0, 8)}`,
      runId: found.runs[0]?.id ?? null,
      name: maskSecrets(input.name!),
      ...(input.lock ? { lock: maskSecrets(input.lock) } : {}),
      ...task,
      ...(input.reason ? { reason: maskSecrets(input.reason) } : {}),
      state: input.state,
      queuedAt: at,
      startedAt: input.state === 'running' ? at : null,
      endedAt: null,
    };
  }
  let loop: Loop = { ...found, jobs: [job, ...jobs.filter((j) => j.id !== job.id)].slice(0, LIMITS.loopJobsKept), updatedAt: at };
  loop = countJobs(loop, at);
  await ctx.store.putLoop(loop);
  // The loop keeps its latest few; the Locks tab reads the rest from here. Missing one there costs
  // the tab one job, so it doesn't fail the queue's call.
  try {
    await ctx.store.putLockJob({ ...job, loopId: found.id, loop: found.name, project: found.project, machine: found.machine });
  } catch (e) {
    console.error(`lock history: job ${job.id} not kept`, e);
  }
  const body: WriteResponse<LoopJob> = { ok: true, test: false, stored: job, warnings: result.warnings };
  return ok(body, input.job ? 200 : 201);
};

/** A reply after the first (a correction, say) is added under it, never in its place. Past the cap, the first answer is cut, not the newest. */
function addReply(prev: string | null, text: string): string {
  if (!prev) return text;
  const room = LIMITS.loopCommentLength * 2 - text.length - 2;
  return `${prev.length > room ? `${prev.slice(0, Math.max(0, room - 1))}…` : prev}\n\n${text}`;
}

/** POST /api/v1/loops/reply: the agent answers a comment; a later reply is added to the first. */
export const replyLoopComment: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateLoopReply(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.loop);
  const asked = found.comments.find((c) => c.id === input.comment);
  if (!asked) throw new HttpError(404, `No comment with id ${input.comment} on this loop`);
  const now = ctx.now();
  const at = now.toISOString();
  const text = maskSecrets(input.text);
  // An agent's question is answered in its own session too, so it needn't watch the Loops tab.
  const replySentAt = asked.fromAgentId ? await sendReplyBack(ctx, found, asked, text, now) : null;
  const reply = addReply(asked.reply, text);
  const refs = await refsIn(ctx, found.project, reply);
  const loop: Loop = {
    ...found,
    comments: found.comments.map((c) =>
      c.id === input.comment ? { ...c, reply, ...(refs.length ? { refs } : {}), repliedAt: at, deliveredAt: c.deliveredAt ?? at, ...(replySentAt ? { replySentAt } : {}) } : c,
    ),
    updatedAt: at,
  };
  await ctx.store.putLoop(loop);
  await endLive(ctx, [asked.messageId]);
  const warnings = asked.fromAgentId && !replySentAt ? [...result.warnings, `${asked.from}'s session doesn't take messages now, so your answer waits on the Loops tab.`] : result.warnings;
  const body: WriteResponse<Loop> = { ok: true, test: false, stored: loop, warnings };
  return ok(body);
};

/** Posts a loop's answer into the session of the agent that asked, when it takes messages: when it was sent, or null. */
async function sendReplyBack(ctx: Ctx, loop: Loop, asked: LoopComment, reply: string, now: Date): Promise<string | null> {
  const agent = await ctx.store.getAgent(asked.fromAgentId!);
  if (!agent || agent.id === loop.agentId || whyNoMessages(agent, now)) return null;
  const message =
    `The loop "${loop.name}"${loop.project ? ` (${loop.project})` : ''} answered your comment ${asked.id} (Agent Manager Delux, Loops tab).\n\n` +
    `You asked: ${preview(asked.text)}\n\nIts answer:\n${reply}`;
  await queueMessage(ctx, agent, message, loop.name, `Answer from the loop ${loop.name}: ${preview(reply)}`);
  return now.toISOString();
}

/** GET /api/v1/loops: every loop, latest run first. */
export const listLoops: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  // Loops not listed since the manager counts what runs use after their requests get recounted once.
  const stored = await recountAfter(ctx, await ctx.store.listLoops(MAX_LOOPS));
  const loops = stored.map(settleWanted).sort((a, b) => (b.lastRunAt ?? b.createdAt).localeCompare(a.lastRunAt ?? a.createdAt));
  const body: LoopsResponse = { now: ctx.now().toISOString(), loops: await view(ctx, loops) };
  // The owner sees new loops still being set up; a machine key reads only the loops.
  if (!req.headers.get('x-agent-manager-key')) body.pending = await pendingLoopDrafts(ctx);
  return ok(body);
};

const MAX_RUN_EVENTS = 400;

/** GET /api/v1/loops/run?loop=<id>&run=<runId>: what the agent did during one run, for its section of the Runs tab. */
export const loopRunDetail: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const params = query(req);
  const id = params.get('loop') ?? '';
  const runId = params.get('run') ?? '';
  if (!LOOP_ID.test(id) || !runId) throw new HttpError(400, 'loop and run are required, for example /api/v1/loops/run?loop=<id>&run=<runId>');
  const loop = await loopOr404(ctx, id);
  const run = loop.runs.find((r) => r.id === runId);
  if (!run) throw new HttpError(404, `No run ${runId} kept on this loop`);
  const now = ctx.now().toISOString();
  const found = await ctx.store.listEvents(run.agentId, MAX_RUN_EVENTS + 1, { from: run.startedAt, to: run.endedAt ?? now });
  // Newest first from the store: keep the earliest, oldest first.
  const events = found.reverse().filter((e) => e.activity || e.result || e.type === 'turn');
  const body: LoopRunDetailResponse = { now, run, events: events.slice(0, MAX_RUN_EVENTS), truncated: found.length > MAX_RUN_EVENTS };
  return ok(body);
};

/**
 * The owner sets the cadence (null hands it back to the agent's own): picking one ends auto. A new
 * change goes to the session now when it takes messages, rather than waiting up to a whole
 * cadence for the next run.
 */
/** A cadence the owner sets is what it runs at now: the idle runs before don't slow it. A stopped loop stays stopped. */
const freshPace = (loop: Loop, at: string): Partial<Loop> => (loop.idleStop ? {} : { idleFrom: at, idleSlow: null });

async function ownerCadence(ctx: Ctx, found: Loop, seconds: number | null, login: string, at: string): Promise<Loop> {
  if (seconds === null) return { ...found, autoCadence: false, cadenceBy: 'agent', cadenceChange: found.cadenceChange && lastCadenceStep(found.cadenceChange) === 'onTime' ? found.cadenceChange : null };
  const loop = setCadence({ ...found, autoCadence: false, ...freshPace(found, at) }, seconds, 'owner', at);
  const c = loop.cadenceChange;
  return c && c !== found.cadenceChange && lastCadenceStep(c) === 'asked' ? sendCadenceNow(ctx, loop, login, ctx.now()) : loop;
}

/**
 * The person asked an agent for this cadence in a session (loop set --asked): it's theirs, as if
 * they set it on the Loops tab. When the loop's own session set it, that session has it; another
 * session's goes to the loop's session now, as one set on the tab does.
 */
async function askedCadence(ctx: Ctx, found: Loop, seconds: number, agent: Agent, at: string): Promise<Loop> {
  const loop = setCadence({ ...found, autoCadence: false, ...freshPace(found, at) }, seconds, 'owner', at);
  const c = loop.cadenceChange;
  if (!c || c === found.cadenceChange || lastCadenceStep(c) !== 'asked') return loop;
  if (agent.id !== loop.agentId) return sendCadenceNow(ctx, loop, agent.name, ctx.now(), true);
  const [asked, ...rest] = c.steps;
  return confirmCadence({ ...loop, cadenceChange: { ...c, steps: [{ ...asked!, note: `Asked for in ${agent.name}'s session` }, ...rest] } }, at, true);
}

/** What a lead loop is told at each run: its job, and where it sees the other loops' work. */
/**
 * The tasks of the loop's project the person marked High or Extra high that its run is told about
 * (urgentTasksFor), and the note that tells it; null when there are none for it. The project's loops
 * are read only when some of those tasks aren't this loop's. Best effort: a run never fails over it.
 */
async function urgentFor(ctx: Ctx, loop: Loop): Promise<{ tasks: UrgentTasks; note: string } | null> {
  if (!loop.project) return null;
  const project = loop.project.trim().toLowerCase();
  try {
    const marked = (await ctx.store.listUrgentTasks()).filter((t) => t.project.trim().toLowerCase() === project);
    // One that waits for a task it depends on can't be taken first.
    const byKey = tasksByKey(await withDependencies(ctx, project, marked));
    const tasks = marked.filter((t) => !openDependencies(t, byKey).length);
    if (!tasks.length) return null;
    let urgent = urgentTasksFor(loop, tasks);
    let hasLead = Boolean(loop.lead);
    const mine = new Set(urgent.mine.map((t) => t.key));
    if (tasks.some((t) => t.status === 'new' && !mine.has(t.key))) {
      const loops = [loop, ...(await ctx.store.listLoops(MAX_LOOPS)).filter((l) => l.id !== loop.id && (l.project ?? '').trim().toLowerCase() === project)];
      urgent = urgentTasksFor(loop, tasks, loops);
      hasLead = loops.some((l) => l.lead);
      // With a lead, the unowned ones are the lead's to give owners: the others aren't told.
      if (hasLead && !loop.lead) urgent = { ...urgent, unowned: [] };
    }
    const note = urgentTasksNote(urgent, loop, hasLead);
    return note ? { tasks: urgent, note } : null;
  } catch {
    return null;
  }
}

/**
 * Cache reads of `agentctl loop end` in one run past which it ran on its own: the model was asked
 * again only to carry on after it, reading the whole conversation (at least the system prompt, some
 * 15K). Run in a command with other work it costs only its own line read again, a few thousand at most.
 */
const LOOP_END_ALONE_READS = 10_000;

/** Runs looked back on for loop end calls. */
const LOOP_END_LOOKBACK = 10;

/**
 * Said at a run's start when the loop's last runs ended with `agentctl loop end` on its own: a
 * whole extra request each, where the final message's "Run:" line ends the run for nothing. Its
 * runs' counts show it (managerReads), so the note goes once the loop stops calling it.
 */
export function loopEndNote(loop: Loop, runId: string): string | null {
  const past = loop.runs.filter((r) => r.id !== runId && r.endedAt).slice(0, LOOP_END_LOOKBACK);
  const reads = past.map((r) => r.managerReads?.['loop end'] ?? 0).filter((n) => n > LOOP_END_ALONE_READS);
  if (!reads.length) return null;
  const each = reads.reduce((a, b) => a + b, 0) / reads.length;
  const said = /\bloop end\b/.test(loop.instructions ?? '');
  const where = said
    ? `The loop's instructions say to call it: take that step out (agentctl loop set ${JSON.stringify(loop.name)} --instructions-file <file>), and out of any skill, prompt or file of the loop that says it too.`
    : `The loop's instructions don't say to call it, so its skill, prompt, memory or a file it reads does: take that step out there.`;
  return (
    `${reads.length} of the loop's last ${past.length} runs called agentctl loop end on its own: a whole extra request each, reading the conversation again (about ${tokenCount(each)} of cache reads a run). ` +
    `Don't call it: end the run's final message with its "Run: <what it did>" line (or "Idle: <why>"), which ends the run with no call. ${where}`
  );
}

/**
 * The task a run is on: its session's story's key, when the story was named (or changed) during the
 * run. A story named in an earlier run doesn't carry over: a session keeps it until it names another.
 */
export function runTaskOf(agent: Pick<Agent, 'story' | 'storyAt'>, run: Pick<LoopRun, 'startedAt'>): string | null {
  return agent.storyAt && agent.storyAt >= run.startedAt ? taskKeyOf(agent.story) : null;
}

/** A loop that hasn't run for this long is left out of its lead's queues to fill: nothing runs it. */
const QUEUE_STALE_MS = 24 * 3600_000;

/**
 * What a run is told about queues, best effort: a loop's own (queueNote), with the tasks that are
 * done, dropped or gone taken out of it; a lead's, each other loop's queue and the places to fill
 * (leadQueuesNote). The note is null for a loop nothing was ever queued for.
 */
async function queueFor(ctx: Ctx, loop: Loop): Promise<{ loop: Loop; note: string | null; tasks?: QueuedTask[] }> {
  if (!loop.project) return { loop, note: null };
  const project = loop.project;
  const now = ctx.now().getTime();
  const onTask = (l: Loop) => l.runs.find((r) => r.task)?.task;
  try {
    if (loop.lead) {
      const others = (await ctx.store.listLoops(MAX_LOOPS)).filter((l) => l.id !== loop.id && !l.lead && sameProject(l.project, project));
      if (!others.length) return { loop, note: null };
      const keys = others.flatMap((l) => [...(l.queue ?? []).map((q) => q.key), onTask(l) ?? []].flat()).map((k) => taskId(project, k));
      const tasks = keys.length ? await withDependencies(ctx, project, await ctx.store.getTaskSummaries(keys)) : [];
      const rows = others
        .filter((l) => l.lastRunAt && (l.idleStop || now - Date.parse(l.lastRunAt) < QUEUE_STALE_MS))
        .map((l) => {
          const queued = queuedTasks(l.queue, tasks, now);
          const off = l.queue === undefined ? null : offQueueTask(l.runs.slice(0, 1), queued, tasks);
          return { name: l.name, title: l.title, paused: l.paused, queued, off: off ? { key: off.key } : null, idle: idleStreak(l.runs), stopped: Boolean(l.idleStop) };
        });
      return { loop, note: rows.length ? leadQueuesNote(project, rows) : null };
    }
    if (loop.queue === undefined) return { loop, note: null };
    const on = onTask(loop);
    const keys = [...loop.queue.map((q) => q.key), ...(on ? [on] : [])];
    const tasks = keys.length ? await ctx.store.getTaskSummaries(keys.map((k) => taskId(project, k))) : [];
    const leveled = new Map(loop.runSettings?.taskLevels ? (await withJev(ctx, tasks)).map((t) => [t.key, taskLevel(t).level] as const) : []);
    const queued = queuedTasks(loop.queue, await withDependencies(ctx, project, tasks), now).map((t) => (leveled.has(t.key) ? { ...t, level: leveled.get(t.key)! } : t));
    const open = new Set(queued.map((t) => t.key.toUpperCase()));
    const kept = loop.queue.filter((q) => open.has(q.key.toUpperCase()));
    // Only the run just started counts: an earlier run's task may be long done.
    const off = loop.runs[0]?.task ? offQueueTask(loop.runs.slice(0, 1), queued, tasks) : null;
    const related = await relatedNoteFor(ctx, project, tasks.filter((t) => open.has(t.key.toUpperCase()))).catch(() => null);
    return { loop: kept.length === loop.queue.length ? loop : { ...loop, queue: kept }, note: queueNote(queued, loop, off, related, idleStreak(loop.runs.slice(1))), tasks: queued };
  } catch {
    return { loop, note: null };
  }
}

const sameProject = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** A task as lists carry it. */
function summaryOf(task: Task): TaskSummary {
  const { body: _body, history: _history, comments: _comments, media: _media, ...summary } = task;
  return summary;
}

/**
 * POST /api/v1/loops/queue: the tasks queued for a loop, in order, in place of what it had. The
 * person sets it on the Loops tab; the project's lead keeps every loop's full (agentctl loop queue).
 * Each must be an open task of the loop's project. A task queued here becomes the loop's (its owner
 * on the Tasks tab) and leaves any other loop's queue. A task already queued keeps when and by whom.
 */
export const setLoopQueue: Handler = async (req, ctx) => {
  const result = validateLoopQueue(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const { who } = await caller(req, ctx, input.agentId);
  if (input.over && who.by !== 'owner') throw new HttpError(403, `Only the person overloads a queue: give at most ${LIMITS.loopQueue} tasks`);
  const found = await loopOr404(ctx, input.loop);
  const project = found.project;
  if (!project) throw new HttpError(409, `${found.name} has no project, so it has no tasks to queue`);
  // A session's queue keeps the open tasks the person queued that it leaves out (one they added from
  // the card past the limit, say): theirs to take out, at the end.
  if (who.by !== 'owner') {
    for (const q of found.queue ?? []) {
      if (q.by !== 'owner' || input.keys.includes(q.key)) continue;
      const t = await ctx.store.getTask(taskId(project, q.key));
      if (!t || t.ownSession || !['new', 'doing', 'blocked'].includes(t.status)) continue;
      input.keys.push(q.key);
      result.warnings.push(`${q.key} stays in the queue: the person queued it`);
    }
  }
  if (found.lead && input.keys.length) throw new HttpError(409, `${found.name} is ${project}'s lead loop: it hands the work out and doesn't build, so nothing is queued for it`);
  const at = ctx.now().toISOString();
  const warnings = [...result.warnings];
  const tasks: Task[] = [];
  for (const key of input.keys) {
    const task = await ctx.store.getTask(taskId(project, key));
    if (!task) throw new HttpError(404, `${project} has no task ${key}`);
    if (task.status === 'done' || task.status === 'dropped') throw new HttpError(409, `${task.key} is ${TASK_STATUS_LABEL[task.status].toLowerCase()} already: queue open tasks`);
    if (task.status === 'hold') throw new HttpError(409, `${task.key} is on hold${task.note ? ` (${task.note})` : ''}: move it back to New or In progress before queueing it`);
    if (task.ownSession) throw new HttpError(409, `${task.key} is in a session of its own on ${task.ownSession.machine} (the person pressed Start task): leave it to that session. Moved back to New, it can be queued`);
    if (task.status === 'blocked') warnings.push(`${task.key} is blocked: the loop can't work it until it's unblocked`);
    tasks.push(task);
  }
  const byKey = tasksByKey(await withDependencies(ctx, project, tasks.map(summaryOf)));
  for (const task of tasks) {
    const waitsOn = openDependencies(task, byKey).map((t) => t.key);
    if (waitsOn.length) warnings.push(`${task.key} depends on ${waitsOn.join(', ')}: the loop can't work it until ${waitsOn.length === 1 ? "that's" : "those are"} done`);
  }
  const others = (await ctx.store.listLoops(MAX_LOOPS)).filter((l) => l.id !== found.id && sameProject(l.project, project));
  const by = who.by === 'owner' ? 'owner' : ([found, ...others].find((l) => who.agentId && l.agentId === who.agentId)?.name ?? who.by);
  const names = (l: Pick<Loop, 'name' | 'title'>) => [l.name, l.title].filter((n): n is string => Boolean(n?.trim())).map(loopWords);
  const own = new Set(names(found));
  const otherOwner = new Map(others.flatMap((l) => names(l).map((w) => [w, l.title?.trim() || l.name] as const)));
  for (const task of tasks) {
    const owner = task.loop ? loopWords(task.loop) : '';
    if (own.has(owner)) continue;
    // Queued here, it's this loop's: the Tasks tab and the lead see it so.
    await ctx.store.putTask({ ...task, loop: found.name, updatedAt: at });
    const was = otherOwner.get(owner);
    if (was && task.source) warnings.push(`${task.key} was ${was}'s: its file's Loop: line still names it, so change that line too, or the next import gives it back`);
  }
  const keys = new Set(input.keys);
  for (const l of others) {
    const moved = (l.queue ?? []).filter((q) => keys.has(q.key));
    if (!moved.length) continue;
    await ctx.store.putLoop({ ...l, queue: l.queue!.filter((q) => !keys.has(q.key)), updatedAt: at });
    warnings.push(`${moved.map((q) => q.key).join(', ')} left ${l.title?.trim() || l.name}'s queue`);
  }
  const before = new Map((found.queue ?? []).map((q) => [q.key, q]));
  const queue: LoopQueueItem[] = tasks.map((t) => before.get(t.key) ?? { key: t.key, at, by });
  const loop: Loop = { ...found, queue, updatedAt: at };
  await ctx.store.putLoop(loop);
  const body: LoopQueueResponse = { ok: true, test: false, stored: loop, tasks: tasks.map(summaryOf), warnings };
  return ok(body);
};

export function leadNote(project: string): string {
  return (
    `This is ${project}'s lead loop (marked on the Loops tab). Give every open task one owner, ` +
    `a "Loop:" line naming one of the project's loops; keep each loop's queue full (Queues, below), so none sits idle; and don't build: ` +
    `the other loops do. agentctl loop list --game "${project}" shows each loop's runs and idle runs today, the tasks it owns, its queue and what it could queue next, ` +
    `the tasks with no owner, and owners that are none of its loops. ` +
    `Your run's last line (Run: ...) is the project's status on the Loops tab's Dispatch: say in it how the loops are doing, ` +
    `who moved what, who sits idle or is stuck and on what, and what you handed out.`
  );
}

/**
 * The loop made its project's lead (the one there was stops being it), or a loop like the others.
 * A loop with no project has no others to lead.
 */
async function withLead(ctx: Ctx, loop: Loop, lead: boolean, at: string): Promise<Loop> {
  if (!lead) return { ...loop, lead: false };
  if (!loop.project) throw new HttpError(409, "A loop with no project can't be its lead: it has no other loops to hand work to");
  const project = loop.project.toLowerCase();
  const others = (await ctx.store.listLoops(MAX_LOOPS)).filter((l) => l.id !== loop.id && l.lead && (l.project ?? '').toLowerCase() === project);
  for (const l of others) await ctx.store.putLoop({ ...l, lead: false, updatedAt: at });
  return { ...loop, lead: true };
}

/** The loop with settings saved, stamped only when they changed: that's what tells its session doesn't run with them yet. */
const settingsSaved = (loop: Loop, settings: LoopRunSettings | null, at: string): Loop =>
  JSON.stringify(settings) === JSON.stringify(loop.runSettings ?? null) ? loop : { ...loop, runSettings: settings, runSettingsAt: at };

/** Settings with this effort (null: the default), null when none is left. */
function withEffort(settings: LoopRunSettings | null | undefined, effort: LoopRunSettings['effort']): LoopRunSettings | null {
  const { effort: _old, ...rest } = settings ?? {};
  const next: LoopRunSettings = { ...rest, ...(effort ? { effort } : {}) };
  return Object.keys(next).length ? next : null;
}

/**
 * The owner's run settings and effort test on a loop. During a test the effort is the test's to set:
 * picking another by hand ends it, and ending it puts back the effort from before.
 */
function withRunSettings(loop: Loop, input: Pick<LoopUpdateInput, 'runSettings' | 'effortTest'>, by: string, at: string): Loop {
  const old = loop.effortTest ?? null;
  const settings = input.runSettings !== undefined ? input.runSettings : (loop.runSettings ?? null);
  if (input.effortTest) {
    if (loop.kind !== 'claude-code') throw new HttpError(409, 'Only loops run by Claude Code sessions can alternate efforts');
    const same = old && old.efforts.join() === input.effortTest.join();
    const test = same ? old : { efforts: input.effortTest, startedAt: at, by, before: old ? old.before : (loop.runSettings?.effort ?? null) };
    return { ...settingsSaved(loop, withEffort(settings, effortTestNow(test, Date.parse(at)).effort), at), effortTest: test };
  }
  if (!old) return settingsSaved(loop, settings, at);
  if (input.effortTest === null) return { ...settingsSaved(loop, input.runSettings !== undefined ? settings : withEffort(settings, old.before), at), effortTest: null };
  const picked = (settings?.effort ?? null) !== (loop.runSettings?.effort ?? null);
  return { ...settingsSaved(loop, settings, at), ...(picked ? { effortTest: null } : {}) };
}

/** A restart for a loop's effort test that failed is tried again after this. */
const EFFORT_TEST_RETRY_MS = 15 * 60_000;

/**
 * This PC's loops that alternate efforts: at each turn's start the loop's effort is changed, and an
 * open session is restarted between its runs to take it. A stopped one takes it when it's resumed.
 */
export async function turnEffortTests(ctx: Ctx, machine: string): Promise<void> {
  const now = ctx.now();
  const at = now.toISOString();
  const testing = (await ctx.store.listLoops(MAX_LOOPS)).filter((l) => l.machine === machine && l.effortTest && !l.paused && l.kind === 'claude-code');
  if (!testing.length) return;
  const held = await machineHold(ctx, machine);
  for (const found of testing) {
    let loop = settingsSaved(found, withEffort(found.runSettings, effortTestNow(found.effortTest!, now.getTime()).effort), at);
    const pending = Boolean(loop.runSettingsAt && !(loop.runSettingsAppliedAt && loop.runSettingsAppliedAt >= loop.runSettingsAt));
    const r = loop.resume;
    const busy = Boolean(r && (r.status === null || (r.status === 'failed' && now.getTime() - Date.parse(r.at) < EFFORT_TEST_RETRY_MS)));
    // One stopped at a limit is resumed, with these settings, once there's room.
    if (pending && !busy && !held && !loop.limited) {
      const agent = await ctx.store.getAgent(loop.agentId);
      if (agent && agent.state !== 'stopped') loop = withResume(loop, await resumeFor(ctx, loop, 'manager', at, true, false));
    }
    if (loop !== found) await ctx.store.putLoop({ ...loop, updatedAt: at });
  }
}

/** POST /api/v1/loops/update: the owner edits the instructions, sets the cadence, or pauses it. */
export const updateLoop: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateLoopUpdate(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.id);
  const at = ctx.now().toISOString();
  let loop = found;
  if (input.instructions !== undefined) loop = withInstructions(loop, input.instructions, 'owner', at);
  if (input.cadenceSeconds !== undefined) loop = await ownerCadence(ctx, loop, input.cadenceSeconds, owner.login, at);
  if (input.autoCadence !== undefined) loop = input.autoCadence ? followRuns({ ...loop, autoCadence: true }, at) : { ...loop, autoCadence: false };
  if (input.paused !== undefined) loop = { ...loop, paused: input.paused };
  if (input.title !== undefined) loop = { ...loop, title: input.title && input.title !== loop.name ? maskSecrets(input.title) : null };
  // The person's tagline, or theirs cleared: either way the agent's proposal has been seen.
  if (input.summary !== undefined) loop = { ...loop, summary: input.summary ? maskSecrets(input.summary) : null, proposedSummary: null };
  if (input.runSettings !== undefined || input.effortTest !== undefined) loop = withRunSettings(loop, input, owner.login, at);
  // Its home subscription: the heartbeat moves its session there at a quiet moment (subscriptions.ts).
  if (input.subscription !== undefined) loop = { ...loop, subscription: input.subscription };
  if (input.lead !== undefined) loop = await withLead(ctx, loop, input.lead, at);
  if (input.idleSettings !== undefined) loop = withIdleSettings(loop, input.idleSettings);
  const woken = await wakeResumed(ctx, found, loop, owner.login);
  loop = { ...woken.loop, updatedAt: at };
  await ctx.store.putLoop(loop);
  return ok({ loop: (await view(ctx, [loop]))[0]!, ...(woken.delivery ? { delivery: woken.delivery } : {}) });
};

/** Why a message can't reach the agent's session now (its own state, or its PC takes none), or null when it can. */
export async function messageRefusal(ctx: Ctx, agent: Agent): Promise<string | null> {
  const refused = whyNoMessages(agent, ctx.now());
  if (refused) return refused;
  const takes = (await ctx.store.listMachines()).some((m) => m.machine === agent.machine && m.kind === agent.kind && m.agentctl.messages);
  return takes ? null : `Messages are off on ${agent.machine}`;
}

/**
 * A loop the owner just resumed runs at once: its session is sent a message to schedule it again and
 * start a run, or is reopened when it has ended, or when it dropped its schedule and can't be reached.
 * Not saved here. `delivery` says what happens, for the person.
 */
async function wakeResumed(ctx: Ctx, before: Loop, loop: Loop, login: string): Promise<{ loop: Loop; delivery?: string }> {
  // Stopped with nothing to do, it's started again when that's turned off.
  const restarted = !before.paused && Boolean(loop.idleStop) && !idleSettingsOf(loop).on;
  if ((!before.paused && !restarted) || loop.paused) return { loop };
  loop = { ...loop, idleFrom: ctx.now().toISOString() };
  if (loop.kind !== 'claude-code') return { loop };
  // Already on its way back, or waiting for a plan with room (reviveLoops).
  if (loop.limited || loop.resume?.status === null) return { loop };
  // Paused and resumed within a run: it never heard of the pause.
  if (!loop.resumeWait && loop.runs[0] && !loop.runs[0].endedAt) return { loop };
  const now = ctx.now();
  const at = now.toISOString();
  const agent = await ctx.store.getAgent(loop.agentId);
  const state = agent ? effectiveState(agent, now.getTime()) : 'stopped';
  const refused = agent && isRunning(state) ? await messageRefusal(ctx, agent) : 'Its session has ended';
  if (agent && !refused) {
    const asked = await askToRun(ctx, loop, agent, login, `${login} resumed your loop "${loop.name}" (Agent Manager Delux, Loops tab).`, `Resumed: the loop ${loop.name}, by ${login}`, true);
    return { loop: asked, delivery: 'Resumed: its session is asked to run it now' };
  }
  loop = { ...loop, idleStop: null };
  if (isRunning(state) && !loop.resumeWait) return { loop, delivery: 'Resumed: it carries on at its next run' };
  const resumed = withResume({ ...loop, resumeWait: null }, await resumeFor(ctx, loop, login, at, state !== 'stopped', false));
  return { loop: resumed, delivery: resumed.resume?.status === 'failed' ? `Resumed, but its session can't reopen yet: ${resumed.resume.reason}` : `Resumed: its session is reopened on ${loop.machine}` };
}

/**
 * Asks a loop's session to start its next run now. One that dropped its schedule (`stopped`) makes
 * it again first, and the idle runs before don't count. Gives the loop as it waits for that run.
 */
export async function askToRun(ctx: Ctx, loop: Loop, agent: Agent, from: string, lead: string, activity: string, stopped: boolean): Promise<Loop> {
  const at = ctx.now().toISOString();
  const schedule = stopped
    ? `If you stopped its schedule while it was ${loop.idleStop ? 'stopped' : 'paused'}, make it again${loop.cadenceSeconds ? `, for every ${formatCadence(loop.cadenceSeconds)}` : ''}; if one is still there, keep just that one. Then start`
    : 'Start';
  const sent = await queueMessage(ctx, agent, `${lead} ${schedule} its next run now: ${runCommand(loop)}, and do what it prints.`, from, activity);
  return stopped ? { ...loop, idleStop: null, idleSlow: null, idleFrom: at, resumeWait: { since: loop.resumeWait?.since ?? at, sentAt: at, messageId: sent.id } } : loop;
}

/** A session that got the message that its loop was resumed, and sits idle without a run this long, is reopened. */
const RESUME_IGNORED_MS = 10 * 60_000;

/**
 * This PC's loops whose message on resuming never arrived (the PC was asleep, its inbox refused it) or
 * did nothing: with no schedule nothing else would start them, so their session is reopened.
 */
export async function reopenUnwoken(ctx: Ctx, machine: string): Promise<void> {
  const now = ctx.now().getTime();
  const unwoken = (l: Loop) => l.machine === machine && !l.paused && !l.limited && l.resumeWait?.sentAt && l.resume?.status !== null;
  for (const { id } of (await ctx.store.listLoops(MAX_LOOPS)).filter(unwoken)) {
    if (await machineHold(ctx, machine)) return;
    // A fresh copy: its run may have started meanwhile.
    const loop = await ctx.store.getLoop(id);
    if (!loop || !unwoken(loop)) continue;
    const message = loop.resumeWait!.messageId ? await ctx.store.getMessage(machine, loop.resumeWait!.messageId) : null;
    const status = message ? messageStatus(message, now) : 'expired';
    if (status === 'pending') continue;
    const agent = await ctx.store.getAgent(loop.agentId);
    const state = agent ? effectiveState(agent, now) : 'stopped';
    if (status === 'delivered' && isRunning(state) && (state !== 'idle' || now - Date.parse(message!.doneAt ?? message!.createdAt) < RESUME_IGNORED_MS)) continue;
    const at = new Date(now).toISOString();
    await ctx.store.putLoop({ ...withResume({ ...loop, resumeWait: null }, await resumeFor(ctx, loop, 'manager', at, state !== 'stopped', false)), updatedAt: at });
  }
}

/** POST /api/v1/loops/cadence: the owner sets one cadence for every loop of a project. */
export const setProjectCadence: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateLoopCadenceAll(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const { project, cadenceSeconds } = result.value;
  const found = (await ctx.store.listLoops(MAX_LOOPS)).filter((l) => (l.project ?? '').toLowerCase() === project.toLowerCase()).map(settleWanted);
  if (!found.length) throw new HttpError(404, `No loops in ${project}`);
  const at = ctx.now().toISOString();
  const loops: Loop[] = [];
  let changed = 0;
  for (const before of found) {
    const loop = await ownerCadence(ctx, before, cadenceSeconds, owner.login, at);
    if (loop.cadenceSeconds !== before.cadenceSeconds) changed++;
    const saved = { ...loop, updatedAt: at };
    await ctx.store.putLoop(saved);
    loops.push(saved);
  }
  const body: LoopCadenceAllResponse = { loops: await view(ctx, loops), changed };
  return ok(body);
};

/**
 * POST /api/v1/loops/set-all: the owner sets the same cadence, model, effort or pause on many loops
 * at once (Set all loops on the Loops tab), each as its card would. With restart, an open session
 * whose model or effort changed restarts between its runs to take them. With restartAll, every one
 * not paused restarts in a new session.
 */
export const setAllLoops: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateLoopSetAll(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = (await Promise.all(input.ids.map((id) => ctx.store.getLoop(id)))).filter((l): l is Loop => l !== null).map(settleWanted);
  if (!found.length) throw new HttpError(404, 'None of those loops is kept');
  const at = ctx.now().toISOString();
  const loops: Loop[] = [];
  let changed = 0;
  let restarting = 0;
  let reopening = 0;
  let renewing = 0;
  for (const before of found) {
    let loop = before;
    if (input.cadenceSeconds !== undefined) loop = await ownerCadence(ctx, loop, input.cadenceSeconds, owner.login, at);
    if (input.model !== undefined || input.effort !== undefined) {
      const next: LoopRunSettings = { ...(loop.runSettings ?? {}) };
      if (input.model === null) delete next.model;
      else if (input.model !== undefined) next.model = input.model;
      if (input.effort === null) delete next.effort;
      else if (input.effort !== undefined) next.effort = input.effort;
      const settings = Object.keys(next).length ? next : null;
      loop = settingsSaved(loop, settings, at);
      // An effort set for every loop is the owner's pick: it ends a loop's effort test.
      if (input.effort !== undefined && loop.effortTest) loop = { ...loop, effortTest: null };
    }
    // Saved settings reach a session only when it (re)starts: restart each open one that doesn't
    // run with them yet, whether they changed now or earlier, unless a restart is already on its way.
    const pending = Boolean(loop.runSettingsAt && !(loop.runSettingsAppliedAt && loop.runSettingsAppliedAt >= loop.runSettingsAt));
    const ordered = Boolean(loop.resume && loop.resume.status === null);
    // Restart all: each in a new session, as its card's Restart loop. A paused one stays as it is,
    // and one already on its way isn't asked again, unless it's to happen sooner.
    const renew = Boolean(input.restartAll) && loop.kind === 'claude-code' && !(input.paused ?? loop.paused);
    if (renew) {
      const now = input.restartAll === 'now';
      if (!(ordered && loop.resume!.fresh && (loop.resume!.force || !now))) {
        loop = withResume(loop, await resumeFor(ctx, loop, owner.login, at, true, now, true));
        if (loop.resume!.status !== 'failed') renewing++;
      }
    }
    if (!renew && input.restart && pending && !ordered && loop.kind === 'claude-code') {
      const agent = await ctx.store.getAgent(loop.agentId);
      if (agent && agent.state !== 'stopped') {
        loop = withResume(loop, await resumeFor(ctx, loop, owner.login, at, true, false));
        restarting++;
      }
    }
    // Resume all also reopens a session that ended (after a restart of its PC, say), as its card's
    // Resume does, unless a resume is already on its way.
    if (!renew && input.paused === false && !ordered && loop.kind === 'claude-code') {
      const agent = await ctx.store.getAgent(loop.agentId);
      const state = agent ? effectiveState(agent, ctx.now().getTime()) : 'stopped';
      if (!isRunning(state)) {
        loop = withResume(loop, await resumeFor(ctx, loop, owner.login, at, state !== 'stopped', false));
        reopening++;
      }
    }
    if (input.paused !== undefined) loop = { ...loop, paused: input.paused };
    if (input.idleStop !== undefined && idleSettingsOf(loop).on !== input.idleStop) {
      const { off: _off, ...numbers } = loop.idleSettings ?? {};
      loop = withIdleSettings(loop, input.idleStop ? (Object.keys(numbers).length ? numbers : null) : { ...numbers, off: true });
    }
    if (!renew) loop = (await wakeResumed(ctx, before, loop, owner.login)).loop;
    const shown = (l: Loop) => JSON.stringify([l.cadenceSeconds, l.autoCadence ?? false, l.runSettings ?? null, l.effortTest ?? null, l.paused, l.resume ?? null, l.idleSettings ?? null]);
    if (shown(loop) === shown(before)) {
      loops.push(before);
      continue;
    }
    changed++;
    const saved = { ...loop, updatedAt: at };
    await ctx.store.putLoop(saved);
    loops.push(saved);
  }
  const body: LoopSetAllResponse = { loops: await view(ctx, loops), changed, restarting, reopening, renewing };
  return ok(body);
};

/**
 * Posts a cadence the owner set into the loop's session now, when it takes messages, so the agent
 * reschedules without waiting for its next run. The first step says where it went either way.
 * `from` is the owner's login, or with `inSession` the session the person asked for it.
 */
async function sendCadenceNow(ctx: Ctx, loop: Loop, from: string, now: Date, inSession = false): Promise<Loop> {
  const c = loop.cadenceChange!;
  const agent = await ctx.store.getAgent(loop.agentId);
  // Paused with its schedule stopped, it's told with the message that it's resumed: this one would start the schedule again.
  const refused = (loop.paused || loop.idleStop) && loop.resumeWait ? (loop.paused ? "it's paused, and has no schedule until you resume it" : 'it stopped with nothing to do, and has no schedule until there is work') : agent ? whyNoMessages(agent, now) : 'The agent that ran it is gone';
  let note = `Waiting for its next run, where it's told (${refused})`;
  if (agent && !refused) {
    const every = cadenceFlag(c.seconds);
    const was = c.fromSeconds ? ` (it was every ${formatCadence(c.fromSeconds)})` : '';
    const message =
      (inSession
        ? `The person asked ${from}, in another session, to set your loop "${loop.name}" to run every ${formatCadence(c.seconds)}${was} (Agent Manager Delux). `
        : `${from} set your loop "${loop.name}" to run every ${formatCadence(c.seconds)}${was} on the Loops tab (Agent Manager Delux). `) +
      `That's its cadence now, over any interval in the loop's own prompt, skill or schedule.\n\n` +
      `Reschedule it now: cancel the schedule that wakes this session for the loop and make one for every ${formatCadence(c.seconds)}, ` +
      `and change --every to ${every} (or drop it) wherever the loop's runs start it. Each loop run prints the cadence in force. Then confirm it:\n` +
      `  agentctl loop set "${loop.name}" --every ${every}`;
    await queueMessage(ctx, agent, message, from, `Cadence for the loop ${loop.name}: every ${every}, ${inSession ? `asked for in ${from}'s session` : `set by ${from}`}`);
    note = 'Sent to the session now';
  }
  const [asked, ...rest] = c.steps;
  return { ...loop, cadenceChange: { ...c, steps: [{ ...asked!, note: inSession ? `Asked for in ${from}'s session. ${note}` : note }, ...rest] } };
}

/** A comment from the owner on a loop: posted into the session now when it takes messages; handed over at the next run either way. Not saved here. */
export async function postOwnerComment(ctx: Ctx, found: Loop, login: string, raw: string, now: Date, problem: LoopReviewProblem | null = null): Promise<{ loop: Loop; comment: LoopComment; delivery: string }> {
  const at = now.toISOString();
  const text = maskSecrets(raw);
  const comment: LoopComment = { id: randomUUID().slice(0, 8), text, from: login, at, sentNow: false, deliveredAt: null, reply: null, repliedAt: null, ...(problem ? { problem } : {}) };
  const agent = await ctx.store.getAgent(found.agentId);
  const refused = agent ? whyNoMessages(agent, now) : 'The agent that ran it is gone';
  let delivery = `The agent reads it at the loop's next run. (${refused})`;
  if (agent && !refused) {
    const message =
      `A comment from ${login} on your loop "${found.name}" (Agent Manager Delux, Loops tab):\n\n${text}\n\n` +
      `Act on it now if it asks for something, and change the loop's instructions if it changes what the loop does ` +
      `(agentctl loop set "${found.name}" --instructions-file <file>). Then answer it: agentctl loop reply "${found.name}" ${comment.id} "<your answer>"\n${TAGS_NOTE}`;
    comment.messageId = (await queueMessage(ctx, agent, message, login, `Comment on the loop ${found.name} by ${login}: ${preview(text)}`, null, null, 'comment')).id;
    comment.sentNow = true;
    delivery = `Sent to the session as a message. It arrives if messages are on for ${found.machine}; the loop's next run hands it over either way.`;
  }
  return { loop: { ...found, comments: [...found.comments, comment].slice(-LIMITS.loopCommentsKept), updatedAt: at }, comment, delivery };
}

/** POST /api/v1/loops/comment: the owner writes to the loop. Posted into the session now when it takes messages; handed over at the next run either way. */
export const commentOnLoop: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateLoopComment(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const found = await loopOr404(ctx, result.value.id);
  const { loop, comment, delivery } = await postOwnerComment(ctx, found, owner.login, result.value.text, ctx.now());
  await ctx.store.putLoop(loop);
  const body: LoopCommentResponse = { loop: (await view(ctx, [loop]))[0]!, comment, delivery };
  return ok(body, 201);
};

/**
 * POST /api/v1/loops/agent-comment {"agentId","loop","text"}, with a machine key: an agent leaves a
 * comment on a loop (another loop's work, or something the person asked it to pass on). It's marked
 * as from that agent, not the person, and handed over at the loop's next run.
 */
export const agentCommentOnLoop: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = readJson(req, MAX_BODY) as { agentId?: unknown; loop?: unknown; text?: unknown };
  if (typeof raw?.loop !== 'string' || !LOOP_ID.test(raw.loop)) throw new HttpError(400, 'loop is required: the loop id');
  if (typeof raw.text !== 'string' || !raw.text.trim()) throw new HttpError(400, 'text is required');
  if (raw.text.length > LIMITS.loopCommentLength) throw new HttpError(400, `text is longer than ${LIMITS.loopCommentLength} characters`);
  if (typeof raw.agentId !== 'string' || !raw.agentId) throw new HttpError(400, 'agentId is required');
  const agent = await agentFor(ctx, raw.agentId);
  const found = await loopOr404(ctx, raw.loop);
  const at = ctx.now().toISOString();
  const comment: LoopComment = {
    id: randomUUID().slice(0, 8),
    text: maskSecrets(raw.text.trim()),
    from: agent.name,
    byAgent: true,
    fromAgentId: agent.id,
    at,
    sentNow: false,
    deliveredAt: null,
    reply: null,
    repliedAt: null,
  };
  const loop: Loop = { ...found, comments: [...found.comments, comment].slice(-LIMITS.loopCommentsKept), updatedAt: at };
  await ctx.store.putLoop(loop);
  const body: WriteResponse<LoopComment> = { ok: true, test: false, stored: comment, warnings: [] };
  return ok(body, 201);
};

// ---- Reviews ----

/** A reviewer session not started within this long of being ordered falls to the loop's own agent. */
const REVIEW_LAUNCH_WAIT_MS = 10 * 60_000;
/** A reviewer that started and hasn't answered within this long has failed. */
const REVIEW_ANSWER_WAIT_MS = 45 * 60_000;

/** The manager's numbers on a loop, for its reviewer: what the runs it kept show. */
export function reviewFacts(loop: Loop, others: Loop[], now: Date): string {
  const at = now.getTime();
  const runs = loop.runs.filter((r) => r.endedAt);
  const m = loopReviewMetrics(loop);
  const lines: string[] = [];
  const cadence = loop.cadenceSeconds ? `every ${formatCadence(loop.cadenceSeconds)}${loop.autoCadence ? ' (auto: follows its run times)' : loop.cadenceBy === 'owner' ? ' (set by the person)' : ''}` : 'no cadence given';
  lines.push(`Loop "${loop.name}"${loop.project ? ` in ${loop.project}` : ''} on ${loop.machine}: ${cadence}${loop.paused ? ', PAUSED' : ''}. ${loop.runCount} runs in all, ${loop.idleCount} with nothing to do.`);
  if (runs.length) {
    const longest = Math.max(...runs.map((r) => (Date.parse(r.endedAt!) - Date.parse(r.startedAt)) / 1000));
    lines.push(
      `The last ${runs.length} runs (from ${runs[runs.length - 1]!.startedAt.slice(0, 16).replace('T', ' ')} UTC): ${m.workRuns} with work, ${runs.length - m.workRuns} idle. ` +
        `A run with work takes ${m.runSeconds !== null ? shortSpan(m.runSeconds) : '?'} on average, ${shortSpan(longest)} at the longest.` +
        `${m.gapSeconds !== null ? ` Runs start ${shortSpan(m.gapSeconds)} apart (median).` : ''}`,
    );
    const totals = loopStatusTotals(runs);
    const all = totals.reduce((sum, [, s]) => sum + s, 0);
    if (all > 0) lines.push(`Time by status: ${totals.slice(0, 10).map(([n, s]) => `${n} ${percent(s / all)} (${shortSpan(s)})`).join(', ')}.`);
    if (m.tokensPerRun !== null) {
      // Whole runs: their requests' own tokens, and their session's and sub-agents' after them.
      const { all, after } = afterShare(runs);
      lines.push(
        `A run uses ${tokenCount(m.tokensPerRun)} on average, with its sub-agents and its session's work until the next run` +
          `${all > 0 && after > 0 ? ` (${percent(after / all)} of it after the run's requests)` : ''}.` +
          `${m.resultsPerRun !== null ? ` It reports ${m.resultsPerRun.toFixed(2)} finished pieces of work a run, counting what its session and sub-agents finish after the run's requests.` : ''}`,
      );
      const subs = subagentPart(runs, Boolean(loop.subCountedAt));
      if (subs && subs.count > 0 && subs.all > 0) {
        lines.push(
          `Its sub-agents: ${(subs.count / subs.runs).toFixed(1)} a run${subs.timed ? `, ${shortSpan(subs.seconds / subs.timed)} each on average` : ''}, ` +
            `${percent(subs.tokens / subs.all)} of what its runs use, on ${subs.byModel.slice(0, 3).map(([model, t]) => `${modelShortName(model)} ${percent(t / subs.tokens)}`).join(', ')}. ` +
            "A sub-agent runs on the model its definition or its caller names, else on the session's.",
        );
      }
      const manager = managerPart(runs);
      if (manager && manager.all > 0) {
        lines.push(
          `${percent(manager.tokens / manager.all)} of that is extra, used only because of Agent Manager Delux, over the ${manager.runs} runs that counted it: ` +
            `${managerKinds(manager).map(([k, t]) => `${k} ${percent(t / manager.tokens)}`).join(', ')}; by source, ` +
            `${manager.bySource.slice(0, 4).map(([s, t]) => `${managerSourceName(s)} ${percent(t / manager.tokens)}`).join(', ')}. ` +
            'An extra request is one the model made only to carry on after an agentctl call that ran in a step of its own.',
        );
      }
    }
  }
  const jobs = loop.jobs ?? [];
  if (jobs.length) {
    const byName: Record<string, { n: number; failed: number }> = {};
    for (const j of jobs) {
      const b = (byName[j.name] ??= { n: 0, failed: 0 });
      b.n++;
      if (j.state === 'failed') b.failed++;
    }
    lines.push(`Queued jobs kept: ${Object.entries(byName).map(([n, b]) => `${n} ×${b.n}${b.failed ? ` (${b.failed} failed)` : ''}`).join(', ')}.`);
  }
  if (loop.instructionsAt) lines.push(`Instructions: revision ${loop.instructionsRev}, last edited ${loop.instructionsAt.slice(0, 16).replace('T', ' ')} UTC by ${loop.instructionsBy === 'owner' ? 'the person' : 'an agent'}.`);
  const siblings = others.filter((o) => o.id !== loop.id && o.project && o.project === loop.project);
  if (siblings.length) {
    lines.push(`Other loops in ${loop.project}:`);
    for (const s of siblings) {
      const sm = loopReviewMetrics(s);
      lines.push(
        `- "${s.name}" on ${s.machine}: ${s.cadenceSeconds ? `every ${formatCadence(s.cadenceSeconds)}` : 'no cadence'}${s.paused ? ', paused' : ''}` +
          `${sm.runSeconds !== null ? `, runs take ${shortSpan(sm.runSeconds)}` : ''}${sm.lockedShare ? `, Locked ${percent(sm.lockedShare)} of its time` : ''}` +
          `${s.runs[0]?.note ? `. Latest: ${s.runs[0].note.slice(0, 160)}` : ''}`,
      );
    }
  }
  const notes = loop.runs.filter((r) => r.note || r.idle).slice(0, 15);
  if (notes.length) {
    lines.push('Latest runs, newest first:');
    for (const r of notes) {
      const took = (r.endedAt ? Date.parse(r.endedAt) : at) - Date.parse(r.startedAt);
      const top = Object.entries(r.statusSeconds ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, s]) => `${n} ${shortSpan(s)}`).join(', ');
      lines.push(`- ${r.startedAt.slice(5, 16).replace('T', ' ')} (${shortSpan(took / 1000)}${r.idle ? ', idle' : ''}${top ? `; ${top}` : ''}): ${r.note ?? 'nothing to do'}`);
    }
  }
  const open = loop.comments.filter((c) => !c.reply && !c.byAgent);
  if (open.length) lines.push(`The person's comments with no answer yet: ${open.map((c) => `"${c.text.slice(0, 200)}"`).join('; ')}`);
  return lines.join('\n');
}

const REVIEW_SHAPE = JSON.stringify(
  {
    summary: 'Three or four sentences: how the loop is doing, and the one or two changes that matter most.',
    working: [{ text: 'What works well and should be kept, and why.', refs: ['tools/build.ps1:12'] }],
    notWorking: [{ text: "What doesn't work, as the person would see it.", refs: [] }],
    issues: [{ text: 'A concrete problem and its cause in the code, scripts or instructions.', severity: 'high', refs: ['src/loop/check.ts:40-58'] }],
    suggestions: [
      {
        title: 'Check the queue first',
        text: 'The change to make, specific enough to do.',
        why: 'The evidence: what you read or the number that shows it.',
        saves: 'about 4 min a run',
        effort: 'small',
        kind: 'code',
        refs: ['tools/build.ps1:12-30'],
      },
    ],
    answers: [{ question: 'The question, as asked', answer: 'Your answer.', refs: [] }],
    instructions: 'Only when you suggest a change: the whole instructions as they should read.',
    cadenceSeconds: 900,
  },
  null,
  2,
);

const REVIEW_RULES =
  `- Every point rests on something you read or a number given here. Where you could not check, say so in the text; never guess.\n` +
  `- refs are files you opened, as paths from the project root with a line or range: "tools/build.ps1:12-30". No ref is better than a wrong one.\n` +
  `- At most 5 points each in working and notWorking, 8 issues (severity high, medium or low), and 7 suggestions.\n` +
  `- Suggestions are ranked: the one that saves the most first. Each has a title (the change in 5 words or fewer, starting with a verb, clear without the text), says what it saves, with a number where you can estimate one (minutes a run, runs avoided, tokens), ` +
  `its effort (small: minutes, an edit; medium: an hour or two; large: more), and its kind (instructions, code, cadence, other-loop, other). ` +
  `Three suggestions that would change the numbers beat seven that tidy.\n` +
  `- Explain each thing the numbers show (below) by its cause, and answer each question in answers, with the question as asked.\n` +
  `- instructions: only when the wording itself should change. Give the whole text, keep every rule that still applies, and change no more than you can justify. ` +
  `cadenceSeconds: only when you suggest another cadence.\n` +
  `- Measure what a run uses in tokens and time. Never write dollar or cent amounts or prices: your answer is shown as is, and the manager shows tokens, not money.\n` +
  `- Idle runs, whatever the questions: a loop should never sit idle, unless it waits on a job of its own (a build, tests, a lock). Find its idle runs (in the numbers and the evidence), say what each kind waited on, ` +
  `and suggest what keeps it working instead: the next task, the default for a question it asked the person, work it can do meanwhile. Waiting on the person's answer is never a reason to idle.\n` +
  `- Write plainly, for the person who owns the project: no filler, no praise for its own sake.`;

/** What a reviewer is asked to do: the loop's instructions, the numbers, what they show, the questions, and the shape of the answer. */
export function reviewPrompt(loop: Loop, review: LoopReview): string {
  const quoted = `"${loop.name}"`;
  // The instructions are the agent's own and can drift from what the person wants the loop for.
  const purpose = loopPurpose(loop);
  const body =
    (purpose
      ? `## What the person says the loop is for\n${purpose}\n` +
        `The instructions below are the agent's to write, and can drift from this. Where they or the runs have grown beyond it (duties that belong to another loop, a new kind of work), report that as an issue and say where the work belongs.\n\n`
      : '') +
    `## The loop's instructions${loop.instructions ? ` (revision ${loop.instructionsRev})` : ''}\n${loop.instructions ?? '(None saved with the manager. Find what the loop follows in the project: a skill, a prompt file.)'}\n\n` +
    `## What the manager has on the loop\n${review.facts}\n\n` +
    earlierReviewsSection(review.earlier) +
    `## What the numbers show\n${review.findings.length ? review.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.title}. ${f.detail}`).join('\n') : 'Nothing stands out.'}\n\n` +
    `## Questions\n${review.questions.length ? review.questions.map((q, i) => `${i + 1}. ${q}`).join('\n') : 'None beyond the review itself.'}\n\n` +
    `## Rules\n${REVIEW_RULES}${review.earlier ? `\n${EARLIER_REVIEWS_RULE}` : ''}\n\n## The answer's shape (every list may be empty)\n${REVIEW_SHAPE}`;
  if (review.reviewer === 'session') {
    return (
      `You are reviewing a loop: work an AI agent repeats on a schedule in this project. The loop is ${quoted}. You are not the agent that runs it, ` +
      `and you change nothing: you can only read (Read, Grep, Glob). The goal is a loop that is faster, uses fewer tokens and is more useful, so look for what a run ` +
      `wastes and what it gets wrong, not for things to praise.\n\n` +
      `How to do it: read the instructions below, then find and read what each run really uses in this project (the scripts, skills, config and code the ` +
      `instructions name, and what those call). After the manager's numbers comes evidence from this PC: what the loop's session did in its latest runs, ` +
      `tool by tool, and the project's recent commits. Set what the loop is told to do against what it did and the tokens it used.\n\n` +
      `Your whole reply must be one JSON object in the shape shown at the end, and nothing else: no words before or after it.\n\n${body}`
    );
  }
  return (
    `${review.by} asks for a review of your loop ${quoted} (Agent Manager Delux, Loops tab, review ${review.id}). The goal is a loop that is faster, ` +
    `uses fewer tokens and is more useful: be critical of your own runs, and look for what they waste.\n\n` +
    `How to do it: first say you've begun (agentctl loop review ${quoted} ${review.id} --start), and name the status Review. Then read what each run ` +
    `really uses in the project (the scripts, skills, config and code the instructions name, its logs and recent commits) and set what the loop is told ` +
    `to do against what your runs did. Don't change the loop or the code for this: only answer. Write the answer as JSON to a file in the shape shown at ` +
    `the end, then send it: agentctl loop review ${quoted} ${review.id} --file <file>\n\n${body}`
  );
}

/** Hands a review to the loop's own agent: into its session now when it takes messages; a run of the loop hands it over either way. */
async function reviewByLoopAgent(ctx: Ctx, loop: Loop, review: LoopReview, now: Date): Promise<{ review: LoopReview; delivery: string }> {
  const mine: LoopReview = { ...review, reviewer: 'loop' };
  const agent = await ctx.store.getAgent(loop.agentId);
  const refused = agent ? whyNoMessages(agent, now) : 'The agent that ran it is gone';
  if (agent && !refused) {
    await queueMessage(ctx, agent, reviewPrompt(loop, mine), review.by, `Review of the loop ${loop.name} asked by ${review.by}`);
    return { review: { ...mine, sentNow: true }, delivery: `Sent to the loop's session. It arrives if messages are on for ${loop.machine}; the loop's next run hands it over either way.` };
  }
  return { review: mine, delivery: `The loop's agent gets it at the loop's next run. (${refused})` };
}

const reviewOpen = (r: LoopReview) => !r.answer && !r.failed;

/** A review of the loop, asked now: the loop saved with it. */
async function startReview(ctx: Ctx, found: Loop, login: string, input: LoopReviewAskInput): Promise<{ loop: Loop; review: LoopReview; delivery: string }> {
  if ((found.reviews ?? []).some(reviewOpen)) throw new HttpError(409, 'A review of this loop is still waiting: cancel it first, or wait for its answer');
  const now = ctx.now();
  const at = now.toISOString();
  const others = await ctx.store.listLoops(MAX_LOOPS);
  // Its questions to the person still unanswered: a loop never waits on one.
  const asks = loopAsks(found, await ctx.store.listFeedbackFor(found.keyName));
  const findings = loopFindings(found, others, { asks, now: now.getTime() });
  const questions = [
    ...findings.map((f) => f.question),
    ...LOOP_REVIEW_QUESTIONS.filter((q) => input.questions.includes(q.id)).map((q) => q.text),
    ...(input.extra ? [maskSecrets(input.extra)] : []),
  ];
  // What came of the loop's earlier reviews: the reviewer starts from them, and may undo what didn't work.
  const earlier = earlierFromOutcomes(await loopReviewsWithOutcomes(ctx, found), loopReplyOf(found));
  let review: LoopReview = {
    id: randomUUID().slice(0, 8),
    by: login,
    askedAt: at,
    reviewer: input.byLoopAgent || found.kind !== 'claude-code' ? 'loop' : 'session',
    questions,
    findings,
    metrics: loopReviewMetrics(found),
    facts: maskSecrets(reviewFacts(found, others, now)),
    ...(earlier ? { earlier: maskSecrets(earlier) } : {}),
    launch: null,
    sentNow: false,
    deliveredAt: null,
    startedAt: null,
    failed: null,
    answeredAt: null,
    answer: null,
    problem: input.problem ? { key: input.problem.key, title: maskSecrets(input.problem.title) } : null,
  };
  let delivery = `A fresh session on ${found.machine} reviews it from the project's folder, read-only. It starts within a minute, when that PC next checks in.`;
  if (review.reviewer === 'session') review = { ...review, launch: { sentAt: null, status: null, reason: null } };
  else ({ review, delivery } = await reviewByLoopAgent(ctx, found, review, now));
  const loop: Loop = { ...found, reviews: [review, ...(found.reviews ?? [])].slice(0, LIMITS.loopReviewsKept), updatedAt: at };
  await ctx.store.putLoop(loop);
  return { loop, review, delivery };
}

/** POST /api/v1/loops/review {"id","questions","extra","byLoopAgent"}: the owner asks for a review of the loop. */
export const askLoopReview: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateLoopReviewAsk(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.id);
  const { loop, review, delivery } = await startReview(ctx, found, owner.login, input);
  return ok({ loop: (await view(ctx, [loop]))[0]!, review, delivery }, 201);
};

const withReview = (loop: Loop, review: LoopReview, at: string): Loop => ({ ...loop, reviews: (loop.reviews ?? []).map((r) => (r.id === review.id ? review : r)), updatedAt: at });

function reviewOr404(loop: Loop, id: string): LoopReview {
  const review = (loop.reviews ?? []).find((r) => r.id === id);
  if (!review) throw new HttpError(404, `No review ${id} on the loop "${loop.name}"`);
  return review;
}

/**
 * The reviews waiting for a PC's heartbeat to start a reviewer for; each is marked sent. One the PC
 * never started falls to the loop's own agent, and one that started and never answered has failed.
 * Past LOOP_REVIEWS_AT_ONCE on the PC, the rest are held until one of those ends.
 */
export async function reviewOrdersFor(ctx: Ctx, machine: string, test: boolean): Promise<LoopReviewOrder[]> {
  const now = ctx.now();
  const at = now.toISOString();
  const orders: LoopReviewOrder[] = [];
  const toStart = (l: Loop) => (l.reviews ?? []).find((r) => reviewOpen(r) && r.reviewer === 'session' && r.launch);
  const loops = (await ctx.store.listLoops(MAX_LOOPS)).filter((l) => l.machine === machine);
  // Started, or sent to the PC to start: each has one of its places.
  let going = loops.filter((l) => {
    const launch = toStart(l)?.launch;
    return launch && (launch.status === 'started' || (launch.status === null && launch.sentAt));
  }).length;
  for (const loop of loops) {
    const review = toStart(loop);
    if (!review?.launch) continue;
    const launch = review.launch;
    if (launch.status === 'started') {
      if (now.getTime() - Date.parse(review.startedAt ?? launch.sentAt ?? review.askedAt) > REVIEW_ANSWER_WAIT_MS && !test) {
        await ctx.store.putLoop(withReview(loop, { ...review, failed: `The reviewer on ${machine} started and gave no answer in ${REVIEW_ANSWER_WAIT_MS / 60_000} minutes` }, at));
      }
      continue;
    }
    if (launch.status !== null) continue;
    if (!launch.sentAt && going >= LOOP_REVIEWS_AT_ONCE) {
      if (!launch.heldAt && !test) await ctx.store.putLoop(withReview(loop, { ...review, launch: { ...launch, heldAt: at } }, at));
      continue;
    }
    // One that was held has the whole wait from when its turn came.
    const turnCame = Boolean(launch.heldAt && !launch.sentAt);
    if (!turnCame && now.getTime() - Date.parse(launch.heldAt ?? review.askedAt) > REVIEW_LAUNCH_WAIT_MS) {
      if (test) continue;
      const fallen = await reviewByLoopAgent(ctx, loop, { ...review, launch: { ...launch, status: 'failed', reason: `${machine} didn't start a reviewer in ${REVIEW_LAUNCH_WAIT_MS / 60_000} minutes` } }, now);
      await ctx.store.putLoop(withReview(loop, fallen.review, at));
      continue;
    }
    // Sent and not answered within a couple of beats: send it again.
    if (launch.sentAt && now.getTime() - Date.parse(launch.sentAt) < 3 * 60_000) continue;
    if (!launch.sentAt) going += 1;
    orders.push({ loop: loop.id, review: review.id, agentId: loop.agentId, name: loop.name, project: loop.project });
    if (!test) await ctx.store.putLoop(withReview(loop, { ...review, launch: { ...launch, sentAt: at, ...(turnCame ? { heldAt: at } : {}) } }, at));
  }
  return orders;
}

/** POST /api/v1/loops/review-launch, with a machine key: the PC started the reviewer, or couldn't (the loop's own agent is asked then). */
export const reviewLaunchAck: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateLoopReviewLaunch(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.loop);
  const review = reviewOr404(found, input.review);
  if (!reviewOpen(review) || review.reviewer !== 'session' || !review.launch) throw new HttpError(409, 'This review is not waiting for a reviewer to start');
  const now = ctx.now();
  const at = now.toISOString();
  const launch = { ...review.launch, status: input.status, reason: input.reason ? maskSecrets(input.reason) : null };
  const next = input.status === 'started' ? { ...review, launch, startedAt: at } : (await reviewByLoopAgent(ctx, found, { ...review, launch }, now)).review;
  await ctx.store.putLoop(withReview(found, next, at));
  return ok({ ok: true });
};

/** GET /api/v1/loops/review-job?loop=&review=, with a machine key: what the reviewer on the PC needs. */
export const loopReviewJob: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const params = query(req);
  const id = params.get('loop') ?? '';
  if (!LOOP_ID.test(id)) throw new HttpError(400, 'loop and review are required');
  const loop = await loopOr404(ctx, id);
  const review = reviewOr404(loop, params.get('review') ?? '');
  const body: LoopReviewJob = {
    review,
    prompt: reviewPrompt(loop, review),
    ...(await reviewerRunsOn(ctx, params.get('machine'))),
    loop: { id: loop.id, name: loop.name, agentId: loop.agentId, runs: loop.runs.map((r) => ({ agentId: r.agentId, startedAt: r.startedAt, endedAt: r.endedAt, idle: r.idle, note: r.note })) },
  };
  return ok(body);
};

/** The answer to the comment a suggestion was asked in. */
const loopReplyOf = (loop: Loop) => (s: OutcomeLoopSuggestion) => {
  const c = loop.comments.find((x) => x.id === s.commentId);
  return c ? { reply: c.reply, repliedAt: c.repliedAt } : null;
};

/** The loop's reviews, each suggestion with where it has got to (done once the tasks it was filed as are) and its effect on the loop since. */
async function loopReviewsWithOutcomes(ctx: Ctx, loop: Loop): Promise<LoopReview[]> {
  const reviews = loop.reviews ?? [];
  if (!reviews.some((r) => r.answer?.suggestions.some((s) => s.state === 'asked'))) return reviews;
  const tasks = loop.project ? await projectTasks(ctx, loop.project) : [];
  return withOutcomes(reviews, tasks, loopReplyOf(loop), (r, from, until) => loopSuggestionEffect(loop, r.metrics, from, until));
}

/** GET /api/v1/loops/reviews?id=<loop>: the loop's reviews in full (GET /loops leaves their answers out). */
export const loopReviews: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const id = query(req).get('id') ?? '';
  if (!LOOP_ID.test(id)) throw new HttpError(400, 'id is required: the loop');
  const loop = await loopOr404(ctx, id);
  return ok({ reviews: await loopReviewsWithOutcomes(ctx, loop) });
};

/** POST /api/v1/loops/review-cancel {"id","review"}: the owner takes a review off the loop (one still waiting, or an old one). */
export const cancelLoopReview: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { id?: unknown; review?: unknown };
  if (typeof raw?.id !== 'string' || !LOOP_ID.test(raw.id) || typeof raw.review !== 'string') throw new HttpError(400, 'id and review are required');
  const found = await loopOr404(ctx, raw.id);
  reviewOr404(found, raw.review);
  const loop: Loop = { ...found, reviews: (found.reviews ?? []).filter((r) => r.id !== raw.review), updatedAt: ctx.now().toISOString() };
  await ctx.store.putLoop(loop);
  return ok({ loop: (await view(ctx, [loop]))[0]! });
};

/** POST /api/v1/loops/review-answer, with a machine key: the reviewer began on a review, answers it, or gave up. */
export const answerLoopReview: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateLoopReviewAnswer(readJson(req, LOOP_REVIEW_MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.loop);
  const review = reviewOr404(found, input.review);
  const at = ctx.now().toISOString();
  const refs = (item: { refs?: string[] }) => (item.refs ? { refs: item.refs.map(maskSecrets) } : {});
  const mask = (item: LoopReviewItem): LoopReviewItem => ({ ...item, text: maskSecrets(item.text), ...refs(item) });
  const a = input.answer;
  let next: LoopReview = { ...review, deliveredAt: review.deliveredAt ?? (review.reviewer === 'loop' ? at : null), startedAt: review.startedAt ?? at };
  if (input.source) next.source = input.source;
  if (input.cost) next.cost = input.cost;
  if (input.refsDropped) next.refsDropped = input.refsDropped;
  if (a) {
    next = {
      ...next,
      failed: null,
      answeredAt: at,
      answer: {
        ...a,
        summary: maskSecrets(a.summary),
        working: a.working.map(mask),
        notWorking: a.notWorking.map(mask),
        issues: a.issues.map(mask),
        suggestions: a.suggestions.map((s) => ({ ...s, ...(s.title ? { title: maskSecrets(s.title) } : {}), text: maskSecrets(s.text), ...(s.why ? { why: maskSecrets(s.why) } : {}), ...(s.saves ? { saves: maskSecrets(s.saves) } : {}), ...refs(s) })),
        answers: a.answers.map((x) => ({ ...x, question: maskSecrets(x.question), answer: maskSecrets(x.answer), ...refs(x) })),
        ...(a.instructions ? { instructions: maskSecrets(a.instructions) } : {}),
      },
    };
  } else if (input.failed) next = { ...next, failed: maskSecrets(input.failed) };
  await ctx.store.putLoop(withReview(found, next, at));
  if (a) await ctx.store.addEvents([loopEvent(found.agentId, `A review of the loop ${found.name} was answered`, at, loopPage(publicOrigin(req, ctx.env), found.id), found.id)]);
  const body: WriteResponse<LoopReview> = { ok: true, test: false, stored: next, warnings: result.warnings };
  return ok(body);
};

/** Asks the loop's agent to do one suggestion of a review: a comment on the loop, whose reply says it's done. Not saved here. */
async function askSuggestion(ctx: Ctx, found: Loop, review: LoopReview, index: number, login: string, now: Date): Promise<{ loop: Loop; review: LoopReview; delivery: string }> {
  const at = now.toISOString();
  const suggestion = review.answer!.suggestions[index]!;
  const text =
    `From the review of ${review.answeredAt?.slice(0, 10) ?? 'this loop'}, please do this:\n\n${suggestion.text}` +
    `${suggestion.why ? `\n\nWhy: ${suggestion.why}` : ''}${suggestion.saves ? `\nIt should save: ${suggestion.saves}` : ''}` +
    `${suggestion.refs?.length ? `\nWhere: ${suggestion.refs.join(', ')}` : ''}` +
    `${suggestion.undoes ? `\nIt undoes suggestion ${suggestion.undoes} of an earlier review.` : ''}` +
    `\n\nCheck it against the code first; if it turns out wrong or not worth it, say why instead. ${SUGGESTION_DONE_ASK}`;
  const posted = await postOwnerComment(ctx, found, login, text.slice(0, LIMITS.loopCommentLength), now);
  // It names its review, so the review's comments fold into one line on the Loops tab.
  const loop = { ...posted.loop, comments: posted.loop.comments.map((c) => (c.id === posted.comment.id ? { ...c, review: review.id } : c)) };
  const next = withSuggestion(review, index, { ...suggestion, state: 'asked', stateAt: at, commentId: posted.comment.id });
  return { loop: withReview(loop, next, at), review: next, delivery: posted.delivery };
}

const withSuggestion = (review: LoopReview, index: number, changed: LoopReviewSuggestion): LoopReview => ({
  ...review,
  answer: { ...review.answer!, suggestions: review.answer!.suggestions.map((s, i) => (i === index ? changed : s)) },
});

/** GET /api/v1/loops/suggestion-titles, with a machine key: the waiting suggestions with no short title. */
export const untitledSuggestions: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const suggestions: UntitledSuggestion[] = (await ctx.store.listLoops(MAX_LOOPS)).flatMap((l) =>
    (l.reviews ?? []).flatMap((r) =>
      (r.answer?.suggestions ?? []).flatMap((s, index) => (s.state || s.title ? [] : [{ loop: l.id, name: l.title ?? l.name, project: l.project, review: r.id, index, text: s.text }])),
    ),
  );
  return ok({ suggestions });
};

/** POST /api/v1/loops/suggestion-titles {"titles"}, with a machine key: gives waiting suggestions a short title. One decided or gone meanwhile is left out. */
export const titleSuggestions: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const titles = (readJson(req, MAX_BODY) as { titles?: unknown } | null)?.titles;
  const valid = (t: Partial<SuggestionTitle> | null): t is SuggestionTitle =>
    typeof t?.loop === 'string' && LOOP_ID.test(t.loop) && typeof t.review === 'string' && Number.isInteger(t.index) && typeof t.title === 'string' && !!t.title.trim() && t.title.trim().length <= 80;
  if (!Array.isArray(titles) || !titles.length || !titles.every(valid)) throw new HttpError(400, 'titles is required: each with loop, review, index and a title of at most 80 characters');
  let set = 0;
  for (const id of new Set(titles.map((t) => t.loop))) {
    const loop = await ctx.store.getLoop(id);
    if (!loop) continue;
    let here = 0;
    const reviews = (loop.reviews ?? []).map((r) => {
      if (!r.answer) return r;
      const suggestions = r.answer.suggestions.map((s, i) => {
        const t = s.state ? undefined : titles.find((x) => x.loop === id && x.review === r.id && x.index === i);
        if (!t) return s;
        here++;
        return { ...s, title: maskSecrets(t.title.trim()) };
      });
      return { ...r, answer: { ...r.answer, suggestions } };
    });
    if (here) await ctx.store.putLoop({ ...loop, reviews });
    set += here;
  }
  return ok({ set });
};

/**
 * POST /api/v1/loops/approve-suggestions {"ids"}: the owner approves every suggestion still waiting
 * on these loops' reviews at once, each as its Do it would.
 */
export const approveAllSuggestions: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, MAX_BODY) as { ids?: unknown } | null;
  const ids = raw?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_LOOPS || !ids.every((id): id is string => typeof id === 'string' && LOOP_ID.test(id))) {
    throw new HttpError(400, 'ids is required: the loops whose suggestions to approve');
  }
  const now = ctx.now();
  const body: LoopApproveAllResponse = { approved: 0, loops: 0 };
  for (const id of new Set(ids)) {
    let loop = await ctx.store.getLoop(id);
    if (!loop) continue;
    let asked = 0;
    // Oldest review first, so its agent reads them in the order they were made.
    for (const { id: reviewId } of [...(loop.reviews ?? [])].sort((a, b) => a.askedAt.localeCompare(b.askedAt))) {
      let review: LoopReview = reviewOr404(loop, reviewId);
      for (const [i, s] of (review.answer?.suggestions ?? []).entries()) {
        if (s.state) continue;
        ({ loop, review } = await askSuggestion(ctx, loop, review, i, owner.login, now));
        asked++;
      }
    }
    if (!asked) continue;
    // Saved loop by loop: one that fails later leaves these asked for once.
    await ctx.store.putLoop(loop);
    body.approved += asked;
    body.loops++;
  }
  return ok(body);
};

/**
 * POST /api/v1/loops/review-suggestion {"id","review","index","action"}: the owner asks the loop's
 * agent to do a suggestion (a comment on the loop, whose reply says it's done), skips it, or takes
 * that back.
 */
export const actOnReviewSuggestion: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateLoopReviewSuggestion(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.id);
  const review = reviewOr404(found, input.review);
  const suggestion = review.answer?.suggestions[input.index];
  if (!review.answer || !suggestion) throw new HttpError(404, 'No such suggestion on this review');
  const now = ctx.now();
  const at = now.toISOString();
  let loop: Loop;
  let delivery = '';
  if (input.action === 'do') {
    if (suggestion.state === 'asked') throw new HttpError(409, 'The agent was already asked to do this one');
    ({ loop, delivery } = await askSuggestion(ctx, found, review, input.index, owner.login, now));
  } else {
    const changed: LoopReviewSuggestion = { ...suggestion };
    if (input.action === 'skip') Object.assign(changed, { state: 'skipped', stateAt: at });
    else {
      delete changed.state;
      delete changed.stateAt;
      delete changed.commentId;
    }
    loop = withReview(found, withSuggestion(review, input.index, changed), at);
  }
  await ctx.store.putLoop(loop);
  return ok({ loop: (await view(ctx, [loop]))[0]!, reviews: await loopReviewsWithOutcomes(ctx, loop), delivery });
};

/** POST /api/v1/loops/delete {"id"}: the owner removes a loop and its history. */
/**
 * POST /api/v1/loops/resume: the owner asks to resume a loop whose session is gone. Its PC's
 * heartbeat reopens that session, in its own folder, and asks it to carry on the loop. With
 * `restart`, a session still open is ended first, between runs, so it reopens with the loop's settings.
 * With `fresh`, whatever is left of its session is closed and a new one takes the loop over.
 */
/**
 * An order to the loop's PC to reopen its session with the loop's settings: a stopped one now, an
 * open one (restart) at a quiet moment between its runs, unless force says now.
 */
export async function resumeFor(ctx: Ctx, found: Loop, login: string, at: string, open: boolean, force: boolean, fresh = false): Promise<LoopResume> {
  const picked = await subscriptionFor(ctx, found.machine);
  // Every plan its PC has is at its cap: it fails now, with why, and no order goes to the PC.
  if ('error' in picked) return { at, by: login, machine: found.machine, agentId: found.agentId, sentAt: null, status: 'failed', reason: picked.error, ...(fresh ? { fresh: true } : {}) };
  const subscription = picked.id;
  return { at, by: login, machine: found.machine, agentId: found.agentId, sentAt: null, status: null, reason: null, subscription, ...(open ? { restart: true } : {}), ...(open && force ? { force: true } : {}), ...(fresh ? { fresh: true } : {}) };
}

/** The loop with a resume asked for. One that failed at once had no account with room: it's resumed when there is. */
export function withResume(loop: Loop, resume: LoopResume): Loop {
  return { ...(resume.status === 'failed' ? withLimit(loop, resume.at, 'limit', null, resume.fresh) : loop), resume };
}

export const resumeLoop: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { id?: unknown; cancel?: unknown; restart?: unknown; force?: unknown; fresh?: unknown };
  if (typeof raw?.id !== 'string' || !LOOP_ID.test(raw.id)) throw new HttpError(400, 'id is required: the loop to resume');
  const found = await loopOr404(ctx, raw.id);
  const at = ctx.now().toISOString();
  let loop: Loop;
  if (raw.cancel === true) loop = { ...found, resume: null, limited: null, updatedAt: at };
  else {
    const fresh = raw.fresh === true;
    const agent = await ctx.store.getAgent(found.agentId);
    // An open session is restarted only when asked to (to take the loop's settings), and between
    // runs, unless the owner says now (force): what it's doing then is cut off. A failed or lost
    // one isn't running the loop, whatever its window does: it resumes like one that ended.
    const state = agent ? effectiveState(agent, ctx.now().getTime()) : 'stopped';
    const open = isRunning(state);
    if (open && raw.restart !== true && !fresh) throw new HttpError(409, 'Its session is still open: comment on the loop instead, and it reads that at its next run');
    if (found.kind !== 'claude-code') throw new HttpError(409, 'Only loops run by Claude Code sessions can be resumed from here');
    // Unless it reported closing, its PC may still have it open: the order is then a restart, so
    // the PC ends what's left of it first rather than refusing.
    const resume = await resumeFor(ctx, found, owner.login, at, state !== 'stopped' || fresh, raw.force === true, fresh);
    loop = { ...withResume(found, resume), paused: open && !fresh ? found.paused : false, updatedAt: at };
  }
  await ctx.store.putLoop(loop);
  return ok({ loop: (await view(ctx, [loop]))[0]! });
};

/**
 * POST /api/v1/loops/run-now {"id"}, as the owner: a loop waiting between runs runs now. Its session
 * is asked, in a message, to start its next run as at a scheduled wake-up; its schedule stays as it
 * was. Needs messages on for its PC (agentctl install --allow-messages).
 */
export const runLoopNow: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { id?: unknown };
  if (typeof raw?.id !== 'string' || !LOOP_ID.test(raw.id)) throw new HttpError(400, 'id is required: the loop to run');
  const found = await loopOr404(ctx, raw.id);
  if (found.paused) throw new HttpError(409, "It's paused: resume it first");
  if (found.runs[0] && !found.runs[0].endedAt) throw new HttpError(409, 'A run is going now');
  const now = ctx.now();
  const agent = await ctx.store.getAgent(found.agentId);
  if (!agent || agent.state === 'stopped') throw new HttpError(409, 'Its session has ended: resume it instead');
  const refused = whyNoMessages(agent, now);
  if (refused) throw new HttpError(409, `Can't reach its session: ${refused}`);
  const delivery = `Asked its session on ${found.machine} to run it now: the run shows here when it starts.`;
  if (found.idleStop) {
    // It has no schedule: this starts it again.
    const asked = { ...(await askToRun(ctx, found, agent, owner.login, `${owner.login} asked for a run of your loop "${found.name}" now (Agent Manager Delux, Loops tab).`, `Run now: the loop ${found.name}, asked by ${owner.login}`, true)), updatedAt: now.toISOString() };
    await ctx.store.putLoop(asked);
    return ok({ loop: (await view(ctx, [asked]))[0]!, delivery });
  }
  const every = found.cadenceSeconds ? ` --every ${cadenceFlag(found.cadenceSeconds)}` : '';
  const message =
    `${owner.login} asked for a run of your loop "${found.name}" now (Agent Manager Delux, Loops tab). ` +
    `Start its next run now, as at a scheduled wake-up: agentctl loop run "${found.name}"${every}, and do what it prints. ` +
    `Keep the loop's schedule as it is.`;
  await queueMessage(ctx, agent, message, owner.login, `Run now: the loop ${found.name}, asked by ${owner.login}`);
  return ok({ loop: (await view(ctx, [found]))[0]!, delivery });
};

/**
 * POST /api/v1/loops/resume-ack, with a machine key: the PC says whether it reopened the session,
 * or (waiting) what a restart still waits for, so the card can say.
 */
export const resumeLoopAck: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = readJson(req, 4096) as Partial<LoopResumeAckInput> | null;
  if (typeof raw?.loop !== 'string' || !LOOP_ID.test(raw.loop) || typeof raw.machine !== 'string' || (raw.status !== 'opened' && raw.status !== 'failed' && raw.status !== 'waiting')) {
    throw new HttpError(400, 'Give loop, machine and status (opened, failed or waiting)');
  }
  const found = await loopOr404(ctx, raw.loop);
  if (!found.resume || found.resume.machine !== raw.machine) throw new HttpError(409, 'No resume of this loop is waiting for this PC');
  const reason = typeof raw.reason === 'string' ? maskSecrets(raw.reason.slice(0, 300)) : null;
  const at = ctx.now().toISOString();
  if (raw.status === 'waiting') {
    // Only while it's still to do: a late word doesn't undo what the PC said it did.
    if (found.resume.status !== null) return ok({ ok: true });
    await ctx.store.putLoop({ ...found, resume: { ...found.resume, waiting: { reason: reason ?? 'its session is busy', at } }, updatedAt: at });
    return ok({ ok: true });
  }
  // The session reopened with the settings the order carried: applied, unless they changed since it was sent.
  const sent = found.resume.sentAt;
  const applied = raw.status === 'opened' && found.runSettingsAt && sent && sent >= found.runSettingsAt ? { runSettingsAppliedAt: at } : {};
  // The subscription it opened on: the order's (main for older resumes, which had none).
  const subscriptionNow = raw.status === 'opened' ? { subscriptionNow: { id: found.resume.subscription ?? MAIN_SUBSCRIPTION, at, auto: Boolean(found.resume.auto) } } : {};
  // Open again, on an account with room: no limit holds it now. Stopped at one again, it's marked again.
  const limited = raw.status === 'opened' ? { limited: null } : {};
  const loop: Loop = { ...found, ...applied, ...subscriptionNow, ...limited, resume: { ...found.resume, status: raw.status, reason, waiting: null }, updatedAt: at };
  await ctx.store.putLoop(loop);
  return ok({ ok: true });
};

/** A restart stops waiting for a session stopped on a prompt (Agent.state "waiting") this long into its request. */
const STUCK_ON_PROMPT_MS = 30 * 60_000;

/**
 * The resume orders waiting for a PC's heartbeat; each is marked sent. Orders past LOOP_RESUME_WAIT_MS
 * (a restart's, LOOP_RESTART_WAIT_MS) are given up. `back`: the PC was off or asleep until this
 * beat, so that time doesn't count, up to LOOP_RESUME_KEEP_MS.
 */
export async function resumeOrdersFor(ctx: Ctx, machine: string, test: boolean, back = false): Promise<LoopResumeOrder[]> {
  const now = ctx.now();
  const orders: LoopResumeOrder[] = [];
  for (const loop of await ctx.store.listLoops(MAX_LOOPS)) {
    let r = loop.resume;
    if (!r || r.machine !== machine || r.status !== null) continue;
    if (back && now.getTime() - Date.parse(r.at) < LOOP_RESUME_KEEP_MS) {
      r = { ...r, since: now.toISOString(), sentAt: null };
      if (!test) await ctx.store.putLoop({ ...loop, resume: r });
    }
    // Sent and not answered within a couple of beats: send it again, until it's given up. A
    // restart isn't answered until its session has a quiet moment, so it's sent again meanwhile.
    if (r.sentAt && now.getTime() - Date.parse(r.sentAt) < 3 * 60_000) continue;
    const wait = r.restart ? LOOP_RESTART_WAIT_MS : LOOP_RESUME_WAIT_MS;
    if (now.getTime() - Date.parse(r.since ?? r.at) > wait) {
      const reason = r.restart
        ? `${machine} didn't restart it within ${wait / 60_000} minutes: its session may have stayed busy, or agentctl there may be out of date`
        : `${machine} didn't take it within ${wait / 60_000} minutes: is a session open there, and agentctl up to date?`;
      if (!test) await ctx.store.putLoop({ ...loop, resume: { ...r, status: 'failed', reason } });
      continue;
    }
    if (r.restart && !r.force) {
      // Only between runs: a request still going is left to finish. One stopped on a prompt for a
      // while isn't going anywhere: nobody is answering it, and a loop doesn't wait on the person.
      const agent = await ctx.store.getAgent(r.agentId);
      const stuck = agent?.state === 'waiting' && agent.turn?.startedAt && now.getTime() - Date.parse(agent.turn.startedAt) > STUCK_ON_PROMPT_MS;
      if (agent && !stuck && agent.state !== 'stopped' && (agent.state === 'working' || agent.turn?.outcome === 'running')) continue;
    }
    orders.push({
      loop: loop.id,
      agentId: r.agentId,
      name: loop.name,
      cadenceSeconds: settleWanted(loop).cadenceSeconds,
      runSettings: loop.runSettings ?? null,
      ...(r.restart ? { restart: true } : {}),
      ...(r.subscription !== undefined ? { subscription: r.subscription } : {}),
      ...(r.force ? { force: true } : {}),
      ...(r.fresh ? { fresh: true } : {}),
      ...(r.compact ? { compact: true } : {}),
    });
    if (!test) await ctx.store.putLoop({ ...loop, resume: { ...r, sentAt: now.toISOString() } });
  }
  return orders;
}

export const deleteLoop: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { id?: unknown };
  if (typeof raw?.id !== 'string' || !LOOP_ID.test(raw.id)) throw new HttpError(400, 'id is required: the loop to delete');
  await ctx.store.deleteLoop(raw.id);
  return ok({ ok: true });
};

/**
 * A report tagged with a loop adds to it: its tokens, its finished work, and the end of its run
 * when the request ends. Best effort: a loop that's gone is skipped, and the report still counts.
 */
export async function countForLoop(
  ctx: Ctx,
  id: string,
  agent: Agent,
  what: { usage?: TokenUsage[]; manager?: ManagerUsage | null; engine?: RunEngine; result?: WorkResult | null; sub?: SubagentReport | null; ended: boolean; end?: LoopRunEnd; at: string; storyNamed?: boolean },
): Promise<Loop | null> {
  if (!what.usage?.length && !what.manager && !what.engine && !what.result && !what.sub?.finished && !what.ended && !what.storyNamed) return null;
  const found = await ctx.store.getLoop(id);
  if (!found) return null;
  let loop = found;
  const [latest, ...rest] = loop.runs;
  if (what.usage?.length) {
    loop = { ...loop, usageTotals: mergeUsage(loop.usageTotals, what.usage) };
    if (latest) loop = { ...loop, runs: [{ ...latest, usage: mergeUsage(latest.usage, what.usage) }, ...rest] };
    // By day too, so the Tasks tab can weigh a loop's tokens against the tasks it closed in any period.
    const tokens = what.usage.reduce((sum, u) => sum + totalTokens(u), 0);
    if (tokens > 0) loop = countDay(loop, what.at, (d) => ({ ...d, tokens: (d.tokens ?? 0) + tokens }));
  }
  // What Agent Manager Delux itself added to those tokens, and the sub-agent's that sent them.
  loop = withSubagentOn(loop, what.usage, what.sub);
  const [counting, ...earlier] = loop.runs;
  const counted = counting ? withManagerUsage(counting, what.manager) : undefined;
  if (counting && counted !== counting) loop = { ...loop, runs: [counted!, ...earlier] };
  // What the run's replies ran at: each model and effort once, in the order seen.
  const engine = what.engine;
  const [open, ...others] = loop.runs;
  if (engine && open && !(open.engines ?? []).some((e) => e.model === engine.model && e.effort === engine.effort)) {
    loop = { ...loop, runs: [{ ...open, engines: [...(open.engines ?? []), engine].slice(-6) }, ...others] };
  }
  if (what.result) loop = addResult(loop, what.result, agent.id, what.at, false);
  // The task its session went on to (a story with another key), on the run it's in.
  const [current, ...past] = loop.runs;
  const onTask = loop.project && !agent.parentId && current ? runTaskOf(agent, current) : null;
  if (onTask && current && !current.endedAt && current.task !== onTask) loop = { ...loop, runs: [{ ...current, task: onTask }, ...past] };
  // The request ended: so did the run, unless the agent already said so. Sub-agents finish inside a run.
  // A final message that ended the run ("Run: ..." or "Idle: ...") ends it as agentctl loop end does.
  if (what.ended && !agent.parentId) {
    loop = what.end ? followRuns(closeRun(loop, what.at, what.end.note, what.end.idle), what.at) : closeRun(loop, what.at, undefined, undefined, true);
  }
  await ctx.store.putLoop({ ...loop, updatedAt: what.at });
  return loop;
}

/** A sub-agent's report: whether it says the sub-agent finished, and how long it took then. */
export interface SubagentReport {
  finished: boolean;
  seconds: number;
}

/** The loop with a sub-agent's report counted on its latest run (withSubagent). */
export function withSubagentOn(loop: Loop, usage: TokenUsage[] | undefined, sub: SubagentReport | null | undefined): Loop {
  const [run, ...rest] = loop.runs;
  if (!run || !sub) return loop;
  const next = withSubagent(run, usage ?? [], sub.finished, sub.seconds);
  return next === run ? loop : { ...loop, runs: [next, ...rest] };
}

/**
 * The loop with a report of finished work counted: on its list, and on its latest run, `after` its
 * request when its session or a sub-agent sent it once the request had ended.
 */
export function addResult(loop: Loop, result: WorkResult, agentId: string, at: string, after: boolean): Loop {
  // A title that's only the loop's name ("Task loop") gives way to what its summary says was done.
  const done = { at, agentId, title: reportTitle(result.title, result.summary, [loop.name, loop.title]), commitUrl: result.commitUrl };
  let next: Loop = { ...loop, results: [done, ...loop.results].slice(0, LIMITS.loopResultsKept), resultCount: loop.resultCount + 1 };
  const [run, ...others] = next.runs;
  if (run) next = { ...next, runs: [{ ...run, results: run.results + 1, ...(after ? { afterResults: (run.afterResults ?? 0) + 1 } : {}) }, ...others] };
  return next;
}

/**
 * POST /api/v1/loops/ask-why {"id","problem":{"key","title"},"question"}, as the owner: asks about a
 * problem the Loops tab flagged. The loop's own agent is asked when its session takes messages (a
 * comment it answers with agentctl loop reply); otherwise a fresh read-only session looks into it.
 * Either way the answer is tagged with the problem, so it shows on it.
 */
export const askWhy: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, MAX_BODY) ?? {}) as Record<string, unknown>;
  const id = typeof raw.id === 'string' && LOOP_ID.test(raw.id) ? raw.id : null;
  const p = raw.problem as Record<string, unknown> | undefined;
  const question = typeof raw.question === 'string' ? raw.question.trim() : '';
  if (!id || !p || typeof p.key !== 'string' || typeof p.title !== 'string' || !p.key.trim() || p.key.length > 200 || !p.title.trim() || p.title.length > 120 || !question) {
    throw new HttpError(400, 'id, problem {key, title} and question are required');
  }
  const problem: LoopReviewProblem = { key: p.key.trim(), title: maskSecrets(p.title.trim()) };
  const text = question.slice(0, LIMITS.loopCommentLength);
  const found = await loopOr404(ctx, id);
  const now = ctx.now();
  const agent = await ctx.store.getAgent(found.agentId);
  // A session stopped on a prompt takes a message only after the prompt: the question would wait behind it.
  const atPrompt = agent && effectiveState(agent, now.getTime()) === 'waiting' ? 'Its session is stopped on a prompt, so a question posted into it would wait behind that' : null;
  const refused = agent ? (atPrompt ?? whyNoMessages(agent, now)) : 'The agent that ran it is gone';
  if (!refused) {
    const { loop, comment } = await postOwnerComment(ctx, found, owner.login, text, now, problem);
    await ctx.store.putLoop(loop);
    return ok({ loop: (await view(ctx, [loop]))[0]!, via: 'agent', comment, delivery: `Asked the loop's agent in its session: its answer shows here.` }, 201);
  }
  if (found.kind !== 'claude-code') throw new HttpError(409, `Can't ask: ${refused}, and only a Claude Code loop can be looked into by a fresh session`);
  if ((found.reviews ?? []).some(reviewOpen)) throw new HttpError(409, 'A review of this loop is still waiting: cancel it first, or wait for its answer');
  const { loop, review } = await startReview(ctx, found, owner.login, { id, questions: [], extra: text, problem });
  return ok({ loop: (await view(ctx, [loop]))[0]!, via: 'session', review, delivery: `${refused}, so a fresh read-only session on ${found.machine} looks into it instead: its answer shows here.` }, 201);
};

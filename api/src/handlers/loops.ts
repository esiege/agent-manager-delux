// Loops: work an agent repeats on a schedule. The agent says when each run starts and ends, with
// a machine key; the Loops tab shows each loop's timer, runs, tokens and finished work, and lets
// the owner edit its instructions, ask for another cadence, pause it and comment on it.
// The manager holds the instructions: the agent gets the latest at the start of every run, along
// with the comments it hasn't seen.

import { createHash, randomUUID } from 'node:crypto';
import {
  LIMITS,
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
  LOOP_REVIEW_QUESTIONS,
  type LoopReview,
  type LoopReviewItem,
  validateLoopReviewAnswer,
  validateLoopReviewAsk,
  type LoopResumeAckInput,
  type LoopResumeOrder,
  effectiveState,
  loopJobEnd,
  loopJobStretches,
  validateLoopJob,
  type LoopJob,
  maskSecrets,
  mergeUsage,
  validateLoopComment,
  validateLoopEnd,
  validateLoopStatus,
  validateLoopReply,
  validateLoopRun,
  validateLoopSet,
  validateLoopUpdate,
  type Agent,
  type AgentEvent,
  type Loop,
  type LoopComment,
  type LoopCommentResponse,
  type LoopDay,
  type LoopRun,
  type LoopRunDetailResponse,
  type LoopRunResponse,
  type LoopView,
  type LoopsResponse,
  type TokenUsage,
  type WorkResult,
  type WriteResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, fail, ok, publicOrigin, query, readJson, type Ctx, type Handler } from '../http';
import { preview, queueMessage, whyNoMessages } from './messages';

const MAX_LOOPS = 500;
const MAX_BODY = 64 * 1024;
/** A review's answer: many points, each with references, and perhaps whole instructions. */
const LOOP_REVIEW_MAX_BODY = 256 * 1024;

/** One loop per project (or agent, without one) and name, whatever their case. */
export function loopId(project: string | null, agentName: string, name: string): string {
  const owner = (project ?? `agent:${agentName}`).trim().toLowerCase();
  return createHash('sha256').update(`loop\n${owner}\n${name.trim().toLowerCase()}`).digest('hex').slice(0, 32);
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
  return loop;
}

/** The loop with new instructions, counted as a new revision when they differ. */
function withInstructions(loop: Loop, text: string, by: 'agent' | 'owner', at: string): Loop {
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
function countDay(loop: Loop, at: string, add: (day: LoopDay) => LoopDay): Loop {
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
  // What it said it was doing ends with the run.
  const next = settleStatus({ ...loop, runs: [run, ...rest], idleCount: loop.idleCount + becameIdle }, latest.endedAt ?? at);
  const counted = ran || becameIdle ? countDay(next, run.endedAt!, (d) => ({ ...d, runSeconds: d.runSeconds + ran, idleRuns: Math.max(0, d.idleRuns + becameIdle) })) : next;
  return countJobs(counted, at);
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
 * When a status named now starts: the first one an open run names covers the run from its start
 * (the agent was already at it before it said so); any other starts now.
 */
function statusSince(loop: Loop, at: string): string {
  const run = loop.runs[0];
  if (!run || run.endedAt || loop.status || (run.segments ?? []).length > 0 || Object.keys(run.statusSeconds ?? {}).length > 0) return at;
  const from = run.resumedAt ?? run.startedAt;
  return from < at ? from : at;
}

/**
 * A loop on auto asks for the cadence its runs take, when that's far enough from the one it runs at
 * (a quarter off, and at least a minute) to be worth the agent rescheduling.
 */
function followRuns(loop: Loop, at: string): Loop {
  if (!loop.autoCadence) return loop;
  const fit = autoCadenceSeconds(loop.runs);
  if (fit === null) return loop;
  const now = loop.cadenceSeconds;
  const close = now !== null && Math.abs(fit - now) < Math.max(60, now * 0.25);
  return askCadence(loop, { ...loop, wantedCadenceSeconds: close ? null : fit }, at, 'auto');
}

const lastCadenceStep = (c: CadenceChange) => c.steps[c.steps.length - 1]!.step;

function withCadenceStep(loop: Loop, step: CadenceStep): Loop {
  const c = loop.cadenceChange!;
  return { ...loop, cadenceChange: { ...c, steps: [...c.steps, step].slice(-LIMITS.loopCadenceStepsKept) } };
}

/** A cadence newly asked for starts its steps; one taken back before the agent rescheduled drops them. */
function askCadence(before: Loop, loop: Loop, at: string, by: CadenceChange['by']): Loop {
  const want = loop.wantedCadenceSeconds;
  if (want === before.wantedCadenceSeconds) return loop;
  if (!want) {
    const c = loop.cadenceChange;
    return c && !c.steps.some((s) => s.step === 'rescheduled') ? { ...loop, cadenceChange: null } : loop;
  }
  return { ...loop, cadenceChange: { seconds: want, fromSeconds: loop.cadenceSeconds, by, steps: [{ step: 'asked', at }] } };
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
 * A new run after the agent rescheduled: on time when it came within the cadence (from the end of
 * the run before, or the rescheduling if later), late otherwise. Late is checked again each run.
 */
function checkCadence(loop: Loop, prev: LoopRun | undefined, startedAt: string): { loop: Loop; late?: { seconds: number; gapSeconds: number } } {
  const c = loop.cadenceChange;
  if (!c || !prev || loop.paused) return { loop };
  const last = lastCadenceStep(c);
  if (last !== 'rescheduled' && last !== 'late') return { loop };
  const rescheduled = [...c.steps].reverse().find((s) => s.step === 'rescheduled')!.at;
  const prevEnd = prev.endedAt ?? prev.startedAt;
  const from = prevEnd > rescheduled ? prevEnd : rescheduled;
  if (startedAt <= from) return { loop };
  const gap = Math.round((Date.parse(startedAt) - Date.parse(from)) / 1000);
  const note = `The next run came ${gapText(gap)} after`;
  if (gap <= cadenceAllowedGapSeconds(c.seconds)) return { loop: withCadenceStep(loop, { step: 'onTime', at: startedAt, note }) };
  const late = { seconds: c.seconds, gapSeconds: gap };
  const step: CadenceStep = { step: 'late', at: startedAt, note: `${note}, not ${gapText(c.seconds)}: its schedule didn't change` };
  // Late again: the one step says so, with the latest gap.
  if (last === 'late') return { loop: { ...loop, cadenceChange: { ...c, steps: [...c.steps.slice(0, -1), step] } }, late };
  return { loop: withCadenceStep(loop, step), late };
}

/** The loop with the status a run started in by default taken away, uncounted: the run named one, or had nothing to do. */
const dropAuto = (loop: Loop): Loop => (loop.status?.auto ? { ...loop, status: null } : loop);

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

/** Ends the status the loop is in, counting the time it spent in it. */
function settleStatus(loop: Loop, at: string): Loop {
  const status = loop.status;
  if (!status) return loop;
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
        segments: segments.length < LIMITS.loopSegmentsKept ? [...segments, { name, from: status.since, to: at }] : segments,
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

async function view(ctx: Ctx, loops: Loop[]): Promise<LoopView[]> {
  const now = ctx.now().getTime();
  const ids = [...new Set(loops.map((l) => l.agentId))];
  const agents = new Map((await Promise.all(ids.map((id) => ctx.store.getAgent(id)))).map((a, i) => [ids[i]!, a]));
  return loops.map((l) => {
    const agent = agents.get(l.agentId);
    return { ...l, agentState: agent ? effectiveState(agent, now) : null };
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
  const id = loopId(project, agent.name, input.name);
  const existing = await ctx.store.getLoop(id);
  const at = ctx.now().toISOString();

  let loop: Loop = existing ?? {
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
    createdAt: at,
    updatedAt: at,
  };
  // The agent's instructions are kept only until there are some: after that the manager's are the ones in force.
  if (input.instructions && !loop.instructions) loop = withInstructions(loop, input.instructions, 'agent', at);
  // A cadence asked for is handed over with this run's answer.
  if (loop.cadenceChange && loop.wantedCadenceSeconds === loop.cadenceChange.seconds && lastCadenceStep(loop.cadenceChange) === 'asked') {
    loop = withCadenceStep(loop, { step: 'seen', at });
  }
  if (input.cadenceSeconds !== undefined) {
    loop = { ...loop, cadenceSeconds: input.cadenceSeconds, wantedCadenceSeconds: loop.wantedCadenceSeconds === input.cadenceSeconds ? null : loop.wantedCadenceSeconds };
    loop = confirmCadence(loop, at);
  }
  let cadenceLate: LoopRunResponse['cadenceLate'];
  // Within this much of a run's start, its agent coming back is the same run, and its turn started in it.
  const cycleMs = (loop.cadenceSeconds ?? DEFAULT_CYCLE_SECONDS) * 1000 * 0.8;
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
      const pieces = without([Date.parse(away.from), Date.parse(away.to)], jobs).filter(([f, t]) => t - f >= 1000);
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
      loop = closeRun(loop, await lastActive(ctx, loop, open, cutoff, at));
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
  // The status it starts in; a run carried on keeps the one it's in unless it names another.
  const startStatus = input.status ? maskSecrets(input.status) : null;
  if (startStatus && loop.status && (loop.status.name !== startStatus || loop.status.auto)) {
    loop = settleStatus(dropAuto(loop), at);
    runs = loop.runs;
  }
  // Named none, it starts in the default, which the first status it names replaces.
  const status = startStatus
    ? loop.status?.name === startStatus
      ? loop.status
      : { name: startStatus, since: statusSince({ ...loop, runs }, at) }
    : (loop.status ?? { name: LOOP_STATUS_DEFAULT, since: run.resumedAt ?? run.startedAt, auto: true });
  const waiting = loop.comments.filter((c) => !c.deliveredAt);
  // Reviews not handed over yet, oldest first: this run hands them over.
  const reviewsWaiting = (loop.reviews ?? []).filter((r) => !r.deliveredAt && !r.answer).reverse();
  if (reviewsWaiting.length) loop = { ...loop, reviews: (loop.reviews ?? []).map((r) => (!r.deliveredAt && !r.answer ? { ...r, deliveredAt: at } : r)) };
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
    // Running again is what resuming was for.
    resume: null,
    comments: loop.comments.map((c) => (c.deliveredAt ? c : { ...c, deliveredAt: at })),
    status,
    updatedAt: at,
  };
  const loopUrl = loopPage(publicOrigin(req, ctx.env), id);
  const body: LoopRunResponse = {
    ok: true,
    test: Boolean(input.test),
    stored: loop,
    runId: run.id,
    loopUrl,
    instructionsChanged,
    comments: waiting,
    ...(cadenceLate ? { cadenceLate } : {}),
    ...(reviewsWaiting.length ? { reviews: reviewsWaiting.map((r) => ({ id: r.id, prompt: reviewPrompt(loop, r) })) } : {}),
    warnings: result.warnings,
  };
  if (input.test) return ok(body);
  await ctx.store.putLoop(loop);
  await ctx.store.addEvents([loopEvent(agent.id, `${carried ? 'Carried on its run of' : existing ? 'Started a run of' : 'Started'} the loop ${loop.name}`, at, loopUrl, id)]);
  return ok(body, existing ? 200 : 201);
};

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
  let named = found;
  // A run with nothing to do shows as that, not as the status it started in by default.
  if (open && (input.idle ?? open.idle)) named = dropAuto(found);
  if (open && !(input.idle ?? open.idle)) {
    const said = Object.keys(open.statusSeconds ?? {}).length > 0 || Boolean(found.status && !found.status.auto);
    if (!said && !input.status) {
      throw new HttpError(
        409,
        'This run named no status, so the Loops tab can\'t show what it did. Say which status its time was, then end it: ' +
          '`agentctl loop end "<note>" --status <Build|Tests|...>` (POST /api/v1/loops/end with "status"). ' +
          'Next run, name one as you start each kind of work with `agentctl loop status <name>`, or start in one with `loop run ... --status <name>`.',
      );
    }
    if (input.status) named = nameUnnamed(dropAuto(found), maskSecrets(input.status), at);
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

/** The stretches of an open run, up to `at`, that no status covers. */
function unnamedStretches(run: LoopRun, at: string): { from: string; to: string }[] {
  const stretches: { from: string; to: string }[] = [];
  let from = run.startedAt;
  for (const s of [...(run.segments ?? [])].sort((a, b) => a.from.localeCompare(b.from))) {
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
  const [run, ...rest] = settled.runs;
  if (!run) return settled;
  const stretches = unnamedStretches(run, at);
  if (stretches.length === 0) return settled;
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
  const id = loopId(input.project ?? agent.project ?? null, agent.name, input.name);
  const found = await ctx.store.getLoop(id);
  if (!found) throw new HttpError(404, `No loop named "${input.name}" in this project yet: start a run of it first (POST /api/v1/loops/run)`);
  const at = ctx.now().toISOString();
  let loop = found;
  if (input.instructions) {
    loop = withInstructions(loop, input.instructions, 'agent', at);
    // The agent wrote them, so it has them.
    loop = { ...loop, instructionsSeenRev: loop.instructionsRev };
  }
  if (input.cadenceSeconds !== undefined) {
    loop = { ...loop, cadenceSeconds: input.cadenceSeconds, wantedCadenceSeconds: loop.wantedCadenceSeconds === input.cadenceSeconds ? null : loop.wantedCadenceSeconds };
    loop = confirmCadence(loop, at, true);
  }
  loop = { ...loop, updatedAt: at };
  await ctx.store.putLoop(loop);
  const body: WriteResponse<Loop> = { ok: true, test: false, stored: loop, warnings: result.warnings };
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
  // Saying the same status again changes nothing: it's still in it.
  let loop = found;
  if (found.status?.name !== name || found.status?.auto) {
    loop = settleStatus(dropAuto(found), at);
    if (name) loop = { ...loop, status: { name, since: statusSince(loop, at) } };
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
  let job: LoopJob;
  if (input.job) {
    const had = jobs.find((j) => j.id === input.job);
    if (!had) throw new HttpError(404, `No job ${input.job} on this loop: it may be one of the oldest, past the ${LIMITS.loopJobsKept} kept`);
    job = { ...had };
    if (!had.endedAt) {
      if (input.state === 'running') job = { ...job, state: 'running', startedAt: had.startedAt ?? at };
      if (input.state === 'done' || input.state === 'failed') job = { ...job, state: input.state, endedAt: at };
    }
  } else {
    job = {
      id: `${found.id}-${randomUUID().replace(/-/g, '').slice(0, 8)}`,
      runId: found.runs[0]?.id ?? null,
      name: maskSecrets(input.name!),
      state: input.state,
      queuedAt: at,
      startedAt: input.state === 'running' ? at : null,
      endedAt: null,
    };
  }
  let loop: Loop = { ...found, jobs: [job, ...jobs.filter((j) => j.id !== job.id)].slice(0, LIMITS.loopJobsKept), updatedAt: at };
  loop = countJobs(loop, at);
  await ctx.store.putLoop(loop);
  const body: WriteResponse<LoopJob> = { ok: true, test: false, stored: job, warnings: result.warnings };
  return ok(body, input.job ? 200 : 201);
};

/** POST /api/v1/loops/reply: the agent answers a comment. */
export const replyLoopComment: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateLoopReply(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.loop);
  if (!found.comments.some((c) => c.id === input.comment)) throw new HttpError(404, `No comment with id ${input.comment} on this loop`);
  const at = ctx.now().toISOString();
  const loop: Loop = {
    ...found,
    comments: found.comments.map((c) => (c.id === input.comment ? { ...c, reply: maskSecrets(input.text), repliedAt: at, deliveredAt: c.deliveredAt ?? at } : c)),
    updatedAt: at,
  };
  await ctx.store.putLoop(loop);
  const body: WriteResponse<Loop> = { ok: true, test: false, stored: loop, warnings: result.warnings };
  return ok(body);
};

/** GET /api/v1/loops: every loop, latest run first. */
export const listLoops: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const loops = (await ctx.store.listLoops(MAX_LOOPS)).sort((a, b) => (b.lastRunAt ?? b.createdAt).localeCompare(a.lastRunAt ?? a.createdAt));
  const body: LoopsResponse = { now: ctx.now().toISOString(), loops: await view(ctx, loops) };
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

/** POST /api/v1/loops/update: the owner edits the instructions, asks for another cadence, or pauses it. */
export const updateLoop: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const result = validateLoopUpdate(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.id);
  const at = ctx.now().toISOString();
  let loop = found;
  if (input.instructions !== undefined) loop = withInstructions(loop, input.instructions, 'owner', at);
  if (input.wantedCadenceSeconds !== undefined) {
    // Picking a cadence (or taking a request back) ends auto.
    const asked = { ...loop, autoCadence: false, wantedCadenceSeconds: input.wantedCadenceSeconds === loop.cadenceSeconds ? null : input.wantedCadenceSeconds };
    loop = askCadence(loop, asked, at, 'owner');
  }
  if (input.autoCadence !== undefined) loop = input.autoCadence ? followRuns({ ...loop, autoCadence: true }, at) : { ...loop, autoCadence: false };
  if (input.paused !== undefined) loop = { ...loop, paused: input.paused };
  if (input.title !== undefined) loop = { ...loop, title: input.title && input.title !== loop.name ? maskSecrets(input.title) : null };
  loop = { ...loop, updatedAt: at };
  await ctx.store.putLoop(loop);
  return ok({ loop: (await view(ctx, [loop]))[0]! });
};

/** POST /api/v1/loops/comment: the owner writes to the loop. Posted into the session now when it takes messages; handed over at the next run either way. */
export const commentOnLoop: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateLoopComment(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.id);
  const now = ctx.now();
  const at = now.toISOString();
  const text = maskSecrets(input.text);
  const comment: LoopComment = { id: randomUUID().slice(0, 8), text, from: owner.login, at, sentNow: false, deliveredAt: null, reply: null, repliedAt: null };
  const agent = await ctx.store.getAgent(found.agentId);
  const refused = agent ? whyNoMessages(agent, now) : 'The agent that ran it is gone';
  let delivery = `The agent reads it at the loop's next run. (${refused})`;
  if (agent && !refused) {
    const message =
      `A comment from ${owner.login} on your loop "${found.name}" (Agent Manager Delux, Loops tab):\n\n${text}\n\n` +
      `Act on it now if it asks for something, and change the loop's instructions if it changes what the loop does ` +
      `(agentctl loop set "${found.name}" --instructions-file <file>). Then answer it: agentctl loop reply "${found.name}" ${comment.id} "<your answer>"`;
    await queueMessage(ctx, agent, message, owner.login, `Comment on the loop ${found.name} by ${owner.login}: ${preview(text)}`);
    comment.sentNow = true;
    delivery = `Sent to the session as a message. It arrives if messages are on for ${found.machine}; the loop's next run hands it over either way.`;
  }
  const loop: Loop = { ...found, comments: [...found.comments, comment].slice(-LIMITS.loopCommentsKept), updatedAt: at };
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

const minutes = (seconds: number) => (seconds < 90 ? `${Math.round(seconds)}s` : seconds < 5400 ? `${Math.round(seconds / 60)}m` : `${(seconds / 3600).toFixed(1)}h`);

/** The manager's numbers on a loop, for its agent to review it with: what the runs it kept show. */
export function reviewFacts(loop: Loop, now: Date): string {
  const at = now.getTime();
  const runs = loop.runs.filter((r) => r.endedAt);
  const lines: string[] = [];
  const cadence = loop.cadenceSeconds ? `every ${minutes(loop.cadenceSeconds)}${loop.autoCadence ? ' (auto: follows its run times)' : ''}` : 'no cadence given';
  lines.push(`Loop "${loop.name}"${loop.project ? ` in ${loop.project}` : ''} on ${loop.machine}: ${cadence}${loop.paused ? ', PAUSED' : ''}. ${loop.runCount} runs in all, ${loop.idleCount} with nothing to do.`);
  if (runs.length) {
    const took = runs.map((r) => (Date.parse(r.endedAt!) - Date.parse(r.startedAt)) / 1000);
    const work = runs.filter((r) => !r.idle);
    const avg = took.reduce((a, b) => a + b, 0) / took.length;
    const starts = runs.map((r) => Date.parse(r.startedAt)).sort((a, b) => a - b);
    const gaps = starts.slice(1).map((s, i) => (s - starts[i]!) / 1000).sort((a, b) => a - b);
    const median = gaps.length ? gaps[Math.floor(gaps.length / 2)]! : null;
    lines.push(
      `The last ${runs.length} runs (from ${runs[runs.length - 1]!.startedAt.slice(0, 16).replace('T', ' ')} UTC): ${work.length} with work, ${runs.length - work.length} idle. ` +
        `A run takes ${minutes(avg)} on average, ${minutes(Math.max(...took))} at the longest.${median !== null ? ` Runs start ${minutes(median)} apart (median).` : ''}`,
    );
    const totals: Record<string, number> = {};
    for (const r of runs) for (const [name, s] of Object.entries(r.statusSeconds ?? {})) totals[name] = (totals[name] ?? 0) + s;
    const all = Object.values(totals).reduce((a, b) => a + b, 0);
    if (all > 0) {
      const top = Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, 8);
      lines.push(`Time by status: ${top.map(([n, s]) => `${n} ${Math.round((s / all) * 100)}% (${minutes(s)})`).join(', ')}.`);
    }
  }
  const change = loop.cadenceChange;
  const last = change?.steps[change.steps.length - 1];
  if (change && last?.step === 'late') lines.push(`Cadence: ${minutes(change.seconds)} was asked for and confirmed, but runs come late: ${last.note ?? ''}.`);
  const notes = loop.runs.filter((r) => r.note).slice(0, 12);
  if (notes.length) {
    lines.push('Latest run notes, newest first:');
    for (const r of notes) {
      const took = (r.endedAt ? Date.parse(r.endedAt) : at) - Date.parse(r.startedAt);
      lines.push(`- ${r.startedAt.slice(5, 16).replace('T', ' ')} (${minutes(took / 1000)}${r.idle ? ', idle' : ''}): ${r.note}`);
    }
  }
  const open = loop.comments.filter((c) => !c.reply).length;
  if (open) lines.push(`${open} comment(s) on the loop have no answer yet.`);
  return lines.join('\n');
}

/** What the agent is asked to do for a review: the questions, the numbers, and how to answer. */
export function reviewPrompt(loop: Loop, review: LoopReview): string {
  const quoted = `"${loop.name}"`;
  const example = JSON.stringify(
    {
      summary: 'Two or three sentences: how the loop is doing overall.',
      working: [{ text: 'What works well, and why.', refs: ['tools/build.ps1:12'] }],
      notWorking: [{ text: "What doesn't, as the person would see it.", refs: [] }],
      issues: [{ text: 'A concrete problem found in the code or scripts.', severity: 'high', refs: ['src/loop/check.ts:40-58'] }],
      suggestions: [{ text: 'A change to make, and what it would save or fix.', refs: ['docs/loop.md:3'] }],
      answers: [{ question: 'The question, as asked', answer: 'Your answer.', refs: [] }],
      instructions: 'Optional: the whole loop instructions as you would rewrite them; leave out if no change.',
      cadenceSeconds: 900,
    },
    null,
    2,
  );
  return (
    `${review.by} asks for a review of your loop ${quoted} (Agent Manager Delux, Loops tab, review ${review.id}).\n\n` +
    `Questions:\n${review.questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}\n\n` +
    `What the manager has on the loop:\n${review.facts}\n\n` +
    `How to do it: first say you've begun (agentctl loop review ${quoted} ${review.id} --start). Then look at the project itself: the loop's ` +
    `instructions, the code, scripts and config each run uses, its logs and recent commits. Base every point on what you find there and point to it: ` +
    `refs are paths from the project root with a line or range ("src/build.ts:40-58"). Be specific and plain; leave out what you couldn't check. ` +
    `Don't change the loop or the code for this: only answer. Write the answer as JSON to a file, in this shape (every list may be empty; ` +
    `instructions and cadenceSeconds only when you suggest a change):\n${example}\n\n` +
    `Then send it: agentctl loop review ${quoted} ${review.id} --file <file>`
  );
}

/** POST /api/v1/loops/review {"id","questions","extra"}: the owner asks the loop's agent for a review. Posted into the session now when it takes messages; handed over at the next run either way. */
export const askLoopReview: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateLoopReviewAsk(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.id);
  const now = ctx.now();
  const at = now.toISOString();
  const questions = [...LOOP_REVIEW_QUESTIONS.filter((q) => input.questions.includes(q.id)).map((q) => q.text), ...(input.extra ? [maskSecrets(input.extra)] : [])];
  const review: LoopReview = {
    id: randomUUID().slice(0, 8),
    by: owner.login,
    askedAt: at,
    questions,
    facts: maskSecrets(reviewFacts(found, now)),
    sentNow: false,
    deliveredAt: null,
    startedAt: null,
    answeredAt: null,
    answer: null,
  };
  const agent = await ctx.store.getAgent(found.agentId);
  const refused = agent ? whyNoMessages(agent, now) : 'The agent that ran it is gone';
  let delivery = `The agent gets it at the loop's next run. (${refused})`;
  if (agent && !refused) {
    await queueMessage(ctx, agent, reviewPrompt(found, review), owner.login, `Review of the loop ${found.name} asked by ${owner.login}`);
    review.sentNow = true;
    delivery = `Sent to the session. It arrives if messages are on for ${found.machine}; the loop's next run hands it over either way.`;
  }
  const loop: Loop = { ...found, reviews: [review, ...(found.reviews ?? [])].slice(0, LIMITS.loopReviewsKept), updatedAt: at };
  await ctx.store.putLoop(loop);
  return ok({ loop: (await view(ctx, [loop]))[0]!, review, delivery }, 201);
};

/** POST /api/v1/loops/review-answer {"loop","review","answer"?}, with a machine key: the agent began on a review, or answers it. */
export const answerLoopReview: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateLoopReviewAnswer(readJson(req, LOOP_REVIEW_MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await loopOr404(ctx, input.loop);
  const review = (found.reviews ?? []).find((r) => r.id === input.review);
  if (!review) throw new HttpError(404, `No review ${input.review} on the loop "${found.name}"`);
  const at = ctx.now().toISOString();
  const mask = (item: LoopReviewItem): LoopReviewItem => ({ ...item, text: maskSecrets(item.text), ...(item.refs ? { refs: item.refs.map(maskSecrets) } : {}) });
  const a = input.answer;
  const answered: LoopReview = a
    ? {
        ...review,
        deliveredAt: review.deliveredAt ?? at,
        startedAt: review.startedAt ?? at,
        answeredAt: at,
        answer: {
          ...a,
          summary: maskSecrets(a.summary),
          working: a.working.map(mask),
          notWorking: a.notWorking.map(mask),
          issues: a.issues.map(mask),
          suggestions: a.suggestions.map(mask),
          answers: a.answers.map((x) => ({ ...x, question: maskSecrets(x.question), answer: maskSecrets(x.answer), ...(x.refs ? { refs: x.refs.map(maskSecrets) } : {}) })),
          ...(a.instructions ? { instructions: maskSecrets(a.instructions) } : {}),
        },
      }
    : { ...review, deliveredAt: review.deliveredAt ?? at, startedAt: review.startedAt ?? at };
  const loop: Loop = { ...found, reviews: (found.reviews ?? []).map((r) => (r.id === review.id ? answered : r)), updatedAt: at };
  await ctx.store.putLoop(loop);
  if (a) await ctx.store.addEvents([loopEvent(found.agentId, `Answered a review of the loop ${found.name}`, at, loopPage(publicOrigin(req, ctx.env), found.id), found.id)]);
  const body: WriteResponse<LoopReview> = { ok: true, test: false, stored: answered, warnings: result.warnings };
  return ok(body);
};

/** POST /api/v1/loops/delete {"id"}: the owner removes a loop and its history. */
/**
 * POST /api/v1/loops/resume: the owner asks to resume a loop whose session is gone. Its PC's
 * heartbeat reopens that session, in its own folder, and asks it to carry on the loop.
 */
export const resumeLoop: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { id?: unknown; cancel?: unknown };
  if (typeof raw?.id !== 'string' || !LOOP_ID.test(raw.id)) throw new HttpError(400, 'id is required: the loop to resume');
  const found = await loopOr404(ctx, raw.id);
  const at = ctx.now().toISOString();
  let loop: Loop;
  if (raw.cancel === true) loop = { ...found, resume: null, updatedAt: at };
  else {
    const agent = await ctx.store.getAgent(found.agentId);
    if (agent && agent.state !== 'stopped') throw new HttpError(409, 'Its session is still open: comment on the loop instead, and it reads that at its next run');
    if (found.kind !== 'claude-code') throw new HttpError(409, 'Only loops run by Claude Code sessions can be resumed from here');
    loop = { ...found, paused: false, resume: { at, by: owner.login, machine: found.machine, agentId: found.agentId, sentAt: null, status: null, reason: null }, updatedAt: at };
  }
  await ctx.store.putLoop(loop);
  return ok({ loop: (await view(ctx, [loop]))[0]! });
};

/** POST /api/v1/loops/resume-ack, with a machine key: the PC says whether it reopened the session. */
export const resumeLoopAck: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = readJson(req, 4096) as Partial<LoopResumeAckInput> | null;
  if (typeof raw?.loop !== 'string' || !LOOP_ID.test(raw.loop) || typeof raw.machine !== 'string' || (raw.status !== 'opened' && raw.status !== 'failed')) {
    throw new HttpError(400, 'Give loop, machine and status (opened or failed)');
  }
  const found = await loopOr404(ctx, raw.loop);
  if (!found.resume || found.resume.machine !== raw.machine) throw new HttpError(409, 'No resume of this loop is waiting for this PC');
  const reason = typeof raw.reason === 'string' ? maskSecrets(raw.reason.slice(0, 300)) : null;
  const at = ctx.now().toISOString();
  const loop: Loop = { ...found, resume: { ...found.resume, status: raw.status, reason }, updatedAt: at };
  await ctx.store.putLoop(loop);
  return ok({ ok: true });
};

/** The resume orders waiting for a PC's heartbeat; each is marked sent. Orders past LOOP_RESUME_WAIT_MS are given up. */
export async function resumeOrdersFor(ctx: Ctx, machine: string, test: boolean): Promise<LoopResumeOrder[]> {
  const now = ctx.now();
  const orders: LoopResumeOrder[] = [];
  for (const loop of await ctx.store.listLoops(MAX_LOOPS)) {
    const r = loop.resume;
    if (!r || r.machine !== machine || r.status !== null) continue;
    // Sent and not answered within a couple of beats: send it again, until it's given up.
    if (r.sentAt && now.getTime() - Date.parse(r.sentAt) < 3 * 60_000) continue;
    if (now.getTime() - Date.parse(r.at) > LOOP_RESUME_WAIT_MS) {
      if (!test) await ctx.store.putLoop({ ...loop, resume: { ...r, status: 'failed', reason: `${machine} didn't take it within ${LOOP_RESUME_WAIT_MS / 60_000} minutes: is a session open there, and agentctl up to date?` } });
      continue;
    }
    orders.push({ loop: loop.id, agentId: r.agentId, name: loop.name, cadenceSeconds: loop.wantedCadenceSeconds ?? loop.cadenceSeconds });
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
  what: { usage?: TokenUsage[]; result?: WorkResult | null; ended: boolean; at: string },
): Promise<void> {
  if (!what.usage?.length && !what.result && !what.ended) return;
  const found = await ctx.store.getLoop(id);
  if (!found) return;
  let loop = found;
  const [latest, ...rest] = loop.runs;
  if (what.usage?.length) {
    loop = { ...loop, usageTotals: mergeUsage(loop.usageTotals, what.usage) };
    if (latest) loop = { ...loop, runs: [{ ...latest, usage: mergeUsage(latest.usage, what.usage) }, ...rest] };
  }
  if (what.result) {
    const done = { at: what.at, agentId: agent.id, title: what.result.title, commitUrl: what.result.commitUrl };
    loop = { ...loop, results: [done, ...loop.results].slice(0, LIMITS.loopResultsKept), resultCount: loop.resultCount + 1 };
    const [run, ...others] = loop.runs;
    if (run) loop = { ...loop, runs: [{ ...run, results: run.results + 1 }, ...others] };
  }
  // The request ended: so did the run, unless the agent already said so. Sub-agents finish inside a run.
  if (what.ended && !agent.parentId) loop = closeRun(loop, what.at, undefined, undefined, true);
  await ctx.store.putLoop({ ...loop, updatedAt: what.at });
}

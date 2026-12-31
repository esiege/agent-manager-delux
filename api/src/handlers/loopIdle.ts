// Loops with nothing to do (shared loopIdle.ts): what a run is told after idle ones in a row, and
// what starts a slowed or stopped loop again. The manager can't stop a session from waking: it tells
// it to cancel its schedule, as a pause does, so only a loop whose session takes messages is stopped.

import {
  IDLE_EARLY_RUNS,
  cadenceFlag,
  earlyIdleRuns,
  effectiveState,
  isWorkable,
  openDependencies,
  tasksByKey,
  formatCadence,
  idleRunsInARow,
  idleSettingsOf,
  isRunning,
  loopJobEnd,
  loopWords,
  queuedTasks,
  slowedSeconds,
  type Agent,
  type Loop,
  type LoopIdleSettings,
  type TaskSummary,
} from '@agent-manager-delux/shared';
import type { Ctx } from '../http';
import type { Store } from '../store/types';
import { machineHold } from './calendar';
import { askToRun, messageRefusal } from './loops';
import { taskId, withDependencies } from './tasks';

const MAX_LOOPS = 500;
const MAX_TASKS = 5000;
/** The whole task list is read at most this often for loops waiting on work: their queues are read each time. */
const TASKS_EVERY_MS = 10 * 60_000;
const lastTasks = new WeakMap<Store, { at: number; tasks: TaskSummary[] }>();

async function allTasks(ctx: Ctx, fresh: boolean): Promise<TaskSummary[]> {
  const now = ctx.now().getTime();
  const had = lastTasks.get(ctx.store);
  if (!fresh && had && now - had.at < TASKS_EVERY_MS) return had.tasks;
  const tasks = await ctx.store.listTasks(MAX_TASKS);
  lastTasks.set(ctx.store, { at: now, tasks });
  return tasks;
}

const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
const owns = (loop: Loop, t: Pick<TaskSummary, 'project' | 'loop'>) =>
  same(t.project, loop.project) && Boolean(t.loop) && [loop.name, loop.title].some((n) => n?.trim() && loopWords(n) === loopWords(t.loop!));

/** A task it depends on was finished since: it can be worked now, though nothing on it changed. */
const freedSince = (t: Pick<TaskSummary, 'dependsOn'>, byKey: ReadonlyMap<string, TaskSummary>, since: string) =>
  Boolean(t.dependsOn?.some((k) => (byKey.get(k.toUpperCase())?.doneAt ?? '') > since));

/**
 * Work a loop that found none could do, in a few words, or null. A stopped loop (`stopped`) had none
 * at all, so any task it could work counts; one only slowed down had what it has, so only what's new
 * since then does. `fresh` reads the task list now rather than the one kept.
 */
export async function loopWork(ctx: Ctx, loop: Loop, since: string, stopped: boolean, fresh = false): Promise<string | null> {
  const comments = loop.comments.filter((c) => !c.deliveredAt);
  if (comments.length) return comments.length === 1 ? 'a comment is waiting' : `${comments.length} comments are waiting`;
  if (loop.feedbackWaiting?.length) return 'an answer on the Feedback tab is waiting';
  if ((loop.reviews ?? []).some((r) => r.reviewer === 'loop' && !r.deliveredAt && !r.answer && !r.failed)) return 'a review is waiting';
  const job = (loop.jobs ?? []).find((j) => j.endedAt && j.endedAt > since);
  if (job) return `its ${job.name} job ${job.state === 'failed' ? 'failed' : 'is done'}`;
  if (stopped) {
    // An answer goes straight into its session, which has no schedule to carry on with after it.
    const sent = (await ctx.store.listMessages(loop.machine, { agentId: loop.agentId, limit: 20 })).some((m) => m.feedbackId && m.createdAt > since);
    if (sent) return 'a request on the Feedback tab was answered';
  }
  if (!loop.project) return null;
  if (loop.queue?.length) {
    const tasks = await withDependencies(ctx, loop.project, await ctx.store.getTaskSummaries(loop.queue.map((q) => taskId(loop.project!, q.key))));
    const byKey = tasksByKey(tasks);
    const changed = new Set(tasks.filter((t) => t.updatedAt > since || freedSince(t, byKey, since)).map((t) => t.key));
    const queuedAt = new Map(loop.queue.map((q) => [q.key.toUpperCase(), q.at]));
    const next = queuedTasks(loop.queue, tasks).find((t) => isWorkable(t) && (stopped || changed.has(t.key) || (queuedAt.get(t.key.toUpperCase()) ?? '') > since));
    if (next) return `${next.key} is in its queue`;
  }
  const board = (await allTasks(ctx, fresh)).filter((t) => same(t.project, loop.project));
  const byKey = tasksByKey(board);
  const own = board.find(
    (t) => (t.status === 'new' || t.status === 'doing') && owns(loop, t) && !openDependencies(t, byKey).length && (stopped || t.updatedAt > since || freedSince(t, byKey, since)),
  );
  return own ? `${own.key} is its to do` : null;
}

export type IdleStep = { loop: Loop; stopped: boolean; notes: string[] };

/**
 * What a run just started is told, by the idle runs before it: to wait longer before the next one,
 * to stop its schedule, or to put the schedule back. `given`: this run was handed something to do.
 */
export async function idleStep(ctx: Ctx, loop: Loop, agent: Agent, given: boolean): Promise<IdleStep> {
  const at = ctx.now().toISOString();
  const { on, slowAfter, stopAfter } = idleSettingsOf(loop);
  const was = loop.idleSlow ?? null;
  const idle = on ? idleRunsInARow(loop) : 0;
  const notes: string[] = [];
  const every = loop.cadenceSeconds ? formatCadence(loop.cadenceSeconds) : null;
  const refused = idle >= slowAfter ? await messageRefusal(ctx, agent) : null;
  if (idle >= stopAfter && !given && !loop.lead && !refused && loop.kind === 'claude-code') {
    const now = ctx.now().getTime();
    const waits = (loop.jobs ?? []).some((j) => loopJobEnd(j, now) === null);
    // What came since its last run counts too: a job that ended, an answer.
    const since = loop.runs[1]?.endedAt ?? at;
    if (!waits && !(await loopWork(ctx, loop, since, true, true))) {
      const stop = { at: loop.idleStop?.at ?? at, runs: idle };
      return { loop: { ...loop, idleSlow: null, idleStop: stop, resumeWait: { since: stop.at } }, stopped: true, notes };
    }
  }
  const seconds = slowedSeconds(loop.cadenceSeconds, idle, slowAfter, loop.lead);
  const next: Loop = { ...loop, idleStop: null, idleSlow: seconds ? { seconds, runs: idle, at } : null };
  if (seconds) {
    const wait = formatCadence(seconds);
    notes.push(
      `SLOWED DOWN: the last ${idle} runs ended Idle, so this loop waits longer between runs for now. ` +
        `Schedule the next run ${wait} after this one${was && !was.over && was.seconds === seconds ? ' (as it is now)' : `: cancel the schedule that wakes this session for the loop and make one for every ${wait}`}. ` +
        `As soon as a run has work, put the schedule back to every ${every}. ` +
        `The loop's cadence stays every ${every}: leave --every as it is, and don't report the longer wait with loop set.` +
        (refused ? '' : ' If work comes sooner, a message says so.'),
    );
  } else if (was && every) {
    notes.push(`BACK TO ITS CADENCE: this loop was slowed down while it had nothing to do. If the schedule that wakes this session isn't every ${every} again, cancel it and make one for every ${every} now.`);
  }
  // Not while it's slowed: its schedule was just changed.
  const early = seconds || was ? 0 : earlyIdleRuns(loop);
  if (on && early >= IDLE_EARLY_RUNS && every) {
    notes.push(
      `EARLY: the last ${early} runs each came well before the loop's ${every} were up, after a run with nothing to do. ` +
        `If a message or a job that ended didn't wake you, there is a second schedule, or you started again as soon as you were done: list what wakes this session, keep one schedule for every ${every}, and end the request when a run is over.`,
    );
  }
  return { loop: next, stopped: false, notes };
}

/** What a stopped loop's run is given in place of its instructions. */
export function idleStopInstructions(loop: Loop): string {
  return (
    `STOP: the last ${loop.idleStop!.runs} runs of this loop had nothing to do, and nothing new has come for it. Do no work this run.\n\n` +
    `Cancel the schedule that wakes this session for the loop (the cron job or wake-up) and don't check back. Keep the session open: ` +
    `when there's work (a queued task, a comment, an answer, a job that ended), a message comes into it. End your reply with the line\n  Idle: Stopped, nothing to do\n\n` +
    `Only if the person asked for this run, or you know of work the manager doesn't: start it with agentctl loop run ${JSON.stringify(loop.name)} --wake.`
  );
}

/** The loop with the owner's settings for idle runs. One that was slowed puts its schedule back at its next run. */
export function withIdleSettings(loop: Loop, settings: LoopIdleSettings | null): Loop {
  return { ...loop, idleSettings: settings, ...(settings?.off && loop.idleSlow ? { idleSlow: { ...loop.idleSlow, over: true as const } } : {}) };
}

/** Whether the loop waits longer than usual, or for good, with nobody having asked it to run since. */
function resting(loop: Loop, now: number): 'stopped' | 'slowed' | null {
  if (loop.paused || loop.limited || loop.kind !== 'claude-code' || loop.resume?.status === null) return null;
  if (loop.idleStop) return loop.resumeWait?.sentAt ? null : 'stopped';
  const slow = loop.idleSlow;
  if (!slow || slow.over || slow.wokenAt || !loop.runs[0]?.endedAt || !loop.lastRunAt || !loop.cadenceSeconds) return null;
  // Never sooner than its own cadence.
  return now >= Date.parse(loop.lastRunAt) + loop.cadenceSeconds * 1000 ? 'slowed' : null;
}

/** This PC's loops that slowed down or stopped, with work since: each one's session is asked to run it now. */
export async function wakeIdleLoops(ctx: Ctx, machine: string): Promise<void> {
  const now = ctx.now().getTime();
  const at = new Date(now).toISOString();
  const waiting = (await ctx.store.listLoops(MAX_LOOPS)).filter((l) => l.machine === machine && resting(l, now));
  if (!waiting.length || (await machineHold(ctx, machine))) return;
  for (const found of waiting) {
    const how = resting(found, now)!;
    const since = how === 'stopped' ? found.idleStop!.at : found.runs[0]!.endedAt!;
    const why = await loopWork(ctx, found, since, how === 'stopped');
    if (!why) continue;
    const agent = await ctx.store.getAgent(found.agentId);
    // A session that was closed stays closed: its card says so.
    if (!agent || !isRunning(effectiveState(agent, now)) || (await messageRefusal(ctx, agent))) continue;
    // A fresh copy: its run may have started meanwhile.
    const loop = await ctx.store.getLoop(found.id);
    if (!loop || resting(loop, now) !== how) continue;
    const asked = await askToRun(ctx, loop, agent, 'Agent Manager Delux', `There is work for your loop "${loop.name}" again: ${why}.`, `Work for the loop ${loop.name}: ${why}`, how === 'stopped');
    await ctx.store.putLoop({ ...(how === 'stopped' ? asked : { ...loop, idleSlow: { ...loop.idleSlow!, wokenAt: at } }), updatedAt: at });
  }
}

/** The command that starts a loop's run, as a message names it. */
export const runCommand = (loop: Pick<Loop, 'name' | 'cadenceSeconds'>): string => `agentctl loop run "${loop.name}"${loop.cadenceSeconds ? ` --every ${cadenceFlag(loop.cadenceSeconds)}` : ''}`;

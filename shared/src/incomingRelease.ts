// Incoming releases: a release the person asked for (Request one now, in Release settings), or one
// the game's cadence says is due (its scheduled time passed, or enough stories), that hasn't gone
// out yet, with a guess of when it will. The Releases tab shows them above the list.
// The guess goes by where the request's task is: waiting for a loop (when the loop expected to take
// it next runs, then the time a requested release takes), being released (when an agent started it,
// then that time), or blocked (no time until it's cleared). The time a requested release takes is the
// median of those that went out, else RELEASE_WORK_GUESS_MINUTES.

import type { Loop, LoopRun } from './contract';
import { loopWords } from './loops';
import type { ReleaseRequest } from './releaseSettings';
import type { TaskStatus } from './tasks';

/** The task Request one now adds: how requested releases that went out are found, to time them. */
export const RELEASE_REQUEST_TASK_TITLE = 'Release a new build';

/** Before any requested release has gone out, how long one is guessed to take once an agent is on it. */
export const RELEASE_WORK_GUESS_MINUTES = 30;

/** The latest requested releases that went out, to time the next ones by. */
export const RELEASE_WORK_SAMPLES = 10;

export type IncomingStage = 'waiting' | 'releasing' | 'blocked';

export const INCOMING_STAGE_LABEL: Record<IncomingStage, string> = {
  waiting: 'Waiting for a loop',
  releasing: 'Being released',
  blocked: 'Blocked',
};

/** The request's task, as the panel shows it. */
export interface IncomingTask {
  key: string;
  status: TaskStatus;
  agentName: string | null;
  loop: string | null;
  startedAt: string | null;
  note: string | null;
}

/** Why a release is incoming: the person asked for it, or the game's cadence says it's due. */
/** 'started': no one asked and nothing was due, but an agent said it's releasing. */
export type IncomingReason = 'requested' | 'scheduled' | 'progress' | 'started';

export interface IncomingRelease {
  game: string;
  reason: IncomingReason;
  /** The person's request; null when the cadence made it due. */
  request: ReleaseRequest | null;
  /** When it became due: the request's time, or the scheduled time it missed (null for a story count). */
  dueSince: string | null;
  /** The version the plan gives it. */
  next: string | null;
  storiesSince: number;
  /** Null when its task is gone (or it was asked for without one). */
  task: IncomingTask | null;
  /** What the agent on it last said (agentctl release progress), with the steps before. */
  progress: ReleaseProgress | null;
  stage: IncomingStage;
  /** While it waits: the loop expected to take it, and when (now, while one of its runs is going). */
  pickup: { loop: string; at: string; running: boolean; lead: boolean } | null;
  /** When it should be out; null when nothing gives a time (blocked, or no loop of the game runs). */
  eta: string | null;
  /** What the guess goes by, in a sentence. */
  basis: string;
  /** The minutes a requested release is taken to need once an agent is on it, and whether that's from past ones. */
  workMinutes: number;
  workMeasured: boolean;
}

/** GET /api/v1/releases/incoming: the releases asked for or due that haven't gone out, soonest first. */
export interface IncomingReleasesResponse {
  now: string;
  incoming: IncomingRelease[];
}

export type LoopTiming = Pick<Loop, 'name' | 'title' | 'paused' | 'cadenceSeconds' | 'lastRunAt'> & {
  lead?: boolean;
  runs: Pick<LoopRun, 'startedAt' | 'endedAt'>[];
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * When a loop next runs: now while one of its runs is going; else when its last run ended (or
 * started) plus its cadence, or now when that's past. Null when it's paused, has no cadence, or
 * seems stopped: no run for three cadences and a day, or a run "going" for longer than that.
 */
export function loopNextRun(loop: LoopTiming, now: Date): { at: Date; running: boolean } | null {
  if (loop.paused || !loop.cadenceSeconds) return null;
  const cadence = loop.cadenceSeconds * 1000;
  const stale = 3 * cadence + 24 * HOUR;
  const latest = loop.runs[0];
  const t = now.getTime();
  if (latest && !latest.endedAt) {
    return t - Date.parse(latest.startedAt) < stale ? { at: now, running: true } : null;
  }
  const from = latest?.endedAt ?? latest?.startedAt ?? loop.lastRunAt;
  if (!from) return null;
  const last = Date.parse(from);
  if (t - last > stale) return null;
  return { at: new Date(Math.max(t, last + cadence)), running: false };
}

/** The median minutes of requested releases that went out (task started to done), or null with none. */
export function releaseWorkMinutes(done: readonly { startedAt: string | null; doneAt: string | null }[]): number | null {
  const spans = done
    .filter((d) => d.startedAt && d.doneAt)
    .map((d) => (Date.parse(d.doneAt!) - Date.parse(d.startedAt!)) / MINUTE)
    .filter((m) => m > 0)
    .sort((a, b) => a - b);
  if (!spans.length) return null;
  const mid = Math.floor(spans.length / 2);
  const median = spans.length % 2 ? spans[mid]! : (spans[mid - 1]! + spans[mid]!) / 2;
  return Math.max(1, Math.round(median));
}

const nameOf = (l: Pick<LoopTiming, 'name' | 'title'>) => l.title?.trim() || l.name;

const minutes = (m: number) => (m >= 120 ? `about ${Math.round(m / 60)} hours` : m >= 60 ? `about an hour${m >= 75 ? ' and a half' : ''}` : `about ${m} minutes`);

export interface EstimateInput {
  /** The agent's posts on it, while they belong to this release. */
  progress?: ReleaseProgress | null;
  /** Null for a release the cadence made due: no one was asked, the lead loop takes it as it runs. */
  request: ReleaseRequest | null;
  task: IncomingTask | null;
  /** The game's loops. */
  loops: readonly LoopTiming[];
  /** From releaseWorkMinutes: null before any requested release went out. */
  workMinutes: number | null;
  now: Date;
}

/**
 * Where a requested release is and when it should be out. Waiting, the loop expected to take it is
 * the one its task names ("Loop:" line); else the game's lead loop, which was asked and gives it an
 * owner; else, with no lead, the soonest of the game's loops, since any of them takes an unowned
 * High task.
 */
export function estimateIncoming(input: EstimateInput): Pick<IncomingRelease, 'stage' | 'pickup' | 'eta' | 'basis' | 'workMinutes' | 'workMeasured'> {
  const { task, now } = input;
  const workMeasured = input.workMinutes !== null;
  const workMinutes = input.workMinutes ?? RELEASE_WORK_GUESS_MINUTES;
  const work = `${minutes(workMinutes)} ${workMeasured ? 'is what requested releases have taken (the median)' : `is a guess until a requested release has gone out`}`;
  const base = { workMinutes, workMeasured };

  const progress = input.progress ?? null;
  if (progress?.blocked) {
    return { ...base, stage: 'blocked', pickup: null, eta: null, basis: `${progress.agentName} is stopped: ${progress.blocked}. No estimate until that's cleared.` };
  }
  if (task?.status === 'blocked') {
    return { ...base, stage: 'blocked', pickup: null, eta: null, basis: `${task.key} is blocked${task.note ? `: ${task.note}` : ''}. No estimate until that's cleared.` };
  }
  if (task?.status === 'doing') {
    const start = Date.parse(task.startedAt ?? input.request?.at ?? now.toISOString());
    const who = task.agentName ?? task.loop ?? 'An agent';
    return { ...base, stage: 'releasing', pickup: null, eta: new Date(start + workMinutes * MINUTE).toISOString(), basis: `${who} started it; ${work}.` };
  }

  if (progress) {
    return { ...base, stage: 'releasing', pickup: null, eta: new Date(Date.parse(progress.startedAt) + workMinutes * MINUTE).toISOString(), basis: `${progress.agentName} started it; ${work}.` };
  }

  const timed = input.loops.map((l) => ({ loop: l, next: loopNextRun(l, now) })).filter((x): x is { loop: LoopTiming; next: { at: Date; running: boolean } } => x.next !== null);
  const owner = task?.loop ? timed.find((x) => loopWords(x.loop.name) === loopWords(task.loop!) || (x.loop.title && loopWords(x.loop.title) === loopWords(task.loop!))) : undefined;
  const lead = timed.find((x) => x.loop.lead);
  const soonest = [...timed].sort((a, b) => a.next.at.getTime() - b.next.at.getTime())[0];
  const pick = owner ?? lead ?? soonest;
  if (!pick) {
    const why = task?.loop ? `${task.key}'s loop (${task.loop}) isn't running` : input.loops.length ? 'none of its loops is running' : 'it has no loops';
    return { ...base, stage: 'waiting', pickup: null, eta: null, basis: `No estimate: ${why}, so it waits for a session to take it.` };
  }
  const role = pick === owner ? 'the loop it was given to' : pick === lead ? (input.request ? 'the lead loop, which was asked' : 'the lead loop') : 'the next loop to run';
  const when = pick.next.running ? (input.request ? 'is running now' : 'is running now and should be on it') : 'takes it at its next run';
  return {
    ...base,
    stage: 'waiting',
    pickup: { loop: nameOf(pick.loop), at: pick.next.at.toISOString(), running: pick.next.running, lead: Boolean(pick.loop.lead) },
    eta: new Date(pick.next.at.getTime() + workMinutes * MINUTE).toISOString(),
    basis: `${nameOf(pick.loop)}, ${role}, ${when}; then ${work}.`,
  };
}

// ---- Release progress ----
// The agent working on a release says where it is as it goes (agentctl release progress): what it's
// doing now, an error it hit, a retry, or what's blocking it. The incoming release shows the latest
// and the steps before it. Kept on the game's task project (TaskProject.releaseProgress); a release
// announced after it, or a post for another version, starts it over.

export const RELEASE_PROGRESS_LIMITS = { text: 400, steps: 40, version: 40 } as const;

/** After this long without a post, the panel says the release has gone quiet. */
export const RELEASE_PROGRESS_QUIET_MINUTES = 60;

export interface ReleaseProgressStep {
  at: string;
  /** What the agent is doing now ("Uploading the zip to Drive"). */
  status: string;
  /** An error it hit, in its words. */
  error: string | null;
  /** A retry, as the agent counts it ("22/30"). */
  retry: string | null;
  /** What stops it, while it's stopped; null when nothing does. */
  blocked: string | null;
}

export interface ReleaseProgress {
  game: string;
  version: string | null;
  agentId: string;
  agentName: string;
  startedAt: string;
  updatedAt: string;
  /** What blocks it now: the last post's (a post without --blocked clears it). */
  blocked: string | null;
  /** Oldest first, the newest RELEASE_PROGRESS_LIMITS.steps. */
  steps: ReleaseProgressStep[];
}

/** POST /api/v1/releases/progress, with a key. */
export interface ReleaseProgressInput {
  agentId: string;
  /** The game; the agent's project when left out. */
  game?: string;
  version?: string;
  status: string;
  error?: string;
  retry?: string;
  blocked?: string;
}

export interface ReleaseProgressResponse {
  progress: ReleaseProgress;
}

const clip = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Reads a progress post: the clean input, or what's wrong with it. Texts are capped; secrets are masked by the API. */
export function readReleaseProgress(raw: unknown): { ok: true; value: ReleaseProgressInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Send a JSON object' };
  const r = raw as Record<string, unknown>;
  const agentId = clip(r.agentId, 300);
  if (!agentId) return { ok: false, error: 'agentId is required: the session sending it' };
  const status = clip(r.status, RELEASE_PROGRESS_LIMITS.text);
  if (!status) return { ok: false, error: 'status is required: what you are doing now' };
  const value: ReleaseProgressInput = { agentId, status };
  const game = clip(r.game, 200);
  if (game) value.game = game;
  const version = clip(r.version, RELEASE_PROGRESS_LIMITS.version);
  if (version) value.version = version;
  for (const k of ['error', 'retry', 'blocked'] as const) {
    const v = clip(r[k], RELEASE_PROGRESS_LIMITS.text);
    if (v) value[k] = v;
  }
  return { ok: true, value };
}

/** Whether progress belongs to the release still to come: nothing was released since it was last posted. */
export const progressOpen = (progress: ReleaseProgress | null | undefined, last: { releasedAt: string } | null): progress is ReleaseProgress =>
  Boolean(progress && (!last || Date.parse(last.releasedAt) < Date.parse(progress.updatedAt)));

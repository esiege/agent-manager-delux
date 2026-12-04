// The Overview's sums: a few numbers from each tab's data, worked out without React so they can be tested.

import {
  FEEDBACK_DONE_STATUSES,
  isRunning,
  lostLoopRun,
  perfSessionLive,
  releasedAtOf,
  type CrashRecord,
  type Feedback,
  type LoopView,
  type PerfSession,
  type Release,
} from '@agent-manager-delux/shared';

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;

const newestFirst = <T>(at: (x: T) => string) => (a: T, b: T) => Date.parse(at(b)) - Date.parse(at(a));

export interface FeedbackSummary {
  /** Waiting on the owner, newest first. */
  open: Feedback[];
  /** Answered, with the agent working on it. */
  inProgress: number;
  done: number;
}

export function summarizeFeedback(list: readonly Feedback[]): FeedbackSummary {
  const open = list.filter((f) => f.status === 'open').sort(newestFirst((f) => f.createdAt));
  const done = list.filter((f) => FEEDBACK_DONE_STATUSES.includes(f.status)).length;
  return { open, inProgress: list.length - open.length - done, done };
}

export interface LoopsSummary {
  /** Not paused, with its session still there. */
  active: number;
  /** In a run now, latest started first. */
  runningNow: LoopView[];
  paused: number;
  /** Its session is gone, or stopped, and nobody paused it. */
  stopped: number;
  /** Runs started in the last day, and how many of them had nothing to do. */
  runsLastDay: number;
  idleLastDay: number;
  /** Loops by their latest run, for when none is running. */
  recent: LoopView[];
}

export function summarizeLoops(loops: readonly LoopView[], nowMs: number): LoopsSummary {
  const alive = (l: LoopView) => l.agentState !== null && isRunning(l.agentState);
  // A run its session lost (lostLoopRun) is still open, but nothing is going on in it.
  const inRun = (l: LoopView) => alive(l) && l.runs[0] !== undefined && l.runs[0].endedAt === null && !lostLoopRun(l, nowMs);
  let runsLastDay = 0;
  let idleLastDay = 0;
  for (const l of loops) {
    for (const r of l.runs) {
      if (nowMs - Date.parse(r.startedAt) > DAY_MS) continue;
      runsLastDay += 1;
      if (r.idle) idleLastDay += 1;
    }
  }
  const lastRun = (l: LoopView) => l.lastRunAt ?? l.createdAt;
  return {
    active: loops.filter((l) => !l.paused && alive(l)).length,
    runningNow: loops.filter((l) => !l.paused && inRun(l)).sort(newestFirst((l) => l.runs[0]!.startedAt)),
    paused: loops.filter((l) => l.paused).length,
    stopped: loops.filter((l) => !l.paused && !alive(l)).length,
    runsLastDay,
    idleLastDay,
    recent: [...loops].sort(newestFirst(lastRun)),
  };
}

export interface ReleasesSummary {
  /** Released in the window. */
  recent: number;
  /** Games and apps with a release in the window. */
  projects: number;
  /** Newest release date first. */
  latest: Release[];
}

export function summarizeReleases(releases: readonly Release[], nowMs: number, days: number): ReleasesSummary {
  const latest = [...releases].sort(newestFirst(releasedAtOf));
  const inWindow = latest.filter((r) => nowMs - Date.parse(releasedAtOf(r)) <= days * DAY_MS);
  return {
    recent: inWindow.length,
    projects: new Set(inWindow.map((r) => r.project ?? r.agentName)).size,
    latest,
  };
}

export interface RuntimeSummary {
  sessions: number;
  liveNow: number;
  games: number;
  playHours: number;
  crashes: number;
  /** Crashes in the last day: these ask for a look. */
  crashesLastDay: CrashRecord[];
  latestCrashes: CrashRecord[];
  latestSessions: PerfSession[];
}

export function summarizeRuntime(sessions: readonly PerfSession[], crashes: readonly CrashRecord[], nowMs: number): RuntimeSummary {
  const latestCrashes = [...crashes].sort(newestFirst((c) => c.at));
  return {
    sessions: sessions.length,
    liveNow: sessions.filter((s) => perfSessionLive(s, nowMs)).length,
    games: new Set(sessions.map((s) => s.game)).size,
    playHours: sessions.reduce((sum, s) => sum + s.totals.seconds, 0) / 3600,
    crashes: crashes.length,
    crashesLastDay: latestCrashes.filter((c) => nowMs - Date.parse(c.at) <= DAY_MS),
    latestCrashes,
    latestSessions: [...sessions].sort(newestFirst((s) => s.lastSeen)),
  };
}

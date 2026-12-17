// The Locks tab: each time a loop waited for a lock in a period (a job queued before it ran, or the
// loop saying Locked), what was running on that lock meanwhile, and the totals that show which locks
// and which loops' jobs hold the others up.
//
// A lock is a process jobs take turns at (the Unreal Engine build, the editor, a device), known by
// its name where the queue or the loop gave one (`--lock "unreal build"`), on one PC: jobs on that PC
// with that name wait for each other. Without a name, each kind of job of one project on one PC
// (its Build jobs, its Tests jobs) is taken as one process, since a kind of job runs one.
//
// The person can name a group of jobs (LockLabel): "Unreal Engine build", and what it is. Groups
// they give one name on one PC are one lock, as if the queue had named them so.

import { LOOP_STATUS_LOCKED, loopJobEnd, shownLoopStatus, type Loop, type LoopJob } from './contract';
import { taskKeyOf } from './tasks';
import { lockName } from './validate';

/** A job as the lock history keeps it, with the loop that queued it (as it was then). */
export interface LockJob extends LoopJob {
  loopId: string;
  loop: string;
  project: string | null;
  machine: string;
}

/** A wait shorter than this is the queue's own round trip, not a loop held up. */
export const LOCK_WAIT_MIN_SECONDS = 10;
/** The shortest and longest period the tab looks back over, in days (5 minutes to a year, as the Tasks tab). */
export const LOCK_MIN_DAYS = 5 / 1440;
export const LOCK_MAX_DAYS = 365;

/** A period asked for, in days, if it's one the tab offers: any length from 5 minutes to a year. */
export function lockPeriodDays(asked: unknown): number | null {
  const days = typeof asked === 'string' && asked.trim() ? Number(asked) : asked;
  return typeof days === 'number' && Number.isFinite(days) && days >= LOCK_MIN_DAYS - 1e-9 && days <= LOCK_MAX_DAYS + 1e-9 ? days : null;
}

/** A period in words, after "the last": "hour", "45 minutes", "24 hours", "7 days", "year". */
export function lockPeriodText(days: number): string {
  const minutes = Math.round(days * 1440);
  if (minutes === 1440) return '24 hours';
  if (minutes === 365 * 1440) return 'year';
  if (minutes % 1440 === 0) return `${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? 'hour' : `${minutes / 60} hours`;
  return minutes === 1 ? 'minute' : `${minutes} minutes`;
}
/** How long the history keeps a job: the longest period, and its longest wait (a job's cap) before it. */
export const LOCK_HISTORY_DAYS = 31;

/** A group of jobs as the queue left them: one PC's jobs with one lock name, or (unnamed) one project's jobs of one kind. */
export interface LockGroup {
  machine: string;
  /** The name the queue or the loop gave it; null for an unnamed group. */
  lock: string | null;
  /** For an unnamed group: its project and kind of job ("Build"; null for a loop saying Locked). Null for a named one. */
  project: string | null;
  job: string | null;
}

/** The person's name for a group of jobs: the process they take turns at. Groups with one name on one PC are one lock. */
export interface LockLabel extends LockGroup {
  /** As the person wrote it: "Unreal Engine build". */
  name: string;
  /** What it is, in a line. */
  about: string | null;
  at: string;
}

/** POST /api/v1/locks/label, as the owner: give groups one name (one lock), or with an empty name, forget their names. */
export interface LockLabelInput {
  groups: LockGroup[];
  name: string;
  about: string | null;
}

/** The person's names, kept at most this many (the oldest go first). */
export const LOCK_LABELS_KEPT = 200;

/** The task a job was for. */
export interface LockTask {
  /** "T-12", where the story starts with a task's key. */
  key: string | null;
  /** The story, less its key: "the boss arena". */
  title: string;
  /** The queue said so, or it's the story the loop's session was on when it queued the job. */
  from: 'queue' | 'story';
}

/** The task a job says it's for, if it says. */
export function lockTaskOf(j: Pick<LoopJob, 'task' | 'taskFrom'>): LockTask | undefined {
  if (!j.task) return undefined;
  const key = taskKeyOf(j.task);
  const title = key ? j.task.replace(/^\s*(?:\[?[A-Za-z][A-Za-z0-9]{0,15}-\d{1,6}\]?|task\s*#?\s*\d{1,6})\s*[:.,;)\]\u2014\u2013-]?\s*/i, '').trim() : j.task.trim();
  return { key, title, from: j.taskFrom ?? 'story' };
}

/** A job's group: its lock name, else its project and kind. */
export function lockGroupOf(machine: string, lock: string | null | undefined, project: string | null, job: string | null): LockGroup {
  return lock ? { machine, lock, project: null, job: null } : { machine, lock: null, project, job };
}

/** The lock a group counts as: the person's name for it, else the queue's, else none (its project and kind stand for it). */
function labeledLock(g: LockGroup, labels: ReadonlyMap<string, LockLabel>): string | null {
  const label = labels.get(lockKey(g));
  return (label && lockName(label.name)) || g.lock;
}

const labelMap = (labels: readonly LockLabel[]): Map<string, LockLabel> => new Map(labels.map((l) => [lockKey(l), l]));

/** What held a wait up: a job that was running on the lock then, and its share of the wait. */
export interface LockHolder {
  jobId: string;
  loopId: string;
  loop: string;
  project: string | null;
  /** The job's name: "Build". */
  job: string;
  /** Its share of the wait: time it ran, split evenly with whatever else ran on the lock then. */
  seconds: number;
  /** The job never said it ended: it's counted as running until its cap (LOOP_JOB_MAX_SECONDS). */
  unended?: boolean;
  /** The task it was for, where the job says. */
  task?: LockTask;
  /** What it did with the lock, where the job says: "records the trailer". */
  reason?: string;
}

export interface LockWait {
  /** The job's id, or the loop's id and the stretch's start for a Locked status. */
  id: string;
  kind: 'job' | 'status';
  loopId: string;
  loop: string;
  project: string | null;
  machine: string;
  /** The job that waited ("Build"); null for a Locked status. */
  job: string | null;
  /** The lock's name: the person's for its group, else the one the queue or the loop gave. */
  lock: string | null;
  /** Its group as the queue left it, before the person's names: what a name is given to. */
  group: LockGroup;
  /** The task the job was for, where it says. */
  task?: LockTask;
  /** What the job does with the lock, where it says. */
  reason?: string;
  from: string;
  /** When it got the lock, or now while it still waits. */
  to: string;
  /** The whole wait. */
  seconds: number;
  /** The part of it in the period: what the totals add up, and what holders and unheld split. */
  inPeriod: number;
  /** Still waiting now. */
  open: boolean;
  /**
   * The queue never said the job ran: the Loops tab counts it as Locked until its cap, but it was
   * likely dropped, or ran without saying so. Left out of the totals here.
   */
  neverStarted?: boolean;
  /** What ran on the lock while it waited (in the period), the most first. */
  holders: LockHolder[];
  /** Seconds of it (in the period) with nothing that reports running on the lock: the person, a tool, a job that never said it started. */
  unheld: number;
}

/** A loop's lock time over the period, from its days (complete, unlike the waits kept one by one). */
export interface LockLoop {
  id: string;
  name: string;
  project: string | null;
  machine: string;
  /** Seconds in Locked by its days (UTC days, as the Loops tab counts them): its own Locked status and its jobs' time in the queue. */
  lockedSeconds: number;
  /** Its oldest job known one by one: before it, only lockedSeconds tells. */
  historySince: string | null;
}

/** GET /api/v1/locks?days=<days, 5 minutes to a year: 0.0416 for an hour>, as the owner. */
export interface LocksResponse {
  now: string;
  /** The period, in days: a part of one for less (an hour is 1/24). */
  days: number;
  /** The start of the period. */
  since: string;
  /** The oldest job known one by one: before it, only the loops' daily totals tell how long they were locked. */
  historySince: string | null;
  loops: LockLoop[];
  /** Newest first. */
  waits: LockWait[];
  /** Jobs running now, the longest running first. */
  running: LockRunning[];
  /** The person's names for groups of jobs. */
  labels: LockLabel[];
}

/** A job running now, on the lock it counts as. */
export interface LockRunning {
  jobId: string;
  loopId: string;
  loop: string;
  project: string | null;
  machine: string;
  job: string;
  lock: string | null;
  group: LockGroup;
  since: string;
  task?: LockTask;
  /** What it does with the lock, where it says: "records the trailer". */
  reason?: string;
}

/** The key a lock goes by: its PC and name, or for an unnamed one, its PC, project and kind of job. */
export function lockKey(w: { machine: string; lock: string | null; project: string | null; job: string | null }): string {
  return w.lock ? `${w.machine}\u0000lock\u0000${w.lock}` : `${w.machine}\u0000job\u0000${w.project ?? ''}\u0000${w.job ?? LOOP_STATUS_LOCKED}`;
}

/** When a job counts as ended (loopJobEnd), or now while it runs. */
function jobEnd(j: LoopJob, now: number): number {
  return loopJobEnd(j, now) ?? now;
}

/**
 * Every job known: the history's, with each loop's own list taking precedence (it's the same job,
 * as up to date). The loop's name, project and PC are today's where the loop is still there.
 */
export function mergeLockJobs(loops: readonly Loop[], history: readonly LockJob[]): LockJob[] {
  const byId = new Map<string, LockJob>();
  const loopsById = new Map(loops.map((l) => [l.id, l]));
  for (const h of history) {
    const l = loopsById.get(h.loopId);
    byId.set(h.id, l ? { ...h, loop: l.name, project: l.project, machine: l.machine } : h);
  }
  for (const l of loops) {
    for (const j of l.jobs ?? []) {
      // An end the history has and the loop's copy lost (see settleLoopJobs) stays.
      if (!j.endedAt && byId.get(j.id)?.endedAt) continue;
      byId.set(j.id, { ...j, loopId: l.id, loop: l.name, project: l.project, machine: l.machine });
    }
  }
  return [...byId.values()];
}

/**
 * The loop with the end of any job its own list still has open but the history says ended. The loop
 * is one document many calls rewrite whole: one that read it before the job's end came writes the
 * job back as running. The history keeps each job on its own, so it keeps the end.
 */
export function settleLoopJobs<T extends Pick<Loop, 'jobs'>>(loop: T, history: ReadonlyMap<string, Pick<LoopJob, 'state' | 'startedAt' | 'endedAt'>>): T {
  if (!loop.jobs?.some((j) => !j.endedAt && history.get(j.id)?.endedAt)) return loop;
  return {
    ...loop,
    jobs: loop.jobs.map((j) => {
      const h = history.get(j.id);
      return !j.endedAt && h?.endedAt ? { ...j, state: h.state, startedAt: j.startedAt ?? h.startedAt, endedAt: h.endedAt } : j;
    }),
  };
}

/** A job with the lock it counts as, once the person's names are given. */
interface Job extends LockJob {
  eff: string | null;
}

function withLocks(jobs: readonly LockJob[], labels: ReadonlyMap<string, LockLabel>): Job[] {
  return jobs.map((j) => ({ ...j, eff: labeledLock(lockGroupOf(j.machine, j.lock, j.project, j.name), labels) }));
}

interface Span {
  job: Job;
  from: number;
  to: number;
  unended: boolean;
}

/**
 * Whether a job runs on the lock a wait waits for (`lock` as named, by the person or the queue).
 * Unnamed, that's the project's jobs of the same kind; a loop saying Locked without a name could be
 * waiting for any of its project's jobs the queue didn't name.
 */
function sameLock(w: { machine: string; lock: string | null; project: string | null; job: string | null }, j: Job): boolean {
  if (j.machine !== w.machine) return false;
  if (w.lock) return j.eff === w.lock;
  if (w.job === null) return !j.lock && j.project === w.project;
  return j.eff === null && j.project === w.project && j.name === w.job;
}

/**
 * Splits [from, to] among the jobs running on the lock: at each moment, the time goes evenly to
 * what runs then, or to `unheld` when nothing does.
 */
function holdersOf(from: number, to: number, running: Span[], exclude: string | null): { holders: LockHolder[]; unheld: number } {
  const spans = running.filter((s) => s.job.id !== exclude && s.from < to && s.to > from);
  const points = [...new Set([from, to, ...spans.flatMap((s) => [s.from, s.to]).filter((t) => t > from && t < to)])].sort((a, b) => a - b);
  const share = new Map<string, number>();
  let unheld = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const mid = (a + b) / 2;
    const on = spans.filter((s) => s.from <= mid && mid < s.to);
    const dt = (b - a) / 1000;
    if (on.length === 0) unheld += dt;
    for (const s of on) share.set(s.job.id, (share.get(s.job.id) ?? 0) + dt / on.length);
  }
  const holders = spans
    .filter((s) => (share.get(s.job.id) ?? 0) > 0)
    .map((s) => ({
      jobId: s.job.id,
      loopId: s.job.loopId,
      loop: s.job.loop,
      project: s.job.project,
      job: s.job.name,
      seconds: share.get(s.job.id)!,
      ...(s.unended ? { unended: true } : {}),
      ...withTask(s.job),
    }))
    .sort((x, y) => y.seconds - x.seconds);
  return { holders, unheld };
}

/** The task a job is for and what it does with the lock, where it says. */
function withTask(j: LoopJob): { task?: LockTask; reason?: string } {
  const task = lockTaskOf(j);
  return { ...(task ? { task } : {}), ...(j.reason ? { reason: j.reason } : {}) };
}

/**
 * The waits that ended in the period or still go on, newest first: each job's time in the queue,
 * and each stretch a loop said it was Locked (where it isn't its own job's wait already).
 */
export function lockWaits(loops: readonly Loop[], history: readonly LockJob[], now: number, since: number, labelList: readonly LockLabel[] = []): LockWait[] {
  const labels = labelMap(labelList);
  const jobs = withLocks(history, labels);
  const running: Span[] = jobs
    .filter((j) => j.startedAt)
    .map((j) => {
      const from = Date.parse(j.startedAt!);
      const to = Math.max(from, jobEnd(j, now));
      return { job: j, from, to, unended: !j.endedAt && to < now };
    });
  const waits: LockWait[] = [];
  for (const j of jobs) {
    const from = Date.parse(j.queuedAt);
    const end = jobEnd(j, now);
    const neverStarted = !j.startedAt && end < now;
    const to = j.startedAt ? Math.min(Date.parse(j.startedAt), end) : end;
    if (to <= since || (to - from) / 1000 < LOCK_WAIT_MIN_SECONDS) continue;
    const lock = j.eff;
    const { holders, unheld } = holdersOf(Math.max(from, since), to, running.filter((s) => sameLock({ machine: j.machine, lock, project: j.project, job: j.name }, s.job)), j.id);
    waits.push({
      id: j.id,
      kind: 'job',
      loopId: j.loopId,
      loop: j.loop,
      project: j.project,
      machine: j.machine,
      job: j.name,
      lock,
      group: lockGroupOf(j.machine, j.lock, j.project, j.name),
      ...withTask(j),
      from: j.queuedAt,
      to: new Date(to).toISOString(),
      seconds: (to - from) / 1000,
      inPeriod: (to - Math.max(from, since)) / 1000,
      open: !j.startedAt && to >= now,
      ...(neverStarted ? { neverStarted: true } : {}),
      holders,
      unheld,
    });
  }
  // The loops' own Locked stretches, from the runs they keep.
  const jobWaits = new Map<string, { from: number; to: number }[]>();
  for (const w of waits) jobWaits.set(w.loopId, [...(jobWaits.get(w.loopId) ?? []), { from: Date.parse(w.from), to: Date.parse(w.to) }]);
  for (const l of loops) {
    const stretches: { from: number; to: number; lock: string | null; open: boolean }[] = [];
    for (const r of l.runs) {
      for (const s of r.segments ?? []) {
        if (shownLoopStatus(s.name) === LOOP_STATUS_LOCKED) stretches.push({ from: Date.parse(s.from), to: Date.parse(s.to), lock: s.lock ?? null, open: false });
      }
    }
    if (l.status && !l.status.auto && shownLoopStatus(l.status.name) === LOOP_STATUS_LOCKED && l.runs[0] && !l.runs[0].endedAt) {
      stretches.push({ from: Date.parse(l.status.since), to: now, lock: l.status.lock ?? null, open: true });
    }
    for (const s of stretches) {
      if (s.to <= since || (s.to - s.from) / 1000 < LOCK_WAIT_MIN_SECONDS) continue;
      if ((jobWaits.get(l.id) ?? []).some((w) => w.from <= s.from && w.to >= s.to)) continue;
      const group = lockGroupOf(l.machine, s.lock, l.project, null);
      const lock = labeledLock(group, labels);
      const { holders, unheld } = holdersOf(Math.max(s.from, since), s.to, running.filter((x) => sameLock({ machine: l.machine, lock, project: l.project, job: null }, x.job)), null);
      waits.push({
        id: `${l.id}@${new Date(s.from).toISOString()}`,
        kind: 'status',
        loopId: l.id,
        loop: l.name,
        project: l.project,
        machine: l.machine,
        job: null,
        lock,
        group,
        from: new Date(s.from).toISOString(),
        to: new Date(s.to).toISOString(),
        seconds: (s.to - s.from) / 1000,
        inPeriod: (s.to - Math.max(s.from, since)) / 1000,
        open: s.open,
        holders,
        unheld,
      });
    }
  }
  return waits.sort((a, b) => b.to.localeCompare(a.to) || b.from.localeCompare(a.from));
}

/** The first UTC day ("2026-12-09") of a period of `days` days ending today (whole days, rounded up), as the Loops tab counts days. */
export function lockFirstDay(now: number, days: number): string {
  return new Date(now - (Math.max(1, Math.ceil(days - 1e-9)) - 1) * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Each loop's Locked time over the period by its days, with a Locked status going on now (its part
 * in the period), and how far back its jobs are known. A period under a day counts only the status
 * going on now: a day's total can't tell which of its hours it was in.
 */
export function lockLoops(loops: readonly Loop[], jobs: readonly LockJob[], now: number, days: number): LockLoop[] {
  const firstDay = lockFirstDay(now, days);
  const byDay = days >= 1 - 1e-9;
  const oldest = new Map<string, string>();
  for (const j of jobs) if (!oldest.has(j.loopId) || j.queuedAt < oldest.get(j.loopId)!) oldest.set(j.loopId, j.queuedAt);
  return loops.map((l) => {
    let lockedSeconds = 0;
    for (const [day, d] of byDay ? Object.entries(l.days ?? {}) : []) {
      if (day < firstDay) continue;
      for (const [name, seconds] of Object.entries(d.statusSeconds)) if (shownLoopStatus(name) === LOOP_STATUS_LOCKED) lockedSeconds += seconds;
    }
    const open = l.runs[0] && !l.runs[0].endedAt ? l.runs[0] : null;
    if (open && l.status && !l.status.auto && shownLoopStatus(l.status.name) === LOOP_STATUS_LOCKED) lockedSeconds += Math.max(0, Math.min(now - Date.parse(l.status.since), days * 86_400_000) / 1000);
    return { id: l.id, name: l.name, project: l.project, machine: l.machine, lockedSeconds, historySince: oldest.get(l.id) ?? null };
  });
}

/** The jobs running now (started, not ended, not past their cap), the longest running first. */
export function lockRunning(history: readonly LockJob[], now: number, labelList: readonly LockLabel[] = []): LockRunning[] {
  return withLocks(history, labelMap(labelList))
    .filter((j) => j.startedAt && loopJobEnd(j, now) === null)
    .map((j) => ({
      jobId: j.id,
      loopId: j.loopId,
      loop: j.loop,
      project: j.project,
      machine: j.machine,
      job: j.name,
      lock: j.eff,
      group: lockGroupOf(j.machine, j.lock, j.project, j.name),
      since: j.startedAt!,
      ...withTask(j),
    }))
    .sort((a, b) => a.since.localeCompare(b.since));
}

/** Everything the Locks tab shows, from the loops, the job history and the person's names. */
export function locksReport(loops: readonly Loop[], history: readonly LockJob[], now: number, days: number, labels: readonly LockLabel[] = []): LocksResponse {
  const since = now - days * 86_400_000;
  const jobs = mergeLockJobs(loops, history);
  const oldest = jobs.reduce<string | null>((min, j) => (min === null || j.queuedAt < min ? j.queuedAt : min), null);
  return {
    now: new Date(now).toISOString(),
    days,
    since: new Date(since).toISOString(),
    historySince: oldest,
    loops: lockLoops(loops, jobs, now, days).filter((l) => l.lockedSeconds > 0 || l.historySince !== null),
    waits: lockWaits(loops, jobs, now, since, labels),
    running: lockRunning(jobs, now, labels),
    labels: [...labels],
  };
}

/** The name a lock goes by on the tab and what it is: the person's latest for it, else the queue's name. */
export function lockTitleOf(t: { machine: string; lock: string | null }, labels: readonly LockLabel[]): { name: string | null; about: string | null } {
  if (!t.lock) return { name: null, about: null };
  const mine = labels.filter((l) => l.machine === t.machine && lockName(l.name) === t.lock).sort((a, b) => b.at.localeCompare(a.at));
  return { name: mine[0]?.name ?? t.lock, about: mine.find((l) => l.about)?.about ?? null };
}

// ---- Totals, for the tab ----

export interface LockHolderTotal {
  /** The loop's id and the job's name. */
  key: string;
  loopId: string;
  loop: string;
  job: string;
  /** Others' wait it held, in seconds. */
  seconds: number;
  /** Waits it held up. */
  waits: number;
  /** The loops it held up, the most first, with the seconds of each. */
  heldUp: { loopId: string; loop: string; seconds: number }[];
  /** Of `seconds`, the part from its jobs that never said they ended. */
  unendedSeconds: number;
  /** The tasks its jobs were for, the most held first. */
  tasks: LockTaskTotal[];
}

/** A task, and the others' wait its jobs held. */
export interface LockTaskTotal extends LockTask {
  /** The project of the jobs that were for it. */
  project: string | null;
  seconds: number;
  /** The loops whose jobs were for it. */
  loops: string[];
}

export interface LockTotal {
  key: string;
  machine: string;
  /** For a lock with no name: the project and kind of job ("Build"; null for a loop saying Locked) whose jobs share it. */
  project: string | null;
  job: string | null;
  lock: string | null;
  /** What the tab calls it: the person's name, else the queue's; null while it has none. */
  name: string | null;
  /** What it is, where the person said. */
  about: string | null;
  /** The groups of jobs it's made of (the person can name each), the most waited first. */
  groups: (LockGroup & { seconds: number; waits: number })[];
  /** The jobs on it now. */
  holding: LockRunning[];
  /** The tasks of the jobs that held it, the most first. */
  tasks: LockTaskTotal[];
  waits: number;
  open: number;
  /** All its waits added up (in the period). */
  seconds: number;
  longest: number;
  median: number;
  /** The loops that waited, the most first. */
  waiting: { loopId: string; loop: string; seconds: number; waits: number }[];
  /** What ran on it while they waited, the most first. */
  holders: LockHolderTotal[];
  unheld: number;
  /** The jobs' names that waited ("Build", "Tests"; Locked for a loop's own Locked status), the most first. */
  jobs: { job: string; seconds: number; waits: number }[];
}

export interface LockLoopTotal extends LockLoop {
  /** Time at least one of its jobs (or the loop itself) waited, in the period: overlapping waits count once. */
  heldUpSeconds: number;
  waits: number;
  longest: number;
  /** What held it up, the most first. */
  heldBy: LockHolderTotal[];
  /** Its jobs that never said they started, left out of the rest. */
  neverStarted: number;
}

export interface LockSummary {
  /** The waits counted, newest first: those that never started are in `neverStarted` instead. */
  waits: LockWait[];
  /** Jobs the queue never said ran: the Loops tab counts each as Locked until its cap. */
  neverStarted: LockWait[];
  /** Every lock waited for in the period, the most first, then those held now that no one waited for. */
  locks: LockTotal[];
  holders: LockHolderTotal[];
  /** Loops that waited or were Locked by their days, the most held up first. */
  loops: LockLoopTotal[];
  /** All the waits added up, and the part with nothing reported running. */
  seconds: number;
  unheld: number;
  /** Of the holders' share, the part from jobs that never said they ended. */
  unendedSeconds: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function addTask(into: LockTaskTotal[], task: LockTask | undefined, seconds: number, loop: string, project: string | null): void {
  if (!task) return;
  const had = into.find((t) => t.project === project && (task.key ? t.key === task.key : !t.key && t.title === task.title));
  if (had) {
    had.seconds += seconds;
    if (!had.loops.includes(loop)) had.loops.push(loop);
    if (task.from === 'queue') had.from = 'queue';
    if (!had.title && task.title) had.title = task.title;
  } else into.push({ ...task, project, seconds, loops: [loop] });
}

const sortedTasks = (list: LockTaskTotal[]): LockTaskTotal[] => list.sort((a, b) => b.seconds - a.seconds);

function addHolders(into: Map<string, LockHolderTotal>, w: LockWait): void {
  for (const h of w.holders) {
    const key = `${h.loopId}\u0000${h.job}`;
    const t = into.get(key) ?? { key, loopId: h.loopId, loop: h.loop, job: h.job, seconds: 0, waits: 0, heldUp: [], unendedSeconds: 0, tasks: [] };
    t.seconds += h.seconds;
    t.waits += 1;
    if (h.unended) t.unendedSeconds += h.seconds;
    addTask(t.tasks, h.task, h.seconds, h.loop, h.project);
    const held = t.heldUp.find((x) => x.loopId === w.loopId);
    if (held) held.seconds += h.seconds;
    else t.heldUp.push({ loopId: w.loopId, loop: w.loop, seconds: h.seconds });
    into.set(key, t);
  }
}

function sortedHolders(m: Map<string, LockHolderTotal>): LockHolderTotal[] {
  const list = [...m.values()];
  for (const t of list) {
    t.heldUp.sort((a, b) => b.seconds - a.seconds);
    sortedTasks(t.tasks);
  }
  return list.sort((a, b) => b.seconds - a.seconds);
}

/** Seconds covered by any of the spans, each cut to start no earlier than `since`. */
function unionSeconds(spans: { from: number; to: number }[], since: number): number {
  const sorted = spans.map((s) => ({ from: Math.max(s.from, since), to: s.to })).filter((s) => s.to > s.from).sort((a, b) => a.from - b.from);
  let total = 0;
  let end = -Infinity;
  for (const s of sorted) {
    if (s.to <= end) continue;
    total += s.to - Math.max(s.from, end);
    end = s.to;
  }
  return total / 1000;
}

/** Whether a job running now is on a lock (as sameLock, for the totals). */
function runsOn(t: Pick<LockTotal, 'machine' | 'lock' | 'project' | 'job'>, r: LockRunning): boolean {
  if (r.machine !== t.machine) return false;
  if (t.lock) return r.lock === t.lock;
  if (t.job === null) return !r.group.lock && r.project === t.project;
  return r.lock === null && r.project === t.project && r.job === t.job;
}

/** The totals the tab shows, for one project or all of them. */
export function summarizeLocks(report: LocksResponse, project: string | null): LockSummary {
  const since = Date.parse(report.since);
  const mine = report.waits.filter((w) => !project || w.project === project);
  const waits = mine.filter((w) => !w.neverStarted);
  const neverStarted = mine.filter((w) => w.neverStarted);
  const loops = report.loops.filter((l) => !project || l.project === project);
  type Entry = { total: LockTotal; holders: Map<string, LockHolderTotal>; seconds: number[]; groups: Map<string, LockGroup & { seconds: number; waits: number }> };
  const locks = new Map<string, Entry>();
  const holders = new Map<string, LockHolderTotal>();
  const byLoop = new Map<string, { waits: number; longest: number; holders: Map<string, LockHolderTotal>; spans: { from: number; to: number }[] }>();
  for (const w of waits) {
    const key = lockKey(w);
    const entry: Entry = locks.get(key) ?? {
      total: {
        key,
        machine: w.machine,
        project: w.lock ? null : w.project,
        job: w.lock ? null : w.job,
        lock: w.lock,
        ...lockTitleOf(w, report.labels ?? []),
        groups: [],
        holding: [],
        tasks: [],
        waits: 0,
        open: 0,
        seconds: 0,
        longest: 0,
        median: 0,
        waiting: [],
        holders: [],
        unheld: 0,
        jobs: [],
      },
      holders: new Map<string, LockHolderTotal>(),
      seconds: [],
      groups: new Map(),
    };
    const t = entry.total;
    // Waits from before groups were kept stand for their own.
    const wg = w.group ?? lockGroupOf(w.machine, w.lock, w.project, w.job);
    const groupKey = lockKey(wg);
    const group = entry.groups.get(groupKey) ?? { ...wg, seconds: 0, waits: 0 };
    group.seconds += w.inPeriod;
    group.waits += 1;
    entry.groups.set(groupKey, group);
    for (const h of w.holders) addTask(t.tasks, h.task, h.seconds, h.loop, h.project);
    t.waits += 1;
    if (w.open) t.open += 1;
    t.seconds += w.inPeriod;
    t.longest = Math.max(t.longest, w.seconds);
    t.unheld += w.unheld;
    entry.seconds.push(w.seconds);
    const waiting = t.waiting.find((x) => x.loopId === w.loopId);
    if (waiting) {
      waiting.seconds += w.inPeriod;
      waiting.waits += 1;
    } else t.waiting.push({ loopId: w.loopId, loop: w.loop, seconds: w.inPeriod, waits: 1 });
    const jobName = w.job ?? LOOP_STATUS_LOCKED;
    const job = t.jobs.find((x) => x.job === jobName);
    if (job) {
      job.seconds += w.inPeriod;
      job.waits += 1;
    } else t.jobs.push({ job: jobName, seconds: w.inPeriod, waits: 1 });
    addHolders(entry.holders, w);
    locks.set(key, entry);
    addHolders(holders, w);
    const l = byLoop.get(w.loopId) ?? { waits: 0, longest: 0, holders: new Map<string, LockHolderTotal>(), spans: [] };
    l.waits += 1;
    l.longest = Math.max(l.longest, w.seconds);
    l.spans.push({ from: Date.parse(w.from), to: Date.parse(w.to) });
    addHolders(l.holders, w);
    byLoop.set(w.loopId, l);
  }
  const running = (report.running ?? []).filter((r) => !project || r.project === project);
  const lockTotals: LockTotal[] = [...locks.values()]
    .map(({ total, holders: h, seconds, groups }) => ({
      ...total,
      groups: [...groups.values()].sort((a, b) => b.seconds - a.seconds),
      holding: running.filter((r) => runsOn(total, r)),
      tasks: sortedTasks(total.tasks),
      median: median(seconds),
      waiting: total.waiting.sort((a, b) => b.seconds - a.seconds),
      jobs: total.jobs.sort((a, b) => b.seconds - a.seconds),
      holders: sortedHolders(h),
    }))
    .sort((a, b) => b.seconds - a.seconds);
  // Locks held now that no one waited for in the period: the tab still shows what's taken.
  for (const r of running) {
    const t = { machine: r.machine, lock: r.lock, project: r.lock ? null : r.project, job: r.lock ? null : r.job };
    const key = lockKey(t);
    if (lockTotals.some((x) => x.key === key)) continue;
    lockTotals.push({
      key,
      ...t,
      ...lockTitleOf(t, report.labels ?? []),
      groups: [{ ...r.group, seconds: 0, waits: 0 }],
      holding: running.filter((x) => runsOn(t, x)),
      tasks: [],
      waits: 0,
      open: 0,
      seconds: 0,
      longest: 0,
      median: 0,
      waiting: [],
      holders: [],
      unheld: 0,
      jobs: [],
    });
  }
  const loopTotals: LockLoopTotal[] = loops
    .map((l) => {
      const b = byLoop.get(l.id);
      return {
        ...l,
        heldUpSeconds: b ? unionSeconds(b.spans, since) : 0,
        waits: b?.waits ?? 0,
        longest: b?.longest ?? 0,
        heldBy: b ? sortedHolders(b.holders) : [],
        neverStarted: neverStarted.filter((w) => w.loopId === l.id).length,
      };
    })
    .filter((l) => l.waits > 0 || l.lockedSeconds > 0 || l.neverStarted > 0)
    .sort((a, b) => b.heldUpSeconds - a.heldUpSeconds || b.lockedSeconds - a.lockedSeconds);
  const holderTotals = sortedHolders(holders);
  return {
    waits,
    neverStarted,
    locks: lockTotals,
    holders: holderTotals,
    loops: loopTotals,
    seconds: waits.reduce((s, w) => s + w.inPeriod, 0),
    unheld: waits.reduce((s, w) => s + w.unheld, 0),
    unendedSeconds: holderTotals.reduce((s, h) => s + h.unendedSeconds, 0),
  };
}

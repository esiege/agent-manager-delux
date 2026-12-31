// A lock, reviewed on its own like a loop: what the manager's numbers on it show (findings, worked
// out here so the Locks tab shows them with no one asked), then a fresh, read-only session in the
// folder of the project whose loops wait for it, which reads its lock and queue scripts and answers
// questions about what holds the loops up there. Reviews are kept on that project's record
// (TaskProject.lockReviews), beside its task reviews. A suggestion is asked of the project's lead
// loop (a comment), or applied here when it names groups of jobs as one lock.

import { LOOP_JOB_LONG_SECONDS, type LoopFinding, type LoopReviewItem, type LoopReviewSource } from './contract';
import { lockGroupOf, lockKey, lockPeriodText, summarizeLocks, type LockGroup, type LockJob, type LockLabel, type LocksResponse, type LockSummary, type LockTotal } from './locks';

export const LOCK_REVIEW_QUESTIONS = [
  {
    id: 'processes',
    title: 'What it is',
    text: 'What process do these jobs take turns at (read the lock and queue scripts)? Is it named the same in every loop and script, and do other groups of jobs below take turns at it too?',
  },
  { id: 'bottlenecks', title: 'Bottlenecks', text: 'What holds the loops up on it most, and why: which jobs hold it long, or hold it while doing nothing that needs it?' },
  {
    id: 'gaps',
    title: 'Gaps in the reporting',
    text: 'Where do the numbers on it miss: jobs that never say they started or ended, waits with nothing reported running, loops saying Locked without naming it? What in the scripts causes each?',
  },
  {
    id: 'waiting',
    title: 'Less waiting',
    text: 'How could the loops wait less for it: run work off it (from a build snapshot), split or batch it, order the queue differently, or run a second copy of the process?',
  },
  { id: 'next', title: 'What next', text: 'What should change first, in order, and why?' },
] as const;

export type LockReviewQuestionId = (typeof LOCK_REVIEW_QUESTIONS)[number]['id'];

/** name: give groups of jobs one name (one lock); script: change a lock or queue script; loop: what a loop does; schedule: when or how work runs. */
export const LOCK_REVIEW_KINDS = ['name', 'script', 'loop', 'schedule', 'other'] as const;
export type LockReviewKind = (typeof LOCK_REVIEW_KINDS)[number];

/** A project's locks in numbers when a review was asked: what it's measured against. */
export interface LockReviewMetrics {
  days: number;
  waits: number;
  /** All the waits added up, and the part with nothing reported running, in seconds. */
  seconds: number;
  unheld: number;
  locks: number;
  /** Locks with a name, the person's or the queue's. */
  named: number;
  longest: number;
  neverStarted: number;
  /** Holding by jobs that never said they ended, in seconds. */
  unendedSeconds: number;
  /** Loops that waited. */
  loops: number;
}

/** A group of jobs as the reviewer is given it, with the id its suggestions name it by ("G1"). */
export interface LockReviewGroup extends LockGroup {
  id: string;
  /** The lock it counts as now: its name, or null while it has none. */
  name: string | null;
  seconds: number;
  waits: number;
}

/** A change the review suggests, most worth doing first. */
export interface LockReviewSuggestion {
  text: string;
  why?: string;
  /** What it would gain, in a few words: "cuts 6 h of waiting a week". */
  saves?: string;
  effort?: 'small' | 'medium' | 'large';
  kind?: LockReviewKind;
  /** The loops it is about, by name. */
  loops?: string[];
  /** For a name: the groups (by id) that are one process, its name, and what it is. */
  groups?: string[];
  name?: string;
  about?: string;
  refs?: string[];
  /** Asked of the lead loop or a session of the project (a comment, whose answer says it's done), named here, or skipped. */
  state?: 'asked' | 'named' | 'skipped';
  stateAt?: string;
  commentId?: string;
  /** The loop it was asked of (its id), or null when a session of the project was. */
  askedLoop?: string | null;
  /** In GET /locks/reviews only: the answer to the comment it was asked in, and who gave it. */
  reply?: string | null;
  repliedBy?: string | null;
  repliedAt?: string | null;
  /** The earlier suggestion it takes back, by its number there ("1.3"): earlier reviews are given numbered. */
  undoes?: string;
  /** In the reviews the owner reads only: where it has got to (done once the tasks it was filed as are), and its effect since. */
  progress?: import('./reviewOutcome').SuggestionProgress | null;
  effect?: import('./reviewOutcome').SuggestionEffect | null;
}

export interface LockReviewAnswer {
  summary: string;
  working: LoopReviewItem[];
  notWorking: LoopReviewItem[];
  issues: LoopReviewItem[];
  suggestions: LockReviewSuggestion[];
  answers: { question: string; answer: string; refs?: string[] }[];
}

export interface LockReview {
  id: string;
  by: string;
  askedAt: string;
  /** The project whose folder it's reviewed from: the one whose loops wait for the lock. */
  project: string;
  /** The lock it's about, as the tab had it then; its name; and its groups of jobs, which find it on the tab after it's renamed or joined to another. */
  lock: LockGroup;
  lockName: string;
  lockGroups: LockGroup[];
  /** The period its numbers cover. */
  days: number;
  questions: string[];
  findings: LoopFinding[];
  metrics: LockReviewMetrics;
  /** The manager's numbers on the locks as text, sent with the questions. */
  facts: string;
  /** What came of the earlier reviews of the same item, as the reviewer was told it. Missing on the first, and on reviews from before. */
  earlier?: string;
  /** The groups of jobs the facts name by id, for a suggestion that names some as one lock. */
  groups: LockReviewGroup[];
  /** The PC asked to start the reviewer, and the session whose folder it reads. */
  machine: string;
  agentId: string;
  agentName: string;
  launch: { sentAt: string | null; status: 'started' | 'failed' | null; reason: string | null };
  startedAt: string | null;
  failed: string | null;
  answeredAt: string | null;
  answer: LockReviewAnswer | null;
  source?: LoopReviewSource | null;
  cost?: { usd: number | null; seconds: number | null } | null;
  refsDropped?: number;
}

export const LOCK_REVIEW_LIMITS = {
  /** On a project, all its locks' together. */
  reviewsKept: 20,
  extraLength: 4000,
} as const;

/** GET /api/v1/locks/reviews?project=, as the owner: the project's lock reviews, newest first. */
export interface LockReviewsResponse {
  project: string;
  reviews: LockReview[];
}

/** POST /api/v1/locks/review, as the owner. */
export interface LockReviewAskInput {
  project: string;
  /** The lock: {"machine", "lock"}, or for an unnamed one {"machine", "project", "job"}. */
  lock: LockGroup;
  questions: LockReviewQuestionId[];
  extra?: string;
  /** The period the numbers cover, in days: 5 minutes (5/1440) to a year. Default 7. */
  days?: number;
}

/** A review for a PC's heartbeat to start a reviewer for, in the folder of a session of the project. */
export interface LockReviewOrder {
  project: string;
  review: string;
  agentId: string;
}

/** POST /api/v1/locks/review-launch, with a machine key. */
export interface LockReviewLaunchInput {
  project: string;
  review: string;
  machine: string;
  status: 'started' | 'failed';
  reason?: string;
}

/** GET /api/v1/locks/review-job?project=&review=, with a machine key. */
export interface LockReviewJob {
  review: LockReview;
  prompt: string;
  /** As LoopReviewJob's. */
  apiKey?: { id: string; name: string } | null;
  /** As LoopReviewJob's. */
  plans?: { id: string; name: string }[];
}

/** POST /api/v1/locks/review-answer, with a machine key: the reviewer's answer, or why there is none. */
export interface LockReviewAnswerInput {
  project: string;
  review: string;
  answer?: LockReviewAnswer;
  failed?: string;
  source?: LoopReviewSource;
  cost?: { usd: number | null; seconds: number | null };
  refsDropped?: number;
}

/** POST /api/v1/locks/review-suggestion, as the owner: ask for it, name the groups it names, skip it, or take that back. */
export interface LockReviewSuggestionInput {
  project: string;
  review: string;
  index: number;
  action: 'do' | 'name' | 'skip' | 'reset';
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "45 s", "12 min", "3.4 h". */
export const lockSpan = (s: number) => (s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '0%');

/** A group of jobs in words: "the Build jobs", "jobs the queue calls "build"", "the loops saying Locked". */
export function lockGroupText(g: LockGroup): string {
  if (g.lock) return `jobs the queue calls "${g.lock}"`;
  return g.job ? `the ${g.job} jobs` : 'the loops saying Locked without a name';
}

/** A lock in words: its name, or for one with none, its groups ("the Art jobs"). */
export function lockTotalText(t: Pick<LockTotal, 'name' | 'groups' | 'project' | 'job'>): string {
  return t.name ? `"${t.name}"` : t.groups.length ? t.groups.map(lockGroupText).join(', ') : lockGroupText({ machine: '', lock: null, project: t.project, job: t.job });
}

export function lockReviewMetrics(summary: LockSummary, days: number): LockReviewMetrics {
  const locks = summary.locks.filter((l) => l.waits > 0);
  return {
    days,
    waits: summary.waits.length,
    seconds: summary.seconds,
    unheld: summary.unheld,
    locks: locks.length,
    named: locks.filter((l) => l.name).length,
    longest: summary.waits.reduce((m, w) => Math.max(m, w.seconds), 0),
    neverStarted: summary.neverStarted.length,
    unendedSeconds: summary.unendedSeconds,
    loops: summary.loops.filter((l) => l.waits > 0).length,
  };
}

/**
 * The groups of a project's jobs queued in the period, waited for or not, with the name each counts
 * under: a job kind that never waited (it has its own lock while unnamed) can still be one process
 * with another, and a review should be able to say so.
 */
export function lockJobGroups(jobs: readonly LockJob[], project: string, since: number, labels: readonly LockLabel[] = []): (LockGroup & { name: string | null })[] {
  const fold = (v: string | null) => (v ?? '').trim().toLowerCase();
  const out = new Map<string, LockGroup & { name: string | null }>();
  for (const j of jobs) {
    if (fold(j.project) !== fold(project) || Date.parse(j.endedAt ?? j.startedAt ?? j.queuedAt) < since) continue;
    const g = lockGroupOf(j.machine, j.lock, j.project, j.name);
    const key = lockKey(g);
    if (out.has(key)) continue;
    const label = labels.filter((l) => lockKey(l) === key).sort((a, b) => b.at.localeCompare(a.at))[0];
    out.set(key, { ...g, name: label?.name || g.lock });
  }
  return [...out.values()];
}

/** A lock as the tab shows it: its name, or the project's kind of job taken as its process ("TwistedVanworld · Build"). */
export function lockDisplayName(l: { name?: string | null; lock: string | null; project: string | null; job: string | null }): string {
  return l.name ?? l.lock ?? `${l.project ?? 'No project'} · ${l.job ?? 'Locked (the loop said)'}`;
}

/** The locks report cut to one lock: its waits, the jobs on it now, and the loops that waited for it. */
export function lockOnly(report: LocksResponse, key: string): LocksResponse {
  const lock = summarizeLocks(report, null).locks.find((l) => l.key === key);
  const holding = new Set(lock?.holding.map((r) => r.jobId) ?? []);
  const waits = report.waits.filter((w) => lockKey(w) === key);
  const loops = new Set(waits.map((w) => w.loopId));
  return { ...report, waits, running: (report.running ?? []).filter((r) => holding.has(r.jobId)), loops: report.loops.filter((l) => loops.has(l.id)) };
}

/**
 * A lock's numbers from one time to another (to now when there's no end), as a review's are, for
 * setting against the numbers it was asked with: only waits that began in it count. The report
 * holds waits from its own period on, so a start before that is cut to it (`cut`). Null when no
 * time of it is in the report.
 */
export function lockMetricsBetween(report: LocksResponse, key: string, from: string, until: string | null): (LockReviewMetrics & { cut: boolean }) | null {
  const start = Math.max(Date.parse(from), Date.parse(report.since));
  const end = Math.min(until ? Date.parse(until) : Infinity, Date.parse(report.now));
  if (!(end > start)) return null;
  const one = lockOnly(report, key);
  const waits = one.waits.filter((w) => {
    const t = Date.parse(w.from);
    return t >= start && t < end;
  });
  const summary = summarizeLocks({ ...one, waits, since: new Date(start).toISOString() }, null);
  return { ...lockReviewMetrics(summary, (end - start) / 86_400_000), cut: start > Date.parse(from) };
}

/** Whether a review is about this lock: one of the groups it had then is one of the lock's now. */
export function lockReviewIsOn(review: Pick<LockReview, 'lock' | 'lockGroups'>, lock: { key: string; groups: readonly LockGroup[] }): boolean {
  if (!review.lock) return false;
  if (lockKey(review.lock) === lock.key) return true;
  const now = new Set(lock.groups.map(lockKey));
  return (review.lockGroups ?? []).some((g) => now.has(lockKey(g)));
}

/** The project a lock is reviewed from: the one whose loops waited for it most, else whose jobs hold it or make it up. */
export function lockProjectOf(lock: Pick<LockTotal, 'key' | 'project' | 'groups' | 'holding'>, waits: readonly { project: string | null; lock: string | null; machine: string; job: string | null; inPeriod: number }[]): string | null {
  const by = new Map<string, number>();
  for (const w of waits) if (w.project && lockKey(w) === lock.key) by.set(w.project, (by.get(w.project) ?? 0) + w.inPeriod);
  return [...by].sort((a, b) => b[1] - a[1])[0]?.[0] ?? lock.project ?? lock.holding[0]?.project ?? lock.groups.find((g) => g.project)?.project ?? null;
}

/**
 * The groups of jobs a review names by id: the lock's own, the most waited first, then the
 * project's others (other locks' groups on the PC, and kinds of jobs that never waited).
 */
export function lockReviewGroups(summary: LockSummary, others: readonly (LockGroup & { name: string | null; seconds?: number; waits?: number })[] = []): LockReviewGroup[] {
  const seen = new Map<string, Omit<LockReviewGroup, 'id'>>();
  for (const l of summary.locks) {
    for (const g of l.groups) {
      const key = lockKey(g);
      if (!seen.has(key)) seen.set(key, { machine: g.machine, lock: g.lock, project: g.project, job: g.job, name: l.name, seconds: g.seconds, waits: g.waits });
    }
  }
  const waited = [...seen.values()].sort((a, b) => b.seconds - a.seconds);
  const rest = others
    .filter((g) => !seen.has(lockKey(g)))
    .filter((g, i, all) => all.findIndex((x) => lockKey(x) === lockKey(g)) === i)
    .map((g) => ({ machine: g.machine, lock: g.lock, project: g.project, job: g.job, name: g.name, seconds: g.seconds ?? 0, waits: g.waits ?? 0 }))
    .sort((a, b) => b.seconds - a.seconds || (a.job ?? a.lock ?? '').localeCompare(b.job ?? b.lock ?? ''));
  return [...waited, ...rest].map((g, i) => ({ id: `G${i + 1}`, ...g }));
}

/** What the lock numbers show for a project, most pressing first, each with the question it raises. */
export function lockFindings(summary: LockSummary, now: number): LoopFinding[] {
  const out: LoopFinding[] = [];
  const locks = summary.locks.filter((l) => l.waits > 0);
  if (locks.length === 1 && !locks[0]!.name) {
    out.push({
      id: 'unnamed',
      severity: 'medium',
      title: 'It has no name',
      detail: `Its jobs are taken as a lock of their own, so other jobs that wait for the same process show apart.`,
      question: 'No queued job names the lock it waits for. Which process do these jobs take their turn at, what is it called in the lock and queue scripts, and which other groups of jobs below take turns at it too?',
    });
  } else if (locks.length > 1 && locks.every((l) => !l.name)) {
    out.push({
      id: 'unnamed',
      severity: 'medium',
      title: 'No lock has a name',
      detail: `${plural(locks.length, 'group')} of jobs are each taken as a lock of their own, so jobs that wait for one process may show apart.`,
      question: 'No queued job names the lock it waits for. Which process does each group of jobs take its turn at, what is it called in the lock and queue scripts, and which groups are one lock?',
    });
  }
  if (summary.neverStarted.length >= 3) {
    const n = summary.neverStarted.length;
    const loops = [...new Set(summary.neverStarted.map((w) => w.loop))];
    out.push({
      id: 'never-started',
      severity: n >= 10 ? 'high' : 'medium',
      title: `${plural(n, 'job')} queued and never said ${n === 1 ? 'it' : 'they'} started`,
      detail: `From ${loops.slice(0, 4).join(', ')}${loops.length > 4 ? ` and ${loops.length - 4} more` : ''}. The Loops tab counts each as Locked for up to 6 hours.`,
      question: `${plural(n, 'job')} were queued and never said they started. Does the queue script say \`loop job start\` on every path, and does it drop jobs (a timeout, a cancel, a crash) without saying so?`,
    });
  }
  if (summary.unendedSeconds >= 3600) {
    out.push({
      id: 'unended',
      severity: summary.unendedSeconds >= 6 * 3600 ? 'high' : 'medium',
      title: `${lockSpan(summary.unendedSeconds)} of the holding is by jobs that never said they ended`,
      detail: 'A job without `loop job done` counts as running until 6 hours after it was queued, and takes a share of every wait meanwhile.',
      question: 'Some jobs never said they ended. Does the queue script say `loop job done` (or `--failed`) however a job ends, a failure or a cancel included?',
    });
  }
  const top = summary.holders[0];
  if (top && summary.seconds >= 3600 && top.seconds / summary.seconds >= 0.35) {
    out.push({
      id: 'top-holder',
      severity: top.seconds / summary.seconds >= 0.5 ? 'high' : 'medium',
      title: `${top.loop} · ${top.job} held the others up ${lockSpan(top.seconds)} (${share(top.seconds, summary.seconds)} of all the waiting)`,
      detail: `It held up ${top.heldUp
        .slice(0, 3)
        .map((h) => `${h.loop} ${lockSpan(h.seconds)}`)
        .join(', ')}.`,
      question: `${top.loop}'s ${top.job} jobs hold the lock for ${share(top.seconds, summary.seconds)} of all the waiting. Why do they take so long, and does all of that time need the lock?`,
    });
  }
  for (const l of locks) {
    if (l.seconds >= 3600 && l.unheld / l.seconds >= 0.3) {
      const name = lockTotalText(l);
      out.push({
        id: `unheld-${l.key}`,
        severity: l.unheld >= 4 * 3600 ? 'high' : 'medium',
        title: `Nothing reported running for ${share(l.unheld, l.seconds)} of the waits on ${name}`,
        detail: `${lockSpan(l.unheld)} of ${lockSpan(l.seconds)} waiting, with no job that reports holding it.`,
        question: `For ${share(l.unheld, l.seconds)} of the waits on ${name}, no job that reports was running on it. What held it then: another kind of job, a tool, the person, a job queued without agentctl?`,
      });
    }
    if (l.waits >= 5 && l.median >= 30 * 60) {
      const name = lockTotalText(l);
      out.push({
        id: `long-${l.key}`,
        severity: l.median >= 2 * 3600 ? 'high' : 'medium',
        title: `A typical wait for ${name} is ${lockSpan(l.median)}`,
        detail: `${plural(l.waits, 'wait')}, the longest ${lockSpan(l.longest)}.`,
        question: `Waiting for ${name} typically takes ${lockSpan(l.median)}. What would cut that?`,
      });
    }
  }
  const bare = summary.waits.filter((w) => w.kind === 'status' && !w.lock);
  if (bare.length >= 3) {
    out.push({
      id: 'bare-locked',
      severity: 'low',
      title: `Loops said Locked ${plural(bare.length, 'time')} without naming the lock`,
      detail: [...new Set(bare.map((w) => w.loop))].slice(0, 4).join(', '),
      question: 'Some loops say Locked without naming the lock. Do their instructions say which name to give (`loop status Locked --lock <name>`)?',
    });
  }
  // Hours on one job: most likely one that never said it ended.
  const long = summary.locks.flatMap((l) => l.holding).filter((r, i, all) => all.findIndex((x) => x.jobId === r.jobId) === i && now - Date.parse(r.since) >= LOOP_JOB_LONG_SECONDS * 1000);
  if (long.length) {
    out.push({
      id: 'running-long',
      severity: 'low',
      title: `${plural(long.length, 'job')} running for over 3 hours`,
      detail: long
        .slice(0, 4)
        .map((r) => `${r.loop} · ${r.job} (${lockSpan((now - Date.parse(r.since)) / 1000)})`)
        .join(', '),
      question: `${plural(long.length, 'job')} ${long.length === 1 ? 'has' : 'have'} been running for over 3 hours. Still going, or done without saying so?`,
    });
  }
  const order = { high: 0, medium: 1, low: 2 } as const;
  return out.sort((a, b) => order[a.severity] - order[b.severity]);
}

const line = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

/** The manager's numbers on a project's locks, for its reviewer: kept short (a few thousand characters). */
export function lockReviewFacts(project: string, summary: LockSummary, groups: readonly LockReviewGroup[], days: number, now: number, lockName?: string): string {
  const m = lockReviewMetrics(summary, days);
  const idOf = new Map(groups.map((g) => [lockKey(g), g.id]));
  const parts: string[] = [
    `${lockName ? `Lock: ${lockName}, as the Locks tab calls it. ` : ''}Project: ${project}. The last ${lockPeriodText(days)}, as of ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC.`,
    `A wait is a job queued before it ran (it waits for its lock), or a loop saying it was Locked. What ran on the lock meanwhile shares each wait, evenly at each moment.`,
    `Waits: ${m.waits}, added up ${lockSpan(m.seconds)}; nothing reported running for ${share(m.unheld, m.seconds)} of it. Longest: ${lockSpan(m.longest)}. ` +
      `Loops that waited: ${m.loops}. Locks: ${m.locks}, ${m.named} named.`,
  ];
  const locks = summary.locks.slice(0, 12).map((l) => {
    const held = l.holders
      .slice(0, 4)
      .map((h) => `${h.loop} · ${h.job} ${lockSpan(h.seconds)}${h.unendedSeconds >= 60 ? ` (${lockSpan(h.unendedSeconds)} by jobs that never said they ended)` : ''}`)
      .join(', ');
    const waiting = l.waiting
      .slice(0, 5)
      .map((w) => `${w.loop} ${lockSpan(w.seconds)}`)
      .join(', ');
    const tasks = l.tasks
      .slice(0, 3)
      .map((t) => `${t.key ? `${t.key} ` : ''}${line(t.title, 60)} ${lockSpan(t.seconds)}`)
      .join('; ');
    const holdingNow = l.holding
      .map((r) => `${r.loop} · ${r.job} for ${lockSpan((now - Date.parse(r.since)) / 1000)}${r.task?.key ? ` (${r.task.key})` : ''}${r.reason ? `: ${line(r.reason, 80)}` : ''}`)
      .join(', ');
    // What the jobs on it said they do, the jobs that held it and those that waited.
    const reasons = new Map<string, Set<string>>();
    for (const w of summary.waits) {
      if (lockKey(w) !== l.key) continue;
      for (const x of [{ job: w.job, reason: w.reason }, ...w.holders]) {
        if (x.job && x.reason) reasons.set(x.job, (reasons.get(x.job) ?? new Set()).add(line(x.reason, 80)));
      }
    }
    for (const r of l.holding) if (r.reason) reasons.set(r.job, (reasons.get(r.job) ?? new Set()).add(line(r.reason, 80)));
    const said = [...reasons].map(([job, set]) => `${job}: ${[...set].slice(0, 4).join('; ')}`).join(' | ');
    return (
      `- ${lockTotalText(l)}${l.name ? '' : ' (not named)'} on ${l.machine}${l.about ? `: ${line(l.about, 160)}` : ''}. Groups: ${l.groups.map((g) => `${idOf.get(lockKey(g)) ?? '?'} (${lockGroupText(g)})`).join(', ')}.\n` +
      `  ${plural(l.waits, 'wait')}, ${lockSpan(l.seconds)} in all, typical ${lockSpan(l.median)}, longest ${lockSpan(l.longest)}, nothing reported running ${share(l.unheld, l.seconds)}.` +
      `${held ? `\n  Held most by: ${held}.` : ''}${waiting ? `\n  Who waited: ${waiting}.` : ''}${tasks ? `\n  Tasks of the jobs that held it: ${tasks}.` : ''}${holdingNow ? `\n  Holding it now: ${holdingNow}.` : ''}${said ? `\n  What its jobs said they do: ${said}.` : ''}`
    );
  });
  if (locks.length) parts.push(`Locks, the most waited for first:\n${locks.join('\n')}`);
  if (groups.length) {
    parts.push(
      `Groups of jobs${lockName ? ", this lock's first, then the project's others on the PC" : ''} (a suggestion of kind "name" gives the ids of the groups that are one process):\n${groups
        .map((g) => `- ${g.id}: ${lockGroupText(g)} of ${g.project ?? project} on ${g.machine}${g.name ? `, counted as "${g.name}"` : ', not named'} · ${g.waits ? `${plural(g.waits, 'wait')}, ${lockSpan(g.seconds)}` : 'never waited'}`)
        .join('\n')}`,
    );
  }
  const loops = summary.loops.filter((l) => l.waits > 0).slice(0, 15);
  if (loops.length) {
    parts.push(
      `Loops held up (time waiting, waits at once counted once):\n${loops
        .map((l) => `- ${l.name}: ${lockSpan(l.heldUpSeconds)}, ${plural(l.waits, 'wait')}, longest ${lockSpan(l.longest)}${l.heldBy[0] ? `, mostly behind ${l.heldBy[0].loop} · ${l.heldBy[0].job}` : ''}${l.neverStarted ? `, ${plural(l.neverStarted, 'job')} never started` : ''}`)
        .join('\n')}`,
    );
  }
  if (summary.neverStarted.length) {
    parts.push(
      `Jobs queued that never said they started (at most 10): ${summary.neverStarted
        .slice(0, 10)
        .map((w) => `${w.loop} · ${w.job} at ${w.from.slice(5, 16).replace('T', ' ')}`)
        .join(', ')}.`,
    );
  }
  return parts.join('\n\n');
}

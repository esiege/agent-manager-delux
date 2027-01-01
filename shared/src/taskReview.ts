// A project's tasks, reviewed like a loop: each project on the Tasks tab has its own comments (the
// person writes, a session of the project answers) and reviews (a fresh, read-only session in the
// project's folder answers questions about direction, delays and recent work). What the manager's
// own numbers show (metrics and findings) is worked out here, so the Tasks tab can show them with
// no one asked, and a review sends the same to its reviewer.

import type { LoopFinding, LoopReviewItem, LoopReviewSource } from './contract';
import { TASK_PRIORITY_LABEL, compareTaskKeys, doneDateUnknown, openDependencies, tasksByKey, type TaskEstimateState, type TaskSummary } from './tasks';

export const TASK_REVIEW_QUESTIONS = [
  { id: 'direction', title: 'Direction', text: 'Is the work heading where the project needs to go? Do the recent and open tasks match its goals and plans (its docs, roadmap, design), or is effort drifting?' },
  { id: 'delays', title: 'Delays and blockers', text: 'What is slow, stuck or blocked, and why, in the code or in how the work is done? What would unblock it?' },
  { id: 'recent', title: 'Recent work', text: 'What got done lately, and did it land: are the commits there, do they do what the task asked, and is anything closed that is not really done?' },
  { id: 'backlog', title: 'The backlog', text: 'Which open tasks are stale, duplicates, unclear, already done in the code, or too big for one go? What should be merged, split or dropped?' },
  { id: 'loops', title: 'Loops on the tasks', text: 'Are the loops working on the right tasks, and closing enough for the time they take? Which tasks would suit a loop that none takes?' },
  {
    id: 'related',
    title: 'Related work',
    text:
      'Which open tasks should be done together, in one pass and one build? Group them two ways: tasks that touch the same code or system (check the code they would change), ' +
      'and tasks on the same subject, such as two changes to the same character or the same part of a level, that would go through the same build, tests and playtest. ' +
      'Say in why which it is and what doing them together saves. Leave out links they already have, and tasks that only sound alike.',
  },
  { id: 'next', title: 'What next', text: 'What should be done next, in order, and why?' },
] as const;

export type TaskReviewQuestionId = (typeof TASK_REVIEW_QUESTIONS)[number]['id'];

export const TASK_REVIEW_KINDS = ['task', 'priority', 'loop', 'process', 'relate', 'other'] as const;
export type TaskReviewKind = (typeof TASK_REVIEW_KINDS)[number];

/** A project's tasks in numbers, when a review was asked: what it is measured against. */
export interface TaskReviewMetrics {
  open: number;
  newCount: number;
  doing: number;
  blocked: number;
  done7: number;
  added7: number;
  done30: number;
  added30: number;
  dropped30: number;
  /** From added to done, the median over the tasks done in 30 days; null with none. */
  leadHours: number | null;
  /** In progress with no change for STUCK_DAYS or more. */
  stuck: number;
  /** Finished with no date for when (imported already done): in neither closed count. Missing on reviews from before. */
  undated?: number;
  /** Brought in by an import that didn't say when they were added: in neither added count. Missing on reviews from before. */
  imported?: number;
  /** The effort points of the tasks done in 7 and 30 days, and the tasks (not dropped) with no points yet. Missing on reviews from before. */
  points7?: number;
  points30?: number;
  unestimated?: number;
}

/** A change the review suggests, most worth doing first. */
export interface TaskReviewSuggestion {
  text: string;
  why?: string;
  /** What it would gain, in a few words: "unblocks 6 tasks". */
  saves?: string;
  effort?: 'small' | 'medium' | 'large';
  kind?: TaskReviewKind;
  /** The tasks it is about, by key. */
  tasks?: string[];
  refs?: string[];
  /**
   * Asked of the project's agent (a comment on the project, whose reply says it's done), skipped, or
   * (a relate suggestion) its tasks linked as related, at once.
   */
  state?: 'asked' | 'skipped' | 'linked';
  stateAt?: string;
  commentId?: string;
  /** The earlier suggestion it takes back, by its number there ("1.3"): earlier reviews are given numbered. */
  undoes?: string;
  /** In the reviews the owner reads only: where it has got to (done once the tasks it was filed as are), and its effect since. */
  progress?: import('./reviewOutcome').SuggestionProgress | null;
  effect?: import('./reviewOutcome').SuggestionEffect | null;
}

export interface TaskReviewAnswer {
  summary: string;
  working: LoopReviewItem[];
  notWorking: LoopReviewItem[];
  issues: LoopReviewItem[];
  suggestions: TaskReviewSuggestion[];
  answers: { question: string; answer: string; refs?: string[] }[];
}

export interface TaskReview {
  id: string;
  by: string;
  askedAt: string;
  questions: string[];
  findings: LoopFinding[];
  metrics: TaskReviewMetrics;
  /** The manager's numbers and task lists as text, sent with the questions. Empty in brief views. */
  facts: string;
  /** What came of the earlier reviews of the same item, as the reviewer was told it. Missing on the first, and on reviews from before. */
  earlier?: string;
  /** The PC asked to start the reviewer, and the session whose folder it reads. */
  machine: string;
  agentId: string;
  agentName: string;
  launch: { sentAt: string | null; status: 'started' | 'failed' | null; reason: string | null };
  startedAt: string | null;
  failed: string | null;
  answeredAt: string | null;
  /** Null until answered, and in brief views. */
  answer: TaskReviewAnswer | null;
  /** In brief views only: suggestions neither asked for nor skipped yet. */
  undecided?: number;
  source?: LoopReviewSource | null;
  cost?: { usd: number | null; seconds: number | null } | null;
  refsDropped?: number;
}

/** What the person wrote on a project, or an agent left there; a session of the project answers the person's. */
export interface TaskProjectComment {
  id: string;
  text: string;
  /** The person's login, or the agent's name when byAgent. */
  from: string;
  byAgent?: boolean;
  at: string;
  /** The session it was posted into, and when; null while it waits for one. */
  sentTo: string | null;
  sentToName: string | null;
  deliveredAt: string | null;
  reply: string | null;
  repliedAt: string | null;
  repliedBy: string | null;
  /** Asked for from a review's suggestion: that review's id. */
  review?: string | null;
  /** The message that took it to the session, for what it's doing with it (live.ts). */
  messageId?: string;
  /** The tags in the reply that the manager knows. */
  refs?: import('./chat').ChatRef[];
}

/** A project's comments and reviews. Stored one per project. */
export interface TaskProject {
  /** From the project's name, whatever its case. */
  id: string;
  project: string;
  /** Oldest first, the latest TASK_REVIEW_LIMITS.commentsKept. */
  comments: TaskProjectComment[];
  /** Newest first, the latest TASK_REVIEW_LIMITS.reviewsKept. */
  reviews: TaskReview[];
  updatedAt: string;
  /** Guessing the effort points of its tasks that have none. Missing until that's first needed. */
  estimate?: TaskEstimateState;
  /** Reviews of its locks (lockReview.ts), newest first, the latest LOCK_REVIEW_LIMITS.reviewsKept. Missing until one is asked. */
  lockReviews?: import('./lockReview').LockReview[];
  /** Reviews of its tests (testReview.ts), newest first, the latest TEST_REVIEW_LIMITS.reviewsKept. Missing until one is asked. */
  testReviews?: import('./testReview').TestReview[];
  /** Reviews of where its tokens go (tokenReview.ts), newest first, the latest TOKEN_REVIEW_LIMITS.reviewsKept. Missing until one is asked. */
  tokenReviews?: import('./tokenReview').TokenReview[];
  /** The person's latest request for a release now (Releases tab), on the project as a game. Missing until one is asked. */
  releaseRequest?: import('./releaseSettings').ReleaseRequest | null;
  /** The agent's posts on the release it's working on (agentctl release progress). */
  releaseProgress?: import('./incomingRelease').ReleaseProgress | null;
  /** Chat threads with the project's agent (chat.ts), newest first. Missing until a first question. */
  chats?: import('./chat').ChatThread[];
}

export const TASK_REVIEW_LIMITS = {
  commentsKept: 60,
  reviewsKept: 5,
  commentLength: 4000,
} as const;

/** GET /api/v1/tasks/project?project=[&brief=1]: the project's comments and reviews (an empty one when there are none yet). */
export interface TaskProjectResponse {
  project: TaskProject;
}

/** POST /api/v1/tasks/project-comment, as the owner. */
export interface TaskProjectCommentInput {
  project: string;
  text: string;
}

export interface TaskProjectCommentResponse {
  project: TaskProject;
  comment: TaskProjectComment;
  delivery: string;
}

/** POST /api/v1/tasks/project-reply, with a machine key: a session answers a comment on its project. */
export interface TaskProjectReplyInput {
  /** Defaults to the session's project. */
  project?: string;
  agentId?: string;
  comment: string;
  text: string;
}

/** POST /api/v1/tasks/review, as the owner. */
export interface TaskReviewAskInput {
  project: string;
  questions: TaskReviewQuestionId[];
  extra?: string;
}

/** A review for a PC's heartbeat to start a reviewer for, in the folder of a session of the project. */
export interface TaskReviewOrder {
  project: string;
  review: string;
  agentId: string;
}

/** POST /api/v1/tasks/review-launch, with a machine key. */
export interface TaskReviewLaunchInput {
  project: string;
  review: string;
  machine: string;
  status: 'started' | 'failed';
  reason?: string;
}

/** GET /api/v1/tasks/review-job?project=&review=, with a machine key. */
export interface TaskReviewJob {
  review: TaskReview;
  prompt: string;
  /** As LoopReviewJob's. */
  apiKey?: { id: string; name: string } | null;
  /** As LoopReviewJob's. */
  plans?: { id: string; name: string }[];
}

/** POST /api/v1/tasks/review-answer, with a machine key: the reviewer's answer, or why there is none. */
export interface TaskReviewAnswerInput {
  project: string;
  review: string;
  answer?: TaskReviewAnswer;
  failed?: string;
  source?: LoopReviewSource;
  cost?: { usd: number | null; seconds: number | null };
  refsDropped?: number;
}

/** POST /api/v1/tasks/review-suggestion, as the owner. */
export interface TaskReviewSuggestionInput {
  project: string;
  review: string;
  index: number;
  action: 'do' | 'skip' | 'reset';
}

/** The loops a review looks at: the Loops tab's own, or the store's. */
export interface ReviewLoop {
  name: string;
  title?: string | null;
  project: string | null;
  runs: { agentId: string; startedAt: string; endedAt: string | null; idle: boolean }[];
  /** Finished work its runs reported: a commit named here credits the task it finished. */
  results?: { commitUrl: string | null }[];
}

const DAY = 86_400_000;
/** In progress this long with no change counts as stuck. */
export const STUCK_DAYS = 3;
/** Waiting in New this long counts as old. */
const OLD_NEW_DAYS = 30;

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
const words = (s: string) =>
  fold(s)
    .replace(/[\s_-]+/g, ' ')
    .replace(/ ?loop$/, '')
    .trim();
const isOpen = (t: TaskSummary) => t.status === 'new' || t.status === 'doing' || t.status === 'blocked';
const doneWithin = (t: TaskSummary, now: number, days: number) => t.status === 'done' && t.doneAt !== null && !doneDateUnknown(t) && now - Date.parse(t.doneAt) <= days * DAY;
/** This many tasks from files with the very same added time came in by one import, which didn't say when they were added. */
const IMPORT_BURST = 10;

/** The moments an import brought tasks in without their dates: their added time is the import's. */
export function importMoments(tasks: readonly TaskSummary[]): Set<string> {
  const counts = new Map<string, number>();
  for (const t of tasks) if (t.source) counts.set(t.createdAt, (counts.get(t.createdAt) ?? 0) + 1);
  return new Set([...counts].filter(([, n]) => n >= IMPORT_BURST).map(([at]) => at));
}
export const addedUnknown = (t: TaskSummary, moments: Set<string>) => Boolean(t.source) && moments.has(t.createdAt);
const finishedUndated = (t: TaskSummary) => (t.status === 'done' || t.status === 'dropped') && doneDateUnknown(t);
/** When an in-progress task last moved: stuck when that's STUCK_DAYS ago. */
export const taskLastMoved = (t: TaskSummary) => Date.parse(t.updatedAt > (t.startedAt ?? '') ? t.updatedAt : (t.startedAt ?? t.updatedAt));

export function taskReviewMetrics(tasks: readonly TaskSummary[], now: number): TaskReviewMetrics {
  const lead: number[] = [];
  const moments = importMoments(tasks);
  const m: TaskReviewMetrics = { open: 0, newCount: 0, doing: 0, blocked: 0, done7: 0, added7: 0, done30: 0, added30: 0, dropped30: 0, leadHours: null, stuck: 0, undated: 0, imported: 0, points7: 0, points30: 0, unestimated: 0 };
  for (const t of tasks) {
    const unknown = addedUnknown(t, moments);
    if (unknown) m.imported!++;
    if (finishedUndated(t)) m.undated!++;
    if (isOpen(t)) m.open++;
    if (t.status !== 'dropped' && !t.points) m.unestimated!++;
    if (t.status === 'new') m.newCount++;
    if (t.status === 'blocked') m.blocked++;
    if (t.status === 'doing') {
      m.doing++;
      if (now - taskLastMoved(t) >= STUCK_DAYS * DAY) m.stuck++;
    }
    const age = now - Date.parse(t.createdAt);
    if (!unknown && age <= 7 * DAY) m.added7++;
    if (!unknown && age <= 30 * DAY) m.added30++;
    if (doneWithin(t, now, 7)) {
      m.done7++;
      m.points7! += t.points ?? 0;
    }
    if (doneWithin(t, now, 30)) {
      m.done30++;
      m.points30! += t.points ?? 0;
      if (!unknown) lead.push((Date.parse(t.doneAt!) - Date.parse(t.createdAt)) / 3_600_000);
    }
    if (t.status === 'dropped' && t.doneAt && !doneDateUnknown(t) && now - Date.parse(t.doneAt) <= 30 * DAY) m.dropped30++;
  }
  if (lead.length) m.leadHours = [...lead].sort((a, b) => a - b)[Math.floor(lead.length / 2)]!;
  return m;
}

const keys = (ts: readonly TaskSummary[], n = 5) => `${ts.slice(0, n).map((t) => t.key).join(', ')}${ts.length > n ? ` and ${ts.length - n} more` : ''}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Whether a done task is the loop's: its own Loop line, a commit the loop reported, or a run of the loop going when it got to done. */
function creditedTo(t: TaskSummary, loop: ReviewLoop): boolean {
  if (t.loop && [loop.name, loop.title].some((n) => n && words(n) === words(t.loop!))) return true;
  const sha = t.commit?.slice(0, 7).toLowerCase();
  if (sha && loop.results?.some((r) => r.commitUrl?.toLowerCase().includes(sha))) return true;
  if (!t.agentId || !t.doneAt || t.source) return false;
  const at = Date.parse(t.doneAt);
  return loop.runs.some((r) => r.agentId === t.agentId && Date.parse(r.startedAt) <= at && (r.endedAt === null || Date.parse(r.endedAt) + 5 * 60_000 >= at));
}

/** What the numbers show about a project's tasks, most pressing first, each with the question it raises. */
export function taskFindings(project: string, tasks: readonly TaskSummary[], loops: readonly ReviewLoop[], now: number): LoopFinding[] {
  const m = taskReviewMetrics(tasks, now);
  const out: LoopFinding[] = [];
  // Every finished task came in from files with no date, and none has been closed here since: what
  // got closed when can't be told, so nothing is said about it but that.
  const closesUnknown = m.done30 === 0 && (m.undated ?? 0) >= IMPORT_BURST;
  if (closesUnknown) {
    out.push({
      id: 'no-dates',
      severity: 'high',
      title: "The manager can't tell what got closed lately",
      detail: `${plural(m.undated!, 'task')} came in from files already done, with no dates, and none has been closed here since. Closing a task in its file doesn't reach the manager.`,
      question:
        `The manager has no dates for the ${m.undated} tasks that came in done, and has seen none closed since. How does this project mark a task done ` +
        `(moving its file, a commit, agentctl tasks done), and what should change so the manager hears of it?`,
    });
  } else if (m.open > 0 && m.done7 === 0) {
    out.push({
      id: 'none-closed',
      severity: 'high',
      title: 'Nothing closed in 7 days',
      detail: `${plural(m.open, 'task is', 'tasks are')} open, ${m.doing} in progress and ${m.blocked} blocked.`,
      question: `No task was closed in the last 7 days while ${plural(m.open, 'is', 'are')} open. What is holding the work up?`,
    });
  }
  // Work committed under a task's key that the board still shows open: done and not closed, most likely.
  const committed = tasks.filter((t) => isOpen(t) && t.commit && now - Date.parse(t.updatedAt) <= 7 * DAY);
  if (committed.length) {
    out.push({
      id: 'open-committed',
      severity: committed.length >= 5 ? 'high' : 'medium',
      title: `${plural(committed.length, 'open task')} with a commit from the last 7 days`,
      detail: `${keys(committed)}: work was reported under ${committed.length === 1 ? 'its key' : 'their keys'}, and the board still shows ${committed.length === 1 ? 'it' : 'them'} open.`,
      question: `${keys(committed)} got commits in the last 7 days but ${committed.length === 1 ? 'is' : 'are'} still open here. Done in the files and not closed here, or still going?`,
    });
  }
  const stuck = tasks.filter((t) => t.status === 'doing' && now - taskLastMoved(t) >= STUCK_DAYS * DAY).sort((a, b) => taskLastMoved(a) - taskLastMoved(b));
  if (stuck.length) {
    const oldest = Math.floor((now - taskLastMoved(stuck[0]!)) / DAY);
    out.push({
      id: 'stuck',
      severity: stuck.length >= 5 ? 'high' : 'medium',
      title: `${plural(stuck.length, 'task')} in progress with no change for ${STUCK_DAYS}+ days`,
      detail: `${keys(stuck)}; the oldest has been there ${plural(oldest, 'day')}.`,
      question: `${keys(stuck)} ${stuck.length === 1 ? 'has' : 'have'} been in progress with no change for ${STUCK_DAYS} days or more. Is each being worked on, stuck, or done and not closed?`,
    });
  }
  const blocked = tasks.filter((t) => t.status === 'blocked');
  if (blocked.length) {
    out.push({
      id: 'blocked',
      severity: blocked.length >= 5 ? 'high' : 'medium',
      title: `${plural(blocked.length, 'task')} blocked`,
      detail: blocked
        .slice(0, 3)
        .map((t) => `${t.key}${t.note ? `: ${t.note.slice(0, 80)}` : ''}`)
        .join('; ') + (blocked.length > 3 ? `; and ${blocked.length - 3} more` : ''),
      question: `What would unblock ${keys(blocked)}, and who or what is each waiting on?`,
    });
  }
  if (m.added7 >= 5 && m.added7 > m.done7 * 1.5) {
    out.push({
      id: 'backlog-growing',
      severity: 'medium',
      title: 'The backlog is growing',
      detail: `${m.added7} added and ${m.done7} closed in 7 days.`,
      question: `${m.added7} tasks were added and ${m.done7} closed in the last 7 days. Is that planned, or is work coming in faster than it gets done, and what should be cut?`,
    });
  }
  const oldNew = tasks.filter((t) => t.status === 'new' && now - Date.parse(t.createdAt) >= OLD_NEW_DAYS * DAY);
  if (oldNew.length >= 10) {
    out.push({
      id: 'old-new',
      severity: 'low',
      title: `${oldNew.length} tasks waiting in New for over ${OLD_NEW_DAYS} days`,
      detail: `${oldNew.length} of the ${m.newCount} New tasks.`,
      question: `${oldNew.length} tasks have waited in New for over ${OLD_NEW_DAYS} days. Which are still wanted, which are already done in the code, and which should be dropped?`,
    });
  }
  const done7 = tasks.filter((t) => doneWithin(t, now, 7));
  for (const loop of closesUnknown ? [] : loops) {
    if (fold(loop.project) !== fold(project)) continue;
    const runs = loop.runs.filter((r) => !r.idle && r.endedAt && now - Date.parse(r.endedAt) <= 7 * DAY).length;
    if (runs < 3 || done7.some((t) => creditedTo(t, loop))) continue;
    const name = loop.title ?? loop.name;
    out.push({
      id: `loop-${words(loop.name).replace(/ /g, '-')}`,
      severity: 'medium',
      title: `${name} closed no task in 7 days`,
      detail: `It ran ${runs} times with work, and no task closed in that time is credited to it.`,
      question: `The loop "${name}" ran ${runs} times with work in the last 7 days and no task closed then is credited to it. Is it working on tasks, should it be, and does it say which (a Loop line in the task file, or the key in its commits)?`,
    });
  }
  return out;
}

const line = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};
const ago = (iso: string, now: number) => {
  const h = (now - Date.parse(iso)) / 3_600_000;
  return h < 1 ? 'under 1h' : h < 48 ? `${Math.round(h)}h` : `${Math.round(h / 24)}d`;
};
const hoursText = (h: number) => (h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`);

/** Open tasks listed for a review that looks for related work. */
const RELATED_LISTED = 250;

/** The manager's numbers and task lists on a project, for its reviewer: kept short (a few thousand characters). */
export function taskReviewFacts(project: string, tasks: readonly TaskSummary[], loops: readonly ReviewLoop[], now: number, opts: { related?: boolean } = {}): string {
  const m = taskReviewMetrics(tasks, now);
  const by = (t: TaskSummary) => [t.loop ? `loop ${t.loop}` : t.agentName, t.commit ? `commit ${t.commit.slice(0, 9)}` : null].filter(Boolean).join(' · ');
  const priority = (t: TaskSummary) => (t.priority && t.priority !== 'normal' ? `${TASK_PRIORITY_LABEL[t.priority]} priority` : '');
  const row = (t: TaskSummary, extra: string) => `- ${t.key} · ${line(t.title, 90)}${[priority(t), t.points ? `${t.points} pts` : '', extra].filter(Boolean).map((x) => ` · ${x}`).join('')}`;
  const parts: string[] = [
    `Project: ${project}. As of ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC.`,
    `Open: ${m.open} (New ${m.newCount}, in progress ${m.doing}, blocked ${m.blocked}). Closed in 7 days: ${m.done7} (added ${m.added7}). In 30 days: closed ${m.done30}, added ${m.added30}, dropped ${m.dropped30}.` +
      (m.leadHours !== null ? ` From added to done (30 days, median): ${hoursText(m.leadHours)}.` : ''),
    `Effort points closed (1 tiny to 21 massive): ${m.points7} in 7 days, ${m.points30} in 30 days.` +
      (m.unestimated ? ` ${plural(m.unestimated, 'task')} have no points yet and count 0.` : ''),
  ];
  if (m.imported || m.undated) {
    parts.push(
      [
        m.imported ? `${plural(m.imported, 'task')} came in by an import that didn't say when they were added: they count in no added number.` : '',
        m.undated ? `${plural(m.undated, 'finished task')} came in already done with no date: they count in no closed number.` : '',
      ]
        .filter(Boolean)
        .join(' '),
    );
  }
  const sources = tasks.filter((t) => t.source).slice(0, 2).map((t) => t.source!);
  if (sources.length) parts.push(`Tasks come from files in the project, such as ${sources.join(' and ')}: read one for a task's full text.`);
  const doing = tasks.filter((t) => t.status === 'doing').sort((a, b) => taskLastMoved(a) - taskLastMoved(b));
  if (doing.length) parts.push(`In progress (longest first, at most 25):\n${doing.slice(0, 25).map((t) => row(t, [`${ago(t.startedAt ?? t.updatedAt, now)}`, by(t)].filter(Boolean).join(' · '))).join('\n')}`);
  const blocked = tasks.filter((t) => t.status === 'blocked');
  if (blocked.length) parts.push(`Blocked (at most 20):\n${blocked.slice(0, 20).map((t) => row(t, t.note ? line(t.note, 120) : '')).join('\n')}`);
  const byKey = tasksByKey(tasks);
  const waiting = tasks.filter((t) => openDependencies(t, byKey).length);
  if (waiting.length) parts.push(`Waiting for a task they depend on (at most 20):\n${waiting.slice(0, 20).map((t) => row(t, `waits for ${openDependencies(t, byKey).map((d) => d.key).join(', ')}`)).join('\n')}`);
  const done = tasks.filter((t) => doneWithin(t, now, 14)).sort((a, b) => b.doneAt!.localeCompare(a.doneAt!));
  if (done.length) parts.push(`Closed in the last 14 days (newest first, at most 40):\n${done.slice(0, 40).map((t) => row(t, [t.doneAt!.slice(0, 10), by(t)].filter(Boolean).join(' · '))).join('\n')}`);
  const committed = tasks.filter((t) => t.commit && now - Date.parse(t.updatedAt) <= 7 * DAY).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (committed.length) parts.push(`With a commit linked in the last 7 days (newest first, at most 25):\n${committed.slice(0, 25).map((t) => row(t, [t.status, by(t)].filter(Boolean).join(' · '))).join('\n')}`);
  const fresh = tasks.filter((t) => t.status === 'new').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (fresh.length) {
    const oldest = fresh.slice(0, 20);
    const newest = fresh.slice(Math.max(20, fresh.length - 15)).reverse();
    parts.push(`New, oldest first (at most 20):\n${oldest.map((t) => row(t, [ago(t.createdAt, now), t.group ?? ''].filter(Boolean).join(' · '))).join('\n')}`);
    if (newest.length) parts.push(`New, latest added (at most 15):\n${newest.map((t) => row(t, [ago(t.createdAt, now), t.group ?? ''].filter(Boolean).join(' · '))).join('\n')}`);
  }
  if (opts.related) {
    const open = tasks.filter(isOpen).sort((a, b) => compareTaskKeys(a.key, b.key));
    parts.push(
      `Every open task, for finding related ones (at most ${RELATED_LISTED}; "related" are links it has already):\n` +
        open
          .slice(0, RELATED_LISTED)
          .map((t) => `- ${t.key} · ${line(t.title, 70)}${t.type ? ` · ${t.type}` : ''}${t.group ? ` · ${line(t.group, 30)}` : ''}${t.related?.length ? ` · related ${t.related.join(', ')}` : ''}${t.dependsOn?.length ? ` · depends on ${t.dependsOn.join(', ')}` : ''}`)
          .join('\n'),
    );
  }
  const groups = new Map<string, number>();
  for (const t of tasks) if (isOpen(t) && t.group) groups.set(t.group, (groups.get(t.group) ?? 0) + 1);
  if (groups.size) parts.push(`Groups with open tasks: ${[...groups].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([g, n]) => `${line(g, 60)} (${n})`).join(', ')}.`);
  const mine = loops.filter((l) => fold(l.project) === fold(project));
  if (mine.length) {
    const done7 = tasks.filter((t) => doneWithin(t, now, 7));
    parts.push(
      `Loops in the project (runs with work in 7 days, tasks closed in 7 days credited to it, last run):\n${mine
        .map((l) => {
          const runs = l.runs.filter((r) => !r.idle && r.endedAt && now - Date.parse(r.endedAt) <= 7 * DAY).length;
          const last = l.runs.reduce<string | null>((a, r) => (a && a > r.startedAt ? a : r.startedAt), null);
          return `- ${l.title ?? l.name}: ${runs} runs, ${done7.filter((t) => creditedTo(t, l)).length} closed, ${last ? `last ${ago(last, now)} ago` : 'no run kept'}`;
        })
        .join('\n')}`,
    );
  }
  return parts.join('\n\n');
}

/** How many of a review's suggestions are neither asked for nor skipped. */
export const undecidedSuggestions = (r: Pick<TaskReview, 'answer'>) => (r.answer?.suggestions ?? []).filter((s) => !s.state).length;

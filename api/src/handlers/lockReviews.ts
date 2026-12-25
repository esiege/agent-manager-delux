// Reviews of one lock each, from its row on the Locks tab: the owner asks, the heartbeat on the PC
// of the latest session of the project whose loops wait for it starts a fresh read-only reviewer
// in its folder (agentctl locks review-run), and its answer comes back here. Kept on that
// project's record beside its task reviews. See shared/src/lockReview.ts.

import { randomUUID } from 'node:crypto';
import {
  EARLIER_REVIEWS_RULE,
  LOCK_REVIEW_LIMITS,
  SUGGESTION_DONE_ASK,
  earlierFromOutcomes,
  earlierReviewsSection,
  lockReviewIsOn,
  lockSuggestionEffect,
  withOutcomes,
  LOCK_REVIEW_QUESTIONS,
  LOOP_JOB_MAX_SECONDS,
  lockDisplayName,
  lockFindings,
  lockJobGroups,
  lockKey,
  lockOnly,
  lockPeriodDays,
  lockPeriodText,
  lockReviewFacts,
  lockReviewGroups,
  lockReviewMetrics,
  locksReport,
  mergeLockJobs,
  maskSecrets,
  summarizeLocks,
  validateLockReviewAnswer,
  validateLockReviewAsk,
  validateLockReviewLaunch,
  validateLockReviewSuggestion,
  type LockReview,
  type LockReviewJob,
  type LockReviewOrder,
  type LockReviewsResponse,
  type LockReviewSuggestion,
  type Loop,
  type LocksResponse,
  type LoopReviewItem,
  type SuggestionEffect,
  type TaskProject,
  type WriteResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, fail, ok, publicOrigin, query, readJson, type Ctx, type Handler } from '../http';
import { saveLockLabels } from './locks';
import { postOwnerComment } from './loops';
import { reviewerRunsOn } from './subscriptions';
import { postComment, projectOf, reviewerSession } from './taskProjects';
import { projectTasks } from './tasks';

const MAX_BODY = 64 * 1024;
const REVIEW_MAX_BODY = 256 * 1024;
/** A review no PC started within this long has failed; one that started and never answered, after the next. */
const REVIEW_LAUNCH_WAIT_MS = 10 * 60_000;
const REVIEW_ANSWER_WAIT_MS = 45 * 60_000;
const DEFAULT_DAYS = 7;

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
const reviewOpen = (r: LockReview) => !r.answer && !r.failed;
const reviewsOf = (p: TaskProject) => p.lockReviews ?? [];

function reviewOr404(p: TaskProject, id: string): LockReview {
  const review = reviewsOf(p).find((r) => r.id === id);
  if (!review) throw new HttpError(404, `No lock review ${id} of ${p.project}`);
  return review;
}

const withReview = (p: TaskProject, review: LockReview, at: string): TaskProject => ({ ...p, lockReviews: reviewsOf(p).map((r) => (r.id === review.id ? review : r)), updatedAt: at });

/** The project's lead loop: the one its suggestions are asked of. */
async function leadLoop(ctx: Ctx, project: string): Promise<Loop | null> {
  return (await ctx.store.listLoops(500)).find((l) => l.lead && fold(l.project) === fold(project)) ?? null;
}

/**
 * Each asked suggestion with the answer to the comment it was asked in, where there is one yet,
 * and where it has got to: done once the tasks it was filed as are. With a report, its effect on
 * the lock since (the Locks tab works that out from its own report).
 */
async function withReplies(ctx: Ctx, p: TaskProject, report?: LocksResponse): Promise<LockReview[]> {
  const reviews = reviewsOf(p);
  const asked = reviews.flatMap((r) => r.answer?.suggestions ?? []).filter((s) => s.state === 'asked' && s.commentId);
  if (!asked.length && !reviews.some((r) => r.answer?.suggestions.some((s) => s.state === 'named'))) return reviews;
  const loops = new Map<string, Loop | null>();
  const replyOf = async (s: LockReviewSuggestion): Promise<{ reply: string | null; repliedBy: string | null; repliedAt: string | null }> => {
    if (s.askedLoop) {
      if (!loops.has(s.askedLoop)) loops.set(s.askedLoop, await ctx.store.getLoop(s.askedLoop));
      const loop = loops.get(s.askedLoop);
      const c = loop?.comments.find((x) => x.id === s.commentId);
      return { reply: c?.reply ?? null, repliedBy: c?.reply ? (loop!.title ?? loop!.name) : null, repliedAt: c?.reply ? c.repliedAt : null };
    }
    const c = p.comments.find((x) => x.id === s.commentId);
    return { reply: c?.reply ?? null, repliedBy: c?.repliedBy ?? null, repliedAt: c?.reply ? c.repliedAt : null };
  };
  const out: LockReview[] = [];
  for (const r of reviews) {
    if (!r.answer) {
      out.push(r);
      continue;
    }
    const suggestions: LockReviewSuggestion[] = [];
    for (const s of r.answer.suggestions) suggestions.push(s.state === 'asked' && s.commentId ? { ...s, ...(await replyOf(s)) } : s);
    out.push({ ...r, answer: { ...r.answer, suggestions } });
  }
  const tasks = await projectTasks(ctx, p.project);
  const effect = (r: LockReview, from: string, until: string | null): SuggestionEffect | null => (report && r.lock ? lockSuggestionEffect(report, lockKey(r.lock), r.metrics, from, until) : null);
  // A review is measured up to the next one of the same lock, not of another.
  const byLock = new Map<string, LockReview[]>();
  for (const r of out) {
    const key = r.lock ? lockKey(r.lock) : '';
    byLock.set(key, [...(byLock.get(key) ?? []), r]);
  }
  const worked = new Map<string, LockReview>();
  for (const group of byLock.values()) {
    for (const r of withOutcomes(group, tasks, (s) => (s.reply !== undefined ? { reply: s.reply ?? null, repliedAt: s.repliedAt ?? null } : null), effect)) worked.set(r.id, r);
  }
  return out.map((r) => worked.get(r.id) ?? r);
}

const lockReplyOf = (s: LockReviewSuggestion) => ({ reply: s.reply ?? null });

/** GET /api/v1/locks/reviews?project=: the project's lock reviews, newest first. */
export const lockReviews: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const name = query(req).get('project')?.trim();
  if (!name) throw new HttpError(400, 'project is required');
  const found = await projectOf(ctx, name);
  const body: LockReviewsResponse = { project: found.project, reviews: await withReplies(ctx, found) };
  return ok(body);
};

const REVIEW_SHAPE = JSON.stringify(
  {
    summary: 'Three or four sentences: what the lock is, what holds the loops up on it, and the one or two changes that matter most.',
    working: [{ text: 'What works in how the lock is run and should be kept, and why.', refs: ['Scripts/lock.ps1:12'] }],
    notWorking: [{ text: "What isn't working, as the person would see it.", refs: [] }],
    issues: [{ text: 'A concrete problem (a job that never says done, a lock held while idle) and its cause.', severity: 'high', refs: ['Scripts/lock.ps1:40-58'] }],
    suggestions: [
      {
        text: 'The change to make, specific enough to do.',
        why: 'The evidence: what you read or the number that shows it.',
        saves: 'cuts about 6 h of waiting a week',
        effort: 'small',
        kind: 'script',
        loops: ['Level loop'],
        refs: ['Scripts/lock.ps1:40'],
      },
      { text: 'Name the Build and Import jobs as one lock, "build": both wait for the one Unreal process.', why: 'The lock script lets one Unreal process run.', effort: 'small', kind: 'name', groups: ['G1', 'G4'], name: 'build', about: 'One Unreal process at a time: builds, editor steps, tours' },
    ],
    answers: [{ question: 'The question, as asked', answer: 'Your answer.', refs: [] }],
  },
  null,
  2,
);

const REVIEW_RULES =
  `- Every point rests on something you read or a number given here. Where you could not check, say so in the text; never guess.\n` +
  `- refs are files you opened, as paths from the project root with a line or range: "Scripts/lock.ps1:40-58". No ref is better than a wrong one.\n` +
  `- Name loops by name, in the text and in a suggestion's loops; groups of jobs by their id ("G1").\n` +
  `- At most 5 points each in working and notWorking, 8 issues (severity high, medium or low), and 7 suggestions.\n` +
  `- Suggestions are ranked: the one that matters most first. Each says what it gains, its effort (small: minutes; medium: an hour or two; large: more), and its kind: ` +
  `name (these groups of jobs are one process: give the groups' ids, the name the scripts use or should use, lower case, and a line on what it is), script (change a lock ` +
  `or queue script), loop (what a loop does), schedule (when or how work runs: off the lock, split, batched, reordered), other. Three that cut waiting beat seven that tidy.\n` +
  `- Explain each thing the numbers show (below) by its cause, and answer each question in answers, with the question as asked.\n` +
  `- Never write dollar or cent amounts or prices: your answer is shown as is.\n` +
  `- Write plainly, for the person who owns the project: no filler, no praise for its own sake.`;

/** What a lock reviewer is asked: the numbers, what they show, the questions, and the shape of the answer. */
export function lockReviewPrompt(review: LockReview): string {
  return (
    `You are reviewing one lock of ${review.project}, "${review.lockName ?? 'its locks'}": a process its AI agents' loops take turns at (a build, the editor, ` +
    `a device), and the scripts that queue jobs for it. You are none of those agents, and you change nothing: you can only read (Read, Grep, Glob). The goal ` +
    `is loops that wait less for it: look for what holds them up on it and why, and for gaps in what the scripts report, not for things to praise.\n\n` +
    `How to do it: read the manager's numbers below, then find the project's lock and queue scripts (search for "agentctl loop job", "lock" and "queue") ` +
    `and read how a job gets, holds and gives back this lock, and the loops' instructions where the project keeps them. Set what the scripts do against ` +
    `what the numbers show. After the questions come the project's recent commits on this PC.\n\nYour whole reply must be one JSON object in the shape ` +
    `shown at the end, and nothing else: no words before or after it.\n\n` +
    `## What the manager has on the lock\n${review.facts}\n\n` +
    earlierReviewsSection(review.earlier) +
    `## What the numbers show\n${review.findings.length ? review.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.title}. ${f.detail}`).join('\n') : 'Nothing stands out.'}\n\n` +
    `## Questions\n${review.questions.length ? review.questions.map((q, i) => `${i + 1}. ${q}`).join('\n') : 'None beyond the review itself.'}\n\n` +
    `## Rules\n${REVIEW_RULES}${review.earlier ? `\n${EARLIER_REVIEWS_RULE}` : ''}\n\n## The answer's shape (every list may be empty)\n${REVIEW_SHAPE}`
  );
}

/** POST /api/v1/locks/review {"project","lock","questions","extra","days"}: the owner asks for a review of one lock, from the folder of a project whose loops wait for it. */
export const askLockReview: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateLockReviewAsk(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  const key = lockKey(input.lock);
  if (reviewsOf(found).some((r) => reviewOpen(r) && r.lock && lockKey(r.lock) === key)) throw new HttpError(409, 'A review of this lock is still waiting: call it off first, or wait for its answer');
  const now = ctx.now();
  const at = now.toISOString();
  const session = await reviewerSession(ctx, found.project, now);
  if (!session) throw new HttpError(409, `No session of ${found.project} was seen lately: a review starts in the folder of one, on its PC`);
  const days = lockPeriodDays(input.days) ?? DEFAULT_DAYS;
  // Back far enough to measure the earlier reviews' suggestions too (a month at most).
  const oldest = reviewsOf(found).filter((r) => r.answer && !r.failed).reduce((min, r) => Math.min(min, Date.parse(r.askedAt)), now.getTime());
  const backDays = Math.min(30, Math.max(days, Math.ceil((now.getTime() - oldest) / 86_400_000) + 1));
  const from = new Date(now.getTime() - backDays * 86_400_000 - LOOP_JOB_MAX_SECONDS * 1000).toISOString();
  const [loops, history, labels] = await Promise.all([ctx.store.listLoops(500), ctx.store.listLockJobs(from), ctx.store.getLockLabels()]);
  const report = locksReport(loops, history, now.getTime(), days, labels);
  // The project as its loops name it: the waits are matched by that.
  const project = report.loops.find((l) => fold(l.project) === fold(found.project))?.project ?? found.project;
  const all = summarizeLocks(report, null);
  const lock = all.locks.find((l) => l.key === key);
  if (!lock) throw new HttpError(409, `No loop waited for or holds this lock in the last ${lockPeriodText(days)}: nothing to review`);
  const summary = summarizeLocks(lockOnly(report, key), null);
  const lockName = lockDisplayName(lock);
  // Its own groups first, then the project's others on the PC: another lock's, or a kind of job that never waited, may be the same process.
  const others = [
    ...all.locks.filter((l) => l.key !== key && l.machine === lock.machine).flatMap((l) => l.groups.filter((g) => !g.project || fold(g.project) === fold(project)).map((g) => ({ ...g, name: l.name }))),
    ...lockJobGroups(mergeLockJobs(loops, history), project, Date.parse(report.since), labels).filter((g) => g.machine === lock.machine),
  ];
  const groups = lockReviewGroups(summary, others);
  const findings = lockFindings(summary, now.getTime());
  // What came of the earlier reviews of this lock: the reviewer starts from them, and may undo what didn't work.
  const wide = backDays > days ? locksReport(loops, history, now.getTime(), backDays, labels) : report;
  const earlierOn = (await withReplies(ctx, { ...found, lockReviews: reviewsOf(found).filter((r) => lockReviewIsOn(r, lock)).map((r) => ({ ...r, lock: input.lock })) }, wide));
  const earlier = earlierFromOutcomes(earlierOn, lockReplyOf);
  const review: LockReview = {
    id: randomUUID().slice(0, 8),
    by: owner.login,
    askedAt: at,
    project,
    lock: input.lock,
    lockName,
    lockGroups: lock.groups.map((g) => ({ machine: g.machine, lock: g.lock, project: g.project, job: g.job })),
    days,
    questions: [...findings.map((f) => f.question), ...LOCK_REVIEW_QUESTIONS.filter((q) => input.questions.includes(q.id)).map((q) => q.text), ...(input.extra ? [maskSecrets(input.extra)] : [])],
    findings,
    metrics: lockReviewMetrics(summary, days),
    facts: maskSecrets(lockReviewFacts(project, summary, groups, days, now.getTime(), lockName)),
    ...(earlier ? { earlier: maskSecrets(earlier) } : {}),
    groups,
    machine: session.machine,
    agentId: session.id,
    agentName: session.name,
    launch: { sentAt: null, status: null, reason: null },
    startedAt: null,
    failed: null,
    answeredAt: null,
    answer: null,
  };
  const next: TaskProject = { ...found, lockReviews: [review, ...reviewsOf(found)].slice(0, LOCK_REVIEW_LIMITS.reviewsKept), updatedAt: at };
  await ctx.store.putTaskProject(next);
  const delivery = `A fresh session on ${session.machine} reviews ${lockName} from ${project}'s folder, read-only. It starts within a minute, when that PC next checks in.`;
  const body: LockReviewsResponse & { review: LockReview; delivery: string } = { project: next.project, reviews: reviewsOf(next), review, delivery };
  return ok(body, 201);
};

/**
 * The lock reviews waiting for a PC's heartbeat to start a reviewer for; each is marked sent. One
 * the PC never started, or that started and never answered, has failed.
 */
export async function lockReviewOrdersFor(ctx: Ctx, machine: string, test: boolean): Promise<LockReviewOrder[]> {
  const now = ctx.now();
  const at = now.toISOString();
  const orders: LockReviewOrder[] = [];
  for (const listed of await ctx.store.listTaskProjects()) {
    let p = listed;
    // A review for each lock asked about: several can wait at once.
    for (const review of reviewsOf(listed).filter((r) => reviewOpen(r) && r.machine === machine)) {
      const launch = review.launch;
      if (launch.status === 'started') {
        if (now.getTime() - Date.parse(review.startedAt ?? launch.sentAt ?? review.askedAt) > REVIEW_ANSWER_WAIT_MS && !test) {
          p = withReview(p, { ...review, failed: `The reviewer on ${machine} started and gave no answer in ${REVIEW_ANSWER_WAIT_MS / 60_000} minutes` }, at);
          await ctx.store.putTaskProject(p);
        }
        continue;
      }
      if (launch.status !== null) continue;
      if (now.getTime() - Date.parse(review.askedAt) > REVIEW_LAUNCH_WAIT_MS) {
        if (!test) {
          p = withReview(p, { ...review, failed: `${machine} didn't start a reviewer in ${REVIEW_LAUNCH_WAIT_MS / 60_000} minutes: its agentctl may need an update` }, at);
          await ctx.store.putTaskProject(p);
        }
        continue;
      }
      // Sent and not answered within a couple of beats: send it again.
      if (launch.sentAt && now.getTime() - Date.parse(launch.sentAt) < 3 * 60_000) continue;
      orders.push({ project: p.project, review: review.id, agentId: review.agentId });
      if (!test) {
        p = withReview(p, { ...review, launch: { ...launch, sentAt: at } }, at);
        await ctx.store.putTaskProject(p);
      }
    }
  }
  return orders;
}

/** Each heartbeat checks the lock reviews: a failure here never fails the heartbeat. */
export async function lockReviewOrdersSafe(ctx: Ctx, machine: string, test: boolean): Promise<LockReviewOrder[]> {
  try {
    return await lockReviewOrdersFor(ctx, machine, test);
  } catch {
    return [];
  }
}

/** POST /api/v1/locks/review-launch, with a machine key: the PC started the reviewer, or couldn't. */
export const lockReviewLaunchAck: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateLockReviewLaunch(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  if (!reviewOpen(review)) throw new HttpError(409, 'This review is not waiting for a reviewer to start');
  const at = ctx.now().toISOString();
  const launch = { ...review.launch, status: input.status, reason: input.reason ? maskSecrets(input.reason) : null };
  const next: LockReview =
    input.status === 'started' ? { ...review, launch, startedAt: at } : { ...review, launch, failed: `The reviewer couldn't be started on ${input.machine}: ${launch.reason ?? 'no reason given'}` };
  await ctx.store.putTaskProject(withReview(found, next, at));
  return ok({ ok: true });
};

/** GET /api/v1/locks/review-job?project=&review=, with a machine key: what the reviewer on the PC needs. */
export const lockReviewJob: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const params = query(req);
  const name = params.get('project')?.trim();
  if (!name) throw new HttpError(400, 'project and review are required');
  const found = await projectOf(ctx, name);
  const review = reviewOr404(found, params.get('review') ?? '');
  const body: LockReviewJob = { review, prompt: lockReviewPrompt(review), ...(await reviewerRunsOn(ctx, params.get('machine'))) };
  return ok(body);
};

/** POST /api/v1/locks/review-answer, with a machine key: the reviewer answers, or gave up. */
export const answerLockReview: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateLockReviewAnswer(readJson(req, REVIEW_MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  const at = ctx.now().toISOString();
  const refs = (item: { refs?: string[] }) => (item.refs ? { refs: item.refs.map(maskSecrets) } : {});
  const mask = (item: LoopReviewItem): LoopReviewItem => ({ ...item, text: maskSecrets(item.text), ...refs(item) });
  const known = new Set(review.groups.map((g) => g.id));
  const a = input.answer;
  let next: LockReview = { ...review, startedAt: review.startedAt ?? at };
  if (input.source) next.source = input.source;
  if (input.cost) next.cost = input.cost;
  if (input.refsDropped) next.refsDropped = input.refsDropped;
  if (a) {
    next = {
      ...next,
      failed: null,
      answeredAt: at,
      answer: {
        summary: maskSecrets(a.summary),
        working: a.working.map(mask),
        notWorking: a.notWorking.map(mask),
        issues: a.issues.map(mask),
        suggestions: a.suggestions.map((s) => {
          const groups = s.groups?.filter((g) => known.has(g));
          return {
            ...s,
            text: maskSecrets(s.text),
            ...(s.why ? { why: maskSecrets(s.why) } : {}),
            ...(s.saves ? { saves: maskSecrets(s.saves) } : {}),
            ...(s.about ? { about: maskSecrets(s.about) } : {}),
            ...(groups ? { groups } : {}),
            ...refs(s),
          };
        }),
        answers: a.answers.map((x) => ({ ...x, question: maskSecrets(x.question), answer: maskSecrets(x.answer), ...refs(x) })),
      },
    };
  } else if (input.failed) next = { ...next, failed: maskSecrets(input.failed) };
  await ctx.store.putTaskProject(withReview(found, next, at));
  const body: WriteResponse<LockReview> = { ok: true, test: false, stored: next, warnings: result.warnings };
  return ok(body);
};

/** POST /api/v1/locks/review-cancel {"project","review"}: the owner takes a review off (one still waiting, or an old one). */
export const cancelLockReview: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { project?: unknown; review?: unknown };
  if (typeof raw?.project !== 'string' || !raw.project.trim() || typeof raw.review !== 'string') throw new HttpError(400, 'project and review are required');
  const found = await projectOf(ctx, raw.project);
  reviewOr404(found, raw.review);
  const next: TaskProject = { ...found, lockReviews: reviewsOf(found).filter((r) => r.id !== raw.review), updatedAt: ctx.now().toISOString() };
  await ctx.store.putTaskProject(next);
  const body: LockReviewsResponse = { project: next.project, reviews: await withReplies(ctx, next) };
  return ok(body);
};

/**
 * POST /api/v1/locks/review-suggestion {"project","review","index","action"}: ask the project's lead
 * loop to do a suggestion (a comment; a session of the project when it has none), name the groups
 * a name suggestion gives as one lock, skip it, or take that back.
 */
export const actOnLockReviewSuggestion: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateLockReviewSuggestion(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  let found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  const suggestion = review.answer?.suggestions[input.index];
  if (!review.answer || !suggestion) throw new HttpError(404, 'No such suggestion on this review');
  const now = ctx.now();
  const at = now.toISOString();
  let delivery = '';
  let changed: LockReviewSuggestion;
  if (input.action === 'do') {
    if (suggestion.state === 'asked') throw new HttpError(409, 'This one was already asked for');
    const text =
      `From the review of the lock "${review.lockName ?? 'locks'}" (Locks tab) of ${review.answeredAt?.slice(0, 10) ?? 'late'}, please do this:\n\n${suggestion.text}` +
      `${suggestion.loops?.length ? `\nLoops: ${suggestion.loops.join(', ')}` : ''}` +
      `${suggestion.why ? `\n\nWhy: ${suggestion.why}` : ''}${suggestion.saves ? `\nIt should gain: ${suggestion.saves}` : ''}` +
      `${suggestion.refs?.length ? `\nWhere: ${suggestion.refs.join(', ')}` : ''}` +
      `${suggestion.undoes ? `\nIt undoes suggestion ${suggestion.undoes} of an earlier review.` : ''}` +
      `\n\nCheck it against the scripts and the loops first; if it turns out wrong or not worth it, say why instead. ${SUGGESTION_DONE_ASK}`;
    const lead = await leadLoop(ctx, review.project);
    if (lead) {
      const posted = await postOwnerComment(ctx, lead, owner.login, text, now);
      await ctx.store.putLoop(posted.loop);
      delivery = `Asked ${lead.title ?? lead.name}, the project's lead loop. ${posted.delivery}`;
      changed = { ...suggestion, state: 'asked', stateAt: at, commentId: posted.comment.id, askedLoop: lead.id };
    } else {
      const posted = await postComment(ctx, found, owner.login, text, now, publicOrigin(req, ctx.env), review.id);
      found = posted.project;
      delivery = `${review.project} has no lead loop, so a session of it was asked. ${posted.delivery}`;
      changed = { ...suggestion, state: 'asked', stateAt: at, commentId: posted.comment.id, askedLoop: null };
    }
  } else if (input.action === 'name') {
    const groups = review.groups.filter((g) => suggestion.groups?.includes(g.id));
    if (!suggestion.name || !groups.length) throw new HttpError(409, 'This suggestion names no groups of jobs to give one name');
    await saveLockLabels(
      ctx,
      groups.map((g) => ({ machine: g.machine, lock: g.lock, project: g.project, job: g.job })),
      suggestion.name,
      suggestion.about ?? null,
    );
    delivery = `Named ${groups.length === 1 ? 'the group' : `the ${groups.length} groups`} "${suggestion.name}": the Locks tab counts them as one lock, past waits too.`;
    changed = { ...suggestion, state: 'named', stateAt: at };
  } else if (input.action === 'skip') changed = { ...suggestion, state: 'skipped', stateAt: at };
  else {
    changed = { ...suggestion };
    delete changed.state;
    delete changed.stateAt;
    delete changed.commentId;
    delete changed.askedLoop;
  }
  delete changed.reply;
  delete changed.repliedBy;
  delete changed.repliedAt;
  delete changed.progress;
  delete changed.effect;
  const answer = { ...review.answer, suggestions: review.answer.suggestions.map((s, i) => (i === input.index ? changed : s)) };
  const next = withReview(found, { ...review, answer }, at);
  await ctx.store.putTaskProject(next);
  const body: LockReviewsResponse & { delivery: string } = { project: next.project, reviews: await withReplies(ctx, next), delivery };
  return ok(body);
};

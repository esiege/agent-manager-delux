// Reviews of a project's tests, from the Tests tab: the owner asks, the heartbeat on the PC of the
// project's latest session starts a fresh read-only reviewer in its folder (agentctl tests
// review-run), and its answer comes back here. Kept on the project's record beside its task and lock
// reviews. See shared/src/testReview.ts; the flow is the lock reviews' (lockReviews.ts).

import { randomUUID } from 'node:crypto';
import {
  EARLIER_REVIEWS_RULE,
  SUGGESTION_DONE_ASK,
  TEST_REVIEW_LIMITS,
  earlierFromOutcomes,
  earlierReviewsSection,
  testSuggestionEffect,
  withOutcomes,
  TEST_REVIEW_QUESTIONS,
  maskSecrets,
  testFindings,
  testNumbers,
  testReviewFacts,
  testReviewMetrics,
  validateTestReviewAnswer,
  validateTestReviewAsk,
  validateTestReviewLaunch,
  validateTestReviewSuggestion,
  type Loop,
  type LoopReviewItem,
  type TaskProject,
  type TestReview,
  type TestReviewJob,
  type TestReviewOrder,
  type TestReviewsResponse,
  type TestReviewSuggestion,
  type WriteResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, fail, ok, publicOrigin, query, readJson, type Ctx, type Handler } from '../http';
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
const reviewOpen = (r: TestReview) => !r.answer && !r.failed;
const reviewsOf = (p: TaskProject) => p.testReviews ?? [];

function reviewOr404(p: TaskProject, id: string): TestReview {
  const review = reviewsOf(p).find((r) => r.id === id);
  if (!review) throw new HttpError(404, `No test review ${id} of ${p.project}`);
  return review;
}

const withReview = (p: TaskProject, review: TestReview, at: string): TaskProject => ({ ...p, testReviews: reviewsOf(p).map((r) => (r.id === review.id ? review : r)), updatedAt: at });

/** The project's lead loop: the one its suggestions are asked of. */
async function leadLoop(ctx: Ctx, project: string): Promise<Loop | null> {
  return (await ctx.store.listLoops(500)).find((l) => l.lead && fold(l.project) === fold(project)) ?? null;
}

/**
 * Each asked suggestion with the answer to the comment it was asked in, where there is one yet,
 * where it has got to (done once the tasks it was filed as are), and its effect on the tests since.
 */
async function withReplies(ctx: Ctx, p: TaskProject): Promise<TestReview[]> {
  const reviews = reviewsOf(p);
  const asked = reviews.flatMap((r) => r.answer?.suggestions ?? []).filter((s) => s.state === 'asked' && s.commentId);
  if (!asked.length) return reviews;
  const loops = new Map<string, Loop | null>();
  const replyOf = async (s: TestReviewSuggestion): Promise<{ reply: string | null; repliedBy: string | null; repliedAt: string | null }> => {
    if (s.askedLoop) {
      if (!loops.has(s.askedLoop)) loops.set(s.askedLoop, await ctx.store.getLoop(s.askedLoop));
      const loop = loops.get(s.askedLoop);
      const c = loop?.comments.find((x) => x.id === s.commentId);
      return { reply: c?.reply ?? null, repliedBy: c?.reply ? (loop!.title ?? loop!.name) : null, repliedAt: c?.reply ? c.repliedAt : null };
    }
    const c = p.comments.find((x) => x.id === s.commentId);
    return { reply: c?.reply ?? null, repliedBy: c?.repliedBy ?? null, repliedAt: c?.reply ? c.repliedAt : null };
  };
  const out: TestReview[] = [];
  for (const r of reviews) {
    if (!r.answer) {
      out.push(r);
      continue;
    }
    const suggestions: TestReviewSuggestion[] = [];
    for (const s of r.answer.suggestions) suggestions.push(s.state === 'asked' && s.commentId ? { ...s, ...(await replyOf(s)) } : s);
    out.push({ ...r, answer: { ...r.answer, suggestions } });
  }
  const now = ctx.now().getTime();
  const tasks = await projectTasks(ctx, p.project);
  // The runs since the oldest asked suggestion (a month at most), fetched once and only when one may be done.
  const oldest = asked.reduce((min, s) => Math.min(min, Date.parse(s.stateAt ?? new Date(now).toISOString())), now);
  const since = Math.max(oldest, now - 30 * 86_400_000);
  const [runs, cases] = await Promise.all([ctx.store.listTestRuns(new Date(since).toISOString(), 5000), ctx.store.listTestCases(p.project)]);
  return withOutcomes(
    out,
    tasks,
    (s) => (s.reply !== undefined ? { reply: s.reply ?? null, repliedAt: s.repliedAt ?? null } : null),
    (r, from, until) => testSuggestionEffect(runs, cases, r.project, r.metrics, from, until, now),
  );
}

/** GET /api/v1/tests/reviews?project=: the project's test reviews, newest first. */
export const testReviews: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const name = query(req).get('project')?.trim();
  if (!name) throw new HttpError(400, 'project is required');
  const found = await projectOf(ctx, name);
  const body: TestReviewsResponse = { project: found.project, reviews: await withReplies(ctx, found) };
  return ok(body);
};

const REVIEW_SHAPE = JSON.stringify(
  {
    summary: "Three or four sentences: how well the tests guard the project, what's wrong with them or how they run, and the one or two changes that matter most.",
    working: [{ text: 'What works in the tests or how they are run and should be kept, and why.', refs: ['Tests/DrillTests.cpp:12'] }],
    notWorking: [{ text: "What isn't working, as the person would see it.", refs: [] }],
    issues: [{ text: 'A concrete problem (a test that checks nothing, one that depends on timing) and its cause.', severity: 'high', refs: ['Tests/DrillTests.cpp:40-58'] }],
    suggestions: [
      {
        text: 'The change to make, specific enough to do.',
        why: 'The evidence: what you read or the number that shows it.',
        saves: 'catches the drill rocket breaking again',
        effort: 'small',
        kind: 'test',
        loops: ['Task loop'],
        refs: ['Source/Game/DrillRocket.cpp:88'],
      },
    ],
    answers: [{ question: 'The question, as asked', answer: 'Your answer.', refs: [] }],
  },
  null,
  2,
);

const REVIEW_RULES =
  `- Every point rests on something you read or a number given here. Where you could not check, say so in the text; never guess.\n` +
  `- refs are files you opened, as paths from the project root with a line or range: "Tests/DrillTests.cpp:40-58". No ref is better than a wrong one.\n` +
  `- Name loops by name, in the text and in a suggestion's loops; tests by the name the numbers give them.\n` +
  `- At most 5 points each in working and notWorking, 8 issues (severity high, medium or low), and 7 suggestions.\n` +
  `- Suggestions are ranked: the one that matters most first. Each says what it gains, its effort (small: minutes; medium: an hour or two; large: more), and its kind: ` +
  `test (add, fix, rewrite or drop a test: name it and what it should check), script (change how tests are run or reported), loop (what a loop does), other. ` +
  `A test that would have caught a real bug beats three that tidy.\n` +
  `- Explain each thing the numbers show (below) by its cause, and answer each question in answers, with the question as asked.\n` +
  `- Never write dollar or cent amounts or prices: your answer is shown as is.\n` +
  `- Write plainly, for the person who owns the project: no filler, no praise for its own sake.`;

/** What a test reviewer is asked: the numbers, what they show, the questions, and the shape of the answer. */
export function testReviewPrompt(review: TestReview): string {
  return (
    `You are reviewing the tests of ${review.project}: the tests in its repo, and the scripts its AI agents' loops run them with. You are none of those ` +
    `agents, and you change nothing: you can only read (Read, Grep, Glob). The goal is tests that catch real breakage, pass steadily and run fast: look ` +
    `for what goes untested, what fails and why, what is slow, and gaps in what reaches the manager, not for things to praise.\n\n` +
    `How to do it: read the manager's numbers below, then find the tests (the catalog's files are listed) and the scripts that run them (search for ` +
    `"agentctl tests", "test" and "scenario" in the scripts), read the failing and slow ones, and set the code they test against what changed lately. ` +
    `After the questions come the project's recent commits on this PC.\n\nYour whole reply must be one JSON object in the shape shown at the end, and ` +
    `nothing else: no words before or after it.\n\n` +
    `## What the manager has on the tests\n${review.facts}\n\n` +
    earlierReviewsSection(review.earlier) +
    `## What the numbers show\n${review.findings.length ? review.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.title}. ${f.detail}`).join('\n') : 'Nothing stands out.'}\n\n` +
    `## Questions\n${review.questions.length ? review.questions.map((q, i) => `${i + 1}. ${q}`).join('\n') : 'None beyond the review itself.'}\n\n` +
    `## Rules\n${REVIEW_RULES}${review.earlier ? `\n${EARLIER_REVIEWS_RULE}` : ''}\n\n## The answer's shape (every list may be empty)\n${REVIEW_SHAPE}`
  );
}

/** The project's test numbers over a period: its runs and its catalog. */
export async function projectTestNumbers(ctx: Ctx, project: string, days: number, now: Date) {
  const since = now.getTime() - days * 86_400_000;
  const [runs, cases] = await Promise.all([ctx.store.listTestRuns(new Date(since).toISOString(), 5000), ctx.store.listTestCases(project)]);
  return { numbers: testNumbers(runs, cases, project, since), cases };
}

/** POST /api/v1/tests/review {"project","questions","extra","days"}: the owner asks for a review of a project's tests. */
export const askTestReview: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateTestReviewAsk(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  if (reviewsOf(found).some(reviewOpen)) throw new HttpError(409, "A review of this project's tests is still waiting: call it off first, or wait for its answer");
  const now = ctx.now();
  const at = now.toISOString();
  const session = await reviewerSession(ctx, found.project, now);
  if (!session) throw new HttpError(409, `No session of ${found.project} was seen lately: a review starts in the folder of one, on its PC`);
  const days = input.days ?? DEFAULT_DAYS;
  const { numbers, cases } = await projectTestNumbers(ctx, found.project, days, now);
  const findings = testFindings(numbers, days);
  // What came of the earlier reviews of the tests: the reviewer starts from them, and may undo what didn't work.
  const earlier = earlierFromOutcomes(await withReplies(ctx, found), (s) => ({ reply: s.reply ?? null }));
  const review: TestReview = {
    id: randomUUID().slice(0, 8),
    by: owner.login,
    askedAt: at,
    project: found.project,
    days,
    questions: [...findings.map((f) => f.question), ...TEST_REVIEW_QUESTIONS.filter((q) => input.questions.includes(q.id)).map((q) => q.text), ...(input.extra ? [maskSecrets(input.extra)] : [])],
    findings,
    metrics: testReviewMetrics(numbers, days),
    facts: maskSecrets(testReviewFacts(found.project, numbers, cases, days)),
    ...(earlier ? { earlier: maskSecrets(earlier) } : {}),
    machine: session.machine,
    agentId: session.id,
    agentName: session.name,
    launch: { sentAt: null, status: null, reason: null },
    startedAt: null,
    failed: null,
    answeredAt: null,
    answer: null,
  };
  const next: TaskProject = { ...found, testReviews: [review, ...reviewsOf(found)].slice(0, TEST_REVIEW_LIMITS.reviewsKept), updatedAt: at };
  await ctx.store.putTaskProject(next);
  const delivery = `A fresh session on ${session.machine} reviews ${found.project}'s tests from its folder, read-only. It starts within a minute, when that PC next checks in.`;
  const body: TestReviewsResponse & { review: TestReview; delivery: string } = { project: next.project, reviews: reviewsOf(next), review, delivery };
  return ok(body, 201);
};

/**
 * The test reviews waiting for a PC's heartbeat to start a reviewer for; each is marked sent. One
 * the PC never started, or that started and never answered, has failed.
 */
export async function testReviewOrdersFor(ctx: Ctx, machine: string, test: boolean): Promise<TestReviewOrder[]> {
  const now = ctx.now();
  const at = now.toISOString();
  const orders: TestReviewOrder[] = [];
  for (const listed of await ctx.store.listTaskProjects()) {
    let p = listed;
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

/** Each heartbeat checks the test reviews: a failure here never fails the heartbeat. */
export async function testReviewOrdersSafe(ctx: Ctx, machine: string, test: boolean): Promise<TestReviewOrder[]> {
  try {
    return await testReviewOrdersFor(ctx, machine, test);
  } catch {
    return [];
  }
}

/** POST /api/v1/tests/review-launch, with a machine key: the PC started the reviewer, or couldn't. */
export const testReviewLaunchAck: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateTestReviewLaunch(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  if (!reviewOpen(review)) throw new HttpError(409, 'This review is not waiting for a reviewer to start');
  const at = ctx.now().toISOString();
  const launch = { ...review.launch, status: input.status, reason: input.reason ? maskSecrets(input.reason) : null };
  const next: TestReview =
    input.status === 'started' ? { ...review, launch, startedAt: at } : { ...review, launch, failed: `The reviewer couldn't be started on ${input.machine}: ${launch.reason ?? 'no reason given'}` };
  await ctx.store.putTaskProject(withReview(found, next, at));
  return ok({ ok: true });
};

/** GET /api/v1/tests/review-job?project=&review=, with a machine key: what the reviewer on the PC needs. */
export const testReviewJob: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const params = query(req);
  const name = params.get('project')?.trim();
  if (!name) throw new HttpError(400, 'project and review are required');
  const found = await projectOf(ctx, name);
  const review = reviewOr404(found, params.get('review') ?? '');
  const body: TestReviewJob = { review, prompt: testReviewPrompt(review), ...(await reviewerRunsOn(ctx, params.get('machine'))) };
  return ok(body);
};

/** POST /api/v1/tests/review-answer, with a machine key: the reviewer answers, or gave up. */
export const answerTestReview: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateTestReviewAnswer(readJson(req, REVIEW_MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  const at = ctx.now().toISOString();
  const refs = (item: { refs?: string[] }) => (item.refs ? { refs: item.refs.map(maskSecrets) } : {});
  const mask = (item: LoopReviewItem): LoopReviewItem => ({ ...item, text: maskSecrets(item.text), ...refs(item) });
  const a = input.answer;
  let next: TestReview = { ...review, startedAt: review.startedAt ?? at };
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
        suggestions: a.suggestions.map((s) => ({
          ...s,
          text: maskSecrets(s.text),
          ...(s.why ? { why: maskSecrets(s.why) } : {}),
          ...(s.saves ? { saves: maskSecrets(s.saves) } : {}),
          ...refs(s),
        })),
        answers: a.answers.map((x) => ({ ...x, question: maskSecrets(x.question), answer: maskSecrets(x.answer), ...refs(x) })),
      },
    };
  } else if (input.failed) next = { ...next, failed: maskSecrets(input.failed) };
  await ctx.store.putTaskProject(withReview(found, next, at));
  const body: WriteResponse<TestReview> = { ok: true, test: false, stored: next, warnings: result.warnings };
  return ok(body);
};

/** POST /api/v1/tests/review-cancel {"project","review"}: the owner takes a review off (one still waiting, or an old one). */
export const cancelTestReview: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { project?: unknown; review?: unknown };
  if (typeof raw?.project !== 'string' || !raw.project.trim() || typeof raw.review !== 'string') throw new HttpError(400, 'project and review are required');
  const found = await projectOf(ctx, raw.project);
  reviewOr404(found, raw.review);
  const next: TaskProject = { ...found, testReviews: reviewsOf(found).filter((r) => r.id !== raw.review), updatedAt: ctx.now().toISOString() };
  await ctx.store.putTaskProject(next);
  const body: TestReviewsResponse = { project: next.project, reviews: await withReplies(ctx, next) };
  return ok(body);
};

/**
 * POST /api/v1/tests/review-suggestion {"project","review","index","action"}: ask the project's lead
 * loop to do a suggestion (a comment; a session of the project when it has none), skip it, or take
 * that back.
 */
export const actOnTestReviewSuggestion: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateTestReviewSuggestion(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  let found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  const suggestion = review.answer?.suggestions[input.index];
  if (!review.answer || !suggestion) throw new HttpError(404, 'No such suggestion on this review');
  const now = ctx.now();
  const at = now.toISOString();
  let delivery = '';
  let changed: TestReviewSuggestion;
  if (input.action === 'do') {
    if (suggestion.state === 'asked') throw new HttpError(409, 'This one was already asked for');
    const text =
      `From the review of ${review.project}'s tests (Tests tab) of ${review.answeredAt?.slice(0, 10) ?? 'late'}, please do this:\n\n${suggestion.text}` +
      `${suggestion.loops?.length ? `\nLoops: ${suggestion.loops.join(', ')}` : ''}` +
      `${suggestion.why ? `\n\nWhy: ${suggestion.why}` : ''}${suggestion.saves ? `\nIt should gain: ${suggestion.saves}` : ''}` +
      `${suggestion.refs?.length ? `\nWhere: ${suggestion.refs.join(', ')}` : ''}` +
      `${suggestion.undoes ? `\nIt undoes suggestion ${suggestion.undoes} of an earlier review.` : ''}` +
      `\n\nCheck it against the tests and the code first; if it turns out wrong or not worth it, say why instead. ${SUGGESTION_DONE_ASK}`;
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
  const body: TestReviewsResponse & { delivery: string } = { project: next.project, reviews: await withReplies(ctx, next), delivery };
  return ok(body);
};

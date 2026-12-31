// Reviews of where a project's tokens go, from the Reporting tab's Token usage subtab: the owner asks,
// the heartbeat on the PC of the project's latest session starts a fresh read-only reviewer in its
// folder (agentctl tokens review-run), and its answer comes back here. Kept on the project's record
// beside its task, lock and test reviews. See shared/src/tokenReview.ts; the flow is the lock
// reviews' (lockReviews.ts).

import { randomUUID } from 'node:crypto';
import {
  EARLIER_REVIEWS_RULE,
  SUGGESTION_DONE_ASK,
  TOKEN_REVIEW_LIMITS,
  earlierFromOutcomes,
  earlierReviewsSection,
  tokenSuggestionEffect,
  TOKEN_EFFECT_DAYS,
  doneDateUnknown,
  type AcceptedSuggestion,
  type AcceptedSuggestionsResponse,
  type SuggestionEffect,
  type TaskSummary,
  type TokenReviewMetrics,
  withOutcomes,
  TOKEN_REVIEW_QUESTIONS,
  maskSecrets,
  addBreakdowns,
  tokenFindings,
  tokenItems,
  tokenNumbers,
  tokenReviewFacts,
  tokenReviewMetrics,
  type TokenNumbers,
  validateTokenReviewAnswer,
  validateTokenReviewAsk,
  validateTokenReviewLaunch,
  validateTokenReviewSuggestion,
  type Loop,
  type LoopReviewItem,
  type TaskProject,
  type TokenReview,
  type TokenReviewJob,
  type TokenReviewOrder,
  type TokenReviewsResponse,
  type TokenReviewSuggestion,
  type WriteResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, fail, ok, publicOrigin, query, readJson, type Ctx, type Handler } from '../http';
import { postOwnerComment } from './loops';
import { reportingData } from './reporting';
import { reviewerRunsOn } from './subscriptions';
import { postComment, projectOf, reviewerSession } from './taskProjects';
import { projectTasks } from './tasks';

const MAX_BODY = 64 * 1024;
const REVIEW_MAX_BODY = 256 * 1024;
/** A review no PC started within this long has failed; one that started and never answered, after the next. */
const REVIEW_LAUNCH_WAIT_MS = 10 * 60_000;
const REVIEW_ANSWER_WAIT_MS = 45 * 60_000;
const DEFAULT_DAYS = 7;
/** A suggestion done longer ago than this, and not measured by then, isn't any more: the reports to read are too many. */
const EFFECT_DAYS = 90;
const DAY = 86_400_000;

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
const reviewOpen = (r: TokenReview) => !r.answer && !r.failed;
const reviewsOf = (p: TaskProject) => p.tokenReviews ?? [];

function reviewOr404(p: TaskProject, id: string): TokenReview {
  const review = reviewsOf(p).find((r) => r.id === id);
  if (!review) throw new HttpError(404, `No token review ${id} of ${p.project}`);
  return review;
}

const withReview = (p: TaskProject, review: TokenReview, at: string): TaskProject => ({
  ...p,
  tokenReviews: reviewsOf(p).map((r) => (r.id === review.id ? review : r)),
  updatedAt: at,
});

/** The project's lead loop: the one its suggestions are asked of. */
async function leadLoop(ctx: Ctx, project: string): Promise<Loop | null> {
  return (await ctx.store.listLoops(500)).find((l) => l.lead && fold(l.project) === fold(project)) ?? null;
}

/**
 * Each asked suggestion with the answer to the comment it was asked in, where there is one yet,
 * where it has got to (done once the tasks it was filed as are), and its effect on the project's tokens since.
 */
async function withReplies(ctx: Ctx, p: TaskProject): Promise<TokenReview[]> {
  const reviews = reviewsOf(p);
  const asked = reviews.flatMap((r) => r.answer?.suggestions ?? []).filter((s) => s.state === 'asked' && s.commentId);
  if (!asked.length) return reviews;
  const loops = new Map<string, Loop | null>();
  const replyOf = async (s: TokenReviewSuggestion): Promise<{ reply: string | null; repliedBy: string | null; repliedAt: string | null }> => {
    if (s.askedLoop) {
      if (!loops.has(s.askedLoop)) loops.set(s.askedLoop, await ctx.store.getLoop(s.askedLoop));
      const loop = loops.get(s.askedLoop);
      const c = loop?.comments.find((x) => x.id === s.commentId);
      return { reply: c?.reply ?? null, repliedBy: c?.reply ? (loop!.title ?? loop!.name) : null, repliedAt: c?.reply ? c.repliedAt : null };
    }
    const c = p.comments.find((x) => x.id === s.commentId);
    return { reply: c?.reply ?? null, repliedBy: c?.repliedBy ?? null, repliedAt: c?.reply ? c.repliedAt : null };
  };
  const out: TokenReview[] = [];
  for (const r of reviews) {
    if (!r.answer) {
      out.push(r);
      continue;
    }
    const suggestions: TokenReviewSuggestion[] = [];
    for (const s of r.answer.suggestions) suggestions.push(s.state === 'asked' && s.commentId ? { ...s, ...(await replyOf(s)) } : s);
    out.push({ ...r, answer: { ...r.answer, suggestions } });
  }
  const now = ctx.now().getTime();
  const tasks = await projectTasks(ctx, p.project);
  const replied = (s: TokenReviewSuggestion) => (s.reply !== undefined ? { reply: s.reply ?? null, repliedAt: s.repliedAt ?? null } : null);
  // Which are done comes first, with no numbers: the reports since are only read when one is.
  const starts = new Set<string>();
  const ownBefore = (s: TokenReviewSuggestion) => Boolean(s.baseline);
  withOutcomes(out, tasks, replied, (_r, from, _until, s) => {
    if (!s.measured) starts.add(from);
    return null;
  }, ownBefore);
  if (!starts.size) return withOutcomes(out, tasks, replied, (_r, _from, _until, s) => s.measured ?? null, ownBefore);
  const oldest = Math.max(now - EFFECT_DAYS * 86_400_000, Math.min(...[...starts].map((s) => Date.parse(s))));
  const between = await projectTokens(ctx, p.project, oldest);
  const final = new Map<string, SuggestionEffect>();
  const measured = withOutcomes(out, tasks, replied, (r, from, until, s) => {
    if (s.measured) return s.measured;
    const start = Date.parse(from);
    if (start < oldest) return null;
    const before = s.baseline ?? r.metrics;
    // As long after it as before it, so a change made long ago isn't measured by what others did since.
    const end = Math.min(until ? Date.parse(until) : Infinity, start + Math.max(TOKEN_EFFECT_DAYS, before.days) * DAY);
    const to = Math.min(end, now);
    const effect = tokenSuggestionEffect(before, metricsOf(between(start, to), tasks, start, to), from, until);
    if (end < now && s.commentId) final.set(s.commentId, effect);
    return effect;
  }, ownBefore);
  if (final.size) await keepMeasured(ctx, p.project, final).catch(() => {});
  return measured;
}

/** Saves effects whose time has passed on their suggestions, by the comment each was asked in: the reports they came from go in time. */
async function keepMeasured(ctx: Ctx, project: string, final: ReadonlyMap<string, SuggestionEffect>): Promise<void> {
  const p = await projectOf(ctx, project);
  const keep = (s: TokenReviewSuggestion) => (s.commentId && !s.measured && final.has(s.commentId) ? { ...s, measured: final.get(s.commentId)! } : s);
  await ctx.store.putTaskProject({
    ...p,
    tokenReviews: reviewsOf(p).map((r) => (r.answer ? { ...r, answer: { ...r.answer, suggestions: r.answer.suggestions.map(keep) } } : r)),
  });
}

/** The numbers a suggestion is measured by: the tokens, and the points finished in the same time. */
function metricsOf(numbers: TokenNumbers, tasks: readonly TaskSummary[], from: number, to: number): TokenReviewMetrics {
  const finished = tasks.filter((t) => t.status === 'done' && t.doneAt && !doneDateUnknown(t) && Date.parse(t.doneAt) > from && Date.parse(t.doneAt) <= to);
  return { ...tokenReviewMetrics(numbers), points: finished.reduce((n, t) => n + (t.points ?? 0), 0) };
}

/** GET /api/v1/tokens/accepted?project=: every suggestion accepted from token reviews, of one project or all, with the tokens before and after it. Newest first. */
export const acceptedSuggestions: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const name = query(req).get('project')?.trim();
  const asked = (p: TaskProject) => reviewsOf(p).some((r) => r.answer?.suggestions.some((s) => s.state === 'asked'));
  const projects = (await ctx.store.listTaskProjects()).filter((p) => (!name || fold(p.project) === fold(name)) && asked(p));
  const suggestions: AcceptedSuggestion[] = [];
  // One at a time: each may read a lot of reports.
  for (const p of projects) {
    for (const r of await withReplies(ctx, p)) {
      r.answer?.suggestions.forEach((s, index) => {
        if (s.state !== 'asked') return;
        suggestions.push({
          project: p.project,
          review: r.id,
          index,
          text: s.text,
          acceptedAt: s.stateAt ?? r.answeredAt ?? r.askedAt,
          doneAt: s.progress?.doneAt ?? null,
          dropped: Boolean(s.progress?.dropped),
          before: s.baseline ?? r.metrics,
          effect: s.effect ?? null,
          final: Boolean(s.measured) || Boolean(s.effect && Date.parse(s.effect.from) + Math.max(TOKEN_EFFECT_DAYS, (s.baseline ?? r.metrics).days) * DAY < ctx.now().getTime()),
        });
      });
    }
  }
  suggestions.sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt));
  const body: AcceptedSuggestionsResponse = { suggestions };
  return ok(body);
};

/** The project's tokens since a time, worked out for any stretch of it. */
export async function projectTokens(ctx: Ctx, project: string, since: number): Promise<(from: number, to: number) => TokenNumbers> {
  const now = ctx.now().getTime();
  const [{ body, breakdowns }, loops] = await Promise.all([reportingData(ctx, Math.max(1, Math.ceil((now - since) / 86_400_000))), ctx.store.listLoops(500)]);
  // A project is one however its name is capitalized.
  const name = body.agents.find((a) => fold(a.project) === fold(project))?.project ?? project;
  const agents = new Map(body.agents.map((a) => [a.id, a]));
  const ofProject = (id: string) => fold(agents.get(id)?.project ?? agents.get(agents.get(id)?.parentId ?? '')?.project) === fold(project);
  const items = tokenItems({ ...body, agents: body.agents.map((a) => (fold(a.project) === fold(project) ? { ...a, project: name } : a)) }, loops, {
    project: name,
  });
  return (from, to) => {
    const within = (iso: string) => Date.parse(iso) > from && Date.parse(iso) <= to;
    return tokenNumbers(
      items.filter((i) => i.at > from && i.at <= to),
      addBreakdowns(breakdowns.filter((b) => ofProject(b.agentId) && within(b.at))),
      body.results.filter((r) => ofProject(r.agentId) && within(r.at)).length,
      Math.max(0, (to - from) / 86_400_000),
      to,
    );
  };
}

/** GET /api/v1/tokens/reviews?project=&days=: the project's token reviews, newest first, and with days what its numbers show now. */
export const tokenReviews: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const name = query(req).get('project')?.trim();
  if (!name) throw new HttpError(400, 'project is required');
  const found = await projectOf(ctx, name);
  const asked = query(req).get('days');
  const days = asked === null ? null : Number(asked);
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 90)) throw new HttpError(400, 'days must be a whole number from 1 to 90');
  const now = ctx.now().getTime();
  const since = days === null ? 0 : now - days * 86_400_000;
  const [reviews, findings] = await Promise.all([
    withReplies(ctx, found),
    days === null ? undefined : projectTokens(ctx, found.project, since).then((between) => tokenFindings(between(since, now))),
  ]);
  const body: TokenReviewsResponse = { project: found.project, reviews, ...(findings ? { findings } : {}) };
  return ok(body);
};

const REVIEW_SHAPE = JSON.stringify(
  {
    summary: 'Three or four sentences: where the tokens go, how much of that does no work, and the one or two changes that would save the most.',
    working: [{ text: 'What already keeps the use low and should be kept, and why.', refs: ['scripts/build.ps1:12'] }],
    notWorking: [{ text: "What uses more than it's worth, as the person would see it.", refs: [] }],
    issues: [
      {
        text: 'A concrete cause (a script that prints its whole log, a file read whole in every run) and about how many tokens it uses.',
        severity: 'high',
        refs: ['scripts/build.ps1:40-58'],
      },
    ],
    suggestions: [
      {
        text: 'The change to make, specific enough to do.',
        why: 'The evidence: what you read or the number that shows it.',
        saves: 'about 2M tokens a day',
        effort: 'small',
        kind: 'script',
        loops: ['Task loop'],
        refs: ['scripts/build.ps1:40-58'],
      },
    ],
    answers: [{ question: 'The question, as asked', answer: 'Your answer.', refs: [] }],
  },
  null,
  2,
);

const REVIEW_RULES =
  `- Every point rests on something you read or a number given here. Where you could not check, say so in the text; never guess.\n` +
  `- refs are files you opened, as paths from the project root with a line or range: "scripts/build.ps1:40-58". No ref is better than a wrong one.\n` +
  `- Name loops, tools and scripts by name, in the text and in a suggestion's loops.\n` +
  `- At most 5 points each in working and notWorking, 8 issues (severity high, medium or low), and 7 suggestions.\n` +
  `- Suggestions are ranked: the one that saves the most for the least first. Each says in saves about how many tokens a day it would save, worked out from the numbers here ` +
  `(leave saves out where they can't tell you), its effort (small: minutes; medium: an hour or two; large: more), and its kind: instructions (CLAUDE.md, skills, MCP servers, a loop's instructions), ` +
  `script (what a command or script prints, or a script that does what the agent does by hand), loop (how often it runs, when it compacts or starts fresh, its sub-agents), model (a smaller model or a lower effort), other.\n` +
  `- Never trade away the work: a change that saves tokens but makes results worse, skips tests or checks, or hides failures is not a saving. Say what each suggestion risks where it risks anything.\n` +
  `- Explain each thing the numbers show (below) by its cause, and answer each question in answers, with the question as asked.\n` +
  `- Count in tokens. Never write dollar or cent amounts or prices: your answer is shown as is.\n` +
  `- Write plainly, for the person who owns the project: no filler, no praise for its own sake.`;

/** What a token reviewer is asked: the numbers, what they show, the questions, and the shape of the answer. */
export function tokenReviewPrompt(review: TokenReview): string {
  return (
    `You are reviewing how the AI agents working on ${review.project} use tokens. You are none of those agents, and you change nothing: you can only read ` +
    `(Read, Grep, Glob). The goal is the same work for fewer tokens: look for what brings a lot into the conversation and is hardly used, what is done again and ` +
    `again, and what makes conversations long or their cache expire.\n\n` +
    `How to do it: read the manager's numbers below, take the largest parts first, and find what causes each: CLAUDE.md and the files it brings in, .claude/skills, ` +
    `.mcp.json, and the scripts and commands named. After the questions comes what this PC's transcripts show (the files read most, the longest outputs) and the ` +
    `project's recent commits. Open the scripts and files they name to see why they're long.\n\nYour whole reply must be one JSON object in the shape shown at the end, and ` +
    `nothing else: no words before or after it.\n\n` +
    `## What the manager has on the tokens\n${review.facts}\n\n` +
    earlierReviewsSection(review.earlier) +
    `## What the numbers show\n${review.findings.length ? review.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.title}. ${f.detail}`).join('\n') : 'Nothing stands out.'}\n\n` +
    `## Questions\n${review.questions.length ? review.questions.map((q, i) => `${i + 1}. ${q}`).join('\n') : 'None beyond the review itself.'}\n\n` +
    `## Rules\n${REVIEW_RULES}${review.earlier ? `\n${EARLIER_REVIEWS_RULE}` : ''}\n\n## The answer's shape (every list may be empty)\n${REVIEW_SHAPE}`
  );
}

/** POST /api/v1/tokens/review {"project","questions","extra","days"}: the owner asks for a review of where a project's tokens go. */
export const askTokenReview: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateTokenReviewAsk(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  if (reviewsOf(found).some(reviewOpen))
    throw new HttpError(409, "A review of this project's tokens is still waiting: call it off first, or wait for its answer");
  const now = ctx.now();
  const at = now.toISOString();
  const session = await reviewerSession(ctx, found.project, now);
  if (!session) throw new HttpError(409, `No session of ${found.project} was seen lately: a review starts in the folder of one, on its PC`);
  const days = input.days ?? DEFAULT_DAYS;
  const from = now.getTime() - days * 86_400_000;
  const numbers = (await projectTokens(ctx, found.project, from))(from, now.getTime());
  const findings = tokenFindings(numbers);
  // What came of the earlier reviews of the tokens: the reviewer starts from them, and may undo what didn't work.
  const earlier = earlierFromOutcomes(await withReplies(ctx, found), (s) => ({ reply: s.reply ?? null }));
  const review: TokenReview = {
    id: randomUUID().slice(0, 8),
    by: owner.login,
    askedAt: at,
    project: found.project,
    days,
    questions: [
      ...findings.map((f) => f.question),
      ...TOKEN_REVIEW_QUESTIONS.filter((q) => input.questions.includes(q.id)).map((q) => q.text),
      ...(input.extra ? [maskSecrets(input.extra)] : []),
    ],
    findings,
    metrics: metricsOf(numbers, await projectTasks(ctx, found.project), from, now.getTime()),
    facts: maskSecrets(tokenReviewFacts(found.project, numbers)),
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
  const next: TaskProject = { ...found, tokenReviews: [review, ...reviewsOf(found)].slice(0, TOKEN_REVIEW_LIMITS.reviewsKept), updatedAt: at };
  await ctx.store.putTaskProject(next);
  const delivery = `A fresh session on ${session.machine} reviews where ${found.project}'s tokens go from its folder, read-only. It starts within a minute, when that PC next checks in.`;
  const body: TokenReviewsResponse & { review: TokenReview; delivery: string } = { project: next.project, reviews: reviewsOf(next), review, delivery };
  return ok(body, 201);
};

/**
 * The token reviews waiting for a PC's heartbeat to start a reviewer for; each is marked sent. One
 * the PC never started, or that started and never answered, has failed.
 */
export async function tokenReviewOrdersFor(ctx: Ctx, machine: string, test: boolean): Promise<TokenReviewOrder[]> {
  const now = ctx.now();
  const at = now.toISOString();
  const orders: TokenReviewOrder[] = [];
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
          p = withReview(
            p,
            { ...review, failed: `${machine} didn't start a reviewer in ${REVIEW_LAUNCH_WAIT_MS / 60_000} minutes: its agentctl may need an update` },
            at,
          );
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

/** Each heartbeat checks the token reviews: a failure here never fails the heartbeat. */
export async function tokenReviewOrdersSafe(ctx: Ctx, machine: string, test: boolean): Promise<TokenReviewOrder[]> {
  try {
    return await tokenReviewOrdersFor(ctx, machine, test);
  } catch {
    return [];
  }
}

/** POST /api/v1/tokens/review-launch, with a machine key: the PC started the reviewer, or couldn't. */
export const tokenReviewLaunchAck: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateTokenReviewLaunch(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  if (!reviewOpen(review)) throw new HttpError(409, 'This review is not waiting for a reviewer to start');
  const at = ctx.now().toISOString();
  const launch = { ...review.launch, status: input.status, reason: input.reason ? maskSecrets(input.reason) : null };
  const next: TokenReview =
    input.status === 'started'
      ? { ...review, launch, startedAt: at }
      : { ...review, launch, failed: `The reviewer couldn't be started on ${input.machine}: ${launch.reason ?? 'no reason given'}` };
  await ctx.store.putTaskProject(withReview(found, next, at));
  return ok({ ok: true });
};

/** GET /api/v1/tokens/review-job?project=&review=, with a machine key: what the reviewer on the PC needs. */
export const tokenReviewJob: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const params = query(req);
  const name = params.get('project')?.trim();
  if (!name) throw new HttpError(400, 'project and review are required');
  const found = await projectOf(ctx, name);
  const review = reviewOr404(found, params.get('review') ?? '');
  const body: TokenReviewJob = { review, prompt: tokenReviewPrompt(review), ...(await reviewerRunsOn(ctx, params.get('machine'))) };
  return ok(body);
};

/** POST /api/v1/tokens/review-answer, with a machine key: the reviewer answers, or gave up. */
export const answerTokenReview: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateTokenReviewAnswer(readJson(req, REVIEW_MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  const at = ctx.now().toISOString();
  const refs = (item: { refs?: string[] }) => (item.refs ? { refs: item.refs.map(maskSecrets) } : {});
  const mask = (item: LoopReviewItem): LoopReviewItem => ({ ...item, text: maskSecrets(item.text), ...refs(item) });
  const a = input.answer;
  let next: TokenReview = { ...review, startedAt: review.startedAt ?? at };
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
  const body: WriteResponse<TokenReview> = { ok: true, test: false, stored: next, warnings: result.warnings };
  return ok(body);
};

/** POST /api/v1/tokens/review-cancel {"project","review"}: the owner takes a review off (one still waiting, or an old one). */
export const cancelTokenReview: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { project?: unknown; review?: unknown };
  if (typeof raw?.project !== 'string' || !raw.project.trim() || typeof raw.review !== 'string') throw new HttpError(400, 'project and review are required');
  const found = await projectOf(ctx, raw.project);
  reviewOr404(found, raw.review);
  const next: TaskProject = { ...found, tokenReviews: reviewsOf(found).filter((r) => r.id !== raw.review), updatedAt: ctx.now().toISOString() };
  await ctx.store.putTaskProject(next);
  const body: TokenReviewsResponse = { project: next.project, reviews: await withReplies(ctx, next) };
  return ok(body);
};

/**
 * POST /api/v1/tokens/review-suggestion {"project","review","index","action"}: ask the project's lead
 * loop to do a suggestion (a comment; a session of the project when it has none), skip it, or take
 * that back.
 */
export const actOnTokenReviewSuggestion: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateTokenReviewSuggestion(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  let found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  const suggestion = review.answer?.suggestions[input.index];
  if (!review.answer || !suggestion) throw new HttpError(404, 'No such suggestion on this review');
  const now = ctx.now();
  const at = now.toISOString();
  let delivery = '';
  let changed: TokenReviewSuggestion;
  let measuredFrom: TokenReviewMetrics | null = null;
  if (input.action === 'do') {
    if (suggestion.state === 'asked') throw new HttpError(409, 'This one was already asked for');
    const text =
      `From the review of ${review.project}'s token usage (Reporting tab) of ${review.answeredAt?.slice(0, 10) ?? 'late'}, please do this:\n\n${suggestion.text}` +
      `${suggestion.loops?.length ? `\nLoops: ${suggestion.loops.join(', ')}` : ''}` +
      `${suggestion.why ? `\n\nWhy: ${suggestion.why}` : ''}${suggestion.saves ? `\nIt should save: ${suggestion.saves}` : ''}` +
      `${suggestion.refs?.length ? `\nWhere: ${suggestion.refs.join(', ')}` : ''}` +
      `${suggestion.undoes ? `\nIt undoes suggestion ${suggestion.undoes} of an earlier review.` : ''}` +
      `\n\nCheck it against the code and how the work is done first: the work must come out as well as before; if it turns out wrong or not worth it, say why instead. ${SUGGESTION_DONE_ASK}`;
    // The numbers as it's accepted, saved with it. Without them the review's own stand in.
    const from = now.getTime() - review.days * DAY;
    const baseline = await Promise.all([projectTokens(ctx, found.project, from), projectTasks(ctx, found.project)]).then(
      ([between, tasks]) => metricsOf(between(from, now.getTime()), tasks, from, now.getTime()),
      () => null,
    );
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
    measuredFrom = baseline;
  } else if (input.action === 'skip') changed = { ...suggestion, state: 'skipped', stateAt: at };
  else {
    changed = { ...suggestion };
    delete changed.state;
    delete changed.stateAt;
    delete changed.commentId;
    delete changed.askedLoop;
  }
  delete changed.measured;
  delete changed.baseline;
  if (measuredFrom) changed.baseline = measuredFrom;
  delete changed.reply;
  delete changed.repliedBy;
  delete changed.repliedAt;
  delete changed.progress;
  delete changed.effect;
  const answer = { ...review.answer, suggestions: review.answer.suggestions.map((s, i) => (i === input.index ? changed : s)) };
  const next = withReview(found, { ...review, answer }, at);
  await ctx.store.putTaskProject(next);
  const body: TokenReviewsResponse & { delivery: string } = { project: next.project, reviews: await withReplies(ctx, next), delivery };
  return ok(body);
};

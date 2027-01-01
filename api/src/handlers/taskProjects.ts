// Each project on the Tasks tab works like a loop: it has comments and reviews of its own
// (shared/src/taskReview.ts), kept in one document per project.
// Comments: the person's go into a running session of the project as a message; one no session can
// take waits, and goes to the next session of the project that starts a story. A session answers with
// agentctl tasks answer <comment id>.
// Reviews: the person asks; the heartbeat of the PC where a session of the project ran most recently
// starts a fresh, read-only reviewer in that session's folder (agentctl tasks review-run), which gets
// the manager's numbers and task lists and answers as JSON. A suggestion is done by asking the
// project's agent in a comment, whose answer says it's done.

import { createHash, randomUUID } from 'node:crypto';
import {
  EARLIER_REVIEWS_RULE,
  SUGGESTION_DONE_ASK,
  TASK_REVIEW_LIMITS,
  earlierFromOutcomes,
  earlierReviewsSection,
  taskSuggestionEffect,
  withOutcomes,
  type TaskSummary,
  TASK_REVIEW_QUESTIONS,
  effectiveState,
  isRunning,
  maskSecrets,
  taskFindings,
  taskReviewFacts,
  taskReviewMetrics,
  undecidedSuggestions,
  validateTaskProjectComment,
  validateTaskProjectReply,
  validateTaskReviewAnswer,
  validateTaskReviewAsk,
  validateTaskReviewLaunch,
  validateTaskReviewSuggestion,
  type Agent,
  type LoopReviewItem,
  type TaskProject,
  type TaskProjectComment,
  type TaskProjectCommentResponse,
  type TaskProjectResponse,
  type TaskReview,
  type TaskReviewJob,
  type TaskReviewOrder,
  type TaskReviewSuggestion,
  type WriteResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { TAGS_NOTE, endLive, refsIn } from './live';
import { HttpError, fail, ok, publicOrigin, query, readJson, type Ctx, type Handler } from '../http';
import { queueMessage } from './messages';
import { reviewerRunsOn } from './subscriptions';
import { projectTasks, relateTasks, whyCantTake } from './tasks';

const MAX_BODY = 64 * 1024;
const REVIEW_MAX_BODY = 256 * 1024;
/** A reviewer not started within this long has failed: its PC is off, or its agentctl too old. */
const REVIEW_LAUNCH_WAIT_MS = 10 * 60_000;
/** A reviewer that started and hasn't answered within this long has failed. */
const REVIEW_ANSWER_WAIT_MS = 45 * 60_000;
/** The reviewer works in the folder of a session of the project seen within this long. */
const REVIEWER_SESSION_DAYS = 30;

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** One document per project, whatever its case. */
export function taskProjectId(project: string): string {
  return createHash('sha256').update(`project\n${fold(project)}`).digest('hex').slice(0, 32);
}

const projectPage = (origin: string, project: string) => `${origin}/tasks?${new URLSearchParams({ project })}`;

/** The project's document, or an empty one. */
export async function projectOf(ctx: Ctx, project: string): Promise<TaskProject> {
  const found = await ctx.store.getTaskProject(taskProjectId(project));
  if (found) return found;
  // Named as its tasks name it, else as its sessions do.
  const fromSessions = async () =>
    (await ctx.store.listAgentsSeenSince(new Date(ctx.now().getTime() - REVIEWER_SESSION_DAYS * 86_400_000).toISOString())).find((a) => a.project && fold(a.project) === fold(project))?.project;
  const named = (await projectTasks(ctx, project))[0]?.project ?? (await fromSessions()) ?? project.trim();
  return { id: taskProjectId(project), project: named, comments: [], reviews: [], updatedAt: ctx.now().toISOString() };
}

/** Lists leave out what only the review panel shows: the facts and answers. */
function brief(p: TaskProject): TaskProject {
  return { ...p, reviews: p.reviews.map((r) => ({ ...r, facts: '', answer: null, undecided: undecidedSuggestions(r) })) };
}

const reviewOpen = (r: TaskReview) => !r.answer && !r.failed;

function reviewOr404(p: TaskProject, id: string): TaskReview {
  const review = p.reviews.find((r) => r.id === id);
  if (!review) throw new HttpError(404, `No review ${id} of the tasks of ${p.project}`);
  return review;
}

const withReview = (p: TaskProject, review: TaskReview, at: string): TaskProject => ({ ...p, reviews: p.reviews.map((r) => (r.id === review.id ? review : r)), updatedAt: at });

const taskReplyOf = (p: TaskProject) => (s: TaskReviewSuggestion) => {
  const c = p.comments.find((x) => x.id === s.commentId);
  return c ? { reply: c.reply, repliedAt: c.repliedAt } : null;
};

/** The project with each review suggestion's progress (done once the tasks it was filed as are) and its effect on the tasks since. */
async function withTaskOutcomes(ctx: Ctx, p: TaskProject, tasks?: readonly TaskSummary[]): Promise<TaskProject> {
  if (!p.reviews.some((r) => r.answer?.suggestions.some((s) => s.state))) return p;
  const all = tasks ?? (await projectTasks(ctx, p.project));
  const now = ctx.now().getTime();
  return { ...p, reviews: withOutcomes(p.reviews, all, taskReplyOf(p), (r, from, until) => taskSuggestionEffect(all, r.metrics, from, until, now)) };
}

/** GET /api/v1/tasks/project?project=[&brief=1]: the project's comments and reviews. */
export const taskProject: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const params = query(req);
  const name = params.get('project')?.trim();
  if (!name) throw new HttpError(400, 'project is required');
  const p = await projectOf(ctx, name);
  const body: TaskProjectResponse = { project: params.get('brief') ? brief(p) : await withTaskOutcomes(ctx, p) };
  return ok(body);
};

// ---- Comments ----

/** Running sessions of the project, working ones first, then the latest seen. */
async function runningSessions(ctx: Ctx, project: string, now: Date): Promise<Agent[]> {
  const recent = await ctx.store.listAgentsSeenSince(new Date(now.getTime() - 24 * 3_600_000).toISOString());
  return recent
    .filter((a) => a.kind === 'claude-code' && !a.parentId && !a.hiddenAt && fold(a.project) === fold(project) && isRunning(effectiveState(a, now.getTime())))
    .sort((a, b) => Number(b.state === 'working') - Number(a.state === 'working') || b.lastSeen.localeCompare(a.lastSeen));
}

function commentMessage(p: TaskProject, comments: TaskProjectComment[], origin: string): string {
  const who = [...new Set(comments.map((c) => c.from))].join(' and ');
  const game = ` --game "${p.project}"`;
  const texts = comments.map((c) => (comments.length > 1 ? `- (${c.id}) ${c.text}` : c.text)).join('\n');
  const answer = comments.length > 1 ? `agentctl tasks answer <its id> "<your answer>"${game}, once for each` : `agentctl tasks answer ${comments[0]!.id} "<your answer>"${game}`;
  return (
    `${comments.length > 1 ? 'Comments' : 'A comment'} from ${who} on the tasks of ${p.project} (Agent Manager Delux, Tasks tab: ${projectPage(origin, p.project)}):\n\n${texts}\n\n` +
    `Act on it if it asks for something: do the work, or change the tasks (agentctl tasks add|edit|start|done|block${game}). ` +
    `Then answer it, even if only to say what you did or will do: ${answer}\n${TAGS_NOTE}`
  );
}

/** A comment from the owner on the project: posted into a running session of it now, or kept until one starts a story. Not saved here. */
export async function postComment(ctx: Ctx, found: TaskProject, login: string, raw: string, now: Date, origin: string, review: string | null = null): Promise<{ project: TaskProject; comment: TaskProjectComment; delivery: string }> {
  const at = now.toISOString();
  let comment: TaskProjectComment = { id: randomUUID().slice(0, 8), text: maskSecrets(raw), from: login, at, sentTo: null, sentToName: null, deliveredAt: null, reply: null, repliedAt: null, repliedBy: null, ...(review ? { review } : {}) };
  let to: Agent | null = null;
  let why: string | null = null;
  for (const a of await runningSessions(ctx, found.project, now)) {
    const refused = await whyCantTake(ctx, a, now);
    if (!refused) {
      to = a;
      break;
    }
    why ??= `${a.name}: ${refused}`;
  }
  let delivery: string;
  if (to) {
    const message = await queueMessage(ctx, to, commentMessage(found, [comment], origin), login, `Comment on the tasks of ${found.project} by ${login}`, null, null, 'comment');
    comment = { ...comment, sentTo: to.id, sentToName: to.name, deliveredAt: at, messageId: message.id };
    delivery = `Sent to ${to.name} on ${to.machine}`;
  } else {
    delivery = `Waits for a session (${why ?? `no session of ${found.project} is running`}). The next session of ${found.project} that starts a story gets it.`;
  }
  return { project: { ...found, comments: [...found.comments, comment].slice(-TASK_REVIEW_LIMITS.commentsKept), updatedAt: at }, comment, delivery };
}

/** POST /api/v1/tasks/project-comment {"project","text"}: the owner writes to the project's agents. */
export const commentOnProject: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateTaskProjectComment(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const found = await projectOf(ctx, result.value.project);
  const { project, comment, delivery } = await postComment(ctx, found, owner.login, result.value.text, ctx.now(), publicOrigin(req, ctx.env));
  await ctx.store.putTaskProject(project);
  const body: TaskProjectCommentResponse = { project, comment, delivery };
  return ok(body, 201);
};

/**
 * A session of a project started a story: the person's comments on the project that no session could
 * take yet are posted into it. Best effort: a report never fails over it.
 */
export async function deliverProjectComments(ctx: Ctx, agent: Agent, at: string, origin: string): Promise<void> {
  if (!agent.project || agent.kind !== 'claude-code' || agent.parentId) return;
  try {
    const found = await ctx.store.getTaskProject(taskProjectId(agent.project));
    const waiting = (found?.comments ?? []).filter((c) => !c.byAgent && !c.deliveredAt && !c.reply);
    if (!found || !waiting.length || (await whyCantTake(ctx, agent, new Date(at)))) return;
    const message = await queueMessage(ctx, agent, commentMessage(found, waiting, origin), waiting[0]!.from, `Comments on the tasks of ${found.project} handed over`, null, null, 'comment');
    const ids = new Set(waiting.map((c) => c.id));
    await ctx.store.putTaskProject({ ...found, comments: found.comments.map((c) => (ids.has(c.id) ? { ...c, sentTo: agent.id, sentToName: agent.name, deliveredAt: at, messageId: message.id } : c)), updatedAt: at });
  } catch {
    // They wait for the next session.
  }
}

/** POST /api/v1/tasks/project-reply {"comment","text","agentId","project"}, with a machine key: a session answers a comment on its project. */
export const replyOnProject: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const result = validateTaskProjectReply(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const agent = input.agentId ? await ctx.store.getAgent(input.agentId) : null;
  const name = input.project ?? agent?.project;
  if (!name) return fail(400, 'project is required: the game or app the comment is on (agentctl tasks takes --game)');
  const found = await projectOf(ctx, name);
  const comment = found.comments.find((c) => c.id === input.comment);
  if (!comment) return fail(404, `${found.project} has no comment ${input.comment} (only the latest ${TASK_REVIEW_LIMITS.commentsKept} are kept)`);
  const at = ctx.now().toISOString();
  const text = maskSecrets(input.text);
  const reply = comment.reply ? `${comment.reply}\n\n${text}`.slice(-TASK_REVIEW_LIMITS.commentLength) : text;
  const refs = await refsIn(ctx, found.project, reply);
  const answered: TaskProjectComment = {
    ...comment,
    reply,
    ...(refs.length ? { refs } : {}),
    repliedAt: at,
    repliedBy: agent?.name ?? key.name,
    deliveredAt: comment.deliveredAt ?? at,
  };
  await ctx.store.putTaskProject({ ...found, comments: found.comments.map((c) => (c.id === comment.id ? answered : c)), updatedAt: at });
  // A message that handed over several goes on until the last is answered.
  if (!found.comments.some((c) => c.id !== comment.id && c.messageId === comment.messageId && !c.reply)) await endLive(ctx, [comment.messageId]);
  const body: WriteResponse<TaskProjectComment> = { ok: true, test: false, stored: answered, warnings: result.warnings };
  return ok(body);
};

// ---- Reviews ----

/** The session whose folder a reviewer reads: the project's latest, on a PC that takes messages where there is one. */
export async function reviewerSession(ctx: Ctx, project: string, now: Date): Promise<Agent | null> {
  const seen = (await ctx.store.listAgentsSeenSince(new Date(now.getTime() - REVIEWER_SESSION_DAYS * 86_400_000).toISOString()))
    .filter((a) => a.kind === 'claude-code' && !a.parentId && !a.hiddenAt && fold(a.project) === fold(project))
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  if (!seen.length) return null;
  const pcs = await ctx.store.listMachines();
  const takes = (a: Agent) => pcs.some((m) => m.machine === a.machine && m.kind === a.kind && m.agentctl.messages);
  return seen.find(takes) ?? seen[0]!;
}

const REVIEW_SHAPE = JSON.stringify(
  {
    summary: 'Three or four sentences: where the work stands, and the one or two things that matter most.',
    working: [{ text: 'What is going well and should be kept, and why.', refs: ['docs/roadmap.md:12'] }],
    notWorking: [{ text: "What isn't working, as the person would see it.", refs: [] }],
    issues: [{ text: 'A concrete problem (a stuck task, a drift, a gap) and its cause.', severity: 'high', refs: ['src/level/spawn.ts:40-58'] }],
    suggestions: [
      {
        text: 'The change to make, specific enough to do.',
        why: 'The evidence: what you read or the number that shows it.',
        saves: 'unblocks 6 tasks',
        effort: 'small',
        kind: 'task',
        tasks: ['T-12', 'T-14'],
        refs: ['tasks/T-12.md'],
      },
    ],
    answers: [{ question: 'The question, as asked', answer: 'Your answer.', refs: [] }],
  },
  null,
  2,
);

const REVIEW_RULES =
  `- Every point rests on something you read or a number given here. Where you could not check, say so in the text; never guess.\n` +
  `- refs are files you opened, as paths from the project root with a line or range: "src/level/spawn.ts:40-58". No ref is better than a wrong one.\n` +
  `- Name tasks by their key ("T-12"), in the text and in a suggestion's tasks.\n` +
  `- At most 5 points each in working and notWorking, 8 issues (severity high, medium or low), and 7 suggestions.\n` +
  `- Suggestions are ranked: the one that matters most first. Each says what it gains ("unblocks 6 tasks", "drops 30 stale tasks"), its effort ` +
  `(small: minutes; medium: an hour or two; large: more), and its kind: task (do, split, merge, drop or add a task), priority (change the order), ` +
  `loop (what a loop works on), process (how the work is done), relate (open tasks that touch the same code or system, or change the same thing (one character, one part of a level), to link so one loop does them in one build: ` +
  `list every task of the group in tasks, two or more, and say in why what code or subject they share; one suggestion per group), other. Three that change the work beat seven that tidy.\n` +
  `- Explain each thing the numbers show (below) by its cause, and answer each question in answers, with the question as asked.\n` +
  `- Never write dollar or cent amounts or prices: your answer is shown as is.\n` +
  `- Write plainly, for the person who owns the project: no filler, no praise for its own sake.`;

/** What a reviewer is asked: the numbers and lists, what they show, the questions, and the shape of the answer. */
export function taskReviewPrompt(p: TaskProject, review: TaskReview): string {
  return (
    `You are reviewing the tasks of ${p.project}: the backlog its owner and their AI agents (some running as loops) work from. You are none of those ` +
    `agents, and you change nothing: you can only read (Read, Grep, Glob). The goal is work that goes where the project needs, with less delay: look ` +
    `for what is stuck, drifting, stale, duplicated or missing, not for things to praise.\n\n` +
    `How to do it: read the manager's numbers and task lists below, then the project's own plans (its README, design, roadmap and task files) and the ` +
    `code the open and recent tasks touch. After the questions come the project's recent commits on this PC. Set what the tasks say against what the code ` +
    `and the commits show.\n\nYour whole reply must be one JSON object in the shape shown at the end, and nothing else: no words before or after it.\n\n` +
    `## What the manager has on the tasks\n${review.facts}\n\n` +
    earlierReviewsSection(review.earlier) +
    `## What the numbers show\n${review.findings.length ? review.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.title}. ${f.detail}`).join('\n') : 'Nothing stands out.'}\n\n` +
    `## Questions\n${review.questions.length ? review.questions.map((q, i) => `${i + 1}. ${q}`).join('\n') : 'None beyond the review itself.'}\n\n` +
    `## Rules\n${REVIEW_RULES}${review.earlier ? `\n${EARLIER_REVIEWS_RULE}` : ''}\n\n## The answer's shape (every list may be empty)\n${REVIEW_SHAPE}`
  );
}

/** POST /api/v1/tasks/review {"project","questions","extra"}: the owner asks for a review of a project's tasks. */
export const askTaskReview: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateTaskReviewAsk(readJson(req, MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  if (found.reviews.some(reviewOpen)) throw new HttpError(409, 'A review of these tasks is still waiting: call it off first, or wait for its answer');
  const now = ctx.now();
  const at = now.toISOString();
  const session = await reviewerSession(ctx, found.project, now);
  if (!session) throw new HttpError(409, `No session of ${found.project} was seen in ${REVIEWER_SESSION_DAYS} days: a review starts in the folder of one, on its PC`);
  const tasks = await projectTasks(ctx, found.project);
  const loops = (await ctx.store.listLoops(500)).filter((l) => fold(l.project) === fold(found.project));
  const findings = taskFindings(found.project, tasks, loops, now.getTime());
  // What came of the earlier reviews of the tasks: the reviewer starts from them, and may undo what didn't work.
  const earlier = earlierFromOutcomes((await withTaskOutcomes(ctx, found, tasks)).reviews, taskReplyOf(found));
  const review: TaskReview = {
    id: randomUUID().slice(0, 8),
    by: owner.login,
    askedAt: at,
    questions: [...findings.map((f) => f.question), ...TASK_REVIEW_QUESTIONS.filter((q) => input.questions.includes(q.id)).map((q) => q.text), ...(input.extra ? [maskSecrets(input.extra)] : [])],
    findings,
    metrics: taskReviewMetrics(tasks, now.getTime()),
    facts: maskSecrets(taskReviewFacts(found.project, tasks, loops, now.getTime(), { related: input.questions.includes('related') })),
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
  const project: TaskProject = { ...found, reviews: [review, ...found.reviews].slice(0, TASK_REVIEW_LIMITS.reviewsKept), updatedAt: at };
  await ctx.store.putTaskProject(project);
  const delivery = `A fresh session on ${session.machine} reviews the tasks from the project's folder, read-only. It starts within a minute, when that PC next checks in.`;
  return ok({ project, review, delivery }, 201);
};

/**
 * The reviews waiting for a PC's heartbeat to start a reviewer for; each is marked sent. One the PC
 * never started, or that started and never answered, has failed.
 */
export async function taskReviewOrdersFor(ctx: Ctx, machine: string, test: boolean): Promise<TaskReviewOrder[]> {
  const now = ctx.now();
  const at = now.toISOString();
  const orders: TaskReviewOrder[] = [];
  for (const p of await ctx.store.listTaskProjects()) {
    const review = p.reviews.find((r) => reviewOpen(r) && r.machine === machine);
    if (!review) continue;
    const launch = review.launch;
    if (launch.status === 'started') {
      if (now.getTime() - Date.parse(review.startedAt ?? launch.sentAt ?? review.askedAt) > REVIEW_ANSWER_WAIT_MS && !test) {
        await ctx.store.putTaskProject(withReview(p, { ...review, failed: `The reviewer on ${machine} started and gave no answer in ${REVIEW_ANSWER_WAIT_MS / 60_000} minutes` }, at));
      }
      continue;
    }
    if (launch.status !== null) continue;
    if (now.getTime() - Date.parse(review.askedAt) > REVIEW_LAUNCH_WAIT_MS) {
      if (!test) await ctx.store.putTaskProject(withReview(p, { ...review, failed: `${machine} didn't start a reviewer in ${REVIEW_LAUNCH_WAIT_MS / 60_000} minutes: its agentctl may need an update` }, at));
      continue;
    }
    // Sent and not answered within a couple of beats: send it again.
    if (launch.sentAt && now.getTime() - Date.parse(launch.sentAt) < 3 * 60_000) continue;
    orders.push({ project: p.project, review: review.id, agentId: review.agentId });
    if (!test) await ctx.store.putTaskProject(withReview(p, { ...review, launch: { ...launch, sentAt: at } }, at));
  }
  return orders;
}

/** Each heartbeat checks the task reviews: a failure here never fails the heartbeat. */
export async function taskReviewOrdersSafe(ctx: Ctx, machine: string, test: boolean): Promise<TaskReviewOrder[]> {
  try {
    return await taskReviewOrdersFor(ctx, machine, test);
  } catch {
    return [];
  }
}

/** POST /api/v1/tasks/review-launch, with a machine key: the PC started the reviewer, or couldn't. */
export const taskReviewLaunchAck: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateTaskReviewLaunch(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  if (!reviewOpen(review)) throw new HttpError(409, 'This review is not waiting for a reviewer to start');
  const at = ctx.now().toISOString();
  const launch = { ...review.launch, status: input.status, reason: input.reason ? maskSecrets(input.reason) : null };
  const next: TaskReview =
    input.status === 'started' ? { ...review, launch, startedAt: at } : { ...review, launch, failed: `The reviewer couldn't be started on ${input.machine}: ${launch.reason ?? 'no reason given'}` };
  await ctx.store.putTaskProject(withReview(found, next, at));
  return ok({ ok: true });
};

/** GET /api/v1/tasks/review-job?project=&review=, with a machine key: what the reviewer on the PC needs. */
export const taskReviewJob: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const params = query(req);
  const name = params.get('project')?.trim();
  if (!name) throw new HttpError(400, 'project and review are required');
  const found = await projectOf(ctx, name);
  const review = reviewOr404(found, params.get('review') ?? '');
  const body: TaskReviewJob = { review, prompt: taskReviewPrompt(found, review), ...(await reviewerRunsOn(ctx, params.get('machine'))) };
  return ok(body);
};

/** POST /api/v1/tasks/review-answer, with a machine key: the reviewer answers, or gave up. */
export const answerTaskReview: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateTaskReviewAnswer(readJson(req, REVIEW_MAX_BODY));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  const at = ctx.now().toISOString();
  const refs = (item: { refs?: string[] }) => (item.refs ? { refs: item.refs.map(maskSecrets) } : {});
  const mask = (item: LoopReviewItem): LoopReviewItem => ({ ...item, text: maskSecrets(item.text), ...refs(item) });
  const a = input.answer;
  let next: TaskReview = { ...review, startedAt: review.startedAt ?? at };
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
        suggestions: a.suggestions.map((s) => ({ ...s, text: maskSecrets(s.text), ...(s.why ? { why: maskSecrets(s.why) } : {}), ...(s.saves ? { saves: maskSecrets(s.saves) } : {}), ...refs(s) })),
        answers: a.answers.map((x) => ({ ...x, question: maskSecrets(x.question), answer: maskSecrets(x.answer), ...refs(x) })),
      },
    };
  } else if (input.failed) next = { ...next, failed: maskSecrets(input.failed) };
  await ctx.store.putTaskProject(withReview(found, next, at));
  const body: WriteResponse<TaskReview> = { ok: true, test: false, stored: next, warnings: result.warnings };
  return ok(body);
};

/** POST /api/v1/tasks/review-cancel {"project","review"}: the owner takes a review off (one still waiting, or an old one). */
export const cancelTaskReview: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { project?: unknown; review?: unknown };
  if (typeof raw?.project !== 'string' || !raw.project.trim() || typeof raw.review !== 'string') throw new HttpError(400, 'project and review are required');
  const found = await projectOf(ctx, raw.project);
  reviewOr404(found, raw.review);
  const project: TaskProject = { ...found, reviews: found.reviews.filter((r) => r.id !== raw.review), updatedAt: ctx.now().toISOString() };
  await ctx.store.putTaskProject(project);
  const body: TaskProjectResponse = { project };
  return ok(body);
};

/** POST /api/v1/tasks/review-suggestion {"project","review","index","action"}: ask the project's agent to do a suggestion (a comment), skip it, or take that back. */
export const actOnTaskReviewSuggestion: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const result = validateTaskReviewSuggestion(readJson(req, 4096));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const found = await projectOf(ctx, input.project);
  const review = reviewOr404(found, input.review);
  const suggestion = review.answer?.suggestions[input.index];
  if (!review.answer || !suggestion) throw new HttpError(404, 'No such suggestion on this review');
  const now = ctx.now();
  const at = now.toISOString();
  let project = found;
  let delivery = '';
  let changed: TaskReviewSuggestion;
  if (input.action === 'do' && suggestion.kind === 'relate' && (suggestion.tasks?.length ?? 0) >= 2) {
    // Linking needs no agent: it's done here, at once.
    if (suggestion.state === 'linked') throw new HttpError(409, 'These tasks are linked already');
    const [first, ...rest] = suggestion.tasks!;
    const linked = await relateTasks(ctx, found.project, first!, rest);
    delivery = `${linked.task.key} is related to ${(linked.task.related ?? []).join(', ') || 'no other task'}${linked.warnings.length ? ` (${linked.warnings.join('; ')})` : ''}`;
    changed = { ...suggestion, state: 'linked', stateAt: at };
  } else if (input.action === 'do') {
    if (suggestion.state === 'asked') throw new HttpError(409, 'The agent was already asked to do this one');
    const text =
      `From the review of the tasks of ${review.answeredAt?.slice(0, 10) ?? 'late'}, please do this:\n\n${suggestion.text}` +
      `${suggestion.tasks?.length ? `\nTasks: ${suggestion.tasks.join(', ')}` : ''}` +
      `${suggestion.why ? `\n\nWhy: ${suggestion.why}` : ''}${suggestion.saves ? `\nIt should gain: ${suggestion.saves}` : ''}` +
      `${suggestion.refs?.length ? `\nWhere: ${suggestion.refs.join(', ')}` : ''}` +
      `${suggestion.undoes ? `\nIt undoes suggestion ${suggestion.undoes} of an earlier review.` : ''}` +
      `\n\nCheck it against the code and the tasks first; if it turns out wrong or not worth it, say why instead. ${SUGGESTION_DONE_ASK}`;
    const posted = await postComment(ctx, found, owner.login, text.slice(0, TASK_REVIEW_LIMITS.commentLength), now, publicOrigin(req, ctx.env), review.id);
    project = posted.project;
    delivery = posted.delivery;
    changed = { ...suggestion, state: 'asked', stateAt: at, commentId: posted.comment.id };
  } else if (input.action === 'skip') changed = { ...suggestion, state: 'skipped', stateAt: at };
  else {
    changed = { ...suggestion };
    delete changed.state;
    delete changed.stateAt;
    delete changed.commentId;
  }
  const answer = { ...review.answer, suggestions: review.answer.suggestions.map((s, i) => (i === input.index ? changed : s)) };
  project = withReview(project, { ...review, answer }, at);
  await ctx.store.putTaskProject(project);
  return ok({ project: await withTaskOutcomes(ctx, project), delivery });
};


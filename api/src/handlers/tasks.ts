// Tasks: each project's backlog (shared/src/tasks.ts). Agents add and move tasks with a machine key
// (agentctl tasks); the owner does too from the Tasks tab. A task is found by its project and key,
// or by its source for an import run again, so sending one twice changes it instead of adding another.
// Starting a story that begins with a task's key ("O-008: ...") moves a New task to In progress.
// Comments: the owner's go into an agent's session as a message (the one on the task, else the one
// that last changed it, else one that last changed another of the project's tasks); one no session
// could take waits, and is handed over when a session starts a story with the task's key. Agents
// answer with agentctl tasks reply.
// Pictures: the owner attaches them (POST /tasks/media), as they paste them into a new task; they're
// kept in the feedback media store under the task's id, and agentctl tasks show saves them.

import { createHash, randomUUID } from 'node:crypto';
import {
  AUTO_TASK_PREFIX,
  COMMIT_SHA,
  LIMITS,
  TASK_LIMITS,
  doneDateUnknown,
  effectiveState,
  HOLD_NEEDS_REASON,
  feedbackIdsIn,
  taskFeedbackWhy,
  type TaskFeedback,
  isRunning,
  maskSecrets,
  normalizeTaskKey,
  openTaskComments,
  relatedOpenTasks,
  dependencyCircle,
  dependentsOf,
  dependsNote,
  effortJumped,
  openDependencies,
  tasksByKey,
  isTasksFile,
  similarTasks,
  relatedTasksNote,
  taskKeyNumber,
  taskKeyOf,
  taskWorkedAt,
  taskKeysIn,
  validateTask,
  validateTaskComment,
  validateTaskImport,
  validateTaskCommits,
  mergeTaskCommits,
  type TaskCommit,
  type TaskCommitsResponse,
  type Agent,
  type AgentTurn,
  type Task,
  type TaskOwnSession,
  type TaskStart,
  type TaskPriority,
  type TaskComment,
  type TaskCommentResponse,
  type TaskDetailResponse,
  type TaskImportDates,
  type TaskImportResponse,
  type TaskInput,
  type TaskMediaResponse,
  type TaskMoveResponse,
  type TaskStatus,
  readTaskRate,
  type TaskSummary,
  type TasksResponse,
  type TaskWriteResponse,
  type WorkResult,
  isOpenStatus,
  reopensIn,
  type TokenBreakdown,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { TAGS_NOTE, endLive, refsIn } from './live';
import { HttpError, fail, ok, publicOrigin, query, readJson, type Ctx, type Handler, type Req } from '../http';
import { dropMedia, receiveFile, serveMedia } from './feedback';
import { linkCitedNotes } from './feedbackTasks';
import { countTaskDone } from './loopAfter';
import { queueMessage, whyNoMessages } from './messages';
import { noteUnestimated } from './taskPoints';
import { withJev } from './jev';
import { movedTask } from './projectNames';

/** An import carries up to TASK_LIMITS.importTasks bodies. */
const IMPORT_BYTES = 8 * 1024 * 1024;

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** One task per project and key, whatever their case. */
export function taskId(project: string, key: string): string {
  return createHash('sha256').update(`${fold(project)}\n${fold(key)}`).digest('hex').slice(0, 32);
}

export function taskPage(origin: string, project: string, key: string): string {
  return `${origin}/tasks/task?${new URLSearchParams({ project, key })}`;
}

/** Who is changing a task: an agent (with its session), a machine key alone, or the owner. */
export interface Who {
  by: string;
  agentId: string | null;
  agentName: string | null;
  keyName: string | null;
}

/** The caller: the owner (signed in, from the site) or a machine key, with the session it names. */
export async function caller(req: Req, ctx: Ctx, agentId: string | undefined): Promise<{ who: Who; agent: Agent | null }> {
  if (!req.headers.get('x-agent-manager-key')) {
    requireOwnerWrite(req, ctx);
    return { who: { by: 'owner', agentId: null, agentName: null, keyName: null }, agent: null };
  }
  const key = await requireKey(req, ctx);
  const agent = agentId ? await ctx.store.getAgent(agentId) : null;
  if (agentId && !agent) throw new HttpError(404, `No agent with id ${agentId}: report it first (POST /api/v1/report), or leave agentId out`);
  return {
    who: { by: agent?.name ?? key.name, agentId: agent?.id ?? null, agentName: agent?.name ?? null, keyName: key.name },
    agent,
  };
}

const mask = (v: string | null | undefined) => (v ? maskSecrets(v) : (v ?? null));

/** The project's tasks, from the list (no bodies). */
export async function projectTasks(ctx: Ctx, project: string): Promise<TaskSummary[]> {
  return (await ctx.store.listTasks(TASK_LIMITS.listed)).filter((t) => fold(t.project) === fold(project));
}

/** A task file's name, without its folders. */
const fileName = (path: string) => fold(path.split(/[\\/]/).at(-1));

/** The next free T-<n> in a project. */
function nextKey(taken: Iterable<string>): string {
  let max = 0;
  for (const key of taken) if (key.startsWith(`${AUTO_TASK_PREFIX}-`)) max = Math.max(max, taskKeyNumber(key));
  return `${AUTO_TASK_PREFIX}-${max + 1}`;
}

/** The keys a request has taken so far, by project, so adding many tasks in one request reads each board once. */
export type TaskKeyBook = Map<string, Set<string>>;

/** The next free T-<n> in a project, taken: kept in the book, when there is one, for the next call. */
async function takeKey(ctx: Ctx, project: string, book?: TaskKeyBook): Promise<string> {
  let taken = book?.get(fold(project));
  if (!taken) {
    taken = new Set((await projectTasks(ctx, project)).map((t) => t.key));
    book?.set(fold(project), taken);
  }
  const key = nextKey(taken);
  taken.add(key);
  return key;
}

/** Tries at a free key when others add tasks at the same moment. */
const KEY_TRIES = 5;

/** Stores a new task under a key nobody has: when another took it a moment ago, the next free one. Never writes over a task. */
async function putNew(ctx: Ctx, task: Task): Promise<Task> {
  let next = task;
  for (let i = 0; i < KEY_TRIES; i++) {
    if (await ctx.store.addTask(next)) return next;
    const key = nextKey([next.key, ...(await projectTasks(ctx, task.project)).map((t) => t.key)]);
    next = { ...task, id: taskId(task.project, key), key };
  }
  throw new HttpError(409, 'Many tasks are being added at once: try again');
}

const isFinished = (status: TaskStatus) => status === 'done' || status === 'dropped';

/** Status changes set when it started and finished, and add a step to its history. */
function withStatus(task: Task, status: TaskStatus, who: Who, note: string | null, at: string): Task {
  if (task.status === status && task.history.length) return task;
  const history = [...task.history, { at, status, by: who.by, ...(note ? { note } : {}) }].slice(-TASK_LIMITS.historyKept);
  // A change made here has its own date: the task is no longer one imported done without one.
  const { importedDone: _dated, ownSession, ...rest } = task;
  const back = task.status === 'done' && isOpenStatus(status) ? (task.reopens ?? reopensIn(task.history)) + 1 : 0;
  return {
    ...rest,
    ...(back ? { reopens: back } : {}),
    // New again, or finished: it's no longer in a session of its own, so loops may take it.
    ...(ownSession && status !== 'new' && !isFinished(status) ? { ownSession } : {}),
    status,
    history,
    startedAt: status === 'doing' ? at : task.startedAt,
    doneAt: isFinished(status) ? at : null,
  };
}

/** A finished task's finish moved to `doneAt`, with the step of its history that finished it. */
function redate(task: Task, doneAt: string): Task {
  const old = task.doneAt;
  return { ...task, doneAt, history: task.history.map((s) => (s.at === old && s.status === task.status ? { ...s, at: doneAt } : s)) };
}

/**
 * An import's dates from the task's file (its git history, or the file's times), for what the
 * manager didn't see itself: an earlier added date replaces its own, and a task that came in already
 * Done or Dropped gets when it was finished. A task the manager saw finish keeps the manager's date.
 * One that came in finished with no date is marked importedDone, so metrics leave it out of what got
 * done when.
 */
function withImportDates(task: Task, existing: Task | null, dates: TaskImportDates, at: string): Task {
  const usable = (iso: string | undefined) => (iso && iso <= at ? iso : undefined);
  const created = usable(dates.createdAt);
  let out: Task = created && created < task.createdAt ? { ...task, createdAt: created } : task;
  if (!isFinished(out.status)) return out;
  const finished = usable(dates.doneAt);
  const arrivedFinished = !existing || (isFinished(existing.status) && doneDateUnknown(existing));
  if (!arrivedFinished) {
    if (!existing || isFinished(existing.status)) return out;
    // Finished by this import, and the file says when: closer than now, if after the manager last saw it open.
    if (finished && finished > existing.updatedAt) out = redate(out, finished);
    return { ...out, importedDone: false };
  }
  if (!finished) return { ...out, importedDone: true };
  if (finished < out.createdAt) out = { ...out, createdAt: finished };
  return { ...redate(out, finished), importedDone: false };
}

/** What a task becomes with `input` applied; fields left out keep what they were. */
export function applyInput(existing: Task | null, project: string, key: string, input: TaskInput, who: Who, at: string): Task {
  const title = input.title ? maskSecrets(input.title) : existing?.title;
  if (!title) throw new HttpError(400, `title is required for a new task (${key} isn't one of ${project}'s tasks yet)`);
  const body = input.body !== undefined ? mask(input.body) : (existing?.body ?? null);
  const note = input.note !== undefined ? mask(input.note) : (existing?.note ?? null);
  const base: Task = {
    id: existing?.id ?? taskId(project, key),
    project: existing?.project ?? project,
    key: existing?.key ?? key,
    title,
    body,
    bodyChars: body?.length ?? 0,
    status: existing?.status ?? input.status ?? 'new',
    type: input.type !== undefined ? input.type : (existing?.type ?? null),
    group: input.group !== undefined ? mask(input.group) : (existing?.group ?? null),
    source: input.source !== undefined ? input.source : (existing?.source ?? null),
    note,
    agentId: who.agentId,
    agentName: who.agentName,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
    startedAt: existing?.startedAt ?? null,
    doneAt: existing?.doneAt ?? null,
    ...(existing?.workedAt ? { workedAt: existing.workedAt } : {}),
    ...(existing?.ownSession ? { ownSession: existing.ownSession } : {}),
    history: existing?.history ?? [],
    keyName: existing ? existing.keyName : who.keyName,
    ...(existing?.comments ? { comments: existing.comments, commentCount: existing.commentCount, openComments: existing.openComments } : {}),
    ...(existing?.engines ? { engines: existing.engines } : {}),
    ...(existing?.reopens ? { reopens: existing.reopens } : {}),
    ...(existing?.ranAt ? { ranAt: existing.ranAt } : {}),
    ...((input.level !== undefined ? input.level : existing?.level) ? { level: (input.level ?? existing?.level)! } : {}),
    ...(existing?.jevLevel ? { jevLevel: existing.jevLevel } : {}),
    ...(existing?.rating ? { rating: existing.rating } : {}),
    ...(existing?.importedDone !== undefined ? { importedDone: existing.importedDone } : {}),
    ...(existing?.media?.length ? { media: existing.media, mediaCount: existing.media.length } : {}),
    ...workLinks(existing, input),
    ...(priorityOf(existing, input) ? { priority: priorityOf(existing, input) } : {}),
    ...pointsOf(existing, input),
    ...relatedOf(existing, key, input),
    ...dependsOf(existing, key, input),
  };
  return withStatus(base, input.status ?? base.status, who, input.note ? note : null, at);
}

/**
 * The loop and commit a task keeps: the input's, else what it had. A new commit without its link
 * drops the old link, which named another commit.
 */
function workLinks(existing: Task | null, input: Pick<TaskInput, 'loop' | 'commit' | 'commitUrl'>): Pick<Task, 'loop' | 'commit' | 'commitUrl'> {
  const loop = input.loop !== undefined ? mask(input.loop) : (existing?.loop ?? null);
  const commit = input.commit !== undefined ? input.commit : (existing?.commit ?? null);
  const commitUrl = input.commitUrl !== undefined ? input.commitUrl : commit === (existing?.commit ?? null) ? (existing?.commitUrl ?? null) : null;
  return { ...(loop ? { loop } : {}), ...(commit ? { commit } : {}), ...(commitUrl ? { commitUrl } : {}) };
}

/** The priority a task keeps: the input's (null is Normal), else what it had. Normal isn't stored. */
const priorityOf = (existing: Task | null, input: Pick<TaskInput, 'priority'>) => (input.priority !== undefined ? input.priority : (existing?.priority ?? null));

/** The points a task keeps: the input's (someone set them, so not a guess; null clears), else what it had. */
function pointsOf(existing: Task | null, input: Pick<TaskInput, 'points'>): Pick<Task, 'points' | 'pointsGuessed'> {
  if (input.points !== undefined) return input.points ? { points: input.points } : {};
  return existing?.points ? { points: existing.points, ...(existing.pointsGuessed ? { pointsGuessed: true } : {}) } : {};
}

/** The related tasks a task keeps: what it had, with the input's relate added and unrelate taken out. */
function relatedOf(existing: Task | null, key: string, input: Pick<TaskInput, 'relate' | 'unrelate'>): Pick<Task, 'related'> {
  const self = fold(key);
  const drop = new Set((input.unrelate ?? []).map(fold));
  const keys = [...(existing?.related ?? []), ...(input.relate ?? [])].filter((k) => fold(k) !== self && !drop.has(fold(k)));
  const related = [...new Map(keys.map((k) => [fold(k), normalizeTaskKey(k)])).values()].slice(0, TASK_LIMITS.related);
  return related.length ? { related } : {};
}

/** The tasks a task depends on: what it had, with the input's depend added and undepend taken out. */
function dependsOf(existing: Task | null, key: string, input: Pick<TaskInput, 'depend' | 'undepend'>): Pick<Task, 'dependsOn'> {
  const self = fold(key);
  const drop = new Set((input.undepend ?? []).map(fold));
  const keys = [...(existing?.dependsOn ?? []), ...(input.depend ?? [])].filter((k) => fold(k) !== self && !drop.has(fold(k)));
  const dependsOn = [...new Map(keys.map((k) => [fold(k), normalizeTaskKey(k)])).values()].slice(0, TASK_LIMITS.dependsOn);
  return dependsOn.length ? { dependsOn } : {};
}

/** Whether a change would alter anything people see (who and when aside). */
function sameTask(a: Task, b: Task): boolean {
  const fields: (keyof Task)[] = ['title', 'body', 'status', 'type', 'group', 'source', 'note', 'createdAt', 'doneAt', 'importedDone', 'loop', 'commit', 'commitUrl', 'priority', 'points', 'pointsGuessed', 'level'];
  return fields.every((f) => (a[f] ?? null) === (b[f] ?? null)) && (a.related ?? []).join() === (b.related ?? []).join() && (a.dependsOn ?? []).join() === (b.dependsOn ?? []).join();
}

/**
 * Keeps only the keys of `input.relate` that are tasks of the project, with a warning for each that
 * isn't, so a link never points nowhere. `known` are the project's tasks when the caller has them.
 */
async function knownRelations(ctx: Ctx, project: string, input: Pick<TaskInput, 'relate'>, warnings: string[], known?: readonly TaskSummary[]): Promise<void> {
  if (!input.relate?.length) return;
  const tasks = known ?? (await ctx.store.getTaskSummaries(input.relate.map((k) => taskId(project, k))));
  const have = new Set(tasks.map((t) => fold(t.key)));
  const missing = input.relate.filter((k) => !have.has(fold(k)));
  if (missing.length) warnings.push(`${missing.join(', ')} ${missing.length === 1 ? "isn't a task" : "aren't tasks"} of ${project}: not related`);
  input.relate = input.relate.filter((k) => have.has(fold(k)));
}

/**
 * Keeps only the keys of `input.depend` that `key` can depend on: tasks of the project (`board`),
 * and none that already waits for it. Gives why each other one was left out.
 */
function knownDependencies(project: string, key: string, input: Pick<TaskInput, 'depend' | 'undepend'>, board: readonly Pick<TaskSummary, 'key' | 'dependsOn'>[]): string[] {
  if (!input.depend?.length) return [];
  const have = new Set(board.map((t) => fold(t.key)));
  const why: string[] = [];
  input.depend = input.depend.filter((k) => {
    const circle = fold(k) === fold(key) ? [key, key] : have.has(fold(k)) ? dependencyCircle(key, k, board) : null;
    if (circle) why.push(circle.length > 2 ? `${key} can't depend on ${k}: that makes a circle (${circle.join(' → ')})` : `${key} can't depend on itself`);
    else if (!have.has(fold(k))) why.push(`${k} isn't a task of ${project}: ${key} doesn't depend on it`);
    return !circle && have.has(fold(k));
  });
  return why;
}

/**
 * The tasks of the project that depended on `key` now depend on `to`, or, when it's null, let go of
 * it. `board` is the project's tasks when the caller has them: it's kept up to date.
 */
async function moveDependents(ctx: Ctx, project: string, key: string, to: string | null, at: string, board?: readonly TaskSummary[]): Promise<void> {
  for (const t of dependentsOf(key, board ?? (await projectTasks(ctx, project)))) {
    const task = await ctx.store.getTask(t.id);
    if (!task) continue;
    const { dependsOn: _old, ...rest } = task;
    const next = dependsOf(task, task.key, { undepend: [key], ...(to ? { depend: [to] } : {}) });
    await ctx.store.putTask({ ...rest, ...next, updatedAt: at });
    t.dependsOn = next.dependsOn;
  }
}

/** These tasks (of one project) and the ones they depend on, for openDependencies and queuedTasks. */
export async function withDependencies(ctx: Ctx, project: string, tasks: readonly TaskSummary[]): Promise<TaskSummary[]> {
  const have = new Set(tasks.map((t) => fold(t.key)));
  const missing = [...new Set(tasks.flatMap((t) => t.dependsOn ?? []).filter((k) => !have.has(fold(k))))];
  return missing.length ? [...tasks, ...(await ctx.store.getTaskSummaries(missing.map((k) => taskId(project, k))))] : [...tasks];
}

/**
 * Keeps each link both ways: the tasks `task` is now related to get its key, and those it no longer
 * is (they were in `before`) lose it. Best effort: what goes wrong is a warning.
 */
async function mirrorRelations(ctx: Ctx, task: Task, before: readonly string[], at: string, warnings: string[]): Promise<void> {
  const now = new Set((task.related ?? []).map(fold));
  const was = new Set(before.map(fold));
  const changes = [...[...now].filter((k) => !was.has(k)).map((k) => ({ k, add: true })), ...[...was].filter((k) => !now.has(k)).map((k) => ({ k, add: false }))];
  for (const { k, add } of changes) {
    try {
      const other = await ctx.store.getTask(taskId(task.project, k));
      if (!other) continue;
      const next = relatedOf(other, other.key, add ? { relate: [task.key] } : { unrelate: [task.key] });
      if ((next.related ?? []).join() === (other.related ?? []).join()) continue;
      const { related: _old, ...rest } = other;
      await ctx.store.putTask({ ...rest, ...next, updatedAt: at });
    } catch (e) {
      warnings.push(`${task.key} was saved, but ${normalizeTaskKey(k)} wasn't ${add ? 'linked back to it' : 'unlinked from it'}: ${(e as Error).message}`);
    }
  }
}

/**
 * Links the playtest notes these tasks cite to them ("Filed as task"). A save never fails over
 * it: what goes wrong is a warning.
 */
async function linkNotes(ctx: Ctx, tasks: Task[], who: Who, at: string, warnings: string[]): Promise<void> {
  for (const task of tasks) {
    try {
      await linkCitedNotes(ctx, task, who.agentName ?? who.by, at);
    } catch (e) {
      warnings.push(`${task.key} was saved, but the notes it cites weren't linked to it: ${(e as Error).message}`);
    }
  }
}

/**
 * Adds a task for the owner from another tab (Request one now, or a playtest note, on the Releases
 * tab), with the next free key. A book shares the keys taken among the tasks one request adds.
 */
export async function addOwnerTask(ctx: Ctx, project: string, input: TaskInput, book?: TaskKeyBook): Promise<Task> {
  const who: Who = { by: 'owner', agentId: null, agentName: null, keyName: null };
  const key = await takeKey(ctx, project, book);
  const task = await putNew(ctx, applyInput(null, project, key, input, who, ctx.now().toISOString()));
  book?.get(fold(project))?.add(task.key);
  await noteUnestimated(ctx, task.project, [task]);
  return task;
}

/**
 * Relates a task of the project to others (both ways), as one with this key would by POST /tasks
 * {relate}: keys that are no tasks of the project are left out, with a warning.
 */
export async function relateTasks(ctx: Ctx, project: string, key: string, others: string[]): Promise<{ task: Task; warnings: string[] }> {
  const existing = await ctx.store.getTask(taskId(project, key));
  if (!existing) throw new HttpError(404, `${project} has no task ${normalizeTaskKey(key)}`);
  const warnings: string[] = [];
  const input: TaskInput = { relate: others.map(normalizeTaskKey) };
  await knownRelations(ctx, project, input, warnings);
  const at = ctx.now().toISOString();
  const next = relatedOf(existing, existing.key, input);
  if ((next.related ?? []).join() === (existing.related ?? []).join()) return { task: existing, warnings };
  const { related: _old, ...rest } = existing;
  const task: Task = { ...rest, ...next, updatedAt: at };
  await ctx.store.putTask(task);
  await mirrorRelations(ctx, task, existing.related ?? [], at, warnings);
  return { task, warnings };
}

/** Moves a New or Blocked task to In progress. Null when it's gone, in progress already, or finished. */
export async function startTask(ctx: Ctx, project: string, key: string, who: Who, note: string | null): Promise<Task | null> {
  const task = await ctx.store.getTask(taskId(project, key));
  if (!task || task.status === 'doing' || isFinished(task.status)) return null;
  const at = ctx.now().toISOString();
  const started: Task = { ...withStatus(task, 'doing', who, note, at), ...(note ? { note } : {}), agentId: who.agentId, agentName: who.agentName, updatedAt: at };
  await ctx.store.putTask(started);
  return started;
}

/** Puts an open task in a session of its own (Start task on its page): In progress, and off the loops' hands. */
export async function giveOwnSession(ctx: Ctx, task: Task, ownSession: TaskOwnSession, who: Who): Promise<Task> {
  const next: Task = {
    ...withStatus(task, 'doing', who, `Started in a session of its own on ${ownSession.machine}`, ownSession.at),
    ownSession,
    agentId: who.agentId,
    agentName: who.agentName,
    updatedAt: ownSession.at,
  };
  await ctx.store.putTask(next);
  return next;
}

/**
 * The session a task was to get couldn't be opened: it goes back to what it was, for the loops to
 * take. Left as it is once a session worked it, or it was moved since.
 */
export async function takeOwnSessionBack(ctx: Ctx, start: TaskStart, who: Who, at: string): Promise<void> {
  const task = await ctx.store.getTask(start.taskId);
  if (!task || task.ownSession?.start !== start.id) return;
  const { ownSession: _own, ...others } = task;
  // Started a second time: the session it had before still has it.
  const rest: Task = { ...others, ...(start.before.ownSession ? { ownSession: start.before.ownSession } : {}) };
  const back = task.status === 'doing' ? withStatus(rest, start.before.status, who, `Couldn't start a session on ${start.machine}`, at) : rest;
  await ctx.store.putTask({ ...back, updatedAt: at });
}

/** The note a task waits on the person's answer with: it goes back to work only while it still says this. */
export const answerWaitNote = (title: string) => `Waiting on your answer on the Feedback tab: "${title.length > 120 ? `${title.slice(0, 119)}…` : title}"`;

/**
 * Puts an open task on hold for the person's answer to a question about it (feedback ask --task):
 * Blocked, its note saying what it waits on, so its loop takes the next task meanwhile. Null when
 * it's gone or finished.
 */
export async function holdTaskForAnswer(ctx: Ctx, project: string, key: string, who: Who, title: string): Promise<Task | null> {
  const task = await ctx.store.getTask(taskId(project, key));
  if (!task || isFinished(task.status)) return null;
  const at = ctx.now().toISOString();
  const note = answerWaitNote(title);
  const held: Task = { ...withStatus(task, 'blocked', who, note, at), note, updatedAt: at };
  await ctx.store.putTask(held);
  return held;
}

/**
 * A task held for an answer (holdTaskForAnswer) goes back to work once the person answers,
 * dismisses or closes the question: In progress if it had been started, else New. Null when it no
 * longer waits on that answer (it was moved, or its note changed, since).
 */
export async function releaseTaskFromAnswer(ctx: Ctx, project: string, key: string, who: Who, title: string, note: string): Promise<Task | null> {
  const task = await ctx.store.getTask(taskId(project, key));
  if (!task || task.status !== 'blocked' || task.note !== answerWaitNote(title)) return null;
  const at = ctx.now().toISOString();
  const back: Task = { ...withStatus(task, task.startedAt ? 'doing' : 'new', who, note, at), note, updatedAt: at };
  await ctx.store.putTask(back);
  return back;
}

/**
 * Gives an open task a priority (the feedback it was filed from got one), leaving who worked on it
 * as it was. Null when it's gone, finished, or has that priority already.
 */
export async function setTaskPriority(ctx: Ctx, project: string, key: string, priority: TaskPriority): Promise<Task | null> {
  const task = await ctx.store.getTask(taskId(project, key));
  if (!task || isFinished(task.status) || (task.priority ?? 'normal') === priority) return null;
  const { priority: _old, ...rest } = task;
  const next: Task = { ...rest, ...(priority !== 'normal' ? { priority } : {}), updatedAt: ctx.now().toISOString() };
  await ctx.store.putTask(next);
  return next;
}

/**
 * Moves an open task to Done (a release went out for the request it was) or Dropped (the request was
 * cancelled), with a note. Null when it's gone or already finished.
 */
export async function finishTask(ctx: Ctx, project: string, key: string, who: Who, note: string, status: 'done' | 'dropped' = 'done'): Promise<Task | null> {
  const task = await ctx.store.getTask(taskId(project, key));
  if (!task || isFinished(task.status)) return null;
  const at = ctx.now().toISOString();
  const done: Task = { ...withStatus(task, status, who, note, at), note, agentId: who.agentId, agentName: who.agentName, updatedAt: at };
  await ctx.store.putTask(done);
  return done;
}

/** POST /api/v1/tasks: add a task, or change the one with this key. */
export const saveTask: Handler = async (req, ctx) => {
  const result = validateTask(readJson(req, LIMITS.reportBytes * 2));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const { who, agent } = await caller(req, ctx, input.agentId);
  const project = input.project ?? agent?.project ?? null;
  if (!project) return fail(400, 'project is required: the game or app the task belongs to (agentctl tasks takes --game)');
  if (input.level !== undefined && who.by !== 'owner') {
    delete input.level;
    result.warnings.push('level is the person\'s to pick, on the Tasks tab; it was left as it is');
  }

  const at = ctx.now().toISOString();
  let key = input.key;
  let existing: Task | null = null;
  if (key) existing = await ctx.store.getTask(taskId(project, key));
  else if (input.source) {
    const match = (await projectTasks(ctx, project)).find((t) => t.source === input.source);
    if (match) {
      existing = await ctx.store.getTask(match.id);
      key = match.key;
    }
  }
  if (existing && input.create) {
    return fail(409, `${project} already has ${existing.key} ("${existing.title}"): leave the key out to get the next free one, or change it without --new`);
  }
  // A new task: the board, for its key and for the open tasks that look like it.
  const board = existing ? null : await projectTasks(ctx, project);
  key ??= nextKey(board!.map((t) => t.key));
  // On hold needs its reason, given with the move.
  if (input.status === 'hold' && existing?.status !== 'hold' && !input.note?.trim()) return fail(400, HOLD_NEEDS_REASON);
  await knownRelations(ctx, project, input, result.warnings);
  if (input.depend?.length) {
    const refused = knownDependencies(project, existing?.key ?? key, input, board ?? (await projectTasks(ctx, project)));
    // The change is only this: say no rather than save nothing. With more in it, the rest is saved.
    if (refused.length && !input.depend.length && existing) return fail(409, refused.join('. '));
    result.warnings.push(...refused);
  }
  let task = applyInput(existing, project, key, input, who, at);
  if (task.status === 'doing' && (existing?.status !== 'doing' || input.depend?.length)) {
    const waitsOn = openDependencies(task, tasksByKey(await withDependencies(ctx, project, [task])));
    if (waitsOn.length) result.warnings.push(`${task.key} depends on ${waitsOn.map((t) => t.key).join(', ')}, not finished yet: do ${waitsOn.length === 1 ? 'that' : 'those'} first`);
  }
  if (who.by !== 'owner' && !existing?.pointsGuessed && effortJumped(existing?.points, task.points)) {
    result.warnings.push(
      `${task.key}'s effort went from ${existing!.points} to ${task.points}. Tell the person so, with about how many more hours of work that is, why, and a cheaper way if there is one`,
    );
  }
  if (!input.test && !(existing && sameTask(existing, task))) {
    if (existing) await ctx.store.putTask(task);
    else if (!input.key) task = await putNew(ctx, task);
    else if (!(await ctx.store.addTask(task))) return fail(409, `Someone added ${task.key} to ${project} at the same moment: leave the key out to get the next free one`);
    await mirrorRelations(ctx, task, existing?.related ?? [], at, result.warnings);
    if (existing?.body !== task.body) await linkNotes(ctx, [task], who, at, result.warnings);
    await noteUnestimated(ctx, task.project, [task]);
    // Finished by a helper after its loop's run: best effort, the task is saved whatever happens to the loop's count.
    if (agent && task.status === 'done' && existing?.status !== 'done') await countTaskDone(ctx, agent, task, at).catch(() => {});
  }
  const body: TaskWriteResponse = {
    ok: true,
    test: Boolean(input.test),
    stored: existing && sameTask(existing, task) ? existing : task,
    created: !existing,
    taskUrl: taskPage(publicOrigin(req, ctx.env), task.project, task.key),
    warnings: result.warnings,
  };
  if (board) {
    const similar = similarTasks(task.title, task.body, board, [task.key, ...(task.related ?? [])]);
    if (similar.length) body.similar = similar.map((t) => ({ key: t.key, title: t.title, status: t.status }));
  }
  return ok(body, existing ? 200 : 201);
};

/**
 * POST /api/v1/tasks/import: many tasks of one project, matched by their file (source), then by key.
 * A file's task whose key isn't the one the file gives (its number) moves to it, keeping everything
 * else; a task of another file that holds that key moves to a free one until its own file comes.
 * A file that only shares its number with a task added here is another task: it gets a free key, and
 * the task here keeps its own (it was once written over, title and description).
 */
export const importTasks: Handler = async (req, ctx) => {
  const result = validateTaskImport(readJson(req, IMPORT_BYTES));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const test = Boolean(input.test);
  const { who } = await caller(req, ctx, input.agentId);
  const at = ctx.now().toISOString();

  const known = await projectTasks(ctx, input.project);
  const project = known[0]?.project ?? input.project;
  const byKey = new Map(known.map((t) => [fold(t.key), t]));
  const bySource = new Map(known.filter((t) => t.source).map((t) => [t.source!, t]));
  // Keys the import names are taken too, so a task without one never gets a key a later one has.
  const taken = new Set([...known.map((t) => t.key), ...input.tasks.flatMap((t) => (t.key ? [t.key] : []))]);
  const response: TaskImportResponse = { ok: true, test, project, created: [], updated: [], unchanged: [], warnings: result.warnings, rekeyed: [] };
  const seen = new Set<string>();
  /** Tasks whose description is new or changed: the playtest notes they cite get linked. */
  const citing: Task[] = [];
  const saved: Task[] = [];
  /** Tasks whose relations changed: mirrored once all are saved, so a link to one added later in the import holds both ways. */
  const relating: { task: Task; before: string[] }[] = [];
  /** What tasks depend on: added once all are saved, so one can depend on another later in the import. */
  const depending: { key: string; depend: string[] }[] = [];

  /** The task under another key: the same task (history, comments) with the id that key gives. */
  const move = async (from: TaskSummary, key: string): Promise<Task | null> => {
    const full = await ctx.store.getTask(from.id);
    if (!full) return null;
    const moved: Task = { ...full, id: taskId(project, key), key, updatedAt: at };
    if (!test) {
      await ctx.store.putTask(moved);
      await ctx.store.deleteTask(full.id);
      // Its commits go with it (the old id's copy stays behind, unread).
      const commits = await ctx.store.getTaskCommits(full.id);
      if (commits) await ctx.store.putTaskCommits({ ...commits, id: moved.id, key, updatedAt: at });
    }
    byKey.delete(fold(full.key));
    byKey.set(fold(key), moved);
    if (moved.source) bySource.set(moved.source, moved);
    response.rekeyed!.push(`${full.key} → ${key}`);
    // Its related tasks, and those that depend on it, follow it to the new key.
    if (!test) await moveDependents(ctx, project, full.key, key, at, [...byKey.values()]);
    if (!test && moved.related?.length) {
      await mirrorRelations(ctx, { ...full, related: [] }, full.related ?? [], at, response.warnings);
      await mirrorRelations(ctx, moved, [], at, response.warnings);
    }
    return moved;
  };

  for (const item of input.tasks) {
    let summary = item.source ? bySource.get(item.source) : undefined;
    /** The key for a new task. */
    let free = item.key;
    const holds = !summary && item.key ? byKey.get(fold(item.key)) : undefined;
    if (holds && isTasksFile(holds, item)) summary = holds;
    else if (holds) {
      // The file may have come before under another key, and moved to another folder since.
      summary = known.find((t) => t.source && fileName(t.source) === fileName(item.source!) && byKey.get(fold(t.key))?.id === t.id);
      if (!summary) {
        const spare = nextKey(taken);
        taken.add(spare);
        if (holds.source) await move(holds, spare);
        else {
          free = spare;
          response.warnings.push(`${item.source} is ${spare}, not ${item.key}: ${item.key} is "${holds.title}", another task, added here`);
        }
      }
    }
    let existing = summary ? await ctx.store.getTask(summary.id) : null;
    if (existing && item.key && fold(existing.key) !== fold(item.key)) {
      const holder = byKey.get(fold(item.key));
      if (holder && !holder.source) {
        response.warnings.push(`${existing.key} (${item.source}) keeps its key: ${item.key} is "${holder.title}", a task added here, not from a file`);
      } else {
        if (holder) {
          const spare = nextKey(taken);
          taken.add(spare);
          await move(holder, spare);
        }
        existing = await move(existing, item.key);
      }
    }
    const key = existing?.key ?? free ?? nextKey(taken);
    if (seen.has(fold(key))) {
      response.warnings.push(`${key} was in the import twice: the first one was kept`);
      continue;
    }
    seen.add(fold(key));
    taken.add(key);
    // A finished task keeps the commit it has (one a report linked is the work itself); the import's
    // is the commit that moved its file, for a task the manager had no commit for.
    const { commit: _commit, commitUrl: _url, ...withoutCommit } = item;
    const { depend, ...fields } = existing?.commit && isFinished(existing.status) ? withoutCommit : item;
    if (depend?.length) depending.push({ key, depend });
    let task: Task;
    try {
      if (fields.relate?.length) {
        const relate = fields.relate.filter((k) => byKey.has(fold(k)) || seen.has(fold(k)) || input.tasks.some((t) => t.key && fold(t.key) === fold(k)));
        if (relate.length < fields.relate.length) response.warnings.push(`${key}: ${fields.relate.filter((k) => !relate.includes(k)).join(', ')} isn't a task of ${project}: not related`);
        fields.relate = relate;
      }
      task = withImportDates(applyInput(existing, project, key, fields, who, at), existing, item, at);
    } catch (e) {
      if (e instanceof HttpError) {
        response.warnings.push(`${key} was left out: ${e.message}`);
        continue;
      }
      throw e;
    }
    if (existing && sameTask(existing, task)) {
      response.unchanged.push(key);
      continue;
    }
    if (!test && existing) await ctx.store.putTask(task);
    else if (!test && !(await ctx.store.addTask(task))) {
      response.warnings.push(`${key} was left out: another task took that key at the same moment. Import again`);
      continue;
    }
    if (!test && (task.related ?? []).join() !== (existing?.related ?? []).join()) relating.push({ task, before: existing?.related ?? [] });
    if (!test && existing?.body !== task.body) citing.push(task);
    if (!test) saved.push(task);
    (existing ? response.updated : response.created).push(key);
  }
  for (const r of relating) await mirrorRelations(ctx, r.task, r.before, at, response.warnings);
  if (depending.length && !test) {
    const board = await projectTasks(ctx, project);
    for (const d of depending) {
      response.warnings.push(...knownDependencies(project, d.key, d, board));
      const task = await ctx.store.getTask(taskId(project, d.key));
      if (!task) continue;
      const next: Task = { ...task, ...dependsOf(task, task.key, d) };
      if (sameTask(task, next)) continue;
      await ctx.store.putTask({ ...next, updatedAt: at });
      // For the circles the next ones could close.
      const onBoard = board.find((t) => fold(t.key) === fold(d.key));
      if (onBoard) onBoard.dependsOn = next.dependsOn;
      const same = response.unchanged.indexOf(d.key);
      if (same >= 0) response.updated.push(...response.unchanged.splice(same, 1));
    }
  }
  await linkNotes(ctx, citing, who, at, response.warnings);
  await noteUnestimated(ctx, project, saved);
  if (!response.rekeyed!.length) delete response.rekeyed;
  return ok(response);
};

/** GET /api/v1/tasks[?project=...]: every task (or one project's), without bodies. */
export const listTasks: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const params = query(req);
  const project = params.get('project')?.trim();
  const status = params.get('status')?.trim();
  let tasks = await ctx.store.listTasks(TASK_LIMITS.listed + 1);
  const truncated = tasks.length > TASK_LIMITS.listed;
  tasks = tasks.slice(0, TASK_LIMITS.listed);
  if (project) tasks = tasks.filter((t) => fold(t.project) === fold(project));
  if (status) tasks = tasks.filter((t) => t.status === status);
  const body: TasksResponse = { tasks: await withJev(ctx, tasks), truncated };
  return ok(body);
};

/** GET /api/v1/tasks/item?id=... or ?project=...&key=...: one task, with its body, history and commits, and for the owner its feedback. */
export const taskItem: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const [task] = (await withJev(ctx, [await taskIn(ctx, query(req))])) as [Task];
  const commits = (await ctx.store.getTaskCommits(task.id))?.commits ?? [];
  // For the page only: agents read their own requests with `agentctl feedback`.
  const feedback = req.headers.get('x-agent-manager-key') ? [] : await feedbackOn(ctx, task);
  const body: TaskDetailResponse = { task, ...(commits.length ? { commits } : {}), ...(feedback.length ? { feedback } : {}) };
  return ok(body);
};

/** Requests read for a task's page, and requests its description cites that are looked up. */
const FEEDBACK_READ = 100;
const FEEDBACK_CITED = 40;

/** The feedback that has to do with a task, newest first. The page still opens when it can't be read. */
async function feedbackOn(ctx: Ctx, task: Task): Promise<TaskFeedback[]> {
  try {
    const found = new Map((await ctx.store.listFeedbackAbout(task.project, task.key, FEEDBACK_READ)).map((f) => [f.id, f]));
    const cited = feedbackIdsIn(task.body).filter((id) => !found.has(id)).slice(0, FEEDBACK_CITED);
    for (const f of await Promise.all(cited.map((id) => ctx.store.getFeedback(id)))) if (f) found.set(f.id, f);
    return [...found.values()]
      .flatMap((feedback) => {
        const why = taskFeedbackWhy(feedback, task);
        return why ? [{ feedback, why }] : [];
      })
      .sort((a, b) => b.feedback.createdAt.localeCompare(a.feedback.createdAt));
  } catch (e) {
    console.error(`Couldn't read the feedback on ${task.key}`, e);
    return [];
  }
}

/**
 * POST /api/v1/tasks/commits, with a machine key: commits a PC read from git, each with the tasks
 * its subject names. Each task of the project keeps every one (taskCommits.ts); sending one again
 * changes nothing. Keys that aren't tasks of the project are left out.
 */
export const addTaskCommits: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateTaskCommits(readJson(req, IMPORT_BYTES));
  if (!result.ok) return fail(400, result.error);
  const { project: named, commits } = result.value;
  const byKey = new Map<string, TaskCommit[]>();
  for (const { keys, ...commit } of commits) {
    const c: TaskCommit = { ...commit, subject: maskSecrets(commit.subject) };
    for (const key of keys) byKey.set(key, [...(byKey.get(key) ?? []), c]);
  }
  const tasks = await ctx.store.getTaskSummaries([...byKey.keys()].map((k) => taskId(named, k)));
  const found = new Map(tasks.map((t) => [fold(t.key), t]));
  const project = tasks[0]?.project ?? named;
  const response: TaskCommitsResponse = { ok: true, project, updated: [], unknown: [] };
  const at = ctx.now().toISOString();
  for (const [key, added] of byKey) {
    const task = found.get(fold(key));
    if (!task) {
      response.unknown.push(key);
      continue;
    }
    const had = await ctx.store.getTaskCommits(task.id);
    const merged = mergeTaskCommits(had?.commits ?? [], added);
    const same = had && merged.length === had.commits.length && merged.every((c, i) => JSON.stringify(c) === JSON.stringify(had.commits[i]));
    if (same) continue;
    await ctx.store.putTaskCommits({ id: task.id, project: task.project, key: task.key, commits: merged, updatedAt: at });
    response.updated.push(task.key);
  }
  return ok(response);
};

/** The task a query names, by id or by project and key; 400 or 404 when it doesn't. */
async function taskIn(ctx: Ctx, params: URLSearchParams): Promise<Task> {
  const id = params.get('id')?.trim();
  const project = params.get('project')?.trim();
  const key = params.get('key')?.trim();
  if (!id && !(project && key)) throw new HttpError(400, 'Give id, or project and key (O-008)');
  const task = (await ctx.store.getTask(id ?? taskId(project!, normalizeTaskKey(key!)))) ?? (id ? await movedTask(ctx, id) : null);
  if (!task) throw new HttpError(404, id ? `No task with id ${id}` : `${project} has no task ${normalizeTaskKey(key!)}`);
  return task;
}

/**
 * POST /api/v1/tasks/media?project=&key=&name=<file name> (or id=), as the owner: attaches a
 * picture or clip to a task. The body is the file itself, with its Content-Type.
 */
export const addTaskMedia: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const task = await taskIn(ctx, query(req));
  if ((task.media ?? []).length >= TASK_LIMITS.media) throw new HttpError(409, `A task holds at most ${TASK_LIMITS.media} pictures`);
  const stored = await receiveFile(req, ctx, task.id);
  // Read again: another picture may have gone on while this one uploaded.
  const latest = (await ctx.store.getTask(task.id)) ?? task;
  const media = [...(latest.media ?? []), stored];
  const next: Task = { ...latest, media, mediaCount: media.length, updatedAt: ctx.now().toISOString() };
  await ctx.store.putTask(next);
  const body: TaskMediaResponse = { task: next, stored };
  return ok(body, 201);
};

/** GET /api/v1/tasks/media?project=&key=&media=<id> (or id=): one of a task's pictures, for the owner or a machine key. */
export const taskMedia: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const params = query(req);
  const task = await taskIn(ctx, params);
  return serveMedia(req, ctx, task.id, task.media ?? [], params.get('media') ?? '');
};

/**
 * POST /api/v1/tasks/rate {"id","result"}, as the owner: how a finished task came out, 0 to 5,
 * "cant-tell", or null to take it back. updatedAt stays: rating a task is no work on it.
 */
export const rateTask: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const input = readTaskRate(readJson(req, 4096));
  if (!input.ok) return fail(400, input.error);
  const { id, result } = input.value;
  const task = await ctx.store.getTask(id);
  if (!task) return fail(404, `No task with id ${id}`);
  if (result !== null && task.status !== 'done') return fail(409, `${task.key} isn't done: only finished tasks are rated`);
  const { rating: _old, ...rest } = task;
  const next: Task = result === null ? rest : { ...rest, rating: { result: result === 'cant-tell' ? null : result, by: owner.login, at: ctx.now().toISOString() } };
  await ctx.store.putTask(next);
  return ok({ task: next });
};

/** POST /api/v1/tasks/delete, as the owner: removes a task for good, with its pictures. */
export const deleteTask: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const body = readJson(req, 4096) as { id?: unknown };
  if (typeof body?.id !== 'string' || !/^[0-9a-f]{32}$/.test(body.id)) return fail(400, 'id is required: the task to delete');
  const found = await ctx.store.getTask(body.id);
  await ctx.store.deleteTask(body.id);
  // The tasks it was related to let go of it.
  if (found?.related?.length) await mirrorRelations(ctx, { ...found, related: [] }, found.related, ctx.now().toISOString(), []);
  if (found) await moveDependents(ctx, found.project, found.key, null, ctx.now().toISOString());
  if (found?.media?.length) await dropMedia(ctx, found.id, found.media);
  return ok({ ok: true });
};

/**
 * POST /api/v1/tasks/move {id, project}, as the owner: puts a task that landed in the wrong project
 * into another one. It keeps its key when that project has none like it, else takes the next free
 * T-<n>. Its history, comments, commits and pictures go with it; its related tasks and
 * dependencies (keys of the old project) let go of it.
 */
export const moveTask: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const body = readJson(req, 4096) as { id?: unknown; project?: unknown };
  if (typeof body?.id !== 'string' || !/^[0-9a-f]{32}$/.test(body.id)) return fail(400, 'id is required: the task to move');
  const project = typeof body.project === 'string' ? body.project.trim() : '';
  if (!project || project.length > LIMITS.idLength) return fail(400, 'project is required: the project to move the task to');
  const found = await ctx.store.getTask(body.id);
  if (!found) return fail(404, `No task with id ${body.id}`);
  const warnings: string[] = [];
  if (fold(found.project) === fold(project)) {
    const same: TaskMoveResponse = { task: found, rekeyed: false, warnings };
    return ok(same);
  }

  const at = ctx.now().toISOString();
  const taken = (await projectTasks(ctx, project)).map((t) => t.key);
  const keyFree = !taken.some((k) => fold(k) === fold(found.key));
  const key = keyFree ? found.key : nextKey(taken);
  const step = { at, status: found.status, by: 'owner', note: `Moved from ${found.project}${keyFree ? '' : ` (was ${found.key})`}` };
  const { dependsOn, ...others } = found;
  const moved: Task = {
    ...others,
    id: taskId(project, key),
    project,
    key,
    related: [],
    history: [...found.history, step].slice(-TASK_LIMITS.historyKept),
    updatedAt: at,
  };
  // Its pictures are stored under its id: copied to the new one first, so a failed copy leaves the task where it was.
  if (found.media?.length) {
    const store = ctx.media;
    if (!store) throw new HttpError(503, "Pictures aren't set up on this Agent Manager Delux, so this task's can't move with it");
    for (const m of found.media) {
      const file = await store.get(`${found.id}/${m.id}`);
      if (file) await store.put(`${moved.id}/${m.id}`, file.bytes, m.contentType);
    }
  }
  await ctx.store.putTask(moved);
  const commits = await ctx.store.getTaskCommits(found.id);
  if (commits) await ctx.store.putTaskCommits({ ...commits, id: moved.id, key, updatedAt: at });
  await ctx.store.deleteTask(found.id);
  if (found.media?.length) await dropMedia(ctx, found.id, found.media);
  if (found.related?.length) {
    await mirrorRelations(ctx, { ...found, related: [] }, found.related, at, warnings);
    warnings.push(`It was related to ${found.related.join(', ')} in ${found.project}: those links are off now`);
  }
  await moveDependents(ctx, found.project, found.key, null, at);
  if (dependsOn?.length) warnings.push(`It depended on ${dependsOn.join(', ')} in ${found.project}: it no longer does`);
  const res: TaskMoveResponse = { task: moved, rekeyed: !keyFree, warnings };
  return ok(res);
};

/**
 * A session started a story that begins with a task's key: a New task of its project goes to In
 * progress, named for the session, and the person's comments that no session could take yet are
 * posted into it. Best effort: a report never fails over it.
 */
export async function startTaskForStory(ctx: Ctx, agent: Agent, at: string, origin: string, loopId?: string): Promise<string | null> {
  const key = taskKeyOf(agent.story);
  if (!key || !agent.project) return null;
  let note: string | null = null;
  try {
    let task = await ctx.store.getTask(taskId(agent.project, key));
    if (!task) return null;
    const waitsOn = openDependencies(task, tasksByKey(await withDependencies(ctx, agent.project, [task])));
    note = [dependsNote(task.key, waitsOn), await relatedNoteFor(ctx, agent.project, [task])].filter(Boolean).join('\n') || null;
    let changed = false;
    // One that waits for another task stays New: it can't be worked yet.
    if (task.status === 'new' && !waitsOn.length) {
      const who: Who = { by: agent.name, agentId: agent.id, agentName: agent.name, keyName: agent.keyName };
      // Started in a loop's run: the loop is on it.
      const loop = loopId ? (await ctx.store.getLoop(loopId))?.name : undefined;
      task = { ...withStatus(task, 'doing', who, null, at), agentId: agent.id, agentName: agent.name, updatedAt: at, workedAt: at, ...(loop ? { loop } : {}) };
      changed = true;
    } else if (task.status === 'doing' && (workedBefore(task, at) || (task.ownSession && (task.workedAt ?? '') < task.ownSession.at))) {
      // A session took it up again: it isn't stale.
      task = { ...task, workedAt: at };
      changed = true;
    }
    const waiting = openTaskComments(task.comments).filter((c) => !c.deliveredAt);
    if (waiting.length && !(await whyCantTake(ctx, agent, new Date(at)))) {
      const message = await queueMessage(ctx, agent, commentMessage(task, waiting, origin), waiting[0]!.from, `Comments on the task ${task.key} handed over`, null, null, 'comment');
      const ids = new Set(waiting.map((c) => c.id));
      task = withComments(task, (task.comments ?? []).map((c) => (ids.has(c.id) ? { ...c, sentTo: agent.id, sentToName: agent.name, deliveredAt: at, messageId: message.id } : c)));
      changed = true;
    }
    if (changed) await ctx.store.putTask(task);
  } catch {
    // The task stays where it was; the agent can move it with agentctl tasks start.
  }
  return note;
}

/**
 * The note on the open tasks related to these (relatedTasksNote), followed link by link; null when
 * they have none. Reads the project's board only when one of them has a relation.
 */
export async function relatedNoteFor(ctx: Ctx, project: string, tasks: readonly Pick<TaskSummary, 'key' | 'related'>[]): Promise<string | null> {
  if (!tasks.some((t) => t.related?.length)) return null;
  const board = await projectTasks(ctx, project);
  const keys = tasks.map((t) => t.key);
  // One in a session of its own is being done there, and one that waits for a task outside this pass
  // can't be done in it: not to be taken along.
  const byKey = tasksByKey(board);
  const found = relatedOpenTasks(keys, board).filter((t) => !t.ownSession);
  const pass = new Set([...keys, ...found.map((t) => t.key)]);
  return relatedTasksNote(keys, found.filter((t) => openDependencies(t, byKey).every((d) => pass.has(d.key))));
}

/** Kept at most this often: a task's workedAt moves on once it's older. */
const WORKED_EVERY_MS = 30 * 60_000;

/** The task was last worked (taskWorkedAt) before `at`, by more than WORKED_EVERY_MS. */
function workedBefore(task: Task, at: string): boolean {
  const last = taskWorkedAt(task);
  return !last || Date.parse(at) - Date.parse(last) > WORKED_EVERY_MS;
}

/**
 * A loop's run started with its session on this task (its story's key): a task in progress was
 * worked now, so it isn't stale (QUEUE_WORKED_HOURS). Best effort: a run never fails over it.
 */
export async function markTaskWorked(ctx: Ctx, project: string, key: string, at: string): Promise<void> {
  try {
    const task = await ctx.store.getTask(taskId(project, key));
    if (task && task.status === 'doing' && workedBefore(task, at)) await ctx.store.putTask({ ...task, workedAt: at });
  } catch {
    // It stays as it was.
  }
}

/**
 * Finished work was reported (agentctl done) with a commit: the tasks its subject names ("T-1763:
 * ...", "Task 1763: ...", "tasks 1690 and 1688 done"), else the one the session's story starts with,
 * get the commit and its link, and the loop when the work was a loop's run. Best effort: a report
 * never fails over it.
 */
export async function linkTaskToWork(ctx: Ctx, agent: Agent, result: WorkResult, loop: string | null, at: string): Promise<void> {
  if (!agent.project || !result.commit || !COMMIT_SHA.test(result.commit)) return;
  const named = taskKeysIn(result.title);
  const story = taskKeyOf(agent.story);
  const keys = named.length ? named : story ? [story] : [];
  for (const key of keys) {
    try {
      const task = await ctx.store.getTask(taskId(agent.project, key));
      if (!task) continue;
      const { loop: _loop, commit: _commit, commitUrl: _url, ...rest } = task;
      const links = workLinks(task, { commit: result.commit.toLowerCase(), ...(result.commitUrl ? { commitUrl: result.commitUrl } : {}), ...(loop ? { loop } : {}) });
      const next: Task = { ...rest, ...links };
      if (!sameTask(task, next)) await ctx.store.putTask({ ...next, updatedAt: at, ...(task.status === 'doing' ? { workedAt: at } : {}) });
      else if (task.status === 'doing' && workedBefore(task, at)) await ctx.store.putTask({ ...task, workedAt: at });
    } catch {
      // The task keeps what it had.
    }
  }
}

/** The models and efforts kept on a task, at most: more than a few is only ever a long-lived one. */
const ENGINES_KEPT = 12;

/**
 * A request ended: the tasks it named (else the one its session's story starts with) keep the models
 * and efforts it ran at. A task done before the request began wasn't its work. Who changed the task
 * and when stay as they were. Best effort: a report never fails over it.
 */
export async function recordTaskEngines(ctx: Ctx, project: string | null, story: string | null, turn: AgentTurn): Promise<void> {
  if (!project || !turn.engines?.length) return;
  const own = taskKeyOf(story);
  for (const key of turn.taskKeys ?? (own ? [own] : [])) {
    try {
      const task = await ctx.store.getTask(taskId(project, key));
      if (!task || (isFinished(task.status) && task.doneAt && task.doneAt < turn.startedAt)) continue;
      const had = task.engines ?? [];
      const added = turn.engines.filter((e) => !had.some((x) => x.model === e.model && x.effort === e.effort));
      if (added.length) await ctx.store.putTask({ ...task, engines: [...had, ...added].slice(-ENGINES_KEPT) });
    } catch {
      // The task keeps what it had.
    }
  }
}

/** Kinds of sub-agent run kept on a task, at most. */
const RAN_AT_KEPT = 12;

/**
 * A sub-agent stopped: the task its session was on keeps the type, model and effort it ran at, so
 * the suggested levels can be checked against what happened. Best effort.
 */
export async function recordTaskSubAgent(ctx: Ctx, sub: Pick<Agent, 'name' | 'project' | 'parentId'>, breakdown: readonly Pick<TokenBreakdown, 'model' | 'effort'>[]): Promise<void> {
  const session = sub.parentId ? await ctx.store.getAgent(sub.parentId) : null;
  const key = taskKeyOf(session?.story ?? null);
  if (!key || !session?.project) return;
  const task = await ctx.store.getTask(taskId(session.project, key));
  if (!task || isFinished(task.status)) return;
  const had = task.ranAt ?? [];
  const added = breakdown.map((b) => ({ agent: sub.name, model: b.model, effort: b.effort })).filter((e) => !had.some((x) => x.agent === e.agent && x.model === e.model && x.effort === e.effort));
  if (added.length) await ctx.store.putTask({ ...task, ranAt: [...had, ...added].slice(-RAN_AT_KEPT) });
}

// ---- Comments ----

/** A task with these comments: the latest kept, and the counts lists show. */
function withComments(task: Task, comments: TaskComment[]): Task {
  const kept = comments.slice(-TASK_LIMITS.commentsKept);
  return { ...task, comments: kept, commentCount: kept.length, openComments: openTaskComments(kept).length };
}

/** Why the session can't take a comment now (it isn't running, or its PC doesn't take messages), or null. */
export async function whyCantTake(ctx: Ctx, agent: Agent, now: Date): Promise<string | null> {
  if (agent.hiddenAt) return 'it is hidden';
  const refused = whyNoMessages(agent, now);
  if (refused) return refused;
  const pc = (await ctx.store.listMachines()).find((m) => m.machine === agent.machine && m.kind === agent.kind);
  if (!pc?.agentctl.messages) return `${agent.machine} doesn't take messages from Agent Manager Delux (agentctl install --allow-messages turns them on)`;
  return null;
}

/** The message that posts the person's comments into a session. */
function commentMessage(task: Task, comments: TaskComment[], origin: string): string {
  const who = [...new Set(comments.map((c) => c.from))].join(' and ');
  // Named as agentctl tasks show saves them.
  const withPictures = (c: TaskComment) => {
    const names = (c.media ?? []).flatMap((id) => (task.media ?? []).filter((m) => m.id === id).map((m) => `${m.id.slice(0, 8)}-${m.name ?? 'picture'}`));
    if (!names.length) return c.text;
    return `${c.text}${c.text ? ' ' : ''}[attached: ${names.join(', ')}; save and look at ${names.length === 1 ? 'it' : 'them'} with agentctl tasks show ${task.key} --game "${task.project}"]`;
  };
  const texts = comments.length > 1 ? comments.map((c) => `- ${withPictures(c)}`).join('\n') : withPictures(comments[0]!);
  const game = ` --game "${task.project}"`;
  return [
    `${comments.length > 1 ? 'Comments' : 'A comment'} from ${who} on the task ${task.key} "${task.title}" in ${task.project}`,
    ` (Agent Manager Delux, Tasks tab: ${taskPage(origin, task.project, task.key)}):\n\n${texts}\n\n`,
    `Act on it if it asks for something: do the work, or change the task (agentctl tasks edit|start|done|block ${task.key}${game}). `,
    `Then answer it, even if only to say what you did or will do: agentctl tasks reply ${task.key} "<your answer>"${game}\n${TAGS_NOTE}`,
  ].join('');
}

/** Running sessions, in the order they should answer the person's comment on a task. */
async function commentCandidates(ctx: Ctx, task: Task, now: Date): Promise<Agent[]> {
  const running = (a: Agent | null): a is Agent =>
    Boolean(a && a.kind === 'claude-code' && !a.parentId && !a.hiddenAt && isRunning(effectiveState(a, now.getTime())));
  const found: Agent[] = [];
  const add = (a: Agent | null) => {
    if (running(a) && !found.some((f) => f.id === a.id)) found.push(a);
  };
  // A session on the task now (its story starts with the key), working ones first.
  const recent = await ctx.store.listAgentsSeenSince(new Date(now.getTime() - 24 * 3_600_000).toISOString());
  recent
    .filter((a) => fold(a.project) === fold(task.project) && taskKeyOf(a.story) === task.key)
    .sort((a, b) => Number(b.state === 'working') - Number(a.state === 'working') || b.lastSeen.localeCompare(a.lastSeen))
    .forEach(add);
  // The agent that last changed it, then those that last changed the project's other tasks.
  if (task.agentId) add(await ctx.store.getAgent(task.agentId));
  const others = [...new Set((await projectTasks(ctx, task.project)).flatMap((t) => (t.agentId ? [t.agentId] : [])))].slice(0, 10);
  for (const id of others) add(await ctx.store.getAgent(id));
  return found;
}

/** POST /api/v1/tasks/comment: the owner's comment goes to an agent; an agent's answers the person's open ones. */
export const commentOnTask: Handler = async (req, ctx) => {
  const result = validateTaskComment(readJson(req, 64 * 1024));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const owner = req.headers.get('x-agent-manager-key') ? null : requireOwnerWrite(req, ctx);
  const from = owner ? null : await caller(req, ctx, input.agentId);
  const project = input.project ?? from?.agent?.project ?? null;
  if (!input.id && !project) return fail(400, 'project is required with key: the game or app the task belongs to (agentctl tasks takes --game)');
  const task = await ctx.store.getTask(input.id ?? taskId(project!, input.key!));
  if (!task) return fail(404, input.id ? `No task with id ${input.id}` : `${project} has no task ${input.key}`);

  const now = ctx.now();
  const at = now.toISOString();
  const comments = task.comments ?? [];
  if (input.media?.some((id) => !(task.media ?? []).some((m) => m.id === id))) return fail(400, `${task.key} has no such picture: attach it to the task first`);
  const base = { ...(input.media ? { media: input.media } : {}), id: randomUUID().slice(0, 8), text: maskSecrets(input.text), at, sentTo: null, sentToName: null, deliveredAt: null, answeredAt: null, answeredBy: null };
  let comment: TaskComment;
  let next: Task;
  let delivery: string;
  /** The messages an agent's comment answers. */
  let answers: (string | undefined)[] = [];

  if (owner) {
    comment = { ...base, from: owner.login, byAgent: false, agentId: null };
    let to: Agent | null = null;
    let why: string | null = null;
    if (input.to) {
      to = await ctx.store.getAgent(input.to);
      if (!to) return fail(404, `No session with id ${input.to}`);
      const refused = await whyCantTake(ctx, to, now);
      if (refused) return fail(409, `${to.name} can't take it now: ${refused}`);
    } else {
      for (const a of await commentCandidates(ctx, task, now)) {
        const refused = await whyCantTake(ctx, a, now);
        if (!refused) {
          to = a;
          break;
        }
        why ??= `${a.name}: ${refused}`;
      }
    }
    if (to) {
      const message = await queueMessage(ctx, to, commentMessage(task, [comment], publicOrigin(req, ctx.env)), owner.login, `Comment on the task ${task.key} by ${owner.login}`, null, null, 'comment');
      comment = { ...comment, sentTo: to.id, sentToName: to.name, deliveredAt: at, messageId: message.id };
      delivery = `Sent to ${to.name} on ${to.machine}`;
    } else {
      delivery = `Waits for an agent (${why ?? `no session of ${task.project} is running`}). The next session that starts a story with ${task.key} gets it.`;
    }
    next = withComments({ ...task, updatedAt: at }, [...comments, comment]);
  } else {
    const who = from!.who;
    const refs = await refsIn(ctx, task.project, base.text);
    comment = { ...base, from: who.by, byAgent: true, agentId: who.agentId, ...(refs.length ? { refs } : {}) };
    answers = openTaskComments(comments).map((c) => c.messageId);
    const open = new Set(openTaskComments(comments).map((c) => c.id));
    const answered = comments.map((c) => (open.has(c.id) ? { ...c, answeredAt: at, answeredBy: who.by, deliveredAt: c.deliveredAt ?? at } : c));
    next = withComments({ ...task, updatedAt: at }, [...answered, comment]);
    delivery = open.size ? `Answered the person's ${open.size === 1 ? 'comment' : `${open.size} comments`}` : 'Added to the task';
  }
  await ctx.store.putTask(next);
  await endLive(ctx, answers);
  const body: TaskCommentResponse = { task: next, comment, delivery };
  return ok(body, 201);
};

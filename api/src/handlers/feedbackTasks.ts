// Feedback filed as tasks. A playtest note (and a comment on an artifact, the same thing here) gets its task on the project's Tasks tab the moment it's
// sent (made: true), so it never waits without one: the note shows the task's badge on the Releases
// and Feedback tabs right away, and the agent is told to work the note as that task. The note's steps
// move it along (implementing starts it, closed finishes it). Other ways a note gets a task:
// - a task that cites a note's id in its description links it when the task is saved (agentctl
//   tasks add, the Tasks tab, an import of task files: TwistedVanworld's cite "(Feedback <id>)");
// - an agent says it: `agentctl feedback status <id> filed --task <key>` (any answered request);
// - POST /api/v1/feedback/link-tasks catches up the tasks saved before this existed, and gives a
//   task to every note still being worked on that has none.
// A note still being worked on (sent, viewed, planning, implementing) moves to "filed" when the
// agent files it as a task; a closed or followed-up one keeps its status and shows its task too. A
// task made before the note was there already (the note asked for what it covers): the link says
// so, and the note reads "Task already exists" instead of "Filed as task". A task the agent files
// the note as replaces the made one while nobody has worked on that: it's dropped.
//
// A request the person gave a priority passes it on: a note's task is made with it, a task linked
// later gets it, and changing it changes the open tasks it was filed as (carryPriority).

import {
  FEEDBACK_DONE_STATUSES,
  feedbackIdsIn,
  isOwnerNote,
  madeTaskOf,
  type Feedback,
  type FeedbackLinkTasksResponse,
  type FeedbackStatus,
  type FeedbackStep,
  type FeedbackTaskLink,
  type Task,
  type TaskInput,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerWrite } from '../auth';
import { ok, type Ctx, type Handler } from '../http';
import { addOwnerTask, finishTask, setTaskPriority, startTask, taskId, type TaskKeyBook, type Who } from './tasks';

/** A request links at most this many tasks, the first ones (a design note can become many tasks). */
export const LINKS_KEPT = 40;
/** A task's description links at most this many notes (it cites them by id). */
const CITED_PER_TASK = 40;

const fold = (v: string) => v.trim().toLowerCase();
const taskKey = (project: string, key: string) => `${fold(project)}\n${fold(key)}`;
const sameTask = (a: Pick<FeedbackTaskLink, 'project' | 'key'>, b: Pick<FeedbackTaskLink, 'project' | 'key'>) => taskKey(a.project, a.key) === taskKey(b.project, b.key);

/** The statuses a note is being worked in: it should have a task. */
const WORKING: readonly FeedbackStatus[] = ['sent', 'viewed', 'planning', 'implementing'];

/** The last line of a made task's description: how a catch-up knows one whose note lost its link. */
const MADE_LINE = '- Made by Agent Manager Delux when the note was sent, so the note never waits without a task.';

/** The manager, when it changes a task on its own. */
const MANAGER: Who = { by: 'Agent Manager Delux', agentId: null, agentName: null, keyName: null };

/** True: the task was on the board before the request was made. */
export function taskWasThere(f: Pick<Feedback, 'createdAt'>, task: Pick<Task, 'createdAt'>): boolean {
  const made = Date.parse(task.createdAt);
  const asked = Date.parse(f.createdAt);
  return Number.isFinite(made) && Number.isFinite(asked) && made < asked;
}

/** The task a request was filed as, linked; null when nothing changes (it's linked already, or nobody answered yet). */
export function fileAsTask(f: Feedback, task: Pick<Task, 'project' | 'key' | 'title' | 'createdAt'>, by: string, at: string, note?: string | null): Feedback | null {
  // An unanswered request has nothing to file yet.
  if (f.status === 'open') return null;
  const links = f.tasks ?? [];
  if (links.some((l) => sameTask(l, task))) return null;
  // A task made for it that gave way to another stays off (it still cites the note's id).
  if (f.replacedTasks?.some((l) => sameTask(l, task))) return null;
  // Full: the first ones stay, so linking again never trades one for another. The made one doesn't
  // count: it may give way to these.
  if (links.filter((l) => !l.made).length >= LINKS_KEPT) return null;
  const existing = taskWasThere(f, task);
  const linked: Feedback = { ...f, tasks: [...links, { project: task.project, key: task.key, title: task.title, at, existing }] };
  // Closed, followed up or filed already: it keeps its status, and shows this task too.
  if (FEEDBACK_DONE_STATUSES.includes(f.status)) return linked;
  const step: FeedbackStep = { status: 'filed', at, by, note: `${task.key}${existing ? ' (a task already)' : ''}: ${note?.trim() || task.title}` };
  return { ...linked, status: 'filed', updatedAt: at, history: [...f.history, step] };
}

/** The task made for a sent playtest note: what it asked, citing its id, for the loop the note went to. */
export function noteTaskInput(f: Feedback): TaskInput {
  const text = (f.response?.note ?? '').trim() || f.title;
  const first = text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? text;
  const named = f.artifact ? `${f.artifact.title}: ${first}` : first;
  const title = named.length > 150 ? `${named.slice(0, 149)}…` : named;
  const quoted = text.length > 8000 ? `${text.slice(0, 7999)}…` : text;
  const files = f.answerMedia?.length ?? 0;
  const body = [
    '## Asked',
    '',
    `${f.body ?? 'A playtest note.'} (Feedback ${f.id})`,
    '',
    quoted.replace(/^/gm, '> '),
    ...(files ? ['', `It has ${files === 1 ? 'a picture or clip' : `${files} pictures or clips`}: agentctl feedback ${f.id} --save <folder>.`] : []),
    '',
    '## Done looks like',
    '',
    `${f.artifact ? `What the comment asks for, in the artifact: read ${f.artifact.url} as it is now, and publish the change as a new version of it, so its link stays the same. Don't make a new artifact.` : 'What the note asks for, in the game.'} Then close the note, which moves this task to Done: agentctl feedback status ${f.id} closed --note "<what you did, in their words>".`,
    '',
    '## Notes',
    '',
    MADE_LINE,
  ].join('\n');
  return {
    title,
    body,
    status: f.status === 'implementing' ? 'doing' : 'new',
    group: f.artifact ? `Artifact: ${f.artifact.title}`.slice(0, 120) : f.group ? `Playtest ${f.group}` : null,
    loop: f.loop?.name ?? null,
    ...(f.priority ? { priority: f.priority === 'normal' ? null : f.priority } : {}),
  };
}

/**
 * The request's priority, given to the open tasks it was filed as (all of them, or just `only`).
 * Gives the keys of the tasks whose priority changed. Nothing when it has none.
 */
export async function carryPriority(ctx: Ctx, f: Feedback, only?: readonly Pick<FeedbackTaskLink, 'project' | 'key'>[]): Promise<string[]> {
  if (!f.priority) return [];
  const changed: string[] = [];
  for (const link of only ?? f.tasks ?? []) {
    if (await setTaskPriority(ctx, link.project, link.key, f.priority)) changed.push(link.key);
  }
  return changed;
}

/**
 * A sent playtest note with its task made and linked (made: true), so it shows the task's badge from
 * the start. Unchanged when it isn't a note being worked on, has a task already, or has no project.
 * Gives it as stored next; the caller stores it.
 */
export async function giveNoteTask(ctx: Ctx, f: Feedback, at: string, book?: TaskKeyBook): Promise<Feedback> {
  if (!isOwnerNote(f) || !f.project || f.tasks?.length || !WORKING.includes(f.status)) return f;
  const task = await addOwnerTask(ctx, f.project, noteTaskInput(f), book);
  return { ...f, tasks: [{ project: task.project, key: task.key, title: task.title, at, existing: false, made: true }] };
}

/**
 * The note's made task gives way to the task the agent filed it as, while nobody has worked on it
 * (no agent saved it, no commit, not done): it's dropped and comes off the note, kept as replaced so
 * it's never linked again. A made task someone worked on stays beside the new one.
 */
export async function giveWay(ctx: Ctx, f: Feedback): Promise<Feedback> {
  const made = madeTaskOf(f);
  const filed = (f.tasks ?? []).filter((t) => !t.made);
  if (!made || filed.length === 0) return f;
  const task = await ctx.store.getTask(taskId(made.project, made.key));
  if (task && (task.agentId || task.commit || task.status === 'done')) return f;
  if (task) await finishTask(ctx, made.project, made.key, MANAGER, `The note was filed as ${filed.map((t) => t.key).join(', ')} instead`, 'dropped');
  return { ...f, tasks: filed, replacedTasks: [...(f.replacedTasks ?? []), made] };
}

/**
 * The note's made task follows its step: implementing starts it, closed finishes it. The agent that
 * has the note is named on the task's step, but not as one that worked on it (see giveWay).
 */
export async function followNote(ctx: Ctx, f: Feedback, note: string | null): Promise<void> {
  const made = madeTaskOf(f);
  if (!made) return;
  const who: Who = { ...MANAGER, by: f.agentName, agentName: f.agentName };
  if (f.status === 'implementing') await startTask(ctx, made.project, made.key, who, note ? `Implementing: ${note}` : null);
  else if (f.status === 'closed') await finishTask(ctx, made.project, made.key, who, note || 'The note was closed');
}

/** Drops a deleted note's made task, unless it's done. Gives its key when it dropped one. */
export async function dropNoteTask(ctx: Ctx, f: Feedback, why: string): Promise<string | null> {
  const made = madeTaskOf(f);
  if (!made) return null;
  return (await finishTask(ctx, made.project, made.key, MANAGER, why, 'dropped')) ? made.key : null;
}

/**
 * A task that cites a note, linked to it: as its made task when the manager made it for the note and
 * the note lost the link (a catch-up cut short before it stored the note), else as fileAsTask does.
 * A made task of a note that has another made task isn't linked. Null when nothing changes.
 */
function linkCited(f: Feedback, task: Pick<Task, 'project' | 'key' | 'title' | 'body' | 'createdAt'>, by: string, at: string): Feedback | null {
  if (!task.body?.includes(MADE_LINE)) return fileAsTask(f, task, by, at);
  if (madeTaskOf(f) || f.tasks?.some((l) => sameTask(l, task)) || f.replacedTasks?.some((l) => sameTask(l, task))) return null;
  if (f.tasks?.length || !WORKING.includes(f.status)) return fileAsTask(f, task, by, at);
  return { ...f, tasks: [{ project: task.project, key: task.key, title: task.title, at, existing: false, made: true }] };
}

/** Links the playtest notes a saved task cites. Returns how many it linked. */
export async function linkCitedNotes(ctx: Ctx, task: Pick<Task, 'project' | 'key' | 'title' | 'body' | 'createdAt'>, by: string, at: string): Promise<number> {
  let linked = 0;
  for (const id of feedbackIdsIn(task.body).slice(0, CITED_PER_TASK)) {
    const found = await ctx.store.getFeedback(id);
    // Only notes: a task citing an agent's own question (a before/after check) wasn't filed from it.
    if (!found || !isOwnerNote(found)) continue;
    const next = linkCited(found, task, by, at);
    if (!next) continue;
    await ctx.store.putFeedback(await giveWay(ctx, next));
    await carryPriority(ctx, next, [task]);
    linked++;
  }
  return linked;
}

/**
 * POST /api/v1/feedback/link-tasks, as the owner or with a machine key: links every playtest note
 * to the tasks that cite it, for tasks saved before notes were linked, checks the links made before
 * "Task already exists" was kept for whether their task was there first, and gives a task to each
 * note still being worked on that has none. Running it again changes nothing that's linked and
 * checked already.
 */
export const linkFeedbackTasks: Handler = async (req, ctx) => {
  if (req.headers.get('x-agent-manager-key')) await requireKey(req, ctx);
  else requireOwnerWrite(req, ctx);
  const at = ctx.now().toISOString();
  const notes = new Map((await ctx.store.listOwnerNotes()).map((f) => [f.id, f]));
  const tasks = await ctx.store.listTaskTexts();
  const changed = new Set<string>();
  let filed = 0;
  for (const task of tasks) {
    for (const id of feedbackIdsIn(task.body).slice(0, CITED_PER_TASK)) {
      const note = notes.get(id);
      if (!note) continue;
      const next = linkCited(note, task, task.agentName ?? 'Agent Manager Delux', at);
      if (!next) continue;
      if (next.status === 'filed' && note.status !== 'filed') filed++;
      notes.set(id, next);
      changed.add(id);
    }
  }
  const linked = changed.size;
  for (const id of changed) notes.set(id, await giveWay(ctx, notes.get(id)!));
  // Links not checked yet (made before it was kept, or by an agent to a task in another project).
  const made = new Map(tasks.map((t) => [taskKey(t.project, t.key), t.createdAt]));
  let existing = 0;
  for (const [id, note] of notes) {
    if (!note.tasks?.some((l) => l.existing === undefined)) continue;
    const tasksNow = note.tasks.map((l) => {
      if (l.existing !== undefined) return l;
      const createdAt = made.get(taskKey(l.project, l.key));
      if (!createdAt) return l;
      const was = taskWasThere(note, { createdAt });
      if (was) existing++;
      return { ...l, existing: was };
    });
    if (tasksNow.every((l, i) => l === note.tasks![i])) continue;
    notes.set(id, { ...note, tasks: tasksNow });
    changed.add(id);
  }
  for (const id of changed) await ctx.store.putFeedback(notes.get(id)!);
  // Notes still being worked on with no task: theirs now, as a sent note gets one. Each is stored
  // with its task, so a run cut short leaves no task without its note (and the next run links any).
  const book: TaskKeyBook = new Map();
  let given = 0;
  for (const note of notes.values()) {
    const next = await giveNoteTask(ctx, note, at, book);
    if (next === note) continue;
    await ctx.store.putFeedback(next);
    given++;
  }
  const body: FeedbackLinkTasksResponse = { notes: notes.size, tasks: tasks.length, linked, filed, existing, made: given };
  return ok(body);
};

// Feedback filed as tasks. A playtest note that went onto the project's Tasks tab shows "Filed as
// task" with a link to its task, on the Releases and Feedback tabs, so a note no one has closed yet
// doesn't look ignored. Three ways in:
// - a task that cites a note's id in its description links it when the task is saved (agentctl
//   tasks add, the Tasks tab, an import of task files: TwistedVanworld's cite "(Feedback <id>)");
// - an agent says it: `agentctl feedback status <id> filed --task <key>` (any answered request);
// - POST /api/v1/feedback/link-tasks catches up the tasks saved before this existed.
// A note still being worked on (sent, viewed, planning, implementing) moves to "filed"; a closed or
// followed-up one keeps its status and shows its task too.

import { FEEDBACK_DONE_STATUSES, feedbackIdsIn, type Feedback, type FeedbackLinkTasksResponse, type FeedbackStep, type Task } from '@agent-manager-delux/shared';
import { requireKey, requireOwnerWrite } from '../auth';
import { ok, type Ctx, type Handler } from '../http';

/** A request links at most this many tasks, the first ones (a design note can become many tasks). */
export const LINKS_KEPT = 40;
/** A task's description links at most this many notes (it cites them by id). */
const CITED_PER_TASK = 40;

const fold = (v: string) => v.trim().toLowerCase();

/** The task a request was filed as, linked; null when nothing changes (it's linked already, or nobody answered yet). */
export function fileAsTask(f: Feedback, task: Pick<Task, 'project' | 'key' | 'title'>, by: string, at: string, note?: string | null): Feedback | null {
  // An unanswered request has nothing to file yet.
  if (f.status === 'open') return null;
  const links = f.tasks ?? [];
  if (links.some((l) => fold(l.project) === fold(task.project) && fold(l.key) === fold(task.key))) return null;
  // Full: the first ones stay, so linking again never trades one for another.
  if (links.length >= LINKS_KEPT) return null;
  const linked: Feedback = { ...f, tasks: [...links, { project: task.project, key: task.key, title: task.title, at }] };
  // Closed, followed up or filed already: it keeps its status, and shows this task too.
  if (FEEDBACK_DONE_STATUSES.includes(f.status)) return linked;
  const step: FeedbackStep = { status: 'filed', at, by, note: `${task.key}: ${note?.trim() || task.title}` };
  return { ...linked, status: 'filed', updatedAt: at, history: [...f.history, step] };
}

/** Links the playtest notes a saved task cites. Returns how many it linked. */
export async function linkCitedNotes(ctx: Ctx, task: Pick<Task, 'project' | 'key' | 'title' | 'body'>, by: string, at: string): Promise<number> {
  let linked = 0;
  for (const id of feedbackIdsIn(task.body).slice(0, CITED_PER_TASK)) {
    const found = await ctx.store.getFeedback(id);
    // Only notes: a task citing an agent's own question (a before/after check) wasn't filed from it.
    if (!found?.release) continue;
    const next = fileAsTask(found, task, by, at);
    if (!next) continue;
    await ctx.store.putFeedback(next);
    linked++;
  }
  return linked;
}

/**
 * POST /api/v1/feedback/link-tasks, as the owner or with a machine key: links every playtest note
 * to the tasks that cite it, for tasks saved before notes were linked. Running it again changes
 * nothing that's linked already.
 */
export const linkFeedbackTasks: Handler = async (req, ctx) => {
  if (req.headers.get('x-agent-manager-key')) await requireKey(req, ctx);
  else requireOwnerWrite(req, ctx);
  const at = ctx.now().toISOString();
  const notes = new Map((await ctx.store.listReleaseNotes()).map((f) => [f.id, f]));
  const tasks = await ctx.store.listTaskTexts();
  const changed = new Set<string>();
  let filed = 0;
  for (const task of tasks) {
    for (const id of feedbackIdsIn(task.body).slice(0, CITED_PER_TASK)) {
      const note = notes.get(id);
      if (!note) continue;
      const next = fileAsTask(note, task, task.agentName ?? 'Agent Manager Delux', at);
      if (!next) continue;
      if (next.status === 'filed' && note.status !== 'filed') filed++;
      notes.set(id, next);
      changed.add(id);
    }
  }
  for (const id of changed) await ctx.store.putFeedback(notes.get(id)!);
  const body: FeedbackLinkTasksResponse = { notes: notes.size, tasks: tasks.length, linked: changed.size, filed };
  return ok(body);
};

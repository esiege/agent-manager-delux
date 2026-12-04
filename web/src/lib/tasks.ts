// The Tasks tab's arithmetic: projects and their progress, the board's columns, and which live
// sessions are on which task (a session whose story starts with the task's key).

import { compareTaskKeys, countTasks, taskKeyOf, type AgentView, type TaskStatus, type TaskSummary } from '@agent-manager-delux/shared';

/** The board's columns. Blocked tasks sit in In progress, marked; dropped ones in Done when shown. */
export const COLUMNS = [
  { id: 'new', label: 'New', statuses: ['new'] },
  { id: 'doing', label: 'In progress', statuses: ['doing', 'blocked'] },
  { id: 'done', label: 'Done', statuses: ['done', 'dropped'] },
] as const satisfies readonly { id: TaskStatus; label: string; statuses: readonly TaskStatus[] }[];

export type ColumnId = (typeof COLUMNS)[number]['id'];

export const columnOf = (status: TaskStatus): ColumnId => COLUMNS.find((c) => (c.statuses as readonly TaskStatus[]).includes(status))!.id;

export const TASK_COLOR: Record<TaskStatus, string> = {
  new: 'gray',
  doing: 'blue',
  blocked: 'red',
  done: 'teal',
  dropped: 'gray',
};

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** A key for a task within the whole site: its project and key. */
export const taskRef = (project: string, key: string) => `${fold(project)}\n${key.toUpperCase()}`;

export interface ProjectSummary {
  name: string;
  total: number;
  counts: Record<TaskStatus, number>;
  /** Done out of everything not dropped, 0 to 1. */
  progress: number;
  /** The latest change to any of its tasks. */
  updatedAt: string;
  /** Sessions on one of its tasks right now. */
  live: number;
}

/** Live sessions by the task their story names: only those still going (working, waiting or idle). */
export function sessionsOnTasks(agents: readonly AgentView[]): Map<string, AgentView[]> {
  const on = new Map<string, AgentView[]>();
  for (const a of agents) {
    if (a.hiddenAt || !a.project || !['working', 'waiting', 'idle'].includes(a.effectiveState)) continue;
    const key = taskKeyOf(a.story);
    if (!key) continue;
    const ref = taskRef(a.project, key);
    on.set(ref, [...(on.get(ref) ?? []), a]);
  }
  for (const list of on.values()) list.sort((x, y) => (x.effectiveState === 'working' ? 0 : 1) - (y.effectiveState === 'working' ? 0 : 1));
  return on;
}

/** Each project with tasks, the most recently changed first. */
export function summarizeProjects(tasks: readonly TaskSummary[], on: Map<string, AgentView[]>): ProjectSummary[] {
  const by = new Map<string, TaskSummary[]>();
  for (const t of tasks) {
    const k = fold(t.project);
    by.set(k, [...(by.get(k) ?? []), t]);
  }
  return [...by.values()]
    .map((list) => {
      const counts = countTasks(list);
      const counted = list.length - counts.dropped;
      return {
        name: list[0]!.project,
        total: list.length,
        counts,
        progress: counted ? counts.done / counted : 0,
        updatedAt: list.reduce((m, t) => (t.updatedAt > m ? t.updatedAt : m), ''),
        live: list.filter((t) => on.has(taskRef(t.project, t.key))).length,
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
}

/**
 * A column's tasks in the order shown. New: by key, as they were added. In progress: ones a session
 * is on now first, then the latest started, blocked ones last. Done: the latest finished first.
 */
export function columnTasks(column: ColumnId, tasks: readonly TaskSummary[], on: Map<string, AgentView[]>, showDropped: boolean): TaskSummary[] {
  const statuses: readonly TaskStatus[] = COLUMNS.find((c) => c.id === column)!.statuses;
  const list = tasks.filter((t) => statuses.includes(t.status) && (showDropped || t.status !== 'dropped'));
  if (column === 'new') return list.sort((a, b) => compareTaskKeys(a.key, b.key));
  if (column === 'done') return list.sort((a, b) => (b.doneAt ?? b.updatedAt).localeCompare(a.doneAt ?? a.updatedAt) || compareTaskKeys(b.key, a.key));
  const rank = (t: TaskSummary) => (on.has(taskRef(t.project, t.key)) ? 0 : t.status === 'blocked' ? 2 : 1);
  return list.sort((a, b) => rank(a) - rank(b) || (b.startedAt ?? b.updatedAt).localeCompare(a.startedAt ?? a.updatedAt));
}

/** Whether a task matches the search: its key, title, group or note, any words in any order. */
export function matchesSearch(t: TaskSummary, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = `${t.key} ${t.title} ${t.group ?? ''} ${t.note ?? ''}`.toLowerCase();
  return words.every((w) => text.includes(w));
}

/** Groups (sprints, epics) of some tasks, in reading order ("Sprint 2" before "Sprint 10"). */
export function groupsOf(tasks: readonly TaskSummary[]): string[] {
  return [...new Set(tasks.map((t) => t.group).filter((g): g is string => Boolean(g)))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** Sessions of a project that can be sent a comment: Claude Code sessions still going, working ones first. */
export function projectSessions(agents: readonly AgentView[], project: string): AgentView[] {
  const rank = (a: AgentView) => (a.effectiveState === 'working' ? 0 : a.effectiveState === 'waiting' ? 1 : 2);
  return agents
    .filter((a) => !a.hiddenAt && !a.parentId && a.kind === 'claude-code' && fold(a.project) === fold(project) && ['working', 'waiting', 'idle'].includes(a.effectiveState))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

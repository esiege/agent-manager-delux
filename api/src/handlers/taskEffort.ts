// How much agent time the tasks done lately took: not their time on the board (added to done, which
// counts the days a task sat in New or between a loop's firings) but the requests that worked on them.
//
// A request (an agent's turn) is on a task when it names the task:
// - its session's story starts with the key ("T-12: ..."), or
// - a report of finished work sent during it names the key ("T-12: the ring built", "T-12 done; T-14
//   in progress"), as loops' runs do.
// Only keys of the session's project count, and only requests that began before the task was done.
// A request that named several tasks is shared out between them; sub-agents' requests are part of
// their session's and don't count again.

import { TASK_EFFORT_MAX_DAYS, TASK_LIMITS, normalizeTaskKey, taskKeyOf, taskKeysIn, type Agent, type TaskEffort, type TaskEffortResponse, type TaskSummary } from '@agent-manager-delux/shared';
import { requireOwner } from '../auth';
import { HttpError, ok, query, type Handler } from '../http';
import type { WorkEvent } from '../store/types';

const DAY = 86_400_000;
/** A report can come in just after its request ended (the end of the request sends it). */
const REPORT_GRACE_MS = 2 * 60_000;
/** A request that began just after the task was marked done can still be the one that finished it. */
const DONE_GRACE_MS = 5 * 60_000;
/** Work on a task can come before it was added (a loop files the task it's on): read this much earlier. */
const LOOKBACK_MS = DAY;
/** But not further back than this before the period. */
const MAX_LOOKBACK_MS = 14 * DAY;
/** Parents followed to find a sub-agent's session. */
const MAX_DEPTH = 5;

const fold = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const v = Date.parse(iso);
  return Number.isNaN(v) ? null : v;
};

/** Anything in the text shaped like a task key ("T-2182", "O-008"), and what taskKeysIn finds ("task 1763"). */
export function keysNamedIn(text: string | null | undefined): string[] {
  if (!text) return [];
  const keys = new Set(taskKeysIn(text));
  for (const m of text.matchAll(/(?<![A-Za-z0-9-])([A-Za-z][A-Za-z0-9]{0,15}-\d{1,6})(?![A-Za-z0-9])/g)) keys.add(normalizeTaskKey(m[1]!));
  return [...keys];
}

type AgentInfo = Pick<Agent, 'id' | 'project' | 'parentId' | 'lastSeen'>;

/** The agent time of each task (by id) that some request named: see the top. */
export function taskEffortOf(tasks: readonly TaskSummary[], events: readonly WorkEvent[], agents: readonly AgentInfo[], now: number): Map<string, TaskEffort> {
  const byKey = new Map<string, TaskSummary>();
  for (const t of tasks) byKey.set(`${fold(t.project)}\n${t.key}`, t);
  const agentById = new Map(agents.map((a) => [a.id, a]));
  const sessionOf = (id: string): string => {
    let cur = id;
    for (let i = 0; i < MAX_DEPTH; i++) {
      const parent = agentById.get(cur)?.parentId;
      if (!parent) break;
      cur = parent;
    }
    return cur;
  };

  // Each session's requests, oldest first, with the keys they name.
  interface Turn {
    start: number;
    end: number;
    keys: Set<string>;
  }
  const turns = new Map<string, Turn[]>();
  for (const e of events) {
    if (e.type !== 'turn') continue;
    const agent = agentById.get(e.agentId);
    if (agent?.parentId) continue; // a sub-agent's: inside its session's own
    const start = ms(e.startedAt);
    if (start === null) continue;
    // One still going, or cut off, counts up to when its agent was last heard from.
    const end = ms(e.endedAt) ?? Math.min(now, ms(agent?.lastSeen) ?? start);
    const keys = new Set<string>();
    const storyKey = taskKeyOf(e.story);
    if (storyKey) keys.add(storyKey);
    const list = turns.get(e.agentId) ?? [];
    list.push({ start, end: Math.max(start, end), keys });
    turns.set(e.agentId, list);
  }
  for (const list of turns.values()) list.sort((a, b) => a.start - b.start);

  for (const e of events) {
    if (e.type !== 'result') continue;
    const keys = keysNamedIn(e.title);
    if (!keys.length) continue;
    const at = ms(e.at);
    const list = turns.get(sessionOf(e.agentId));
    if (at === null || !list) continue;
    // The latest request that began by then and hadn't long ended.
    let turn: Turn | undefined;
    for (const t of list) {
      if (t.start > at) break;
      if (at <= t.end + REPORT_GRACE_MS) turn = t;
    }
    for (const k of keys) turn?.keys.add(k);
  }

  const out = new Map<string, TaskEffort & { sessionIds: Set<string> }>();
  for (const [session, list] of turns) {
    const project = fold(agentById.get(session)?.project);
    if (!project) continue;
    for (const turn of list) {
      const on: TaskSummary[] = [];
      for (const k of turn.keys) {
        const task = byKey.get(`${project}\n${k}`);
        const done = ms(task?.doneAt);
        if (task && (done === null || turn.start <= done + DONE_GRACE_MS)) on.push(task);
      }
      if (!on.length) continue;
      const share = (turn.end - turn.start) / 1000 / on.length;
      for (const task of on) {
        const e = out.get(task.id) ?? { seconds: 0, requests: 0, sessions: 0, sessionIds: new Set<string>() };
        e.seconds += share;
        e.requests++;
        e.sessionIds.add(session);
        e.sessions = e.sessionIds.size;
        out.set(task.id, e);
      }
    }
  }
  return new Map([...out].map(([id, { sessionIds: _ids, ...e }]) => [id, { ...e, seconds: Math.round(e.seconds) }]));
}

/** GET /api/v1/tasks/effort?days=N: the agent time of the tasks done in the last N days (at most TASK_EFFORT_MAX_DAYS). */
export const taskEffort: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const daysParam = query(req).get('days');
  const days = daysParam === null ? 30 : Number(daysParam);
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new HttpError(400, 'days must be a whole number from 1 to 366');

  const now = ctx.now().getTime();
  // A day more than asked: the Tasks tab's periods start at midnight.
  const doneSince = now - (Math.min(days, TASK_EFFORT_MAX_DAYS) + 1) * DAY;
  const tasks = (await ctx.store.listTasks(TASK_LIMITS.listed)).filter((t) => t.status === 'done' && (ms(t.doneAt) ?? 0) >= doneSince);
  const firstOf = (t: TaskSummary) => Math.min(ms(t.createdAt) ?? now, ms(t.startedAt) ?? now) - LOOKBACK_MS;
  const since = Math.max(doneSince - MAX_LOOKBACK_MS, Math.min(doneSince, ...tasks.map(firstOf)));
  const sinceIso = new Date(since).toISOString();
  const [events, agents] = await Promise.all([ctx.store.listWorkEvents(sinceIso), ctx.store.listAgentsSeenSince(sinceIso)]);

  const effort: Record<string, TaskEffort> = {};
  const counted = taskEffortOf(tasks, events, agents, now);
  for (const t of tasks) {
    const e = counted.get(t.id);
    if (e) effort[t.id] = firstOf(t) < since ? { ...e, partial: true } : e;
  }
  const body: TaskEffortResponse = { effort, since: sinceIso, doneSince: new Date(doneSince).toISOString() };
  return ok(body);
};

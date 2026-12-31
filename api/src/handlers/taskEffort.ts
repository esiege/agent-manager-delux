// How much agent time the tasks done lately took: not their time on the board (added to done, which
// counts the days a task sat in New or between a loop's firings) but the requests that worked on them.
//
// A request (an agent's turn) is on a task when it names the task:
// - its session's story starts with the key ("T-12: ..."), or
// - a report of finished work sent during it names the key ("T-12: the ring built", "T-12 done; T-14
//   in progress"), as loops' runs do.
// Only keys of the session's project count, and only requests that began before the task was done.
// A request that named several tasks is shared out between them; sub-agents' requests are part of
// their session's and don't count again (their tokens do count for it).
//
// Alongside the time: the tokens, the model and effort the requests ran at, and how it turned out
// (moved back out of Done, or the person's next prompt pushing back), for comparing models and efforts.

import { TASK_EFFORT_MAX_DAYS, TASK_LIMITS, isCorrection, normalizeTaskKey, taskKeyOf, taskKeysIn, type Agent, type RunEngine, type TaskEffort, type TaskEffortResponse, type TaskSummary } from '@agent-manager-delux/shared';
import { requireOwner } from '../auth';
import { HttpError, ok, query, type Ctx, type Handler } from '../http';
import type { RunEngines, TaskSteps, WorkEvent } from '../store/types';

const DAY = 86_400_000;
/** A report can come in just after its request ended (the end of the request sends it). */
const REPORT_GRACE_MS = 2 * 60_000;
/** A request that began just after the task was marked done can still be the one that finished it. */
const DONE_GRACE_MS = 5 * 60_000;
/** Work on a task can come before it was added (a loop files the task it's on): read this much earlier. */
const LOOKBACK_MS = DAY;
/** But not further back than this before the period. */
const MAX_LOOKBACK_MS = 14 * DAY;
/** Sub-agents left running report their tokens after their session's request ended: up to this much later. */
const SUB_GRACE_MS = 60 * 60_000;
/** Moved out of Done this soon, it was put there by mistake: not a reopened task. */
const UNDO_MS = 2 * 60_000;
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

/** When a task was first moved from Done back to an open column, and when it had been done; or null. */
export function firstReopening(steps: TaskSteps['steps']): { from: string; at: string } | null {
  for (let i = 1; i < steps.length; i++) {
    const [was, now] = [steps[i - 1]!, steps[i]!];
    if (was.status !== 'done' || now.status === 'done' || now.status === 'dropped') continue;
    if (Date.parse(now.at) - Date.parse(was.at) > UNDO_MS) return { from: was.at, at: now.at };
  }
  return null;
}

export const reopenedAt = (steps: TaskSteps['steps']): string | null => firstReopening(steps)?.at ?? null;

const sameEngine = (a: RunEngine, b: RunEngine) => a.model === b.model && a.effort === b.effort;

/** More than the time: what taskEffortOf reads when it's there. */
interface EffortExtras {
  /** Loops' runs, which say what requests ran at from before requests kept it. */
  runs?: readonly RunEngines[];
  /** By task id: when it was first reopened. */
  reopened?: ReadonlyMap<string, string>;
}

type AgentInfo = Pick<Agent, 'id' | 'project' | 'parentId' | 'lastSeen'>;

/** The agent time of each task (by id) that some request named: see the top. */
export function taskEffortOf(tasks: readonly TaskSummary[], events: readonly WorkEvent[], agents: readonly AgentInfo[], now: number, { runs = [], reopened }: EffortExtras = {}): Map<string, TaskEffort> {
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
    engines: readonly RunEngine[];
    tokens: number;
    finished: boolean;
    prompt: string | null;
    corrected: boolean;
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
    list.push({ start, end: Math.max(start, end), keys, engines: e.engines ?? [], tokens: 0, finished: e.outcome === 'finished', prompt: e.prompt ?? null, corrected: false });
    turns.set(e.agentId, list);
  }
  for (const list of turns.values()) {
    list.sort((a, b) => a.start - b.start);
    // A prompt sent more than once is a loop's or a schedule's, not the person pushing back.
    const times = new Map<string, number>();
    for (const t of list) if (t.prompt) times.set(t.prompt, (times.get(t.prompt) ?? 0) + 1);
    for (let i = 1; i < list.length; i++) {
      const { prompt } = list[i]!;
      if (prompt && times.get(prompt) === 1 && list[i - 1]!.finished && isCorrection(prompt)) list[i - 1]!.corrected = true;
    }
  }
  for (const run of runs) {
    const at = ms(run.startedAt);
    const turn = at === null ? undefined : turns.get(run.agentId)?.find((t) => t.start <= at && at <= t.end);
    if (turn && !turn.engines.length) turn.engines = run.engines;
  }
  for (const e of events) {
    if (!e.tokens) continue;
    const at = ms(e.at);
    const session = sessionOf(e.agentId);
    // The latest request that began before it.
    const list = turns.get(session) ?? [];
    let i = at === null ? -1 : list.length - 1;
    while (i >= 0 && list[i]!.start >= at!) i--;
    const turn = list[i];
    const grace = session === e.agentId ? REPORT_GRACE_MS : SUB_GRACE_MS;
    if (turn && at! <= turn.end + grace) turn.tokens += e.tokens;
  }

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

  const out = new Map<string, TaskEffort & { tokens: number; engines: RunEngine[]; sessionIds: Set<string> }>();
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
        const e = out.get(task.id) ?? { seconds: 0, requests: 0, sessions: 0, tokens: 0, engines: [], sessionIds: new Set<string>() };
        e.seconds += share;
        e.tokens += turn.tokens / on.length;
        // What came after it was reopened is the rework, not what it was first done at.
        const redo = ms(reopened?.get(task.id));
        if (redo === null || turn.start < redo) {
          for (const x of turn.engines) if (!e.engines.some((y) => sameEngine(x, y))) e.engines.push({ model: x.model, effort: x.effort });
          if (turn.corrected) e.corrected = true;
        }
        e.requests++;
        e.sessionIds.add(session);
        e.sessions = e.sessionIds.size;
        out.set(task.id, e);
      }
    }
  }
  return new Map(
    [...out].map(([id, { sessionIds: _ids, tokens, engines, ...e }]) => {
      const redo = reopened?.get(id);
      return [id, { ...e, seconds: Math.round(e.seconds), ...(tokens ? { tokens: Math.round(tokens) } : {}), ...(engines.length ? { engines } : {}), ...(redo ? { reopenedAt: redo } : {}) }];
    }),
  );
}

/** Tasks given their engines per call, at most, so the first ones aren't slow. */
const KEEP_AT_ONCE = 40;

/** Tasks from before tasks kept what they ran at get it from what was just read, while that's still there. */
async function keepEngines(ctx: Ctx, tasks: readonly TaskSummary[], effort: Record<string, TaskEffort>): Promise<void> {
  const missing = tasks.filter((t) => t.status === 'done' && !t.engines && effort[t.id]?.engines).slice(0, KEEP_AT_ONCE);
  await Promise.all(
    missing.map(async (t) => {
      const task = await ctx.store.getTask(t.id);
      if (task && !task.engines) await ctx.store.putTask({ ...task, engines: effort[t.id]!.engines! });
    }),
  ).catch(() => {});
}

/** GET /api/v1/tasks/effort?days=N: the agent time of the tasks done or reopened in the last N days (at most TASK_EFFORT_MAX_DAYS). */
export const taskEffort: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const daysParam = query(req).get('days');
  const days = daysParam === null ? 30 : Number(daysParam);
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new HttpError(400, 'days must be a whole number from 1 to 366');

  const now = ctx.now().getTime();
  // A day more than asked: the Tasks tab's periods start at midnight.
  const doneSince = now - (Math.min(days, TASK_EFFORT_MAX_DAYS) + 1) * DAY;
  const [listed, steps] = await Promise.all([ctx.store.listTasks(TASK_LIMITS.listed), ctx.store.listTaskSteps(new Date(doneSince).toISOString())]);
  const reopened = new Map<string, string>();
  const heldFrom = new Map<string, string>();
  for (const t of steps) {
    const back = firstReopening(t.steps);
    if (!back) continue;
    reopened.set(t.id, back.at);
    heldFrom.set(t.id, back.from);
  }
  // One reopened in the period and not done again yet counts too, against what it was first done at.
  const tasks = listed.filter((t) => (t.status === 'done' && (ms(t.doneAt) ?? 0) >= doneSince) || (t.status !== 'dropped' && (ms(reopened.get(t.id)) ?? 0) >= doneSince));
  const firstOf = (t: TaskSummary) => Math.min(ms(t.createdAt) ?? now, ms(t.startedAt) ?? now) - LOOKBACK_MS;
  const since = Math.max(doneSince - MAX_LOOKBACK_MS, Math.min(doneSince, ...tasks.map(firstOf)));
  const sinceIso = new Date(since).toISOString();
  const [events, agents, runs] = await Promise.all([ctx.store.listWorkEvents(sinceIso), ctx.store.listAgentsSeenSince(sinceIso), ctx.store.listRunEngines()]);

  const effort: Record<string, TaskEffort> = {};
  const counted = taskEffortOf(tasks, events, agents, now, { runs, reopened });
  for (const t of tasks) {
    const e = counted.get(t.id);
    if (!e) continue;
    // What the task itself keeps stands in when no request says; not for a reopened one, whose rework it has too.
    const engines = e.engines ?? (e.reopenedAt ? undefined : t.engines);
    const from = heldFrom.get(t.id);
    effort[t.id] = { ...e, ...(from ? { reopenedFrom: from } : {}), ...(engines ? { engines } : {}), ...(firstOf(t) < since ? { partial: true } : {}) };
  }
  await keepEngines(ctx, tasks, effort);
  const body: TaskEffortResponse = { effort, since: sinceIso, doneSince: new Date(doneSince).toISOString() };
  return ok(body);
};

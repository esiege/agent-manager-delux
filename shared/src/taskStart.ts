// Start task: the person presses it on a task's page, and one of their PCs opens a new Claude Code
// session in the project's folder that does that task and nothing else. No loop is involved: while
// the task is in a session of its own (Task.ownSession) loops are neither told of it nor given it.

import type { LoopRunSettings } from './loopRunSettings';

export type TaskStartStatus = 'asked' | 'opened' | 'failed';

/** An open task the person started in a session of its own, past the loops. Gone once it's New again, done or dropped. */
export interface TaskOwnSession {
  /** The start (TaskStart.id) that put it there. */
  start: string;
  at: string;
  machine: string;
}

export interface TaskStart {
  id: string;
  taskId: string;
  project: string;
  key: string;
  machine: string;
  by: string;
  askedAt: string;
  /** When the PC's heartbeat was last handed the order. */
  sentAt: string | null;
  status: TaskStartStatus;
  /** Why it failed. */
  reason: string | null;
  at: string | null;
  /** The model and effort of the level the person picked for the task; null runs it on the PC's own default. */
  runSettings: LoopRunSettings | null;
  /** The person let it run past their own cap on the account (Start anyway): a cap holds back loops, and this is their own call. */
  pastCap?: boolean;
  /** The plan its session was started on. */
  subscription?: string;
  /** What the task was before, put back when the session can't be opened. */
  before: { status: import('./tasks').TaskStatus; ownSession?: TaskOwnSession };
}

/** POST /api/v1/tasks/start, as the owner. Without `machine`, the PC that last worked on the project and can start one. */
export interface TaskStartInput {
  id: string;
  machine?: string | null;
  /** Run it past the person's own cap on the account, while the account itself has room. */
  pastCap?: boolean;
}

export interface TaskStartResponse {
  task: import('./tasks').Task;
  start: TaskStart;
}

/** A PC whose accounts are all at their caps. */
export interface StartCapped {
  /** The account with the most room past its cap: its cap, and how much of its fuller limit is used (percents). Null when every one is really used up. */
  room: { id: string; name: string; cap: number; used: number } | null;
  /** When the first one gets under its cap again. */
  until: string | null;
}

export interface TaskStartMachine {
  machine: string;
  canStart: boolean;
  why: string | null;
  /** Set when every account it can use is at its cap: a start there needs pastCap. */
  capped?: StartCapped;
}

/** GET /api/v1/tasks/start?id=, as the owner: its latest start, and the PCs with sessions of the project, the latest first. */
export interface TaskStartsResponse {
  start: TaskStart | null;
  machines: TaskStartMachine[];
}

/** In a heartbeat's answer: open a new session for this task, in the project's folder on this PC. */
export interface TaskStartOrder {
  start: string;
  project: string;
  key: string;
  runSettings?: LoopRunSettings | null;
  subscription?: string;
}

/** POST /api/v1/tasks/start-ack, with a machine key: how opening it went. */
export interface TaskStartAckInput {
  start: string;
  machine: string;
  status: 'opened' | 'failed';
  reason?: string | null;
}

/** What the new session is asked. It goes on a command line in a batch file: no quotes or shell specials. */
export function taskStartPrompt(key: string, project: string): string {
  return (
    `Work on task ${key} of the project ${project}, from start to finish. The person pressed Start task on it in Agent Manager Delux, so it is yours: ` +
    `this session is not a loop, so do not run agentctl loop run, and leave the loops and their queues alone. ` +
    `First read it with agentctl tasks show ${key} (its description, comments and pictures), then run agentctl story with a title that starts with ${key}. ` +
    `If agentctl does not find the task, give it --game with the project's name. ` +
    `Do the work and check it. Other sessions may be working in this folder, so commit only your own changes, with a subject that starts with ${key}. ` +
    `Then mark it done with agentctl tasks done ${key}.`
  );
}

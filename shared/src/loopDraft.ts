// A new loop, made on the Loops tab: the owner names it, picks its project, writes its
// instructions and cadence, then copies the prompt into a Claude Code session or has a PC start
// one. The draft waits on the manager; the loop's first `agentctl loop run` with that name in that
// project takes its instructions from it.

import { cadenceFlag } from './loops';
import type { LoopRunSettings } from './loopRunSettings';

/** Names a loop can have: they go into a prompt and a command line, so no quotes or shell specials. */
export const LOOP_DRAFT_NAME = /^[\p{L}\p{N} ()._,:'-]{1,80}$/u;

/** A new loop that hasn't had its first run shows on the Loops tab this long, as being set up. */
export const PENDING_LOOP_DAYS = 7;

/** Cadences the modal offers, in seconds. */
export const LOOP_DRAFT_CADENCES = [300, 600, 1200, 1800, 3600, 7200, 21_600, 86_400] as const;

export type LoopDraftStartStatus = 'asked' | 'opened' | 'failed';

export interface LoopDraftStart {
  machine: string;
  askedAt: string;
  /** When the PC's heartbeat was last handed the order. */
  sentAt: string | null;
  status: LoopDraftStartStatus;
  /** Why it failed, or what the PC said. */
  reason: string | null;
  at: string | null;
}

export interface LoopDraft {
  id: string;
  name: string;
  project: string;
  goal: string | null;
  instructions: string;
  cadenceSeconds: number;
  /** What its session runs with: the PC starts it with these, and the loop keeps them. */
  runSettings?: LoopRunSettings | null;
  by: string;
  createdAt: string;
  /** Set when the owner asked a PC to start it. */
  start: LoopDraftStart | null;
  /** When the loop's first run took the instructions, and which loop that is. */
  usedAt: string | null;
  loopId: string | null;
}

/** POST /api/v1/loops/new, as the owner. With `machine`, that PC starts the loop's session. */
export interface LoopDraftInput {
  name: string;
  project: string;
  goal?: string | null;
  instructions: string;
  cadenceSeconds: number;
  runSettings?: LoopRunSettings | null;
  machine?: string | null;
}

export interface LoopDraftResponse {
  draft: LoopDraft;
  prompt: string;
}

/** GET /api/v1/loops/new, as the owner: recent drafts, and the PCs that can start a session in each project. */
export interface LoopDraftsResponse {
  drafts: LoopDraft[];
  projects: { project: string; machines: { machine: string; canStart: boolean; why: string | null }[] }[];
}

/** In a heartbeat's answer: start a new session for this loop, in the project's folder on this PC. */
export interface LoopStartOrder {
  draft: string;
  project: string;
  name: string;
  cadenceSeconds: number;
  runSettings?: LoopRunSettings | null;
}

/** POST /api/v1/loops/new-ack, with a machine key: how starting it went. */
export interface LoopStartAckInput {
  draft: string;
  machine: string;
  status: 'opened' | 'failed';
  reason?: string | null;
}

/** The prompt that starts the loop in a Claude Code session in the project's folder. */
export function newLoopPrompt(name: string, cadenceSeconds: number): string {
  const every = cadenceFlag(cadenceSeconds);
  return (
    `/loop ${every} Run the Agent Manager loop named ${name}. ` +
    `Start each run with agentctl loop run, giving it that name and --every ${every}, and do what it prints: ` +
    `the loop's instructions are kept on the Loops tab and come with it.`
  );
}

/** A starting point for the instructions, from the goal. */
export function loopInstructionsTemplate(goal: string): string {
  const what = goal.trim() || 'what this loop is for';
  return [
    `Goal: ${what}`,
    '',
    'Each run:',
    '- Check what changed since the last run first (git log, the task list, the Feedback tab) and pick the most useful next piece of work.',
    '- Do one piece of work, prove it (tests, a build, a screenshot), commit and push it, and report it.',
    "- If there's nothing to do, end the run as idle at once: don't read around or re-check what hasn't changed.",
    '- Long builds or jobs run in the background; end the run while they go rather than waiting in it.',
    '- Keep a short notes file the next run can pick up from cold: what is open, what it waits on.',
  ].join('\n');
}

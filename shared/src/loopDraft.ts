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
  /** The plan its session was started on: the best one set up on its PC when the order went out. */
  subscription?: string;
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
  /** Its first run makes it the project's lead loop (Loop.lead), in place of any other. */
  lead?: boolean;
  /** Its maker: the owner's login, or "agent <session>" for one the person asked an agent for. */
  by: string;
  /** The session that made it when the person asked an agent to (POST /loops/new-asked): its instructions are that agent's. */
  byAgent?: string;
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
  /** Make it the project's lead loop once it runs. */
  lead?: boolean;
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
  /** Loops there are to copy from, by project and name. */
  loops?: LoopCopySource[];
}

/** In a heartbeat's answer: start a new session for this loop, in the project's folder on this PC. */
export interface LoopStartOrder {
  draft: string;
  project: string;
  name: string;
  cadenceSeconds: number;
  runSettings?: LoopRunSettings | null;
  /** The plan to start its session on (main when unset: an older manager). */
  subscription?: string;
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

/** A lead loop's first instructions: it hands the project's work to the other loops, and doesn't build. */
export function leadInstructionsTemplate(goal: string, project: string | null): string {
  const p = project?.trim() || 'the project';
  const what = goal.trim() || `Keep ${p}'s work moving: every open task has one owner, and no loop sits idle while there is work.`;
  return [
    `Goal: ${what}`,
    '',
    `You are ${p}'s lead loop. You don't build: the other loops do. You hand out the work, answer their questions and check their assumptions.`,
    '',
    'Each run:',
    `- Start with agentctl loop list --game "${p}": each loop's runs and idle runs today, the tasks it owns, the tasks with no owner, and owners that are none of its loops. If nothing changed since the last run, end it as idle.`,
    `- New tasks and new feedback: turn feedback into tasks, and give each task one owner, a "Loop:" line naming one of ${p}'s loops. Use only those names.`,
    '- A loop idle in most of its runs: move work to it from the busiest queue. Tasks owned by a loop that no longer runs: move them to one that does.',
    "- Answer the other loops' questions (comments on your card, the Feedback tab). Read the assumptions they wrote into their tasks and correct the wrong ones.",
    '- When a release is due (agentctl release plan), run it as a background job and announce it. Never build features yourself.',
    "- Keep a short notes file the next run picks up from: who owns what, what you're waiting on.",
  ].join('\n');
}

// ---- Copying a loop from another project ----
// The owner picks a loop on the New loop modal: its instructions, cadence and settings are copied
// as they are, under a first-run section. The new loop's first run, in the new project's folder,
// reads that project, rewrites the instructions for it, saves them without that section, and
// posts the migration report on the Feedback tab. No cloud and no API key: the loop's own session does it.

/** A loop the New loop modal offers to copy. */
export interface LoopCopySource {
  id: string;
  name: string;
  /** The owner's name for it, if any. */
  title: string | null;
  project: string;
  lead: boolean;
  cadenceSeconds: number | null;
  runSettings: LoopRunSettings | null;
  /** What it does in a line: its tagline, else the line its card shows (loopSummary). The copy's goal. */
  summary: string | null;
  instructions: string;
}

/** The cadence on offer nearest to the loop's own. */
export function nearestDraftCadence(seconds: number | null | undefined): number {
  if (!seconds) return 1200;
  return [...LOOP_DRAFT_CADENCES].sort((a, b) => Math.abs(a - seconds) - Math.abs(b - seconds))[0]!;
}

/** The heading the copied instructions start under: a loop whose instructions still have it hasn't been adapted yet. */
export const LOOP_COPY_HEADING = '## First run: adapt this loop to ';

/** A copied loop's first instructions: how its first run adapts them to the new project, then the loop's own. */
export function copiedLoopInstructions(source: { name: string; project: string; instructions: string }, to: string, max = 20_000): string {
  const from = source.project;
  const head = [
    `${LOOP_COPY_HEADING}${to}`,
    `This loop is a copy of "${source.name}" from ${from}. The instructions under "Copied from ${from}" were written for ${from}, not for ${to}. In this first run, before any other work:`,
    `1. Read ${to}: its folder, README and CLAUDE.md, its build, test and run scripts, and its other loops (agentctl loop list --game "${to}").`,
    `2. Rewrite the copied instructions for ${to}. Keep how the loop works: its steps and their order, its checks, how it proves and reports work, its use of agentctl, its habits. Change what names ${from} (folders, files, scripts, build and test commands, engine paths, maps, other loops, task keys, features) to what ${to} has. Leave out what doesn't apply to ${to}. Don't take over work another of ${to}'s loops already does. Where ${to} has no equivalent you can find, keep the step and say so in the report.`,
    `3. Save the result as this loop's whole instructions, without this section: write it to a file and run agentctl loop set with this loop's name and --instructions-file <file>.`,
    `4. Post the migration report on the Feedback tab: agentctl feedback ask "Migration report: ${source.name} from ${from}" --body "<what was kept; what changed, old -> new; what was left out, and why; what the person should check>".`,
    `Then go on with the run under the new instructions.`,
    '',
    `## Copied from ${from}`,
    '',
    '',
  ].join('\n');
  const body = source.instructions.trim();
  const room = max - head.length;
  return head + (body.length > room ? `${body.slice(0, room - 40)}\n(cut short here)` : body);
}

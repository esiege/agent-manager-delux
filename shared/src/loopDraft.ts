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
  /** Whether copying can ask Claude: the cloud has an API key (the Chat tab's, or the site's). */
  canCopy?: boolean;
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
// The owner picks a loop on the New loop modal; the manager asks Claude (in the cloud, on the Chat
// tab's API key) to rewrite its instructions for the project it's copied into, from what the
// manager knows of both projects, and to say what it kept, changed and dropped: the migration report.

/** A loop the New loop modal offers to copy. */
export interface LoopCopySource {
  id: string;
  name: string;
  /** The owner's name for it, if any. */
  title: string | null;
  project: string;
  lead: boolean;
  cadenceSeconds: number | null;
  /** Its tagline, if any. */
  summary: string | null;
}

/** POST /api/v1/loops/new-copy, as the owner: adapt this loop for that project. */
export interface LoopCopyInput {
  loop: string;
  project: string;
  /** The goal the owner wrote for the copy, if any: it steers the rewrite. */
  goal?: string | null;
}

/** What changed in the copy, for the owner to read before saving it. */
export interface LoopCopyReport {
  /** One or two sentences: what the loop does in its new project. */
  summary: string;
  /** What carried over as it was. */
  kept: string[];
  /** What was rewritten for the new project, and how. */
  changed: string[];
  /** What was left out, as it doesn't apply there. */
  dropped: string[];
  /** What the owner should check or fill in before it runs. */
  check: string[];
}

export interface LoopCopyResponse {
  from: { loop: string; name: string; project: string };
  name: string;
  goal: string;
  instructions: string;
  cadenceSeconds: number;
  runSettings: LoopRunSettings | null;
  lead: boolean;
  report: LoopCopyReport;
}

/** The cadence on offer nearest to the loop's own. */
export function nearestDraftCadence(seconds: number | null | undefined): number {
  if (!seconds) return 1200;
  return [...LOOP_DRAFT_CADENCES].sort((a, b) => Math.abs(a - seconds) - Math.abs(b - seconds))[0]!;
}

/** The prompt that asks Claude to adapt a loop's instructions for another project. */
export function loopCopyPrompt(args: {
  name: string;
  from: string;
  to: string;
  instructions: string;
  goal: string | null;
  lead: boolean;
  fromFacts: string;
  toFacts: string;
}): string {
  return [
    `You adapt a loop from one project to another for Agent Manager Delux. A loop is a Claude Code session that runs the same instructions on a schedule; its agent reads the instructions at the start of every run.`,
    '',
    `The loop "${args.name}"${args.lead ? " (the project's lead loop)" : ''} runs in the project "${args.from}". The owner wants a copy of it in "${args.to}".`,
    args.goal ? `The owner's goal for the copy: ${args.goal}` : '',
    '',
    '## How to adapt it',
    `- Keep how the loop works: its order of steps, its checks, how it proves and reports work, its use of agentctl (tasks, feedback, releases, locks, jobs), and its habits (notes file, idle runs, background builds).`,
    `- Rewrite what names ${args.from}: its folders, files, scripts, build and test commands, engines, tools, other loops, task keys, people and features. Use what ${args.to} has, from the facts below. Where ${args.to}'s equivalent isn't known, write a short placeholder in angle brackets (<the project's test command>) and list it under "check".`,
    `- Drop what doesn't apply to ${args.to}: steps about features, systems, loops or assets it doesn't have. Don't invent facts about ${args.to}.`,
    `- When ${args.to} already has loops, don't let the copy take over their work: name what it must leave to them.`,
    '- Keep the same plain, short style. No preamble, no headings the original doesn\'t have.',
    '',
    '## Answer',
    'Answer with one JSON object and nothing else:',
    '{"goal": "<one or two sentences: what the loop is for in the new project>", "instructions": "<the whole new instructions, Markdown>", "report": {"summary": "<one or two sentences>", "kept": ["<what carried over>"], "changed": ["<old> -> <new>, and why"], "dropped": ["<what was left out, and why>"], "check": ["<what the owner should check or fill in>"]}}',
    'Each list item is one short line. Lists may be empty.',
    '',
    `## The loop's instructions in ${args.from}`,
    args.instructions,
    '',
    `## What the manager knows of ${args.from} (the project it comes from)`,
    args.fromFacts,
    '',
    `## What the manager knows of ${args.to} (the project it goes to)`,
    args.toFacts,
  ]
    .filter((l, i, all) => l !== '' || all[i - 1] !== '')
    .join('\n');
}

const lines = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim().slice(0, 400)).slice(0, 30) : [];

/** Claude's answer to loopCopyPrompt, or why it can't be read. */
export function parseLoopCopy(text: string): { ok: true; goal: string; instructions: string; report: LoopCopyReport } | { ok: false; error: string } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, error: 'Claude answered without the new instructions: try again' };
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, error: "Claude's answer couldn't be read: try again" };
  }
  const o = (raw ?? {}) as Record<string, unknown>;
  const instructions = typeof o.instructions === 'string' ? o.instructions.trim() : '';
  if (!instructions) return { ok: false, error: 'Claude answered without the new instructions: try again' };
  const r = (o.report && typeof o.report === 'object' ? o.report : {}) as Record<string, unknown>;
  return {
    ok: true,
    goal: typeof o.goal === 'string' ? o.goal.trim().slice(0, 300) : '',
    instructions,
    report: {
      summary: typeof r.summary === 'string' ? r.summary.trim().slice(0, 600) : '',
      kept: lines(r.kept),
      changed: lines(r.changed),
      dropped: lines(r.dropped),
      check: lines(r.check),
    },
  };
}

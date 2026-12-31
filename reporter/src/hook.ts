// Maps one Claude Code hook event to the reports it causes (C-01). Pure, so it can be tested
// without files or a network; agentctl.ts does the reading, writing and sending.

import { INSTRUCTIONS_VERSION, type ReportInput, type ReportedState } from '@agent-manager-delux/shared';
import { mayCommit, promptText, storyFrom, taskFromTool } from './context';
import { describeTool } from './describe';
import type { CommitInfo } from './git';
import type { ManagerState } from './managerUsage';
import type { BreakdownState } from './tokenBreakdown';
import { resultFrom } from './result';
import { runEndFrom } from './runEnd';
import type { SessionContext, SessionRecord, SubagentRecord } from './sessions';
import type { TranscriptInfo, UsageRead } from './transcript';

/** The stdin fields agentctl reads. Everything else Claude Code sends is ignored and never leaves the PC. */
export interface HookInput {
  hook_event_name: string;
  session_id: string;
  transcript_path?: string;
  cwd?: string;
  permission_mode?: string;
  agent_id?: string;
  agent_type?: string;
  /** SubagentStop: the sub-agent's own transcript, for its token usage. */
  agent_transcript_path?: string;
  source?: string;
  model?: string;
  session_title?: string;
  /** UserPromptSubmit: what the person typed. Sent only as the agent's prompt, and only if allowed. */
  prompt?: string;
  reason?: string;
  tool_name?: string;
  tool_input?: unknown;
  message?: string;
  title?: string;
  notification_type?: string;
  error?: string;
  /** Stop: the agent's final message, used for the report of finished work. */
  last_assistant_message?: string;
}

export interface PlannedReport {
  report: ReportInput;
  /** Activity updates are combined: at most one per agent every 2 s (C-04). */
  coalesce: boolean;
}

export interface Plan {
  session: SessionRecord;
  sessionChanged: boolean;
  reports: PlannedReport[];
  subagentStart?: SubagentRecord;
  subagentStop?: string;
  /** The session's context.json, when this event changes it. */
  context?: SessionContext;
  ensureDaemon: boolean;
  /** The request reported finished work or a run's end: send what changed in the repo's imported task folders. */
  syncTasks?: boolean;
  /** Test runs' output, sent apart from the reports (too big for them); then the repo's tests are catalogued. */
  testLogs?: { id: string; log: string }[];
}

export interface PlanContext {
  machine: string;
  now: Date;
  /** The Claude Code process: the hook's parent, since hooks are started without a shell. */
  claudePid: number | null;
  /** CLAUDE_CODE_ENTRYPOINT, when Claude Code sets it. */
  entrypoint: string | undefined;
  /** AGENT_MANAGER_LAUNCH: the script that opened its window, when agentctl did. */
  launch?: string;
  project: (cwd: string) => string;
  branch: (cwd: string) => string | null;
  /** The commit HEAD points at (read from .git, fast). */
  head: (cwd: string) => string | null;
  /**
   * The commit this request made, from git (slow: only used when a request ends with HEAD moved):
   * the one the transcript's own git output printed. Null when there's none; HEAD may be another agent's.
   */
  commit: (cwd: string, transcriptPath?: string, since?: string) => CommitInfo | null;
  /** What the transcript says; read at most once per event. */
  transcript: (path: string | undefined) => TranscriptInfo;
  /** The tokens used in a transcript from a byte offset on (transcript.ts readUsage). */
  usage: (path: string | undefined, offset: number | undefined, subagent?: boolean, manager?: ManagerState, before?: BreakdownState | null) => UsageRead | null;
  /** Tokens of the Agent Manager Delux section in the CLAUDE.md files a session in `cwd` reads (managerUsage.ts). */
  instructionsTokens?: (cwd: string) => number;
  /** The session's context.json. */
  context: SessionContext;
  /** False when the config keeps prompts on this PC. */
  sendPrompts: boolean;
}

/** Events that say nothing about the story or task; they report only state and activity. */
const PLAIN_EVENTS = new Set(['Notification', 'SessionEnd', 'StopFailure', 'SubagentStart', 'SubagentStop']);

const WAITING_NOTIFICATIONS = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input']);
const IDLE_NOTIFICATIONS = new Set(['idle_prompt']);

/**
 * Events that send the tokens used since the last count: the end of a request, a new prompt
 * (which also covers a request cut off with Esc), and the end of the session.
 */
const USAGE_EVENTS = new Set(['Stop', 'UserPromptSubmit', 'SessionEnd']);

/** Events that end a run of a loop: the request is over, or another began. */
// StopFailure too: a request an API error stopped (a usage limit, say) is over as well, and a run
// still marked going keeps a restart from its quiet moment.
const LOOP_END_EVENTS = new Set(['Stop', 'StopFailure', 'UserPromptSubmit', 'SessionEnd']);

/**
 * A prompt that is only Claude Code's own notice that a background command or agent finished, with
 * or without the "[SYSTEM NOTIFICATION - NOT USER INPUT]" lines it can put before it.
 */
function isTaskNotice(prompt: string | undefined): boolean {
  if (!prompt?.includes('<task-notification>')) return false;
  return !prompt
    .replace(/^\s*\[SYSTEM NOTIFICATION\b[\s\S]*?(?=<task-notification>)/, '')
    .replace(/<task-notification>[\s\S]*?<\/task-notification>/g, '')
    .trim();
}

const END_REASONS: Record<string, string> = {
  clear: 'Session cleared',
  resume: 'Switched to another session',
  logout: 'Logged out',
  prompt_input_exit: 'Session closed',
};

function surface(entrypoint: string | undefined): string | null {
  if (!entrypoint) return null;
  if (entrypoint.includes('vscode')) return 'vscode';
  if (entrypoint === 'cli') return 'terminal';
  if (entrypoint.startsWith('sdk')) return 'sdk';
  return entrypoint;
}

/**
 * Whether a transcript's model is the one the session already has. SessionStart can name it with
 * a suffix the transcript leaves out ("claude-opus-5-5[1m]"), which is worth keeping.
 */
/** Two carries of manager tokens (managerUsage.ts) hold the same. */
function sameCarry(a: Record<string, number> | undefined, b: Record<string, number> | undefined): boolean {
  const ka = Object.keys(a ?? {});
  return ka.length === Object.keys(b ?? {}).length && ka.every((k) => a![k] === b?.[k]);
}

function sameModel(known: unknown, latest: string): boolean {
  return typeof known === 'string' && (known === latest || known.startsWith(`${latest}[`));
}

export function subagentAgentId(session: SessionRecord, subagentId: string): string {
  return `${session.agentId}/${subagentId}`;
}

export function planHook(
  input: HookInput,
  existing: SessionRecord | null,
  runningSubagents: SubagentRecord[],
  ctx: PlanContext,
): Plan {
  const now = ctx.now.toISOString();
  const event = input.hook_event_name;
  const sid = input.session_id;
  const isNew = !existing || event === 'SessionStart';

  // ---- The session record ----
  const cwd = input.cwd ?? existing?.cwd ?? '.';
  const project = existing && !isNew ? existing.project : ctx.project(cwd);
  const title = input.session_title?.trim();
  let session: SessionRecord;
  let sessionChanged = false;
  if (isNew) {
    session = {
      sessionId: sid,
      agentId: `${ctx.machine}/claude/${sid}`,
      name: title || existing?.name || `${project}-${sid.slice(0, 4)}`,
      project,
      cwd,
      pid: ctx.claudePid ?? existing?.pid ?? null,
      ...(ctx.claudePid ? { pidAt: now } : existing?.pidAt ? { pidAt: existing.pidAt } : {}),
      startedAt: existing?.startedAt ?? now,
      endedAt: null,
      // Only a console session's own: one in VS Code may have inherited another's.
      ...(ctx.launch && surface(ctx.entrypoint) === 'terminal' ? { launch: ctx.launch } : {}),
      details: {
        sessionId: sid,
        model: input.model ?? existing?.details.model ?? null,
        surface: surface(ctx.entrypoint),
        branch: ctx.branch(cwd),
        folder: cwd,
        permissionMode: input.permission_mode ?? null,
      },
    };
    sessionChanged = true;
  } else {
    session = { ...existing };
    if (title && title !== session.name) {
      session.name = title;
      sessionChanged = true;
    }
    if (session.endedAt && event !== 'SessionEnd') {
      session.endedAt = null; // a resumed session is running again
      sessionChanged = true;
    }
  }

  // ---- Story, task and prompt (context.ts) ----
  const main = !input.agent_id;
  let context = ctx.context;
  let modelChanged = false;
  const testLogs: { id: string; log: string }[] = [];
  const what: Pick<ReportInput, 'story' | 'task' | 'prompt' | 'turn' | 'result' | 'workType' | 'usage' | 'context' | 'start' | 'compactions' | 'managerUsage' | 'breakdown' | 'loop' | 'loopEnd' | 'engine' | 'tests' | 'connectors' | 'artifacts' | 'work'> = {};
  // A run of a loop (agentctl loop run): what this request uses and finishes counts for the loop.
  // The event that ends the request still carries it, since it carries the request's tokens.
  const loop = ctx.context.loop?.id;
  // The run's request ends with Stop, which drops the loop: a notice that comes while it's still
  // here came in the middle of the request, so the request, and its run, go on.
  const midRunNotice = Boolean(main && loop) && event === 'UserPromptSubmit' && isTaskNotice(input.prompt);
  if (main && loop) {
    what.loop = loop;
    if (LOOP_END_EVENTS.has(event) && !midRunNotice) {
      // What the session and its sub-agents do after it still counts for the loop for a while (loopAfterRun).
      const ran = context.loopRan;
      context = { ...context, loop: undefined, ...(ran && ran.id === loop ? { loopRan: { ...ran, endedAt: now } } : {}) };
    }
  }
  if (main && input.transcript_path) {
    // The count starts where the last one ended, in this transcript. A (re)started session starts
    // counting from now; a compacted one carries on.
    const sameFile = context.usagePath === input.transcript_path;
    const restart = event === 'SessionStart' && input.source !== 'compact';
    if (restart || !sameFile || USAGE_EVENTS.has(event)) {
      // What the manager itself costs is counted alongside: what it left in the context carries on.
      const fresh = restart || !sameFile;
      const manager = { sectionTokens: ctx.instructionsTokens?.(cwd) ?? 0, carry: fresh ? {} : (context.managerCarry ?? {}), step: fresh ? null : (context.managerStep ?? null) };
      const read = ctx.usage(input.transcript_path, fresh ? undefined : context.usageOffset, false, manager, fresh ? null : context.breakdown);
      if (read) {
        if (read.offset !== context.usageOffset || !sameFile) context = { ...context, usagePath: input.transcript_path, usageOffset: read.offset };
        const carry = read.manager ? read.manager.carry : fresh ? undefined : context.managerCarry;
        if (!sameCarry(carry, context.managerCarry)) context = { ...context, managerCarry: carry };
        const step = read.manager ? (read.manager.step ?? null) : fresh ? undefined : context.managerStep;
        if (JSON.stringify(step ?? null) !== JSON.stringify(context.managerStep ?? null)) context = { ...context, managerStep: step };
        if (read.usage.length) what.usage = read.usage;
        if (read.context) what.context = read.context;
        if (read.start) what.start = read.start;
        if (read.compactions?.length) what.compactions = read.compactions;
        if (read.breakdown) context = { ...context, breakdown: read.breakdown.state };
        if (read.usage.length && read.breakdown?.parts.length) what.breakdown = read.breakdown.parts;
        if (read.manager?.usage) what.managerUsage = read.manager.usage;
        if (read.connectors?.length) what.connectors = read.connectors;
        if (read.artifacts?.length) what.artifacts = read.artifacts;
        if (read.work) what.work = read.work;
        if (read.tests?.length) {
          what.tests = read.tests.map(({ log: _log, ...run }) => run);
          testLogs.push(...read.tests.map((r) => ({ id: r.id, log: r.log })));
        }
        // What the latest reply ran at, so a loop's runs show the model and effort they really used.
        if (read.usage.length && read.model) what.engine = { model: read.model, effort: read.effort ?? null };
        // The model can change mid-session (/model): report the one the latest reply used.
        if (read.model && !sameModel(session.details.model, read.model)) {
          session = { ...session, details: { ...session.details, model: read.model } };
          sessionChanged = true;
          modelChanged = true;
        }
      }
    }
  }
  // A command of this request (or a sub-agent's) that may commit: only then is a new HEAD its work.
  if (event === 'PreToolUse' && !context.committing && mayCommit(input.tool_name ?? '', input.tool_input)) {
    context = { ...context, committing: true };
  }
  let mayHaveCommitted = false;
  if (main && !PLAIN_EVENTS.has(event)) {
    let transcript: TranscriptInfo | null = null;
    const read = () => (transcript ??= ctx.transcript(input.transcript_path));

    if (event === 'UserPromptSubmit' && !midRunNotice) {
      // A new prompt starts a new request and task: drop the task agentctl pinned for the last,
      // and note HEAD, so Stop can tell whether this request made a commit.
      context = { ...context, task: undefined, headAtPrompt: ctx.head(cwd) ?? undefined, reported: undefined, committing: undefined };
      if (ctx.sendPrompts) what.prompt = promptText(input.prompt);
      what.task = context.todo ?? null;
      what.turn = 'start';
    }
    if (event === 'Stop') {
      what.turn = 'end';
      // Committed but didn't send a report with agentctl done: build one from the commit. HEAD
      // moving isn't enough: in a checkout shared with other agents, it's often their commit.
      const head = context.headAtPrompt !== undefined && !context.reported ? ctx.head(cwd) : null;
      if (head && head !== context.headAtPrompt) {
        const commit = context.committing ? ctx.commit(cwd, input.transcript_path, context.headAtPrompt) : null;
        if (commit) what.result = resultFrom(commit, input.last_assistant_message);
        // Its commits go to the tasks they name even when none was found as its own (git ran quietly).
        mayHaveCommitted = Boolean(context.committing);
        context = { ...context, headAtPrompt: head, reported: true, committing: undefined };
      }
      // A run of a loop that agentctl loop end didn't end: the final message's "Run:" or "Idle:"
      // line ends it, with that line for the person (runEnd.ts).
      if (what.loop && context.loopEnded !== what.loop) {
        const end = runEndFrom(input.last_assistant_message);
        if (end) what.loopEnd = end;
      }
    }
    if (event === 'PreToolUse') {
      const todo = taskFromTool(input.tool_name ?? '', input.tool_input);
      if (todo !== undefined && todo !== (context.todo ?? null)) context = { ...context, todo: todo ?? undefined };
      const task = context.task ?? context.todo ?? read().narration;
      if (task) what.task = task;
    }
    const title = input.session_title?.trim() || read().title;
    const story = context.story ?? storyFrom(ctx.branch(cwd), title);
    if (story) what.story = story;
    if (context.workType) what.workType = context.workType;
  }

  const base = (): ReportInput => ({
    agentId: session.agentId,
    kind: 'claude-code',
    machine: ctx.machine,
    name: session.name,
    project: session.project,
    instructionsVersion: INSTRUCTIONS_VERSION,
    at: now,
    // A session seen for the first time sends everything the manager needs to show it.
    ...(isNew ? { parentId: null, details: session.details } : modelChanged ? { details: { model: session.details.model } } : {}),
  });
  const sessionReport = (state: ReportedState, activity: string, coalesce = false): PlannedReport => ({
    report: { ...base(), state, activity, ...what },
    coalesce,
  });
  const subReport = (subagentId: string, agentType: string | undefined, state: ReportedState, activity: string, coalesce = false): PlannedReport => ({
    report: {
      agentId: subagentAgentId(session, subagentId),
      kind: 'claude-code',
      machine: ctx.machine,
      name: agentType || 'sub-agent',
      project: session.project,
      parentId: session.agentId,
      instructionsVersion: INSTRUCTIONS_VERSION,
      state,
      activity,
      at: now,
    },
    coalesce,
  });

  const plan: Plan = { session, sessionChanged, reports: [], ensureDaemon: isNew };
  // What agentctl done and loop end did for imported task folders, now that the request does it.
  if (what.result || mayHaveCommitted || (what.loopEnd && !what.loopEnd.idle)) plan.syncTasks = true;
  if (context !== ctx.context) plan.context = context;

  switch (event) {
    case 'SessionStart': {
      if (input.source === 'compact') {
        // Auto-compaction happens mid-request in long runs (such as /loop): the session carries
        // on, so no state. Idle here would mark its request as cut off.
        plan.reports.push({ report: { ...base(), activity: 'Compacted its conversation', ...what }, coalesce: false });
        break;
      }
      const source = input.source && input.source !== 'startup' ? ` (${input.source})` : '';
      plan.reports.push(sessionReport('idle', `Session started${source}`));
      break;
    }
    case 'UserPromptSubmit':
      plan.reports.push(sessionReport('working', midRunNotice ? 'A background task finished' : 'Working on your prompt'));
      plan.ensureDaemon = true;
      break;
    case 'PreToolUse': {
      const { activity, waiting } = describeTool(input.tool_name ?? 'a tool', input.tool_input);
      const state: ReportedState = waiting ? 'waiting' : 'working';
      plan.reports.push(
        input.agent_id
          ? subReport(input.agent_id, input.agent_type, state, activity, !waiting)
          : sessionReport(state, activity, !waiting),
      );
      break;
    }
    case 'Notification': {
      const type = input.notification_type ?? '';
      if (WAITING_NOTIFICATIONS.has(type)) {
        plan.reports.push(sessionReport('waiting', input.message?.trim() || input.title?.trim() || 'Waiting for you'));
      } else if (IDLE_NOTIFICATIONS.has(type)) {
        plan.reports.push(sessionReport('idle', 'Waiting for your next prompt'));
      }
      break;
    }
    case 'Stop':
      plan.reports.push(sessionReport('idle', 'Finished its turn'));
      break;
    case 'StopFailure':
      plan.reports.push(sessionReport('failed', `Stopped by an API error (${input.error ?? 'unknown'})`));
      break;
    case 'SubagentStart':
      if (input.agent_id) {
        plan.subagentStart = { agentId: subagentAgentId(session, input.agent_id), subagentId: input.agent_id, agentType: input.agent_type ?? 'sub-agent', startedAt: now };
        plan.reports.push(subReport(input.agent_id, input.agent_type, 'working', 'Started'));
      }
      break;
    case 'SubagentStop':
      if (input.agent_id) {
        plan.subagentStop = input.agent_id;
        const stopped = subReport(input.agent_id, input.agent_type, 'stopped', 'Finished');
        const read = ctx.usage(input.agent_transcript_path, 0, true);
        if (read?.usage.length) stopped.report.usage = read.usage;
        if (read?.start) stopped.report.start = read.start;
        if (read?.compactions?.length) stopped.report.compactions = read.compactions;
        if (read?.usage.length && read.breakdown?.parts.length) stopped.report.breakdown = read.breakdown.parts;
        if (read?.connectors?.length) stopped.report.connectors = read.connectors;
        if (read?.artifacts?.length) stopped.report.artifacts = read.artifacts;
        if (read?.tests?.length) {
          stopped.report.tests = read.tests.map(({ log: _log, ...run }) => run);
          testLogs.push(...read.tests.map((r) => ({ id: r.id, log: r.log })));
        }
        if (loop) stopped.report.loop = loop;
        if (read?.model) stopped.report.details = { model: read.model };
        plan.reports.push(stopped);
      }
      break;
    case 'SessionEnd':
      session.endedAt = now;
      plan.sessionChanged = true;
      plan.ensureDaemon = false;
      plan.reports.push(sessionReport('stopped', END_REASONS[input.reason ?? ''] ?? 'Session ended'));
      for (const sub of runningSubagents) plan.reports.push(subReport(sub.subagentId, sub.agentType, 'stopped', 'Session ended'));
      break;
    default:
      if (isNew) plan.reports.push(sessionReport('working', 'Working'));
  }
  if (testLogs.length) plan.testLogs = testLogs;
  return plan;
}

/** A loop run this long ago still counts as this session's loop. */
const LOOP_RAN_KEPT_MS = 3 * 86_400_000;

/**
 * After a compaction, the reminder for a session that runs a loop: summaries tend to drop the
 * report-each-run step, and then the Loops tab sees a stall that isn't one. Null otherwise.
 */
export function compactLoopReminder(context: SessionContext, now: Date): string | null {
  const ran = context.loopRan;
  if (!ran || now.getTime() - Date.parse(ran.at) > LOOP_RAN_KEPT_MS) return null;
  const name = ran.name.replace(/"/g, "'");
  const every = ran.every && /^[\dhmd]+$/.test(ran.every) ? ` --every ${ran.every}` : '';
  return (
    `Agent Manager Delux: this session runs the loop "${name}", and its conversation was just summarised. ` +
    `Keep reporting every run of it, as before: start each firing (a scheduled wake-up, or a wake from a background job you started) with ` +
    `agentctl loop run "${name}"${every} and do what it prints, name a status with agentctl loop status, and end it with a line of its own in your final message: "Run: <what it did>", or "Idle: <why>". ` +
    `Keep its schedule going. Without the reports, the Loops tab shows the loop as stalled.`
  );
}

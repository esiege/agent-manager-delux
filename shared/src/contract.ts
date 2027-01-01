// The data contract shared by the API, the web UI and the reporter.
// Spec: Docs/Spec-v2.md, "Reporting API".

import type { ReleaseTask, TaskPriority, TaskSummary } from './tasks';

export const API_BASE = '/api/v1';

/** Bump when Docs/instructions.md changes in a way agents must act on (I-05). */
export const INSTRUCTIONS_VERSION = 60;
/** When the instructions and agentctl last changed. web/public/update.md shows the same date. */
export const INSTRUCTIONS_UPDATED = '2027-01-01';

export const AGENT_KINDS = ['claude-code', 'openclaw', 'service', 'other'] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

/** States an agent can report. "lost" is never reported: the manager derives it from silence. */
export const REPORTED_STATES = ['working', 'waiting', 'idle', 'stopped', 'failed'] as const;
export type ReportedState = (typeof REPORTED_STATES)[number];
export type AgentState = ReportedState | 'lost';

/**
 * A turn is one request: it starts with a prompt and ends when the agent finishes, fails, or is
 * cut off. "interrupted" means it never finished: a new prompt came first, or the session closed.
 * A turn still "running" on an agent that went Lost was cut off too; see unfinishedReason().
 */
export const TURN_OUTCOMES = ['running', 'finished', 'failed', 'interrupted'] as const;
export type TurnOutcome = (typeof TURN_OUTCOMES)[number];

/**
 * What an alert subscription can be told about. "unfinished": interrupted, or lost mid-request.
 * "blocker": an agent asked for feedback (the name is from when the Feedback tab was Blockers;
 * saved subscriptions hold it, so it stays).
 */
export const ALERT_EVENTS = ['finished', 'waiting', 'failed', 'unfinished', 'blocker'] as const;
export type AlertEvent = (typeof ALERT_EVENTS)[number];

/**
 * Where alerts go. ntfy (https://ntfy.sh) is free: the phone app shows them like texts. Email goes
 * through Azure Communication Services; feedback emails can be answered from the email.
 */
export const ALERT_CHANNELS = ['ntfy', 'email'] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

/**
 * The kinds of work the Reporting tab breaks time and tokens down by. Agents name theirs with
 * `agentctl story --type`; work that doesn't say is sorted by workType() in work.ts.
 */
export const WORK_TYPES = [
  'feature',
  'bugfix',
  'testing',
  'refactor',
  'infra',
  'docs',
  'level-design',
  'game-design',
  'writing',
  'art',
  'community',
  'planning',
  'other',
] as const;
export type WorkType = (typeof WORK_TYPES)[number];

export const LIMITS = {
  reportBytes: 64 * 1024,
  heartbeatAgents: 500,
  idLength: 200,
  nameLength: 120,
  activityLength: 500,
  storyLength: 300,
  taskLength: 300,
  promptLength: 2000,
  resultTitleLength: 200,
  resultSummaryLength: 8000,
  resultChecks: 12,
  resultCheckLength: 300,
  messageLength: 8000,
  /** A message the owner sends to an agent from the UI. */
  agentMessageLength: 4000,
  linkLength: 2000,
  /** Models in one report's token usage. */
  usageModels: 10,
  /** Sources (the CLAUDE.md section, agentctl commands) in one report's managerUsage. */
  managerSources: 40,
  perfBytes: 512 * 1024,
  perfSamplesPerCall: 500,
  /** Custom numbers on one performance sample. */
  perfMetrics: 32,
  perfMetricNameLength: 60,
  /** Single slow frames in one call, and the worst of them kept on a session. */
  perfHitchesPerCall: 200,
  perfHitchesKept: 50,
  /** Logged errors in one call, and the distinct messages kept on a session (the first ones). */
  perfErrorsPerCall: 100,
  perfErrorsKept: 30,
  perfErrorMessageLength: 1000,
  /** A crash's one-line reason, and its callstack. */
  perfCrashReasonLength: 1000,
  perfCrashCallstackLength: 16000,
  /** The tail of the game's log kept with a crash, and its breadcrumbs. */
  crashLogLength: 32000,
  crashBreadcrumbs: 100,
  crashBreadcrumbLength: 300,
  /** An Unreal crash report upload, minidump included. */
  crashUploadBytes: 64 * 1024 * 1024,
  machineNameLength: 40,
  perfScenesKept: 50,
  /** A feedback request's one-line title, and its Markdown body. */
  feedbackTitleLength: 200,
  feedbackBodyLength: 8000,
  feedbackQuestions: 8,
  feedbackPromptLength: 500,
  feedbackOptions: 8,
  feedbackOptionLength: 200,
  feedbackOptionDetailLength: 500,
  feedbackRatingMax: 10,
  /** The owner's answer to one text question, and their note. */
  feedbackAnswerLength: 4000,
  /** A note the agent sends with a status. */
  feedbackStatusNoteLength: 1000,
  /** Requests closed in one go from the Feedback tab's Auto-close. */
  feedbackCloseMany: 500,
  /** Pictures, clips and sounds on one request. */
  feedbackMedia: 12,
  feedbackImageBytes: 25 * 1024 * 1024,
  /** Videos and sounds. */
  feedbackClipBytes: 25 * 1024 * 1024,
  /** A tag that groups requests, such as a release ("v0.20.0"). */
  feedbackGroupLength: 80,
  /** A caption under a picture, clip or sound. */
  feedbackCaptionLength: 300,
  /** A note under one question. */
  feedbackQuestionNoteLength: 2000,
  /** Files the owner attaches to an answer: high enough not to be felt, only a guard on the stored request. */
  feedbackAnswerMedia: 100,
  /** A release: its version ("v0.20.0"), its name, its change notes (Markdown) and the agent's comments. */
  releaseVersionLength: 80,
  releaseTitleLength: 200,
  releaseNotesLength: 20000,
  releaseCommentLength: 4000,
  /** Extra links on a release (downloads, store pages), and each one's label. */
  releaseLinks: 8,
  releaseLinkLabelLength: 80,
  /** Screenshots on a release (pictures, up to feedbackImageBytes each). */
  releaseScreenshots: 6,
  /** Playtest notes saved on a release at once. */
  releaseNotesPerSave: 20,
  /** A loop: its name, its instructions (Markdown), a comment on it and the one-line note that ends a run. */
  loopNameLength: 80,
  loopInstructionsLength: 20000,
  loopCommentLength: 4000,
  loopNoteLength: 500,
  /** The latest runs, finished work and comments kept on a loop; the counts carry on. */
  loopRunsKept: 40,
  /** Steps kept on a loop's latest cadence change. */
  loopCadenceStepsKept: 8,
  /** Reviews kept on a loop, answered or not. */
  loopReviewsKept: 5,
  /** One point, summary or answer in a review. */
  loopReviewTextLength: 3000,
  /** Points in each part of a review. */
  loopReviewItems: 8,
  /** Suggestions in a review: the ones most worth doing. */
  loopReviewSuggestions: 7,
  /** File references on one point. */
  loopReviewRefs: 10,
  loopReviewRefLength: 300,
  loopResultsKept: 40,
  loopCommentsKept: 60,
  /** What a loop says it's doing now, a short category: "Build", "Tests", "Locked". */
  loopStatusLength: 60,
  /** Days of totals kept on a loop, and the distinct statuses counted in one day. */
  loopDaysKept: 62,
  loopStatusesPerDay: 30,
  loopSegmentsKept: 40,
  loopJobsKept: 60,
  /** Tasks queued for a loop at once (Loop.queue): its next few, in order. */
  loopQueue: 3,
  /** What the person can overload a loop's queue to, adding past loopQueue from its card. */
  loopQueueMost: 10,
  /** The name of a lock a job or a Locked status waits for: the process they take turns at ("unreal build"). */
  lockNameLength: 40,
  loopInstructionsKept: 30,
  /** Permission prompts a session can be stopped on at once; a tool's name; a question dialog's questions and options. */
  permissionsKept: 8,
  permissionToolLength: 120,
  permissionQuestions: 4,
  permissionOptions: 8,
} as const;

/** Owner calls that change something must carry this header, which another site can't add (CSRF). */
export const OWNER_WRITE_HEADER = 'x-agent-manager-owner';

/** An agent with no report or heartbeat for this long is Lost (R-02). */
export const DEFAULT_LOST_AFTER_SECONDS = 180;
/** Stopped agents stay listed this long (Goal 1). */
export const RECENT_DAYS = 7;

// ---- What agents send ----

/** POST /api/v1/report */
export interface ReportInput {
  agentId: string;
  kind: AgentKind;
  machine: string;
  name?: string;
  project?: string | null;
  parentId?: string | null;
  state?: ReportedState;
  activity?: string | null;
  /** The story or goal the agent is on: a ticket and its title when there is one, else a summary. */
  story?: string | null;
  /** The story was named just now (agentctl story), not resent by a hook: a loop run is credited with its task. */
  storySet?: boolean;
  /** The technical step it is on now. */
  task?: string | null;
  /** The person's latest prompt to it. */
  prompt?: string | null;
  /** "start" when a prompt starts a new request, "end" when the agent finishes it. */
  turn?: 'start' | 'end';
  /** The report of finished work (see WorkResult). */
  result?: WorkResultInput;
  /** The loop (its id, from POST /api/v1/loops/run) this work is a run of: its tokens and finished work count for the loop. */
  loop?: string;
  /**
   * The end of that run, from the agent's final message (a "Run: ..." or "Idle: ..." line), sent
   * with the end of its request: the run ends as `agentctl loop end` would end it, without the request
   * that call costs. Only with `loop` and `turn: "end"`.
   */
  loopEnd?: LoopRunEnd;
  /** The kind of work the agent is doing, for the Reporting tab. */
  workType?: WorkType | null;
  /** Tokens used since the agent's last report that carried usage, one entry per model. */
  usage?: TokenUsage[];
  /** The model and effort its latest reply ran at, read from the transcript with the usage. */
  engine?: RunEngine;
  /** What its first request held, with the report that first counts it (startup.ts). */
  start?: import('./startup').SessionStart;
  /** How many tokens its conversation holds, as of its latest reply. */
  context?: number;
  /** The times its conversation (or, from a sub-agent, that one's) was compacted since its last report. */
  compactions?: Compaction[];
  /** What Agent Manager Delux itself cost in that usage, read from the transcript with it. */
  managerUsage?: ManagerUsage;
  /** What that usage was, piece by piece (the Token usage subtab), read from the transcript with it. */
  breakdown?: import('./tokenBreakdown').TokenBreakdown[];
  /** Test runs the agent made since its last report (the Tests tab), read from the transcript with the usage. */
  tests?: import('./testRuns').TestRunInput[];
  /** Skills and MCP servers it used since its last report (the Connectors tab), read from the transcript with the usage. */
  connectors?: import('./connectors').ConnectorUseInput[];
  /** Claude artifacts it published since its last report (the Artifacts tab), read from the transcript with the usage. */
  artifacts?: import('./artifacts').ArtifactInput[];
  /** Steps, tool calls and tool errors since its last report that carried usage, read with it. */
  work?: import('./connectors').RequestWork;
  link?: string | null;
  /** A permission prompt or question the session is stopped on now, which the owner can resolve from the UI. */
  permission?: PermissionAsk;
  /** The id of a prompt that is over: answered in the session itself. A waiting session with no other prompt goes on. */
  permissionOver?: string;
  details?: Record<string, unknown>;
  /** How long silence means Lost. Agents that heartbeat rarely raise it. */
  lostAfterSeconds?: number;
  instructionsVersion?: number;
  /** When it happened, ISO 8601. Defaults to when the manager received it. */
  at?: string;
  /** Validate without storing (R-04). */
  test?: boolean;
}

/** A conversation summarised to a smaller one: its tokens before and after. */
export interface Compaction {
  at: string;
  from: number;
  /** Null when Claude Code didn't say. */
  to: number | null;
}

/** POST /api/v1/heartbeat: the agents of one kind still alive on one machine. */
export interface HeartbeatInput {
  machine: string;
  kind: AgentKind;
  agentIds: string[];
  at?: string;
  /** Sent by agentctl 6 and later: which agentctl is running, and how its last self-update went. */
  agentctl?: AgentctlState;
  /** What this PC did with the project settings it was sent (projectSettings.ts). */
  projectSettings?: import('./projectSettings').ProjectSettingsAck[];
  /** How busy the PC is now: CPU, memory, GPU and disks. Missing from older agentctl. */
  system?: SystemUsage;
  /** What its sessions saw of their subscriptions' limits since the beat before (status line and usage-limit stops). */
  subscriptions?: import('./subscriptions').SubscriptionUsageReport[];
  /** The accounts' user variables saved on this PC (CLAUDE_SUB_*), by name only: never a value. Missing from older agentctl. */
  tokens?: string[];
  /** A fingerprint of the account this PC's own Claude Code sign-in is (main on this PC): never the id, name or email. Missing when signed out, or from older agentctl. */
  signIn?: string;
  /** The Claude Code this PC runs, and how its last update went. Missing from older agentctl. */
  claudeCode?: import('./claudeReleases').ClaudeCodeState;
  /** Whether a Jev key is saved on this PC (jev.ts): never the key. Missing from older agentctl. */
  jev?: boolean;
  test?: boolean;
}

/** A PC's CPU, memory, GPU and disk use, measured by its heartbeat (reporter/src/system.ts). */
export interface SystemUsage {
  /** When it was measured, ISO 8601. */
  at: string;
  cpu: {
    /** Over a one-second sample, 0 to 100. */
    percent: number;
    cores: number;
    model: string;
    /**
     * The span uses covers: since the heartbeat before (about a minute), and the CPU's use over it,
     * 0 to 100. Missing from older agentctl, and from a heartbeat's first reading.
     */
    span?: { seconds: number; percent: number };
    /** What used the CPU over span, from the process list (reporter/src/cpu.ts), busiest first by kind. */
    uses?: CpuUse[];
  };
  memory: {
    usedBytes: number;
    totalBytes: number;
    /**
     * Memory the programs have committed (asked for), whether it sits in RAM, compressed or in the
     * page file, and the most there can be: RAM plus the page file. Windows only.
     */
    commit?: { usedBytes: number; limitBytes: number };
    /** What uses it, from the process list (reporter/src/memory.ts), largest first by kind. Missing from older agentctl. */
    uses?: MemoryUse[];
  };
  /** The busiest GPU engine, as Task Manager shows it; null when it couldn't be read. Missing with no GPU found. */
  gpu?: { percent: number | null; names: string[]; memUsedBytes?: number; memTotalBytes?: number };
  /** Its fixed drives. */
  disks: { name: string; usedBytes: number; totalBytes: number }[];
}

export const MEMORY_USE_KINDS = ['session', 'app', 'rest'] as const;
/** session: a Claude Code session and every process it started; app: one program's processes; rest: the smaller programs together. */
export type MemoryUseKind = (typeof MEMORY_USE_KINDS)[number];

/** One thing using a PC's memory, as its heartbeat measured it. */
export interface MemoryUse {
  kind: MemoryUseKind;
  /** The program's process name (without .exe), or the session's name. */
  name: string;
  /** A session's agent id and project. */
  agentId?: string;
  project?: string;
  processes: number;
  /** In RAM now: the working set (RSS on macOS and Linux). */
  ramBytes: number;
  /** Committed (private bytes): what it asked for, in RAM, compressed or in the page file. Windows only. */
  committedBytes?: number;
  /** A session's processes by program, largest first: Claude Code itself, its shells, tools and what they started. */
  parts?: MemoryPart[];
}

export interface MemoryPart {
  name: string;
  processes: number;
  ramBytes: number;
  committedBytes?: number;
}

/** At most this many uses per heartbeat: the sessions, then the biggest programs. */
export const MEMORY_USES_MAX = 60;
/** At most this many parts per session. */
export const MEMORY_PARTS_MAX = 4;

/** One thing using a PC's CPU over a heartbeat's span: its kinds are a memory use's. */
export interface CpuUse {
  kind: MemoryUseKind;
  /** The program's process name (without .exe), or the session's name. */
  name: string;
  /** A session's agent id and project. */
  agentId?: string;
  project?: string;
  processes: number;
  /** Its share of the whole PC's CPU (every core), 0 to 100. */
  percent: number;
  /** A session's processes by program, busiest first. */
  parts?: CpuPart[];
}

export interface CpuPart {
  name: string;
  processes: number;
  percent: number;
}

/** At most this many CPU uses per heartbeat: the sessions, then the busiest programs. */
export const CPU_USES_MAX = 40;
/** At most this many parts per session. */
export const CPU_PARTS_MAX = 4;

/** The agentctl a PC runs, as its heartbeat tells it. */
export interface AgentctlState {
  /** SHA-256 of the running agentctl.js, in hex. Equal to the deployed one's when up to date. */
  sha256: string;
  /** False when the person turned self-updates off on this PC (agentctl install --no-auto-update). */
  autoUpdate: boolean;
  /** True when messages are on (agentctl install --allow-messages): it may open sessions the owner asks for. Missing from older agentctl. */
  messages?: boolean;
  /** True when approvals are on (agentctl install --allow-approvals): the owner resolves its sessions' prompts from the site. Missing from older agentctl. */
  approvals?: boolean;
  /** The last self-update it tried, if any. */
  update?: AgentctlUpdateAttempt;
}

export const AGENTCTL_UPDATE_STATUSES = ['updating', 'updated', 'failed'] as const;
export type AgentctlUpdateStatus = (typeof AGENTCTL_UPDATE_STATUSES)[number];

export interface AgentctlUpdateAttempt {
  /** The update request it acted on: its requestedAt. */
  requestedAt: string;
  /** The agentctl it was updating to. */
  sha256: string;
  status: AgentctlUpdateStatus;
  at: string;
  /** Why it failed, in one line. */
  error?: string;
  /** How many times this PC has tried this request's agentctl (1 when left out). */
  tries?: number;
}

/** A failed self-update is tried again this long after its last try... */
export const UPDATE_RETRY_MS = 15 * 60_000;
/** ...up to this many tries in all for one request and agentctl. */
export const UPDATE_TRIES = 3;

/** Whether a PC should try again the update that it tried last and that failed. */
export function updateRetryDue(attempt: AgentctlUpdateAttempt, now: Date): boolean {
  return attempt.status === 'failed' && (attempt.tries ?? 1) < UPDATE_TRIES && now.getTime() - Date.parse(attempt.at) >= UPDATE_RETRY_MS;
}

/** The owner's "Auto-update all PCs": every PC with self-updates on moves to the agentctl deployed then. */
export interface AgentctlUpdateRequest {
  requestedAt: string;
  /** The deployed agentctl.js the PCs should run. */
  sha256: string;
  by: string;
  /** Auto-update: the PCs move to every agentctl deployed after this too, without another press. */
  auto?: boolean;
}

/** POST /api/v1/agentctl/update, as the owner: update now; `auto` turns auto-update on or off (on also updates now). */
export interface AgentctlUpdateInput {
  auto?: boolean;
}

/** What the manager knows about one PC's agentctl, from its heartbeats. */
export interface MachineRecord {
  machine: string;
  kind: AgentKind;
  beatAt: string;
  agentctl: AgentctlState;
  /** When the manager first heard it run this agentctl. Missing on PCs last heard from before this was kept. */
  agentctlSince?: string;
  /** Its CPU, memory, GPU and disk use at its last heartbeat. Missing from older agentctl. */
  system?: SystemUsage;
  /** The accounts' user variables saved on it (CLAUDE_SUB_*), by name, at its last heartbeat. Missing from older agentctl. */
  tokens?: string[];
  /** A fingerprint of its own Claude Code sign-in, at its last heartbeat (HeartbeatInput.signIn). */
  signIn?: string;
  /** When its sign-in was last seen to be another account than before: what it saw of main until then was the other one's. */
  signInAt?: string;
  /** The owner's latest ask to turn approvals on here, and how it went. */
  approvalsAsk?: ApprovalsAsk;
  /** The Claude Code it runs, at its last heartbeat. Missing from older agentctl. */
  claudeCode?: import('./claudeReleases').ClaudeCodeState;
  /** A Jev key is saved on it (jev.ts), at its last heartbeat. */
  jev?: boolean;
}

export const APPROVALS_ASK_STATUSES = ['asked', 'opened', 'on', 'declined', 'failed'] as const;
/** asked: waiting for the PC's heartbeat; opened: its window asks there; on, declined, failed: its answer. */
export type ApprovalsAskStatus = (typeof APPROVALS_ASK_STATUSES)[number];

/**
 * The owner asked a PC to turn approvals on. The PC opens a window that asks whoever is at it,
 * and only a Y there turns them on: the site can't turn them on by itself.
 */
export interface ApprovalsAsk {
  askedAt: string;
  by: string;
  status: ApprovalsAskStatus;
  /** When the status last changed. */
  at: string;
  /** Why it failed, in one line. */
  reason?: string;
}

/** POST /api/v1/agentctl/approvals, as the owner. */
export interface ApprovalsAskInput {
  machine: string;
}

export interface ApprovalsAskResponse {
  ok: true;
  ask: ApprovalsAsk;
}

/** POST /api/v1/agentctl/approvals-ack, with a machine key: the PC's word on an ask. */
export interface ApprovalsAckInput {
  machine: string;
  askedAt: string;
  status: Exclude<ApprovalsAskStatus, 'asked'>;
  reason?: string;
}

/** GET /api/v1/agentctl, as the owner: the deployed agentctl, the update request, and every PC. */
export interface AgentctlStatusResponse {
  now: string;
  /** SHA-256 of the agentctl.js deployed with this API. Null in development builds. */
  latest: string | null;
  request: AgentctlUpdateRequest | null;
  machines: (MachineRecord & { upToDate: boolean })[];
  /** Nicknames for machines, as on GET /api/v1/machine-names. */
  machineNames: Record<string, string>;
}

/** POST /api/v1/agentctl/update, as the owner. */
export interface AgentctlUpdateResponse {
  ok: true;
  request: AgentctlUpdateRequest;
}

/** The report an agent gives when it finishes a piece of work. */
export interface WorkResultInput {
  /** A short name for the work: the commit's subject when it committed. */
  title: string;
  /** What was done, in Markdown. */
  summary: string;
  /** Acceptance steps: what the person should see now, one short line each. */
  checks?: string[];
  /** The prompt it answers. Defaults to the agent's current prompt. */
  prompt?: string | null;
  commit?: string | null;
  /** A web link to the commit, such as https://github.com/<owner>/<repo>/commit/<sha>. */
  commitUrl?: string | null;
  branch?: string | null;
  /** Whether the commit is on the remote yet; the link only works once it is. */
  pushed?: boolean | null;
}

/** Tokens one model used. The counts don't overlap: `input` leaves out cache reads and writes. */
export interface TokenUsage {
  model: string;
  /** Input tokens not read from or written to the cache. */
  input: number;
  output: number;
  /** Input tokens written to the cache, all lifetimes. */
  cacheWrite: number;
  /** The part of cacheWrite written for an hour, which costs more than the 5-minute default. */
  cacheWrite1h: number;
  cacheRead: number;
}

/**
 * Tokens a session spent on Agent Manager Delux itself, estimated from its transcript (about 4
 * characters a token): the Agent Manager Delux section of CLAUDE.md, which every request reads,
 * and each agentctl command, whose command line the agent writes and whose output joins the
 * context, both read again by every later request until the session is compacted.
 */
export interface ManagerUsage {
  /** The model of the requests counted, if known. */
  model: string | null;
  /** Requests (calls to the model) counted: each one read the CLAUDE.md section again. */
  requests: number;
  /** "instructions" for the CLAUDE.md section, else an agentctl command ("done", "loop run"). */
  sources: ManagerSourceUsage[];
}

export interface ManagerSourceUsage {
  source: string;
  /** Times the agent ran it; 0 for the instructions. */
  calls: number;
  /** The command lines the agent wrote: output tokens. */
  written: number;
  /** What agentctl printed back, added to the context. */
  added: number;
  /** Read again by later requests (cache reads). For the instructions: the section times the requests. */
  reread: number;
  /**
   * Requests the model made only to carry on after this command, run in a step that ran nothing
   * else: without the manager, they wouldn't be made. Counted by agentctl since 2026-12-07.
   */
  extraRequests?: number;
  /** What those requests read beyond the manager's own text (counted above): the rest of the conversation. */
  extraTokens?: number;
}

/**
 * What a cache read counts for, against a new token, where the app gives a ballpark of cost:
 * "cache reads (calculated)". Every other count leaves cache reads out (totalTokens). One number
 * for every page: the Reporting tab's Cache reads subtab says what it is.
 */
export const CACHE_READ_FACTOR = 0.1;

/** A source of manager usage's new tokens: the command lines the agent wrote and what agentctl printed. */
export const managerNewTokens = (s: ManagerSourceUsage) => s.written + s.added;

/** Its cache reads: its text read again by later requests, and what its extra requests read again. */
export const managerCacheReads = (s: ManagerSourceUsage) => s.reread + (s.extraTokens ?? 0);

/** A ballpark of what a source of manager usage costs: its new tokens and its cache reads (calculated). */
export function managerSourceTokens(s: ManagerSourceUsage): number {
  return managerNewTokens(s) + managerCacheReads(s) * CACHE_READ_FACTOR;
}

// ---- What the manager stores and returns ----

export interface WorkResult {
  title: string;
  summary: string;
  checks: string[];
  prompt: string | null;
  commit: string | null;
  commitUrl: string | null;
  branch: string | null;
  pushed: boolean | null;
  at: string;
}

export interface AgentTurn {
  prompt: string | null;
  startedAt: string;
  endedAt: string | null;
  outcome: TurnOutcome;
  /** Why it didn't finish, in a few words. */
  reason: string | null;
  /** The model and effort its replies ran at, each once, in the order seen. Missing when no report said, and on turns from before these were kept. */
  engines?: RunEngine[];
  /** Keys of the tasks it named so far: in a story set during it, or in work it finished. */
  taskKeys?: string[];
}

// ---- Permission prompts resolved from the UI ----

/** One question of a session's own question dialog (Claude Code's AskUserQuestion). */
export interface PermissionQuestion {
  question: string;
  /** A short label for it. */
  header?: string | null;
  multiSelect?: boolean;
  options: { label: string; description?: string | null }[];
}

/**
 * A permission prompt, or a question, a Claude Code session is stopped on. agentctl sends it when
 * approvals are on for its PC (`agentctl install --allow-approvals`), and holds the prompt open
 * for the owner's decision. Only the tool's name and its own description leave the PC, never its
 * input; a question's text and options do, since they are written for the person.
 */
export interface PermissionAsk {
  /** Made by agentctl, one per prompt. */
  id: string;
  tool: string;
  /** One line: what the tool call is for. */
  summary: string;
  at: string;
  /** The questions, when the session is asking rather than asking permission. */
  questions?: PermissionQuestion[];
}

/** A prompt as the manager keeps it on the agent, with what the owner decided. */
export interface AgentPermission extends PermissionAsk {
  /** Set once the owner decides, until the PC says what happened. */
  decision?: 'allow' | 'deny';
  decidedBy?: string;
  decidedAt?: string;
  /** The message that carries the decision to the PC. */
  messageId?: string;
  /** The feedback request made from its questions, where the owner answers them. */
  feedbackId?: string;
  /** The last decision that didn't reach the prompt, which is still open: what it was and why. */
  missed?: { decision: 'allow' | 'deny'; at: string; reason: string };
}

/** What agentctl hands the waiting prompt; an AgentMessage carries it to the PC. */
export interface PermissionDecision {
  requestId: string;
  behavior: 'allow' | 'deny';
  /** Deny: what the session is told. */
  message?: string;
  /** Allow, for a question: the answer to each, by the question's text. */
  answers?: Record<string, string>;
}

/**
 * POST /api/v1/agents/permission, as the owner: approve or deny a prompt. Approving a question
 * makes a feedback request from it instead, where the owner answers it.
 */
export interface ResolvePermissionInput {
  agentId: string;
  requestId: string;
  action: 'approve' | 'deny';
}

export interface ResolvePermissionResponse {
  agent: Agent;
  /** The feedback request to answer, when the prompt is a question. */
  feedbackId?: string;
}

export interface Agent {
  id: string;
  kind: AgentKind;
  name: string;
  machine: string;
  project: string | null;
  parentId: string | null;
  state: ReportedState;
  activity: string | null;
  story: string | null;
  /** When the story was last named (agentctl story) or changed: a loop run is on its task only when that is during the run. */
  storyAt?: string | null;
  task: string | null;
  prompt: string | null;
  /** When the current prompt was sent. */
  promptAt: string | null;
  /** The latest request and how it ended. */
  turn: AgentTurn | null;
  /**
   * When its session last went idle: a request ended (a scheduled wake-up's too, which has no
   * start), or it started up. A loop run still open after this was lost by its session (lostLoopRun).
   * Missing on agents from before it was kept.
   */
  idleAt?: string | null;
  /** The latest report of finished work. */
  result: WorkResult | null;
  /** The kind of work it last said it was doing. */
  workType?: WorkType | null;
  link: string | null;
  details: Record<string, unknown>;
  /** What its first request held. */
  start?: import('./startup').SessionStart;
  /** Tokens it has used in all, one entry per model, counted from its reports' usage. */
  usageTotals?: TokenUsage[];
  lostAfterSeconds: number;
  instructionsVersion: number | null;
  firstSeen: string;
  lastSeen: string;
  lastReportAt: string;
  endedAt: string | null;
  /** Name of the machine key that last wrote this agent. */
  keyName: string;
  /** The request (its turn.startedAt) a "connection lost" alert went out for, so it goes once. */
  lostAlertFor?: string | null;
  /** When the owner hid it. Hidden agents are left out of every list in the UI. */
  hiddenAt?: string | null;
  /** Permission prompts and questions it is stopped on, oldest first. */
  permissions?: AgentPermission[];
  /** When it began waiting on the person, while it is. */
  waitingAt?: string | null;
  /**
   * The loop it ran last (a session, not a sub-agent) and its latest report in a run of it: its
   * reports outside a run, and its sub-agents', count for that loop for a while (loopAttribution.ts).
   */
  loopRan?: { id: string; at: string } | null;
  /** The Connectors tab's day docs its last finished request counted in, so a correction in the next prompt counts there too. */
  lastRequest?: { ids: string[]; at: string } | null;
}

/** An agent as the UI sees it: with its derived state. */
export interface AgentView extends Agent {
  effectiveState: AgentState;
  runningChildren: number;
}

/** "blocker" is on events from before feedback replaced blockers. */
export type AgentEventType = 'report' | 'state' | 'action' | 'result' | 'turn' | 'message' | 'blocker' | 'feedback' | 'release' | 'loop';

export interface AgentEvent {
  id: string;
  agentId: string;
  type: AgentEventType;
  at: string;
  receivedAt: string;
  state: ReportedState | null;
  activity: string | null;
  story?: string | null;
  task?: string | null;
  prompt?: string | null;
  result?: WorkResult | null;
  /** On "turn" events: how the turn ended. */
  turn?: AgentTurn | null;
  workType?: WorkType | null;
  /** Tokens the report said were used. */
  usage?: TokenUsage[] | null;
  /** What Agent Manager Delux itself cost in them. */
  managerUsage?: ManagerUsage | null;
  /** What those tokens were, per model. */
  breakdown?: import('./tokenBreakdown').TokenBreakdown[] | null;
  /** The loop the report was a run of. */
  loop?: string | null;
  link: string | null;
  details: Record<string, unknown> | null;
}

export interface AlertSubscription {
  id: string;
  /** Who or what it's for, such as "My phone". */
  name: string;
  channel: AlertChannel;
  /** For ntfy: the topic's full URL, such as https://ntfy.sh/<a long random topic>. For email: the address. */
  target: string;
  events: AlertEvent[];
  /** Only these projects; empty means all. */
  projects: string[];
  enabled: boolean;
  createdAt: string;
  lastSentAt: string | null;
  /** The last delivery error, cleared by the next success. */
  lastError: string | null;
}

/** POST /api/v1/alerts: create (no id) or update a subscription. */
export interface AlertSubscriptionInput {
  id?: string;
  name: string;
  channel: AlertChannel;
  target: string;
  events: AlertEvent[];
  projects?: string[];
  enabled?: boolean;
}

export interface AlertsResponse {
  subscriptions: AlertSubscription[];
}

/**
 * What a key may do. "all": everything agents do, performance data included. "perf": only send
 * performance data, so it can ship inside a game build without giving away the rest.
 */
export const KEY_SCOPES = ['all', 'perf'] as const;
export type KeyScope = (typeof KEY_SCOPES)[number];

export interface MachineKey {
  id: string;
  name: string;
  scope: KeyScope;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

// ---- Messages to agents (Docs/Agent-Messaging-Findings.md) ----

/** How long a message waits for its PC to collect it. A late prompt is worse than none. */
export const MESSAGE_TTL_SECONDS = 600;

/** "expired" is never stored: a pending message past its expiresAt is shown as expired. */
export const MESSAGE_STATUSES = ['pending', 'delivered', 'failed', 'expired'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/**
 * Text the owner sends to a Claude Code session from the UI. agentctl on the session's PC
 * collects it and posts it into the session's inbox.
 */
export interface AgentMessage {
  id: string;
  agentId: string;
  machine: string;
  /** The machine key that reports the agent. Only that key can collect the message. */
  keyName: string;
  text: string;
  /** The owner's login. */
  from: string;
  createdAt: string;
  expiresAt: string;
  status: MessageStatus;
  /** When it was delivered or failed. */
  doneAt: string | null;
  /** Why it failed. */
  reason: string | null;
  /** The feedback request whose answer it carries: delivering it marks the request viewed. */
  feedbackId?: string | null;
  /**
   * Set when this isn't text for the session but the owner's decision on a permission prompt:
   * agentctl hands it to the waiting prompt instead of posting `text`.
   */
  decision?: PermissionDecision | null;
  /**
   * Set when this is a question from the Chat tab: agentctl starts a fresh read-only session in the
   * project's folder to answer it (agentctl chat-run) instead of posting `text` into a session.
   */
  chat?: import('./chat').ChatMessageOrder | null;
  /** The page shows what the session does with it (live.ts) until it's answered or its turn is over. */
  live?: boolean;
  /** For a message from the session's page: what the session said at the end of its turn, and the tags in it. */
  answer?: string | null;
  answerRefs?: import('./chat').ChatRef[];
}

/** POST /api/v1/messages, as the owner. */
export interface SendMessageInput {
  agentId: string;
  text: string;
}

export interface SendMessageResponse {
  message: AgentMessage;
}

/** POST /api/v1/inbox, with a machine key: the messages waiting for agents on one machine. */
export interface InboxInput {
  machine: string;
  /** This agentctl answers Chat tab questions: without it, they're held back (an older one would post them into a session). */
  chat?: boolean;
}

export interface InboxResponse {
  /** Oldest first. */
  messages: AgentMessage[];
}

/** POST /api/v1/inbox/ack, with a machine key: what happened to one message. */
export interface MessageAckInput {
  id: string;
  machine: string;
  status: 'delivered' | 'failed';
  reason?: string;
  /** Failed, for a decision on a prompt: the prompt is still open in the session. */
  stillOpen?: boolean;
}

/** POST /api/v1/agents/hide, as the owner: hide agents from the UI, or show them again. */
export interface HideAgentsInput {
  agentIds: string[];
  hidden: boolean;
}

export interface HideAgentsResponse {
  /** The ids that were found and changed. */
  agentIds: string[];
}

// ---- Feedback: an agent asks the owner, the owner answers, the agent reports what it did ----

/**
 * Where a feedback request is. The owner moves it from "open" to "sent" (answered) or "dismissed"
 * (no opinion: use your default), and can reopen it (back to "open") to change the answer. The agent then moves it on: "viewed" (it read the answer: set on
 * its own when it does), "planning", "implementing", and finally "closed" (done as asked) or
 * "followup" (it has more questions, in a new request that follows this one). "filed" (Filed as
 * task): it went onto the project's Tasks tab, and the task carries it from there (Feedback.tasks).
 * "skipped" (Not relevant): the owner ended it as out of date, at any step before it's done: the
 * agent is told not to act on it, and it isn't revisited.
 */
export const FEEDBACK_STATUSES = ['open', 'sent', 'dismissed', 'viewed', 'planning', 'implementing', 'filed', 'closed', 'followup', 'skipped'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

/** The statuses an agent sets with POST /feedback/status. "viewed" is also set on its own. */
export const FEEDBACK_AGENT_STATUSES = ['viewed', 'planning', 'implementing', 'filed', 'closed', 'followup'] as const;
export type FeedbackAgentStatus = (typeof FEEDBACK_AGENT_STATUSES)[number];

/** Nothing more happens to a request in these. A filed one lives on as its task (it can still be closed). */
export const FEEDBACK_DONE_STATUSES: readonly FeedbackStatus[] = ['closed', 'followup', 'filed', 'skipped'];

/** POST /api/v1/feedback/link-tasks: what catching up the notes' task links did. */
export interface FeedbackLinkTasksResponse {
  /** Playtest notes looked at, and tasks read. */
  notes: number;
  tasks: number;
  /** Notes that got a task link, and how many of those moved to Filed as task. */
  linked: number;
  filed: number;
  /**
   * Notes still being worked on (sent, viewed, planning, implementing) that had no task, given one
   * now, as a sent note gets one. Missing from managers before notes got their task when sent.
   */
  made?: number;
  /** Links found to be to a task that was there before its note (Task already exists), of the links not checked before. */
  existing: number;
}

/** A task a request was filed as, on the project's Tasks tab. */
export interface FeedbackTaskLink {
  project: string;
  key: string;
  /** The task's title when it was linked. */
  title: string;
  at: string;
  /**
   * True: the task was on the board before the request was made (a note asking for what a task
   * already covers), so the request reads "Task already exists". Missing on links not checked yet.
   */
  existing?: boolean;
  /**
   * True: the manager made it for the note when the note was sent, so a note never waits without a
   * task. Its steps move it along (implementing starts it, closed finishes it), and it gives way to a
   * task the agent files the note as while nobody has worked on it (Feedback.replacedTasks).
   */
  made?: boolean;
}

/**
 * What a request can hold. Pictures, clips and sounds show in the page; anything else goes as
 * application/octet-stream, a "file" that is only ever offered as a download, never rendered.
 */
export const FEEDBACK_MEDIA_TYPES = {
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/webp': 'image',
  'image/gif': 'image',
  'video/mp4': 'video',
  'video/webm': 'video',
  'audio/mpeg': 'audio',
  'audio/wav': 'audio',
  'audio/ogg': 'audio',
  'audio/mp4': 'audio',
  'audio/webm': 'audio',
  'application/octet-stream': 'file',
} as const;
export type FeedbackMediaType = keyof typeof FEEDBACK_MEDIA_TYPES;
export type FeedbackMediaKind = (typeof FEEDBACK_MEDIA_TYPES)[FeedbackMediaType];

/** Closed and followed-up requests stay listed this long after their last change. */
export const FEEDBACK_RECENT_DAYS = 7;

/** A picture, clip, sound or other file attached to a request. The bytes are fetched from /feedback/media. */
export interface FeedbackMedia {
  id: string;
  contentType: FeedbackMediaType;
  kind: FeedbackMediaKind;
  bytes: number;
  /** The file's name on the agent's PC, without its folder. Questions and options refer to files by it. */
  name: string | null;
  at: string;
}

/** One choice in a "choice" question. */
export interface FeedbackOption {
  id: string;
  label: string;
  /** A line under the label. */
  detail?: string | null;
  /** The name of an attached image, video or sound that shows this option (an A/B pick). */
  media?: string | null;
}

interface FeedbackQuestionBase {
  id: string;
  /** What to decide, in one or two lines. */
  prompt: string;
  /** Names of attached files to show with this question. */
  media?: string[];
}

/** Free text. */
export interface FeedbackTextQuestion extends FeedbackQuestionBase {
  type: 'text';
  placeholder?: string | null;
}

/** Pick one option, or several with `multiple`. The recommended one starts picked. */
export interface FeedbackChoiceQuestion extends FeedbackQuestionBase {
  type: 'choice';
  options: FeedbackOption[];
  multiple?: boolean;
  /** The option id the agent recommends. */
  recommended?: string | null;
}

/** A score from 1 to `max`, with words for the two ends. */
export interface FeedbackRatingQuestion extends FeedbackQuestionBase {
  type: 'rating';
  max: number;
  low?: string | null;
  high?: string | null;
  /** When set, the owner can answer this instead of a score ("Didn't see it"); the answer is "n/a". */
  notApplicable?: string | null;
}

export type FeedbackQuestion = FeedbackTextQuestion | FeedbackChoiceQuestion | FeedbackRatingQuestion;
export const FEEDBACK_QUESTION_TYPES = ['text', 'choice', 'rating'] as const;

/** An answer to one question: text, an option id, option ids (multiple), a score, or "n/a" (a rating's notApplicable). */
export type FeedbackAnswerValue = string | string[] | number;

export interface FeedbackResponse {
  /** By question id. Questions left unanswered are missing. */
  answers: Record<string, FeedbackAnswerValue>;
  /** Anything else the owner wrote. */
  note: string | null;
  /** A note under a question, by question id. */
  notes?: Record<string, string>;
  /** The owner's login, or the email address they answered from. */
  by: string;
  at: string;
  /** Where they answered: the Feedback tab, or a link in an email. */
  via?: 'site' | 'email';
}

/** One step in a request's life, shown as a panel on its card. */
export interface FeedbackStep {
  status: FeedbackStatus;
  at: string;
  /** The owner's login, or the agent's name. */
  by: string;
  /** What the agent or owner said with it: "Built as asked in v0.18". */
  note: string | null;
}

export interface Feedback {
  id: string;
  agentId: string;
  /** The agent as it was when it asked. */
  agentName: string;
  kind: AgentKind;
  project: string | null;
  machine: string;
  /** One line: the item, named ("New Clunk: Beaverlogger"). */
  title: string;
  /** More about it, in Markdown: what's built, what changed, what the question isn't about. */
  body: string | null;
  questions: FeedbackQuestion[];
  media: FeedbackMedia[];
  status: FeedbackStatus;
  createdAt: string;
  /** The last step's time. */
  updatedAt: string;
  /** Every step so far, oldest first; the first is "open". */
  history: FeedbackStep[];
  /** The owner's answer, once sent. */
  response: FeedbackResponse | null;
  /**
   * An answer saved to finish later, while it's still open: "Save" on the card. The agent doesn't
   * see it. Reopening a request puts its answer back here, to change and close again.
   */
  draft?: FeedbackResponse | null;
  /** The request this one follows up on. */
  follows: string | null;
  /** The request this one replaced (closed when this one was asked). */
  supersedes?: string | null;
  /** The request that followed up on this one, or replaced it. */
  followedBy: string | null;
  /** A tag that groups requests, such as a release: "v0.20.0". */
  group?: string | null;
  /** The release a playtest note is about (its id), for notes the owner adds on the Releases tab. */
  release?: string | null;
  /** The Claude artifact a comment is about, for comments the owner adds on the Artifacts tab. */
  artifact?: { url: string; title: string } | null;
  /** The session's question prompt this request was made from: its answer goes into that prompt. */
  permission?: { requestId: string } | null;
  /** Captions for attached files, by file name. */
  captions?: Record<string, string>;
  /** Files the owner attached to their answer. */
  answerMedia?: FeedbackMedia[];
  /**
   * When alerts and emails went out. Null while the agent is still attaching files (it said how
   * many with expectFiles), so the email has its pictures.
   */
  notifiedAt?: string | null;
  /** How many files the agent said it would attach (FeedbackInput.expectFiles). */
  expectFiles?: number;
  /** How the answer reaches the agent, in a few words; set when it's answered. */
  delivery: string | null;
  /** The message that carries the answer to the session, when one was sent. */
  messageId: string | null;
  /** Name of the machine key that asked. Only that key can add media to it or move it on. */
  keyName: string;
  /**
   * The task that waits on this answer (FeedbackInput.task): Blocked while the question is open, so
   * its loop takes the next task, and back to work when the person answers, dismisses or closes it.
   */
  holds?: { project: string; key: string } | null;
  /** The loop its session ran when it asked, for its tag on the card. Missing on requests from before it was kept. */
  loop?: FeedbackLoop | null;
  /**
   * The tasks it was filed as, oldest first: a task that cites its id (a playtest note), or the
   * agent's `feedback status <id> filed --task <key>`, or the one made for a note when it was sent
   * (made). Missing when none.
   */
  tasks?: FeedbackTaskLink[];
  /**
   * Tasks made for it that gave way to a task the agent filed it as: dropped, off `tasks`, and never
   * linked again (they still cite its id). Missing when none.
   */
  replacedTasks?: FeedbackTaskLink[];
  /**
   * The priority the person gave it. The tasks it's filed as take it: a note's task is made with it,
   * a task linked later gets it, and changing it changes theirs while they're open. Missing until
   * it's set ("normal" is Medium, set on purpose).
   */
  priority?: TaskPriority;
  /**
   * The chat it was brought to ("Chat about it"). `moved` when that closed it here; a blocker stays
   * open, and so does one reopened since.
   */
  chat?: { project: string; thread: string; moved: boolean } | null;
}

/** A loop a feedback request came from: its session ran it. */
export interface FeedbackLoop {
  id: string;
  name: string;
  project: string | null;
}

/** POST /api/v1/feedback, with a machine key. */
export interface FeedbackInput {
  agentId: string;
  title: string;
  body?: string | null;
  /** Ids are optional: q1, q2… and 1, 2… are filled in. */
  questions?: unknown[];
  follows?: string | null;
  /** An earlier request this one replaces: it's closed, linking here. */
  supersedes?: string | null;
  group?: string | null;
  /** Captions by file name. */
  captions?: Record<string, string>;
  /** How many files will be attached next: alerts wait for them (or for POST /feedback/ready). */
  expectFiles?: number;
  /**
   * The task (its key) that can't go on until the person answers: it waits as Blocked, and goes
   * back to work when they answer. The work goes on meanwhile with the next task.
   */
  task?: string | null;
  /** The task's project, when it isn't the asking session's (agentctl's --game). */
  taskProject?: string | null;
  test?: boolean;
}

export interface FeedbackCreateResponse extends WriteResponse<Feedback> {
  /** The Feedback tab, where the owner answers it. */
  feedbackUrl: string;
}

/**
 * POST /api/v1/feedback/respond, as the owner. "send" answers it (the card's Close button), "save"
 * keeps the answer as a draft and leaves it open, "dismiss" says no opinion, "close" ends one the
 * agent never closed, "skip" ends it as not relevant (out of date: the agent is told not to act on
 * it), "reopen" takes it back to open (waiting on you) to change the answer, and
 * "priority" sets its priority (at any step), which the open tasks it was filed as take.
 */
export interface RespondFeedbackInput {
  id: string;
  action: 'send' | 'save' | 'dismiss' | 'close' | 'skip' | 'reopen' | 'priority';
  answers?: Record<string, FeedbackAnswerValue>;
  /** Notes under questions, by question id. */
  notes?: Record<string, string>;
  note?: string | null;
  /** With "priority": the one it gets. */
  priority?: TaskPriority;
}

/** What POST /api/v1/feedback/respond gives back: the request, and with "priority" the tasks that took it. */
export interface RespondFeedbackResponse {
  feedback: Feedback;
  /** With "priority": the keys of the open tasks it was filed as whose priority changed to it. */
  tasks?: string[];
}

/**
 * POST /api/v1/feedback/close-many, as the owner: closes many requests at once (the Feedback tab's
 * Auto-close). Done ones and ones that are gone are skipped, not refused. The agents aren't told,
 * as with closing one.
 */
export interface CloseManyFeedbackInput {
  ids: string[];
  note?: string | null;
}

export interface CloseManyFeedbackResponse {
  closed: Feedback[];
  skipped: { id: string; reason: string }[];
}

/**
 * GET /api/v1/feedback/link?t=<token>: a request, for the answer page an email links to. The
 * token is the only key: it's signed for one request and one email subscription, and expires.
 */
export interface FeedbackLinkResponse {
  now: string;
  feedback: Feedback;
  /** Signed addresses for the request's files and the answer's, by media id. */
  mediaUrls: Record<string, string>;
  /** The email address the link was sent to: the answer is recorded as theirs. */
  email: string;
  /** False once it's answered (or after FEEDBACK_LINK_DAYS): the page then shows it read-only. */
  canAnswer: boolean;
}

/** POST /api/v1/feedback/link/respond: answers from the page an email links to. */
export interface LinkRespondInput extends Omit<RespondFeedbackInput, 'id' | 'action'> {
  t: string;
  action: 'send' | 'save' | 'dismiss';
}

/** Email links stop working this long after the email. */
export const FEEDBACK_LINK_DAYS = 14;

/** POST /api/v1/feedback/status, with the machine key that asked. */
export interface FeedbackStatusInput {
  id: string;
  status: FeedbackAgentStatus;
  note?: string | null;
}

/** GET /api/v1/feedback: everything not done, then what finished in the last FEEDBACK_RECENT_DAYS. */
export interface FeedbackListResponse {
  now: string;
  feedback: Feedback[];
  /** The messages that carried answers to sessions, so the page can say whether they arrived. */
  messages: AgentMessage[];
  /** The agents with open requests, by id: how they are now, and whether an answer can reach them. */
  agents: Record<string, FeedbackAgentInfo>;
  /**
   * The release each request's change went out in, by request id (feedbackReleases); null: done, its
   * game has releases, and none has it yet. Requests left out show no tag.
   */
  releases?: Record<string, FeedbackRelease | null>;
}

/** The release a request's change went out in, for the version tag on its panel. */
export interface FeedbackRelease {
  id: string;
  version: string;
  /** The thing released, when it isn't the game itself. */
  product: string | null;
  releasedAt: string;
  url: string;
}

export interface FeedbackAgentInfo {
  state: AgentState;
  /** Why an answer can't go to the session as a message, or null when it can. */
  noMessages: string | null;
  /** When it stopped on a prompt, while it is: set by the page (withBlocked). */
  blockedSince?: string | null;
  /** The loop its session ran last: the tag for its requests from before Feedback.loop was kept. */
  loop?: FeedbackLoop | null;
}

/** GET /api/v1/feedback/item?id=, as the owner or with a machine key. */
export interface FeedbackDetailResponse {
  now: string;
  feedback: Feedback;
}

/** GET /api/v1/feedback/inbox, with a machine key: this key's requests that are answered and not done. */
export interface FeedbackInboxResponse {
  now: string;
  feedback: Feedback[];
}

// ---- Responses ----

export interface ApiError {
  error: string;
}

export interface WriteResponse<T> {
  ok: true;
  test: boolean;
  /** What was (or, with test: true, would be) stored. */
  stored: T;
  warnings: string[];
}

export interface ReportResponse extends WriteResponse<Agent> {
  agentUrl: string;
  /**
   * The story just started on a task with open related tasks (relatedTasksNote): do them in the same
   * build. agentctl story prints it.
   */
  relatedNote?: string;
}

export interface HeartbeatResponse extends WriteResponse<{ alive: number; stopped: string[]; unknown: string[] }> {
  /** Projects renamed in Settings: the PC still knows them by their folder's name (projectNames.ts). */
  projectNames?: { from: string; to: string }[];
  /** Present when the owner asked every PC to update and this one runs a different agentctl. */
  update?: { requestedAt: string; sha256: string; url: string };
  /** Loops the owner asked to resume whose last session was on this PC (agentctl acts on them only with messages on). */
  resume?: LoopResumeOrder[];
  /** Loops of this PC wait for an account to have room, and come back by themselves: the heartbeat stays on for them. */
  loopsWaiting?: boolean;
  /** Reviews the owner asked for of loops whose session was on this PC: agentctl starts a reviewer for each (only with messages on). */
  reviews?: LoopReviewOrder[];
  /** Reviews the owner asked for of projects' tasks, on this PC: agentctl starts a reviewer in a session's folder (only with messages on). */
  taskReviews?: import('./taskReview').TaskReviewOrder[];
  /** Reviews the owner asked for of projects' locks, on this PC: as taskReviews, with agentctl locks review-run. */
  lockReviews?: import('./lockReview').LockReviewOrder[];
  /** Reviews of a project's tests for this PC to start a reviewer for (agentctl tests review-run). */
  testReviews?: import('./testReview').TestReviewOrder[];
  /** Reviews of where a project's tokens go for this PC to start a reviewer for (agentctl tokens review-run). */
  tokenReviews?: import('./tokenReview').TokenReviewOrder[];
  /** Projects whose tasks with no effort points this PC should guess: agentctl tasks estimate, with no window (only with messages on). */
  taskEstimates?: import('./tasks').TaskEstimateOrder[];
  /** Settings for the projects of this PC's sessions: agentctl writes them into each project's .claude/settings.local.json. */
  projectSettings?: import('./projectSettings').ProjectSettingsOrder[];
  /** New loops the owner asked this PC to start: agentctl opens a session for each (only with messages on). */
  newLoops?: import('./loopDraft').LoopStartOrder[];
  /** Tasks the owner pressed Start task on, for this PC: agentctl opens a session for each (only with messages on). */
  taskStarts?: import('./taskStart').TaskStartOrder[];
  /** Accounts the owner asked this PC to sign in: agentctl opens Claude Code's sign-in for each (only with messages on). */
  signIns?: import('./subscriptions').SignInOrder[];
  /** Accounts this PC should ping for their limits: agentctl runs Claude Code once on each, with no window. */
  pings?: import('./subscriptions').PingOrder[];
  /** The owner asked this PC to turn approvals on: agentctl opens a window that asks there (only with messages on). */
  approvals?: { askedAt: string };
  /** This PC has a folder of videos to list or a YouTube batch to upload: agentctl youtube run does it (only with messages on). */
  youtube?: true;
  /** Uploads to Steam, or their checks, to open a window for: agentctl steam run <id> (only with messages on). */
  steamRuns?: { id: string; name: string }[];
  /** The packages this PC uploads to Steam: agentctl says when a finished one is another build. */
  steamPackages?: import('./steamUpload').SteamPackageWatch[];
  /** Skills, plugins and MCP servers to add on this PC (the Connectors tab): agentctl adds them (only with messages on) and acks each. */
  connectorInstalls?: import('./connectors').ConnectorInstallOrder[];
  /** The owner asked the PCs to run this Claude Code version at least, and this one runs an older one. */
  claudeCodeUpdate?: import('./claudeReleases').ClaudeCodeUpdateOrder;
}

/** One loop to resume: agentctl reopens the session that ran it, in its own folder, and asks it to carry on. */
export interface LoopResumeOrder {
  loop: string;
  /** The session that ran it last: agentctl looks up its folder and session id on this PC. */
  agentId: string;
  name: string;
  cadenceSeconds: number | null;
  /** The loop's model, effort and so on: the session is reopened with them. */
  runSettings?: import('./loopRunSettings').LoopRunSettings | null;
  /**
   * Its session is still open: the owner asked for its settings to apply now. agentctl ends the
   * session's Claude Code process at a quiet moment between runs, then reopens it as a resume does.
   */
  restart?: boolean;
  /** The subscription to open it on (subscriptions.ts); missing or null is main. */
  subscription?: string | null;
  /** End its session now rather than waiting for a quiet moment: its subscription is full, so it's stuck anyway. */
  force?: boolean;
  /** Restart on the Loops tab: a new session, with a new conversation, takes the loop over instead of the old one reopening. */
  fresh?: boolean;
  /** Compact its conversation before it reopens. */
  compact?: boolean;
}

/** POST /api/v1/loops/resume-ack, with a machine key: what agentctl did with a resume order. */
export interface LoopResumeAckInput {
  loop: string;
  machine: string;
  /** waiting: a restart not done yet, `reason` saying what it waits for (its session isn't between runs). */
  status: 'opened' | 'failed' | 'waiting';
  reason?: string;
}

export interface AgentsResponse {
  now: string;
  agents: AgentView[];
}

export interface AgentDetailResponse {
  now: string;
  agent: AgentView;
  children: AgentView[];
  events: AgentEvent[];
  /** Messages sent to it from the UI, newest first. Only Claude Code sessions take them. */
  messages: AgentMessage[];
}

export interface KeysResponse {
  keys: MachineKey[];
}

export interface CreateKeyResponse {
  key: MachineKey;
  /** The secret, shown once. */
  secret: string;
}

/** How far back the Reporting tab can look. Turn, result and usage events are kept this long. */
export const REPORTING_MAX_DAYS = 365;

/** GET /api/v1/reporting: an agent the rows below refer to. */
export interface ReportingAgent {
  id: string;
  name: string;
  kind: AgentKind;
  machine: string;
  project: string | null;
  parentId: string | null;
  story: string | null;
  workType: WorkType | null;
  model: string | null;
  /** A request still running counts up to here: past it, the agent went silent. */
  lastSeen: string;
}

/** One request and how long it ran. */
export interface ReportingTurn {
  agentId: string;
  startedAt: string;
  /** Null while it runs, or when it was cut off by a lost connection. */
  endedAt: string | null;
  outcome: TurnOutcome;
  prompt: string | null;
  /** The story and work type when it ended; null for turns stored before these were kept. */
  story: string | null;
  workType: WorkType | null;
}

export interface ReportingUsage {
  agentId: string;
  at: string;
  usage: TokenUsage[];
  /** What Agent Manager Delux itself cost in it, from agentctl versions that count it. */
  manager?: ManagerUsage | null;
  /** What the report said; a sub-agent's usage has neither, and goes by its parent's. */
  story: string | null;
  workType: WorkType | null;
  /** The loop whose run it counted for (Loop.id), when it did. */
  loop?: string | null;
  /** The effort its replies ran at, where the report's breakdown says. */
  effort?: string | null;
}

/** A report of finished work. */
export interface ReportingResult {
  agentId: string;
  at: string;
  title: string;
  commitUrl: string | null;
  story: string | null;
  workType: WorkType | null;
}

export interface ReportingResponse {
  now: string;
  days: number;
  agents: ReportingAgent[];
  turns: ReportingTurn[];
  usage: ReportingUsage[];
  results: ReportingResult[];
}

// ---- Performance of the games and apps we build (web/public/performance.md) ----

/** How far back the Performance tab can look. Sessions, with their totals, are kept this long. */
export const PERF_MAX_DAYS = 365;
/** Samples, the per-window detail behind a session's charts, are kept this long. */
export const PERF_SAMPLE_DAYS = 30;
/** A session that hasn't ended and sent something this recently is still running. */
export const PERF_LIVE_SECONDS = 120;
/** Session ids are made by the game: a UUID works. They go in URLs and document ids. */
export const PERF_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{7,63}$/;

/** POST /api/v1/perf/session: start one run of a game on one machine, update it, or end it. */
export interface PerfSessionInput {
  sessionId: string;
  /** The game or app, named the same on every machine. */
  game: string;
  machine: string;
  /** The version or commit that is running. */
  build?: string | null;
  /** Such as windows, linux, macos, steamdeck, android. */
  platform?: string | null;
  cpu?: string | null;
  gpu?: string | null;
  cpuCores?: number | null;
  ramMb?: number | null;
  vramMb?: number | null;
  os?: string | null;
  /** Such as 2560x1440. */
  resolution?: string | null;
  refreshHz?: number | null;
  /** How long the game took to start, up to its first playable frame. */
  loadSeconds?: number | null;
  /** Anything else worth comparing runs by: quality preset, renderer, network region. */
  details?: Record<string, unknown>;
  /** True once the run is over. */
  ended?: boolean;
  /** `test` for automated or development runs: hidden on the Game tab and from `agentctl perf` unless asked for. */
  kind?: PerfRunKind;
  /**
   * The run crashed. Usually sent on the next launch, for the previous session: the game can't
   * send it while crashing. Ends the session at the last time it was heard from.
   */
  crash?: PerfCrashInput;
  test?: boolean;
}

export interface PerfCrashInput {
  /** One line: the exception, assert or signal, such as "EXCEPTION_ACCESS_VIOLATION reading address 0x0". */
  reason: string;
  /** The callstack or crash report summary, as text. */
  callstack?: string;
  /** Seconds since the session started, when it crashed, if known. */
  t?: number;
  /** The level, scene or menu it crashed in. */
  scene?: string;
}

export interface PerfCrash extends PerfCrashInput {
  reportedAt: string;
  /** The crash's own record (GET /api/v1/perf/crash?id=). Missing on crashes stored before crashes had records. */
  crashId?: string;
}

export const PERF_RUN_KINDS = ['play', 'test'] as const;
export type PerfRunKind = (typeof PERF_RUN_KINDS)[number];

/** How a crash reached the manager. */
export const CRASH_SOURCES = ['crash-reporter', 'next-launch', 'api'] as const;
export type CrashSource = (typeof CRASH_SOURCES)[number];

/** POST /api/v1/perf/crash: a crash, sent by the game or a tool that read its crash report. */
export interface CrashInput {
  game: string;
  machine: string;
  build?: string | null;
  /** The performance session that crashed, when known: it is marked crashed. */
  sessionId?: string | null;
  /** One line: the exception, assert or signal. */
  reason: string;
  callstack?: string;
  /** The last lines of the game's log. */
  log?: string;
  /** What the game was doing just before, oldest first: "Loaded level forest", "Opened inventory". */
  breadcrumbs?: string[];
  /** When it crashed. Defaults to when it's reported. */
  at?: string;
  /** Seconds since the session started. */
  t?: number;
  scene?: string;
  platform?: string | null;
  /** Anything else: engine version, crash GUID, GPU driver. */
  details?: Record<string, unknown>;
  kind?: PerfRunKind;
  test?: boolean;
}

/** One crash, as stored and shown on the Crashes tab. */
export interface CrashRecord {
  id: string;
  game: string;
  machine: string;
  build: string | null;
  sessionId: string | null;
  at: string;
  reportedAt: string;
  reason: string;
  callstack: string | null;
  log: string | null;
  breadcrumbs: string[];
  t: number | null;
  scene: string | null;
  platform: string | null;
  source: CrashSource;
  kind: PerfRunKind;
  details: Record<string, unknown>;
  /** The Feedback item asking the owner what they were doing, when one was made. */
  feedbackId: string | null;
  keyName: string;
}

export interface CrashResponse extends WriteResponse<CrashRecord> {
  crashUrl: string;
}

/** GET /api/v1/perf/crashes, as the owner or with a machine key: newest first. */
export interface CrashesResponse {
  now: string;
  days: number;
  crashes: CrashRecord[];
  machineNames: Record<string, string>;
  truncated: boolean;
}

/** GET /api/v1/perf/crash?id=: one crash, with the owner's answer to its Feedback item. */
export interface CrashDetailResponse {
  now: string;
  crash: CrashRecord;
  machineNames: Record<string, string>;
  /** What the owner said they were doing, once they answered. */
  answer: { by: string; at: string; text: string } | null;
}

/** GET and POST /api/v1/machine-names: nicknames for machines ("gaming rig" for pc-0dc004594da2). */
export interface MachineNamesResponse {
  names: Record<string, string>;
}

/** An error or failed check the game logged. */
export interface PerfErrorEvent {
  /** Seconds since the session started. */
  t: number;
  /** error: an error logged. ensure: a failed check that didn't stop the game (Unreal's ensure). warning: worth a look. */
  kind: PerfErrorKind;
  message: string;
  scene?: string;
}

export const PERF_ERROR_KINDS = ['error', 'ensure', 'warning'] as const;
export type PerfErrorKind = (typeof PERF_ERROR_KINDS)[number];

/** One distinct message kept on a session: the first time it was logged, and how often. */
export interface PerfErrorSeen extends PerfErrorEvent {
  count: number;
}

/**
 * What the game measured over one window of a few seconds. Frame times are in milliseconds.
 * Only `t`, `seconds` and `frames` are required; send what the engine can measure.
 */
export interface PerfSampleInput {
  /** Seconds since the session started, at the end of the window. Unique within the session. */
  t: number;
  /** How long the window was. */
  seconds: number;
  /** Frames drawn in the window. */
  frames: number;
  frameMsP50?: number;
  frameMsP95?: number;
  frameMsP99?: number;
  frameMsMax?: number;
  /** Frames that took long enough to notice; the game picks the threshold (50 ms is common). */
  hitches?: number;
  /** Errors and failed checks (ensures) logged in the window. */
  errors?: number;
  ensures?: number;
  /** Average per frame. Engines that split the CPU's work by thread send gameMs and renderMs instead of cpuMs. */
  cpuMs?: number;
  gameMs?: number;
  renderMs?: number;
  gpuMs?: number;
  memoryMb?: number;
  vramMb?: number;
  drawCalls?: number;
  pingMs?: number;
  /** The level, scene or menu the window was in. */
  scene?: string;
  /** Any other numbers, by name: entities, particles, packetLossPct. */
  metrics?: Record<string, number>;
}

/** One frame slow enough to notice, with what each thread was doing in it. */
export interface PerfHitch {
  /** Seconds since the session started. */
  t: number;
  frameMs: number;
  gameMs?: number;
  renderMs?: number;
  gpuMs?: number;
  scene?: string;
}

/** POST /api/v1/perf/samples: samples, single slow frames, or both. */
export interface PerfSamplesInput {
  sessionId: string;
  samples: PerfSampleInput[];
  /** The session keeps the worst LIMITS.perfHitchesKept of all it is sent. */
  hitchEvents?: PerfHitch[];
  /** Errors as they were logged. The session keeps the first LIMITS.perfErrorsKept distinct messages, with a count each. */
  errorEvents?: PerfErrorEvent[];
  test?: boolean;
}

export interface PerfSample extends PerfSampleInput {
  /** `<sessionId>:<t in ms>`, so a batch sent twice is stored once. */
  id: string;
  sessionId: string;
  receivedAt: string;
}

/** A sum of values, each weighted by its window's frames; see perfStats() in perf.ts. */
export interface PerfWeighted {
  sum: number;
  frames: number;
}

/** A session's samples added up as they arrive, so its numbers outlive the samples. */
export interface PerfTotals {
  samples: number;
  frames: number;
  seconds: number;
  hitches: number;
  /** Missing on sessions stored before errors were counted: read as 0. */
  errors?: number;
  ensures?: number;
  frameMsMax: number | null;
  memoryMbMax: number | null;
  vramMbMax: number | null;
  frameMsP50: PerfWeighted;
  frameMsP95: PerfWeighted;
  frameMsP99: PerfWeighted;
  cpuMs: PerfWeighted;
  gameMs: PerfWeighted;
  renderMs: PerfWeighted;
  gpuMs: PerfWeighted;
}

export interface PerfSession {
  id: string;
  game: string;
  machine: string;
  build: string | null;
  platform: string | null;
  cpu: string | null;
  gpu: string | null;
  cpuCores: number | null;
  ramMb: number | null;
  vramMb: number | null;
  os: string | null;
  resolution: string | null;
  refreshHz: number | null;
  loadSeconds: number | null;
  details: Record<string, unknown>;
  /** The slowest single frames the game reported, worst first. */
  worstHitches: PerfHitch[];
  /** The first distinct errors logged, in order. Missing on older sessions. */
  errors?: PerfErrorSeen[];
  startedAt: string;
  lastSeen: string;
  endedAt: string | null;
  /** Set when the game reported that this run crashed. Missing on older sessions. */
  crash?: PerfCrash | null;
  /** `test` runs are hidden unless asked for. Missing means play. */
  kind?: PerfRunKind;
  /** The scenes its samples named, in the order first seen. Missing on older sessions. */
  scenes?: string[];
  totals: PerfTotals;
  /** Name of the key that sent it. */
  keyName: string;
}

export interface PerfSessionResponse extends WriteResponse<PerfSession> {
  sessionUrl: string;
}

export interface PerfSamplesResponse extends WriteResponse<{ count: number; duplicates: number; hitchEvents: number; errorEvents: number }> {}

/** GET /api/v1/perf/sessions, as the owner or with a machine key: newest first. */
export interface PerfSessionsResponse {
  now: string;
  days: number;
  sessions: PerfSession[];
  /** Nicknames by machine, for the machines that have one. */
  machineNames?: Record<string, string>;
  /** True when there were more sessions than one answer holds. */
  truncated: boolean;
}

/** GET /api/v1/perf/session?id=, as the owner or with a machine key. */
export interface PerfSessionDetailResponse {
  now: string;
  session: PerfSession;
  machineNames?: Record<string, string>;
  /** Oldest first. Empty once the samples have aged out. */
  samples: PerfSample[];
  /** True when the session has more samples than one answer holds: these are the latest. */
  truncated: boolean;
}

// ---- Releases ----

/** A link that goes with a release besides its main one: a download, a store page. */
export interface ReleaseLink {
  label: string;
  url: string;
}

/** What a release is: a game build, a website, or an artifact (a published page such as a guide or a roadmap). */
export const RELEASE_TYPES = ['game', 'website', 'artifact'] as const;
export type ReleaseType = (typeof RELEASE_TYPES)[number];
export const RELEASE_TYPE_LABEL: Record<ReleaseType, string> = { game: 'Game', website: 'Website', artifact: 'Artifact' };

/** POST /api/v1/releases, with a machine key. Sending the same game and version again corrects
 *  that release: fields left out keep what was sent before, and null (or "") clears one. */
export interface ReleaseInput {
  agentId: string;
  /** "v0.20.0", "1.4", "2026-11-16 nightly". */
  version: string;
  /** Where the release is: its GitHub release, store page or download. Needed the first time. */
  url?: string;
  /** A name for it ("The Winter Update"). */
  title?: string | null;
  /** The change notes, in Markdown. */
  notes?: string | null;
  /** What the agent has to say about it: what to try first, what's known to be rough. */
  comment?: string | null;
  links?: ReleaseLink[];
  /** The game or app released: one name for everything that belongs to it. Defaults to the agent's project. */
  project?: string | null;
  /** The thing released, when it isn't the game or app itself: "Field Guide", "Promo Site". Part of
   *  which release this is, so give it on every send of one. */
  product?: string | null;
  /** What it is. Left out, it's worked out from the link: see releaseTypeOf(). */
  type?: ReleaseType;
  /** When it was released (ISO 8601; a date such as "2025-03-14" will do). Defaults to now, so
   *  give it when announcing an older release. */
  releasedAt?: string | null;
  /** True removes its screenshots, to send new ones (POST /api/v1/releases/screenshot). */
  clearScreenshots?: boolean;
  /** A file that goes to Google Drive after this (releaseUpload.ts). No url is needed then: the release links to the file once it's up. */
  upload?: import('./releaseUpload').ReleaseUploadInput;
  test?: boolean;
}

/** A screenshot of a release, sent after it with POST /api/v1/releases/screenshot. */
export interface ReleaseScreenshot {
  id: string;
  contentType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  bytes: number;
  name: string | null;
  at: string;
}

export interface Release {
  /** From the game, product and version when first sent; it stays when the release is moved. */
  id: string;
  agentId: string;
  agentName: string;
  kind: AgentKind;
  /** The game or app; null when neither the release nor the agent named one. */
  project: string | null;
  /** The thing released, when it isn't the game or app itself ("Field Guide"). Missing or null: the game itself. */
  product?: string | null;
  /** What it is. Missing when the agent didn't say: read releaseTypeOf(). */
  type?: ReleaseType;
  machine: string;
  version: string;
  title: string | null;
  url: string;
  links: ReleaseLink[];
  notes: string | null;
  comment: string | null;
  /** Missing on releases sent before screenshots existed: read `screenshots ?? []`. */
  screenshots?: ReleaseScreenshot[];
  /** Its file on the way to Google Drive, or there (releaseUpload.ts). */
  upload?: import('./releaseUpload').ReleaseUpload;
  /** When it was released. Releases sent before this existed lack it: read releasedAtOf(). */
  releasedAt: string;
  /** When it was first sent here. */
  createdAt: string;
  updatedAt: string;
  keyName: string;
  /**
   * The loop the release was handed to (POST /api/v1/releases/loop): its playtest notes go to the
   * session running that loop, whichever it is then, instead of the agent that sent it.
   */
  loop?: { id: string; name: string } | null;
}

/** POST /api/v1/releases/loop {"id","loop"}: hands a release's playtest notes to a loop. */
export interface ReleaseLoopResponse {
  release: Release;
  /** Notes no session had read yet, moved to the loop now. */
  moved: number;
}

/** When a release came out: its release date, or when it was sent for one sent before dates existed. */
export const releasedAtOf = (r: Pick<Release, 'createdAt'> & { releasedAt?: string | null }): string => r.releasedAt || r.createdAt;

const CLAUDE_ARTIFACT = /^https:\/\/claude\.ai\/(?:[a-z]+\/)?artifacts?\//i;

/** What a release is: what the agent said, or else an artifact when its link is a Claude artifact, and a game otherwise. */
export const releaseTypeOf = (r: Pick<Release, 'url'> & { type?: ReleaseType | null }): ReleaseType =>
  r.type ?? (CLAUDE_ARTIFACT.test(r.url) ? 'artifact' : 'game');

/** What a release is of: its game, with its product when it has one ("Vanworld · Field Guide"). */
export const releaseNameOf = (r: Pick<Release, 'project' | 'agentName'> & { product?: string | null }): string =>
  `${r.project ?? r.agentName}${r.product ? ` · ${r.product}` : ''}`;

/** POST /api/v1/releases/move, with a machine key: puts every release sent under one game name
 *  under another, to fix releases announced under the wrong name. Their ids, and so their links,
 *  notes and screenshots, stay. */
export interface ReleaseMoveInput {
  /** The game name they have now. */
  from: string;
  /** Only the ones with this product; null or "" for the ones without. Left out: all of them. */
  fromProduct?: string | null;
  /** The game they belong to. */
  project: string;
  /** The product to give them; null or "" for none. Left out: each keeps its own. */
  product?: string | null;
  test?: boolean;
}

export interface ReleaseMoveResponse {
  ok: true;
  test: boolean;
  /** The versions moved. */
  moved: string[];
  /** The versions left alone: the game already has that product and version. */
  skipped: string[];
}

/** POST /api/v1/releases/notes, as the owner: playtest notes on a release. Each becomes a Feedback
 *  item that's already answered, so it goes to the agent and shows as In progress. */
export interface ReleaseNotesInput {
  id: string;
  notes: string[];
  /**
   * True keeps each note open, with its text as the draft, instead of sending it: the site
   * attaches the note's pictures (POST /feedback/answer-media), then sends it (POST /feedback/respond).
   */
  draft?: boolean;
}

export interface ReleaseNotesResponse {
  feedback: Feedback[];
}

/**
 * POST /api/v1/releases/notes/delete {"id"}, as the owner: takes back a playtest note (posted on
 * the wrong release, say). It's deleted with its pictures. One that hasn't reached the agent yet is
 * withdrawn; the agent that may have read one is told it was posted by mistake.
 */
export interface ReleaseNoteDeleteResponse {
  /** The note's id. */
  id: string;
  /** What became of it for the agent, in a sentence, for the page to show. */
  told: string;
}

export interface ReleaseCreateResponse extends WriteResponse<Release> {
  /** True when this game and version were sent before, so this updated it. */
  updated: boolean;
  releaseUrl: string;
}

/** GET /api/v1/releases, as the owner or with a machine key. Newest release date first. */
export interface ReleasesResponse {
  now: string;
  releases: Release[];
  /** True when there are more than one answer holds: these are the newest. */
  truncated: boolean;
  /**
   * With ?tasks=1: the tasks these releases' change notes name (taskKeysInMarkdown) that are on the
   * release's project's board, as they are now, so the page can link them.
   */
  tasks?: ReleaseTask[];
}

// ---- Loops: work an agent repeats on a schedule (web/public/instructions.md, "Loops") ----

/** The shortest and longest cadence a loop can have. */
export const LOOP_MIN_SECONDS = 60;
export const LOOP_MAX_SECONDS = 7 * 86_400;
/** The cadences the Loops tab offers. */
export const LOOP_CADENCES = [60, 300, 900, 1800, 3600, 7200, 21_600, 86_400] as const;
export const LOOP_ID = /^[0-9a-f]{32}$/;
/** The longest name the owner can give a loop. */
export const LOOP_TITLE_LENGTH = 80;
/** The longest tagline: the line on what a loop does, under its name. Two short sentences fit. */
export const LOOP_SUMMARY_LENGTH = 200;

/**
 * The cadence that fits a loop's runs: the average length of its latest runs with work to do,
 * leaving out outliers (past 1.5 times the spread of the middle half), rounded up to the minute.
 * Null with fewer than 3 such runs.
 */
export function autoCadenceSeconds(runs: readonly { startedAt: string; endedAt: string | null; idle: boolean }[]): number | null {
  const lengths = runs
    .filter((r) => r.endedAt && !r.idle)
    .slice(0, 20)
    .map((r) => (Date.parse(r.endedAt!) - Date.parse(r.startedAt)) / 1000)
    .filter((s) => s > 0)
    .sort((a, b) => a - b);
  if (lengths.length < 3) return null;
  const at = (q: number) => lengths[Math.min(lengths.length - 1, Math.floor(q * (lengths.length - 1)))]!;
  const spread = at(0.75) - at(0.25);
  const kept = lengths.filter((s) => s >= at(0.25) - 1.5 * spread && s <= at(0.75) + 1.5 * spread);
  const average = kept.reduce((a, b) => a + b, 0) / kept.length;
  return Math.min(LOOP_MAX_SECONDS, Math.max(LOOP_MIN_SECONDS, Math.ceil(average / 60) * 60));
}

/** One time round the loop. */
/** What a reply ran on: its model, and its effort (low, medium, high, xhigh or max) when known. */
export interface RunEngine {
  model: string;
  effort: string | null;
}

export interface LoopRun {
  id: string;
  agentId: string;
  startedAt: string;
  /** Null while it runs. */
  endedAt: string | null;
  /** The agent's one line on what the run did. */
  note: string | null;
  /** True when the agent said there was nothing to do. */
  idle: boolean;
  /** Tokens the run used, per model: its requests' own, and its sub-agents' that finished in them. */
  usage: TokenUsage[];
  /**
   * Tokens counted for the run after its requests, per model: its session's work until the next run
   * (a wake for a job that ended, a message, a compaction) and its sub-agents that finished later
   * (loopAttribution.ts). What the run cost in all is usage and after together (wholeRunUsage).
   * Missing on runs that had none, and on runs from before these were counted (Loop.afterCountedAt).
   */
  after?: TokenUsage[];
  /**
   * The tokens the run used only because of Agent Manager Delux, by source ("instructions" for its
   * CLAUDE.md section, else an agentctl command such as "loop run", with the extra requests it
   * caused): part of usage and after, not on top of them. Missing where its session's agentctl
   * doesn't count it.
   */
  manager?: Record<string, number>;
  /** Of manager: the extra requests, made only to carry on after an agentctl call that ran alone. Missing where none were counted. */
  managerRequests?: number;
  /**
   * Since cache reads are counted apart: the manager's new tokens by source (managerNewTokens) and
   * its cache reads by source (managerCacheReads, the extra requests' included). Runs counted
   * before have only `manager`, which mixes the two, and show no manager part.
   */
  managerNew?: Record<string, number>;
  managerReads?: Record<string, number>;
  /** The model and effort its replies actually ran at, in the order first seen. Missing on runs from before these were kept. */
  engines?: RunEngine[];
  /**
   * The task its session was on: the key its story starts with ("T-12: ..."), the latest one seen in
   * the run. Missing when its story named no task, and on runs from before these were kept.
   */
  task?: string;
  /**
   * Reports of finished work for the run: sent during it, and (afterResults of them) by its session
   * or its sub-agents after its request ended, as its tokens after it count (loopAttribution.ts).
   */
  results: number;
  /** Of results: those sent after the run's request ended. Missing where none were. */
  afterResults?: number;
  /**
   * Its sub-agents, in the run and after it (part of usage and after, not on top of them): how many
   * finished, and their tokens per model. Missing on runs that had none, and on runs from before
   * these were kept (Loop.subCountedAt).
   */
  subagents?: RunSubagents;
  /** Seconds the run spent in each status it named (`agentctl loop status`). Missing on runs from before these were kept. */
  statusSeconds?: Record<string, number>;
  /** Each stretch in a named status, in order: the first LIMITS.loopSegmentsKept. The one going now is the loop's `status`. */
  segments?: LoopSegment[];
  /**
   * True when the agent's request ended the run, not the agent (`loop end`). The agent can come back
   * to it in the same cycle (after a build it waited on): its next `loop run` then carries it on.
   */
  endedByTurn?: boolean;
  /** When the run was carried on after its request ended: its time up to then is already counted in its day. */
  resumedAt?: string;
  /** The stretches between its requests, when the agent had ended its turn and came back (a run carried on). */
  away?: { from: string; to: string }[];
  /** Seconds of its jobs' time (outside the agent's own) already counted in the days, by status. */
  jobSeconds?: Record<string, number>;
  /**
   * When its session lost track of it: the request it ran in ended, but its session never said so
   * for the run (its `loop run` never reached the session), so nothing after counted for it. The
   * status it named ends there; the rest of the run is unnamed. Set when the manager closes it.
   */
  lostAt?: string;
}

/** A run's sub-agents (LoopRun.subagents). */
export interface RunSubagents {
  /** Sub-agents that finished (or were cut off when the session ended). */
  count: number;
  /**
   * Their time, start to finish, all added up: they can run side by side, so it can be more than
   * the run's. Missing where not known (runs recounted from the reports kept).
   */
  seconds?: number;
  /** Their tokens, per model. */
  usage: TokenUsage[];
}

/** What a run waits in between its requests: the agent ended its turn, and comes back when a job is done. */
export const LOOP_STATUS_WAITING = 'Waiting';
/** A job's time in the queue before it runs: waiting for the lock. */
export const LOOP_STATUS_LOCKED = 'Locked';

export const LOOP_JOB_STATES = ['queued', 'running', 'done', 'failed'] as const;
export type LoopJobState = (typeof LOOP_JOB_STATES)[number];

/**
 * Work a run handed to a queue (a build, a test run, a tour under a lock), reported by the queue as it
 * goes: queued, running, done. Its time shows on the run that queued it, past the agent's own: queued
 * as Locked, running as its name.
 */
export interface LoopJob {
  /** The loop's id, a dash, and 8 hex characters. */
  id: string;
  /** The run that queued it: the loop's latest run then. */
  runId: string | null;
  /** A short category, like a status: "Build", "Tests", "Tour". */
  name: string;
  /** The lock it waits for, when the queue names it: the process jobs take turns at ("unreal build"). Jobs on one PC with one lock name wait for each other. */
  lock?: string;
  /**
   * The task it's for, as a story ("T-12: the boss arena"): the queue's `--task`, else the story its
   * loop's session was on when it was queued. Missing on jobs from before these were kept.
   */
  task?: string;
  /** Where `task` came from: the queue said so, or the session's story then. */
  taskFrom?: 'queue' | 'story';
  /** What it does with the lock, in a few words: "records the trailer", "runs the level tests", "checks the build's output". */
  reason?: string;
  state: LoopJobState;
  queuedAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

/** The most a job's reason keeps: a few words on what it does with the lock. */
export const LOOP_JOB_REASON_LENGTH = 120;

/** A job that never said it ended is counted as ended this long after it was queued. */
export const LOOP_JOB_MAX_SECONDS = 6 * 3600;
/** A job going this long is flagged (Loops tab, Locks review): most likely one that never said it ended. */
export const LOOP_JOB_LONG_SECONDS = 3 * 3600;

/** When a job ended, or counts as ended; null while it's still going. */
export function loopJobEnd(job: LoopJob, now: number): number | null {
  if (job.endedAt) return Date.parse(job.endedAt);
  const cap = Date.parse(job.queuedAt) + LOOP_JOB_MAX_SECONDS * 1000;
  return now >= cap ? cap : null;
}

/**
 * A run's time in its jobs, outside the agent's own: in order, not overlapping. The agent's own is
 * the run from its start to its end, less the stretches it was away between requests. A running job
 * comes before a queued one; queued shows as Locked.
 */
export function loopJobStretches(run: LoopRun, jobs: LoopJob[] | undefined, now: number): LoopSegment[] {
  const mine = (jobs ?? []).filter((j) => j.runId === run.id);
  if (mine.length === 0) return [];
  const start = Date.parse(run.startedAt);
  const end = run.endedAt ? Date.parse(run.endedAt) : now;
  const away = (run.away ?? []).map((a) => [Date.parse(a.from), Date.parse(a.to)] as const);
  const spans: { from: number; to: number; name: string; rank: number }[] = [];
  for (const j of mine) {
    const queued = Date.parse(j.queuedAt);
    const ended = loopJobEnd(j, now) ?? now;
    const began = j.startedAt ? Math.min(Date.parse(j.startedAt), ended) : ended;
    if (began > queued) spans.push({ from: queued, to: began, name: LOOP_STATUS_LOCKED, rank: 1 });
    if (j.startedAt && ended > began) spans.push({ from: began, to: ended, name: j.name, rank: 2 });
  }
  const points = [...new Set([start, end, ...away.flat(), ...spans.flatMap((s) => [s.from, s.to])])].sort((a, b) => a - b);
  const out: { name: string; from: number; to: number }[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const mid = (a + b) / 2;
    const agent = mid >= start && mid < end && !away.some(([f, t]) => mid >= f && mid < t);
    if (agent) continue;
    let best: (typeof spans)[number] | null = null;
    for (const s of spans) if (s.from <= mid && mid < s.to && (!best || s.rank > best.rank || (s.rank === best.rank && s.from < best.from))) best = s;
    if (!best) continue;
    const last = out[out.length - 1];
    if (last && last.name === best.name && last.to === a) last.to = b;
    else out.push({ name: best.name, from: a, to: b });
  }
  return out.map((s) => ({ name: s.name, from: new Date(s.from).toISOString(), to: new Date(s.to).toISOString() }));
}

/** POST /api/v1/loops/job, with a machine key: a job queued (with `loop` and `name`), or one changing state (with `job`). */
export interface LoopJobInput {
  /** The loop's id: needed to queue a job. */
  loop?: string;
  /** The job's id, from when it was queued: to change its state. */
  job?: string;
  name?: string;
  /** The lock it waits for ("unreal build"), given when it's queued. */
  lock?: string;
  /** The task it's for ("T-12" or "T-12: the boss arena"), given when it's queued. */
  task?: string;
  /** What it does with the lock ("records the trailer"), given when it's queued or starts. */
  reason?: string;
  state: LoopJobState;
}

/** An earlier version of a loop's instructions. */
export interface LoopInstructionsVersion {
  rev: number;
  text: string | null;
  at: string | null;
  by: 'agent' | 'owner' | null;
}

/** A stretch of a run in one status. */
export interface LoopSegment {
  name: string;
  from: string;
  to: string;
  /** For Locked: the lock it waited for, when the loop named it. */
  lock?: string;
}

/** GET /api/v1/loops/run?loop=<id>&run=<runId>, as the owner: what the agent did during one run, oldest first. */
export interface LoopRunDetailResponse {
  now: string;
  run: LoopRun;
  /** The run agent's activity, finished work and other reports from the run's start to its end (or now). */
  events: AgentEvent[];
  /** True when there were more than one answer holds: these are the earliest. */
  truncated: boolean;
}

/** A report of finished work sent during a run. */
export interface LoopResult {
  at: string;
  agentId: string;
  title: string;
  commitUrl: string | null;
  /** The key of the task moved to Done that this is, until a report of its work takes its place. */
  task?: string;
}

/** What the owner wrote to a loop: a question, a nudge, an order. The agent reads it at its next run, or at once if the session takes messages. */
export interface LoopComment {
  id: string;
  text: string;
  /** The owner's login, or the agent's name when `byAgent`. */
  from: string;
  /** Left by an agent (agentctl loop comment), not the person. */
  byAgent?: boolean;
  /** The session that left it, when `byAgent`: the loop's answer is posted back into it. Missing on comments from before. */
  fromAgentId?: string;
  /** When the answer was posted back into that session as a message. */
  replySentAt?: string | null;
  at: string;
  /** True when it was also posted into the session as a message when it was written. */
  sentNow: boolean;
  /** When a run handed it to the agent. */
  deliveredAt: string | null;
  reply: string | null;
  repliedAt: string | null;
  /** Asked with Ask why on a problem the Loops tab flagged: its reply shows on that problem. */
  problem?: LoopReviewProblem | null;
  /** Asked for from one of a review's suggestions: that review's id. A review's comments show folded into one line. */
  review?: string | null;
  /** The message that took it to the session, for what it's doing with it (live.ts). */
  messageId?: string;
  /** The tags in the reply that the manager knows. */
  refs?: import('./chat').ChatRef[];
}

/** One loop's totals for one day (UTC). Time is counted on the day it ended. */
export interface LoopDay {
  runs: number;
  idleRuns: number;
  /** Seconds spent in runs. */
  runSeconds: number;
  /** Seconds spent in each status the loop named, and how many times it entered each. */
  statusSeconds: Record<string, number>;
  statusCounts: Record<string, number>;
  /** Tokens its runs used that day, every model together. Missing on days from before these were kept. */
  tokens?: number;
  /**
   * Tokens counted for it that day outside its runs' requests (LoopRun.after): its session between
   * runs, and sub-agents that finished after their run. Missing on days with none.
   */
  afterTokens?: number;
}

/** What the loop says it's doing now, and since when. */
export interface LoopStatusNow {
  name: string;
  since: string;
  /** For Locked: the lock it waits for ("editor"), when the loop named it. */
  lock?: string;
  /**
   * The status a run starts in when it names none (LOOP_STATUS_DEFAULT). The first status the run
   * names replaces it, from the run's start; it counts only when the run is over without naming one.
   */
  auto?: boolean;
}

/** What a run is in until it names a status: it counts only if the run never names one. */
export const LOOP_STATUS_DEFAULT = 'Orient';

/** Where a status goes once a day has LIMITS.loopStatusesPerDay of them, and where a status that's really a sentence is shown. */
export const LOOP_STATUS_OTHER = 'Other';
/** A status is a short category the loop reuses, such as "Build" or "Locked": this many words and characters at most. */
export const LOOP_STATUS_MAX_WORDS = 3;
export const LOOP_STATUS_MAX_CHARS = 24;

/**
 * The category in what a loop said it's doing: "Build: finger-post letters fix" is "Build". Null
 * when it's a sentence rather than a category ("G5 removal and glint fix queued behind the lock").
 */
export function loopStatusName(raw: string): string | null {
  const head = raw.split(/[:;,(—–]|\s-\s/)[0]!.trim().replace(/\s+/g, ' ');
  if (!head || head.length > LOOP_STATUS_MAX_CHARS || head.split(' ').length > LOOP_STATUS_MAX_WORDS) return null;
  return head;
}

/**
 * The statuses a loop can name, so every loop's time adds up the same way. Agents pick one of
 * these; common other words for them (LOOP_STATUS_ALIASES) are taken as them.
 */
export const LOOP_STATUSES = [
  'Orient',
  'Plan',
  'Code',
  'Build',
  'Tests',
  'Debug',
  'Profile',
  'Review',
  'Commit',
  'Release',
  'Docs',
  'Design',
  'Art',
  'Feedback',
  'Cleanup',
  'Locked',
  'Waiting',
] as const;

/** Other words agents use for the statuses, lower case. */
export const LOOP_STATUS_ALIASES: Record<string, (typeof LOOP_STATUSES)[number]> = {
  orienting: 'Orient', read: 'Orient', reading: 'Orient', setup: 'Orient', start: 'Orient', starting: 'Orient', triage: 'Orient', research: 'Orient',
  planning: 'Plan', scope: 'Plan', scoping: 'Plan',
  coding: 'Code', implement: 'Code', implementing: 'Code', fix: 'Code', fixing: 'Code', edit: 'Code', editing: 'Code', refactor: 'Code', refactoring: 'Code', dev: 'Code', work: 'Code', working: 'Code',
  building: 'Build', compile: 'Build', compiling: 'Build', bake: 'Build', baking: 'Build',
  test: 'Tests', testing: 'Tests', verify: 'Tests', verifying: 'Tests', check: 'Tests', checks: 'Tests', checking: 'Tests', qa: 'Tests',
  debugging: 'Debug', investigate: 'Debug', investigating: 'Debug', diagnose: 'Debug',
  perf: 'Profile', profiling: 'Profile', optimize: 'Profile', optimizing: 'Profile', benchmark: 'Profile', benchmarking: 'Profile',
  reviewing: 'Review', audit: 'Review',
  committing: 'Commit', push: 'Commit', pushing: 'Commit', merge: 'Commit', merging: 'Commit',
  deploy: 'Release', deploying: 'Release', ship: 'Release', shipping: 'Release', releasing: 'Release', upload: 'Release', uploading: 'Release', publish: 'Release', publishing: 'Release',
  doc: 'Docs', documentation: 'Docs', writing: 'Docs',
  designing: 'Design',
  asking: 'Feedback',
  cleaning: 'Cleanup', clean: 'Cleanup', prune: 'Cleanup', pruning: 'Cleanup', tidy: 'Cleanup',
  lock: 'Locked', queued: 'Locked', queue: 'Locked', blocked: 'Locked',
  wait: 'Waiting', idle: 'Waiting', sleeping: 'Waiting',
};

/**
 * The standard status in what a loop said: "Build: finger-post letters fix" and "building" are
 * Build. Null when it's none of LOOP_STATUSES or their other words ("1543", "1403 round d").
 */
export function standardLoopStatus(raw: string): (typeof LOOP_STATUSES)[number] | null {
  const head = loopStatusName(raw);
  if (!head) return null;
  const key = head.toLowerCase();
  const first = key.split(' ')[0]!;
  for (const k of [key, first]) {
    const exact = LOOP_STATUSES.find((s) => s.toLowerCase() === k);
    if (exact) return exact;
    if (LOOP_STATUS_ALIASES[k]) return LOOP_STATUS_ALIASES[k]!;
  }
  return null;
}

/** How a status is shown: its standard name, or Other for one kept from before they were checked. */
export const shownLoopStatus = (raw: string) => (raw === LOOP_STATUS_OTHER ? raw : (standardLoopStatus(raw) ?? LOOP_STATUS_OTHER));
/** A status longer than this is counted as this long: the loop forgot to say it ended. */
export const LOOP_STATUS_MAX_SECONDS = 12 * 3600;

export interface Loop {
  /** From the project and name, so the same loop keeps its history across sessions. */
  id: string;
  name: string;
  project: string | null;
  /** The agent that ran it last. */
  agentId: string;
  agentName: string;
  kind: AgentKind;
  machine: string;
  keyName: string;
  /** What the agent does each run (Markdown). The owner can edit it; the agent gets the latest at each run. */
  instructions: string | null;
  /** Counts up with each change to the instructions. */
  instructionsRev: number;
  instructionsAt: string | null;
  instructionsBy: 'agent' | 'owner' | null;
  /** The revision the agent got at its last run. */
  instructionsSeenRev: number;
  /** The versions they replaced, newest first: the latest LIMITS.loopInstructionsKept. Missing on loops from before these were kept. */
  instructionsHistory?: LoopInstructionsVersion[];
  /**
   * The cadence in force: the one the owner set (on the Loops tab, or by asking an agent, which
   * sets it with loop set --asked) or auto set, else the one its agent last gave. Null when none
   * was ever given.
   */
  cadenceSeconds: number | null;
  /** Who set cadenceSeconds. The owner's (or auto's) stays until the owner changes it: an agent's --every doesn't. Missing: the agent. */
  cadenceBy?: CadenceSetBy | null;
  /** Always null now: a cadence the owner picks is the one in force at once. One left on an old loop is taken as set. */
  wantedCadenceSeconds: number | null;
  /** The owner paused it: the agent is told to do nothing at each run until it's resumed. */
  paused: boolean;
  /**
   * The project's lead loop: it takes in what the person sends, gives each task an owner (its
   * Loop: line), hands work to the project's other loops, and doesn't build. One per project, picked
   * by the owner on the Loops tab, or by an agent they asked (loop set --lead --asked).
   */
  lead?: boolean;
  /** The owner's name for it, shown in place of `name`. The agent still runs it by `name`. */
  title?: string | null;
  /** The owner's one line on what it does (its tagline), shown under its name. Unset, the card shows proposedSummary, else one taken from the instructions (loopSummary). */
  summary?: string | null;
  /**
   * The tagline its agent wrote for the person (loop set --tagline), shown marked until the person
   * keeps it (or writes their own) as `summary`. The instructions are written for the agent, so a
   * line taken from them reads badly; `loop run` asks for one while the loop has neither.
   */
  proposedSummary?: string | null;
  /** What its session runs with (model, effort, fast mode, compact at), given when the manager starts or resumes it. */
  runSettings?: import('./loopRunSettings').LoopRunSettings | null;
  /** When the owner last changed runSettings. */
  runSettingsAt?: string | null;
  /** When the manager last started or resumed its session with them: older than runSettingsAt, they're not applied yet. */
  runSettingsAppliedAt?: string | null;
  /** It alternates two efforts by day: runSettings.effort is the one whose turn it is. */
  effortTest?: import('./loopRunSettings').LoopEffortTest | null;
  /** Its home subscription (subscriptions.ts), picked on the Subscriptions tab. Unset: main, the account each PC is signed in to. */
  subscription?: string | null;
  /** The subscription the manager last opened its session on, and whether failover picked it. Missing: never opened by the manager, so main. */
  subscriptionNow?: { id: string; at: string; auto: boolean } | null;
  /** The owner set its cadence to follow its runs: after each run it's asked for autoCadenceSeconds(runs). */
  autoCadence?: boolean;
  /** The owner asked to resume it: its PC's heartbeat reopens the session that ran it. */
  resume?: LoopResume | null;
  /**
   * Paused, its session dropped its schedule: only a message starts it again. `sentAt` and
   * `messageId`: the owner resumed it and that message went out. Cleared by its next run that isn't paused.
   */
  resumeWait?: { since: string; sentAt?: string; messageId?: string } | null;
  /** What it does after idle runs in a row (loopIdle.ts), when the owner changed it. */
  idleSettings?: import('./loopIdle').LoopIdleSettings | null;
  /** Slowed down after idle runs in a row: it runs this often until a run has work (`over`: one had, and its next run checks its schedule). `wokenAt`: asked to run sooner, for new work. */
  idleSlow?: { seconds: number; runs: number; at: string; over?: true; wokenAt?: string } | null;
  /** Stopped after this many idle runs in a row: its session was told to cancel its schedule (resumeWait), and new work starts it again. */
  idleStop?: { at: string; runs: number } | null;
  /** Idle runs before this don't count: it was started again, or its cadence was set, then. */
  idleFrom?: string | null;
  /** How many tokens its session's conversation held at its latest reply. */
  context?: { tokens: number; at: string; agentId: string } | null;
  /** The latest compactions of its session's conversation and of its sub-agents' (`sub`), newest first. */
  compactions?: (Compaction & { sub?: true })[];
  /** The latest sub-agents of its session that finished, newest first, and the tool calls each made. */
  subAgents?: { id: string; name: string; at: string; calls: number }[];
  /** When the manager last asked for its conversation to be compacted between runs. */
  compactAskedAt?: string;
  /** When its agent last asked for a fresh session (agentctl loop restart). */
  freshAskedAt?: string;
  /** An account's limit stopped it: the manager resumes it once an account has room. Cleared when its session reopens, or by its next run that isn't stopped. */
  limited?: LoopLimited | null;
  /** The latest cadence asked for, and how far the agent got with it. */
  cadenceChange?: CadenceChange | null;
  /** Reviews asked of its agent, newest first: the latest LIMITS.loopReviewsKept. */
  reviews?: LoopReview[];
  /** Newest first, the latest LIMITS.loopRunsKept. */
  runs: LoopRun[];
  runCount: number;
  idleCount: number;
  lastRunAt: string | null;
  usageTotals: TokenUsage[];
  /** Newest first, the latest LIMITS.loopResultsKept. */
  results: LoopResult[];
  resultCount: number;
  /** Oldest first, the latest LIMITS.loopCommentsKept. */
  comments: LoopComment[];
  /**
   * Feedback answered (a playtest note on its release, say) after the session that asked had
   * stopped and with no session of the loop taking messages: the loop's next run hands them over.
   */
  feedbackWaiting?: string[];
  /** Totals by UTC day ("2026-11-30"), the latest LIMITS.loopDaysKept. Missing on loops from before these were kept. */
  days?: Record<string, LoopDay>;
  /** What it says it's doing now, if it said. Ends with the run. */
  status?: LoopStatusNow | null;
  /** Work its runs handed to a queue, newest first: the latest LIMITS.loopJobsKept. */
  jobs?: LoopJob[];
  /**
   * The tasks queued for it, in the order to do them: at most LIMITS.loopQueue, kept full by its
   * project's lead (or the person, on the Loops tab). Each run is told them and works them first to
   * last; a task that's done or dropped leaves it. Missing: none was ever queued.
   */
  queue?: LoopQueueItem[];
  /**
   * When the manager began counting what its runs use after their requests (LoopRun.after,
   * LoopDay.afterTokens): its kept runs and days were recounted then from the reports kept. Missing
   * on loops not listed since; the next listing recounts them.
   */
  afterCountedAt?: string;
  /**
   * When the manager began keeping each run's sub-agents (LoopRun.subagents) and the finished work
   * that came after its request (LoopRun.afterResults): its kept runs were recounted then from the
   * reports kept. Missing on loops not listed since; the next listing recounts them.
   */
  subCountedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** A task queued for a loop (Loop.queue): its key in the loop's project, and who queued it when. */
export interface LoopQueueItem {
  key: string;
  at: string;
  /** The lead loop's name (or the agent's) that queued it, or "owner" for the person. */
  by: string;
}

/**
 * POST /api/v1/loops/queue, as the owner or with a machine key: the tasks queued for a loop, in
 * order, in place of what it had (an empty list clears it). Each must be an open task of its
 * project; one with no owner becomes the loop's, and one in another loop's queue leaves that.
 */
export interface LoopQueueInput {
  /** The loop's id. */
  loop: string;
  keys: string[];
  /** The session sending it, with a machine key: says who queued them. */
  agentId?: string;
  /** The person only: past LIMITS.loopQueue, up to LIMITS.loopQueueMost (a task they add from the loop's card). */
  over?: boolean;
}

export interface LoopQueueResponse extends WriteResponse<Loop> {
  /** The tasks queued, in order. */
  tasks: TaskSummary[];
}

/** Why and since when a loop is stopped at an account's limit, and the manager's tries at bringing it back. */
export interface LoopLimited {
  at: string;
  /** limit: an account at its cap or usage limit, which resets by itself. account: billing or sign-in, which only a working request shows is over. */
  kind: 'limit' | 'account';
  /** When an account is expected to have room; null when that isn't known. */
  until: string | null;
  /** How often the manager has tried to resume it since, and when it last did: each try waits longer than the one before. */
  tries?: number;
  triedAt?: string | null;
  /** It was to restart in a new session. */
  fresh?: boolean;
}

export interface LoopResume {
  at: string;
  by: string;
  machine: string;
  agentId: string;
  /** When the PC's heartbeat took the order; null until then. */
  sentAt: string | null;
  /** What the PC did: null until it says. */
  status: 'opened' | 'failed' | null;
  reason: string | null;
  /** Its session was open: the PC ends it between runs first, so it reopens with the loop's settings. */
  restart?: boolean;
  /** The subscription it reopens on: the one picked when it was asked for (subscriptions.ts). */
  subscription?: string | null;
  /** The manager asked for it, to move the loop off a full subscription or back home. */
  auto?: boolean;
  /** Ends its session without waiting for a quiet moment (its subscription is full, or the owner said Restart now). */
  force?: boolean;
  /** In a new session, with a new conversation (Restart), rather than the one that ran it. */
  fresh?: boolean;
  /** Its conversation is compacted before it reopens (loopContext.ts). */
  compact?: boolean;
  /** Its PC came back from being off or asleep then: how long the order waits counts from here. */
  since?: string;
  /** A restart its PC hasn't done yet: what the PC said it waits for, and when it last said so. */
  waiting?: { reason: string; at: string } | null;
}

/** How long a resume order waits for its PC before it's given up. */
export const LOOP_RESUME_WAIT_MS = 15 * 60_000;
/** A restart also waits for a quiet moment between the loop's runs: longer. */
export const LOOP_RESTART_WAIT_MS = 90 * 60_000;
/** An order made while its PC was off waits for it to come back, but no longer than this. */
export const LOOP_RESUME_KEEP_MS = 24 * 60 * 60_000;

/** A loop with how its agent is doing now. */
export interface LoopView extends Loop {
  /** Null when the agent is gone. */
  agentState: AgentState | null;
  /** When its agent last went idle (Agent.idleAt), and when its latest request started: they tell a run still going from one its session lost. */
  agentIdleAt?: string | null;
  agentTurnStartedAt?: string | null;
  /** While its session is stopped on the person ("waiting"): what it said it waits on, and the prompts it's stopped on (with approvals on its PC). */
  agentWaitingOn?: string | null;
  agentPermissions?: AgentPermission[];
}

/** A run counts as lost this long after its request ended without it: the report that ends it can come a little after. */
export const LOOP_RUN_LOST_AFTER_MS = 2 * 60_000;
/** The PC's clock and the manager's can differ: a request has to end this long after the run (re)started to count. */
const LOOP_RUN_CLOCK_SLACK_MS = 60_000;

/**
 * The open run its session lost track of, and the last it heard from it: the request the run was
 * (re)started in has ended, or a newer one began, yet nothing ended the run. A session that knows its
 * run ends it with the request, so its session never noted it (its `loop run` output was cut short)
 * or the report that ended it was lost. Nothing it does now counts for the run: not its tokens,
 * finished work or statuses. The manager ends it at the loop's next `loop run`. Null while the run
 * is still in its request, or when there is nothing to go on.
 */
export function lostLoopRun(loop: Pick<LoopView, 'runs' | 'agentId' | 'status' | 'agentIdleAt' | 'agentTurnStartedAt'>, now: number): { run: LoopRun; lastWord: string } | null {
  const run = loop.runs[0];
  if (!run || run.endedAt || run.agentId !== loop.agentId) return null;
  const since = run.resumedAt ?? run.startedAt;
  const after = Date.parse(since) + LOOP_RUN_CLOCK_SLACK_MS;
  const over = [loop.agentIdleAt, loop.agentTurnStartedAt].filter((t): t is string => Boolean(t) && Date.parse(t!) > after).sort()[0];
  if (!over) return null;
  // The last the run heard from its session: its start, or a status it named.
  let lastWord = since;
  for (const s of run.segments ?? []) if (s.to > lastWord) lastWord = s.to;
  if (loop.status && !loop.status.auto && loop.status.since > lastWord) lastWord = loop.status.since;
  // Just after its request ended, the report that ends the run may still be on its way.
  if (now - Date.parse(over) < LOOP_RUN_LOST_AFTER_MS && Date.parse(over) - Date.parse(lastWord) < LOOP_RUN_LOST_AFTER_MS) return null;
  return { run, lastWord };
}

/** A job the loop's latest run queued that is still going (the newest), or null. Older runs' jobs don't count: the loop has moved on from them. */
export function loopRunJob(loop: Pick<Loop, 'runs' | 'jobs'>, now: number): LoopJob | null {
  const run = loop.runs[0];
  if (!run) return null;
  return (loop.jobs ?? []).filter((j) => j.runId === run.id && loopJobEnd(j, now) === null).at(-1) ?? null;
}

/** The oldest job the loop queued, in any run, that hasn't said it's done (and isn't past LOOP_JOB_MAX_SECONDS), or null. */
export function loopOpenJob(loop: Pick<Loop, 'jobs'>, now: number): LoopJob | null {
  return (loop.jobs ?? []).find((j) => loopJobEnd(j, now) === null) ?? null;
}

/**
 * Whether a run is going now, as the Loops tab shows it Running: its latest run is open and its session
 * is alive (and hasn't lost it), or that run has ended and a job it queued still goes. A shutdown
 * asks the same, so the two never disagree.
 */
export function loopRunGoing(loop: Pick<LoopView, 'runs' | 'jobs' | 'agentId' | 'status' | 'agentState' | 'agentIdleAt' | 'agentTurnStartedAt'>, now: number): boolean {
  const run = loop.runs[0];
  if (!run) return false;
  const alive = loop.agentState === 'working' || loop.agentState === 'waiting' || loop.agentState === 'idle';
  if (!run.endedAt) return alive && !lostLoopRun(loop, now);
  return loopRunJob(loop, now) !== null;
}

/** Whether something runs the loop, idle between runs too: what the Loops tab lists under Running. Not one that's paused, resting or whose session ended. */
export function loopAtWork(loop: Parameters<typeof loopRunGoing>[0] & Pick<LoopView, 'paused' | 'idleStop'>, now: number): boolean {
  if (loopRunGoing(loop, now)) return true;
  const alive = loop.agentState === 'working' || loop.agentState === 'waiting' || loop.agentState === 'idle';
  return alive && (lostLoopRun(loop, now) !== null || (!loop.paused && !loop.idleStop));
}

/** POST /api/v1/loops/run, with a machine key: the start of a run. Makes the loop the first time. */
export interface LoopRunInput {
  agentId: string;
  name: string;
  /** Defaults to the agent's project. */
  project?: string;
  /** How often the loop runs, as scheduled now. */
  cadenceSeconds?: number;
  /** Kept only when the loop has no instructions yet: after that, change them with /loops/set. */
  instructions?: string;
  /** The status the run starts in, as `/loops/status` takes it. */
  status?: string;
  /** There is work the manager doesn't know of (the person asked for the run, say): don't stop it for idle runs. */
  wake?: boolean;
  test?: boolean;
}

export interface LoopRunResponse extends WriteResponse<Loop> {
  runId: string;
  loopUrl: string;
  /** True when the instructions changed since the agent's last run. */
  instructionsChanged: boolean;
  /** Comments the agent hasn't been handed yet, oldest first. This answer hands them over. */
  comments: LoopComment[];
  /** Its runs come further apart than the cadence set: its schedule didn't change. `runs`: late runs in a row. */
  cadenceLate?: { seconds: number; gapSeconds: number; runs?: number };
  /** Reviews asked and not handed over yet, oldest first, each with what to do. */
  reviews?: { id: string; prompt: string }[];
  /**
   * The open tasks of its project the person marked High or Extra high: its own, and those no loop
   * owns (listed for its project's lead, or for every loop when there's none). Its warnings say the same.
   * Missing when there are none.
   */
  urgentTasks?: import('./loops').UrgentTasks;
  /** The open tasks queued for it, in order (Loop.queue): its warnings say the same. Missing when none ever were. */
  queue?: import('./loops').QueuedTask[];
  /** Paused, and its session gets a message when it's resumed: stop its schedule, no checking back. */
  resumeMessage?: true;
  /** Stopped after idle runs in a row, with nothing new: the run does nothing and cancels the schedule (stored.instructions say how). */
  idleStopped?: true;
  /** Its account is at its cap with no other to move to: why. The run must stop (stored.instructions say how). */
  capped?: string;
}

/** Who set a loop's cadence: the owner (on the Loops tab, or by asking an agent), auto (from its runs, which the owner turned on), or its agent's --every. */
export type CadenceSetBy = 'owner' | 'auto' | 'agent';

/**
 * Where a cadence change has got to: set (by the owner, or by auto; the step is still named
 * "asked"), seen by the agent at a run, rescheduled (the agent confirmed it), then on time or late,
 * from the gap before each run after it saw it.
 */
export type CadenceStepName = 'asked' | 'seen' | 'rescheduled' | 'onTime' | 'late';

export interface CadenceStep {
  step: CadenceStepName;
  at: string;
  note?: string;
  /** On a late step: late runs in a row. */
  runs?: number;
}

export interface CadenceChange {
  seconds: number;
  /** From seconds before it, when it had one. */
  fromSeconds: number | null;
  by: 'owner' | 'auto';
  steps: CadenceStep[];
}

export const CADENCE_STEP_LABEL: Record<CadenceStepName, string> = {
  asked: 'Set',
  seen: 'Agent saw it',
  rescheduled: 'Rescheduled',
  onTime: 'On time',
  late: 'Late',
};

/**
 * A loop review: one turn of making a loop better. The manager names what its own numbers show
 * (findings), a reviewer explains them from the project (a fresh, read-only session in the loop's
 * folder; the loop's own agent when that can't be started), its suggestions are done or skipped one
 * by one, and the runs since are set against the numbers from before.
 */
export const LOOP_REVIEW_QUESTIONS = [
  { id: 'goal', title: 'Goal and instructions', text: 'Is the loop doing what its instructions say? Which instructions are unclear, contradictory, never followed or out of date for the project as it is now?' },
  { id: 'time', title: 'Where the time goes', text: 'Where does a run spend its time, step by step, and what could be faster, cached, batched or skipped?' },
  { id: 'startup', title: 'Startup each run', text: 'What does every run redo before it gets to work (files read, checks, commands), and which of that rarely changes?' },
  { id: 'cost', title: 'Tokens', text: 'What makes a run use the tokens it does (context it carries, files it rereads, output it writes, sub-agents), and where could it use fewer?' },
  { id: 'failures', title: 'Failures and retries', text: 'What fails, gets retried or gives up (builds, tests, locks, tools), and what is the cause in the code or scripts?' },
  { id: 'code', title: 'Code it relies on', text: 'Which code, scripts and config does the loop rely on? Are any fragile, slow, duplicated or out of date?' },
  { id: 'cadence', title: 'Cadence and idle runs', text: 'Is the cadence right? When a run finds nothing to do, what would have kept it working (the next task, a default, work to do meanwhile)? Where there is truly nothing, could it tell sooner, run less often or be triggered instead?' },
  { id: 'overlap', title: 'Other loops', text: 'Does it wait on, block or redo the work of the other loops in the project (locks, shared files, the same checks)?' },
  { id: 'results', title: 'What it delivers', text: 'What has the loop actually delivered lately, and is that worth its time and tokens? What should it stop doing?' },
] as const;

/** Fresh sessions reviewing loops on one PC at a time: with more asked (Review all), the rest wait their turn. */
export const LOOP_REVIEWS_AT_ONCE = 3;

export type LoopReviewQuestionId = (typeof LOOP_REVIEW_QUESTIONS)[number]['id'];

export type LoopReviewSeverity = 'high' | 'medium' | 'low';

/** Something the manager's own numbers show about a loop, with the question it raises for the reviewer. */
export interface LoopFinding {
  id: string;
  severity: LoopReviewSeverity;
  title: string;
  detail: string;
  question: string;
}

/** A loop's numbers over a set of its runs: the baseline a review is measured against. Null where there's nothing to go on. */
export interface LoopReviewMetrics {
  /** Ended runs counted. */
  runs: number;
  workRuns: number;
  /** A run with work, start to end, on average. */
  runSeconds: number | null;
  /** The share of runs with nothing to do, 0 to 1. */
  idleShare: number | null;
  /** Shares of the runs' time, 0 to 1. */
  lockedShare: number | null;
  waitingShare: number | null;
  orientShare: number | null;
  /** All a run used (its requests' own tokens and those counted after them), on average over runs that reported any. */
  tokensPerRun: number | null;
  /** True where tokensPerRun leaves cache reads out (totalTokens), as since 2026-12-07: older reviews' counted them. */
  uncached?: boolean;
  /**
   * Of tokensPerRun, the part counted after a run's requests (LoopRun.after). Missing on reviews
   * from before that was counted: their tokensPerRun is the requests' own (reviewTokens).
   */
  afterPerRun?: number | null;
  /**
   * Agent Manager Delux's own part of those tokens (LoopRun.manager), 0 to 1, over the runs whose
   * sessions counted it; null without any. Missing on reviews from before it was kept.
   */
  managerShare?: number | null;
  resultsPerRun: number | null;
  /** How far apart runs start (median). */
  gapSeconds: number | null;
}

/** One point in a review: what it is, and where in the project ("path/to/file.ts:42" or ":40-60"). */
export interface LoopReviewItem {
  text: string;
  refs?: string[];
  /** Issues only. */
  severity?: LoopReviewSeverity;
}

export const LOOP_REVIEW_EFFORTS = ['small', 'medium', 'large'] as const;
export const LOOP_REVIEW_KINDS = ['instructions', 'code', 'cadence', 'other-loop', 'other'] as const;

/** A change the review suggests, most worth doing first. */
export interface LoopReviewSuggestion {
  /** The change in about 5 words, for lists. Missing on reviews from before it was asked for. */
  title?: string;
  text: string;
  /** The evidence for it. */
  why?: string;
  /** What it would save or fix, with a number where there is one: "about 4 min a run". */
  saves?: string;
  effort?: (typeof LOOP_REVIEW_EFFORTS)[number];
  /** What would change. */
  kind?: (typeof LOOP_REVIEW_KINDS)[number];
  refs?: string[];
  /** What the owner did with it: asked the loop's agent to do it (a comment on the loop), or skipped it. */
  state?: 'asked' | 'skipped';
  stateAt?: string;
  /** The comment that asked for it; its reply says it's done. */
  commentId?: string;
  /** The earlier suggestion it takes back, by its number there ("1.3"): earlier reviews are given numbered. */
  undoes?: string;
  /** In the reviews the owner reads only: where it has got to (done once the tasks it was filed as are), and its effect since. */
  progress?: import('./reviewOutcome').SuggestionProgress | null;
  effect?: import('./reviewOutcome').SuggestionEffect | null;
}

export interface LoopReviewAnswer {
  summary: string;
  working: LoopReviewItem[];
  notWorking: LoopReviewItem[];
  issues: LoopReviewItem[];
  suggestions: LoopReviewSuggestion[];
  /** Each question asked, answered. */
  answers: { question: string; answer: string; refs?: string[] }[];
  /** The loop's instructions as the reviewer would rewrite them, when it suggests a change. */
  instructions?: string | null;
  /** The cadence the reviewer suggests, when it suggests a change. */
  cadenceSeconds?: number | null;
}

/** Where the reviewed code is, so references can link to it. */
export interface LoopReviewSource {
  sha: string;
  /** The web address of a file at that commit, less the path: "https://github.com/o/r/blob/<sha>/". */
  fileBase: string | null;
}

export interface LoopReview {
  id: string;
  by: string;
  askedAt: string;
  /** Who reviews: a fresh read-only session on the loop's PC, or the loop's own agent. */
  reviewer: 'session' | 'loop';
  /** The questions asked, as their text: the findings' first, then the standing ones picked, then the owner's own. */
  questions: string[];
  /** What the manager's numbers showed when it was asked. */
  findings: LoopFinding[];
  /** The loop's numbers when it was asked. */
  metrics: LoopReviewMetrics;
  /** The manager's numbers on the loop as text, sent with the questions. Empty in lists (GET /loops). */
  facts: string;
  /** What came of the earlier reviews of the same item, as the reviewer was told it. Missing on the first, and on reviews from before. */
  earlier?: string;
  /**
   * For a fresh session: when its PC's heartbeat took the order, and how starting it went. `heldAt`
   * is set on one that waited its turn (LOOP_REVIEWS_AT_ONCE): when it began to, then when its turn came.
   */
  launch?: { sentAt: string | null; status: 'started' | 'failed' | null; reason: string | null; heldAt?: string } | null;
  /** For the loop's own agent: posted into the session when asked (messages on), or not. */
  sentNow: boolean;
  /** For the loop's own agent: when a run of the loop handed it over. */
  deliveredAt: string | null;
  /** When the reviewer began on it. */
  startedAt?: string | null;
  /** The reviewer gave up, and why. */
  failed?: string | null;
  answeredAt: string | null;
  /** Null until answered, and in lists (GET /loops): GET /loops/reviews has it. */
  answer: LoopReviewAnswer | null;
  /** In lists (GET /loops) only: how many of its suggestions are neither asked for nor skipped yet. */
  undecided?: number;
  source?: LoopReviewSource | null;
  /** What the review itself took, when a fresh session did it. */
  cost?: { usd: number | null; seconds: number | null } | null;
  /** References the reviewer gave that are not files in the project: left out. */
  refsDropped?: number;
  /** Asked with Ask why on a problem the Loops tab flagged: its answer shows on that problem. */
  problem?: LoopReviewProblem | null;
}

/** The problem an Ask why was about: `key` names that one instance of it (its title and the run it follows). */
export interface LoopReviewProblem {
  key: string;
  title: string;
}

/** POST /api/v1/loops/review, as the owner. */
export interface LoopReviewAskInput {
  id: string;
  questions: LoopReviewQuestionId[];
  /** More to ask, in the owner's words. */
  extra?: string;
  /** Ask the loop's own agent, not a fresh session. */
  byLoopAgent?: boolean;
  /** Asked with Ask why on a flagged problem. */
  problem?: LoopReviewProblem;
}

/** POST /api/v1/loops/review-answer, with a machine key. With none of answer and failed, says the reviewer began on it. */
export interface LoopReviewAnswerInput {
  loop: string;
  review: string;
  answer?: LoopReviewAnswer;
  failed?: string;
  source?: LoopReviewSource;
  cost?: { usd: number | null; seconds: number | null };
  refsDropped?: number;
}

/** A review for a PC's heartbeat to start a reviewer for: in the folder of the session that ran the loop. */
export interface LoopReviewOrder {
  loop: string;
  review: string;
  agentId: string;
  name: string;
  /** A session of the same project will do for the folder when the loop's own is forgotten. */
  project: string | null;
}

/** POST /api/v1/loops/review-launch, with a machine key: whether the PC started the reviewer. */
export interface LoopReviewLaunchInput {
  loop: string;
  review: string;
  machine: string;
  status: 'started' | 'failed';
  reason?: string;
}

/** GET /api/v1/loops/review-job?loop=&review=, with a machine key: what a reviewer needs. */
export interface LoopReviewJob {
  review: LoopReview;
  prompt: string;
  /** The API key to run the reviewer on (its Windows user variable, from subscriptionVar); missing or null: the PC's own sign-in. */
  apiKey?: { id: string; name: string } | null;
  /** Without an API key: the plans to try, best first; one stopped at its limit gives way to the next. Missing from an older API: the PC's own sign-in. */
  plans?: { id: string; name: string }[];
  loop: { id: string; name: string; agentId: string; runs: { agentId: string; startedAt: string; endedAt: string | null; idle: boolean; note: string | null }[] };
}

/** POST /api/v1/loops/review-suggestion, as the owner: ask the loop's agent to do a suggestion, skip it, or take that back. */
export interface LoopReviewSuggestionInput {
  id: string;
  review: string;
  index: number;
  action: 'do' | 'skip' | 'reset';
}

/**
 * POST /api/v1/loops/approve-suggestions {"ids"}, as the owner (the Loops tab's Approve all): every
 * review suggestion of these loops neither asked for nor skipped yet is asked of its loop's agent.
 */
export interface LoopApproveAllResponse {
  /** How many suggestions were asked for, and of how many loops. */
  approved: number;
  loops: number;
}

/** A review suggestion waiting on the owner that has no short title (its review was from before they were asked for one). */
export interface UntitledSuggestion {
  loop: string;
  name: string;
  project: string | null;
  review: string;
  index: number;
  text: string;
}

/** POST /api/v1/loops/suggestion-titles, with a machine key: short titles for waiting suggestions. */
export interface SuggestionTitle {
  loop: string;
  review: string;
  index: number;
  /** The change in about 5 words. */
  title: string;
}

/** How far apart runs may come and still be on a cadence: half again, and two minutes for the run itself. */
export function cadenceAllowedGapSeconds(seconds: number): number {
  return Math.round(seconds * 1.5) + 120;
}

/** POST /api/v1/loops/end, with a machine key: the run is over. */
/** How a run ended, said in its final message: the line for the person, and whether there was nothing to do. */
export interface LoopRunEnd {
  note: string;
  idle: boolean;
}

export interface LoopEndInput {
  agentId: string;
  /** The loop's id. */
  loop: string;
  note?: string;
  idle?: boolean;
  /**
   * The status for the run's time no status was named for. A run that did something must name at
   * least one: one that named none (with /loops/status) can't end without this.
   */
  status?: string;
}

/** POST /api/v1/loops/set, with a machine key: the agent changes its loop, or confirms a new cadence. */
export interface LoopSetInput {
  agentId: string;
  name: string;
  project?: string;
  cadenceSeconds?: number;
  instructions?: string;
  /** The loop's tagline, for the person: proposed (proposedSummary), or theirs with `asked`. */
  summary?: string;
  /** Makes it the project's lead loop (true) or not (false). Only with `asked`: the person picks the lead. */
  lead?: boolean;
  /**
   * The person asked for this cadence or tagline in the session, in their own words: it becomes
   * theirs, as if they set it on the Loops tab, and no --every changes the cadence. Without it, an
   * agent can't change a cadence or tagline the person set. Goes with cadenceSeconds or summary.
   */
  asked?: boolean;
}

/**
 * POST /api/v1/loops/status, with a machine key: what the loop is doing now, as a short category
 * ("Build", "Tests", "Locked" while it waits for something another loop has). The Loops tab adds
 * up the time in each. It lasts until the next status or the end of the run.
 */
export interface LoopStatusInput {
  /** The loop's id. */
  loop: string;
  /** Null or left out ends the current status without starting another. */
  status?: string | null;
  /** With Locked: the lock it waits for ("editor"). */
  lock?: string;
}

/** POST /api/v1/loops/reply, with a machine key: the agent answers a comment. */
export interface LoopReplyInput {
  loop: string;
  comment: string;
  text: string;
}

/** POST /api/v1/loops/update, as the owner. Only what's given changes. */
export interface LoopUpdateInput {
  id: string;
  instructions?: string;
  /**
   * Sets the cadence in force: the loop's agent is told, and its --every can't change it. Null hands
   * it back to the agent's own.
   */
  cadenceSeconds?: number | null;
  /** The old name of cadenceSeconds, still taken. */
  wantedCadenceSeconds?: number | null;
  paused?: boolean;
  /** The owner's name for the loop; null or empty goes back to its own name. */
  title?: string | null;
  /** One line on what it does; null or empty goes back to the one taken from the instructions. */
  summary?: string | null;
  /** Null goes back to the project's settings. Another effort ends the loop's effort test. */
  runSettings?: import('./loopRunSettings').LoopRunSettings | null;
  /** Two efforts to alternate by day, the first one first; null ends the test and puts back the effort from before it. */
  effortTest?: [import('./loopRunSettings').LoopEffort, import('./loopRunSettings').LoopEffort] | null;
  /** Its home subscription's id; null or "main" is main. The manager moves its session there at a quiet moment between runs. */
  subscription?: string | null;
  /** True sets the cadence its runs take (autoCadenceSeconds), and keeps it there; a cadenceSeconds turns it off. */
  autoCadence?: boolean;
  /** True makes it the project's lead loop (the one there was stops being it); false makes it a loop like the others. */
  lead?: boolean;
  /** What it does after idle runs in a row; null goes back to the usual. */
  idleSettings?: import('./loopIdle').LoopIdleSettings | null;
}

/**
 * POST /api/v1/loops/set-all, as the owner (the Loops tab's Set all loops): the same change to
 * many loops at once. Each field given is set on every one; a field left out stays as each has it.
 */
export interface LoopSetAllInput {
  ids: string[];
  /** The cadence in force for each, as the card's picker sets it: each agent is told to reschedule. */
  cadenceSeconds?: number;
  /** A model name or id; null goes back to the default (the project's setting, else the account's). */
  model?: string | null;
  /** Null goes back to the default. */
  effort?: import('./loopRunSettings').LoopEffort | null;
  /** True pauses them all; false resumes them. */
  paused?: boolean;
  /** Whether they slow down and stop after idle runs in a row; each keeps its own numbers. */
  idleStop?: boolean;
  /**
   * Restarts each open session whose saved model or effort it doesn't run with yet (changed now or
   * before), at a quiet moment between its runs, so it runs with them. Can be given on its own.
   */
  restart?: boolean;
  /**
   * Restarts every one that isn't paused, as Restart loop on its card does: its session is closed,
   * now or once its run is over, and the loop starts in a new one.
   */
  restartAll?: 'now' | 'after-run';
}

export interface LoopSetAllResponse {
  loops: LoopView[];
  /** How many of them changed. */
  changed: number;
  /** How many open sessions restart between runs to take a new model or effort. */
  restarting: number;
  /** How many ended sessions Resume all asked their PCs to reopen. */
  reopening?: number;
  /** How many restart in a new session (restartAll). */
  renewing?: number;
}

/** POST /api/v1/loops/cadence, as the owner: one cadence for every loop of a project. */
export interface LoopCadenceAllInput {
  project: string;
  cadenceSeconds: number;
}

export interface LoopCadenceAllResponse {
  /** The project's loops, as they are now. */
  loops: LoopView[];
  /** How many of them changed cadence (the rest had it already). */
  changed: number;
}

/** POST /api/v1/loops/comment, as the owner. */
export interface LoopCommentInput {
  id: string;
  text: string;
}

export interface LoopCommentResponse {
  loop: LoopView;
  comment: LoopComment;
  /** How the comment gets to the agent, in words. */
  delivery: string;
}

/** GET /api/v1/loops, as the owner or with a machine key. Latest run first. */
export interface LoopsResponse {
  now: string;
  loops: LoopView[];
  /** For the owner: new loops made on the tab that haven't had their first run yet (PENDING_LOOP_DAYS). */
  pending?: import('./loopDraft').LoopDraft[];
}

export interface MeResponse {
  login: string;
  provider: string;
}

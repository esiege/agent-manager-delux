// What agentctl remembers about each Claude Code session on this PC, one folder per session:
//   sessions/<sessionId>/session.json       written at start and end (rare, so no write races)
//   sessions/<sessionId>/sub-<agentId>.json one file per running sub-agent
//   sessions/<sessionId>/send-<key>.json    coalescing state for one agent's activity reports
//   sessions/<sessionId>/context.json       the story and task pinned by agentctl, and the current todo
//   sessions/<sessionId>/inbox.json         the session's inbox address and token, only while messages are on
//   sessions/<sessionId>/permit-<id>.json   a prompt a hook holds open for the owner's decision, only while approvals are on
//   sessions/<sessionId>/decision-<id>.json the owner's decision on it, until the hook takes it

import { loopWindowMs, parseCadence, type PermissionDecision, type WorkType } from '@agent-manager-delux/shared';
import { existsSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonFile, writeJsonFile } from './files';
import type { LimitsRecord } from './limits';
import type { ManagerStep } from './managerUsage';
import type { BreakdownState } from './tokenBreakdown';
import { paths } from './paths';
import { projectsNow } from './projectNames';

export interface SessionRecord {
  sessionId: string;
  agentId: string;
  name: string;
  project: string;
  cwd: string;
  /** The Claude Code process, used by the heartbeat to notice closed windows. */
  pid: number | null;
  /** When that process was last seen to be this session's: one started later has reused its PID. */
  pidAt?: string;
  startedAt: string;
  endedAt: string | null;
  /** The script agentctl opened its window with (resume.ts): deleted, the window closes when the session ends. */
  launch?: string;
  details: Record<string, unknown>;
}

export interface SubagentRecord {
  agentId: string;
  subagentId: string;
  agentType: string;
  startedAt: string;
}

/** What the session is on beyond what each hook event says (see context.ts). */
export interface SessionContext {
  /** The `at` of the update note this session was shown (notice.ts). */
  noticeSeen?: string;
  /** Set by `agentctl story`; wins over the story worked out from the branch and title. */
  story?: string;
  /** Set by `agentctl task`; wins until the person's next prompt. */
  task?: string;
  /** The in-progress item of the agent's todo list, if it keeps one. */
  todo?: string;
  /** HEAD when the current request started. */
  headAtPrompt?: string;
  /**
   * True once this request (or one of its sub-agents) ran a command that may commit. Without it, a
   * HEAD that moved is another agent's commit in a shared checkout, not this request's work.
   */
  committing?: boolean;
  /** True once this request's finished work was reported. */
  reported?: boolean;
  /** Set by `agentctl story --type`: the kind of work, for the Reporting tab. */
  workType?: WorkType;
  /**
   * The loop this request is a run of, set by `agentctl loop run` until the request ends: its
   * tokens and finished work count for the loop.
   */
  loop?: { id: string; name: string };
  /**
   * The loop this session last ran, kept after the request ends: when its conversation is
   * summarised (compacted), the session is reminded to keep reporting each run of it.
   */
  loopRan?: {
    /** Its id: missing on runs started by agentctl versions before it was kept. */
    id?: string;
    name: string;
    every: string | null;
    /** When its last run started, and when that run's request ended. */
    at: string;
    endedAt?: string;
  };
  /** The transcript whose tokens are counted, and how far (bytes) they have been. */
  usagePath?: string;
  usageOffset?: number;
  /** The loop whose run `agentctl loop end` ended: the request's end doesn't end it again (hook.ts). */
  loopEnded?: string;
  /** Agent Manager Delux's tokens in the session's context now, per source: later requests read them again (managerUsage.ts). */
  managerCarry?: Record<string, number>;
  /** The session's latest request, so the next read can tell an extra one the manager caused (managerUsage.ts). */
  managerStep?: ManagerStep | null;
  /** What its conversation is made of, for the next count of what its tokens were (tokenBreakdown.ts). */
  breakdown?: BreakdownState;
}

/**
 * Where to post a message into the session (inbox.ts). The token lets anything holding it act as
 * the session itself, so it stays in this file on this PC and is never sent anywhere.
 */
export interface InboxRecord {
  /** CLAUDE_CODE_MESSAGING_SOCKET: a named pipe on Windows. */
  socket: string;
  /** CLAUDE_CODE_MESSAGING_TOKEN. */
  token: string;
  /** The session's latest permission mode, from its hook events. */
  permissionMode: string | null;
}

export interface SendState {
  lastSentAt: number;
  /** Marks the newest activity report waiting for the coalescing window to close. */
  pendingSeq: string;
}

// Session and sub-agent ids come from Claude Code; keep them to safe file-name characters anyway.
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');

const dirOf = (sessionId: string) => join(paths.sessions(), safe(sessionId));
const sessionFile = (sessionId: string) => join(dirOf(sessionId), 'session.json');
const subFile = (sessionId: string, subId: string) => join(dirOf(sessionId), `sub-${safe(subId)}.json`);
const contextFile = (sessionId: string) => join(dirOf(sessionId), 'context.json');
const inboxFile = (sessionId: string) => join(dirOf(sessionId), 'inbox.json');
const limitsFile = (sessionId: string) => join(dirOf(sessionId), 'limits.json');
const sendFile = (sessionId: string, agentId: string) =>
  join(dirOf(sessionId), `send-${safe(agentId.split('/').pop() ?? 'main')}.json`);

export function readSession(sessionId: string): SessionRecord | null {
  return projectsNow(readJsonFile<SessionRecord>(sessionFile(sessionId)));
}

export function writeSession(s: SessionRecord) {
  writeJsonFile(sessionFile(s.sessionId), s);
}

export function listSessions(): SessionRecord[] {
  if (!existsSync(paths.sessions())) return [];
  return projectsNow(
    readdirSync(paths.sessions())
      .map((d) => readJsonFile<SessionRecord>(join(paths.sessions(), d, 'session.json')))
      .filter((s): s is SessionRecord => s !== null),
  );
}

export function addSubagent(sessionId: string, sub: SubagentRecord) {
  writeJsonFile(subFile(sessionId, sub.subagentId), sub);
}

export function removeSubagent(sessionId: string, subId: string) {
  try {
    unlinkSync(subFile(sessionId, subId));
  } catch {
    // Already gone.
  }
}

export function listSubagents(sessionId: string): SubagentRecord[] {
  const dir = dirOf(sessionId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.startsWith('sub-'))
    .map((f) => readJsonFile<SubagentRecord>(join(dir, f)))
    .filter((s): s is SubagentRecord => s !== null);
}

export function readContext(sessionId: string): SessionContext {
  return readJsonFile<SessionContext>(contextFile(sessionId)) ?? {};
}

export function writeContext(sessionId: string, context: SessionContext) {
  writeJsonFile(contextFile(sessionId), context);
}

/** What the session last saw of its subscription's limits (limits.ts). */
export function readLimits(sessionId: string): LimitsRecord | null {
  return readJsonFile<LimitsRecord>(limitsFile(sessionId));
}

/** Kept only for a session agentctl knows: its folder is there. */
export function writeLimits(sessionId: string, limits: LimitsRecord): boolean {
  if (!existsSync(dirOf(sessionId))) return false;
  writeJsonFile(limitsFile(sessionId), limits);
  return true;
}

export function readInbox(sessionId: string): InboxRecord | null {
  return readJsonFile<InboxRecord>(inboxFile(sessionId));
}

export function writeInbox(sessionId: string, inbox: InboxRecord) {
  writeJsonFile(inboxFile(sessionId), inbox);
}

export function removeInbox(sessionId: string) {
  if (!existsSync(inboxFile(sessionId))) return;
  try {
    unlinkSync(inboxFile(sessionId));
  } catch {
    // Already gone.
  }
}

/** A prompt a hook is holding open for the owner's decision (permit.ts). */
export interface PermitRecord {
  id: string;
  /** The waiting hook: when it's gone, so is the chance to decide from Agent Manager Delux. */
  pid: number;
  at: string;
  tool: string;
  /** The hook waited as long as Claude Code lets it: the prompt is still open, but only the session can answer it now. */
  expired?: boolean;
}

const permitFile = (sessionId: string, id: string) => join(dirOf(sessionId), `permit-${safe(id)}.json`);
const decisionFile = (sessionId: string, id: string) => join(dirOf(sessionId), `decision-${safe(id)}.json`);

function unlinkQuietly(file: string) {
  try {
    unlinkSync(file);
  } catch {
    // Already gone.
  }
}

export function readPermit(sessionId: string, id: string): PermitRecord | null {
  return readJsonFile<PermitRecord>(permitFile(sessionId, id));
}

export function writePermit(sessionId: string, permit: PermitRecord) {
  writeJsonFile(permitFile(sessionId, permit.id), permit);
}

/** Forgets a prompt, and any decision written for it. */
export function removePermit(sessionId: string, id: string) {
  unlinkQuietly(permitFile(sessionId, id));
  unlinkQuietly(decisionFile(sessionId, id));
}

export function listPermits(sessionId: string): PermitRecord[] {
  const dir = dirOf(sessionId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.startsWith('permit-') && f.endsWith('.json'))
    .map((f) => readJsonFile<PermitRecord>(join(dir, f)))
    .filter((p): p is PermitRecord => p !== null);
}

export function readDecision(sessionId: string, id: string): PermissionDecision | null {
  return readJsonFile<PermissionDecision>(decisionFile(sessionId, id));
}

export function writeDecision(sessionId: string, id: string, decision: PermissionDecision) {
  writeJsonFile(decisionFile(sessionId, id), decision);
}

export function removeDecision(sessionId: string, id: string) {
  unlinkQuietly(decisionFile(sessionId, id));
}

export function readSendState(sessionId: string, agentId: string): SendState {
  return readJsonFile<SendState>(sendFile(sessionId, agentId)) ?? { lastSentAt: 0, pendingSeq: '' };
}

export function writeSendState(sessionId: string, agentId: string, state: SendState) {
  writeJsonFile(sendFile(sessionId, agentId), state);
}

/**
 * Deletes the folders of sessions that ended more than `days` ago. One that ran a loop is kept
 * `loopDays`, as long as Claude Code keeps its conversation by default: Resume on the Loops tab
 * reopens it from this record.
 */
export function pruneSessions(days: number, loopDays = 30, now = Date.now()) {
  if (!existsSync(paths.sessions())) return;
  const cutoff = now - days * 86_400_000;
  const loopCutoff = now - loopDays * 86_400_000;
  for (const d of readdirSync(paths.sessions())) {
    const dir = join(paths.sessions(), d);
    const s = readJsonFile<SessionRecord>(join(dir, 'session.json'));
    const ended = s?.endedAt ? Date.parse(s.endedAt) : null;
    const orphan = !s && statSync(dir).mtimeMs < cutoff;
    const ranLoop = s ? Boolean(readContext(s.sessionId).loopRan?.id) : false;
    if ((ended !== null && ended < (ranLoop ? loopCutoff : cutoff)) || orphan) rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The loop the session ran last, while what it does after the run still counts for it: the same
 * stretch the manager counts its tokens in (loopWindowMs, from the end of the run's request). Tasks
 * it moves and jobs it queues then, or its sub-agents do, count for the loop. Null otherwise.
 */
export function loopAfterRun(context: SessionContext, now = Date.now()): { id: string; name: string } | null {
  const ran = context.loopRan;
  if (!ran?.id) return null;
  const from = Date.parse(ran.endedAt ?? ran.at);
  const cadence = ran.every ? parseCadence(ran.every) : null;
  return Number.isFinite(from) && now - from <= loopWindowMs(cadence) ? { id: ran.id, name: ran.name } : null;
}

/**
 * The loop a status is for: the run that's open, or the one that just ended while a helper of the
 * session (`helpers` running) works on. With no helper, a status after the run is a mistake: null.
 */
export function loopForStatus(context: SessionContext, helpers: number, now = Date.now()): { id: string; name: string } | null {
  return context.loop ?? (helpers > 0 ? loopAfterRun(context, now) : null);
}

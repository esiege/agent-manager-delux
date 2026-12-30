// Resuming a loop from Agent Manager Delux: the owner presses Resume on a loop whose session is gone,
// and the heartbeat on the PC that ran it reopens that session in a window of its own, asking it to
// carry on the loop. Only with messages on (`agentctl install --allow-messages`): the same trust as
// posting the owner's words into a session. The server names only the loop and the session; the
// folder and the command are this PC's own (the session's record), and the prompt is built here.
//
// A restart is a resume of a session still open, so it takes the loop's model and effort: at a
// quiet moment between runs, the session's Claude Code process is ended (only it: what it started
// is left alone), then the session is reopened as above. A fresh one (Restart in the loop's menu)
// also closes its window, and a new session with a new conversation takes the loop over.

import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { paths } from './paths';
import {
  MAIN_SUBSCRIPTION,
  SUBSCRIPTION_ID,
  TASK_KEY,
  cadenceFlag,
  loopLaunchArgs,
  loopSettingsFile,
  newLoopPrompt,
  subscriptionVar,
  taskStartPrompt,
  type LoopRunSettings,
  type LoopResumeAckInput,
  type LoopResumeOrder,
  type LoopStartAckInput,
  type LoopStartOrder,
  type TaskStartAckInput,
  type TaskStartOrder,
} from '@agent-manager-delux/shared';
import { findRepoRoot } from './git';
import { chromeFlags, markCliSetUp } from './cliSetup';
import { findClaude } from './review';
import { readUserVariable } from './userVariable';
import type { Config } from './config';
import { logLine } from './files';
import { looksLikeClaude } from './memory';
import { isAlive, processTable, type Proc } from './proc';
import { listSessions, listSubagents, readContext, removeSubagent, writeSession, type SessionRecord, type SubagentRecord } from './sessions';
import { post } from './send';
import { transcriptOf } from './review';

/** A loop name safe inside a double-quoted command-line argument: no quotes or shell specials. */
export function safeLoopName(name: string): string {
  return name.replace(/[^\p{L}\p{N} ()._,:'-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

function notFoundReason(machine: string): string {
  return `Claude Code wasn't found on ${machine}: not on the PATH, nor in a VS Code extension. Set the user variable AGENT_MANAGER_CLAUDE there to its full path`;
}

function noTokenReason(subscription: string, machine: string): string {
  return `${machine} has no token for the subscription ${subscription}: save it there as the user variable ${subscriptionVar(subscription)} (see the Subscriptions tab), then try again`;
}

/** What the reopened session is asked to do. */
export function resumePrompt(order: Pick<LoopResumeOrder, 'name' | 'cadenceSeconds'>): string {
  const name = safeLoopName(order.name);
  const every = cadenceFlag(order.cadenceSeconds ?? 1800);
  return (
    `/loop ${every} Carry on the Agent Manager loop named ${name}, resumed from the Loops tab. ` +
    `Start each run with agentctl loop run, giving it that name and --every ${every}, and do what it prints.`
  );
}

/** A session id as Claude Code makes them: nothing else goes on the command line. */
const SESSION_ID = /^[A-Za-z0-9-]{8,64}$/;

/** The exit code a launch script ends with when the subscription's token isn't on this PC. */
export const NO_TOKEN_EXIT = '86';

/** What a launch needs from this PC, checked before anything is ended (tests stand in their own). */
export const launchDeps = {
  /** Claude Code's full path: on the PATH, or inside the VS Code extension, which puts nothing there. */
  claude: (): string | null => findClaude(),
  /** Whether a subscription's token is saved in this user variable. */
  hasToken: (variable: string): boolean => readUserVariable(variable) !== null,
  /** Marks the terminal Claude Code's first-run setup done, so a window doesn't stop at its theme picker. */
  setUpCli: (): boolean => markCliSetUp(),
};

/** The line that lets a window's `call claude` find the Claude Code agentctl found, where the PATH alone wouldn't. */
function claudePathLine(claudeDir: string | null): string[] {
  return claudeDir ? [`set "PATH=${claudeDir.replace(/["%\r\n]/g, '')};%PATH%"`] : [];
}

/**
 * Puts on the line that runs Claude Code: once the script is gone (forgetLaunch), its window closes
 * when Claude Code ends. On that same line, since cmd reads a batch file a line at a time.
 */
const CLOSE_IF_GONE = ' & if not exist "%AGENT_MANAGER_LAUNCH%" exit';
/** Tells the session's hooks which script opened its window. */
const LAUNCH_LINE = 'set "AGENT_MANAGER_LAUNCH=%~f0"';

/** Deletes the script a session's window runs, so the window closes with it. Only a script agentctl wrote. */
export function forgetLaunch(launch: string | undefined, dir = join(dirname(paths.config()), 'resume')): void {
  if (!launch || !/\.cmd$/i.test(launch) || resolve(dirname(launch)).toLowerCase() !== resolve(dir).toLowerCase()) return;
  try {
    rmSync(launch, { force: true });
  } catch {
    // The window stays open, saying its session ended.
  }
}

/** The subscription an order opens the session on: the order's, else main. */
export function orderSubscription(order: { subscription?: string | null }): string {
  const id = order.subscription ?? null;
  return id && SUBSCRIPTION_ID.test(id) ? id : MAIN_SUBSCRIPTION;
}

/**
 * The batch lines that put a session on a subscription. Main is the PC's own sign-in: no token.
 * Another's token is read at launch from the Windows user variable it was saved in
 * (CLAUDE_SUB_<ID>), so agentctl never holds it, and a variable saved after the heartbeat started
 * still counts. Without one the window says so and the launch fails, rather than running the loop
 * on the wrong account. AGENT_MANAGER_SUBSCRIPTION tells the session's hooks and status line.
 */
export function subscriptionLines(subscription: string, done: string): string[] {
  const clean = (s: string) => s.replace(/["%^&|<>\r\n]/g, '');
  const name = subscriptionVar(subscription);
  const lines = [`set "AGENT_MANAGER_SUBSCRIPTION=${name ? subscription : MAIN_SUBSCRIPTION}"`, 'set "CLAUDE_CODE_OAUTH_TOKEN="'];
  if (!name) return lines;
  return [
    ...lines,
    // `reg query` prints the value as "    NAME    REG_SZ    value": the third field on is the value.
    // No parentheses in the message below: one would close the block early.
    `for /f "tokens=2,*" %%A in ('reg query HKCU\\Environment /v ${name} 2^>nul ^| findstr /c:"REG_"') do set "CLAUDE_CODE_OAUTH_TOKEN=%%B"`,
    `if not defined CLAUDE_CODE_OAUTH_TOKEN if defined ${name} set "CLAUDE_CODE_OAUTH_TOKEN=%${name}%"`,
    `if not defined CLAUDE_CODE_OAUTH_TOKEN (> "${clean(done)}" echo ${NO_TOKEN_EXIT} & echo No token for the subscription ${subscription} on this PC: save it as the user variable ${name}, as the Subscriptions tab shows. & pause & exit /b ${NO_TOKEN_EXIT})`,
  ];
}

/**
 * The batch file that runs the session in its window. The heartbeat was started from inside a
 * session, so it carries that session's CLAUDECODE and CLAUDE_CODE_* variables: Claude Code would
 * take the new one for a session nested in it and refuse to start. Those are cleared first. When
 * Claude Code ends, it writes its exit code to `done`, and a failure keeps the window open.
 */
export function resumeScript(
  session: Pick<SessionRecord, 'sessionId' | 'cwd'>,
  prompt: string,
  done: string,
  inherited: string[],
  flags: string[] = [],
  subscription: string = MAIN_SUBSCRIPTION,
  /** The folder of the Claude Code to run, when the PATH may not have it. */
  claudeDir: string | null = null,
  /** The flags to compact its conversation with first, or null not to. */
  compact: string[] | null = null,
): string | null {
  if (!SESSION_ID.test(session.sessionId)) return null;
  const clean = (s: string) => s.replace(/["%^&|<>\r\n]/g, '');
  return [
    '@echo off',
    ...inherited.filter((n) => /^CLAUDE(CODE|_CODE_\w+)$/.test(n)).map((n) => `set ${n}=`),
    ...subscriptionLines(subscription, done),
    `title Loop: ${clean(prompt).slice(0, 60)}`,
    LAUNCH_LINE,
    `cd /d "${clean(session.cwd)}"`,
    ...claudePathLine(claudeDir),
    ...(compact ? compactLines(session.sessionId, compact) : []),
    // `call`, so a claude.cmd (an npm install) comes back here when it ends.
    `call claude --resume ${session.sessionId}${flags.map((f) => ` ${f}`).join('')} "${clean(prompt)}"${CLOSE_IF_GONE}`,
    `set CODE=%ERRORLEVEL%`,
    // The redirect first: "echo 3> file" would redirect stream 3.
    `> "${clean(done)}" echo %CODE%`,
    'if not "%CODE%"=="0" (echo. & echo Claude Code ended with code %CODE%. & pause)',
    '',
  ].join('\r\n');
}

/**
 * Compacts a closed session's conversation, before it's reopened: Claude Code runs its /compact on
 * it and ends. Its hooks say nothing meanwhile (the session tells of it once it's open). When it
 * fails the session reopens as it was.
 */
function compactLines(sessionId: string, flags: string[]): string[] {
  return [
    'echo Compacting the conversation first: about a minute.',
    'set "AGENT_MANAGER_QUIET=1"',
    `call claude -p --resume ${sessionId}${flags.map((f) => ` ${f}`).join('')} "/compact" < nul`,
    'set "AGENT_MANAGER_QUIET="',
  ];
}

/** The Claude Code extension's link that reopens a session in VS Code, with a prompt for it. */
export function vscodeLink(sessionId: string, prompt: string): string {
  return `vscode://anthropic.claude-code/open?session=${encodeURIComponent(sessionId)}&prompt=${encodeURIComponent(prompt)}`;
}

/**
 * The batch file for a session that ran in VS Code: it brings up (or opens) the window for the
 * session's folder, then hands VS Code the extension's link, so the session comes back in its
 * editor tab rather than in a console. Only a failure to reach VS Code writes to `done`.
 */
export function vscodeResumeScript(session: Pick<SessionRecord, 'sessionId' | 'cwd'>, prompt: string, done: string, inherited: string[], claudeDir: string | null = null, compact = false): string | null {
  if (!SESSION_ID.test(session.sessionId)) return null;
  const clean = (s: string) => s.replace(/["%^&|<>\r\n]/g, '');
  // In a batch file a % must be doubled; the link is quoted, so its & stays literal.
  const link = vscodeLink(session.sessionId, clean(prompt)).replace(/%/g, '%%');
  return [
    '@echo off',
    ...inherited.filter((n) => /^CLAUDE(CODE|_CODE_\w+)$/.test(n)).map((n) => `set ${n}=`),
    `cd /d "${clean(session.cwd)}"`,
    ...(compact ? [...claudePathLine(claudeDir), ...compactLines(session.sessionId, [])] : []),
    // `call`, so code.cmd comes back here; it focuses the folder's window, or opens one.
    `call code "${clean(session.cwd)}"`,
    `set CODE=%ERRORLEVEL%`,
    `if not "%CODE%"=="0" (> "${clean(done)}" echo %CODE% & exit /b %CODE%)`,
    // Give the window a moment to be the one the link goes to.
    'ping -n 4 127.0.0.1 > nul',
    `start "" "${link}"`,
    '',
  ].join('\r\n');
}

/**
 * The command that runs the script. A console session gets a new window of its own; a VS Code
 * session's script runs hidden, since VS Code is its window. Windows only, for now.
 */
export function resumeCommand(script: string, platform = process.platform, hidden = false): { file: string; args: string[]; hidden?: boolean } | null {
  if (platform !== 'win32') return null;
  const file = process.env.ComSpec ?? 'cmd.exe';
  const quoted = `"${script.replace(/"/g, '')}"`;
  if (hidden) return { file, args: [`/d /c ${quoted}`], hidden: true };
  // `start` opens a console of its own; the title comes first, quoted.
  return { file, args: [`/d /c start "Loop" ${quoted}`] };
}

/**
 * The flags that give a session the loop's own model, effort and so on. Fast mode and compact-at
 * have no flag of their own, so they go in a settings file beside the script, for --settings.
 */
export function launchFlags(dir: string, key: string, settings: LoopRunSettings | null | undefined): string[] {
  const content = loopSettingsFile(settings, { node: process.execPath, script: paths.script() });
  const file = content ? join(dir, `${key}.settings.json`) : null;
  if (file && content) writeFileSync(file, `${JSON.stringify(content, null, 2)}
`);
  return loopLaunchArgs(settings, file);
}

/**
 * The files of one launch of a loop's session, named for that launch. cmd reads a batch file a line
 * at a time as it runs it, so a restart must never rewrite the script the session it ends was
 * started from: that window reads on into the new one, and writes into its exit file.
 */
export function launchFiles(dir: string, loop: string, stamp = Date.now().toString(36)): { key: string; script: string; done: string } {
  const key = `${loop}-${stamp}`;
  return { key, script: join(dir, `${key}.cmd`), done: join(dir, `${key}.exit`) };
}

/** Removes a loop's files from its earlier launches (older agentctl named them by the loop alone). */
export function clearOldLaunches(dir: string, loop: string, keep: string): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!(name.startsWith(`${loop}.`) || name.startsWith(`${loop}-`)) || name.startsWith(`${keep}.`)) continue;
    try {
      rmSync(join(dir, name), { force: true });
    } catch {
      // Still open somewhere: the next launch tries again.
    }
  }
}

/** The folder a session ran in, from the start of its transcript: Claude Code writes it on its lines. */
export function transcriptCwd(file: string, bytes = 256 * 1024): string | null {
  let text: string;
  try {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(bytes);
      text = buf.toString('utf8', 0, readSync(fd, buf, 0, bytes, 0));
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
  for (const line of text.split('\n')) {
    if (!line.includes('"cwd"')) continue;
    try {
      const cwd = (JSON.parse(line) as { cwd?: unknown }).cwd;
      if (typeof cwd === 'string' && cwd) return cwd;
    } catch {
      // A line cut off at the end of what was read.
    }
  }
  return null;
}

/**
 * A session this PC has no record of any more (older agentctl kept them two days after they ended):
 * its id is the end of the loop's agent id, and its folder is in its transcript, while Claude Code
 * still has it. Null when it doesn't.
 */
export function forgottenSession(order: Pick<LoopResumeOrder, 'agentId' | 'name'>, find: (sessionId: string) => string | null = transcriptOf): SessionRecord | null {
  const sessionId = order.agentId.split('/').pop() ?? '';
  if (!SESSION_ID.test(sessionId)) return null;
  const file = find(sessionId);
  const cwd = file ? transcriptCwd(file) : null;
  if (!cwd) return null;
  const at = new Date().toISOString();
  return { sessionId, agentId: order.agentId, name: order.name, project: '', cwd, pid: null, startedAt: at, endedAt: at, details: {} };
}

/** How long a reopened session must last for Resume to count as working. */
const SETTLE_MS = 20_000;

/** How long a session's transcript must have been still before a restart ends it: a run writes to it as it goes. */
const QUIET_MS = 90_000;

/** What says whether a session is between runs. */
export interface SessionActivity {
  /** `agentctl loop run` marked a run, and its request hasn't ended. */
  runGoing: boolean;
  /** Helper agents still running. */
  helpers: number;
  /** The kind and start of the oldest of them, to say which. */
  oldestHelper?: { type: string; startedAt: string } | null;
  /** How long since its transcript last changed; null when there's none to look at. */
  transcriptStillMs: number | null;
}

const clockOf = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
};

/** Why the session isn't at a quiet moment between runs, or null when it is. */
export function sessionBusy(a: SessionActivity): string | null {
  if (a.runGoing) return 'a run is going';
  if (a.helpers > 0) {
    const oldest = a.oldestHelper ? ` (${a.oldestHelper.type}, since ${clockOf(a.oldestHelper.startedAt)})` : '';
    return a.helpers === 1 ? `a helper agent is working${oldest}` : `${a.helpers} helper agents are working${oldest ? `, the oldest${oldest}` : ''}`;
  }
  if (a.transcriptStillMs !== null && a.transcriptStillMs < QUIET_MS) return 'it wrote to its transcript in the last minute and a half';
  return null;
}

/**
 * How long a helper agent's transcript must have been still before a restart stops waiting for it.
 * A helper that ended without its stop hook (a background one cut off, say) leaves its record
 * behind, and a working one writes to its transcript at each step: even a long command is under 10 minutes.
 */
const HELPER_STILL_MS = 20 * 60_000;

/** With no transcript of its own to go by, a helper this long since it started is taken as gone. */
const HELPER_MAX_MS = 2 * 60 * 60_000;

/** Where Claude Code writes a helper agent's transcript: in a folder named for its session's, beside it. */
export function helperTranscript(sessionTranscript: string, subagentId: string): string {
  return join(sessionTranscript.replace(/\.jsonl$/, ''), 'subagents', `agent-${subagentId}.jsonl`);
}

/** Whether a helper's record is of one still working: its transcript changed lately (`changedAt`, ms), else it started lately. */
export function helperLive(sub: Pick<SubagentRecord, 'startedAt'>, changedAt: number | null, now: number): boolean {
  if (changedAt !== null) return now - changedAt < HELPER_STILL_MS;
  const started = Date.parse(sub.startedAt);
  return Number.isNaN(started) || now - started < HELPER_MAX_MS;
}

const changedAt = (file: string): number | null => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
};

function activityOf(session: SessionRecord, now = Date.now()): SessionActivity {
  const context = readContext(session.sessionId);
  const transcript = context.usagePath ?? null;
  const at = transcript ? changedAt(transcript) : null;
  const still = at === null ? null : now - at;
  // Records of helpers gone quiet long ago don't hold a restart: their stop never came.
  const helpers = listSubagents(session.sessionId)
    .filter((sub) => helperLive(sub, transcript ? changedAt(helperTranscript(transcript, sub.subagentId)) : null, now))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const oldest = helpers[0] ? { type: helpers[0].agentType, startedAt: helpers[0].startedAt } : null;
  return { runGoing: Boolean(context.loop), helpers: helpers.length, oldestHelper: oldest, transcriptStillMs: still };
}

/** Clocks and records are only so exact: a process this much newer than its session's last sign is another. */
const REUSED_MS = 60_000;

/**
 * Whether a session's PID now belongs to something else: after a reboot Windows gives the numbers
 * out again, to any program, another loop's Claude Code included. `knownAt` is when the process was
 * last known to be the session's (ms).
 */
export function pidReused(p: Proc, knownAt: number | null): boolean {
  if (!looksLikeClaude(p.name)) return true;
  return knownAt !== null && p.startedAt !== undefined && p.startedAt > knownAt + REUSED_MS;
}

/** When the session's process was last known to be its own; older records go by its transcript's last line. */
export function pidKnownAt(session: SessionRecord): number | null {
  if (session.pidAt) return Date.parse(session.pidAt);
  const transcript = readContext(session.sessionId).usagePath;
  return transcript ? changedAt(transcript) : null;
}

/** The sessions on record as open whose process is gone and its PID reused, so it looks alive. */
export function goneSessions(sessions: SessionRecord[], table: Map<number, Proc>, knownAt: (s: SessionRecord) => number | null = pidKnownAt): SessionRecord[] {
  return sessions.filter((s) => {
    const p = !s.endedAt && s.pid !== null ? table.get(s.pid) : undefined;
    return p !== undefined && pidReused(p, knownAt(s));
  });
}

export interface EndDeps {
  table: () => Map<number, Proc>;
  alive: (pid: number) => boolean;
  /** Ends one process. Node ends it at once on Windows, whatever the signal. */
  kill: (pid: number) => void;
  wait: (ms: number) => Promise<void>;
  self: number;
}

const endDeps: EndDeps = {
  table: processTable,
  alive: isAlive,
  kill: (pid) => process.kill(pid),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  self: process.pid,
};

/**
 * Ends a session's Claude Code process, and only it: its shells, servers and builds are left alone.
 * Null once it's gone, else why not. A PID that's been reused is never touched: the session is gone already.
 */
export async function endClaude(pid: number | null, deps: EndDeps = endDeps, knownAt: number | null = null): Promise<string | null> {
  if (pid === null) return 'agentctl has no process on record for its session';
  if (!deps.alive(pid)) return null;
  const p = deps.table().get(pid);
  if (!p) return deps.alive(pid) ? `Couldn't tell what its process (${pid}) is: left alone` : null;
  if (pid === deps.self || pidReused(p, knownAt)) return null;
  try {
    deps.kill(pid);
  } catch (e) {
    return `Couldn't end its session: ${(e as Error).message}`;
  }
  for (let i = 0; i < 20 && deps.alive(pid); i++) await deps.wait(500);
  return deps.alive(pid) ? `Its session's process (${pid}) didn't end` : null;
}

async function ack(config: Config, input: LoopResumeAckInput) {
  await post(config, '/loops/resume-ack', input).catch((e: Error) => logLine(`resume: could not report on ${input.loop}: ${e.message}`));
}

/** Acts on the heartbeat's resume orders: reopens each loop's session, and says how it went. */
export async function resumeLoops(
  config: Config,
  orders: LoopResumeOrder[] | undefined,
  open = spawnWindow,
  settleMs = SETTLE_MS,
  end: (pid: number | null, knownAt: number | null) => Promise<string | null> = (pid, knownAt) => endClaude(pid, endDeps, knownAt),
  activity: (s: SessionRecord) => SessionActivity = activityOf,
  findTranscript: (sessionId: string) => string | null = transcriptOf,
): Promise<void> {
  const fails = (order: LoopResumeOrder) => (reason: string) => {
    logLine(`resume: ${order.name}: ${reason}`);
    return ack(config, { loop: order.loop, machine: config.machine, status: 'failed', reason });
  };
  const opened: { order: LoopResumeOrder; done: string; sessionId: string; inVscode: boolean }[] = [];
  for (const order of orders ?? []) {
    const fail = fails(order);
    if (!config.messages) {
      await fail(`Messages are off on ${config.machine}: run agentctl install --allow-messages there to let Resume reopen sessions`);
      continue;
    }
    // A stopped session long ended may be on record no more: its conversation, if still there, will do.
    let session = listSessions().find((s) => s.agentId === order.agentId) ?? (order.restart && !order.fresh ? undefined : (forgottenSession(order, findTranscript) ?? undefined));
    if (!session) {
      await fail(`${config.machine} no longer has a record of the session that ran it${order.restart && !order.fresh ? '' : ', and Claude Code there no longer has its conversation'}`);
      continue;
    }
    if (!session.endedAt && !order.restart) {
      await fail('Its session is still open on this PC');
      continue;
    }
    if (!existsSync(session.cwd)) {
      await fail(`Its folder is gone: ${session.cwd}`);
      continue;
    }
    if (process.platform !== 'win32') {
      await fail(`Resume opens sessions on Windows only for now, not on ${process.platform}`);
      continue;
    }
    // What the new window needs, checked before a restart ends the session, so a launch that can't
    // work never takes a running loop down: the plan's token, and Claude Code where a console runs it.
    const subscription = orderSubscription(order);
    const variable = subscriptionVar(subscription);
    if (variable && !launchDeps.hasToken(variable)) {
      await fail(noTokenReason(subscription, config.machine));
      continue;
    }
    const plain = loopLaunchArgs(order.runSettings, loopSettingsFile(order.runSettings) ? 'settings.json' : null).length === 0;
    const viaVscode = !order.fresh && session.details.surface === 'vscode' && plain && subscription === MAIN_SUBSCRIPTION;
    const claude = viaVscode && !order.compact ? null : launchDeps.claude();
    if (!viaVscode && !claude) {
      await fail(notFoundReason(config.machine));
      continue;
    }
    if (!session.endedAt) {
      // A restart: only between runs. Not now, it's not answered, and the next beat brings it again.
      // Forced when its subscription is full: the session is stuck anyway.
      const busy = order.force ? null : sessionBusy(activity(session));
      if (busy) {
        logLine(`resume: ${order.name}: restart waits: ${busy}`);
        // Said each time the order comes, so the loop's card says what it waits for.
        await ack(config, { loop: order.loop, machine: config.machine, status: 'waiting', reason: busy });
        continue;
      }
      forgetLaunch(session.launch);
      const why = await end(session.pid, pidKnownAt(session));
      if (why) {
        await fail(why);
        continue;
      }
      session = { ...session, endedAt: new Date().toISOString() };
      writeSession(session);
      for (const sub of listSubagents(session.sessionId)) removeSubagent(session.sessionId, sub.subagentId);
      logLine(`resume: ended ${session.sessionId} to restart it for ${order.name}`);
    }
    const dir = join(dirname(paths.config()), 'resume');
    mkdirSync(dir, { recursive: true });
    // New files each time: the window of a session just ended may still be running its script.
    const { key, script: file, done } = launchFiles(dir, order.loop);
    clearOldLaunches(dir, order.loop, key);
    // A session that ran in VS Code comes back there, through the extension; others in a console.
    // The extension's link takes no flags, so a loop with its own model and so on opens in a console.
    const flags = launchFlags(dir, key, order.runSettings);
    // The extension's link can't set a subscription's token either.
    // Nor can it start a new conversation by itself.
    const inVscode = !order.fresh && session.details.surface === 'vscode' && flags.length === 0 && subscription === MAIN_SUBSCRIPTION;
    const script = order.fresh
      ? newLoopScript(session.cwd, newLoopPrompt(safeLoopName(order.name), order.cadenceSeconds ?? 1800), done, Object.keys(process.env), [...flags, ...chromeFlags()], subscription, claude ? dirname(claude) : null)
      : inVscode
      ? vscodeResumeScript(session, resumePrompt(order), done, Object.keys(process.env), claude ? dirname(claude) : null, Boolean(order.compact && claude))
      : resumeScript(session, resumePrompt(order), done, Object.keys(process.env), [...flags, ...chromeFlags()], subscription, claude ? dirname(claude) : null, order.compact ? flags : null);
    const command = script ? resumeCommand(file, process.platform, inVscode) : null;
    if (!script || !command) {
      await fail('Its session id is not one agentctl can pass on');
      continue;
    }
    try {
      writeFileSync(file, script);
      if (!inVscode) launchDeps.setUpCli();
      await open(command, session.cwd);
    } catch (e) {
      await fail(`Couldn't open it: ${(e as Error).message}`);
      continue;
    }
    opened.push({ order, done, sessionId: session.sessionId, inVscode });
  }
  if (opened.length === 0) return;
  // A session that ends at once didn't start: say so, rather than that it opened.
  await new Promise((r) => setTimeout(r, settleMs));
  for (const { order, done, sessionId, inVscode } of opened) {
    const code = existsSync(done) ? readFileSync(done, 'utf8').trim() : null;
    if (code !== null && inVscode) {
      await fails(order)(`Couldn't reach VS Code on ${config.machine} (the code command ended with ${code || '?'}): is it on the PATH?`);
      continue;
    }
    if (code === NO_TOKEN_EXIT) {
      await fails(order)(noTokenReason(orderSubscription(order), config.machine));
      continue;
    }
    if (code !== null) {
      await fails(order)(`Claude Code started but ended at once (exit code ${code || '?'}); its window on ${config.machine} shows what it said`);
      continue;
    }
    logLine(order.fresh ? `resume: opened a new session for ${order.name}, in place of ${sessionId}` : `resume: reopened ${sessionId} for ${order.name}${inVscode ? ' in VS Code' : ''}`);
    await ack(config, { loop: order.loop, machine: config.machine, status: 'opened' });
  }
}

export function spawnWindow(command: { file: string; args: string[]; hidden?: boolean }, cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.file, command.args, { cwd, detached: true, stdio: 'ignore', windowsVerbatimArguments: true, windowsHide: !!command.hidden });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

// ---- New loops, and tasks started on their own: a fresh session in the project's folder ----

/** The batch file that starts a new session with the loop's prompt, in a console of its own. */
export function newLoopScript(cwd: string, prompt: string, done: string, inherited: string[], flags: string[] = [], subscription: string = MAIN_SUBSCRIPTION, claudeDir: string | null = null, title = `Loop: ${prompt}`): string {
  const clean = (s: string) => s.replace(/["%^&|<>\r\n]/g, '');
  return [
    '@echo off',
    ...inherited.filter((n) => /^CLAUDE(CODE|_CODE_\w+)$/.test(n)).map((n) => `set ${n}=`),
    ...subscriptionLines(subscription, done),
    `title ${clean(title).slice(0, 66)}`,
    LAUNCH_LINE,
    `cd /d "${clean(cwd)}"`,
    ...claudePathLine(claudeDir),
    `call claude${flags.map((f) => ` ${f}`).join('')} "${clean(prompt)}"${CLOSE_IF_GONE}`,
    `set CODE=%ERRORLEVEL%`,
    `> "${clean(done)}" echo %CODE%`,
    'if not "%CODE%"=="0" (echo. & echo Claude Code ended with code %CODE%. & pause)',
    '',
  ].join('\r\n');
}

/** The folder a project's sessions ran in on this PC: the latest one's repo root, if it's still there. */
export function projectFolder(project: string, sessions: SessionRecord[] = listSessions()): string | null {
  const latest = sessions.filter((s) => s.project === project).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  for (const s of latest) {
    const folder = findRepoRoot(s.cwd) ?? s.cwd;
    if (existsSync(folder)) return folder;
  }
  return null;
}

/** A session to open in a project's folder: a new loop's first, or a task's own. */
interface NewSession {
  /** The start of its files' names in the resume folder. */
  file: string;
  /** What the log calls it. */
  what: string;
  /** Its window's title. */
  title: string;
  project: string;
  prompt: string;
  runSettings?: LoopRunSettings | null;
  subscription?: string;
  ack: (status: 'opened' | 'failed', reason?: string) => Promise<unknown>;
}

/** Opens each in a console window of its own, and says how it went. */
async function openSessions(config: Config, list: NewSession[], open: typeof spawnWindow, settleMs: number, sessions?: SessionRecord[]): Promise<void> {
  const fail = (s: NewSession, reason: string) => {
    logLine(`${s.what}: ${reason}`);
    return s.ack('failed', reason);
  };
  const opened: { s: NewSession; done: string }[] = [];
  for (const s of list) {
    if (!config.messages) {
      await fail(s, `Messages are off on ${config.machine}: run agentctl install --allow-messages there to let the manager start sessions`);
      continue;
    }
    if (process.platform !== 'win32') {
      await fail(s, `Starting sessions works on Windows only for now, not on ${process.platform}`);
      continue;
    }
    const claude = launchDeps.claude();
    if (!claude) {
      await fail(s, notFoundReason(config.machine));
      continue;
    }
    const subscription = orderSubscription(s);
    const variable = subscriptionVar(subscription);
    if (variable && !launchDeps.hasToken(variable)) {
      await fail(s, noTokenReason(subscription, config.machine));
      continue;
    }
    const folder = projectFolder(s.project, sessions);
    if (!folder) {
      await fail(s, `${config.machine} has no session in ${s.project} on record, so it doesn't know the project's folder: open one there first`);
      continue;
    }
    const dir = join(dirname(paths.config()), 'resume');
    mkdirSync(dir, { recursive: true });
    const done = join(dir, `${s.file}.exit`);
    const file = join(dir, `${s.file}.cmd`);
    rmSync(done, { force: true });
    try {
      // --no-chrome: with the Chrome extension installed, a first session asks whether to use the
      // browser, and a window nobody sits at has no one to answer, so it would never start.
      const flags = [...launchFlags(dir, s.file, s.runSettings), '--no-chrome'];
      writeFileSync(file, newLoopScript(folder, s.prompt, done, Object.keys(process.env), flags, subscription, dirname(claude), s.title));
      const command = resumeCommand(file);
      if (!command) throw new Error('no way to open a window here');
      launchDeps.setUpCli();
      await open(command, folder);
    } catch (e) {
      rmSync(file, { force: true });
      await fail(s, `Couldn't open it: ${(e as Error).message}`);
      continue;
    }
    opened.push({ s, done });
  }
  if (opened.length === 0) return;
  await new Promise((r) => setTimeout(r, settleMs));
  for (const { s, done } of opened) {
    const code = existsSync(done) ? readFileSync(done, 'utf8').trim() : null;
    if (code === NO_TOKEN_EXIT) {
      await fail(s, noTokenReason(orderSubscription(s), config.machine));
      continue;
    }
    if (code !== null) {
      await fail(s, `Claude Code started but ended at once (exit code ${code || '?'}); its window on ${config.machine} shows what it said`);
      continue;
    }
    logLine(`${s.what}: opened a session`);
    await s.ack('opened');
  }
}

/** Acts on the heartbeat's new-loop orders: opens a session for each in its project's folder, and says how it went. */
export async function startLoops(config: Config, orders: LoopStartOrder[] | undefined, open = spawnWindow, settleMs = SETTLE_MS, sessions?: SessionRecord[]): Promise<void> {
  const list = (orders ?? []).map((order): NewSession => {
    const prompt = newLoopPrompt(safeLoopName(order.name), order.cadenceSeconds);
    return {
      file: `new-${order.draft}`,
      what: `new loop: ${order.name}`,
      title: `Loop: ${prompt}`,
      project: order.project,
      prompt,
      runSettings: order.runSettings,
      subscription: order.subscription,
      ack: (status, reason) =>
        post(config, '/loops/new-ack', { draft: order.draft, machine: config.machine, status, ...(reason ? { reason } : {}) } satisfies LoopStartAckInput).catch((e: Error) =>
          logLine(`new loop: could not report on ${order.draft}: ${e.message}`),
        ),
    };
  });
  await openSessions(config, list, open, settleMs, sessions);
}

/** The start ids the manager makes: they name files here. */
const START_ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Acts on the heartbeat's task orders (Start task on a task's page): opens a session of its own for
 * each. One it opened already (its answer got lost, so the order came again) isn't opened twice.
 */
export async function startTasks(config: Config, orders: TaskStartOrder[] | undefined, open = spawnWindow, settleMs = SETTLE_MS, sessions?: SessionRecord[]): Promise<void> {
  const list: NewSession[] = [];
  for (const order of orders ?? []) {
    if (!START_ID.test(order.start) || !TASK_KEY.test(order.key)) {
      logLine('start task: left out an order that names no task');
      continue;
    }
    const s: NewSession = {
      file: `task-${order.start}`,
      what: `start task: ${order.key}`,
      title: `Task ${order.key}`,
      project: order.project,
      prompt: taskStartPrompt(order.key, safeLoopName(order.project)),
      runSettings: order.runSettings,
      subscription: order.subscription,
      ack: (status, reason) =>
        post(config, '/tasks/start-ack', { start: order.start, machine: config.machine, status, ...(reason ? { reason } : {}) } satisfies TaskStartAckInput).catch((e: Error) =>
          logLine(`start task: could not report on ${order.key}: ${e.message}`),
        ),
    };
    const at = join(dirname(paths.config()), 'resume', s.file);
    const code = existsSync(`${at}.exit`) ? readFileSync(`${at}.exit`, 'utf8').trim() : '0';
    if (existsSync(`${at}.cmd`) && code === '0') await s.ack('opened');
    else list.push(s);
  }
  await openSessions(config, list, open, settleMs, sessions);
}

// The machine heartbeat (C-05). One background process per PC, started by the hooks when a
// session starts, and gone again 10 minutes after the last session ends. Every 60 s it checks
// which Claude Code processes are still alive and tells Agent Manager Delux. With messages on, it also
// collects the owner's messages every 5 s and posts them into their sessions (inbox.ts).

import { spawn } from 'node:child_process';
import { closeSync, openSync, unlinkSync, writeSync } from 'node:fs';
import { INSTRUCTIONS_VERSION, type HeartbeatResponse, type ReportInput, type SystemUsage } from '@agent-manager-delux/shared';
import { loadConfig, writeMachineName, type Config } from './config';
import { logLine, readJsonFile, writeJsonFile } from './files';
import { subagentAgentId } from './hook';
import { checkInbox } from './inbox';
import { paths } from './paths';
import { claudeCodeState, maybeUpdateClaude } from './claudeUpdate';
import { agentctlState, fileSha256, selfUpdate, settleAttempt, shouldUpdate } from './selfupdate';
import { closedWhileWaiting } from './permit';
import { isAlive, processTable } from './proc';
import { goneSessions, resumeLoops, startLoops, startTasks } from './resume';
import { signInAccounts } from './signin';
import { askForApprovals } from './approvals';
import { pingAccounts } from './ping';
import { keepProjectNames } from './projectNames';
import { applyProjectSettings, clearProjectSettingsAcks, pendingProjectSettingsAcks } from './projectSettings';
import { installConnectors } from './connectorsCmd';
import { reviewLockProjects, reviewTestProjects, reviewLoops, reviewTaskProjects, reviewTokenProjects } from './review';
import { estimateTaskProjects } from './estimate';
import { post } from './send';
import { measureSystem } from './system';
import { markSent, newLimits } from './limits';
import { savedAccountVariables } from './userVariable';
import { jevKey } from './jev';
import { ownSignIn } from './ownSignIn';
import { openSteamRuns, reportSteamPackages } from './steam';
import { resumeUploads } from './releaseUpload';
import { startYouTube } from './youtube';
import { listSessions, listSubagents, pruneSessions, removeSubagent, writeSession, type SessionRecord } from './sessions';

const BEAT_MS = 60_000;
/**
 * How long a beat waits for its answer. The answer carries the orders (sessions to open, updates), and
 * the manager counts them as handed over: giving up early loses them. It takes 4 to 6 s with many loops.
 */
export const BEAT_WAIT_MS = 45_000;
/** How often it asks for messages from the owner, when they're on (inbox.ts). */
const INBOX_MS = 5_000;
const EXIT_AFTER_IDLE_MS = 10 * 60_000;
const STALE_BEAT_MS = 3 * 60_000;

interface DaemonState {
  pid: number;
  beatAt: string;
}

/** Starts the heartbeat in the background unless one is already beating. Cheap: hooks call it. */
export function ensureDaemon(scriptPath: string, opts: { force?: boolean } = {}) {
  const d = readJsonFile<DaemonState>(paths.daemon());
  if (!opts.force && d && isAlive(d.pid) && Date.now() - Date.parse(d.beatAt) < STALE_BEAT_MS) return;
  spawn(process.execPath, [scriptPath, 'daemon'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

/** Takes the single-instance lock, replacing a stale one. False when another heartbeat is running. */
function takeLock(): boolean {
  const lock = `${paths.daemon()}.lock`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch {
      const holder = readJsonFile<number>(lock);
      if (typeof holder === 'number' && holder !== process.pid && isAlive(holder)) return false;
      try {
        unlinkSync(lock);
      } catch {
        return false;
      }
    }
  }
  return false;
}

function releaseLock() {
  try {
    unlinkSync(`${paths.daemon()}.lock`);
  } catch {
    // Already gone.
  }
}

function fullReport(config: Config, s: SessionRecord, state: ReportInput['state'], activity: string): ReportInput {
  return {
    agentId: s.agentId,
    kind: 'claude-code',
    machine: config.machine,
    name: s.name,
    project: s.project,
    parentId: null,
    details: s.details,
    instructionsVersion: INSTRUCTIONS_VERSION,
    state,
    activity,
  };
}

/**
 * Sessions whose PID was reused while no heartbeat ran (a reboot) look alive: found once as it
 * starts, since from then on each beat sees a window close.
 */
let reused: Set<string> | null = null;

function findReused(): Set<string> {
  if (!listSessions().some((s) => !s.endedAt && s.pid !== null)) return new Set();
  return new Set(goneSessions(listSessions(), processTable()).map((s) => s.sessionId));
}

/**
 * One beat: notice closed windows, then send the list of live sessions, and how busy the PC is.
 * Gives how many sessions are live, and whether loops of this PC wait for an account to have room.
 */
export async function beat(config: Config, runningSha: string | null = null, system?: SystemUsage): Promise<{ live: number; loopsWaiting: boolean; uploading: boolean; youtube: boolean }> {
  const now = new Date().toISOString();
  const live: SessionRecord[] = [];
  const gone = reused;
  if (gone) reused = new Set();
  for (const s of listSessions()) {
    if (s.endedAt) continue;
    if (s.pid !== null && (gone?.has(s.sessionId) || !isAlive(s.pid))) {
      // The window closed without a SessionEnd hook.
      writeSession({ ...s, endedAt: now });
      for (const sub of listSubagents(s.sessionId)) removeSubagent(s.sessionId, sub.subagentId);
      await post(config, '/report', fullReport(config, s, 'stopped', 'Window closed')).catch((e: Error) =>
        logLine(`heartbeat: could not report ${s.agentId} closed: ${e.message}`),
      );
      continue;
    }
    live.push(s);
  }

  const agentIds = live.flatMap((s) => [s.agentId, ...listSubagents(s.sessionId).map((sub) => subagentAgentId(s, sub.subagentId))]);
  const subscriptions = newLimits(live);
  let tokens: string[] | undefined;
  try {
    tokens = savedAccountVariables();
  } catch (e) {
    logLine(`heartbeat: could not list the saved accounts: ${(e as Error).message}`);
  }
  // Which account main is on this PC, as a fingerprint: the manager spots a PC signed in to another plan.
  const signIn = ownSignIn();
  // Which Claude Code it runs (the CLI's, and each editor extension's), for the new-model notice.
  const claudeCode = await claudeCodeState().catch((e: Error) => {
    logLine(`heartbeat: could not read the Claude Code version: ${e.message}`);
    return undefined;
  });
  const res = await post<HeartbeatResponse>(config, '/heartbeat', {
    machine: config.machine,
    kind: 'claude-code',
    agentIds,
    ...(runningSha ? { agentctl: agentctlState(config, runningSha) } : {}),
    ...(system ? { system } : {}),
    ...(subscriptions.length ? { subscriptions } : {}),
    ...(tokens ? { tokens } : {}),
    ...(signIn ? { signIn } : {}),
    ...(claudeCode ? { claudeCode } : {}),
    // Whether it has a Jev key, never the key: Reporting's Jev tab unlocks its switches.
    jev: jevKey() !== null,
  }, BEAT_WAIT_MS);
  markSent(live, subscriptions);
  // First: the orders below name projects as they're called now.
  keepProjectNames(res.projectNames);

  // Sessions the manager has never heard of (its first report failed, or it started before
  // agentctl was installed): send everything about them now.
  for (const id of res.stored.unknown) {
    const s = live.find((x) => x.agentId === id);
    if (s) await post(config, '/report', fullReport(config, s, 'idle', 'Reconnected')).catch((e: Error) => logLine(`heartbeat: ${e.message}`));
  }
  // The owner pressed Resume on a loop whose session was here.
  if (res.resume?.length) await resumeLoops(config, res.resume);
  // The owner made a new loop on the Loops tab and asked this PC to start it.
  if (res.newLoops?.length) await startLoops(config, res.newLoops);
  // The owner pressed Start task on a task's page and this PC is to open its session.
  if (res.taskStarts?.length) await startTasks(config, res.taskStarts);
  // The owner pressed Sign in on an account on the Subscriptions tab and picked this PC.
  if (res.signIns?.length) await signInAccounts(config, res.signIns);
  // The owner pressed "Turn on approvals" for this PC: a window asks whoever is here.
  if (res.approvals) await askForApprovals(config, res.approvals);
  // An account with no recent reading, just signed in, or Check now: ping it for its limits.
  // Not awaited: Claude Code takes a few seconds, and the next beat shouldn't wait on it.
  if (res.pings?.length) void pingAccounts(config, res.pings);
  // The owner asked for a review of a loop whose session was here: a reviewer starts for it.
  if (res.reviews?.length) await reviewLoops(config, res.reviews);
  // The owner asked for a review of a project's tasks, and this PC had its latest session.
  if (res.taskReviews?.length) await reviewTaskProjects(config, res.taskReviews);
  // The same for a review of a project's locks.
  if (res.lockReviews?.length) await reviewLockProjects(config, res.lockReviews);
  // And of a project's tests.
  if (res.testReviews?.length) await reviewTestProjects(config, res.testReviews);
  // And of where a project's tokens go.
  if (res.tokenReviews?.length) await reviewTokenProjects(config, res.tokenReviews);
  // Tasks of a project this PC has sessions of came in without effort points: guess them here.
  if (res.taskEstimates?.length) await estimateTaskProjects(config, res.taskEstimates);
  // Skills, plugins and MCP servers asked for on the Connectors tab (by the owner, the chat or an agent).
  if (res.connectorInstalls?.length) await installConnectors(config, res.connectorInstalls);
  // An upload to Steam, or its checks: a window here runs the steps and asks for the Steam sign-in.
  if (res.steamRuns?.length) await openSteamRuns(config, res.steamRuns);
  // The build the Steam panel offers next is the finished package's here.
  if (res.steamPackages?.length) await reportSteamPackages(config, res.steamPackages);
  // A folder of videos to list, or a batch to upload to YouTube: a process of its own does it.
  if (res.youtube) startYouTube(config);
  // A release's file not in Google Drive yet: goes on after a restart, or when the owner says upload it after all.
  const uploading = await resumeUploads(config).catch((e: Error) => {
    logLine(`release upload: ${e.message}`);
    return false;
  });
  // The owner pressed "Update Claude Code on all PCs": runs in the background, the beats go on.
  maybeUpdateClaude(config, res.claudeCodeUpdate);
  // The owner asked every PC to update: install the new agentctl, which restarts this heartbeat.
  if (runningSha && shouldUpdate(config, res.update, runningSha)) await selfUpdate(res.update);
  return { live: live.length, loopsWaiting: res.loopsWaiting === true, uploading, youtube: res.youtube === true && config.messages === true };
}

export async function runDaemon(): Promise<void> {
  if (!takeLock()) return;
  process.on('exit', releaseLock);
  logLine('heartbeat started');
  // The agentctl this heartbeat runs, hashed once: the file may be replaced while it runs.
  const runningSha = fileSha256(process.argv[1] ?? paths.script());
  if (runningSha) settleAttempt(runningSha);

  let idleSince: number | null = null;
  let lastPrune = 0;
  let checkedReused = false;
  for (;;) {
    writeJsonFile(paths.daemon(), { pid: process.pid, beatAt: new Date().toISOString() } satisfies DaemonState);
    try {
      if (runningSha) settleAttempt(runningSha);
      const config = loadConfig();
      writeMachineName(config.machine);
      if (!checkedReused) {
        checkedReused = true;
        try {
          reused = findReused();
        } catch (e) {
          logLine(`heartbeat: could not check for sessions a reboot closed: ${(e as Error).message}`);
        }
      }
      const sessions = listSessions().flatMap((s) => (!s.endedAt && s.pid ? [{ pid: s.pid, agentId: s.agentId, name: s.name, project: s.project }] : []));
      const system = await measureSystem(sessions).catch((e: Error) => {
        logLine(`heartbeat: could not measure this PC: ${e.message}`);
        return undefined;
      });
      const { live, loopsWaiting, uploading, youtube } = await beat(config, runningSha, system);
      // Loops stopped at a limit are resumed by this heartbeat: it stays for them with every window closed. So it does for a YouTube batch.
      idleSince = live > 0 || loopsWaiting || uploading || youtube ? null : (idleSince ?? Date.now());
    } catch (e) {
      logLine(`heartbeat: ${(e as Error).message}`);
    }
    if (Date.now() - lastPrune > 3_600_000) {
      pruneSessions(2);
      lastPrune = Date.now();
    }
    if (idleSince !== null && Date.now() - idleSince > EXIT_AFTER_IDLE_MS) {
      logLine('heartbeat stopping: no live sessions for 10 minutes');
      return;
    }
    await untilNextBeat();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

/** Waits for the next beat. With messages or approvals on, it checks for them every few seconds meanwhile, and cuts the wait short when a session closed on an open prompt. */
async function untilNextBeat() {
  const next = Date.now() + BEAT_MS;
  while (Date.now() < next) {
    let config: Config | null = null;
    try {
      config = loadConfig();
    } catch {
      // The beat logs a broken config.
    }
    if (!config?.messages && !config?.approvals) return sleep(next - Date.now());
    await sleep(Math.min(INBOX_MS, next - Date.now()));
    await checkInbox(config).catch((e: Error) => logLine(`inbox: ${e.message}`));
    if (closedWhileWaiting(listSessions())) return;
  }
}

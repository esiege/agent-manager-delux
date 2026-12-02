// Resuming a loop from Agent Manager Delux: the owner presses Resume on a loop whose session is gone,
// and the heartbeat on the PC that ran it reopens that session in a window of its own, asking it to
// carry on the loop. Only with messages on (`agentctl install --allow-messages`): the same trust as
// posting the owner's words into a session. The server names only the loop and the session; the
// folder and the command are this PC's own (the session's record), and the prompt is built here.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cadenceFlag, type LoopResumeAckInput, type LoopResumeOrder } from '@agent-manager-delux/shared';
import type { Config } from './config';
import { logLine } from './files';
import { listSessions, type SessionRecord } from './sessions';
import { post } from './send';

/** A loop name safe inside a double-quoted command-line argument: no quotes or shell specials. */
export function safeLoopName(name: string): string {
  return name.replace(/[^\p{L}\p{N} ()._,:'-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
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

/** The command that opens a new window running the session. Windows only, for now. */
export function resumeCommand(session: Pick<SessionRecord, 'sessionId' | 'cwd'>, prompt: string, platform = process.platform): { file: string; args: string[] } | null {
  if (platform !== 'win32' || !SESSION_ID.test(session.sessionId)) return null;
  // `start` opens a console of its own; the title comes first, quoted. The prompt has no quotes or %.
  const line = `/d /c start "Loop" /D "${session.cwd.replace(/"/g, '')}" claude --resume ${session.sessionId} "${prompt.replace(/["%^]/g, '')}"`;
  return { file: process.env.ComSpec ?? 'cmd.exe', args: [line] };
}

async function ack(config: Config, input: LoopResumeAckInput) {
  await post(config, '/loops/resume-ack', input).catch((e: Error) => logLine(`resume: could not report on ${input.loop}: ${e.message}`));
}

/** Acts on the heartbeat's resume orders: reopens each loop's session, and says how it went. */
export async function resumeLoops(config: Config, orders: LoopResumeOrder[] | undefined, open = spawnWindow): Promise<void> {
  for (const order of orders ?? []) {
    const fail = (reason: string) => {
      logLine(`resume: ${order.name}: ${reason}`);
      return ack(config, { loop: order.loop, machine: config.machine, status: 'failed', reason });
    };
    if (!config.messages) {
      await fail(`Messages are off on ${config.machine}: run agentctl install --allow-messages there to let Resume reopen sessions`);
      continue;
    }
    const session = listSessions().find((s) => s.agentId === order.agentId);
    if (!session) {
      await fail(`${config.machine} no longer has a record of the session that ran it`);
      continue;
    }
    if (!session.endedAt) {
      await fail('Its session is still open on this PC');
      continue;
    }
    if (!existsSync(session.cwd)) {
      await fail(`Its folder is gone: ${session.cwd}`);
      continue;
    }
    const command = resumeCommand(session, resumePrompt(order));
    if (!command) {
      await fail(`Resume opens sessions on Windows only for now, not on ${process.platform}`);
      continue;
    }
    try {
      open(command, session.cwd);
      logLine(`resume: reopened ${session.sessionId} for ${order.name}`);
      await ack(config, { loop: order.loop, machine: config.machine, status: 'opened' });
    } catch (e) {
      await fail(`Couldn't open it: ${(e as Error).message}`);
    }
  }
}

function spawnWindow(command: { file: string; args: string[] }, cwd: string) {
  spawn(command.file, command.args, { cwd, detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
}

// Turning approvals on, asked for from the site (a loop's card, when its session is stopped on a
// prompt the site can't see). The heartbeat gets the order and opens a console window that says
// what approvals do and asks Y or N. Only a Y there runs `agentctl install --allow-approvals`:
// the site can ask, but never turn them on by itself. The window reports its answer through
// `agentctl approvals-report`. Only with messages on: the same trust as opening a loop's session.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ApprovalsAckInput } from '@agent-manager-delux/shared';
import { UsageError } from './args';
import { loadConfig, type Config } from './config';
import { logLine } from './files';
import { paths } from './paths';
import { spawnWindow } from './resume';
import { post } from './send';

/** An ask's time as the manager makes them: nothing else goes in a file name or the script. */
const ASKED_AT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/;

/** The batch file the window runs: it explains, asks Y or N, and reports the answer. */
export function approvalsScript(o: { machine: string; askedAt: string; node: string; agentctl: string }): string {
  const clean = (s: string) => s.replace(/["%^&|<>()\r\n]/g, '');
  const ctl = `"${clean(o.node)}" "${clean(o.agentctl)}"`;
  const report = (status: string) => `${ctl} approvals-report ${o.askedAt} ${status}`;
  return [
    '@echo off',
    'title Agent Manager Delux: turn on approvals?',
    'echo.',
    `echo   Agent Manager Delux asks to turn on approvals on ${clean(o.machine)}.`,
    'echo.',
    'echo   With approvals on, you can approve or deny the permission prompts of the',
    'echo   Claude Code sessions here, and answer their questions, from the site.',
    'echo   Only the tool name and its description leave this PC, never the command or file.',
    'echo   To turn them off again: agentctl install --no-approvals',
    'echo.',
    'choice /c YN /m "  Turn approvals on"',
    'if errorlevel 2 goto no',
    'if errorlevel 1 goto yes',
    'goto no',
    ':yes',
    `${ctl} install --allow-approvals`,
    'if errorlevel 1 goto failed',
    report('on'),
    'echo.',
    'echo   Approvals are on. Sessions open now use them once they restart.',
    'timeout /t 20',
    'exit /b 0',
    ':failed',
    report('failed'),
    'echo.',
    'echo   Turning approvals on failed: see above.',
    'pause',
    'exit /b 1',
    ':no',
    report('declined'),
    'exit /b 0',
    '',
  ].join('\r\n');
}

/** The command that opens the script in a console window of its own. */
export function approvalsCommand(script: string): { file: string; args: string[] } {
  const file = process.env.ComSpec ?? 'cmd.exe';
  // As a loop's window opens: `start` gives it a console of its own, the title first, quoted.
  return { file, args: [`/d /c start "Approvals" "${script.replace(/"/g, '')}"`] };
}

async function ack(config: Config, input: ApprovalsAckInput) {
  await post(config, '/agentctl/approvals-ack', input).catch((e: Error) => logLine(`approvals: could not report on ${input.askedAt}: ${e.message}`));
}

/** Acts on the heartbeat's order: opens the window that asks, and says it did (or why not). */
export async function askForApprovals(
  config: Config,
  order: { askedAt: string } | undefined,
  open: (command: { file: string; args: string[] }, cwd: string) => Promise<void> = spawnWindow,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (!order || !ASKED_AT.test(order.askedAt)) return;
  const base = { machine: config.machine, askedAt: order.askedAt };
  const fail = (reason: string) => {
    logLine(`approvals: ${reason}`);
    return ack(config, { ...base, status: 'failed', reason });
  };
  if (config.approvals) return ack(config, { ...base, status: 'on' });
  if (!config.messages) return fail(`Messages are off on ${config.machine}: run agentctl install --allow-approvals there`);
  if (platform !== 'win32') return fail(`Asking from the site works on Windows only for now, not on ${platform}: run agentctl install --allow-approvals there`);
  const dir = join(dirname(paths.config()), 'resume');
  const file = join(dir, `approvals-${order.askedAt.replace(/[^0-9]/g, '')}.cmd`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, approvalsScript({ machine: config.machine, askedAt: order.askedAt, node: process.execPath, agentctl: paths.script() }));
    await open(approvalsCommand(file), dir);
  } catch (e) {
    return fail(`Couldn't open the window: ${(e as Error).message}`);
  }
  logLine('approvals: opened the window that asks');
  await ack(config, { ...base, status: 'opened' });
}

/** `agentctl approvals-report <askedAt> on|declined|failed`: the window says how it went. */
export async function approvalsReportCommand(positional: string[]): Promise<void> {
  const [askedAt, status] = positional;
  if (!askedAt || !ASKED_AT.test(askedAt) || (status !== 'on' && status !== 'declined' && status !== 'failed')) {
    throw new UsageError('Usage: agentctl approvals-report <askedAt> on|declined|failed');
  }
  const config = loadConfig();
  const input: ApprovalsAckInput = {
    machine: config.machine,
    askedAt,
    status,
    ...(status === 'failed' ? { reason: `agentctl install --allow-approvals failed on ${config.machine}` } : {}),
  };
  await post(config, '/agentctl/approvals-ack', input, 15_000);
}

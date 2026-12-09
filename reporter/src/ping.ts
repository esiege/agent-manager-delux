// Pinging an account for its limits (shared/src/subscriptions.ts). The heartbeat gets the order and
// runs Claude Code once, with no window, on the account's token (main: this PC's own sign-in): a
// one-word prompt with no system prompt, tools, settings or MCP servers, a few hundred tokens on
// Haiku. Claude Code's stream-json output carries the account's 5-hour and weekly use and when each
// resets (its rate_limit_event), and that goes to the manager as a reading. The token stays here.

import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { MAIN_SUBSCRIPTION, subscriptionVar, type PingOrder, type PingResultInput, type SubscriptionWindow } from '@agent-manager-delux/shared';
import type { Config } from './config';
import { logLine } from './files';
import { reviewerEnv } from './review';
import { post } from './send';
import { findClaude } from './signin';
import { readUserVariable } from './userVariable';

/** Claude Code's arguments for a ping: the cheapest request that still reports the limits. */
export const PING_ARGS = [
  '-p',
  '--output-format',
  'stream-json',
  '--verbose',
  '--model',
  'haiku',
  '--system-prompt',
  'Reply with ok.',
  '--tools',
  '',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--disable-slash-commands',
  '--setting-sources',
  '',
];

const PING_TIMEOUT_MS = 90_000;

export interface PingLimits {
  fiveHour: SubscriptionWindow | null;
  sevenDay: SubscriptionWindow | null;
}

type Window = { utilization?: unknown; resetsAt?: unknown } | null | undefined;

/** A window as Claude Code reports it (utilization 0 to 1, resetsAt in seconds) as a reading's. */
function readWindow(w: Window): SubscriptionWindow | null {
  if (!w || typeof w.utilization !== 'number' || typeof w.resetsAt !== 'number') return null;
  // Seconds; milliseconds from a Claude Code that changes its mind.
  const ms = w.resetsAt > 1e12 ? w.resetsAt : w.resetsAt * 1000;
  return { usedPercent: Math.round(w.utilization * 1000) / 10, resetsAt: new Date(ms).toISOString() };
}

/** The limits in Claude Code's stream-json output (the last rate_limit_event's windows), or null when it gave none. */
export function pingLimits(out: string): PingLimits | null {
  let found: PingLimits | null = null;
  for (const line of out.split(/\r?\n/)) {
    if (!line.includes('rate_limit_event')) continue;
    let event: { type?: string; rate_limit_info?: Record<string, unknown> & { unifiedWindows?: Record<string, Window>; rateLimitType?: string } };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type !== 'rate_limit_event' || !event.rate_limit_info) continue;
    const info = event.rate_limit_info;
    let fiveHour = readWindow(info.unifiedWindows?.five_hour);
    let sevenDay = readWindow(info.unifiedWindows?.seven_day);
    // Without the windows: the one the event is about, named by its type.
    if (!fiveHour && !sevenDay) {
      const one = readWindow(info as Window);
      if (info.rateLimitType === 'five_hour') fiveHour = one;
      if (info.rateLimitType === 'seven_day') sevenDay = one;
    }
    if (fiveHour || sevenDay) found = { fiveHour, sevenDay };
  }
  return found;
}

/** One line of what went wrong, with no token in it. */
const oneLine = (s: string) =>
  s
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, '<token>')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean)
    ?.slice(0, 200) ?? '';

/** Runs the ping for one account on this PC: its limits, or why not. */
export function runPing(subscription: string, find: () => string | null = () => findClaude()): Promise<PingLimits | { failed: string }> {
  return new Promise((done) => {
    const claude = find();
    if (!claude) return done({ failed: 'Claude Code was not found on this PC: not on the PATH, and not in a VS Code extension' });
    const env = reviewerEnv(process.env);
    // The account's own token, and nothing that would outrank it.
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    if (subscription !== MAIN_SUBSCRIPTION) {
      const variable = subscriptionVar(subscription);
      const token = variable ? readUserVariable(variable) : null;
      if (!token) return done({ failed: `This PC has no token for it: sign it in here from the Subscriptions tab` });
      env.CLAUDE_CODE_OAUTH_TOKEN = token;
    }
    // A claude.cmd (an npm install) needs the shell, and its arguments quoted.
    const viaShell = /\.cmd$/i.test(claude);
    const quoted = PING_ARGS.map((a) => (/^[A-Za-z0-9._-]+$/.test(a) ? a : `"${a}"`)).join(' ');
    const child = viaShell
      ? spawn(`"${claude}" ${quoted}`, { cwd: tmpdir(), env, shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      : spawn(claude, PING_ARGS, { cwd: tmpdir(), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let over = false;
    const finish = (r: PingLimits | { failed: string }) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      done(r);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ failed: 'Claude Code took longer than 90 seconds and was stopped' });
    }, PING_TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    child.once('error', (e) => finish({ failed: `Claude Code could not be started: ${e.message}` }));
    child.once('close', (code) => {
      const limits = pingLimits(out);
      if (limits) return finish(limits);
      finish({ failed: oneLine(err) || `Claude Code ended with code ${code ?? '?'} and gave no limits` });
    });
    child.stdin.end('ok');
  });
}

/** Acts on the heartbeat's ping orders, one after another, and sends what each found. */
export async function pingAccounts(config: Config, orders: PingOrder[] | undefined, run: (subscription: string) => Promise<PingLimits | { failed: string }> = runPing): Promise<void> {
  for (const order of orders ?? []) {
    const result = await run(order.subscription);
    const input: PingResultInput = 'failed' in result ? { id: order.id, machine: config.machine, failed: result.failed } : { id: order.id, machine: config.machine, ...result };
    logLine(`ping: ${order.subscription}: ${'failed' in result ? result.failed : 'got its limits'}`);
    await post(config, '/subscriptions/ping-result', input, 15_000).catch((e: Error) => logLine(`ping: could not report on ${order.subscription}: ${e.message}`));
  }
}

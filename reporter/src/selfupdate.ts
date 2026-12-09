// agentctl updating itself, when the owner presses "Update all PCs" (or Auto-update) (api/src/handlers/agentctl.ts).
// The heartbeat sends the SHA-256 of the agentctl.js it runs. When the answer offers an update,
// it downloads agentctl.js from the same site, checks the hash and that the file runs, swaps it
// in, and runs `install --after-update`: that refreshes the hooks, stops this heartbeat and starts
// the new one. Each request is tried once, and again 15 minutes after a failed try, up to 3 tries
// (a busy PC can be too slow to start the new file); the result goes back with the next heartbeats.
// `agentctl install --no-auto-update` turns it off.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { UPDATE_RETRY_MS, UPDATE_TRIES, updateRetryDue, type AgentctlState, type AgentctlUpdateAttempt, type HeartbeatResponse } from '@agent-manager-delux/shared';
import type { Config } from './config';
import { logLine, readJsonFile, writeJsonFile } from './files';
import { paths } from './paths';

export type UpdateOffer = NonNullable<HeartbeatResponse['update']>;

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The hash of an agentctl.js file, or null when it can't be read. */
export function fileSha256(file: string): string | null {
  try {
    return sha256(readFileSync(file));
  } catch {
    return null;
  }
}

export function lastAttempt(): AgentctlUpdateAttempt | null {
  return readJsonFile<AgentctlUpdateAttempt>(paths.update());
}

function record(attempt: AgentctlUpdateAttempt) {
  writeJsonFile(paths.update(), attempt);
}

/** What the heartbeat tells the manager about this agentctl. */
export function agentctlState(config: Config, runningSha: string): AgentctlState {
  const update = lastAttempt();
  return { sha256: runningSha, autoUpdate: config.autoUpdate !== false, messages: config.messages === true, approvals: config.approvals === true, ...(update ? { update } : {}) };
}

/** How long an installed update may take to restart the heartbeat before it counts as failed. */
const RESTART_MS = 5 * 60_000;

/**
 * Called when a heartbeat starts, and before every beat: an update that got as far as restarting
 * is done once the heartbeat runs the agentctl it was updating to. One still running the old
 * agentctl minutes later has failed: the restart never came.
 */
export function settleAttempt(runningSha: string) {
  const a = lastAttempt();
  if (a?.status !== 'updating') return;
  if (a.sha256 === runningSha) {
    record({ ...a, status: 'updated', at: new Date().toISOString() });
    logLine(`self-update: now running ${runningSha.slice(0, 12)}`);
  } else if (Date.now() - Date.parse(a.at) > RESTART_MS) {
    const error = 'The new agentctl was installed but the heartbeat still runs the old one (see reporter.log). Press "Update all PCs" (or Auto-update) again, or run agentctl install on that PC.';
    record({ ...a, status: 'failed', at: new Date().toISOString(), error });
    logLine(`self-update failed: ${error}`);
  }
}

/** Whether to act on an offer: self-updates on, not tried yet, and from the configured site. */
export function shouldUpdate(config: Config, offer: UpdateOffer | undefined, runningSha: string): offer is UpdateOffer {
  if (!offer || config.autoUpdate === false || offer.sha256 === runningSha) return false;
  const tried = lastAttempt();
  if (tried && tried.requestedAt === offer.requestedAt && tried.sha256 === offer.sha256 && !updateRetryDue(tried, new Date())) return false;
  // Only ever download from the site this PC reports to.
  return offer.url === `${config.url}/agentctl.js`;
}

/** How long the new agentctl.js may take to print its version: on a busy PC, node can be slow to start. */
export const CHECK_MS = 120_000;

/** Runs `node <file> version` without holding up the heartbeat: what it printed, or why it didn't finish. */
export function runVersion(file: string, timeoutMs = CHECK_MS): Promise<{ code: number | null; out: string; error?: string }> {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(process.execPath, [file, 'version'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    const timer = setTimeout(() => {
      child.kill();
      resolve({ code: null, out, error: `it didn't finish in ${Math.round(timeoutMs / 1000)} s (the PC may be busy)` });
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: null, out, error: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

/** Downloads, checks and installs the offered agentctl. Never throws: failures are recorded. */
export async function selfUpdate(offer: UpdateOffer, opts: { restart?: boolean } = {}): Promise<AgentctlUpdateAttempt> {
  const before = lastAttempt();
  const tries = before && before.requestedAt === offer.requestedAt && before.sha256 === offer.sha256 ? (before.tries ?? 1) + 1 : 1;
  const base = { requestedAt: offer.requestedAt, sha256: offer.sha256, tries };
  const target = paths.script();
  const fresh = `${target}.new`;
  record({ ...base, status: 'updating', at: new Date().toISOString() });
  logLine(`self-update: downloading ${offer.url}`);
  try {
    const res = await fetch(offer.url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const got = sha256(bytes);
    if (got !== offer.sha256) throw new Error(`The downloaded agentctl.js hashes to ${got.slice(0, 12)}, not ${offer.sha256.slice(0, 12)}: not installed`);

    writeFileSync(fresh, bytes);
    const check = await runVersion(fresh);
    if (check.code !== 0 || !check.out.startsWith('agentctl')) {
      throw new Error(`The new agentctl.js didn't run: ${(check.error ?? check.out.trim()).slice(0, 200)}`);
    }
    if (existsSync(target)) copyFileSync(target, `${target}.bak`);
    renameSync(fresh, target);
    logLine(`self-update: installed ${offer.sha256.slice(0, 12)}; reinstalling hooks and restarting the heartbeat`);
    if (opts.restart !== false) {
      // install stops this heartbeat (it's in daemon.json) and starts the new one. What it prints
      // goes to the log: if it fails, that's the only place it can say why.
      let out: number | null = null;
      try {
        out = openSync(paths.log(), 'a');
      } catch {
        // No log: run it anyway.
      }
      spawn(process.execPath, [target, 'install', '--after-update'], { detached: true, stdio: ['ignore', out ?? 'ignore', out ?? 'ignore'], windowsHide: true }).unref();
      if (out !== null) closeSync(out);
    }
    return lastAttempt() ?? { ...base, status: 'updating', at: new Date().toISOString() };
  } catch (e) {
    try {
      unlinkSync(fresh);
    } catch {
      // Never written.
    }
    const again = tries < UPDATE_TRIES ? `; tries again in ${UPDATE_RETRY_MS / 60_000} minutes` : '; press "Update all PCs" to try again';
    const error = `${(e as Error).message.slice(0, 220)} (try ${tries} of ${UPDATE_TRIES}${again})`;
    const failed: AgentctlUpdateAttempt = { ...base, status: 'failed', at: new Date().toISOString(), error };
    record(failed);
    logLine(`self-update failed: ${failed.error}`);
    return failed;
  }
}

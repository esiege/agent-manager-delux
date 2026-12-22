// This PC's Claude Code, for the Overview's new-model notice (shared/src/claudeReleases.ts). The
// heartbeat says which Claude Code is on the PATH (`claude --version`, read every half hour) and
// which comes with each editor's Claude Code extension (from its folder's name). When the owner
// presses "Update Claude Code on all PCs", the heartbeat's answer names a version: the CLI runs
// `claude update`, then `claude install <version>` if that didn't get there (its release channel can
// be behind), and each editor older than it installs the extension again. Done in the background,
// so the beats go on; the result goes back with the next ones. Off with self-updates
// (agentctl install --no-auto-update). Open sessions keep the version they started with.

import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import {
  claudeUpdateRetryDue,
  compareVersions,
  readClaudeVersion,
  type ClaudeCodeExtension,
  type ClaudeCodeState,
  type ClaudeCodeUpdateAttempt,
  type ClaudeCodeUpdateOrder,
} from '@agent-manager-delux/shared';
import type { Config } from './config';
import { logLine, readJsonFile, writeJsonFile } from './files';
import { home } from './paths';
import { findClaude } from './review';

const statePath = () => join(home(), 'claude-code.json');
const updatePath = () => join(home(), 'claude-update.json');

/** `claude --version` is run again once its reading is this old. */
const VERSION_MS = 30 * 60_000;
const VERSION_TIMEOUT_MS = 30_000;
const UPDATE_TIMEOUT_MS = 10 * 60_000;
/** An update still "updating" after this long stopped part way (the heartbeat ended with it). */
const STUCK_MS = 40 * 60_000;

const EDITORS: { folder: string; editor: string; cli: string; name: string }[] = [
  { folder: '.vscode', editor: 'vscode', cli: 'code', name: 'VS Code' },
  { folder: '.vscode-insiders', editor: 'vscode-insiders', cli: 'code-insiders', name: 'VS Code Insiders' },
  { folder: '.cursor', editor: 'cursor', cli: 'cursor', name: 'Cursor' },
  { folder: '.windsurf', editor: 'windsurf', cli: 'windsurf', name: 'Windsurf' },
];

/** The newest Claude Code extension in each editor, from the folder names (anthropic.claude-code-2.1.353-win32-x64). */
export function extensionVersions(userHome = homedir()): ClaudeCodeExtension[] {
  const out: ClaudeCodeExtension[] = [];
  for (const e of EDITORS) {
    let dirs: string[];
    try {
      dirs = readdirSync(join(userHome, e.folder, 'extensions')).filter((d) => d.startsWith('anthropic.claude-code-'));
    } catch {
      continue;
    }
    const versions = dirs.map((d) => /^anthropic\.claude-code-(\d+\.\d+\.\d+)/.exec(d)?.[1]).filter((v): v is string => !!v);
    const newest = versions.sort((a, b) => compareVersions(b, a))[0];
    if (newest) out.push({ editor: e.editor, version: newest });
  }
  return out;
}

/** The Claude Code CLI, not one that came inside an editor's extension (that one updates with its editor). */
export function findClaudeCli(): string | null {
  const found = findClaude();
  return found && !found.includes(`${sep}extensions${sep}anthropic.claude-code-`) ? found : null;
}

function run(file: string, args: string[], timeout: number): Promise<{ ok: boolean; out: string }> {
  // A .cmd (npm's claude.cmd, VS Code's code.cmd) only runs through the shell on Windows.
  const shell = /\.(cmd|bat)$/i.test(file);
  const cmd = shell ? `"${file}"` : file;
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, shell, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: `${stdout ?? ''}\n${stderr ?? ''}\n${err && !stdout && !stderr ? err.message : ''}`.trim() });
    });
  });
}

/** Its last line that says something, for an error. */
function lastLine(out: string): string {
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return (lines[lines.length - 1] ?? 'no output').slice(0, 160);
}

async function cliVersion(cli: string | null): Promise<string | null> {
  if (!cli) return null;
  const r = await run(cli, ['--version'], VERSION_TIMEOUT_MS);
  return readClaudeVersion(r.out);
}

interface Reading {
  version: string | null;
  at: string;
}

export function lastClaudeUpdate(): ClaudeCodeUpdateAttempt | null {
  return readJsonFile<ClaudeCodeUpdateAttempt>(updatePath());
}

function record(attempt: ClaudeCodeUpdateAttempt) {
  writeJsonFile(updatePath(), attempt);
}

let updating = false;

/** What the heartbeat says of this PC's Claude Code. Runs `claude --version` only when the last reading is old. */
export async function claudeCodeState(now = new Date()): Promise<ClaudeCodeState> {
  let reading = readJsonFile<Reading>(statePath());
  if (!reading || now.getTime() - Date.parse(reading.at) >= VERSION_MS) {
    reading = { version: await cliVersion(findClaudeCli()), at: now.toISOString() };
    writeJsonFile(statePath(), reading);
  }
  // An update the heartbeat stopped in the middle of would say "updating" for ever.
  let update = lastClaudeUpdate();
  if (update?.status === 'updating' && !updating && now.getTime() - Date.parse(update.at) > STUCK_MS) {
    update = { ...update, status: 'failed', at: now.toISOString(), error: 'It stopped before it finished (the heartbeat ended). It is tried again.' };
    record(update);
  }
  const extensions = extensionVersions();
  return { version: reading.version, at: reading.at, ...(extensions.length ? { extensions } : {}), ...(update ? { update } : {}) };
}

/** Starts the update the manager asked for, in the background, unless it's running, done or not due again. */
export function maybeUpdateClaude(config: Config, order: ClaudeCodeUpdateOrder | undefined): void {
  if (!order || updating || config.autoUpdate === false) return;
  const tried = lastClaudeUpdate();
  if (tried && tried.requestedAt === order.requestedAt && tried.version === order.version && !claudeUpdateRetryDue(tried, new Date())) return;
  updating = true;
  void updateClaude(order, tried)
    .catch((e: Error) => logLine(`claude update: ${e.message}`))
    .finally(() => {
      updating = false;
    });
}

function editorCli(cli: string): string | null {
  const win = process.platform === 'win32';
  const names = win ? [`${cli}.cmd`, `${cli}.exe`] : [cli];
  const dirs = (process.env.PATH ?? process.env.Path ?? '').split(win ? ';' : ':').filter(Boolean);
  // VS Code's installer puts its bin folder on the PATH, but a PATH from before the install may not have it.
  if (win && process.env.LOCALAPPDATA) {
    if (cli === 'code') dirs.push(join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'bin'));
    if (cli === 'code-insiders') dirs.push(join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code Insiders', 'bin'));
    if (cli === 'cursor') dirs.push(join(process.env.LOCALAPPDATA, 'Programs', 'cursor', 'resources', 'app', 'bin'));
  }
  for (const dir of dirs) for (const n of names) if (existsSync(join(dir, n))) return join(dir, n);
  return null;
}

export async function updateClaude(order: ClaudeCodeUpdateOrder, tried: ClaudeCodeUpdateAttempt | null): Promise<ClaudeCodeUpdateAttempt> {
  const target = order.version;
  const cli = findClaudeCli();
  const from = await cliVersion(cli);
  const tries = tried && tried.requestedAt === order.requestedAt ? (tried.tries ?? 1) + 1 : 1;
  const base = { requestedAt: order.requestedAt, version: target, from, tries };
  record({ ...base, status: 'updating', at: new Date().toISOString() });
  logLine(`claude update: to ${target} (CLI ${from ?? 'not found'}), try ${tries}`);
  const errors: string[] = [];

  if (cli && from && compareVersions(from, target) < 0) {
    let r = await run(cli, ['update'], UPDATE_TIMEOUT_MS);
    let now = await cliVersion(cli);
    // Its release channel (stable) can be behind the version asked for: install that one.
    if (!now || compareVersions(now, target) < 0) {
      r = await run(cli, ['install', target], UPDATE_TIMEOUT_MS);
      now = await cliVersion(cli);
    }
    if (!now || compareVersions(now, target) < 0) errors.push(`The Claude Code CLI is still at ${now ?? from}: ${lastLine(r.out)}`);
    else logLine(`claude update: CLI now ${now}`);
  }

  for (const ext of extensionVersions()) {
    if (compareVersions(ext.version, target) >= 0) continue;
    const editor = EDITORS.find((e) => e.editor === ext.editor);
    const bin = editor ? editorCli(editor.cli) : null;
    if (!editor || !bin) {
      errors.push(`${editor?.name ?? ext.editor}'s Claude Code extension is at ${ext.version}: update it in its Extensions view`);
      continue;
    }
    const r = await run(bin, ['--install-extension', 'anthropic.claude-code', '--force'], UPDATE_TIMEOUT_MS);
    const now = extensionVersions().find((e) => e.editor === ext.editor)?.version ?? ext.version;
    if (compareVersions(now, target) < 0) errors.push(`${editor.name}'s Claude Code extension is still at ${now} (its marketplace may not have ${target} yet): ${lastLine(r.out)}`);
    else logLine(`claude update: ${editor.name} extension now ${now}`);
  }

  // Read again at the next beat.
  writeJsonFile(statePath(), { version: await cliVersion(cli), at: new Date().toISOString() } satisfies Reading);
  const done: ClaudeCodeUpdateAttempt = errors.length
    ? { ...base, status: 'failed', at: new Date().toISOString(), error: errors.join(' · ').slice(0, 300) }
    : { ...base, status: 'updated', at: new Date().toISOString() };
  record(done);
  if (errors.length) logLine(`claude update failed: ${done.error}`);
  return done;
}

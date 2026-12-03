// Project settings (shared/src/projectSettings.ts): the owner's Claude Code settings for a
// project, written into .claude/settings.local.json in each folder this PC's sessions run in for
// that project. Only the manager's own keys are touched; the rest of the file stays as it is.
// Turned off on a PC with "projectSettings": false in its config.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mergeProjectSettings, type ProjectSettingsAck, type ProjectSettingsOrder } from '@agent-manager-delux/shared';
import type { Config } from './config';
import { logLine, readJsonFile, writeJsonFile } from './files';
import { findRepoRoot } from './git';
import { home } from './paths';

interface FolderState {
  project: string;
  rev: string;
  /** The keys the manager wrote, so a later change can take out the ones it no longer sets. */
  keys: string[];
  /** This rev couldn't be written here. */
  failed?: boolean;
}

interface State {
  folders: Record<string, FolderState>;
  /** Acks the manager hasn't had yet. */
  pending: ProjectSettingsAck[];
}

const statePath = () => join(home(), 'project-settings.json');
const readState = (): State => ({ folders: {}, pending: [], ...(readJsonFile<State>(statePath()) ?? {}) });

/** Writes the settings into one folder's .claude/settings.local.json. */
export function writeFolderSettings(folder: string, order: ProjectSettingsOrder, previous: string[]) {
  const file = join(folder, '.claude', 'settings.local.json');
  let current: Record<string, unknown> = {};
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8');
    try {
      const parsed = text.trim() ? (JSON.parse(text) as unknown) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      current = parsed as Record<string, unknown>;
    } catch {
      // Never overwrite a file someone is halfway through editing by hand.
      throw new Error(`${file} is not valid JSON; left as it is`);
    }
  }
  mkdirSync(join(folder, '.claude'), { recursive: true });
  writeJsonFile(file, mergeProjectSettings(current, order.values, previous));
  keepOutOfGit(folder);
}

/** The local settings file is this PC's: make sure git doesn't offer it for a commit. */
function keepOutOfGit(folder: string) {
  try {
    execFileSync('git', ['-C', folder, 'check-ignore', '-q', '.claude/settings.local.json'], { stdio: 'ignore', windowsHide: true, timeout: 4000 });
  } catch (e) {
    // Exit 1: not ignored. Anything else (not a repo, no git): leave it.
    if ((e as { status?: number }).status !== 1) return;
    try {
      const gitDir = execFileSync('git', ['-C', folder, 'rev-parse', '--git-common-dir'], { encoding: 'utf8', windowsHide: true, timeout: 4000 }).trim();
      const exclude = join(folder, gitDir, 'info', 'exclude');
      mkdirSync(join(folder, gitDir, 'info'), { recursive: true });
      appendFileSync(exclude, '\n.claude/settings.local.json\n');
    } catch {
      // Not worth failing the settings over.
    }
  }
}

/**
 * Applies the heartbeat's orders to the folders of the live sessions, and returns the acks to send
 * with the next heartbeat (then forgets them).
 */
export function applyProjectSettings(config: Config, orders: ProjectSettingsOrder[], sessions: { project: string; cwd: string }[]): void {
  const state = readState();
  for (const order of orders) {
    const folders = [...new Set(sessions.filter((s) => s.project === order.project).map((s) => findRepoRoot(s.cwd) ?? s.cwd))];
    const todo = folders.filter((f) => state.folders[f]?.rev !== order.rev);
    if (!todo.length) continue;
    let error: string | null = null;
    if (config.projectSettings === false) {
      error = 'Project settings are turned off on this PC ("projectSettings": false in its agentctl config)';
      // Marked as seen, so it isn't tried (and said) again every beat; a new save tries again.
      for (const folder of todo) state.folders[folder] = { project: order.project, rev: order.rev, keys: state.folders[folder]?.keys ?? [], failed: true };
    } else {
      for (const folder of todo) {
        try {
          writeFolderSettings(folder, order, state.folders[folder]?.keys ?? []);
          state.folders[folder] = { project: order.project, rev: order.rev, keys: Object.keys(order.values) };
          logLine(`project settings: wrote ${Object.keys(order.values).length} for ${order.project} in ${folder}`);
        } catch (e) {
          error = (e as Error).message;
          logLine(`project settings: ${error}`);
          state.folders[folder] = { project: order.project, rev: order.rev, keys: state.folders[folder]?.keys ?? [], failed: true };
        }
      }
    }
    const written = Object.entries(state.folders).filter(([, f]) => f.project === order.project && f.rev === order.rev && !f.failed).length;
    state.pending = [...state.pending.filter((a) => a.project !== order.project), { project: order.project, rev: order.rev, folders: written, error }];
  }
  writeJsonFile(statePath(), state);
}

/** The acks to send now; they're cleared once the heartbeat got through. */
export function pendingProjectSettingsAcks(): ProjectSettingsAck[] {
  return readState().pending;
}

export function clearProjectSettingsAcks(sent: ProjectSettingsAck[]) {
  if (!sent.length) return;
  const state = readState();
  state.pending = state.pending.filter((a) => !sent.some((s) => s.project === a.project && s.rev === a.rev));
  writeJsonFile(statePath(), state);
}

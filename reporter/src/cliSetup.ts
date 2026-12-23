// A window the manager opens runs the terminal Claude Code. On a PC where only the VS Code extension
// was ever used, that one has never been through its first-run setup, so it stops at the theme
// picker and never reads the loop's prompt: the loop "opened" but never runs. Before opening one,
// the setup is marked done (the extension's sign-in and the folder's trust already stand).

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { paths } from './paths';
import { logLine } from './files';

/**
 * The flag that keeps a loop's window from stopping at Claude Code's one-time "Claude in Chrome
 * extension detected" question, which no one is there to answer. Where it was answered before, no
 * flag: the session keeps the browser setting chosen on this PC. When that can't be read, the flag.
 */
export function chromeFlags(file = paths.claudeState()): string[] {
  try {
    const state = JSON.parse(readFileSync(file, 'utf8')) as { hasCompletedClaudeInChromeOnboarding?: unknown } | null;
    if (state?.hasCompletedClaudeInChromeOnboarding === true) return [];
  } catch {
    // No file yet, or one being rewritten just then.
  }
  return ['--no-chrome'];
}

/** Marks the terminal Claude Code's first-run setup done, if it isn't. Returns whether it changed the file. */
export function markCliSetUp(file = paths.claudeState()): boolean {
  try {
    const state: Record<string, unknown> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8') || '{}') : {};
    if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
    if (state.hasCompletedOnboarding === true) return false;
    state.hasCompletedOnboarding = true;
    const tmp = `${file}.agentctl-${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, file);
    logLine("launch: marked the terminal Claude Code's first-run setup done, so loop windows don't stop at it");
    return true;
  } catch (e) {
    // A file being rewritten by Claude Code just then, or not JSON: leave it, and try at the next launch.
    logLine(`launch: could not check Claude Code's first-run setup: ${(e as Error).message}`);
    return false;
  }
}

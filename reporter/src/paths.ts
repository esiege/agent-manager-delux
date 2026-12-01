import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where agentctl keeps its config, session records and log. AGENT_MANAGER_HOME overrides it (tests). */
export function home(): string {
  return process.env.AGENT_MANAGER_HOME || join(homedir(), '.agent-manager');
}

export const paths = {
  config: () => join(home(), 'config.json'),
  script: () => join(home(), 'agentctl.js'),
  sessions: () => join(home(), 'sessions'),
  daemon: () => join(home(), 'daemon.json'),
  /** The last self-update agentctl tried (selfupdate.ts). */
  update: () => join(home(), 'update.json'),
  /** What a self-update leaves for this PC's sessions to read (notice.ts). */
  notice: () => join(home(), 'notice.json'),
  log: () => join(home(), 'reporter.log'),
  claudeSettings: () => process.env.CLAUDE_SETTINGS_PATH || join(homedir(), '.claude', 'settings.json'),
};

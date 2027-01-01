import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where agentctl keeps its config, session records and log. AGENT_MANAGER_HOME overrides it (tests). */
export function home(): string {
  return process.env.AGENT_MANAGER_HOME || join(homedir(), '.agent-manager');
}

export const paths = {
  config: () => join(home(), 'config.json'),
  /** This PC's name alone, with no secret, for games to read as their `machine` (performance.md). */
  machineName: () => join(home(), 'machine-name'),
  script: () => join(home(), 'agentctl.js'),
  sessions: () => join(home(), 'sessions'),
  daemon: () => join(home(), 'daemon.json'),
  /** The last self-update agentctl tried (selfupdate.ts). */
  update: () => join(home(), 'update.json'),
  /** What a self-update leaves for this PC's sessions to read (notice.ts). */
  notice: () => join(home(), 'notice.json'),
  log: () => join(home(), 'reporter.log'),
  /** Test runs' output waiting to go up, a file per run (testsCmd.ts). */
  testLogs: () => join(home(), 'test-logs'),
  /** What each repo's last test catalog scan sent (testsCmd.ts). */
  testCatalogs: () => join(home(), 'test-catalogs'),
  /** What each Connectors tab inventory last sent, and when (connectorsCmd.ts). */
  connectorScans: () => join(home(), 'connector-scans.json'),
  /** What renamed projects are called now, from the last heartbeat (projectNames.ts). */
  projectNames: () => join(home(), 'project-names.json'),
  /** That this PC's older transcripts were read for artifacts (artifacts.ts). */
  artifactScan: () => join(home(), 'artifact-scan.json'),
  /** How many tool calls each limited sub-agent made (subCalls.ts). */
  subCalls: () => join(home(), 'sub-calls'),
  /** The task folders this PC imported, and what it last sent of each (taskSync.ts). */
  taskFolders: () => join(home(), 'task-folders'),
  claudeSettings: () => process.env.CLAUDE_SETTINGS_PATH || join(homedir(), '.claude', 'settings.json'),
  /** What each running Claude Code says of itself, a file per process: its session and whether it waits on the person. */
  claudeSessions: () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions'),
  /** Claude Code's own state file (~/.claude.json, or in CLAUDE_CONFIG_DIR): first-run setup, trusted folders. */
  claudeState: () => process.env.CLAUDE_STATE_PATH || join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'),
};

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import { logLine, readJsonFile } from './files';
import { paths } from './paths';

export interface Config {
  /** The Agent Manager Delux site, such as https://agent-manager.example.net */
  url: string;
  /** Machine key from the Keys tab. AGENT_MANAGER_KEY overrides it. */
  key: string;
  /** This PC's name in Agent Manager Delux. */
  machine: string;
  /** Set to false in the config file to keep the person's prompts on this PC. */
  prompts?: boolean;
  /**
   * True after `agentctl install --allow-messages`: the owner can send messages to this PC's
   * sessions from Agent Manager Delux. Off unless turned on here; the server can't turn it on.
   */
  messages?: boolean;
  /**
   * True after `agentctl install --allow-approvals`: the owner can approve or deny this PC's
   * permission prompts, and answer its sessions' questions, from Agent Manager Delux (permit.ts).
   * Off unless turned on here; the server can't turn it on.
   */
  approvals?: boolean;
  /**
   * False after `agentctl install --no-auto-update`: this PC ignores the owner's "Update all PCs" (or Auto-update).
   * On unless turned off.
   */
  autoUpdate?: boolean;
  /**
   * False after `agentctl install --no-usage-line`: agentctl doesn't add its status line, which
   * shows the subscription's limits and keeps them for the Subscriptions tab (limits.ts).
   */
  usageLine?: boolean;
  /**
   * False in the config file: this PC doesn't write the owner's project settings into its projects'
   * .claude/settings.local.json (projectSettings.ts). On unless turned off.
   */
  projectSettings?: boolean;
}

export class ConfigError extends Error {}

/**
 * Keeps ~/.agent-manager/machine-name holding this PC's name, so a game running here reports under the
 * same name as the Agents tab, from every build (performance.md). config.json holds the machine key, so
 * games must not read it; this file holds only the name. Written only when it changes; never throws.
 */
export function writeMachineName(machine: string): void {
  const file = paths.machineName();
  try {
    if (readFileSync(file, 'utf8').trim() === machine) return;
  } catch {
    // Not there yet.
  }
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${machine}
`);
  } catch (e) {
    logLine(`machine-name: ${(e as Error).message}`);
  }
}

export function defaultMachineName(): string {
  return hostname().toLowerCase();
}

/** The saved config, with AGENT_MANAGER_KEY and AGENT_MANAGER_URL taking precedence. */
export function loadConfig(): Config {
  const saved = readJsonFile<Partial<Config>>(paths.config()) ?? {};
  const url = (process.env.AGENT_MANAGER_URL || saved.url || '').replace(/\/+$/, '');
  const key = process.env.AGENT_MANAGER_KEY || saved.key || '';
  if (!url) throw new ConfigError(`No Agent Manager Delux URL: run "agentctl install --url <url>" (config: ${paths.config()})`);
  if (!key) throw new ConfigError('No machine key: set AGENT_MANAGER_KEY or run "agentctl install"');
  return {
    url,
    key,
    machine: saved.machine || defaultMachineName(),
    ...(saved.prompts === false ? { prompts: false } : {}),
    ...(saved.messages === true ? { messages: true } : {}),
    ...(saved.approvals === true ? { approvals: true } : {}),
    ...(saved.autoUpdate === false ? { autoUpdate: false } : {}),
    ...(saved.projectSettings === false ? { projectSettings: false } : {}),
  };
}

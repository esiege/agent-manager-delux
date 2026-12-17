// agentctl connectors: the Connectors tab from this PC's side. Each session's start sends what
// Claude Code here has (connectors.ts), when it changed or half a day went by; the uses go with
// the reports by themselves.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { type ConnectorItem, type ConnectorsResponse } from '@agent-manager-delux/shared';
import { UsageError, type ParsedArgs } from './args';
import type { Config } from './config';
import { findRepoRoot, projectName } from './git';
import { paths } from './paths';
import { get, post } from './send';
import { inventoryHash, scanProjectConnectors, scanUserConnectors } from './connectors';

export const CONNECTORS_USAGE = 'Usage: agentctl connectors [list] [--json] | connectors scan [--repo <folder>] [--game <name>] [--force]';

/** An unchanged inventory goes again after this long, so the tab's counts and "seen" stay fresh. */
const RESEND_MS = 12 * 3600_000;

type Sent = Record<string, { hash: string; at: number }>;

function readSent(): Sent {
  try {
    return JSON.parse(readFileSync(paths.connectorScans(), 'utf8')) as Sent;
  } catch {
    return {};
  }
}

function writeSent(sent: Sent) {
  try {
    mkdirSync(dirname(paths.connectorScans()), { recursive: true });
    writeFileSync(paths.connectorScans(), JSON.stringify(sent));
  } catch {
    // It sends again next time.
  }
}

/** Sends this PC's inventory and the repo's, each only when it changed or is old. Returns how many went. */
export async function sendConnectors(config: Config, repo: string | null, project: string | null, force: boolean): Promise<{ sent: number; items: ConnectorItem[] }> {
  const sent = readSent();
  const now = Date.now();
  const parts: { project: string | null; items: ConnectorItem[] }[] = [{ project: null, items: scanUserConnectors() }];
  if (repo && project) parts.push({ project, items: scanProjectConnectors(repo) });
  let count = 0;
  for (const part of parts) {
    const key = part.project ?? '';
    const hash = inventoryHash(part.items);
    const last = sent[key];
    // A repo with nothing of its own sends nothing, unless it once had something.
    if (part.project && !part.items.length && !last) continue;
    if (!force && last && last.hash === hash && now - last.at < RESEND_MS) continue;
    await post(config, '/connectors/inventory', { machine: config.machine, project: part.project, items: part.items }, 15_000);
    sent[key] = { hash, at: now };
    count++;
  }
  writeSent(sent);
  return { sent: count, items: parts.flatMap((p) => p.items) };
}

export async function connectorsCommand(args: ParsedArgs, config: () => Config, callerProject: () => string | null) {
  const { positional, flags } = args;
  const [verb = 'list'] = positional;

  if (verb === 'scan') {
    const repo = findRepoRoot(resolve(flags.repo ?? process.cwd()));
    let project = flags.game ?? null;
    if (!project) {
      try {
        project = callerProject();
      } catch {
        project = null;
      }
    }
    project = project ?? (repo ? projectName(repo) : null);
    const r = await sendConnectors(config(), repo, project, 'force' in flags);
    if (!('quiet' in flags)) {
      const by = (k: string) => r.items.filter((i) => i.kind === k).length;
      console.log(`${by('skill')} skills, ${by('plugin')} plugins, ${by('mcp')} MCP servers on this PC${project ? ` and in ${project}` : ''}; ${r.sent ? 'sent' : 'nothing changed'}. They're on the Connectors tab.`);
    }
    return;
  }

  if (verb === 'list') {
    const res = await get<ConnectorsResponse>(config(), '/connectors?days=30');
    if ('json' in flags) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    const mine = res.inventories.filter((i) => i.machine === config().machine);
    if (!mine.length) console.log('Nothing from this PC yet: run agentctl connectors scan.');
    for (const inv of mine) {
      console.log(`${inv.project ?? 'Every session on this PC'}:`);
      for (const i of inv.items) console.log(`  ${i.kind.padEnd(6)} ${i.name}${i.plugin && i.kind !== 'plugin' ? ` (${i.plugin})` : ''}${i.enabled === false ? ' [off]' : ''}`);
    }
    return;
  }

  throw new UsageError(CONNECTORS_USAGE);
}

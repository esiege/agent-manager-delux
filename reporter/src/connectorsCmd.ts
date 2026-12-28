// agentctl connectors: the Connectors tab from this PC's side. Each session's start sends what
// Claude Code here has (connectors.ts), when it changed or half a day went by; the uses go with
// the reports by themselves.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  connectorSpecLabel,
  readConnectorSpec,
  skillFile,
  type ConnectorInstallOrder,
  type ConnectorItem,
  type ConnectorSpec,
  type ConnectorsResponse,
  type StartupFile,
} from '@agent-manager-delux/shared';
import { logLine } from './files';
import { findClaude } from './review';
import { listSessions } from './sessions';
import { defaultHome } from './connectors';
import { UsageError, type ParsedArgs } from './args';
import type { Config } from './config';
import { findRepoRoot, projectName } from './git';
import { paths } from './paths';
import { projectStartup, userStartup } from './startup';
import { get, post } from './send';
import { inventoryHash, scanProjectConnectors, scanUserConnectors } from './connectors';

export const CONNECTORS_USAGE =
  'Usage: agentctl connectors [list] [--json] | connectors scan [--repo <folder>] [--game <name>] [--force] | ' +
  'connectors add skill <name> --description "<when to use it>" (--file <SKILL.md or notes> | --body "<instructions>") [--every-pc] | ' +
  'connectors add plugin <name>[@<marketplace>] [--source <owner/repo>] [--game <name> | --every-pc] [--machine <pc>]... | ' +
  'connectors add mcp <name> (--url <https url> [--transport sse] | --command <cmd> [--arg <arg>]...) [--game <name> | --every-pc] [--machine <pc>]...';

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
  const { claudeDir } = defaultHome();
  const parts: { project: string | null; items: ConnectorItem[]; startup: StartupFile[] }[] = [{ project: null, items: scanUserConnectors(), startup: userStartup(claudeDir) }];
  if (repo && project) parts.push({ project, items: scanProjectConnectors(repo), startup: projectStartup(repo, claudeDir) });
  let count = 0;
  for (const part of parts) {
    const key = part.project ?? '';
    const hash = inventoryHash(part.items, part.startup);
    const last = sent[key];
    // A repo with nothing of its own is sent too: the tab asks it for skills of its own.
    if (!force && last && last.hash === hash && now - last.at < RESEND_MS) continue;
    await post(config, '/connectors/inventory', { machine: config.machine, project: part.project, items: part.items, startup: part.startup }, 15_000);
    sent[key] = { hash, at: now };
    count++;
  }
  writeSent(sent);
  return { sent: count, items: parts.flatMap((p) => p.items) };
}

export async function connectorsCommand(args: ParsedArgs, config: () => Config, callerProject: () => string | null, callerName: () => string | undefined = () => undefined) {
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

  if (verb === 'add') {
    const [, kind, name] = positional;
    if (!kind || !name) throw new UsageError(CONNECTORS_USAGE);
    let body = flags.body;
    if (flags.file) body = readFileSync(resolve(flags.file), 'utf8').replace(/^---[\s\S]*?\n---\s*\n/, '');
    const spec = readConnectorSpec({
      kind,
      name,
      description: flags.description,
      body,
      source: flags.source,
      transport: flags.transport ?? (flags.url ? 'http' : flags.command ? 'stdio' : undefined),
      url: flags.url,
      command: flags.command,
      args: args.lists.arg ?? [],
    });
    if (typeof spec === 'string') throw new UsageError(spec);
    const everyPc = 'every-pc' in flags;
    // A skill for this repo is written here, for the session to commit: every PC gets it with the repo.
    if (spec.kind === 'skill' && !everyPc) {
      const repo = findRepoRoot(resolve(flags.repo ?? process.cwd()));
      if (!repo) throw new UsageError('Run it in the repo the skill is for, or pass --every-pc for one every session on every PC has.');
      const file = join(repo, '.claude', 'skills', spec.name, 'SKILL.md');
      const had = existsSync(file);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, skillFile(spec));
      await sendConnectors(config(), repo, projectName(repo), true).catch(() => null);
      console.log(`${had ? 'Updated' : 'Wrote'} .claude/skills/${spec.name}/SKILL.md. Commit it: every session in the repo has /${spec.name} from then on, and the Connectors tab counts its uses.`);
      return;
    }
    let project: string | null = null;
    if (!everyPc) {
      project = flags.game ?? null;
      if (!project) {
        try {
          project = callerProject();
        } catch {
          project = null;
        }
      }
    }
    const machines = args.lists.machine?.length ? args.lists.machine : null;
    let by: string | undefined;
    try {
      by = callerName();
    } catch {
      by = undefined;
    }
    const r = await post<{ install: { id: string } }>(config(), '/connectors/install', { spec, project, machines, ...(by ? { by } : {}) });
    console.log(
      `Asked for ${connectorSpecLabel(spec)} ${project ? `in ${project}` : 'for every session'} on ${machines ? machines.join(', ') : project ? 'the PCs that have it' : 'every PC'}. ` +
        `Each PC adds it at its next heartbeat (with messages on); the Connectors tab shows how it went (install ${r.install.id}).`,
    );
    return;
  }

  throw new UsageError(CONNECTORS_USAGE);
}

// ---- Carrying out installs the heartbeat hands this PC ----

function run(file: string, argv: string[], cwd: string | undefined): Promise<{ ok: boolean; out: string }> {
  return new Promise((done) => {
    execFile(file, argv, { cwd, windowsHide: true, timeout: 180_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = `${stdout ?? ''}${stderr ?? ''}`.trim().slice(-1500);
      done({ ok: !err, out: out || (err ? err.message : '') });
    });
  });
}

/** This PC's folder of a project: the repo its latest session ran in. */
function projectFolder(project: string): string | null {
  const sessions = listSessions()
    .filter((s) => s.project === project)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  for (const s of sessions) {
    const root = findRepoRoot(s.cwd) ?? s.cwd;
    if (existsSync(root)) return root;
  }
  return null;
}

/** Adds one connector on this PC, or says why it couldn't. */
export async function installConnector(order: ConnectorInstallOrder, claude: string | null = findClaude()): Promise<{ status: 'done' | 'failed'; detail: string }> {
  const spec: ConnectorSpec = order.spec;
  const folder = order.project ? projectFolder(order.project) : null;
  if (order.project && !folder) return { status: 'failed', detail: `This PC has no folder of ${order.project}: a session must have run there first.` };
  if (spec.kind === 'skill') {
    // A project's skill goes to its repo by a task; one here is for every session on this PC.
    const file = join(defaultHome().claudeDir, 'skills', spec.name, 'SKILL.md');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, skillFile(spec));
    return { status: 'done', detail: `Wrote ~/.claude/skills/${spec.name}/SKILL.md` };
  }
  if (!claude) return { status: 'failed', detail: "Claude Code wasn't found on this PC" };
  const scope = folder ? 'local' : 'user';
  if (spec.kind === 'plugin') {
    // No -y: a plugin that runs a command of its own must be confirmed by a person on the PC.
    const r = await run(claude, ['plugin', 'install', spec.name, '--scope', scope, ...(spec.source ? ['--marketplace', spec.source] : [])], folder ?? undefined);
    return { status: r.ok ? 'done' : 'failed', detail: r.out || (r.ok ? 'Installed' : 'Failed') };
  }
  const json = spec.transport === 'stdio' ? { type: 'stdio', command: spec.command, args: spec.args ?? [] } : { type: spec.transport, url: spec.url };
  const r = await run(claude, ['mcp', 'add-json', spec.name, JSON.stringify(json), '--scope', scope], folder ?? undefined);
  return { status: r.ok ? 'done' : 'failed', detail: r.out || (r.ok ? 'Added' : 'Failed') };
}

/** The heartbeat's installs: each is added (only with messages on), acked, and the inventory sent again. */
export async function installConnectors(config: Config, orders: ConnectorInstallOrder[]): Promise<void> {
  let changed = false;
  for (const order of orders) {
    let result: { status: 'done' | 'failed'; detail: string };
    if (!config.messages) {
      result = { status: 'failed', detail: 'This PC adds connectors only with messages on: agentctl install --allow-messages' };
    } else {
      try {
        result = await installConnector(order);
      } catch (e) {
        result = { status: 'failed', detail: (e as Error).message };
      }
    }
    logLine(`connectors: ${connectorSpecLabel(order.spec)}: ${result.status}: ${result.detail.split('\n')[0]}`);
    if (result.status === 'done') changed = true;
    await post(config, '/connectors/install-ack', { id: order.id, machine: config.machine, ...result }).catch((e: Error) => logLine(`connectors: ack failed: ${e.message}`));
  }
  if (changed) {
    const folders = [...new Set(orders.map((o) => (o.project ? projectFolder(o.project) : null)).filter((f): f is string => f !== null))];
    await sendConnectors(config, folders[0] ?? null, folders[0] ? projectName(folders[0]) : null, true).catch(() => null);
  }
}

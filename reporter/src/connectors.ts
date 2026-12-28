// The Connectors tab (shared/src/connectors.ts), this PC's side:
// - countConnectorUses: the skills and MCP servers a transcript's lines used, sent with the report.
// - scanConnectors: what Claude Code on this PC has (skills, plugins, MCP servers), for all its
//   sessions or one repo. Claude Code's files change between versions, so every read is best
//   effort: what can't be read is left out, never an error. Names, descriptions, kinds and a
//   skill's own text are taken: never a server's command, URL, headers or environment.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { CONNECTOR_LIMITS, mcpServerOf, type ConnectorItem, type ConnectorScope, type ConnectorUseInput, type RequestWork } from '@agent-manager-delux/shared';

// ---- Uses, from transcript lines ----

type Block = { type?: string; id?: string; name?: string; input?: { skill?: unknown } };
type Line = { type?: string; isSidechain?: boolean; isMeta?: boolean; message?: { content?: unknown } };

const COMMAND_NAME = /<command-name>\/?([^<\s]{1,160})<\/command-name>/g;
/** Claude Code's own commands, not skills: left out of the counts. */
const BUILT_IN_COMMANDS = new Set([
  'clear', 'compact', 'config', 'context', 'cost', 'doctor', 'exit', 'export', 'help', 'hooks', 'ide', 'login', 'logout', 'mcp', 'memory',
  'model', 'permissions', 'plugin', 'plugins', 'resume', 'rewind', 'status', 'statusline', 'terminal-setup', 'usage', 'vim', 'agents',
  'add-dir', 'autocompact', 'bashes', 'bug', 'feedback', 'fast', 'effort', 'output-style', 'privacy-settings', 'release-notes', 'tasks', 'theme', 'upgrade',
]);

/**
 * The Skill calls, slash commands and MCP tool calls in transcript lines. A session's transcript
 * holds its sub-agents' lines too (isSidechain): those count from the sub-agents' own (`subagent`).
 */
export function countConnectorUses(lines: string[], subagent = false): ConnectorUseInput[] {
  const counts = new Map<string, ConnectorUseInput>();
  const seen = new Set<string>();
  const add = (kind: 'skill' | 'mcp', name: string) => {
    const key = `${kind}:${name}`;
    const c = counts.get(key);
    if (c) c.calls++;
    else counts.set(key, { kind, name, calls: 1 });
  };
  for (const raw of lines) {
    if (!raw) continue;
    const toolUse = raw.includes('"tool_use"') && raw.includes('"assistant"');
    const command = raw.includes('<command-name>') && raw.includes('"user"');
    if (!toolUse && !command) continue;
    let line: Line;
    try {
      line = JSON.parse(raw) as Line;
    } catch {
      continue;
    }
    if (line.isSidechain && !subagent) continue;
    const content = line.message?.content;
    if (line.type === 'assistant' && Array.isArray(content)) {
      for (const b of content as Block[]) {
        if (b?.type !== 'tool_use' || typeof b.name !== 'string') continue;
        // Claude Code writes a line per block, and can write one again: each call counts once.
        if (b.id) {
          if (seen.has(b.id)) continue;
          seen.add(b.id);
        }
        const server = mcpServerOf(b.name);
        if (server) add('mcp', server);
        else if (b.name === 'Skill' && typeof b.input?.skill === 'string' && b.input.skill.trim()) add('skill', b.input.skill.trim().replace(/^\//, ''));
      }
    } else if (line.type === 'user' && command) {
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => (c as { text?: unknown })?.text).filter((t) => typeof t === 'string').join('\n') : '';
      for (const m of text.matchAll(COMMAND_NAME)) {
        const name = m[1]!;
        if (!BUILT_IN_COMMANDS.has(name)) add('skill', name);
      }
    }
  }
  return [...counts.values()];
}

/**
 * The steps (replies from the model), tool calls and failed tool calls in transcript lines, for
 * the effectiveness numbers. Like the uses, a session's own lines only unless `subagent`.
 */
export function countWork(lines: string[], subagent = false): RequestWork {
  const messages = new Set<string>();
  const tools = new Set<string>();
  let unnamed = 0;
  let toolErrors = 0;
  for (const raw of lines) {
    if (!raw) continue;
    const assistant = raw.includes('"assistant"');
    const error = raw.includes('"is_error":true') && raw.includes('"tool_result"');
    if (!assistant && !error) continue;
    let line: Line & { message?: { id?: string; content?: unknown } };
    try {
      line = JSON.parse(raw);
    } catch {
      continue;
    }
    if (line.isSidechain && !subagent) continue;
    const content = line.message?.content;
    if (line.type === 'assistant') {
      messages.add(line.message?.id ?? `unnamed-${unnamed++}`);
      if (Array.isArray(content)) for (const b of content as Block[]) if (b?.type === 'tool_use') tools.add(b.id ?? `unnamed-${unnamed++}`);
    } else if (line.type === 'user' && Array.isArray(content)) {
      for (const b of content as { type?: string; is_error?: unknown }[]) if (b?.type === 'tool_result' && b.is_error === true) toolErrors++;
    }
  }
  return { steps: messages.size, toolCalls: tools.size, toolErrors };
}

// ---- What this PC has ----

const MAX_DEPTH = 6;
/** The plugin Claude Code files claude.ai's synced skills under. */
const SYNCED_SKILLS_PLUGIN = 'anthropic-skills';
const MAX_FILE = 256 * 1024;

function readJson(file: string): Record<string, unknown> | null {
  try {
    if (statSync(file).size > 64 * 1024 * 1024) return null;
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function dirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

function files(dir: string, ext: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(ext))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** A Markdown file's front matter fields (name, description), as plain one-line text. */
export function frontMatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const out: Record<string, string> = {};
  let key: string | null = null;
  for (const raw of m[1]!.split(/\r?\n/)) {
    const field = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(raw);
    if (field) {
      key = field[1]!;
      const value = field[2]!.trim();
      out[key] = value === '|' || value === '>' || value === '|-' || value === '>-' ? '' : value.replace(/^["']|["']$/g, '');
    } else if (key && /^\s+\S/.test(raw)) {
      out[key] = `${out[key] ? `${out[key]} ` : ''}${raw.trim()}`;
    }
  }
  return out;
}

function item(partial: Partial<ConnectorItem> & Pick<ConnectorItem, 'kind' | 'name' | 'scope'>): ConnectorItem {
  return { description: null, version: null, plugin: null, transport: null, enabled: null, uses: null, lastUsedAt: null, addedAt: null, source: null, files: null, ...partial };
}

/** A file's text, if it's small enough to be a skill's; else null. */
function readText(file: string): string | null {
  try {
    if (statSync(file).size > MAX_FILE) return null;
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** When a file was made on this PC (its birth time, else its last change). */
function madeAt(file: string): string | null {
  try {
    const st = statSync(file);
    const ms = st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs;
    return ms > 0 ? new Date(ms).toISOString() : null;
  } catch {
    return null;
  }
}

/** The files in a skill's folder besides SKILL.md, by path, a few levels down. */
function skillFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 3 || out.length >= CONNECTOR_LIMITS.files) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === '__pycache__') continue;
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile() && !(depth === 0 && e.name === 'SKILL.md')) out.push(relative(dir, full).replace(/\\/g, '/'));
      if (out.length >= CONNECTOR_LIMITS.files) return;
    }
  };
  walk(dir, 0);
  return out.sort();
}

/** When git first had a path of a repo (its first commit that added it), or null outside git or uncommitted. */
export type AddedAt = (file: string) => string | null;

export function gitAddedAt(repo: string): AddedAt {
  return (file) => {
    try {
      const out = execFileSync('git', ['log', '--diff-filter=A', '--format=%cI', '--', relative(repo, file)], { cwd: repo, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      const dates = out.trim().split(/\r?\n/).filter(Boolean);
      const first = dates[dates.length - 1];
      return first ? new Date(first).toISOString() : null;
    } catch {
      return null;
    }
  };
}

/** The skills in a folder of skill folders (each with a SKILL.md), and a folder of command files. */
function skillsIn(skillsDir: string, commandsDir: string | null, scope: ConnectorScope, plugin: string | null, addedAt: AddedAt = madeAt): ConnectorItem[] {
  const out: ConnectorItem[] = [];
  const named = (n: string) => (plugin ? `${plugin}:${n}` : n);
  for (const d of dirs(skillsDir)) {
    const file = join(skillsDir, d, 'SKILL.md');
    if (!existsSync(file)) continue;
    const text = readText(file);
    const fm = text ? frontMatter(text) : {};
    const files = skillFiles(join(skillsDir, d));
    out.push(item({ kind: 'skill', name: named(fm.name || d), scope, plugin, description: fm.description || null, source: text, files: files.length ? files : null, addedAt: addedAt(file) ?? madeAt(file) }));
  }
  if (commandsDir) {
    for (const f of files(commandsDir, '.md')) {
      const file = join(commandsDir, f);
      const text = readText(file);
      const fm = text ? frontMatter(text) : {};
      out.push(item({ kind: 'skill', name: named(f.slice(0, -3)), scope, plugin, description: fm.description || null, source: text, addedAt: addedAt(file) ?? madeAt(file) }));
    }
  }
  return out;
}

/** MCP servers from an mcpServers object: names and transports only. */
function serversIn(servers: unknown, scope: ConnectorScope, plugin: string | null): ConnectorItem[] {
  const o = obj(servers);
  if (!o) return [];
  return Object.entries(o).map(([name, cfg]) => {
    const c = obj(cfg) ?? {};
    const transport = str(c.type) ?? (c.url ? 'http' : 'stdio');
    return item({ kind: 'mcp', name: plugin ? `plugin:${plugin}:${name}` : name, scope, plugin, transport, enabled: c.disabled === true ? false : null });
  });
}

/** Plugin folders (each holding .claude-plugin/plugin.json) under a folder, down to MAX_DEPTH. */
function findPlugins(root: string, depth = 0, out: string[] = []): string[] {
  if (depth > MAX_DEPTH || out.length > 200) return out;
  if (existsSync(join(root, '.claude-plugin', 'plugin.json'))) {
    out.push(root);
    return out;
  }
  for (const d of dirs(root)) {
    // A marketplace lists plugins one can install, not ones this PC has.
    if (depth === 0 && (d === 'marketplaces' || d === 'repos')) continue;
    if (d === 'node_modules') continue;
    findPlugins(join(root, d), depth + 1, out);
  }
  return out;
}

/** A plugin, with the skills and MCP servers it brings. */
function pluginItems(dir: string, scope: ConnectorScope, enabled: Map<string, boolean>): ConnectorItem[] {
  const manifest = readJson(join(dir, '.claude-plugin', 'plugin.json')) ?? {};
  const name = str(manifest.name) ?? basename(dir);
  const on = [...enabled.entries()].find(([k]) => k === name || k.startsWith(`${name}@`))?.[1] ?? null;
  const out: ConnectorItem[] = [item({ kind: 'plugin', name, scope, description: str(manifest.description), version: str(manifest.version), enabled: on })];
  out.push(...skillsIn(join(dir, 'skills'), join(dir, 'commands'), 'plugin', name));
  const mcp = readJson(join(dir, '.mcp.json'));
  out.push(...serversIn(obj(mcp?.mcpServers) ?? mcp, 'plugin', name));
  out.push(...serversIn(manifest.mcpServers, 'plugin', name));
  return out.map((i) => (i.kind !== 'plugin' && on === false ? { ...i, enabled: false } : i));
}

function enabledPlugins(settings: Record<string, unknown> | null): Map<string, boolean> {
  const map = new Map<string, boolean>();
  const o = obj(settings?.enabledPlugins);
  if (o) for (const [k, v] of Object.entries(o)) if (typeof v === 'boolean') map.set(k, v);
  return map;
}

const iso = (ms: unknown) => (typeof ms === 'number' && ms > 0 ? new Date(ms).toISOString() : null);

/** One entry per kind and name: the first wins, with Claude Code's counts added. */
function dedupe(items: ConnectorItem[]): ConnectorItem[] {
  const by = new Map<string, ConnectorItem>();
  for (const i of items) {
    const k = `${i.kind}:${i.name.toLowerCase()}`;
    const had = by.get(k);
    if (!had) by.set(k, i);
    else by.set(k, { ...had, uses: had.uses ?? i.uses, lastUsedAt: had.lastUsedAt ?? i.lastUsedAt, description: had.description ?? i.description, source: had.source ?? i.source });
  }
  return capSources([...by.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)));
}

/** The order skills' text goes in when there's too much of it: the repo's and the PC's own first. */
const SOURCE_FIRST: ConnectorScope[] = ['project', 'local', 'user', 'synced', 'plugin', 'builtin', 'claude.ai'];

/** Each skill's text cut to its limit, and the inventory's to its total: what doesn't fit goes without. */
function capSources(items: ConnectorItem[]): ConnectorItem[] {
  let room = CONNECTOR_LIMITS.sourceTotal;
  const keep = new Set<ConnectorItem>();
  for (const i of [...items].filter((x) => x.source).sort((a, b) => SOURCE_FIRST.indexOf(a.scope) - SOURCE_FIRST.indexOf(b.scope))) {
    const len = Math.min(i.source!.length, CONNECTOR_LIMITS.source);
    if (len > room) continue;
    room -= len;
    keep.add(i);
  }
  return items.map((i) => (i.source ? (keep.has(i) ? { ...i, source: i.source.slice(0, CONNECTOR_LIMITS.source) } : { ...i, source: null }) : i));
}

export interface ScanHome {
  /** ~/.claude */
  claudeDir: string;
  /** ~/.claude.json */
  claudeJson: string;
}

export function defaultHome(): ScanHome {
  const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  return { claudeDir: dir, claudeJson: process.env.CLAUDE_CONFIG_DIR ? join(dir, '.claude.json') : join(homedir(), '.claude.json') };
}

/** What every session on this PC has: its own skills, its plugins and theirs, its MCP servers, claude.ai's connectors. */
export function scanUserConnectors(home: ScanHome = defaultHome()): ConnectorItem[] {
  const items: ConnectorItem[] = [];
  const settings = readJson(join(home.claudeDir, 'settings.json'));
  const enabled = enabledPlugins(settings);
  const cc = readJson(home.claudeJson) ?? {};

  items.push(...skillsIn(join(home.claudeDir, 'skills'), join(home.claudeDir, 'commands'), 'user', null));
  // claude.ai's skills, synced into a folder per bucket: sessions call them "anthropic-skills:<name>".
  for (const bucket of dirs(join(home.claudeDir, 'skills', 'synced'))) items.push(...skillsIn(join(home.claudeDir, 'skills', 'synced', bucket), null, 'synced', SYNCED_SKILLS_PLUGIN));

  const pluginsRoot = join(home.claudeDir, 'plugins');
  for (const dir of findPlugins(pluginsRoot)) {
    const scope: ConnectorScope = dir.includes(`${join(pluginsRoot, 'synced')}`) ? 'synced' : 'user';
    items.push(...pluginItems(dir, scope, enabled));
  }
  // Plugins Claude Code lists as installed whose folders the walk didn't find, and its built-in ones.
  const installed = obj(readJson(join(pluginsRoot, 'installed_plugins.json'))?.plugins);
  for (const id of Object.keys(installed ?? {})) {
    const name = id.split('@')[0]!;
    items.push(item({ kind: 'plugin', name, scope: 'user', enabled: enabled.get(id) ?? null }));
  }

  items.push(...serversIn(cc.mcpServers, 'user', null));
  const claudeAi = Array.isArray(cc.claudeAiMcpEverConnected) ? cc.claudeAiMcpEverConnected : [];
  for (const n of claudeAi) if (typeof n === 'string' && n.trim()) items.push(item({ kind: 'mcp', name: n.trim(), scope: 'claude.ai', transport: 'http' }));

  // Claude Code's own counts: skills by name, plugins by "name@source".
  const skillUsage = obj(cc.skillUsage) ?? {};
  const pluginUsage = obj(cc.pluginUsage) ?? {};
  const withCounts = items.map((i) => {
    if (i.kind === 'skill') {
      const u = obj(skillUsage[i.name]);
      return u ? { ...i, uses: typeof u.usageCount === 'number' ? u.usageCount : null, lastUsedAt: iso(u.lastUsedAt) } : i;
    }
    if (i.kind === 'plugin') {
      const entries = Object.entries(pluginUsage).filter(([k]) => k.split('@')[0] === i.name);
      if (!entries.length) return i;
      const uses = entries.reduce((n, [, v]) => n + (typeof obj(v)?.usageCount === 'number' ? (obj(v)!.usageCount as number) : 0), 0);
      const last = Math.max(...entries.map(([, v]) => (typeof obj(v)?.lastUsedAt === 'number' ? (obj(v)!.lastUsedAt as number) : 0)));
      return { ...i, uses, lastUsedAt: iso(last) };
    }
    return i;
  });
  // Skills Claude Code counted that no folder holds: Claude Code's own (/loop, /init) and the app's.
  const known = new Set(withCounts.filter((i) => i.kind === 'skill').map((i) => i.name));
  for (const [name, v] of Object.entries(skillUsage)) {
    if (known.has(name)) continue;
    const u = obj(v);
    withCounts.push(item({ kind: 'skill', name, scope: 'builtin', plugin: name.includes(':') ? name.split(':')[0]! : null, uses: typeof u?.usageCount === 'number' ? u.usageCount : null, lastUsedAt: iso(u?.lastUsedAt) }));
  }
  const knownPlugins = new Set(withCounts.filter((i) => i.kind === 'plugin').map((i) => i.name));
  for (const [id, v] of Object.entries(pluginUsage)) {
    const [name, source] = id.split('@') as [string, string | undefined];
    if (knownPlugins.has(name) || !/^[\w.-]+$/.test(name)) continue;
    knownPlugins.add(name);
    const u = obj(v);
    withCounts.push(item({ kind: 'plugin', name, scope: source === 'builtin' ? 'builtin' : 'user', uses: typeof u?.usageCount === 'number' ? u.usageCount : null, lastUsedAt: iso(u?.lastUsedAt) }));
  }
  return dedupe(withCounts);
}

const samePath = (a: string, b: string) => a.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === b.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** What a repo adds for its sessions: its .claude skills and commands, its .mcp.json, this PC's servers for it. */
export function scanProjectConnectors(repo: string, home: ScanHome = defaultHome(), addedAt: AddedAt = gitAddedAt(repo)): ConnectorItem[] {
  const items: ConnectorItem[] = [];
  items.push(...skillsIn(join(repo, '.claude', 'skills'), join(repo, '.claude', 'commands'), 'project', null, addedAt));
  const mcp = readJson(join(repo, '.mcp.json'));
  items.push(...serversIn(mcp?.mcpServers, 'project', null));
  const cc = readJson(home.claudeJson);
  const projects = obj(cc?.projects) ?? {};
  for (const [path, p] of Object.entries(projects)) if (samePath(path, repo)) items.push(...serversIn(obj(p)?.mcpServers, 'local', null));
  return dedupe(items);
}

/** What an inventory's contents hash to, so an unchanged one isn't sent again. */
export function inventoryHash(items: ConnectorItem[], startup: import('@agent-manager-delux/shared').StartupFile[] = []): string {
  // Claude Code's counts change all day: they don't make an inventory new by themselves.
  const stable = items.map(({ uses: _u, lastUsedAt: _l, ...rest }) => rest);
  return createHash('sha256').update(JSON.stringify(startup.length ? [stable, startup] : stable)).digest('hex').slice(0, 16);
}

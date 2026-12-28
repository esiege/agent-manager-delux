// The Connectors tab: the skills, plugins and MCP servers the PCs' Claude Code sessions have, and
// how much the sessions use them. agentctl scans each PC's Claude Code setup (its own skills, the
// plugins and what they bring, the MCP servers it knows) and counts the uses it reads in the
// transcripts: a Skill call or a slash command, an mcp__<server>__<tool> call. Names, descriptions
// and kinds go up, and a skill's own text (its SKILL.md, secrets masked) so the tab can show it:
// never a server's command line, URL or environment.

import { maskSecrets } from './mask';
import type { ProjectStarts, StartupFile } from './startup';

export const CONNECTOR_KINDS = ['skill', 'plugin', 'mcp'] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];

/**
 * Where a PC has it: `user` (its own ~/.claude), `project` (the repo's .claude or .mcp.json),
 * `local` (this PC's settings for the repo), `plugin` (a plugin brought it), `synced` (the
 * organization's), `builtin` (Claude Code's own), `claude.ai` (a claude.ai connector).
 */
export const CONNECTOR_SCOPES = ['user', 'project', 'local', 'plugin', 'synced', 'builtin', 'claude.ai'] as const;
export type ConnectorScope = (typeof CONNECTOR_SCOPES)[number];

export interface ConnectorItem {
  kind: ConnectorKind;
  /** As sessions name it: a skill "plugin:skill" or "skill", an MCP server's name, a plugin's name. */
  name: string;
  scope: ConnectorScope;
  description: string | null;
  version: string | null;
  /** The plugin it came with. */
  plugin: string | null;
  /** An MCP server's transport: stdio, http, sse. */
  transport: string | null;
  /** Off in the settings; null when the settings don't say. */
  enabled: boolean | null;
  /** What Claude Code itself counted on this PC (~/.claude.json), all time. */
  uses: number | null;
  lastUsedAt: string | null;
  /** When it was added: a repo's skill, when git first had it; others, when its file was made. */
  addedAt?: string | null;
  /** A skill's own text (its SKILL.md, or the command's file), cut at CONNECTOR_LIMITS.source. */
  source?: string | null;
  /** The other files in a skill's folder, by path. */
  files?: string[] | null;
  /** In GET /connectors, which leaves `source` out: whether GET /connectors/source has it. */
  hasSource?: boolean;
}

/** GET /api/v1/connectors/source?key=&project=: a skill's text, as each PC that has it has it. */
export interface ConnectorSource {
  machine: string;
  project: string | null;
  scope: ConnectorScope;
  name: string;
  source: string;
  files: string[] | null;
  addedAt: string | null;
}

/** POST /api/v1/connectors/inventory: what one PC has, for all its sessions (project null) or a repo's. */
export interface ConnectorInventoryInput {
  machine: string;
  project: string | null;
  items: ConnectorItem[];
  /** The files its sessions load at their start, sizes only (startup.ts). */
  startup?: StartupFile[];
}

export interface ConnectorInventory extends ConnectorInventoryInput {
  id: string;
  scannedAt: string;
}

/** Uses one report counted: Skill calls and slash commands, MCP tool calls. */
export interface ConnectorUseInput {
  kind: 'skill' | 'mcp';
  /** The skill's name, or the server's as its tools carry it (mcp__<server>__...). */
  name: string;
  calls: number;
}

/** What the finished requests on a day came to: for a connector, those that used it; for REQUESTS_KEY, all of the project's. */
export interface RequestStats {
  /** Requests that finished. */
  requests?: number;
  /** Their tokens (input, output and cache writes: cache reads left out). */
  tokens?: number;
  /** Their time, start to end. */
  seconds?: number;
  /** Those that ended in a commit. */
  committed?: number;
  /** The test runs in them, and how many failed. */
  testRuns?: number;
  testsFailed?: number;
  /** Their steps (replies from the model), tool calls, and the tool calls that came back with an error. */
  steps?: number;
  toolCalls?: number;
  toolErrors?: number;
  /** Those the person's next prompt pushed back on ("no, ...", "that broke ..."): isCorrection. */
  corrected?: number;
  /** Requests the person cut off (Esc, or a new prompt) before they finished: not in `requests`. */
  interrupted?: number;
}

/** What a request did, read from its transcript: sent with the report that ends it. */
export interface RequestWork {
  steps: number;
  toolCalls: number;
  toolErrors: number;
}

const CORRECTION =
  /^\s*(?:no\b|nope\b|nah\b|wrong\b|incorrect\b|undo\b|revert\b|stop\b|wait\b|actually\b|hmm+\b|ugh\b)|\b(?:that(?:'s| is) (?:not|wrong)|not what i|didn'?t (?:work|fix|help)|doesn'?t (?:work|look right)|isn'?t (?:working|right|fixed)|still (?:broken|failing|wrong|not|doesn'?t|isn'?t|the same|happening|there)|you broke|(?:it|that|this) broke|broke (?:it|the)|why did you|i (?:said|asked|told you)|try again|that'?s worse|go back|put it back|you (?:missed|forgot|ignored))/i;

/** The person's prompt pushes back on the request before it: a correction, not a new ask. */
export function isCorrection(prompt: string | null | undefined): boolean {
  if (!prompt) return false;
  return CORRECTION.test(prompt.slice(0, 400));
}

/** The key of a project's day of all requests, the baseline a connector's requests are set against. */
export const REQUESTS_KEY = 'all:requests';

/** A connector's uses on one day, in one project, on one PC (or, under REQUESTS_KEY, all its requests). */
export interface ConnectorUseDay extends RequestStats {
  id: string;
  /** YYYY-MM-DD, UTC. */
  day: string;
  kind: 'skill' | 'mcp' | 'all';
  name: string;
  /** connectorKey(kind, name): what an inventory item matches on. */
  key: string;
  project: string | null;
  machine: string;
  calls: number;
  /** The sessions that used it (agent ids), up to CONNECTOR_LIMITS.sessions. */
  sessions: string[];
  agents: string[];
  loops: string[];
  lastAt: string;
}

export const CONNECTOR_REVIEW_STATUSES = ['keep', 'review', 'retire'] as const;
export type ConnectorReviewStatus = (typeof CONNECTOR_REVIEW_STATUSES)[number];

/** The owner's verdict on a connector, under its key. */
export interface ConnectorNote {
  id: string;
  status: ConnectorReviewStatus | null;
  note: string;
  updatedAt: string;
}

export interface ConnectorsResponse {
  now: string;
  inventories: ConnectorInventory[];
  usage: ConnectorUseDay[];
  notes: ConnectorNote[];
  /** Installs of the last CONNECTOR_INSTALL_DAYS days, newest first. */
  installs: ConnectorInstall[];
  /** What sessions and sub-agents of the last week started with, by project. */
  starts?: ProjectStarts[];
  /** The instructions of loops that ran in the last week: read at each run. */
  loopInstructions?: { project: string; loop: string; chars: number }[];
}

export const CONNECTOR_LIMITS = {
  items: 600,
  name: 160,
  description: 400,
  version: 40,
  usesPerReport: 60,
  sessions: 50,
  note: 2000,
  /** A skill's own text. */
  source: 24_000,
  /** All the skills' text in one inventory. */
  sourceTotal: 600_000,
  files: 40,
} as const;

/** How long a day's uses are kept. */
export const CONNECTOR_USE_RETENTION_DAYS = 180;

/** Names as MCP tools carry them: "claude.ai Gmail" and "mcp__claude_ai_Gmail__" match. */
export function normalizeConnectorName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9:]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** What inventories and uses match on. An MCP server's colons ("plugin:eng:slack") become underscores, as in its tools. */
export function connectorKey(kind: ConnectorKind, name: string): string {
  const norm = normalizeConnectorName(name);
  return `${kind}:${kind === 'mcp' ? norm.replace(/:/g, '_') : norm}`;
}

/** The server in an MCP tool's name (mcp__<server>__<tool>), or null for another tool. */
export function mcpServerOf(tool: string): string | null {
  if (!tool.startsWith('mcp__')) return null;
  const server = tool.slice(5).split('__')[0];
  return server ? server : null;
}

const cut = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Reads an inventory's items, dropping what doesn't fit. */
export function readConnectorItems(raw: unknown, warnings: string[]): ConnectorItem[] {
  if (!Array.isArray(raw)) {
    warnings.push('items must be an array');
    return [];
  }
  const items: ConnectorItem[] = [];
  let sourceTotal = 0;
  for (const entry of raw.slice(0, CONNECTOR_LIMITS.items)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    const kind = (CONNECTOR_KINDS as readonly unknown[]).includes(e.kind) ? (e.kind as ConnectorKind) : null;
    const scope = (CONNECTOR_SCOPES as readonly unknown[]).includes(e.scope) ? (e.scope as ConnectorScope) : null;
    const name = cut(e.name, CONNECTOR_LIMITS.name);
    if (!kind || !scope || !name) continue;
    const uses = typeof e.uses === 'number' && Number.isFinite(e.uses) && e.uses >= 0 ? Math.round(e.uses) : null;
    const date = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
    const last = date(e.lastUsedAt);
    const room = CONNECTOR_LIMITS.sourceTotal - sourceTotal;
    const source = kind === 'skill' && typeof e.source === 'string' && e.source.trim() && room > 0 ? maskSecrets(e.source.slice(0, Math.min(CONNECTOR_LIMITS.source, room))) : null;
    sourceTotal += source?.length ?? 0;
    const files = Array.isArray(e.files) ? e.files.filter((f): f is string => typeof f === 'string' && f.trim() !== '').map((f) => f.slice(0, 200)).slice(0, CONNECTOR_LIMITS.files) : null;
    items.push({
      kind,
      name,
      scope,
      description: cut(e.description, CONNECTOR_LIMITS.description),
      version: cut(e.version, CONNECTOR_LIMITS.version),
      plugin: cut(e.plugin, CONNECTOR_LIMITS.name),
      transport: cut(e.transport, 20),
      enabled: typeof e.enabled === 'boolean' ? e.enabled : null,
      uses,
      lastUsedAt: last,
      addedAt: date(e.addedAt),
      source,
      files: files?.length ? files : null,
    });
  }
  if (raw.length > CONNECTOR_LIMITS.items) warnings.push(`Only the first ${CONNECTOR_LIMITS.items} items were kept`);
  return items;
}

/** Reads a report's uses. */
export function readConnectorUses(raw: unknown, warnings: string[]): ConnectorUseInput[] {
  if (!Array.isArray(raw)) {
    warnings.push('connectors must be an array of uses; it was ignored');
    return [];
  }
  const uses: ConnectorUseInput[] = [];
  for (const entry of raw.slice(0, CONNECTOR_LIMITS.usesPerReport)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    const kind = e.kind === 'skill' || e.kind === 'mcp' ? e.kind : null;
    const name = cut(e.name, CONNECTOR_LIMITS.name);
    const calls = typeof e.calls === 'number' && Number.isFinite(e.calls) && e.calls > 0 ? Math.min(10_000, Math.round(e.calls)) : 0;
    if (kind && name && calls) uses.push({ kind, name, calls });
  }
  return uses;
}

// ---- Adding them: installs the owner, the chat or an agent asks for ----

export const MCP_TRANSPORTS = ['http', 'sse', 'stdio'] as const;
export type McpTransport = (typeof MCP_TRANSPORTS)[number];

/** What to add. No secrets: a server that needs a key gets it on the PC, or signs in with OAuth. */
export interface ConnectorSpec {
  kind: ConnectorKind;
  /** A skill's name (lowercase, dashes), a plugin's ("name" or "name@marketplace"), a server's. */
  name: string;
  /** A skill: when a session should use it (its front matter's description). */
  description?: string;
  /** A skill: what it says, in Markdown. */
  body?: string;
  /** A plugin: its marketplace (owner/repo, a git or https URL); none for one already added. */
  source?: string;
  /** An MCP server. */
  transport?: McpTransport;
  url?: string;
  command?: string;
  args?: string[];
}

export interface ConnectorInstallResult {
  status: 'done' | 'failed';
  detail: string | null;
  at: string;
}

export interface ConnectorInstall {
  id: string;
  spec: ConnectorSpec;
  /** Into this project (a skill: committed to its repo by a task; others: each of its PCs' folders); null: for every session on the PCs. */
  project: string | null;
  /** The PCs it goes to; null: every PC (that has the project, for a project's). */
  machines: string[] | null;
  /** A project's skill goes to the repo as a task: its key. */
  task: string | null;
  by: string;
  createdAt: string;
  cancelledAt: string | null;
  /** What each PC did. */
  results: Record<string, ConnectorInstallResult>;
}

/** POST /api/v1/connectors/install */
export interface ConnectorInstallInput {
  spec: ConnectorSpec;
  project: string | null;
  machines: string[] | null;
}

/** In the heartbeat's answer: an install for this PC to carry out (with messages on). */
export interface ConnectorInstallOrder {
  id: string;
  spec: ConnectorSpec;
  project: string | null;
}

/** POST /api/v1/connectors/install-ack, with a machine key. */
export interface ConnectorInstallAck {
  id: string;
  machine: string;
  status: 'done' | 'failed';
  detail?: string | null;
}

/** Installs are offered to PCs for this long; then they're history. */
export const CONNECTOR_INSTALL_DAYS = 14;

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SERVER_NAME = /^[A-Za-z0-9][\w.-]{0,63}$/;
const PLUGIN_NAME = /^[A-Za-z0-9][\w.-]{0,80}(@[A-Za-z0-9][\w.-]{0,80})?$/;
const SOURCE = /^(https?:\/\/[^\s]{3,300}|git@[^\s]{3,300}|[\w.-]{1,80}\/[\w.-]{1,100})$/;

/** A skill's name from free text: "Run the tests" becomes "run-the-tests". */
export function skillSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/** Reads what to add, or says what's wrong with it in a line. */
export function readConnectorSpec(raw: unknown): ConnectorSpec | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'spec must be an object: {kind, name, ...}';
  const r = raw as Record<string, unknown>;
  const kind = (CONNECTOR_KINDS as readonly unknown[]).includes(r.kind) ? (r.kind as ConnectorKind) : null;
  if (!kind) return `kind must be one of ${CONNECTOR_KINDS.join(', ')}`;
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  const s = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  if (kind === 'skill') {
    const slug = SKILL_NAME.test(name) ? name : skillSlug(name);
    if (!slug) return "A skill needs a name: lowercase letters, digits and dashes, like run-tests";
    const description = s(r.description, 1024);
    const body = s(r.body, 40_000);
    if (!description) return 'A skill needs a description: it tells sessions when to use it';
    if (!body) return 'A skill needs its instructions (body)';
    return { kind, name: slug, description: description.replace(/\s+/g, ' '), body };
  }
  if (kind === 'plugin') {
    if (!PLUGIN_NAME.test(name)) return 'A plugin is named like code-review or code-review@claude-plugins-official';
    const source = s(r.source, 300);
    if (source && !SOURCE.test(source)) return 'source must be a marketplace: owner/repo, or a git or https URL';
    return { kind, name, ...(source ? { source } : {}) };
  }
  if (!SERVER_NAME.test(name)) return 'An MCP server is named with letters, digits, dots, dashes and underscores';
  const transport = (MCP_TRANSPORTS as readonly unknown[]).includes(r.transport) ? (r.transport as McpTransport) : r.url ? 'http' : 'stdio';
  if (transport === 'stdio') {
    const command = s(r.command, 300);
    if (!command) return 'A stdio server needs its command, like npx';
    const args = Array.isArray(r.args) ? r.args.filter((a): a is string => typeof a === 'string').map((a) => a.slice(0, 300)).slice(0, 30) : [];
    return { kind, name, transport, command, args };
  }
  const url = s(r.url, 500);
  if (!url || !/^https?:\/\//.test(url)) return 'An http or sse server needs its https URL';
  return { kind, name, transport, url };
}

/** A skill's SKILL.md. */
export function skillFile(spec: ConnectorSpec): string {
  return `---\nname: ${spec.name}\ndescription: ${(spec.description ?? '').replace(/\n/g, ' ')}\n---\n\n${(spec.body ?? '').trim()}\n`;
}

/** What an install adds, in a few words, for lists and tasks. */
export function connectorSpecLabel(spec: ConnectorSpec): string {
  if (spec.kind === 'skill') return `the /${spec.name} skill`;
  if (spec.kind === 'plugin') return `the ${spec.name} plugin${spec.source ? ` from ${spec.source}` : ''}`;
  return `the ${spec.name} MCP server (${spec.transport === 'stdio' ? `${spec.command} ${(spec.args ?? []).join(' ')}`.trim() : spec.url})`;
}

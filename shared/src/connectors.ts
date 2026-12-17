// The Connectors tab: the skills, plugins and MCP servers the PCs' Claude Code sessions have, and
// how much the sessions use them. agentctl scans each PC's Claude Code setup (its own skills, the
// plugins and what they bring, the MCP servers it knows) and counts the uses it reads in the
// transcripts: a Skill call or a slash command, an mcp__<server>__<tool> call. Only names,
// descriptions and kinds go up: never a server's command line, URL or environment.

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
}

/** POST /api/v1/connectors/inventory: what one PC has, for all its sessions (project null) or a repo's. */
export interface ConnectorInventoryInput {
  machine: string;
  project: string | null;
  items: ConnectorItem[];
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

/** A connector's uses on one day, in one project, on one PC. */
export interface ConnectorUseDay {
  id: string;
  /** YYYY-MM-DD, UTC. */
  day: string;
  kind: 'skill' | 'mcp';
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
}

export const CONNECTOR_LIMITS = {
  items: 600,
  name: 160,
  description: 400,
  version: 40,
  usesPerReport: 60,
  sessions: 50,
  note: 2000,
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
  for (const entry of raw.slice(0, CONNECTOR_LIMITS.items)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    const kind = (CONNECTOR_KINDS as readonly unknown[]).includes(e.kind) ? (e.kind as ConnectorKind) : null;
    const scope = (CONNECTOR_SCOPES as readonly unknown[]).includes(e.scope) ? (e.scope as ConnectorScope) : null;
    const name = cut(e.name, CONNECTOR_LIMITS.name);
    if (!kind || !scope || !name) continue;
    const uses = typeof e.uses === 'number' && Number.isFinite(e.uses) && e.uses >= 0 ? Math.round(e.uses) : null;
    const last = typeof e.lastUsedAt === 'string' && !Number.isNaN(Date.parse(e.lastUsedAt)) ? new Date(e.lastUsedAt).toISOString() : null;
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

// The Connectors tab (shared/src/connectors.ts): the skills, plugins and MCP servers each PC's
// Claude Code has (agentctl sends them at a session's start), the uses agents' reports count
// (ingest.ts), and the owner's verdict on each.

import { createHash } from 'node:crypto';
import {
  CONNECTOR_LIMITS,
  CONNECTOR_REVIEW_STATUSES,
  CONNECTOR_USE_RETENTION_DAYS,
  connectorKey,
  readConnectorItems,
  type Agent,
  type ConnectorInventory,
  type ConnectorNote,
  type ConnectorReviewStatus,
  type ConnectorsResponse,
  type ConnectorUseDay,
  type ConnectorUseInput,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, query, readJson, type Ctx, type Handler } from '../http';

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);

function obj(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'Send a JSON object');
  return body as Record<string, unknown>;
}

function text(b: Record<string, unknown>, name: string, max: number): string | null {
  const v = b[name];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new HttpError(400, `${name} must be text`);
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

/** POST /api/v1/connectors/inventory {machine, project, items}: what a PC has, replacing what it sent before. */
export const addConnectorInventory: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const b = obj(readJson(req, 512 * 1024));
  const warnings: string[] = [];
  const machine = text(b, 'machine', 120) ?? key.name;
  const project = text(b, 'project', 200);
  const items = readConnectorItems(b.items, warnings);
  const inv: ConnectorInventory = { id: hash(`${machine}\n${project ?? ''}`), machine, project, items, scannedAt: ctx.now().toISOString() };
  await ctx.store.putConnectorInventory(inv);
  return ok({ ok: true, items: items.length, warnings });
};

/** GET /api/v1/connectors?days=30: every inventory, the uses of the last days, the notes. */
export const listConnectors: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const raw = Number(query(req).get('days') ?? 30);
  const days = Number.isFinite(raw) ? Math.min(CONNECTOR_USE_RETENTION_DAYS, Math.max(1, Math.round(raw))) : 30;
  const now = ctx.now();
  const since = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const [inventories, usage, notes] = await Promise.all([ctx.store.listConnectorInventories(), ctx.store.listConnectorUse(since), ctx.store.listConnectorNotes()]);
  const res: ConnectorsResponse = { now: now.toISOString(), inventories, usage, notes };
  return ok(res);
};

/** POST /api/v1/connectors/note {key, status, note}: the owner's verdict on a connector. */
export const setConnectorNote: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const b = obj(readJson(req, 16 * 1024));
  const key = text(b, 'key', 200);
  if (!key || !/^(skill|plugin|mcp):/.test(key)) throw new HttpError(400, 'key must be a connector key, as kind:name');
  const status = b.status === null || b.status === undefined ? null : (CONNECTOR_REVIEW_STATUSES as readonly unknown[]).includes(b.status) ? (b.status as ConnectorReviewStatus) : undefined;
  if (status === undefined) throw new HttpError(400, `status must be one of ${CONNECTOR_REVIEW_STATUSES.join(', ')}, or null`);
  const note: ConnectorNote = { id: key, status, note: typeof b.note === 'string' ? b.note.slice(0, CONNECTOR_LIMITS.note) : '', updatedAt: ctx.now().toISOString() };
  await ctx.store.putConnectorNote(note);
  return ok({ ok: true, note });
};

const addCapped = (list: string[], value: string | null) => (value && !list.includes(value) && list.length < CONNECTOR_LIMITS.sessions ? [...list, value] : list);

/** Adds a report's uses to their days (ingest.ts). A sub-agent's count for its session. */
export async function storeConnectorUses(ctx: Ctx, agent: Agent, uses: ConnectorUseInput[], loop: string | null, at: string): Promise<void> {
  const session = agent.parentId ? await ctx.store.getAgent(agent.parentId).catch(() => null) : agent;
  const project = agent.project ?? session?.project ?? null;
  const day = at.slice(0, 10);
  const sessionId = session?.id ?? agent.id;
  const sessionName = session?.name ?? agent.name;
  const docs = uses.map((u) => {
    const key = connectorKey(u.kind, u.name);
    return { u, key, id: hash(`${day}\n${key}\n${project ?? ''}\n${agent.machine}`) };
  });
  const existing = new Map((await ctx.store.getConnectorUseDays(docs.map((d) => d.id))).map((d) => [d.id, d]));
  const next: ConnectorUseDay[] = docs.map(({ u, key, id }) => {
    const had = existing.get(id);
    return {
      id,
      day,
      kind: u.kind,
      name: had?.name ?? u.name,
      key,
      project,
      machine: agent.machine,
      calls: (had?.calls ?? 0) + u.calls,
      sessions: addCapped(had?.sessions ?? [], sessionId),
      agents: addCapped(had?.agents ?? [], sessionName),
      loops: addCapped(had?.loops ?? [], loop),
      lastAt: had && had.lastAt > at ? had.lastAt : at,
    };
  });
  await ctx.store.putConnectorUseDays(next);
}

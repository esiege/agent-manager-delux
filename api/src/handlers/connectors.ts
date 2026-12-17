// The Connectors tab (shared/src/connectors.ts): the skills, plugins and MCP servers each PC's
// Claude Code has (agentctl sends them at a session's start), the uses agents' reports count
// (ingest.ts), and the owner's verdict on each.

import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import {
  CONNECTOR_INSTALL_DAYS,
  connectorSpecLabel,
  readConnectorSpec,
  skillFile,
  type ConnectorInstall,
  type ConnectorInstallOrder,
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
  type RequestStats,
  type TokenUsage,
  REQUESTS_KEY,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { addOwnerTask } from './tasks';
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
  const [inventories, usage, notes, installs] = await Promise.all([
    ctx.store.listConnectorInventories(),
    ctx.store.listConnectorUse(since),
    ctx.store.listConnectorNotes(),
    ctx.store.listConnectorInstalls(installsSince(now)),
  ]);
  const res: ConnectorsResponse = { now: now.toISOString(), inventories, usage, notes, installs: installs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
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

const addStats = (a: RequestStats, b: RequestStats | null): RequestStats =>
  b
    ? {
        requests: (a.requests ?? 0) + (b.requests ?? 0),
        tokens: (a.tokens ?? 0) + (b.tokens ?? 0),
        seconds: (a.seconds ?? 0) + (b.seconds ?? 0),
        committed: (a.committed ?? 0) + (b.committed ?? 0),
        testRuns: (a.testRuns ?? 0) + (b.testRuns ?? 0),
        testsFailed: (a.testsFailed ?? 0) + (b.testsFailed ?? 0),
      }
    : a;

/** What one finished request came to, for the effectiveness numbers. */
export function requestStats(input: { usage?: TokenUsage[]; tests?: { outcome: string }[] }, startedAt: string, endedAt: string, committed: boolean): RequestStats {
  const tokens = (input.usage ?? []).reduce((n, u) => n + u.input + u.output + u.cacheWrite, 0);
  const tests = input.tests ?? [];
  return {
    requests: 1,
    tokens,
    seconds: Math.max(0, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000)),
    committed: committed ? 1 : 0,
    testRuns: tests.length,
    testsFailed: tests.filter((t) => t.outcome === 'failed').length,
  };
}

/**
 * Adds a report's uses to their days (ingest.ts). A sub-agent's count for its session. With the
 * request it finished (`request`), each connector it used gets the request's numbers, and the
 * project's day of all requests (REQUESTS_KEY) too, to set them against.
 */
export async function storeConnectorUses(ctx: Ctx, agent: Agent, uses: ConnectorUseInput[], loop: string | null, at: string, request: RequestStats | null = null): Promise<void> {
  const session = agent.parentId ? await ctx.store.getAgent(agent.parentId).catch(() => null) : agent;
  const project = agent.project ?? session?.project ?? null;
  const day = at.slice(0, 10);
  const sessionId = session?.id ?? agent.id;
  const sessionName = session?.name ?? agent.name;
  const entries: { kind: ConnectorUseDay['kind']; name: string; calls: number }[] = [...uses];
  if (request) entries.push({ kind: 'all', name: 'requests', calls: 0 });
  const docs = entries.map((u) => {
    const key = u.kind === 'all' ? REQUESTS_KEY : connectorKey(u.kind, u.name);
    return { u, key, id: hash(`${day}\n${key}\n${project ?? ''}\n${agent.machine}`) };
  });
  const existing = new Map((await ctx.store.getConnectorUseDays(docs.map((d) => d.id))).map((d) => [d.id, d]));
  const next: ConnectorUseDay[] = docs.map(({ u, key, id }) => {
    const had = existing.get(id);
    return {
      ...addStats(had ?? {}, request),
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

// ---- Installs ----

const installsSince = (now: Date) => new Date(now.getTime() - CONNECTOR_INSTALL_DAYS * 86_400_000).toISOString();

/** The body of the task that commits a project's skill to its repo. */
export function skillTaskBody(install: ConnectorInstall): string {
  const spec = install.spec;
  return (
    `Add the project skill /${spec.name} to the repo, as asked on the Connectors tab${install.by !== 'owner' ? ` (by ${install.by})` : ''}.\n\n` +
    `Write this file as it is to \`.claude/skills/${spec.name}/SKILL.md\` (or run \`agentctl connectors add skill ${spec.name} --description "..." --file <file>\`), ` +
    `fix anything in it that's wrong for this repo, and commit it. Every session in the repo has it from then on.\n\n` +
    `\`\`\`markdown\n${skillFile(spec)}\`\`\``
  );
}

/**
 * Makes an install: a project's skill becomes a task (the repo is the place for it, and every PC
 * gets it with the next pull); the rest go to the PCs with their heartbeats.
 */
export async function createConnectorInstall(ctx: Ctx, raw: { spec?: unknown; project?: unknown; machines?: unknown }, by: string): Promise<ConnectorInstall> {
  const spec = readConnectorSpec(raw.spec);
  if (typeof spec === 'string') throw new HttpError(400, spec);
  const project = typeof raw.project === 'string' && raw.project.trim() ? raw.project.trim().slice(0, 200) : null;
  const machines = Array.isArray(raw.machines) ? [...new Set(raw.machines.filter((m): m is string => typeof m === 'string' && m.trim() !== '').map((m) => m.trim().slice(0, 120)))].slice(0, 50) : null;
  const install: ConnectorInstall = {
    id: randomUUID().slice(0, 12),
    spec,
    project,
    machines: machines?.length ? machines : null,
    task: null,
    by,
    createdAt: ctx.now().toISOString(),
    cancelledAt: null,
    results: {},
  };
  if (spec.kind === 'skill' && project) {
    const task = await addOwnerTask(ctx, project, { title: `Add the /${spec.name} skill`, body: skillTaskBody(install), priority: 'high' });
    install.task = task.key;
  }
  await ctx.store.putConnectorInstall(install);
  return install;
}

/** POST /api/v1/connectors/install {spec, project, machines}: the owner's (or, with a machine key, an agent's). */
export const addConnectorInstall: Handler = async (req, ctx) => {
  const body = obj(readJson(req, 64 * 1024));
  let by = 'owner';
  if (req.headers.get('x-agent-manager-key')) {
    const key = await requireKey(req, ctx);
    by = text(body, 'by', 120) ?? key.name;
  } else requireOwnerWrite(req, ctx);
  const install = await createConnectorInstall(ctx, body, by);
  return ok({ ok: true, install, label: connectorSpecLabel(install.spec) });
};

/** POST /api/v1/connectors/install-cancel {id}: PCs that haven't added it yet won't. */
export const cancelConnectorInstall: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const id = text(obj(readJson(req, 1024)), 'id', 40);
  const install = id ? await ctx.store.getConnectorInstall(id) : null;
  if (!install) throw new HttpError(404, 'No such install');
  const next = { ...install, cancelledAt: install.cancelledAt ?? ctx.now().toISOString() };
  await ctx.store.putConnectorInstall(next);
  return ok({ ok: true, install: next });
};

/** POST /api/v1/connectors/install-ack {id, machine, status, detail}: what a PC did with one. */
export const ackConnectorInstall: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const b = obj(readJson(req, 16 * 1024));
  const id = text(b, 'id', 40);
  const machine = text(b, 'machine', 120);
  const status = b.status === 'done' || b.status === 'failed' ? b.status : null;
  if (!id || !machine || !status) throw new HttpError(400, 'id, machine and status (done or failed) are required');
  const install = await ctx.store.getConnectorInstall(id);
  if (!install) throw new HttpError(404, 'No such install');
  install.results[machine] = { status, detail: text(b, 'detail', 2000), at: ctx.now().toISOString() };
  await ctx.store.putConnectorInstall(install);
  return ok({ ok: true });
};

/**
 * The installs for a PC's heartbeat: not cancelled, not done there yet, meant for it, and for a
 * project's, only on a PC that has the project. A project's skill goes by its task instead.
 */
export async function connectorInstallOrdersFor(ctx: Ctx, machine: string, test: boolean): Promise<ConnectorInstallOrder[]> {
  if (test) return [];
  try {
    const installs = await ctx.store.listConnectorInstalls(installsSince(ctx.now()));
    const open = installs.filter((i) => !i.cancelledAt && !i.results[machine] && !(i.spec.kind === 'skill' && i.project) && (!i.machines || i.machines.includes(machine)));
    if (!open.length) return [];
    let projects: Set<string> | null = null;
    if (open.some((i) => i.project)) {
      const inventories = await ctx.store.listConnectorInventories();
      projects = new Set(inventories.filter((v) => v.machine === machine && v.project).map((v) => v.project!));
    }
    return open
      .filter((i) => !i.project || i.machines?.includes(machine) || projects?.has(i.project))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, 10)
      .map((i) => ({ id: i.id, spec: i.spec, project: i.project }));
  } catch {
    return [];
  }
}

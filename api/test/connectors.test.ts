import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type ConnectorsResponse, type CreateKeyResponse, type HeartbeatResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { ackConnectorInstall, addConnectorInstall, addConnectorInventory, listConnectors, setConnectorNote } from '../src/handlers/connectors';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
let clock: Date;
let ctx: Ctx;
let key: string;

function call(handler: Handler, method: string, path: string, opts: { body?: unknown; key?: string; owner?: boolean } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    if (method === 'POST') headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  return guarded(handler, () => {})(req, ctx);
}

const list = async () => (await call(listConnectors, 'GET', '/api/v1/connectors?days=30', { owner: true })).body as ConnectorsResponse;
const item = (kind: string, name: string, extra: Record<string, unknown> = {}) => ({ kind, name, scope: 'user', ...extra });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-16T20:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
});

describe('the Connectors tab', () => {
  it("keeps each PC's inventory, replaced when sent again", async () => {
    await call(addConnectorInventory, 'POST', '/api/v1/connectors/inventory', { key, body: { machine: 'pc', project: null, items: [item('skill', 'a'), item('bogus', 'b')] } });
    await call(addConnectorInventory, 'POST', '/api/v1/connectors/inventory', { key, body: { machine: 'pc', project: 'Game', items: [item('mcp', 'db', { scope: 'project' })] } });
    await call(addConnectorInventory, 'POST', '/api/v1/connectors/inventory', { key, body: { machine: 'pc', project: null, items: [item('skill', 'a'), item('plugin', 'eng')] } });
    const res = await list();
    expect(res.inventories).toHaveLength(2);
    expect(res.inventories.find((i) => i.project === null)?.items.map((i) => i.name)).toEqual(['a', 'eng']);
  });

  it("adds a report's uses to the day, per project and PC, with the sessions", async () => {
    const body = { agentId: 'pc/claude/s1', kind: 'claude-code', machine: 'pc', name: 'Task loop', project: 'Game', connectors: [{ kind: 'mcp', name: 'claude_ai_Gmail', calls: 2 }] };
    await call(report, 'POST', '/api/v1/report', { key, body });
    await call(report, 'POST', '/api/v1/report', { key, body: { ...body, agentId: 'pc/claude/s2', connectors: [{ kind: 'mcp', name: 'claude_ai_Gmail', calls: 1 }, { kind: 'skill', name: 'loop', calls: 1 }] } });
    const { usage } = await list();
    const gmail = usage.find((u) => u.key === 'mcp:claude_ai_gmail');
    expect(gmail).toMatchObject({ calls: 3, project: 'Game', machine: 'pc', day: '2026-12-16', sessions: ['pc/claude/s1', 'pc/claude/s2'] });
    expect(usage.find((u) => u.key === 'skill:loop')?.calls).toBe(1);
  });

  it('keeps the owner’s review', async () => {
    const res = await call(setConnectorNote, 'POST', '/api/v1/connectors/note', { owner: true, body: { key: 'mcp:claude_ai_gmail', status: 'retire', note: 'unused' } });
    expect(res.status).toBe(200);
    expect((await list()).notes).toEqual([expect.objectContaining({ id: 'mcp:claude_ai_gmail', status: 'retire', note: 'unused' })]);
    expect((await call(setConnectorNote, 'POST', '/api/v1/connectors/note', { owner: true, body: { key: 'x', status: 'keep' } })).status).toBe(400);
  });
});

describe('adding connectors', () => {
  const install = (body: unknown, opts: { owner?: boolean; key?: string } = { owner: true }) => call(addConnectorInstall, 'POST', '/api/v1/connectors/install', { ...opts, body });
  const beat = async () =>
    ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [] } })).body as HeartbeatResponse).connectorInstalls ?? [];

  it("sends a plugin to the PCs with their heartbeat until each acks, and a project's skill to its repo as a task", async () => {
    expect((await install({ spec: { kind: 'plugin', name: 'code-review', source: 'anthropics/claude-plugins-official' }, project: null })).status).toBe(200);
    const orders = await beat();
    expect(orders).toEqual([expect.objectContaining({ spec: { kind: 'plugin', name: 'code-review', source: 'anthropics/claude-plugins-official' }, project: null })]);
    await call(ackConnectorInstall, 'POST', '/api/v1/connectors/install-ack', { key, body: { id: orders[0]!.id, machine: 'pc', status: 'done', detail: 'Installed' } });
    expect(await beat()).toEqual([]);

    const skill = (await install({ spec: { kind: 'skill', name: 'Deploy Server', description: 'Use when deploying', body: '1. npm run deploy' }, project: 'Game' }, { key })).body as { install: { task: string; spec: { name: string }; by: string } };
    expect(skill.install).toMatchObject({ task: expect.stringMatching(/^T-/), spec: { name: 'deploy-server' }, by: 'pc' });
    // It goes by its task, not the heartbeat.
    expect(await beat()).toEqual([]);
    const res = await list();
    expect(res.installs.map((i) => i.results.pc?.status ?? 'none').sort()).toEqual(['done', 'none']);
  });

  it('turns away what it cannot add, and a project server goes only to PCs with the project', async () => {
    expect((await install({ spec: { kind: 'mcp', name: 'x', transport: 'http', url: 'ftp://x' } })).status).toBe(400);
    expect((await install({ spec: { kind: 'plugin', name: 'bad name!' } })).status).toBe(400);
    await install({ spec: { kind: 'mcp', name: 'figma', url: 'https://mcp.figma.com/mcp' }, project: 'Game' });
    expect(await beat()).toEqual([]);
    await call(addConnectorInventory, 'POST', '/api/v1/connectors/inventory', { key, body: { machine: 'pc', project: 'Game', items: [] } });
    expect((await beat()).map((o) => o.spec.name)).toEqual(['figma']);
  });

  it("counts a finished request's numbers for the connectors it used, and for the project", async () => {
    const base = { agentId: 'pc/claude/s1', kind: 'claude-code', machine: 'pc', name: 's1', project: 'Game' };
    await call(report, 'POST', '/api/v1/report', { key, body: { ...base, state: 'working', turn: 'start', prompt: 'go' } });
    clock = new Date(clock.getTime() + 120_000);
    await call(report, 'POST', '/api/v1/report', {
      key,
      body: { ...base, state: 'idle', turn: 'end', usage: [{ model: 'm', input: 100, output: 50, cacheWrite: 10, cacheRead: 9999 }], connectors: [{ kind: 'skill', name: 'deploy', calls: 1 }] },
    });
    const { usage } = await list();
    expect(usage.find((u) => u.key === 'skill:deploy')).toMatchObject({ requests: 1, tokens: 160, seconds: 120, committed: 0 });
    expect(usage.find((u) => u.key === 'all:requests')).toMatchObject({ requests: 1, tokens: 160 });
  });
});

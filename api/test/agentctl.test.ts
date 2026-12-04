import { beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  type AgentctlStatusResponse,
  type AgentctlUpdateResponse,
  type CreateKeyResponse,
  type HeartbeatResponse,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { agentctlStatus, requestAgentctlUpdate } from '../src/handlers/agentctl';
import { heartbeat } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const LATEST = 'a'.repeat(64);
const OLD = 'b'.repeat(64);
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

const beat = async (agentctl?: Record<string, unknown>, machine = 'pc-studio') => {
  const res = await call(heartbeat, 'POST', '/api/v1/heartbeat', {
    key,
    body: { machine, kind: 'claude-code', agentIds: [], ...(agentctl ? { agentctl } : {}) },
  });
  expect(res.status).toBe(200);
  return res.body as HeartbeatResponse;
};
const status = async () => (await call(agentctlStatus, 'GET', '/api/v1/agentctl', { owner: true })).body as AgentctlStatusResponse;
const pressUpdate = () => call(requestAgentctlUpdate, 'POST', '/api/v1/agentctl/update', { owner: true });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-11-16T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER, AGENTCTL_SHA256: LATEST } };
  const res = await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } });
  key = (res.body as CreateKeyResponse).secret;
});

describe('updating agentctl on every PC', () => {
  it('lists each PC with the agentctl it runs', async () => {
    await beat({ sha256: OLD, autoUpdate: true });
    await beat({ sha256: LATEST, autoUpdate: true }, 'pc-laptop');
    await beat(); // an older agentctl that doesn't say: not listed
    const s = await status();
    expect(s.latest).toBe(LATEST);
    expect(s.request).toBeNull();
    expect(s.machines.map((m) => [m.machine, m.upToDate])).toEqual([
      ['pc-studio', false],
      ['pc-laptop', true],
    ]);
  });

  it('keeps when a PC started running its agentctl, until it runs another', async () => {
    await beat({ sha256: OLD, autoUpdate: true });
    clock = new Date('2026-11-16T12:05:00Z');
    await beat({ sha256: OLD, autoUpdate: true });
    expect((await status()).machines[0]).toMatchObject({ beatAt: '2026-11-16T12:05:00.000Z', agentctlSince: '2026-11-16T12:00:00.000Z' });
    clock = new Date('2026-11-16T12:06:00Z');
    await beat({ sha256: LATEST, autoUpdate: true });
    expect((await status()).machines[0]).toMatchObject({ upToDate: true, agentctlSince: '2026-11-16T12:06:00.000Z' });
  });

  it('offers nothing until the owner asks', async () => {
    expect((await beat({ sha256: OLD, autoUpdate: true })).update).toBeUndefined();
  });

  it('offers the deployed agentctl to PCs running another, once per request', async () => {
    const res = await pressUpdate();
    expect(res.status).toBe(200);
    const { request } = res.body as AgentctlUpdateResponse;
    expect(request).toEqual({ requestedAt: clock.toISOString(), sha256: LATEST, by: OWNER });

    expect((await beat({ sha256: OLD, autoUpdate: true })).update).toEqual({
      requestedAt: request.requestedAt,
      sha256: LATEST,
      url: 'https://manager.test/agentctl.js',
    });
    // Up to date, turned off, or already tried this request: nothing.
    expect((await beat({ sha256: LATEST, autoUpdate: true })).update).toBeUndefined();
    expect((await beat({ sha256: OLD, autoUpdate: false })).update).toBeUndefined();
    const tried = { requestedAt: request.requestedAt, sha256: LATEST, status: 'failed', at: clock.toISOString(), error: 'hash mismatch' };
    expect((await beat({ sha256: OLD, autoUpdate: true, update: tried })).update).toBeUndefined();
    expect((await status()).machines[0]?.agentctl.update).toEqual(tried);

    // Pressing again retries.
    clock = new Date(clock.getTime() + 60_000);
    await pressUpdate();
    expect((await beat({ sha256: OLD, autoUpdate: true, update: tried })).update?.requestedAt).toBe(clock.toISOString());
  });

  it('offers a failed update again 15 minutes after its last try, up to 3 tries', async () => {
    const { request } = (await pressUpdate()).body as AgentctlUpdateResponse;
    const failedAt = clock.toISOString();
    const tried = (tries: number) => ({ requestedAt: request.requestedAt, sha256: LATEST, status: 'failed', at: failedAt, error: 'timed out', tries });
    clock = new Date(Date.parse(failedAt) + 14 * 60_000);
    expect((await beat({ sha256: OLD, autoUpdate: true, update: tried(1) })).update).toBeUndefined();
    clock = new Date(Date.parse(failedAt) + 15 * 60_000);
    expect((await beat({ sha256: OLD, autoUpdate: true, update: tried(1) })).update?.sha256).toBe(LATEST);
    expect((await status()).machines[0]?.agentctl.update).toMatchObject({ tries: 1 });
    // A PC that doesn't count its tries has tried once.
    const { tries: _, ...uncounted } = tried(1);
    expect((await beat({ sha256: OLD, autoUpdate: true, update: uncounted })).update?.sha256).toBe(LATEST);
    expect((await beat({ sha256: OLD, autoUpdate: true, update: tried(3) })).update).toBeUndefined();
    // Only a failed try is tried again.
    expect((await beat({ sha256: OLD, autoUpdate: true, update: { ...tried(1), status: 'updating' } })).update).toBeUndefined();
  });

  it('offers nothing once a newer deploy replaced the agentctl the owner asked for', async () => {
    await pressUpdate();
    ctx.env.AGENTCTL_SHA256 = 'c'.repeat(64);
    expect((await beat({ sha256: OLD, autoUpdate: true })).update).toBeUndefined();
  });

  it('with auto-update on, offers each newer deploy without another press, until it is turned off', async () => {
    const on = await call(requestAgentctlUpdate, 'POST', '/api/v1/agentctl/update', { owner: true, body: { auto: true } });
    expect((on.body as AgentctlUpdateResponse).request).toMatchObject({ sha256: LATEST, auto: true });
    expect((await beat({ sha256: OLD, autoUpdate: true })).update?.sha256).toBe(LATEST);
    // A new deploy: offered at once.
    const NEWER = 'c'.repeat(64);
    ctx.env.AGENTCTL_SHA256 = NEWER;
    expect((await beat({ sha256: LATEST, autoUpdate: true })).update).toMatchObject({ sha256: NEWER });
    // Pressing the button keeps it on.
    await pressUpdate();
    expect((await status()).request?.auto).toBe(true);

    await call(requestAgentctlUpdate, 'POST', '/api/v1/agentctl/update', { owner: true, body: { auto: false } });
    ctx.env.AGENTCTL_SHA256 = 'd'.repeat(64);
    expect((await beat({ sha256: NEWER, autoUpdate: true })).update).toBeUndefined();
    expect((await call(requestAgentctlUpdate, 'POST', '/api/v1/agentctl/update', { owner: true, body: { auto: 'yes' } })).status).toBe(400);
  });

  it('needs the owner, and a build with an agentctl', async () => {
    expect((await call(requestAgentctlUpdate, 'POST', '/api/v1/agentctl/update', { key })).status).toBe(401);
    delete ctx.env.AGENTCTL_SHA256;
    expect((await pressUpdate()).status).toBe(409);
  });

  it("keeps each PC's latest CPU, memory, GPU and disk use", async () => {
    const system = {
      at: '2026-11-16T12:00:00Z',
      cpu: { percent: 42.25, cores: 16, model: 'Some CPU' },
      memory: { usedBytes: 8e9, totalBytes: 32e9 },
      gpu: { percent: 120, names: ['Some GPU'], memUsedBytes: 1e9, memTotalBytes: 8e9 },
      disks: [
        { name: 'C:', usedBytes: 600e9, totalBytes: 1000e9 },
        { name: 'D:', usedBytes: 'lots', totalBytes: 2e12 },
      ],
    };
    const res = await call(heartbeat, 'POST', '/api/v1/heartbeat', {
      key,
      body: { machine: 'pc-studio', kind: 'claude-code', agentIds: [], agentctl: { sha256: OLD, autoUpdate: true }, system },
    });
    expect(res.status).toBe(200);
    const s = await status();
    expect(s.machineNames).toEqual({});
    expect(s.machines[0]?.system).toEqual({
      at: '2026-11-16T12:00:00.000Z',
      cpu: { percent: 42.3, cores: 16, model: 'Some CPU' },
      memory: { usedBytes: 8e9, totalBytes: 32e9 },
      gpu: { percent: 100, names: ['Some GPU'], memUsedBytes: 1e9, memTotalBytes: 8e9 },
      disks: [{ name: 'C:', usedBytes: 600e9, totalBytes: 1000e9 }],
    });
    // A reading that doesn't make sense is dropped with a warning; the heartbeat still counts.
    const bad = await call(heartbeat, 'POST', '/api/v1/heartbeat', {
      key,
      body: { machine: 'pc-studio', kind: 'claude-code', agentIds: [], agentctl: { sha256: OLD, autoUpdate: true }, system: { cpu: 5 } },
    });
    expect(bad.status).toBe(200);
    expect((bad.body as HeartbeatResponse).warnings.join(' ')).toMatch(/system was ignored/);
  });

  it('keeps what uses the memory: the commit charge, each session and the biggest programs', async () => {
    const session = {
      kind: 'session',
      name: 'game-1a2b',
      agentId: 'pc-studio/claude/1',
      project: 'game',
      processes: 3,
      ramBytes: 900e6,
      committedBytes: 1.2e9,
      parts: [
        { name: 'claude', processes: 1, ramBytes: 200e6, committedBytes: 500e6 },
        { name: 'Game', processes: 1, ramBytes: 'big' },
      ],
    };
    const system = {
      at: '2026-11-16T12:00:00Z',
      cpu: { percent: 10, cores: 16, model: 'Some CPU' },
      memory: {
        usedBytes: 15e9,
        totalBytes: 16e9,
        commit: { usedBytes: 41e9, limitBytes: 54e9 },
        uses: [session, { kind: 'app', name: 'Code', agentId: 'not for apps', processes: 41, ramBytes: 2e9 }, { kind: 'mystery', name: 'x', processes: 1, ramBytes: 1 }],
      },
      disks: [],
    };
    await call(heartbeat, 'POST', '/api/v1/heartbeat', {
      key,
      body: { machine: 'pc-studio', kind: 'claude-code', agentIds: [], agentctl: { sha256: OLD, autoUpdate: true }, system },
    });
    expect((await status()).machines[0]?.system?.memory).toEqual({
      usedBytes: 15e9,
      totalBytes: 16e9,
      commit: { usedBytes: 41e9, limitBytes: 54e9 },
      uses: [
        { ...session, parts: [session.parts[0]] },
        { kind: 'app', name: 'Code', processes: 41, ramBytes: 2e9 },
      ],
    });
  });

  it('refuses a malformed agentctl state', async () => {
    const res = await call(heartbeat, 'POST', '/api/v1/heartbeat', {
      key,
      body: { machine: 'pc', kind: 'claude-code', agentIds: [], agentctl: { sha256: 'nope' } },
    });
    expect(res.status).toBe(400);
  });
});

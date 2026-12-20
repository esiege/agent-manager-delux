import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type HeartbeatResponse, type KnownProjectsResponse, type ProjectSettingsResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { listKnownProjects, listProjectSettings, saveProjectSettings } from '../src/handlers/projects';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';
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
const beat = async (extra: Record<string, unknown> = {}) =>
  (await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], ...extra } })).body as HeartbeatResponse;
const list = async () => (await call(listProjectSettings, 'GET', '/api/v1/projects/settings', { owner: true })).body as ProjectSettingsResponse;

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-02T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Boss loop', project: 'Game', state: 'working' } });
});

describe('project settings', () => {
  it('lists the projects there are, saves checked values, and hands them to PCs with a session there', async () => {
    expect((await list()).projects).toEqual([{ project: 'Game', machines: ['pc'] }]);
    expect((await beat()).projectSettings).toBeUndefined();

    const bad = await call(saveProjectSettings, 'POST', '/api/v1/projects/settings', { owner: true, body: { project: 'Game', values: { autoCompactWindow: 5000 } } });
    expect(bad.status).toBe(400);
    const hooks = await call(saveProjectSettings, 'POST', '/api/v1/projects/settings', { owner: true, body: { project: 'Game', values: { hooks: {} } } });
    expect(hooks.status).toBe(400);

    const saved = await call(saveProjectSettings, 'POST', '/api/v1/projects/settings', {
      owner: true,
      body: { project: 'Game', values: { autoCompactWindow: 150_000, effortLevel: 'medium', idleCompaction: true, model: '' } },
    });
    expect(saved.status).toBe(200);
    const orders = (await beat()).projectSettings!;
    expect(orders).toEqual([{ project: 'Game', rev: clock.toISOString(), values: { autoCompactWindow: 150_000, effortLevel: 'medium', idleCompaction: true } }]);

    // The PC says what it wrote with its next heartbeat; the page shows it.
    await beat({ projectSettings: [{ project: 'Game', rev: orders[0]!.rev, folders: 1, error: null }] });
    const record = (await list()).settings[0]!;
    expect(record.applied.pc).toMatchObject({ rev: orders[0]!.rev, folders: 1, error: null });
    expect(record.updatedBy).toBe(OWNER);
  });
});

describe('known projects', () => {
  it('lists the projects sessions reported from, newest first, for the owner only', async () => {
    clock = new Date('2026-12-05T12:00:00Z');
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: 'pc2/claude/s2', kind: 'claude-code', machine: 'pc2', name: 'New one', project: 'Fresh', state: 'working' } });
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: 'pc/claude/s3', kind: 'claude-code', machine: 'pc', name: 'Later', project: 'Game', state: 'working' } });
    const res = await call(listKnownProjects, 'GET', '/api/v1/projects', { owner: true });
    expect(res.status).toBe(200);
    const { projects } = res.body as KnownProjectsResponse;
    expect(projects.map((p) => p.project)).toEqual(['Fresh', 'Game']);
    expect(projects[1]).toMatchObject({ firstSeen: '2026-12-02T12:00:00.000Z', lastSeen: '2026-12-05T12:00:00.000Z', machines: ['pc'] });
    expect((await call(listKnownProjects, 'GET', '/api/v1/projects', { key })).status).toBe(401);
  });
});

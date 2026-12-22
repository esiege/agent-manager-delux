import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  claudeCodeReadiness,
  compareVersions,
  modelLabel,
  olderModel,
  parseChangelog,
  type ClaudeReleasesResponse,
  type CreateKeyResponse,
  type HeartbeatResponse,
  type Loop,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { CHANGELOG_URL, NPM_URL, claudeReleases, requestClaudeCodeUpdate, setReleasesFetch } from '../src/handlers/claudeReleases';
import { heartbeat } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
let clock: Date;
let ctx: Ctx;
let key: string;
let fetches: string[];
let failFetch = false;

const CHANGELOG = `# Changelog

## 2.1.355

- Bug fixes and reliability improvements

## 2.1.354

- Added Claude Opus 5.6 (\`claude-opus-5-6\`), now the default Opus model on most plans and providers — 1M context
- Added Claude Sonnet 5.6 (\`claude-sonnet-5-6\`), now the default Sonnet model
- Changed Opus 5.5 picks to move to 5.6; to go back, use \`/model claude-opus-5-5\`

## 2.1.200

- Added Claude Opus 5.5 (\`claude-opus-5-5\`)
`;

const NPM = {
  'dist-tags': { latest: '2.1.355', stable: '2.1.352' },
  time: { '2.1.355': '2026-12-22T05:44:20Z', '2.1.354': '2026-12-21T18:16:34Z', '2.1.200': '2026-09-01T00:00:00Z' },
};

const fakeFetch = (async (url: string | URL | Request) => {
  const u = String(url);
  fetches.push(u);
  if (failFetch) throw new Error('network down');
  if (u === NPM_URL) return new Response(JSON.stringify(NPM), { status: 200 });
  if (u === CHANGELOG_URL) return new Response(CHANGELOG, { status: 206 });
  return new Response('', { status: 404 });
}) as typeof fetch;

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

const view = async () => (await call(claudeReleases, 'GET', '/api/v1/claude-releases', { owner: true })).body as ClaudeReleasesResponse;
const beat = async (machine: string, version: string | null, extra: Record<string, unknown> = {}, autoUpdate = true) =>
  (
    await call(heartbeat, 'POST', '/api/v1/heartbeat', {
      key,
      body: { machine, kind: 'claude-code', agentIds: [], agentctl: { sha256: 'a'.repeat(64), autoUpdate }, claudeCode: { version, at: clock.toISOString(), ...extra } },
    })
  ).body as HeartbeatResponse;

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-22T12:00:00Z');
  fetches = [];
  failFetch = false;
  setReleasesFetch(fakeFetch);
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
});

afterEach(() => setReleasesFetch(null));

describe('reading the changelog', () => {
  it('finds the models each version added, and nothing from other lines', () => {
    const versions = parseChangelog(CHANGELOG);
    expect(versions.map((v) => v.version)).toEqual(['2.1.355', '2.1.354', '2.1.200']);
    expect(versions[1]?.added).toEqual([
      { id: 'claude-opus-5-6', name: 'Claude Opus 5.6' },
      { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6' },
    ]);
    expect(versions[0]?.added).toEqual([]);
  });

  it('compares versions and models by their numbers', () => {
    expect(compareVersions('2.1.99', '2.1.354')).toBe(-1);
    expect(compareVersions('2.1.354', '2.1.354')).toBe(0);
    expect(olderModel('claude-opus-5-5', 'claude-opus-5-6')).toBe(true);
    expect(olderModel('claude-sonnet-5-5', 'claude-opus-5-6')).toBe(false);
    expect(olderModel('opus', 'claude-opus-5-6')).toBe(false);
    expect(modelLabel('claude-opus-5-6')).toBe('Opus 5.6');
  });
});

describe('the new model notice', () => {
  it('lists the new models, the version they need, and each PC with its Claude Code', async () => {
    await beat('pc-a', '2.1.348', { extensions: [{ editor: 'vscode', version: '2.1.353' }] });
    await beat('pc-b', '2.1.355');
    const res = await view();
    expect(res.newModels.map((m) => m.id)).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6']);
    expect(res.newModels[0]).toMatchObject({ claudeCode: '2.1.354', at: '2026-12-21T18:16:34Z' });
    expect(res.needs).toBe('2.1.354');
    expect(res.info?.latest).toEqual({ version: '2.1.355', at: '2026-12-22T05:44:20Z' });
    expect(res.machines.map((m) => [m.machine, m.claudeCode?.version])).toEqual([
      ['pc-a', '2.1.348'],
      ['pc-b', '2.1.355'],
    ]);
    const [a, b] = res.machines;
    expect(claudeCodeReadiness(a!, '2.1.354', null)).toEqual({ kind: 'behind', oldest: '2.1.348' });
    expect(claudeCodeReadiness(b!, '2.1.354', null)).toEqual({ kind: 'ready' });
  });

  it('reads the releases once a day, and an hour after a failed read', async () => {
    await view();
    await view();
    expect(fetches).toHaveLength(2);
    clock = new Date(clock.getTime() + 23 * 3600_000);
    await view();
    expect(fetches).toHaveLength(2);
    clock = new Date(clock.getTime() + 2 * 3600_000);
    failFetch = true;
    const failed = await view();
    expect(failed.info?.error).toBe('network down');
    // What was read before stays.
    expect(failed.newModels).toHaveLength(2);
    clock = new Date(clock.getTime() + 61 * 60_000);
    failFetch = false;
    expect((await view()).info?.error).toBeUndefined();
  });

  it('leaves out models that came out more than 30 days ago', async () => {
    clock = new Date('2027-02-01T00:00:00Z');
    const res = await view();
    expect(res.newModels).toEqual([]);
    expect(res.needs).toBeNull();
  });

  it('lists loops pinned to an older model of a new one', async () => {
    const loop = { id: 'l1', name: 'Task loop', project: 'Game', kind: 'claude-code', runSettings: { model: 'claude-opus-5-5' } } as unknown as Loop;
    const alias = { ...loop, id: 'l2', name: 'Lead', runSettings: { model: 'opus' } } as unknown as Loop;
    await ctx.store.putLoop(loop);
    await ctx.store.putLoop(alias);
    expect((await view()).pinnedLoops).toEqual([{ id: 'l1', name: 'Task loop', project: 'Game', model: 'claude-opus-5-5', newer: 'claude-opus-5-6' }]);
  });

  it('is for the owner only', async () => {
    expect([401, 403]).toContain((await call(claudeReleases, 'GET', '/api/v1/claude-releases', { key })).status);
    expect([401, 403]).toContain((await call(requestClaudeCodeUpdate, 'POST', '/api/v1/claude-releases/update', { key, body: {} })).status);
  });
});

describe('updating Claude Code on the PCs', () => {
  it('asks each PC on an older Claude Code to update at its next heartbeat, once', async () => {
    expect((await beat('pc-a', '2.1.348')).claudeCodeUpdate).toBeUndefined();
    const res = await call(requestClaudeCodeUpdate, 'POST', '/api/v1/claude-releases/update', { owner: true, body: {} });
    expect(res.status).toBe(200);
    const { requestedAt } = (res.body as { request: { requestedAt: string; version: string } }).request;
    // No version given: npm's latest.
    expect((await beat('pc-a', '2.1.348')).claudeCodeUpdate).toEqual({ requestedAt, version: '2.1.355' });
    // Up to date, or self-updates off: nothing asked.
    expect((await beat('pc-b', '2.1.355')).claudeCodeUpdate).toBeUndefined();
    expect((await beat('pc-c', '2.1.300', {}, false)).claudeCodeUpdate).toBeUndefined();
    // An editor extension behind counts too.
    expect((await beat('pc-d', '2.1.355', { extensions: [{ editor: 'vscode', version: '2.1.353' }] })).claudeCodeUpdate).toBeDefined();
    // Tried and failed: not asked again until a while later.
    const update = { requestedAt, version: '2.1.355', status: 'failed', at: clock.toISOString(), error: 'locked' };
    expect((await beat('pc-a', '2.1.348', { update })).claudeCodeUpdate).toBeUndefined();
    clock = new Date(clock.getTime() + 16 * 60_000);
    expect((await beat('pc-a', '2.1.348', { update })).claudeCodeUpdate).toBeDefined();
  });

  it('says where each PC stands on the request', async () => {
    const { request } = (await call(requestClaudeCodeUpdate, 'POST', '/api/v1/claude-releases/update', { owner: true, body: { version: '2.1.354' } })).body as { request: { requestedAt: string } };
    await beat('pc-a', '2.1.348');
    await beat('pc-b', '2.1.348', { update: { requestedAt: request.requestedAt, version: '2.1.354', status: 'failed', at: clock.toISOString(), error: 'EBUSY' } });
    const res = await view();
    expect(res.machines.map((m) => claudeCodeReadiness(m, '2.1.354', res.request).kind)).toEqual(['waiting', 'failed']);
  });

  it('turns away a version that is not one', async () => {
    expect((await call(requestClaudeCodeUpdate, 'POST', '/api/v1/claude-releases/update', { owner: true, body: { version: 'latest; rm -rf' } })).status).toBe(400);
  });
});

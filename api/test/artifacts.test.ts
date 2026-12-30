import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type ArtifactsResponse, type CreateKeyResponse, type ReleaseCreateResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { addArtifacts, hideArtifact, listArtifacts } from '../src/handlers/artifacts';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { createRelease } from '../src/handlers/releases';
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

const list = async () => ((await call(listArtifacts, 'GET', '/api/v1/artifacts', { owner: true })).body as ArtifactsResponse).artifacts;
const add = (artifacts: unknown) => call(addArtifacts, 'POST', '/api/v1/artifacts', { key, body: { machine: 'pc', artifacts } });
const hide = (url: string, hidden: boolean) => call(hideArtifact, 'POST', '/api/v1/artifacts/hide', { owner: true, body: { url, hidden } });
const agent = { agentId: 'pc/claude/s1', kind: 'claude-code', machine: 'pc', name: 'Task loop', project: 'Game' };
const URL_ = 'https://claude.ai/artifact/ExampleGuide12';
const guide = { url: URL_, slug: '11111111-2222', title: 'Guide', version: 'v1', at: '2026-12-10T10:00:00.000Z' };
const announce = (url: string) => call(createRelease, 'POST', '/api/v1/releases', { key, body: { agentId: agent.agentId, version: 'v1.0.0', title: 'First guide', url } });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-16T20:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
});

describe('the Artifacts tab', () => {
  it("lists what a report says its agent published, a sub-agent's under its session", async () => {
    await call(report, 'POST', '/api/v1/report', { key, body: { ...agent, artifacts: [guide, { url: 'https://example.com/x' }] } });
    await call(report, 'POST', '/api/v1/report', { key, body: { ...agent, agentId: 'pc/claude/s1/a', parentId: agent.agentId, name: 'helper', artifacts: [{ ...guide, title: 'Guide 2', version: 'v2', at: '2026-12-11T10:00:00.000Z' }] } });
    expect(await list()).toEqual([
      expect.objectContaining({ url: URL_, title: 'Guide 2', project: 'Game', agentId: agent.agentId, agentName: 'Task loop', publishes: ['v1', 'v2'], createdAt: guide.at, updatedAt: '2026-12-11T10:00:00.000Z' }),
    ]);
  });

  it('takes older ones from transcripts: the same publish counts once, whichever link names it', async () => {
    await call(report, 'POST', '/api/v1/report', { key, body: agent });
    const found = { ...guide, agentId: agent.agentId, project: 'some-worktree' };
    await add([found, { ...found, url: 'https://claude.ai/code/artifact/11111111-2222' }]);
    await add([found]);
    const rows = await list();
    expect(rows).toHaveLength(1);
    // The session's own project, not its folder's name.
    expect(rows[0]).toMatchObject({ project: 'Game', publishes: ['v1'] });
    expect((await add('x')).status).toBe(400);
    expect((await call(addArtifacts, 'POST', '/api/v1/artifacts', { owner: true, body: { artifacts: [] } })).status).toBe(401);
  });

  it('adds the ones only a release links to, and says where each is linked', async () => {
    await call(report, 'POST', '/api/v1/report', { key, body: agent });
    const { stored } = (await announce(URL_)).body as ReleaseCreateResponse;
    expect(await list()).toEqual([expect.objectContaining({ title: 'First guide', project: 'Game', publishes: [], mentions: [expect.objectContaining({ kind: 'release', id: stored.id })] })]);
    await add([guide]);
    const rows = await list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: 'Guide', publishes: ['v1'], mentions: [{ id: stored.id }] });
  });

  it('hides one until the owner shows it again, even one only a release links to', async () => {
    await call(report, 'POST', '/api/v1/report', { key, body: agent });
    await announce(URL_);
    expect((await hide(URL_, true)).status).toBe(200);
    expect((await list())[0]).toMatchObject({ title: 'First guide', hiddenAt: clock.toISOString() });
    await add([guide]);
    const hidden = await list();
    expect(hidden).toHaveLength(1);
    expect(hidden[0]).toMatchObject({ title: 'Guide', createdAt: guide.at, hiddenAt: clock.toISOString() });
    await hide(URL_, false);
    expect((await list())[0]!.hiddenAt).toBeNull();
    expect((await hide('https://example.com', true)).status).toBe(400);
    expect((await call(hideArtifact, 'POST', '/api/v1/artifacts/hide', { key, body: { url: URL_, hidden: true } })).status).toBe(401);
  });

  it('marks a deleted one, and takes it back when it is published again', async () => {
    await add([guide, { slug: guide.slug, deleted: true, at: '2026-12-12T10:00:00.000Z' }]);
    expect((await list())[0]!.deletedAt).toBe('2026-12-12T10:00:00.000Z');
    await add([{ ...guide, version: 'v3', at: '2026-12-13T10:00:00.000Z' }]);
    expect((await list())[0]!.deletedAt).toBeNull();
  });
});

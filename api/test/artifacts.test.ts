import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type ArtifactsResponse, type CreateKeyResponse, type ReleaseCreateResponse, type ReleaseNoteDeleteResponse, type ReleaseNotesListResponse, type ReleaseNotesResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { addArtifactComments, addArtifacts, editArtifact, listArtifacts } from '../src/handlers/artifacts';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { feedbackStatus } from '../src/handlers/feedback';
import { createRelease, deleteReleaseNote, listReleaseNotes } from '../src/handlers/releases';
import { taskId } from '../src/handlers/tasks';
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
const hide = (url: string, hidden: boolean) => call(editArtifact, 'POST', '/api/v1/artifacts/edit', { owner: true, body: { url, hidden } });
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
    expect((await call(editArtifact, 'POST', '/api/v1/artifacts/edit', { key, body: { url: URL_, hidden: true } })).status).toBe(401);
  });

  it('marks a deleted one, and takes it back when it is published again', async () => {
    await add([guide, { slug: guide.slug, deleted: true, at: '2026-12-12T10:00:00.000Z' }]);
    expect((await list())[0]!.deletedAt).toBe('2026-12-12T10:00:00.000Z');
    await add([{ ...guide, version: 'v3', at: '2026-12-13T10:00:00.000Z' }]);
    expect((await list())[0]!.deletedAt).toBeNull();
  });
});

describe('comments on an artifact', () => {
  const comment = (notes: string[], opts: Record<string, unknown> = {}, who: { owner?: boolean; key?: string } = { owner: true }) =>
    call(addArtifactComments, 'POST', '/api/v1/artifacts/comments', { ...who, body: { url: URL_, notes, ...opts } });
  const page = async () => (await call(listArtifacts, 'GET', '/api/v1/artifacts', { owner: true })).body as ArtifactsResponse;
  const publish = () => call(report, 'POST', '/api/v1/report', { key, body: { ...agent, state: 'working', turn: 'start', artifacts: [guide] } });

  it('become tasks to update it, sent to the session that made it, and closing one finishes its task', async () => {
    await publish();
    const res = await comment(['Make the map bigger\nand add a legend', 'Fix the typo']);
    expect(res.status).toBe(201);
    const [first, second] = (res.body as ReleaseNotesResponse).feedback;
    expect(first).toMatchObject({ status: 'sent', agentId: agent.agentId, project: 'Game', title: 'Guide: Make the map bigger', artifact: { url: URL_, title: 'Guide' }, tasks: [{ project: 'Game', made: true }] });
    expect(first!.messageId).toBeTruthy();
    const [message] = await ctx.store.getMessages([first!.messageId!]);
    expect(message!.text).toContain(`about the artifact "Guide": ${URL_}`);
    expect(first!.tasks![0]!.key).not.toBe(second!.tasks![0]!.key);

    const body = await page();
    expect(body.comments!.map((f) => f.id).sort()).toEqual([first!.id, second!.id].sort());
    const task = await ctx.store.getTask(taskId('Game', first!.tasks![0]!.key));
    expect(task).toMatchObject({ title: 'Guide: Make the map bigger', status: 'new', group: 'Artifact: Guide' });
    expect(task!.body).toContain('publish the change as a new version');
    // Its own link in the comment's text doesn't count as a request linking to it, and the Releases tab leaves it out.
    expect(body.artifacts[0]!.mentions).toEqual([]);
    expect(((await call(listReleaseNotes, 'GET', '/api/v1/releases/notes', { owner: true })).body as ReleaseNotesListResponse).feedback).toEqual([]);

    expect((await call(feedbackStatus, 'POST', '/api/v1/feedback/status', { key, body: { id: first!.id, status: 'closed', note: 'Bigger map' } })).status).toBe(200);
    expect((await page()).tasks!.find((t) => t.key === task!.key)!.status).toBe('done');
  });

  it("waits on the board as a task when the session that made it is gone, closable by the project's agents", async () => {
    await call(report, 'POST', '/api/v1/report', { key, body: agent });
    await add([{ ...guide, agentId: 'pc/claude/gone', project: 'Game' }]);
    const [f] = ((await comment(['Shorter'])).body as ReleaseNotesResponse).feedback;
    expect(f).toMatchObject({ status: 'sent', messageId: null, keyName: 'pc', tasks: [{ made: true }] });
    expect(f!.delivery).toContain(f!.tasks![0]!.key);
    expect((await call(feedbackStatus, 'POST', '/api/v1/feedback/status', { key, body: { id: f!.id, status: 'closed', note: 'Done' } })).status).toBe(200);
  });

  it('are held open for their pictures, and can be deleted with their task', async () => {
    await publish();
    const [held] = ((await comment(['See this'], { draft: true })).body as ReleaseNotesResponse).feedback;
    expect(held).toMatchObject({ status: 'open', draft: { note: 'See this' } });
    expect(held!.tasks).toBeUndefined();
    const [f] = ((await comment(['Wrong one'])).body as ReleaseNotesResponse).feedback;
    const gone = (await call(deleteReleaseNote, 'POST', '/api/v1/releases/notes/delete', { owner: true, body: { id: f!.id } })).body as ReleaseNoteDeleteResponse;
    expect(gone.told).toContain(`${f!.tasks![0]!.key} is dropped`);
    expect((await page()).comments!.map((x) => x.id)).toEqual([held!.id]);
  });

  it('needs a project, which the owner can set for good', async () => {
    await add([guide]);
    expect((await comment(['x'])).status).toBe(400);
    expect((await call(editArtifact, 'POST', '/api/v1/artifacts/edit', { owner: true, body: { url: URL_, project: 'Game' } })).status).toBe(200);
    await add([{ ...guide, project: 'Other', projectKnown: true }]);
    expect((await list())[0]!.project).toBe('Game');
    expect((await comment(['x'])).status).toBe(201);
    expect((await comment(['x'], {}, { key })).status).toBe(401);
    expect((await comment([' '])).status).toBe(400);
    expect((await comment(['x'], { url: 'https://claude.ai/artifact/NotListed123' })).status).toBe(404);
    // Agents read the list without the comments.
    expect(((await call(listArtifacts, 'GET', '/api/v1/artifacts', { key })).body as ArtifactsResponse).comments).toBeUndefined();
  });

  it("corrects a guessed project from the repo's own name, and a hand-added link renames without counting a publish", async () => {
    await call(report, 'POST', '/api/v1/report', { key, body: { ...agent, project: '.wt-copy', artifacts: [guide] } });
    await add([{ ...guide, agentId: agent.agentId, project: 'Game', projectKnown: true }]);
    expect((await list())[0]).toMatchObject({ project: 'Game', publishes: ['v1'] });
    await add([{ url: URL_, title: 'Field Guide', added: true, at: '2026-12-15T10:00:00.000Z' }]);
    expect((await list())[0]).toMatchObject({ title: 'Field Guide', project: 'Game', publishes: ['v1'], updatedAt: guide.at });
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  type AgentDetailResponse,
  type CreateKeyResponse,
  type FeedbackInboxResponse,
  type FeedbackListResponse,
  type InboxResponse,
  type LoopRunResponse,
  type ReleaseCreateResponse,
  type ReleaseLoopResponse,
  type ReleaseMoveResponse,
  type Feedback,
  type FeedbackLinkTasksResponse,
  type ReleaseNoteDeleteResponse,
  type ReleaseNotesListResponse,
  type ReleaseNotesResponse,
  type RespondFeedbackResponse,
  type TaskWriteResponse,
  instructionsFor,
  type ReleasePlan,
  type ReleaseRequestResponse,
  type ReleaseCancelResponse,
  type IncomingReleasesResponse,
  type ReleaseProgressResponse,
  type ReleaseSettingsResponse,
  type ReleasesResponse,
  DEFAULT_RELEASE_SETTINGS,
  feedbackStatusLabel,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { agent } from '../src/handlers/read';
import { feedbackInbox, feedbackList, feedbackStatus, respondFeedback } from '../src/handlers/feedback';
import { LINKS_KEPT, linkFeedbackTasks } from '../src/handlers/feedbackTasks';
import { importTasks, saveTask, taskId } from '../src/handlers/tasks';
import { listLoops, startLoopRun } from '../src/handlers/loops';
import { ackMessage, inbox } from '../src/handlers/messages';
import { addReleaseNotes, addReleaseScreenshot, cancelReleaseRequest, createRelease, setReleaseLoop, deleteRelease, deleteReleaseNote, listReleaseNotes, listReleases, listReleaseSettings, moveReleases, listIncomingReleases, postReleaseProgress, releasePlan, releaseScreenshot, requestRelease, saveReleaseSettings } from '../src/handlers/releases';
import { saveReleaseInstruction } from '../src/handlers/releaseInstructions';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryMediaStore } from '../src/store/media';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';

let clock: Date;
let ctx: Ctx;
let key: string;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

function upload(id: string, bytes = PNG, contentType = 'image/png') {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https', 'x-agent-manager-key': key, 'content-type': contentType });
  const req: Req = { method: 'POST', url: `https://manager.test/api/v1/releases/screenshot?id=${id}&name=title.png`, headers, body: '', raw: bytes };
  return guarded(addReleaseScreenshot, () => {})(req, ctx);
}

function call(handler: Handler, method: string, path: string, opts: { body?: unknown; key?: string; owner?: boolean; noWriteHeader?: boolean } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    if (method === 'POST' && !opts.noWriteHeader) headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  return guarded(handler, () => {})(req, ctx);
}

const send = (body: Record<string, unknown> = {}, withKey = key) =>
  call(createRelease, 'POST', '/api/v1/releases', {
    key: withKey,
    body: {
      agentId: SESSION,
      version: 'v0.20.0',
      url: 'https://github.com/example/vanworld/releases/tag/v0.20.0',
      title: 'The Winter Update',
      notes: '- Snow\n- Beaverlogger has **gold** teeth',
      comment: 'Try the new level first.',
      ...body,
    },
  });

const list = async (path = '/api/v1/releases') => (await call(listReleases, 'GET', path, { owner: true })).body as ReleasesResponse;

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-11-16T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER }, releaseMedia: new MemoryMediaStore() };
  const res = await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } });
  key = (res.body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', {
    key,
    body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaverlogger', project: 'Twisted Vanworld', state: 'idle' },
  });
});

describe('releases', () => {
  it('stores a release with the agent, PC and game, lists it and notes it on the agent', async () => {
    const res = await send({ links: [{ label: 'Windows build', url: 'https://example.com/win.zip' }, 'https://store.example.com/vanworld'] });
    expect(res.status).toBe(201);
    const body = res.body as ReleaseCreateResponse;
    expect(body.updated).toBe(false);
    expect(body.stored).toMatchObject({
      agentId: SESSION,
      agentName: 'Beaverlogger',
      project: 'Twisted Vanworld',
      machine: 'pc',
      version: 'v0.20.0',
      title: 'The Winter Update',
      comment: 'Try the new level first.',
      keyName: 'pc-studio',
      links: [
        { label: 'Windows build', url: 'https://example.com/win.zip' },
        { label: 'store.example.com', url: 'https://store.example.com/vanworld' },
      ],
    });
    expect(body.releaseUrl).toBe(`https://manager.test/releases?id=${body.stored.id}`);

    expect((await list()).releases.map((r) => r.version)).toEqual(['v0.20.0']);
    const detail = (await call(agent, 'GET', `/api/v1/agent?id=${encodeURIComponent(SESSION)}`, { owner: true })).body as AgentDetailResponse;
    expect(detail.events.some((e) => e.type === 'release' && e.activity === 'Released v0.20.0: The Winter Update')).toBe(true);
  });

  it('updates the same game and version instead of adding another, keeping when it was first sent', async () => {
    const first = (await send()).body as ReleaseCreateResponse;
    clock = new Date('2026-11-16T13:00:00Z');
    const res = await send({ version: 'V0.20.0', notes: '- Snow\n- Fixed the crash on load', comment: null });
    expect(res.status).toBe(200);
    const second = res.body as ReleaseCreateResponse;
    expect(second.updated).toBe(true);
    expect(second.stored.id).toBe(first.stored.id);
    expect(second.stored.createdAt).toBe('2026-11-16T12:00:00.000Z');
    expect(second.stored.updatedAt).toBe('2026-11-16T13:00:00.000Z');
    expect(second.stored.comment).toBeNull();
    expect((await list()).releases).toHaveLength(1);
  });

  it('keeps a product of a game apart from the game: its own versions, under the same game', async () => {
    const game = (await send({ version: 'v1.0.0' })).body as ReleaseCreateResponse;
    const guide = (await send({ version: 'v1.0.0', product: 'Field Guide', url: 'https://claude.ai/artifact/abc' })).body as ReleaseCreateResponse;
    expect(guide.updated).toBe(false);
    expect(guide.stored.id).not.toBe(game.stored.id);
    expect(guide.stored).toMatchObject({ project: 'Twisted Vanworld', product: 'Field Guide' });
    const again = (await send({ version: 'V1.0.0', product: 'field guide', notes: '- More bugs' })).body as ReleaseCreateResponse;
    expect(again.updated).toBe(true);
    expect(again.stored.id).toBe(guide.stored.id);
    expect((await list('/api/v1/releases?game=twisted%20vanworld')).releases).toHaveLength(2);
  });

  it('moves releases sent under a name of their own to their game, as a product of it', async () => {
    const guide = (await send({ project: 'Twisted Vanworld Field Guide', version: 'v1.0.0' })).body as ReleaseCreateResponse;
    await send({ project: 'Twisted Vanworld Field Guide', version: 'v1.1.0' });
    await send({ product: 'Field Guide', version: 'v1.1.0' });
    await send({ version: 'v0.20.0' });
    const move = (body: Record<string, unknown>, withKey = key) => call(moveReleases, 'POST', '/api/v1/releases/move', { key: withKey, body });
    expect((await move({ from: 'Twisted Vanworld Field Guide', project: 'Twisted Vanworld' }, '')).status).toBe(401);
    expect((await move({ from: 'Twisted Vanworld Field Guide' })).status).toBe(400);
    const dry = (await move({ from: 'twisted vanworld field guide', project: 'Twisted Vanworld', product: 'Field Guide', test: true })).body as ReleaseMoveResponse;
    expect(dry).toMatchObject({ test: true, moved: ['v1.0.0'], skipped: ['v1.1.0'] });
    expect((await list('/api/v1/releases?game=Twisted%20Vanworld%20Field%20Guide')).releases).toHaveLength(2);

    const done = (await move({ from: 'twisted vanworld field guide', project: 'Twisted Vanworld', product: 'Field Guide' })).body as ReleaseMoveResponse;
    expect(done).toMatchObject({ test: false, moved: ['v1.0.0'], skipped: ['v1.1.0'] });
    const moved = (await list()).releases.find((r) => r.id === guide.stored.id)!;
    expect(moved).toMatchObject({ project: 'Twisted Vanworld', product: 'Field Guide', version: 'v1.0.0' });

    // A resend finds the moved release, though its id came from the old name.
    const again = (await send({ product: 'Field Guide', version: 'v1.0.0', comment: 'Moved.' })).body as ReleaseCreateResponse;
    expect(again.updated).toBe(true);
    expect(again.stored.id).toBe(guide.stored.id);
    // The old name is free again.
    expect(((await send({ project: 'Twisted Vanworld Field Guide', version: 'v1.0.0' })).body as ReleaseCreateResponse).updated).toBe(false);
  });

  it('corrects only what a resend gives, without needing the link again', async () => {
    await send({ links: ['https://example.com/win.zip'] });
    clock = new Date('2026-11-16T13:00:00Z');
    const res = await call(createRelease, 'POST', '/api/v1/releases', {
      key,
      body: { agentId: SESSION, version: 'v0.20.0', notes: '- Snow, fixed', releasedAt: '2025-03-14' },
    });
    expect(res.status).toBe(200);
    expect((res.body as ReleaseCreateResponse).stored).toMatchObject({
      url: 'https://github.com/example/vanworld/releases/tag/v0.20.0',
      title: 'The Winter Update',
      comment: 'Try the new level first.',
      notes: '- Snow, fixed',
      releasedAt: '2025-03-14T00:00:00.000Z',
      links: [{ label: 'example.com', url: 'https://example.com/win.zip' }],
    });
    // A later resend without a date keeps it; "" and null clear.
    const again = await call(createRelease, 'POST', '/api/v1/releases', { key, body: { agentId: SESSION, version: 'v0.20.0', title: '', links: null } });
    expect((again.body as ReleaseCreateResponse).stored).toMatchObject({ releasedAt: '2025-03-14T00:00:00.000Z', title: null, links: [] });
  });

  it('needs a link the first time, and refuses a release date in the future', async () => {
    expect((await send({ url: undefined })).status).toBe(400);
    expect((await send({ releasedAt: '2026-12-25' })).status).toBe(400);
    expect((await send({ releasedAt: 'last tuesday' })).status).toBe(400);
  });

  it('orders by release date, so an old release announced today goes below newer ones', async () => {
    await send({ version: 'v0.21.0', releasedAt: '2026-10-01T00:00:00Z' });
    clock = new Date('2026-11-17T12:00:00Z');
    await send({ version: 'v0.1.0', releasedAt: '2024-01-05' });
    const { releases } = await list();
    expect(releases.map((r) => r.version)).toEqual(['v0.21.0', 'v0.1.0']);
    expect(releases[1]!.createdAt).toBe('2026-11-17T12:00:00.000Z');
  });

  it('dates a release sent before dates existed by when it was sent', async () => {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    const { releasedAt: _, ...legacy } = stored;
    await ctx.store.putRelease(legacy as typeof stored);
    expect((await list()).releases[0]!.releasedAt).toBe(stored.createdAt);
  });

  it('takes screenshots, serves them, keeps them on a resend and replaces them on request', async () => {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    const res = await upload(stored.id);
    expect(res.status).toBe(201);
    const shot = (res.body as { stored: { id: string; name: string } }).stored;
    expect(shot.name).toBe('title.png');
    expect((await upload(stored.id, Buffer.from('not a picture'))).status).toBe(415);
    expect((await upload(stored.id, PNG, 'video/mp4')).status).toBe(415);

    const served = await call(releaseScreenshot, 'GET', `/api/v1/releases/screenshot?id=${stored.id}&shot=${shot.id}`, { owner: true });
    expect(served.status).toBe(200);
    expect(served.bytes?.equals(PNG)).toBe(true);

    await send({ notes: 'fixed' });
    expect((await list()).releases[0]!.screenshots).toHaveLength(1);
    await send({ clearScreenshots: true });
    expect((await list()).releases[0]!.screenshots).toEqual([]);
    expect((await call(releaseScreenshot, 'GET', `/api/v1/releases/screenshot?id=${stored.id}&shot=${shot.id}`, { owner: true })).status).toBe(404);
    expect((await ctx.releaseMedia!.get(`${stored.id}/${shot.id}`))).toBeNull();
  });

  it('refuses a screenshot for a release that does not exist', async () => {
    expect((await upload('0'.repeat(32))).status).toBe(404);
  });

  it('lists newest first and filters by game', async () => {
    await send();
    clock = new Date('2026-11-17T12:00:00Z');
    await send({ version: 'v0.21.0' });
    clock = new Date('2026-11-18T12:00:00Z');
    await send({ version: '1.0', project: 'Other Game' });
    expect((await list()).releases.map((r) => r.version)).toEqual(['1.0', 'v0.21.0', 'v0.20.0']);
    expect((await list('/api/v1/releases?game=twisted%20vanworld')).releases.map((r) => r.version)).toEqual(['v0.21.0', 'v0.20.0']);
    const limited = await list('/api/v1/releases?limit=1');
    expect(limited.releases).toHaveLength(1);
    expect(limited.truncated).toBe(true);
  });

  it('keeps the type an agent gives, works it out from the link otherwise, and filters by it', async () => {
    expect(((await send({ type: 'Website' })).body as ReleaseCreateResponse).stored.type).toBe('website');
    // A resend without a type keeps it.
    expect(((await send({ notes: 'fixed' })).body as ReleaseCreateResponse).stored.type).toBe('website');
    await send({ version: 'guide 1.0', url: 'https://claude.ai/artifact/abc123' });
    await send({ version: 'v0.21.0' });
    expect((await send({ version: 'v0.22.0', type: 'mod' })).status).toBe(400);

    const versions = async (type: string) => (await list(`/api/v1/releases?type=${type}`)).releases.map((r) => r.version).sort();
    expect(await versions('website')).toEqual(['v0.20.0']);
    expect(await versions('artifact')).toEqual(['guide 1.0']);
    expect(await versions('game')).toEqual(['v0.21.0']);
    expect((await call(listReleases, 'GET', '/api/v1/releases?type=mod', { owner: true })).status).toBe(400);
  });

  it('with tasks=1, gives the tasks the change notes name that are on the project board', async () => {
    await send({ notes: '## Every task in this release\n\n- 1020: UFOs only in Las Vegas\n- 1031: The boss\n- Also T-7 and UTF-8 text' });
    const save = (body: Record<string, unknown>) => call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body });
    await save({ project: 'Twisted Vanworld', key: 'T-1020', title: 'UFOs only in Las Vegas', status: 'done' });
    await save({ project: 'Twisted Vanworld', key: 'T-7', title: 'Seven', status: 'doing' });
    // Another project's T-1031 isn't this release's.
    await save({ project: 'Shroomancer', key: 'T-1031', title: 'Not this one' });

    expect((await list()).tasks).toBeUndefined();
    const { tasks } = await list('/api/v1/releases?tasks=1');
    expect(tasks?.sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { project: 'Twisted Vanworld', key: 'T-1020', title: 'UFOs only in Las Vegas', status: 'done' },
      { project: 'Twisted Vanworld', key: 'T-7', title: 'Seven', status: 'doing' },
    ]);
  });

  it('refuses a missing link, a link that is not http, and an unknown agent', async () => {
    expect((await send({ url: undefined })).status).toBe(400);
    const notHttp = await send({ url: 'ftp://example.com/x' });
    expect(notHttp.status).toBe(400);
    expect((notHttp.body as { error: string }).error).toMatch(/http or https/);
    expect((await send({ links: [{ label: 'x', url: 'javascript:alert(1)' }] })).status).toBe(400);
    expect((await send({ agentId: 'pc/claude/nobody' })).status).toBe(404);
  });

  it('checks a test release without storing it', async () => {
    const res = await send({ test: true });
    expect(res.status).toBe(200);
    expect((res.body as ReleaseCreateResponse).test).toBe(true);
    expect((await list()).releases).toHaveLength(0);
  });

  it('masks secrets in what agents write', async () => {
    const res = await send({ comment: 'Uploaded with token ghp_abcdefghijklmnopqrstuvwxyz0123456789' });
    expect((res.body as ReleaseCreateResponse).stored.comment).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('lets the owner delete one, only from the site', async () => {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    expect((await call(deleteRelease, 'POST', '/api/v1/releases/delete', { owner: true, noWriteHeader: true, body: { id: stored.id } })).status).toBe(403);
    expect((await call(deleteRelease, 'POST', '/api/v1/releases/delete', { key, body: { id: stored.id } })).status).toBe(401);
    expect((await call(deleteRelease, 'POST', '/api/v1/releases/delete', { owner: true, body: { id: stored.id } })).status).toBe(200);
    expect((await list()).releases).toHaveLength(0);
  });

  it('turns playtest notes into answered feedback for the agent, In progress', async () => {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    const notes = (body: unknown, opts: { owner?: boolean; key?: string; noWriteHeader?: boolean } = { owner: true }) =>
      call(addReleaseNotes, 'POST', '/api/v1/releases/notes', { ...opts, body });
    expect((await notes({ id: stored.id, notes: ['x'] }, { key })).status).toBe(401);
    expect((await notes({ id: stored.id, notes: ['x'] }, { owner: true, noWriteHeader: true })).status).toBe(403);
    expect((await notes({ id: stored.id, notes: ['  ', ''] })).status).toBe(400);
    expect((await notes({ id: 'f'.repeat(32), notes: ['x'] })).status).toBe(404);

    const res = await notes({ id: stored.id, notes: ['Jump feels floaty\nespecially on ice', 'Music too loud in the menu'] });
    expect(res.status).toBe(201);
    const made = (res.body as ReleaseNotesResponse).feedback;
    expect(made).toHaveLength(2);
    expect(made[0]).toMatchObject({
      agentId: SESSION,
      status: 'sent',
      release: stored.id,
      group: 'v0.20.0',
      title: 'Playtest v0.20.0: Jump feels floaty',
      response: { note: 'Jump feels floaty\nespecially on ice', by: OWNER },
      keyName: 'pc-studio',
    });

    const listed = (await call(feedbackList, 'GET', '/api/v1/feedback', { owner: true })).body as FeedbackListResponse;
    expect(listed.feedback.filter((f) => f.release === stored.id)).toHaveLength(2);
    const inbox = (await call(feedbackInbox, 'GET', '/api/v1/feedback/inbox', { key })).body as FeedbackInboxResponse;
    expect(inbox.feedback.map((f) => f.response?.note).sort()).toEqual(['Jump feels floaty\nespecially on ice', 'Music too loud in the menu']);
  });

  it('holds a playtest note open for its pictures when asked to', async () => {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    const res = await call(addReleaseNotes, 'POST', '/api/v1/releases/notes', { owner: true, body: { id: stored.id, notes: ['The lake looks wrong'], draft: true } });
    const [held] = (res.body as ReleaseNotesResponse).feedback;
    expect(held).toMatchObject({ status: 'open', release: stored.id, response: null, draft: { note: 'The lake looks wrong', by: OWNER } });
    // Not sent yet: the agent has nothing to read.
    const inbox = (await call(feedbackInbox, 'GET', '/api/v1/feedback/inbox', { key })).body as FeedbackInboxResponse;
    expect(inbox.feedback.find((f) => f.id === held!.id)?.response ?? null).toBeNull();
  });

  it('lets agents read releases with a machine key', async () => {
    await send();
    const res = await call(listReleases, 'GET', '/api/v1/releases', { key });
    expect(res.status).toBe(200);
    expect((res.body as ReleasesResponse).releases).toHaveLength(1);
  });
});

describe('playtest notes when the session that released has stopped', () => {
  const S2 = 'pc/claude/s2';
  const as = (agentId: string, body: Record<string, unknown>) =>
    call(report, 'POST', '/api/v1/report', { key, body: { agentId, kind: 'claude-code', machine: 'pc', name: agentId === SESSION ? 'Beaverlogger' : 'Beaverlogger-2', project: 'Twisted Vanworld', ...body } });
  const runLoop = async (agentId: string) =>
    (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId, name: 'Dev loop' } })).body as LoopRunResponse;
  const note = async (releaseId: string, text: string) =>
    ((await call(addReleaseNotes, 'POST', '/api/v1/releases/notes', { owner: true, body: { id: releaseId, notes: [text] } })).body as ReleaseNotesResponse).feedback[0]!;
  const feedback = async (id: string) => ((await call(feedbackList, 'GET', '/api/v1/feedback', { owner: true })).body as FeedbackListResponse).feedback.find((f) => f.id === id)!;
  const loop = async () => ((await call(listLoops, 'GET', '/api/v1/loops', { key })).body as { loops: { feedbackWaiting?: string[] }[] }).loops[0]!;

  it("waits for the loop's next run, which hands it to its new session", async () => {
    const { stored: dev } = await runLoop(SESSION);
    await as(SESSION, { state: 'working', loop: dev.id });
    const { stored: release } = (await send()).body as ReleaseCreateResponse;
    await as(SESSION, { state: 'stopped' });

    const made = await note(release.id, 'The jump is floaty');
    expect(made).toMatchObject({ status: 'sent', agentId: SESSION, messageId: null });
    expect(made.delivery).toMatch(/^Waiting for the next run of the loop "Dev loop": the session is stopped/);
    expect((await loop()).feedbackWaiting).toEqual([made.id]);

    clock = new Date(clock.getTime() + 30 * 60_000);
    await as(S2, { state: 'working', turn: 'start' });
    const res = await runLoop(S2);
    const line = res.warnings.find((w) => w.includes(made.id));
    expect(line).toContain('The jump is floaty');
    expect(line).toContain('Feedback that came while this loop had no session');
    expect(await feedback(made.id)).toMatchObject({ status: 'viewed', agentId: S2, agentName: 'Beaverlogger-2' });
    expect((await loop()).feedbackWaiting).toBeUndefined();
    // Handed over once.
    expect((await runLoop(S2)).warnings.some((w) => w.includes(made.id))).toBe(false);
  });

  it('goes to the session running the loop now, as a message', async () => {
    const { stored: dev } = await runLoop(SESSION);
    await as(SESSION, { state: 'working', loop: dev.id });
    const { stored: release } = (await send()).body as ReleaseCreateResponse;
    await as(SESSION, { state: 'stopped' });
    await as(S2, { state: 'working', turn: 'start' });
    await runLoop(S2);

    const made = await note(release.id, 'Music too loud');
    expect(made).toMatchObject({ status: 'sent', agentId: S2 });
    expect(made.delivery).toMatch(/^Sent to the loop "Dev loop" \(its session Beaverlogger-2\) as a message/);
    const { messages } = (await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body as InboxResponse;
    expect(messages.find((m) => m.feedbackId === made.id)).toMatchObject({ agentId: S2 });
  });

  it('picks up notes left before, when a new session takes over the loop', async () => {
    // The session ran the loop but never reported in a run, so nothing tied it to the loop when the note came.
    await runLoop(SESSION);
    const { stored: release } = (await send()).body as ReleaseCreateResponse;
    await as(SESSION, { state: 'stopped' });
    const made = await note(release.id, 'Fog pops in');
    expect(made.delivery).toMatch(/^Not sent as a message/);

    await as(S2, { state: 'working', turn: 'start' });
    const res = await runLoop(S2);
    expect(res.warnings.some((w) => w.includes('Fog pops in'))).toBe(true);
    expect(await feedback(made.id)).toMatchObject({ status: 'viewed', agentId: S2 });
  });
});

describe('handing a release to a loop', () => {
  const S2 = 'pc/claude/s2';
  const as = (agentId: string, body: Record<string, unknown>) =>
    call(report, 'POST', '/api/v1/report', { key, body: { agentId, kind: 'claude-code', machine: 'pc', name: agentId === SESSION ? 'Beaverlogger' : 'Tasker', project: 'Twisted Vanworld', ...body } });
  const runLoop = async (agentId: string, name: string) =>
    (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId, name } })).body as LoopRunResponse;
  const note = async (releaseId: string, text: string) =>
    ((await call(addReleaseNotes, 'POST', '/api/v1/releases/notes', { owner: true, body: { id: releaseId, notes: [text] } })).body as ReleaseNotesResponse).feedback[0]!;
  const feedback = async (id: string) => ((await call(feedbackList, 'GET', '/api/v1/feedback', { owner: true })).body as FeedbackListResponse).feedback.find((f) => f.id === id)!;
  const inboxFor = async () => ((await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body as InboxResponse).messages;

  it('sends its waiting notes and every later one to the session running the loop', async () => {
    const { stored: dev } = await runLoop(SESSION, 'Dev loop');
    await as(SESSION, { state: 'working', loop: dev.id });
    const { stored: release } = (await send()).body as ReleaseCreateResponse;
    await as(SESSION, { state: 'stopped' });
    const early = await note(release.id, 'The jump is floaty');
    expect(early.delivery).toMatch(/^Waiting for the next run of the loop "Dev loop"/);

    await as(S2, { state: 'working', turn: 'start' });
    const { stored: tasks } = await runLoop(S2, 'Task loop');
    const hand = (opts: { owner?: boolean; key?: string; noWriteHeader?: boolean }) =>
      call(setReleaseLoop, 'POST', '/api/v1/releases/loop', { ...opts, body: { id: release.id, loop: tasks.id } });
    expect((await hand({ owner: true, noWriteHeader: true })).status).toBe(403);
    expect((await call(setReleaseLoop, 'POST', '/api/v1/releases/loop', { owner: true, body: { id: release.id, loop: 'nope' } })).status).toBe(400);
    const res = await hand({ owner: true });
    expect(res.status).toBe(200);
    const body = res.body as ReleaseLoopResponse;
    expect(body.moved).toBe(1);
    expect(body.release.loop).toEqual({ id: tasks.id, name: 'Task loop' });
    // The sender stays who sent it.
    expect(body.release.agentId).toBe(SESSION);

    expect(await feedback(early.id)).toMatchObject({ agentId: S2, loop: { id: tasks.id, name: 'Task loop' }, status: 'sent' });
    expect((await feedback(early.id)).delivery).toMatch(/^Sent to the loop "Task loop" \(its session Tasker\) as a message/);
    expect((await inboxFor()).find((m) => m.feedbackId === early.id)).toMatchObject({ agentId: S2 });

    const later = await note(release.id, 'Music too loud');
    expect(later).toMatchObject({ agentId: S2, loop: { id: tasks.id }, status: 'sent' });
    expect((await inboxFor()).find((m) => m.feedbackId === later.id)).toMatchObject({ agentId: S2 });

    // The Dev loop, back in a new session, leaves the Task loop's notes alone.
    clock = new Date(clock.getTime() + 30 * 60_000);
    await as('pc/claude/s3', { state: 'working', turn: 'start' });
    expect((await runLoop('pc/claude/s3', 'Dev loop')).warnings.some((w) => w.includes(early.id))).toBe(false);

    // Sent again, the release stays the loop's.
    await send({ notes: 'Fixed the floaty jump' });
    expect((await list()).releases[0]!.loop).toEqual({ id: tasks.id, name: 'Task loop' });
  });

  it("waits for the loop's next run when its session is stopped, and works with a machine key", async () => {
    const { stored: release } = (await send()).body as ReleaseCreateResponse;
    await as(S2, { state: 'working', turn: 'start' });
    const { stored: tasks } = await runLoop(S2, 'Task loop');
    await as(S2, { state: 'stopped' });
    const res = await call(setReleaseLoop, 'POST', '/api/v1/releases/loop', { key, body: { id: release.id, loop: tasks.id } });
    expect(res.status).toBe(200);

    const made = await note(release.id, 'Fog pops in');
    expect(made).toMatchObject({ agentId: S2, loop: { id: tasks.id }, messageId: null });
    expect(made.delivery).toMatch(/^Waiting for the next run of the loop "Task loop": the session is stopped/);

    clock = new Date(clock.getTime() + 30 * 60_000);
    await as('pc/claude/s4', { state: 'working', turn: 'start' });
    const run = await runLoop('pc/claude/s4', 'Task loop');
    expect(run.warnings.some((w) => w.includes('Fog pops in'))).toBe(true);
    expect(await feedback(made.id)).toMatchObject({ status: 'viewed', agentId: 'pc/claude/s4' });
  });
});

describe('release settings and the plan', () => {
  const done = (story: string, title = 'Work') =>
    call(report, 'POST', '/api/v1/report', {
      key,
      body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaverlogger', project: 'Twisted Vanworld', state: 'idle', story, result: { title, summary: '- did it' } },
    });
  const plan = async (q = 'game=Twisted%20Vanworld', withKey = false) =>
    (await call(releasePlan, 'GET', `/api/v1/releases/plan?${q}`, withKey ? { key } : { owner: true })).body as ReleasePlan;

  it('saves settings per game and a default, only as the owner', async () => {
    const values = { ...DEFAULT_RELEASE_SETTINGS, minorStories: 3 };
    expect((await call(saveReleaseSettings, 'POST', '/api/v1/releases/settings', { key, body: { game: '', values } })).status).toBe(401);
    expect((await call(saveReleaseSettings, 'POST', '/api/v1/releases/settings', { owner: true, body: { game: '', values: { ...values, time: '25:00' } } })).status).toBe(400);
    expect((await call(saveReleaseSettings, 'POST', '/api/v1/releases/settings', { owner: true, body: { game: '', values } })).status).toBe(200);
    await call(saveReleaseSettings, 'POST', '/api/v1/releases/settings', { owner: true, body: { game: 'Twisted Vanworld', values: { ...values, minorStories: 2 } } });
    let got = (await call(listReleaseSettings, 'GET', '/api/v1/releases/settings', { owner: true })).body as ReleaseSettingsResponse;
    expect(got.settings.map((r) => [r.game, r.values.minorStories])).toEqual([['', 3], ['Twisted Vanworld', 2]]);
    await call(saveReleaseSettings, 'POST', '/api/v1/releases/settings', { owner: true, body: { game: 'Twisted Vanworld', values: null } });
    got = (await call(listReleaseSettings, 'GET', '/api/v1/releases/settings', { owner: true })).body as ReleaseSettingsResponse;
    expect(got.settings.map((r) => r.game)).toEqual(['']);
  });

  it('keeps an instruction file per release, written only by the owner, and gives them with the plan', async () => {
    const save = (over: object, who: object = { owner: true }) =>
      call(saveReleaseInstruction, 'POST', '/api/v1/releases/instructions', { ...who, body: { game: 'Twisted Vanworld', name: 'Steam', text: 'Hide adventure mode.', baseRev: 0, ...over } });
    expect((await save({}, { key })).status).toBe(401);
    expect((await save({ name: '' })).status).toBe(400);
    expect((await save({ text: `Use sk-ant-api03-${'x'.repeat(60)}` })).status).toBe(400);
    expect((await save({})).status).toBe(200);
    expect((await save({ name: 'steam', text: 'Stale.' })).status).toBe(409);
    expect((await save({ name: 'steam', text: 'Hide it, and add a survey.', baseRev: 1 })).status).toBe(200);
    await save({ name: 'Local', text: 'Show all.' });
    await save({ name: 'Every release', text: 'Be kind.' });
    const files = (await plan('game=twisted%20vanworld', true)).instructions!;
    expect(files.find((f) => f.name === 'Steam')).toMatchObject({ rev: 2, text: 'Hide it, and add a survey.' });
    expect(instructionsFor(files, 'STEAM').map((f) => f.name)).toEqual(['Every release', 'Steam']);
    expect(instructionsFor(files, null)).toHaveLength(3);
    expect((await plan('game=Other')).instructions).toEqual([]);
    await save({ name: 'Steam', text: '', baseRev: 2 });
    expect((await plan()).instructions!.map((f) => f.name)).toEqual(['Local', 'Every release']);
  });

  it('counts stories finished since the last release and gives the next version', async () => {
    await call(saveReleaseSettings, 'POST', '/api/v1/releases/settings', { owner: true, body: { game: 'Twisted Vanworld', values: { ...DEFAULT_RELEASE_SETTINGS, minorStories: 2 } } });
    await done('VW-1: old work');
    clock = new Date('2026-11-17T12:00:00Z');
    await send({ version: 'v0.20.0' });
    clock = new Date('2026-11-18T12:00:00Z');
    await done('VW-2: snow');
    await done('VW-2: snow', 'More snow');
    expect(await plan()).toMatchObject({ storiesSince: 1, next: 'v0.20.1', bump: 'patch', source: 'game', last: { version: 'v0.20.0' } });
    await done('VW-3: ice');
    expect(await plan('agentId=pc%2Fclaude%2Fs1', true)).toMatchObject({ storiesSince: 2, next: 'v0.21.0', bump: 'minor' });
  });

  it('keeps counting stories for MINOR across the small releases between', async () => {
    await call(saveReleaseSettings, 'POST', '/api/v1/releases/settings', { owner: true, body: { game: 'Twisted Vanworld', values: { ...DEFAULT_RELEASE_SETTINGS, minorStories: 2 } } });
    await done('VW-1: old work');
    clock = new Date('2026-11-17T12:00:00Z');
    await send({ version: 'v0.20.0' });
    clock = new Date('2026-11-18T12:00:00Z');
    await done('VW-2: snow');
    clock = new Date('2026-11-18T13:00:00Z');
    await send({ version: 'v0.20.1' });
    expect(await plan()).toMatchObject({ storiesSince: 0, storiesSinceMinor: 1, releasesSinceMinor: 1, next: 'v0.20.2' });
    clock = new Date('2026-11-18T14:00:00Z');
    await done('VW-3: ice');
    expect(await plan()).toMatchObject({ storiesSince: 1, storiesSinceMinor: 2, next: 'v0.21.0', bump: 'minor' });
  });

  it('asks for a release now: a High task, a due plan, the same one again, and Done once a release goes out', async () => {
    const ask = (body: unknown, opts: { key?: string; owner?: boolean } = { owner: true }) => call(requestRelease, 'POST', '/api/v1/releases/request', { ...opts, body });
    expect((await ask({ game: 'Twisted Vanworld' }, { key })).status).toBe(401);
    expect((await ask({ game: '' })).status).toBe(400);
    await send({ version: 'v0.20.0' });
    expect((await plan()).due).toBe(false);

    clock = new Date('2026-11-17T12:00:00Z');
    const res = await ask({ game: 'twisted vanworld' });
    expect(res.status).toBe(201);
    const first = res.body as ReleaseRequestResponse;
    expect(first.created).toBe(true);
    expect(first.request).toMatchObject({ at: '2026-11-17T12:00:00.000Z', by: OWNER, task: 'T-1' });
    expect(first.taskUrl).toBe('https://manager.test/tasks/task?project=Twisted+Vanworld&key=T-1');
    expect(first.delivery).toMatch(/no lead loop, so a session of it was asked/);
    const task = await ctx.store.getTask(taskId('Twisted Vanworld', 'T-1'));
    expect(task).toMatchObject({ project: 'Twisted Vanworld', title: 'Release a new build', priority: 'high', status: 'new', points: 2 });
    expect(task?.body).toMatch(/agentctl release plan --game "Twisted Vanworld"/);
    expect(await plan('game=Twisted%20Vanworld', true)).toMatchObject({ due: true, requested: { task: 'T-1' } });
    expect((await plan()).why).toMatch(/asked for a release now/);
    // A guide of the game is another product: its plan isn't asked for, and its release doesn't answer it.
    expect((await plan('game=Twisted%20Vanworld&product=Field%20Guide')).requested).toBeNull();

    clock = new Date('2026-11-17T13:00:00Z');
    const again = (await ask({ game: 'Twisted Vanworld' })).body as ReleaseRequestResponse;
    expect(again).toMatchObject({ created: false, request: { task: 'T-1' } });
    expect((await ctx.store.listTasks(100)).filter((t) => t.project === 'Twisted Vanworld')).toHaveLength(1);

    await send({ version: 'v1.0.0', product: 'Field Guide', url: 'https://claude.ai/artifact/abc' });
    expect((await ctx.store.getTask(taskId('Twisted Vanworld', 'T-1')))?.status).toBe('new');
    clock = new Date('2026-11-17T14:00:00Z');
    await send({ version: 'v0.20.1' });
    expect(await ctx.store.getTask(taskId('Twisted Vanworld', 'T-1'))).toMatchObject({ status: 'done', note: 'Released v0.20.1', agentName: 'Beaverlogger' });
    expect(await plan()).toMatchObject({ due: false, requested: null });

    // Asked again later: a new task; dropping it ends the request without a release.
    clock = new Date('2026-11-18T12:00:00Z');
    expect(((await ask({ game: 'Twisted Vanworld' })).body as ReleaseRequestResponse).request.task).toBe('T-2');
    expect((await plan()).due).toBe(true);
    await call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body: { project: 'Twisted Vanworld', key: 'T-2', status: 'dropped' } });
    expect(await plan()).toMatchObject({ due: false, requested: null });
  });

  it('lists a requested release as incoming, with where it is and when it should be out, until it goes out', async () => {
    const incoming = async () => (await call(listIncomingReleases, 'GET', '/api/v1/releases/incoming', { owner: true })).body as IncomingReleasesResponse;
    const ask = () => call(requestRelease, 'POST', '/api/v1/releases/request', { owner: true, body: { game: 'Twisted Vanworld' } });
    await send({ version: 'v0.20.0' });
    expect((await incoming()).incoming).toEqual([]);

    clock = new Date('2026-11-17T12:00:00Z');
    await ask();
    let got = (await incoming()).incoming;
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ game: 'Twisted Vanworld', next: 'v0.20.1', stage: 'waiting', pickup: null, eta: null, task: { key: 'T-1', status: 'new' }, workMinutes: 30, workMeasured: false });
    expect(got[0]!.basis).toMatch(/it has no loops/);

    clock = new Date('2026-11-17T12:10:00Z');
    await call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body: { project: 'Twisted Vanworld', key: 'T-1', status: 'doing' } });
    got = (await incoming()).incoming;
    expect(got[0]).toMatchObject({ stage: 'releasing', eta: '2026-11-17T12:40:00.000Z', task: { status: 'doing', startedAt: '2026-11-17T12:10:00.000Z' } });

    clock = new Date('2026-11-17T12:50:00Z');
    await send({ version: 'v0.20.1' });
    expect((await incoming()).incoming).toEqual([]);

    // The next one is timed by the one that went out: 40 minutes from start to release.
    clock = new Date('2026-11-18T12:00:00Z');
    await ask();
    await call(saveTask, 'POST', '/api/v1/tasks', { owner: true, body: { project: 'Twisted Vanworld', key: 'T-2', status: 'doing' } });
    expect((await incoming()).incoming[0]).toMatchObject({ workMinutes: 40, workMeasured: true, eta: '2026-11-18T12:40:00.000Z' });
    expect((await call(listIncomingReleases, 'GET', '/api/v1/releases/incoming?game=Elsewhere', { owner: true })).body).toMatchObject({ incoming: [] });
  });

  it('lists a scheduled release as incoming once its time passed with stories done, until it goes out', async () => {
    const incoming = async () => (await call(listIncomingReleases, 'GET', '/api/v1/releases/incoming', { owner: true })).body as IncomingReleasesResponse;
    const values = { ...DEFAULT_RELEASE_SETTINGS, cadence: 'scheduled', days: [0, 1, 2, 3, 4, 5, 6], time: '08:00', timeZone: 'UTC' };
    await call(saveReleaseSettings, 'POST', '/api/v1/releases/settings', { owner: true, body: { game: 'Twisted Vanworld', values } });
    clock = new Date('2026-11-17T09:00:00Z');
    await send({ version: 'v0.20.0' });
    clock = new Date('2026-11-17T10:00:00Z');
    await done('VW-2: snow');
    expect((await incoming()).incoming).toEqual([]);

    clock = new Date('2026-11-18T09:00:00Z');
    const got = (await incoming()).incoming;
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ game: 'Twisted Vanworld', reason: 'scheduled', request: null, dueSince: '2026-11-18T08:00:00.000Z', next: 'v0.20.1', storiesSince: 1, task: null, stage: 'waiting' });
    expect((await plan()).why).toMatch(/1 story finished/);

    await send({ version: 'v0.20.1' });
    expect((await incoming()).incoming).toEqual([]);
  });

  it('shows what the agent on a release says: its steps, errors, retries and what blocks it, until it goes out', async () => {
    const incoming = async () => (await call(listIncomingReleases, 'GET', '/api/v1/releases/incoming', { owner: true })).body as IncomingReleasesResponse;
    const say = (body: Record<string, unknown>, opts: { key?: string; owner?: boolean } = { key }) =>
      call(postReleaseProgress, 'POST', '/api/v1/releases/progress', { ...opts, body: { agentId: SESSION, ...body } });
    clock = new Date('2026-11-17T09:00:00Z');
    await send({ version: 'v0.20.0' });
    expect((await say({ status: 'Building' }, { owner: true })).status).toBe(401);
    expect((await say({ status: '' })).status).toBe(400);
    expect((await say({ status: 'x', agentId: 'nobody' })).status).toBe(404);

    // Manual cadence, nothing asked for: a post alone makes it incoming.
    clock = new Date('2026-11-17T10:00:00Z');
    expect((await say({ status: 'Building the zip', version: 'v0.20.1' })).status).toBe(200);
    clock = new Date('2026-11-17T10:20:00Z');
    await say({ status: 'Uploading to Drive', error: 'Rate limit exceeded', retry: '22/30' });
    let got = (await incoming()).incoming;
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ game: 'Twisted Vanworld', reason: 'started', next: 'v0.20.1', stage: 'releasing', dueSince: '2026-11-17T10:00:00.000Z' });
    expect(got[0]!.progress).toMatchObject({ version: 'v0.20.1', agentName: 'Beaverlogger', blocked: null, startedAt: '2026-11-17T10:00:00.000Z' });
    expect(got[0]!.progress!.steps.map((s) => [s.status, s.error, s.retry])).toEqual([
      ['Building the zip', null, null],
      ['Uploading to Drive', 'Rate limit exceeded', '22/30'],
    ]);

    // Blocked, then cleared by the next post.
    const blocked = (await say({ status: 'Upload gave up', blocked: 'Drive refuses: over its quota' })).body as ReleaseProgressResponse;
    expect(blocked.progress.blocked).toBe('Drive refuses: over its quota');
    expect((await incoming()).incoming[0]).toMatchObject({ stage: 'blocked', eta: null });
    await say({ status: 'Uploading again' });
    expect((await incoming()).incoming[0]).toMatchObject({ stage: 'releasing', progress: { blocked: null } });

    // Announcing it ends it; the next post starts over.
    clock = new Date('2026-11-17T11:00:00Z');
    await send({ version: 'v0.20.1' });
    expect((await incoming()).incoming).toEqual([]);
    clock = new Date('2026-11-18T10:00:00Z');
    const next = (await say({ status: 'Building', version: 'v0.20.2' })).body as ReleaseProgressResponse;
    expect(next.progress).toMatchObject({ startedAt: '2026-11-18T10:00:00.000Z', steps: [{ status: 'Building' }] });
  });

  it('cancels a requested release: its task is dropped, the session on it is told, and it is no longer due or incoming', async () => {
    const cancel = (game: string, opts: { key?: string; owner?: boolean } = { owner: true }) => call(cancelReleaseRequest, 'POST', '/api/v1/releases/cancel', { ...opts, body: { game } });
    await send({ version: 'v0.20.0' });
    expect((await cancel('Twisted Vanworld')).status).toBe(404);
    clock = new Date('2026-11-17T12:00:00Z');
    await call(requestRelease, 'POST', '/api/v1/releases/request', { owner: true, body: { game: 'Twisted Vanworld' } });
    // The session takes it on: a story with the task's key moves it to In progress.
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaverlogger', project: 'Twisted Vanworld', state: 'working', story: 'T-1: Release a new build' } });
    expect((await ctx.store.getTask(taskId('Twisted Vanworld', 'T-1')))?.status).toBe('doing');

    expect((await cancel('Twisted Vanworld', { key })).status).toBe(401);
    const res = await cancel('twisted vanworld');
    expect(res.status).toBe(200);
    const body = res.body as ReleaseCancelResponse;
    expect(body.cancelled).toMatchObject({ task: 'T-1' });
    expect(body.delivery).toMatch(/Cancelled the release of Twisted Vanworld and dropped T-1\. Told Beaverlogger, which was on it/);
    expect(await ctx.store.getTask(taskId('Twisted Vanworld', 'T-1'))).toMatchObject({ status: 'dropped', note: 'Cancelled from the Releases tab' });
    expect(await plan()).toMatchObject({ due: false, requested: null });
    expect(((await call(listIncomingReleases, 'GET', '/api/v1/releases/incoming', { owner: true })).body as IncomingReleasesResponse).incoming).toEqual([]);
    const { messages } = (await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body as InboxResponse;
    expect(messages.some((m) => /Cancelled: no need to release Twisted Vanworld now/.test(m.text))).toBe(true);
    expect((await cancel('Twisted Vanworld')).status).toBe(404);
  });

  it('warns about a new release that raises the major version, or a minor one too early', async () => {
    await send({ version: 'v0.20.0' });
    clock = new Date('2026-11-17T12:00:00Z');
    expect(((await send({ version: 'v1.0.0' })).body as ReleaseCreateResponse).warnings.join(' ')).toMatch(/major version/);
    clock = new Date('2026-11-18T12:00:00Z');
    expect(((await send({ version: 'v1.1.0' })).body as ReleaseCreateResponse).warnings.join(' ')).toMatch(/minor release/);
    clock = new Date('2026-11-19T12:00:00Z');
    expect(((await send({ version: 'v1.1.1' })).body as ReleaseCreateResponse).warnings).toEqual([]);
  });
});

describe('playtest notes filed as tasks', () => {
  /** A release with one note on it; the note as stored. */
  async function noteOnRelease(text = 'The jungle highways are boring'): Promise<Feedback> {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    const res = await call(addReleaseNotes, 'POST', '/api/v1/releases/notes', { owner: true, body: { id: stored.id, notes: [text] } });
    return (res.body as ReleaseNotesResponse).feedback[0]!;
  }
  const notes = async () => (await call(listReleaseNotes, 'GET', '/api/v1/releases/notes', { owner: true })).body as ReleaseNotesListResponse;
  const addTask = async (body: Record<string, unknown>) =>
    ((await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, ...body } })).body as TaskWriteResponse).stored;
  const status = (body: Record<string, unknown>) => call(feedbackStatus, 'POST', '/api/v1/feedback/status', { key, body });
  /** The note as one sent before notes got their task: the made task gone, its link off. */
  async function forgetMadeTask(note: Feedback): Promise<Feedback> {
    for (const t of note.tasks ?? []) await ctx.store.deleteTask(taskId(t.project, t.key));
    const { tasks: _tasks, ...rest } = (await ctx.store.getFeedback(note.id))!;
    await ctx.store.putFeedback(rest);
    return rest;
  }

  it('files a note as the task that cites its id, and lists it with the task as it is now', async () => {
    const note = await noteOnRelease();
    clock = new Date('2026-11-16T13:00:00Z');
    const task = await addTask({ title: 'Jungle highways that wind', body: `## Asked\n\nThe user, playtest v0.20.0 (Feedback ${note.id.toUpperCase()}): "boring"` });

    const listed = await notes();
    expect(listed.feedback).toHaveLength(1);
    expect(listed.feedback[0]).toMatchObject({
      status: 'filed',
      updatedAt: '2026-11-16T13:00:00.000Z',
      tasks: [{ project: 'Twisted Vanworld', key: task.key, title: 'Jungle highways that wind' }],
    });
    expect(listed.feedback[0]!.history.at(-1)).toMatchObject({ status: 'filed', by: 'Beaverlogger', note: `${task.key}: Jungle highways that wind` });
    expect(listed.tasks.map((t) => [t.key, t.status])).toEqual([[task.key, 'new']]);
    // Filed is done: the agent's inbox no longer lists it; only the owner reads the notes list.
    expect(((await call(feedbackInbox, 'GET', '/api/v1/feedback/inbox', { key })).body as FeedbackInboxResponse).feedback).toEqual([]);
    expect((await call(listReleaseNotes, 'GET', '/api/v1/releases/notes', { key })).status).toBe(401);

    // Saving the task again changes nothing on the note.
    await addTask({ key: task.key, title: 'Jungle highways that wind', status: 'doing' });
    const again = await notes();
    expect(again.feedback[0]!.history).toHaveLength(listed.feedback[0]!.history.length);
    expect(again.tasks[0]!.status).toBe('doing');
  });

  it('keeps a closed note closed and still shows the task that cites it', async () => {
    const note = await noteOnRelease();
    expect((await status({ id: note.id, status: 'closed', note: 'Done in v0.21' })).status).toBe(200);
    const task = await addTask({ title: 'More bends', body: `Follows Feedback ${note.id}` });
    const listed = await notes();
    // Its made task, done with the note, stays beside it.
    expect(listed.feedback[0]).toMatchObject({ status: 'closed', tasks: [{ key: note.tasks![0]!.key, made: true }, { key: task.key }] });
    expect(listed.tasks.find((t) => t.key === note.tasks![0]!.key)?.status).toBe('done');
  });

  it('links notes cited by imported task files', async () => {
    const note = await noteOnRelease();
    await call(importTasks, 'POST', '/api/v1/tasks/import', {
      key,
      body: { project: 'Twisted Vanworld', agentId: SESSION, tasks: [{ key: 'T-801', source: 'Tasks/todo/801-jungle.md', title: 'Jungle highways weirder', body: `(Feedback ${note.id})` }] },
    });
    expect((await notes()).feedback[0]).toMatchObject({ status: 'filed', tasks: [{ key: 'T-801' }] });
  });

  it('lets the agent file a note as a task, as more than one, and close it later', async () => {
    const note = await noteOnRelease();
    expect((await status({ id: note.id, status: 'filed' })).status).toBe(400);
    expect((await status({ id: note.id, status: 'filed', task: 'T-99' })).status).toBe(404);
    const first = await addTask({ title: 'Bendier roads' });
    const second = await addTask({ title: 'Jungle set pieces' });

    const res = await status({ id: note.id, status: 'filed', task: first.key.toLowerCase(), note: 'the roads part' });
    expect(res.status).toBe(200);
    expect((res.body as { stored: Feedback }).stored).toMatchObject({ status: 'filed', tasks: [{ key: first.key }] });
    expect((res.body as { stored: Feedback }).stored.history.at(-1)!.note).toBe(`${first.key}: the roads part`);

    const both = (await status({ id: note.id, status: 'filed', task: second.key })).body as { stored: Feedback };
    expect(both.stored.tasks!.map((t) => t.key)).toEqual([first.key, second.key]);
    expect(both.stored.history.filter((s) => s.status === 'filed')).toHaveLength(1);

    expect((await status({ id: note.id, status: 'planning' })).status).toBe(409);
    expect((await status({ id: note.id, status: 'closed', note: 'Both done' })).status).toBe(200);
  });

  it('keeps the first tasks of a note cited by more than it links, so catching up again changes nothing', async () => {
    const note = await noteOnRelease('Every area gets a boss');
    const first = await ctx.store.getTask((await addTask({ title: 'Boss 0' })).id);
    for (let i = 0; i < LINKS_KEPT + 3; i++) {
      await ctx.store.putTask({ ...first!, id: taskId('Twisted Vanworld', `B-${i}`), key: `B-${i}`, title: `Boss ${i}`, body: `Asked in Feedback ${note.id}` });
    }
    const run = async () => (await call(linkFeedbackTasks, 'POST', '/api/v1/feedback/link-tasks', { key })).body as FeedbackLinkTasksResponse;
    expect((await run()).linked).toBe(1);
    expect((await notes()).feedback[0]!.tasks).toHaveLength(LINKS_KEPT);
    expect((await run()).linked).toBe(0);
  });

  it('says a note is a task already when it cites a task made before it, and links to that task', async () => {
    const old = await addTask({ title: 'Jungle highways that wind' });
    clock = new Date('2026-11-16T13:00:00Z');
    const note = await noteOnRelease();
    clock = new Date('2026-11-16T14:00:00Z');
    await addTask({ key: old.key, title: old.title, body: `Also asked in Feedback ${note.id}` });

    const [listed] = (await notes()).feedback;
    expect(listed).toMatchObject({ status: 'filed', tasks: [{ key: old.key, existing: true }] });
    expect(feedbackStatusLabel(listed!)).toBe('Task already exists');
    expect(listed!.history.at(-1)!.note).toBe(`${old.key} (a task already): Jungle highways that wind`);

    // Filed as a new task too: it reads Filed as task, with both tasks linked.
    const fresh = await addTask({ title: 'Jungle set pieces', body: `(Feedback ${note.id})` });
    const [both] = (await notes()).feedback;
    expect(both!.tasks!.map((t) => [t.key, t.existing])).toEqual([[old.key, true], [fresh.key, false]]);
    expect(feedbackStatusLabel(both!)).toBe('Filed as task');
  });

  it('tells a task the agent names apart by when it was made', async () => {
    const old = await addTask({ title: 'Bendier roads' });
    clock = new Date('2026-11-16T13:00:00Z');
    const note = await noteOnRelease();
    const res = (await status({ id: note.id, status: 'filed', task: old.key })).body as { stored: Feedback };
    expect(res.stored.tasks).toMatchObject([{ key: old.key, existing: true }]);
    expect(feedbackStatusLabel(res.stored)).toBe('Task already exists');
  });

  it('checks links made before "already a task" was kept, once', async () => {
    const old = await addTask({ title: 'Old task' });
    clock = new Date('2026-11-16T13:00:00Z');
    const note = await forgetMadeTask(await noteOnRelease());
    const newer = await addTask({ title: 'Newer task' });
    // Linked the way they were before: no existing on the links.
    const stored = (await ctx.store.getFeedback(note.id))!;
    const link = (t: { key: string; title: string }) => ({ project: 'Twisted Vanworld', key: t.key, title: t.title, at: '2026-11-16T13:00:00.000Z' });
    await ctx.store.putFeedback({ ...stored, status: 'filed', tasks: [link(old), link(newer), { ...link(old), key: 'GONE-1' }] });

    const run = async () => (await call(linkFeedbackTasks, 'POST', '/api/v1/feedback/link-tasks', { key })).body as FeedbackLinkTasksResponse;
    expect(await run()).toMatchObject({ linked: 0, filed: 0, existing: 1 });
    expect((await notes()).feedback[0]!.tasks!.map((t) => [t.key, t.existing])).toEqual([[old.key, true], [newer.key, false], ['GONE-1', undefined]]);
    expect(await run()).toMatchObject({ linked: 0, existing: 0 });
  });

  it('catches up the tasks saved before notes were linked, once', async () => {
    const note = await noteOnRelease();
    // A task stored before linking existed: straight into the store.
    const old = await addTask({ title: 'Old task' });
    await ctx.store.putTask({ ...(await ctx.store.getTask(old.id))!, body: `Asked in Feedback ${note.id}` });
    expect((await notes()).feedback[0]!.status).toBe('sent');

    const run = async () => (await call(linkFeedbackTasks, 'POST', '/api/v1/feedback/link-tasks', { key })).body as FeedbackLinkTasksResponse;
    // The task made for the note gives way to the one that cites it, and stays off.
    expect(await run()).toEqual({ notes: 1, tasks: 2, linked: 1, filed: 1, existing: 0, made: 0 });
    const [listed] = (await notes()).feedback;
    expect(listed).toMatchObject({ status: 'filed', tasks: [{ key: old.key, existing: false }], replacedTasks: [{ key: note.tasks![0]!.key, made: true }] });
    expect(await run()).toEqual({ notes: 1, tasks: 2, linked: 0, filed: 0, existing: 0, made: 0 });
  });

  it('gives a sent note its task right away, named in the message to the agent', async () => {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    const res = await call(addReleaseNotes, 'POST', '/api/v1/releases/notes', { owner: true, body: { id: stored.id, notes: ['Jump feels floaty\nespecially on ice', 'Music too loud'] } });
    const [first, second] = (res.body as ReleaseNotesResponse).feedback;
    expect(first).toMatchObject({ status: 'sent', tasks: [{ project: 'Twisted Vanworld', key: 'T-1', title: 'Jump feels floaty', made: true, existing: false }] });
    expect(second!.tasks).toMatchObject([{ key: 'T-2', title: 'Music too loud', made: true }]);

    const task = (await ctx.store.getTask(taskId('Twisted Vanworld', 'T-1')))!;
    expect(task).toMatchObject({ status: 'new', group: 'Playtest v0.20.0', agentId: null });
    expect(task.body).toContain(`(Feedback ${first!.id})`);
    expect(task.body).toContain('> Jump feels floaty\n> especially on ice');
    // The Releases tab lists it with the task as it is now: the badge.
    expect((await notes()).tasks.map((t) => [t.key, t.status])).toEqual([['T-1', 'new'], ['T-2', 'new']]);

    const { messages } = (await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body as InboxResponse;
    const text = messages.find((m) => m.feedbackId === first!.id)!.text;
    expect(text).toContain('Its task is T-1 ("Jump feels floaty") on the Tasks tab');
    expect(text).toContain('T-1-<a few words>.md');
  });

  it('gives a note held for its pictures its task when it is sent', async () => {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    const [held] = ((await call(addReleaseNotes, 'POST', '/api/v1/releases/notes', { owner: true, body: { id: stored.id, notes: ['The lake looks wrong'], draft: true } })).body as ReleaseNotesResponse).feedback;
    expect(held!.tasks).toBeUndefined();
    const sent = ((await call(respondFeedback, 'POST', '/api/v1/feedback/respond', { owner: true, body: { id: held!.id, action: 'send', note: 'The lake looks wrong' } })).body as { feedback: Feedback }).feedback;
    expect(sent).toMatchObject({ status: 'sent', tasks: [{ key: 'T-1', made: true }] });
  });

  it("gives the note's priority to its tasks: the one made for it, one filed later, and when it changes", async () => {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    const [held] = ((await call(addReleaseNotes, 'POST', '/api/v1/releases/notes', { owner: true, body: { id: stored.id, notes: ['The lake looks wrong'], draft: true } })).body as ReleaseNotesResponse).feedback;
    const prioritize = (priority: string) => call(respondFeedback, 'POST', '/api/v1/feedback/respond', { owner: true, body: { id: held!.id, action: 'priority', priority } });
    const taskNow = async (k: string) => (await ctx.store.getTask(taskId('Twisted Vanworld', k)))!;

    // Set before it's sent: its task is made with it.
    expect(((await prioritize('high')).body as RespondFeedbackResponse)).toMatchObject({ feedback: { status: 'open', priority: 'high' }, tasks: [] });
    const sent = ((await call(respondFeedback, 'POST', '/api/v1/feedback/respond', { owner: true, body: { id: held!.id, action: 'send', note: 'The lake looks wrong' } })).body as { feedback: Feedback }).feedback;
    const made = sent.tasks![0]!.key;
    expect(await taskNow(made)).toMatchObject({ priority: 'high' });

    // Changed: the open task takes it, and the answer names it.
    expect(((await prioritize('Extra high')).body as RespondFeedbackResponse)).toMatchObject({ feedback: { priority: 'extra-high' }, tasks: [made] });
    expect(await taskNow(made)).toMatchObject({ priority: 'extra-high', agentId: null });
    // The same again changes nothing.
    expect(((await prioritize('extra-high')).body as RespondFeedbackResponse).tasks).toEqual([]);

    // A task the agent files it as takes it, over the one it was added with; the made one gives way.
    const own = await addTask({ title: 'Bluer lake', priority: 'low' });
    expect((await status({ id: held!.id, status: 'filed', task: own.key })).status).toBe(200);
    expect(await taskNow(own.key)).toMatchObject({ priority: 'extra-high' });
    expect(await taskNow(made)).toMatchObject({ status: 'dropped', priority: 'extra-high' });

    // Medium, set on purpose: the open task goes back to Medium; the finished one keeps its own.
    expect(((await prioritize('normal')).body as RespondFeedbackResponse).tasks).toEqual([own.key]);
    expect((await taskNow(own.key)).priority).toBeUndefined();
    expect((await taskNow(made)).priority).toBe('extra-high');

    expect((await prioritize('whenever')).status).toBe(400);
    expect((await call(respondFeedback, 'POST', '/api/v1/feedback/respond', { key, body: { id: held!.id, action: 'priority', priority: 'high' } })).status).toBe(401);
  });

  it("moves the note's task with it: implementing starts it, closed finishes it", async () => {
    const note = await noteOnRelease();
    const made = note.tasks![0]!.key;
    const taskNow = async () => (await ctx.store.getTask(taskId('Twisted Vanworld', made)))!;
    await status({ id: note.id, status: 'planning' });
    expect((await taskNow()).status).toBe('new');
    await status({ id: note.id, status: 'implementing', note: 'bending the roads' });
    expect(await taskNow()).toMatchObject({ status: 'doing', agentName: 'Beaverlogger', agentId: null });
    expect((await taskNow()).history.at(-1)).toMatchObject({ status: 'doing', by: 'Beaverlogger' });
    const res = (await status({ id: note.id, status: 'closed', note: 'Bendier in v0.21' })).body as { stored: Feedback };
    expect(res.stored).toMatchObject({ status: 'closed', tasks: [{ key: made, made: true }] });
    expect(await taskNow()).toMatchObject({ status: 'done', note: 'Bendier in v0.21' });
  });

  it('drops the made task when the agent files the note as its own, unless someone worked on it', async () => {
    const note = await noteOnRelease();
    const made = note.tasks![0]!.key;
    await status({ id: note.id, status: 'implementing' });
    const own = await addTask({ title: 'Winding jungle highways', body: `## Asked\n\n(Feedback ${note.id})` });
    const [listed] = (await notes()).feedback;
    expect(listed).toMatchObject({ status: 'filed', tasks: [{ key: own.key }], replacedTasks: [{ key: made }] });
    expect(await ctx.store.getTask(taskId('Twisted Vanworld', made))).toMatchObject({ status: 'dropped', note: `The note was filed as ${own.key} instead` });
    // Catching up never links it again, though it cites the note.
    const caught = (await call(linkFeedbackTasks, 'POST', '/api/v1/feedback/link-tasks', { key })).body as FeedbackLinkTasksResponse;
    expect(caught).toMatchObject({ linked: 0, made: 0 });
    expect((await notes()).feedback[0]!.tasks!.map((t) => t.key)).toEqual([own.key]);

    // One an agent took on itself stays beside the new one.
    const other = await noteOnRelease('The fog pops in');
    const otherMade = other.tasks![0]!.key;
    await addTask({ key: otherMade, status: 'doing' });
    const res = (await status({ id: other.id, status: 'filed', task: own.key })).body as { stored: Feedback };
    expect(res.stored.tasks!.map((t) => t.key)).toEqual([otherMade, own.key]);
    expect((await ctx.store.getTask(taskId('Twisted Vanworld', otherMade)))!.status).toBe('doing');
  });

  it('files a note as the task made for it when the agent says so', async () => {
    const note = await noteOnRelease();
    const made = note.tasks![0]!.key;
    const res = (await status({ id: note.id, status: 'filed', task: made })).body as { stored: Feedback };
    expect(res.stored).toMatchObject({ status: 'filed', tasks: [{ key: made, made: true }] });
    expect(feedbackStatusLabel(res.stored)).toBe('Filed as task');
    expect(res.stored.history.at(-1)!.note).toBe(`${made}: The jungle highways are boring`);
  });

  it('links a task made for a note back to it as its own when the note lost the link, and no stray second one', async () => {
    const note = await noteOnRelease();
    const made = note.tasks![0]!;
    // A catch-up cut short: the task stored, the note not.
    const { tasks: _t, ...lost } = (await ctx.store.getFeedback(note.id))!;
    await ctx.store.putFeedback(lost);
    const madeTask = (await ctx.store.getTask(taskId('Twisted Vanworld', made.key)))!;
    await ctx.store.putTask({ ...madeTask, id: taskId('Twisted Vanworld', 'T-77'), key: 'T-77' });
    const res = (await call(linkFeedbackTasks, 'POST', '/api/v1/feedback/link-tasks', { key })).body as FeedbackLinkTasksResponse;
    expect(res).toMatchObject({ linked: 1, filed: 0, made: 0 });
    expect((await notes()).feedback[0]).toMatchObject({ status: 'sent', tasks: [{ key: made.key, made: true }] });
  });

  it('gives each note still being worked on a task when catching up, once', async () => {
    const working = await forgetMadeTask(await noteOnRelease('Bendier roads'));
    await status({ id: working.id, status: 'implementing' });
    const done = await forgetMadeTask(await noteOnRelease('Louder horns'));
    await status({ id: done.id, status: 'closed', note: 'Louder in v0.21' });
    const run = async () => (await call(linkFeedbackTasks, 'POST', '/api/v1/feedback/link-tasks', { key })).body as FeedbackLinkTasksResponse;
    expect(await run()).toMatchObject({ linked: 0, made: 1 });
    const listed = await notes();
    const got = listed.feedback.find((f) => f.id === working.id)!;
    expect(got).toMatchObject({ status: 'implementing', tasks: [{ made: true }] });
    expect(listed.tasks.find((t) => t.key === got.tasks![0]!.key)?.status).toBe('doing');
    expect(listed.feedback.find((f) => f.id === done.id)!.tasks).toBeUndefined();
    expect(await run()).toMatchObject({ linked: 0, made: 0 });
  });
});

describe('taking back a playtest note', () => {
  const S2 = 'pc/claude/s2';
  const as = (agentId: string, body: Record<string, unknown>) =>
    call(report, 'POST', '/api/v1/report', { key, body: { agentId, kind: 'claude-code', machine: 'pc', name: agentId === SESSION ? 'Beaverlogger' : 'Beaverlogger-2', project: 'Twisted Vanworld', ...body } });
  const runLoop = async (agentId: string) =>
    (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId, name: 'Dev loop' } })).body as LoopRunResponse;
  const note = async (releaseId: string, text: string, draft = false) =>
    ((await call(addReleaseNotes, 'POST', '/api/v1/releases/notes', { owner: true, body: { id: releaseId, notes: [text], ...(draft ? { draft: true } : {}) } })).body as ReleaseNotesResponse).feedback[0]!;
  const remove = (id: string, opts: { owner?: boolean; key?: string; noWriteHeader?: boolean } = { owner: true }) =>
    call(deleteReleaseNote, 'POST', '/api/v1/releases/notes/delete', { ...opts, body: { id } });
  const pending = async () => ((await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body as InboxResponse).messages;
  const deliver = async () => {
    for (const m of await pending()) await call(ackMessage, 'POST', '/api/v1/inbox/ack', { key, body: { id: m.id, machine: 'pc', status: 'delivered' } });
  };
  const notes = async () => ((await call(listReleaseNotes, 'GET', '/api/v1/releases/notes', { owner: true })).body as ReleaseNotesListResponse).feedback;
  const loop = async () => ((await call(listLoops, 'GET', '/api/v1/loops', { key })).body as { loops: { feedbackWaiting?: string[]; comments: { text: string }[] }[] }).loops[0]!;

  it('deletes a note the agent read and tells it to drop it, and the task it filed', async () => {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    const made = await note(stored.id, 'The jungle highways are boring\nand flat');
    await deliver();
    const task = ((await call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, title: 'Winding highways', body: `(Feedback ${made.id})` } })).body as TaskWriteResponse).stored;

    expect((await remove(made.id, { key })).status).toBe(401);
    expect((await remove(made.id, { owner: true, noWriteHeader: true })).status).toBe(403);
    expect((await remove('nope')).status).toBe(400);
    expect((await remove('00000000-0000-0000-0000-000000000000')).status).toBe(404);

    const res = await remove(made.id);
    expect(res.status).toBe(200);
    expect((res.body as ReleaseNoteDeleteResponse).told).toMatch(/^Beaverlogger is told it was posted by mistake, as a message/);
    expect(await notes()).toEqual([]);
    const [told, ...more] = await pending();
    expect(more).toEqual([]);
    expect(told).toMatchObject({ agentId: SESSION, from: OWNER });
    expect(told!.text).toContain('posted here by mistake');
    expect(told!.text).toContain(`Twisted Vanworld v0.20.0 (${made.id})`);
    expect(told!.text).toContain(`You filed it as ${task.key}: drop that task`);
    // The made task gave way to the agent's own when that was filed: nothing more to drop.
    expect((res.body as ReleaseNoteDeleteResponse).told).not.toContain('Its task');
    expect(told!.text).toContain('> The jungle highways are boring\n> and flat');
    // Gone: a second delete finds nothing.
    expect((await remove(made.id)).status).toBe(404);
  });

  it("withdraws a note whose message hasn't been collected yet, without a word to the agent", async () => {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    const made = await note(stored.id, 'Music too loud');
    expect((await pending()).map((m) => m.feedbackId)).toEqual([made.id]);
    const res = await remove(made.id);
    expect((res.body as ReleaseNoteDeleteResponse).told).toBe("It hadn't reached the agent yet, so it was withdrawn. Its task T-1 is dropped.");
    expect(await ctx.store.getTask(taskId('Twisted Vanworld', 'T-1'))).toMatchObject({ status: 'dropped', note: 'Playtest note deleted: posted on the wrong release' });
    expect(await pending()).toEqual([]);
  });

  it('deletes a note held open for its pictures', async () => {
    const { stored } = (await send()).body as ReleaseCreateResponse;
    const held = await note(stored.id, 'The lake looks wrong', true);
    expect((await remove(held.id)).body).toMatchObject({ told: "It hadn't reached the agent yet, so it was withdrawn." });
    expect(await pending()).toEqual([]);
    expect(await notes()).toEqual([]);
  });

  it("takes a note off its loop's waiting list", async () => {
    const { stored: dev } = await runLoop(SESSION);
    await as(SESSION, { state: 'working', loop: dev.id });
    const { stored: release } = (await send()).body as ReleaseCreateResponse;
    await as(SESSION, { state: 'stopped' });
    const made = await note(release.id, 'Fog pops in');
    expect((await loop()).feedbackWaiting).toEqual([made.id]);

    expect((await remove(made.id)).body).toMatchObject({ told: "It hadn't reached the agent yet, so it was withdrawn. Its task T-1 is dropped." });
    expect((await loop()).feedbackWaiting ?? []).toEqual([]);
    clock = new Date(clock.getTime() + 30 * 60_000);
    await as(S2, { state: 'working', turn: 'start' });
    expect((await runLoop(S2)).warnings.some((w) => w.includes('Fog pops in'))).toBe(false);
  });

  it('tells the loop at its next run when the session that read it has stopped', async () => {
    const { stored: dev } = await runLoop(SESSION);
    await as(SESSION, { state: 'working', loop: dev.id });
    const { stored: release } = (await send()).body as ReleaseCreateResponse;
    const made = await note(release.id, 'Jump is floaty');
    await deliver();
    await as(SESSION, { state: 'stopped' });

    const res = await remove(made.id);
    expect((res.body as ReleaseNoteDeleteResponse).told).toBe('The loop "Dev loop" is told it was posted by mistake at its next run. Its task T-1 is dropped.');
    expect((await loop()).comments.at(-1)?.text).toContain('posted here by mistake');
  });
});

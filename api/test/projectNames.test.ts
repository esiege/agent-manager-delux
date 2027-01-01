import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  type CreateKeyResponse,
  type HeartbeatResponse,
  type Loop,
  type ProjectNamesResponse,
  type ProjectRenameCheck,
  type ProjectRenameProgress,
  type Release,
  type Task,
  type TaskProject,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { addConnectorInventory, connectorUseId } from '../src/handlers/connectors';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { loopNamed } from '../src/handlers/loops';
import { forgetProjectName, listProjectNames, renameProject, stepProjectRename, withProjectNames } from '../src/handlers/projectNames';
import { taskProjectId } from '../src/handlers/taskProjects';
import { listTasks, taskId, taskItem } from '../src/handlers/tasks';
import { guarded, ok, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryMediaStore } from '../src/store/media';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
let clock: Date;
let ctx: Ctx;
let key: string;

/** As index.ts calls a handler: with the renamed projects turned into their new names. */
function call(handler: Handler, method: string, path: string, opts: { body?: unknown; key?: string } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  else {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    if (method === 'POST') headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  return guarded(withProjectNames(handler), () => {})(req, ctx);
}

const names = async () => (await call(listProjectNames, 'GET', '/api/v1/projects/names')).body as ProjectNamesResponse;
const rename = (from: string, to: string | null, extra: object = {}) => call(renameProject, 'POST', '/api/v1/projects/names', { body: { from, to, ...extra } });
const check = async (from: string, to: string | null) => (await rename(from, to, { check: true })).body as ProjectRenameCheck;
const step = async () => {
  clock = new Date(clock.getTime() + 4000);
  const res = await call(stepProjectRename, 'POST', '/api/v1/projects/names/step', { body: {} });
  expect(res.status).toBe(200);
  return res.body as ProjectRenameProgress;
};
async function whole(from: string, to: string | null, extra: object = {}): Promise<ProjectRenameProgress> {
  expect((await rename(from, to, extra)).body).toMatchObject({ job: { from } });
  for (let i = 0; i < 12; i++) {
    const p = await step();
    if (!p.job) return p;
  }
  throw new Error('The rename never ended');
}

const at = '2026-12-20T10:00:00.000Z';
const task = (project: string, k: string, extra: object = {}) =>
  ctx.store.putTask({ id: taskId(project, k), project, key: k, title: `${k} of ${project}`, body: null, bodyChars: 0, status: 'new', type: null, history: [], createdAt: `${at}${project}`, updatedAt: at, ...extra } as unknown as Task);
const loop = (project: string, id: string, name: string, extra: object = {}) =>
  ctx.store.putLoop({ id, name, project, agentId: 'pc/claude/s1', agentName: `${project}-3f2a`, machine: 'pc', runs: [], comments: [], updatedAt: at, ...extra } as unknown as Loop);
const board = (project: string, extra: object = {}) =>
  ctx.store.putTaskProject({ id: taskProjectId(project), project, comments: [], reviews: [], updatedAt: at, ...extra } as unknown as TaskProject);
const tasks = async (project: string) => (await ctx.store.findProjectDocs('tasks', project)) as unknown as Task[];

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-21T20:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER }, media: new MemoryMediaStore() };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { body: { name: 'pc' } })).body as CreateKeyResponse).secret;
});

describe('renaming a project', () => {
  it('moves its tasks, loops, releases and board to the new name, with their files and commits', async () => {
    await task('Old', 'T-1', { related: ['T-2'], media: [{ id: 'm1', contentType: 'image/png', kind: 'image', bytes: 3, name: 'a.png', at }] });
    await task('Old', 'T-2');
    await ctx.media!.put(`${taskId('Old', 'T-1')}/m1`, Buffer.from('png'), 'image/png');
    await ctx.store.putTaskCommits({ id: taskId('Old', 'T-1'), project: 'Old', key: 'T-1', commits: [], updatedAt: at });
    await loop('Old', 'loop1', 'Dev loop', { lead: true });
    await ctx.store.putRelease({ id: 'r1', project: 'Old', agentName: 'Old-3f2a', version: 'v1', createdAt: at, updatedAt: at } as unknown as Release);
    const old = taskProjectId('Old');
    await board('Old', { chats: [{ id: 'c1', title: 'Hi', updatedAt: at, messages: [{ id: 'q1', role: 'user', text: 'long', at, long: { id: 'l1', chars: 9 }, media: [{ id: 'p1', contentType: 'image/png' }] }] }] });
    await ctx.media!.put(`chat-${old}/p1`, Buffer.from('pic'), 'image/png');
    await ctx.media!.put(`chat-${old}/text-l1`, Buffer.from('the whole'), 'text/plain');

    const done = await whole('Old', 'New');
    expect(done.moved).toBeGreaterThan(4);

    expect(await tasks('Old')).toEqual([]);
    const moved = await tasks('New');
    expect(moved.map((t) => [t.id, t.key]).sort()).toEqual([[taskId('New', 'T-1'), 'T-1'], [taskId('New', 'T-2'), 'T-2']].sort());
    expect((await ctx.media!.get(`${taskId('New', 'T-1')}/m1`))?.bytes.toString()).toBe('png');
    expect(await ctx.media!.get(`${taskId('Old', 'T-1')}/m1`)).toBeNull();
    expect(await ctx.store.getTaskCommits(taskId('New', 'T-1'))).toMatchObject({ project: 'New' });
    expect(await ctx.store.getTaskCommits(taskId('Old', 'T-1'))).toBeNull();
    // The loop keeps its id, and is found by its name.
    expect(await ctx.store.getLoop('loop1')).toMatchObject({ project: 'New', agentName: 'New-3f2a', lead: true });
    expect((await loopNamed(ctx, 'New', 'x', 'Dev loop')).id).toBe('loop1');
    expect(await ctx.store.getRelease('r1')).toMatchObject({ project: 'New' });
    expect((await ctx.store.getTaskProject(taskProjectId('New')))?.chats).toHaveLength(1);
    expect((await ctx.media!.get(`chat-${taskProjectId('New')}/text-l1`))?.bytes.toString()).toBe('the whole');
    expect(await ctx.media!.get(`chat-${taskProjectId('New')}/p1`)).not.toBeNull();
    expect(await ctx.store.getTaskProject(old)).toBeNull();
    const after = await names();
    expect(after.names.map((n) => n.name)).toEqual(['New']);
    expect(after).toMatchObject({ job: null, rules: [{ from: 'Old', to: 'New' }] });
  });

  it('turns the old name into the new one in what comes in, and tells PCs', async () => {
    await whole('Old', 'New');
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: 'pc/claude/s1', kind: 'claude-code', machine: 'pc', name: 'old-3f2a', project: 'old' } });
    expect(await ctx.store.getAgent('pc/claude/s1')).toMatchObject({ project: 'New', name: 'New-3f2a' });
    await task('New', 'T-1');
    const listed = (await call(listTasks, 'GET', '/api/v1/tasks?project=Old', { key })).body as { tasks: Task[] };
    expect(listed.tasks).toHaveLength(1);
    const beat = (await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [] } })).body as HeartbeatResponse;
    expect(beat.projectNames).toEqual([{ from: 'Old', to: 'New' }]);
    // Until the rule is dropped.
    expect((await call(forgetProjectName, 'POST', '/api/v1/projects/names/forget', { body: { from: 'old' } })).body).toEqual({ rules: [] });
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: 'pc/claude/s2', kind: 'claude-code', machine: 'pc', name: 'x', project: 'Old' } });
    expect(await ctx.store.getAgent('pc/claude/s2')).toMatchObject({ project: 'Old' });
  });

  it('leaves bodies without a project as they came', async () => {
    await whole('Old', 'New');
    const seen: Req[] = [];
    const see: Handler = async (req) => (seen.push(req), ok({}));
    await call(see, 'POST', '/api/v1/x', { body: { title: 'about "project" Old' } });
    await call(see, 'POST', '/api/v1/x', { body: { project: 'Old', title: 'Old' } });
    expect(seen.map((r) => JSON.parse(r.body))).toEqual([{ title: 'about "project" Old' }, { project: 'New', title: 'Old' }]);
  });

  it('follows a second rename, and one back', async () => {
    await task('A', 'T-1');
    await whole('A', 'B');
    await whole('B', 'C');
    expect((await names()).rules.map((r) => [r.from, r.to])).toEqual([['A', 'C'], ['B', 'C']]);
    await whole('C', 'A');
    expect((await names()).rules.map((r) => [r.from, r.to])).toEqual([['B', 'A'], ['C', 'A']]);
    expect((await tasks('A')).map((t) => t.id)).toEqual([taskId('A', 'T-1')]);
  });

  it('changes only the letters’ case', async () => {
    await task('shroom', 'T-1');
    await task('Shroom', 'T-2');
    expect(await check('shroom', 'Shroom')).toMatchObject({ merge: false, problems: [] });
    await whole('shroom', 'Shroom');
    expect((await tasks('Shroom')).map((t) => t.project)).toEqual(['Shroom', 'Shroom']);
  });

  it('goes on after a step that stopped halfway', async () => {
    for (let i = 1; i <= 40; i++) await task('Old', `T-${i}`);
    await rename('Old', 'New');
    const real = ctx.store.deleteProjectDoc.bind(ctx.store);
    let n = 0;
    const cut = vi.spyOn(ctx.store, 'deleteProjectDoc').mockImplementation((c, d) => (++n > 5 ? Promise.reject(new Error('cut off')) : real(c, d)));
    clock = new Date(clock.getTime() + 4000);
    expect((await call(stepProjectRename, 'POST', '/api/v1/projects/names/step', { body: {} })).status).toBe(500);
    cut.mockRestore();
    expect((await names()).job).toMatchObject({ from: 'Old' });
    for (let i = 0; i < 6 && (await step()).job; i++);
    expect(await tasks('Old')).toEqual([]);
    expect(new Set((await tasks('New')).map((t) => t.key)).size).toBe(40);
    expect(await tasks('New')).toHaveLength(40);
  });

  it('refuses names it can’t use, and a second rename meanwhile', async () => {
    for (const to of ['', 'Shared', '(no project)', 'x'.repeat(121), 'Old']) expect((await rename('Old', to)).status).toBe(400);
    await rename('Old', 'New');
    expect((await rename('Other', 'New')).status).toBe(409);
    expect((await call(renameProject, 'POST', '/api/v1/projects/names', { key, body: { from: 'a', to: 'b' } })).status).toBeGreaterThanOrEqual(401);
  });
});

describe('making two names one', () => {
  it('asks first, keeps the spelling in use, and gives tasks with a taken key a new one', async () => {
    await task('Game', 'T-1');
    await task('Game', 'T-2');
    await task('game-old', 'T-2', { dependsOn: ['T-3'] });
    await task('game-old', 'T-3', { related: ['T-2'] });
    await loop('Game', 'l1', 'Lead loop', { lead: true });
    await loop('game-old', 'l2', 'Dev loop', { lead: true, queue: [{ key: 'T-2', by: 'owner', at }] });
    await board('Game', { comments: [{ id: 'a', text: 'x', at }] });
    await board('game-old', { comments: [{ id: 'b', text: 'y', at }], releaseRequest: { task: 'T-2' } });
    expect(await check('game-old', 'GAME')).toEqual({ from: 'game-old', to: 'Game', merge: true, problems: [], rekeyed: ['T-2 becomes T-4'] });
    expect((await rename('game-old', 'Game')).status).toBe(409);
    await whole('game-old', 'Game', { merge: true });
    const all = new Map((await tasks('Game')).map((t) => [t.key, t]));
    expect([...all.keys()].sort()).toEqual(['T-1', 'T-2', 'T-3', 'T-4']);
    expect(all.get('T-4')).toMatchObject({ id: taskId('Game', 'T-4'), title: 'T-2 of game-old', dependsOn: ['T-3'], history: [{ note: 'Was T-2 in game-old' }] });
    expect(all.get('T-3')).toMatchObject({ related: ['T-4'] });
    expect(all.get('T-2')).toMatchObject({ title: 'T-2 of Game' });
    // Links from before find them.
    for (const k of ['T-2', 'T-3']) {
      const res = await call(taskItem, 'GET', `/api/v1/tasks/item?id=${taskId('game-old', k)}`);
      expect(res.body).toMatchObject({ task: { title: `${k} of game-old` } });
    }
    expect((await call(taskItem, 'GET', '/api/v1/tasks/item?id=0000')).status).toBe(404);
    expect(await ctx.store.getLoop('l2')).toMatchObject({ project: 'Game', lead: false, queue: [{ key: 'T-4' }] });
    expect(await ctx.store.getTaskProject(taskProjectId('Game'))).toMatchObject({ comments: [{ id: 'a' }, { id: 'b' }], releaseRequest: { task: 'T-4' } });
  });

  it('finds a free key for a task whose key was taken meanwhile', async () => {
    await task('Game', 'T-1');
    await task('old', 'T-2');
    await rename('old', 'Game', { merge: true });
    await task('Game', 'T-2', { title: 'added meanwhile' });
    for (let i = 0; i < 8 && (await step()).job; i++);
    expect((await tasks('Game')).map((t) => [t.key, t.title]).sort()).toEqual([['T-1', 'T-1 of Game'], ['T-2', 'added meanwhile'], ['T-3', 'T-2 of old']]);
  });

  it('says when both have a loop of one name', async () => {
    await loop('Game', 'l1', 'Dev loop');
    await loop('old', 'l2', 'dev loop');
    expect((await check('old', 'Game')).problems).toHaveLength(1);
    expect((await rename('old', 'Game', { merge: true })).status).toBe(409);
  });

  it('keeps both of a release they each had, and adds up connector days', async () => {
    for (const p of ['Game', 'old']) {
      await ctx.store.putRelease({ id: `r-${p}`, project: p, version: 'v1', createdAt: at, updatedAt: at } as unknown as Release);
      await ctx.store.putConnectorUseDays([{ id: connectorUseId('2026-12-20', 'skill:a', p, 'pc'), day: '2026-12-20', kind: 'skill', name: 'a', key: 'skill:a', project: p, machine: 'pc', calls: 2, sessions: [p], agents: [], loops: [], lastAt: at }]);
    }
    await ctx.store.putProjectSettings([{ project: 'Game', values: { a: 1 } }, { project: 'old', values: { a: 2 } }] as never);
    await whole('old', 'Game', { merge: true });
    expect(await ctx.store.getRelease('r-old')).toMatchObject({ project: 'Game', product: 'old' });
    expect((await ctx.store.getRelease('r-Game'))?.product).toBeUndefined();
    const days = await ctx.store.findProjectDocs('connectorUse', 'Game');
    expect(days).toMatchObject([{ calls: 4, sessions: ['Game', 'old'] }]);
    expect(await ctx.store.getProjectSettings()).toEqual([{ project: 'Game', values: { a: 1 } }]);
  });
});

describe('removing a stray name', () => {
  it('keeps what sessions did under no project, and lets nothing back in', async () => {
    const body = { agentId: 'pc/claude/s1', kind: 'claude-code', machine: 'pc', name: 'w-3f2a', project: 'w' };
    await call(report, 'POST', '/api/v1/report', { key, body });
    await call(addConnectorInventory, 'POST', '/api/v1/connectors/inventory', { key, body: { machine: 'pc', project: 'w', items: [] } });
    await call(addConnectorInventory, 'POST', '/api/v1/connectors/inventory', { key, body: { machine: 'pc', project: null, items: [{ kind: 'skill', name: 'a', scope: 'user' }] } });
    await whole('w', null);
    expect((await names()).names).toEqual([]);
    expect(await ctx.store.getAgent('pc/claude/s1')).toMatchObject({ project: null });
    await call(report, 'POST', '/api/v1/report', { key, body });
    expect((await call(addConnectorInventory, 'POST', '/api/v1/connectors/inventory', { key, body: { machine: 'pc', project: 'w', items: [] } })).status).toBe(200);
    expect((await names()).names).toEqual([]);
    expect(await ctx.store.listConnectorInventories()).toMatchObject([{ project: null, items: [{ name: 'a' }] }]);
  });

  it('won’t take work away', async () => {
    await task('w', 'T-1');
    expect((await check('w', null)).problems[0]).toContain('1 task');
    expect((await rename('w', null)).status).toBe(409);
  });
});

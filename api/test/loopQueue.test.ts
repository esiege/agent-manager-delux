import { beforeEach, describe, expect, it } from 'vitest';
import { type CreateKeyResponse, type LoopQueueResponse, type LoopRunResponse, type LoopsResponse, type Task } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { listLoops, setLoopQueue, startLoopRun, updateLoop } from '../src/handlers/loops';
import { taskId } from '../src/handlers/tasks';
import { OWNER_WRITE_HEADER } from '@agent-manager-delux/shared';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const PROJECT = 'Twisted Vanworld';
const LEAD_SESSION = 'pc/claude/lead';
const BOSS_SESSION = 'pc/claude/boss';

let clock: Date;
let ctx: Ctx;
let key: string;

function call(handler: Handler, path: string, opts: { body?: unknown; key?: string; owner?: boolean; method?: string } = {}) {
  const method = opts.method ?? 'POST';
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    if (method === 'POST') headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  return guarded(handler, () => {})(req, ctx);
}

const tick = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));
const run = async (session: string, name: string) => (await call(startLoopRun, '/api/v1/loops/run', { key, body: { agentId: session, name } })).body as LoopRunResponse;
const queue = (loop: string, keys: unknown[], session?: string) => call(setLoopQueue, '/api/v1/loops/queue', session ? { key, body: { loop, keys, agentId: session } } : { owner: true, body: { loop, keys } });
const loops = async () => ((await call(listLoops, '/api/v1/loops', { owner: true, method: 'GET' })).body as LoopsResponse).loops;
const task = (k: string) => ctx.store.getTask(taskId(PROJECT, k));

const putTask = (k: string, status: string, opts: { loop?: string; priority?: string; source?: string } = {}) =>
  ctx.store.putTask({
    id: taskId(PROJECT, k),
    project: PROJECT,
    key: k,
    title: `Task ${k}`,
    body: null,
    bodyChars: 0,
    status,
    type: null,
    group: null,
    source: opts.source ?? null,
    note: null,
    agentId: null,
    agentName: null,
    createdAt: clock.toISOString(),
    updatedAt: clock.toISOString(),
    startedAt: status === 'doing' ? clock.toISOString() : null,
    doneAt: null,
    history: [],
    keyName: null,
    ...(opts.loop ? { loop: opts.loop } : {}),
    ...(opts.priority ? { priority: opts.priority } : {}),
  } as Task);

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-10T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } })).body as CreateKeyResponse).secret;
  for (const [id, name] of [
    [LEAD_SESSION, 'Lead-1'],
    [BOSS_SESSION, 'Boss-1'],
  ]) {
    await call(report, '/api/v1/report', { key, body: { agentId: id, kind: 'claude-code', machine: 'pc', name, project: PROJECT, state: 'working', turn: 'start' } });
  }
});

describe('loop queues', () => {
  it("the lead queues a loop's next tasks; its run is told them in order, and a done one leaves", async () => {
    const lead = (await run(LEAD_SESSION, 'Lead loop')).stored;
    const boss = (await run(BOSS_SESSION, 'Boss loop')).stored;
    await call(updateLoop, '/api/v1/loops/update', { owner: true, body: { id: lead.id, lead: true } });
    await putTask('T-1', 'new', { loop: 'boss' });
    await putTask('T-2', 'doing', { loop: 'Boss loop', priority: 'high' });
    await putTask('T-3', 'new');

    // The lead's run lists each loop's queue and the places to fill.
    tick(20);
    expect((await run(LEAD_SESSION, 'Lead loop')).warnings.join('\n')).toContain('Boss loop: empty, 3 to fill');

    const res = await queue(boss.id, ['T-2', '1', 't-3'], LEAD_SESSION);
    expect(res.status).toBe(200);
    const body = res.body as LoopQueueResponse;
    expect(body.stored.queue?.map((q) => [q.key, q.by])).toEqual([
      ['T-2', 'Lead loop'],
      ['T-1', 'Lead loop'],
      ['T-3', 'Lead loop'],
    ]);
    expect(body.tasks.map((t) => t.key)).toEqual(['T-2', 'T-1', 'T-3']);
    // T-3 had no owner: queued for Boss loop, it's Boss loop's.
    expect((await task('T-3'))?.loop).toBe('Boss loop');

    tick(20);
    const next = await run(BOSS_SESSION, 'Boss loop');
    expect(next.queue?.map((t) => t.key)).toEqual(['T-2', 'T-1', 'T-3']);
    expect(next.warnings.find((w) => w.startsWith('QUEUE'))).toContain('1. T-2  in progress, High: Task T-2');

    // Done since: it leaves the queue at the next run.
    await putTask('T-2', 'done', { loop: 'Boss loop' });
    tick(20);
    const after = await run(BOSS_SESSION, 'Boss loop');
    expect(after.queue?.map((t) => t.key)).toEqual(['T-1', 'T-3']);
    expect(after.stored.queue?.map((q) => q.key)).toEqual(['T-1', 'T-3']);
    tick(20);
    expect((await run(LEAD_SESSION, 'Lead loop')).warnings.join('\n')).toContain('Boss loop: 1 to fill (T-1, T-3)');
  });

  it('refuses a fourth task, a finished one, one of no task, and a queue for the lead', async () => {
    const lead = (await run(LEAD_SESSION, 'Lead loop')).stored;
    const boss = (await run(BOSS_SESSION, 'Boss loop')).stored;
    await call(updateLoop, '/api/v1/loops/update', { owner: true, body: { id: lead.id, lead: true } });
    for (const k of ['T-1', 'T-2', 'T-3', 'T-4']) await putTask(k, 'new', { loop: 'boss' });
    await putTask('T-5', 'done', { loop: 'boss' });
    expect((await queue(boss.id, ['T-1', 'T-2', 'T-3', 'T-4'])).status).toBe(400);
    expect((await queue(boss.id, ['T-5'])).status).toBe(409);
    expect((await queue(boss.id, ['T-99'])).status).toBe(404);
    expect((await queue(lead.id, ['T-1'])).status).toBe(409);
    // Cleared, it's an empty queue: the run is told the lead fills it.
    expect((await queue(boss.id, [])).status).toBe(200);
    tick(20);
    expect((await run(BOSS_SESSION, 'Boss loop')).warnings.join('\n')).toContain('nothing is queued for this loop');
  });

  it("moves a task out of the other loop's queue, keeps when an already-queued task was queued, and warns about a file's Loop: line", async () => {
    const boss = (await run(BOSS_SESSION, 'Boss loop')).stored;
    const ui = (await run(LEAD_SESSION, 'UI loop')).stored;
    await putTask('T-1', 'new', { loop: 'boss' });
    await putTask('T-2', 'new', { loop: 'boss', source: 'tasks/todo/T-2.md' });
    await queue(boss.id, ['T-1', 'T-2']);
    const at = (await loops()).find((l) => l.id === boss.id)!.queue![0]!.at;
    tick(5);
    const res = (await queue(ui.id, ['T-2'])).body as LoopQueueResponse;
    expect(res.warnings.join(' ')).toContain('T-2 left Boss loop\'s queue');
    expect(res.warnings.join(' ')).toContain("its file's Loop: line still names it");
    expect((await task('T-2'))?.loop).toBe('UI loop');
    const now = await loops();
    expect(now.find((l) => l.id === boss.id)!.queue!.map((q) => q.key)).toEqual(['T-1']);
    expect(now.find((l) => l.id === boss.id)!.queue![0]!.at).toBe(at);
    expect(now.find((l) => l.id === ui.id)!.queue![0]!.by).toBe('owner');
  });

  it('says nothing about queues to a loop nothing was ever queued for', async () => {
    await run(BOSS_SESSION, 'Boss loop');
    tick(20);
    const res = await run(BOSS_SESSION, 'Boss loop');
    expect(res.queue).toBeUndefined();
    expect(res.warnings.some((w) => w.startsWith('QUEUE'))).toBe(false);
  });

  it("records the task a run's session is on, keeps it from going stale, and flags it when it's outside the queue", async () => {
    const lead = (await run(LEAD_SESSION, 'Lead loop')).stored;
    const boss = (await run(BOSS_SESSION, 'Boss loop')).stored;
    await call(updateLoop, '/api/v1/loops/update', { owner: true, body: { id: lead.id, lead: true } });
    await putTask('T-1', 'doing', { loop: 'Boss loop' });
    await putTask('T-2', 'new', { loop: 'Boss loop' });
    await putTask('T-9', 'new', { loop: 'Boss loop' });
    await queue(boss.id, ['T-1', 'T-2']);

    // Hours later its session, in a new request, starts a story on T-9, outside the queue: it goes In progress, worked now.
    tick(8 * 60);
    await call(report, '/api/v1/report', { key, body: { agentId: BOSS_SESSION, kind: 'claude-code', machine: 'pc', name: 'Boss-1', project: PROJECT, state: 'working', turn: 'start', prompt: '/loop' } });
    tick(1);
    await call(report, '/api/v1/report', { key, body: { agentId: BOSS_SESSION, kind: 'claude-code', machine: 'pc', name: 'Boss-1', project: PROJECT, state: 'working', story: 'T-9: Boss drops loot', storySet: true } });
    expect((await task('T-9'))?.status).toBe('doing');
    expect((await task('T-9'))?.workedAt).toBe(clock.toISOString());

    tick(1);
    const res = await run(BOSS_SESSION, 'Boss loop');
    expect(res.stored.runs[0]!.task).toBe('T-9');
    const note = res.warnings.find((w) => w.startsWith('QUEUE'))!;
    // T-1 was started 8 hours ago and not worked since: stale.
    expect(note).toContain('1. T-1  in progress, not worked for 8h');
    expect(note).toContain("Your session is on T-9 (Task T-9), which isn't in the queue");

    tick(5);
    const leadNote = (await run(LEAD_SESSION, 'Lead loop')).warnings.join('\n');
    expect(leadNote).toContain('Boss loop: 1 to fill (T-1 in progress, not worked for 8h, T-2); its runs are on T-9, outside its queue');

    // A later run that names no story isn't on T-9: a session's old story doesn't carry over.
    await queue(boss.id, ['T-9', 'T-1', 'T-2']);
    tick(60);
    const later = await run(BOSS_SESSION, 'Boss loop');
    expect(later.stored.runs[0]!.task).toBeUndefined();
    expect(later.warnings.find((w) => w.startsWith('QUEUE'))).not.toContain("isn't in the queue");
    // Named again in a run (the same story), the run is on it and keeps it worked.
    await call(report, '/api/v1/report', { key, body: { agentId: BOSS_SESSION, kind: 'claude-code', machine: 'pc', name: 'Boss-1', project: PROJECT, state: 'working', story: 'T-9: Boss drops loot', storySet: true, loop: later.stored.id } });
    expect((await loops()).find((l) => l.id === later.stored.id)!.runs[0]!.task).toBe('T-9');
    expect((await task('T-9'))?.workedAt).toBe(clock.toISOString());
  });

  it('lets the person overload a queue past its limit, and a session that rewrites it keeps their task', async () => {
    const id = (await run(BOSS_SESSION, 'Boss loop')).stored.id;
    for (const k of ['T-1', 'T-2', 'T-3', 'T-4', 'T-5']) await putTask(k, 'new');
    expect((await queue(id, ['T-1', 'T-2', 'T-3', 'T-4'])).status).toBe(400);
    const over = (await call(setLoopQueue, '/api/v1/loops/queue', { owner: true, body: { loop: id, keys: ['T-1', 'T-2', 'T-3', 'T-4'], over: true } })).body as LoopQueueResponse;
    expect(over.stored.queue!.map((q) => q.key)).toEqual(['T-1', 'T-2', 'T-3', 'T-4']);
    // Only the person overloads.
    expect((await call(setLoopQueue, '/api/v1/loops/queue', { key, body: { loop: id, keys: ['T-1', 'T-2', 'T-3', 'T-4'], over: true, agentId: BOSS_SESSION } })).status).toBe(403);
    // A session sets three: the person's tasks it left out stay, at the end.
    const kept = (await queue(id, ['T-5'], BOSS_SESSION)).body as LoopQueueResponse;
    expect(kept.stored.queue!.map((q) => q.key)).toEqual(['T-5', 'T-1', 'T-2', 'T-3', 'T-4']);
    expect(kept.warnings.join(' ')).toContain('T-4 stays in the queue: the person queued it');
  });
});

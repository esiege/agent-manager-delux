import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type HeartbeatResponse, type LoopCopyResponse, type LoopDraftResponse, type LoopDraftsResponse, type LoopRunResponse, type LoopsResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { chatCloud, setChatKey } from '../src/handlers/chat';
import { askLoopDraft, copyLoopDraft, discardLoopDraft, listLoopDrafts, loopStartAck, saveLoopDraft } from '../src/handlers/loopDrafts';
import { listLoops, startLoopRun, updateLoop } from '../src/handlers/loops';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';
const SHA = 'a'.repeat(64);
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
const tick = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));
const beat = async (messages?: boolean) =>
  (await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: SHA, autoUpdate: true, ...(messages === undefined ? {} : { messages }) } } })).body as HeartbeatResponse;
const drafts = async () => (await call(listLoopDrafts, 'GET', '/api/v1/loops/new', { owner: true })).body as LoopDraftsResponse;
const make = (body: Record<string, unknown>) =>
  call(saveLoopDraft, 'POST', '/api/v1/loops/new', { owner: true, body: { name: 'Boss loop', project: 'Game', instructions: 'Polish one boss a run.', cadenceSeconds: 1200, ...body } });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-03T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaver', project: 'Game', state: 'working' } });
});

describe('new loops', () => {
  it('says which PCs can start one, and why not', async () => {
    await beat();
    expect((await drafts()).projects[0]!.machines[0]).toMatchObject({ machine: 'pc', canStart: false, why: expect.stringContaining('older agentctl') });
    await beat(false);
    expect((await drafts()).projects[0]!.machines[0]!.why).toContain('Messages are off');
    await beat(true);
    expect((await drafts()).projects[0]!.machines[0]).toMatchObject({ canStart: true, why: null });
  });

  it('keeps the draft, and the first run with its name takes its instructions', async () => {
    expect((await make({ name: 'Bad "name"' })).status).toBe(400);
    const res = (await make({})).body as LoopDraftResponse;
    expect(res.prompt).toContain('/loop 20m');
    expect(res.prompt).toContain('named Boss loop');
    const run = (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'boss loop', cadenceSeconds: 1200 } })).body as LoopRunResponse;
    expect(run.ok).toBe(true);
    const loop = ((await call(listLoops, 'GET', '/api/v1/loops', { owner: true })).body as LoopsResponse).loops[0]!;
    expect(loop.instructions).toBe('Polish one boss a run.');
    expect(loop.instructionsBy).toBe('owner');
    // The owner picked its cadence when they made it: its agent's --every can't change it.
    expect(loop).toMatchObject({ cadenceSeconds: 1200, cadenceBy: 'owner' });
    expect((await drafts()).drafts[0]).toMatchObject({ usedAt: clock.toISOString(), loopId: loop.id });
    // A loop with that name is there now.
    expect((await make({})).status).toBe(409);
  });

  it('hands a start to the PC, again after a while, and records what it says', async () => {
    await beat(true);
    const { draft } = (await make({ machine: 'pc' })).body as LoopDraftResponse;
    expect((await beat(true)).newLoops).toEqual([{ draft: draft.id, project: 'Game', name: 'Boss loop', cadenceSeconds: 1200, runSettings: null }]);
    expect((await beat(true)).newLoops).toBeUndefined();
    tick(4);
    expect((await beat(true)).newLoops).toHaveLength(1);
    await call(loopStartAck, 'POST', '/api/v1/loops/new-ack', { key, body: { draft: draft.id, machine: 'pc', status: 'failed', reason: 'No folder' } });
    expect((await drafts()).drafts[0]!.start).toMatchObject({ status: 'failed', reason: 'No folder' });
    expect((await beat(true)).newLoops).toBeUndefined();
  });

  it('shows the owner a new loop as being set up until its first run, and lets them discard one', async () => {
    const loops = async (k?: string) => (await call(listLoops, 'GET', '/api/v1/loops', k ? { key: k } : { owner: true })).body as LoopsResponse;
    const { draft } = (await make({ machine: 'pc' })).body as LoopDraftResponse;
    expect((await loops()).pending).toMatchObject([{ id: draft.id, name: 'Boss loop', start: { status: 'asked' } }]);
    // A machine key reads the loops only.
    expect((await loops(key)).pending).toBeUndefined();
    // A start that waited too long shows as failed, saying why.
    tick(11);
    expect((await loops()).pending![0]!.start).toMatchObject({ status: 'failed', reason: expect.stringContaining("didn't pick it up") });
    // Its first run turns it into a loop.
    await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Boss loop', cadenceSeconds: 1200 } });
    const after = await loops();
    expect(after.pending).toEqual([]);
    expect(after.loops).toHaveLength(1);
    // A used one can't be discarded; one that never ran can, and it's gone.
    expect((await call(discardLoopDraft, 'POST', '/api/v1/loops/new-discard', { owner: true, body: { id: draft.id } })).status).toBe(409);
    const other = ((await make({ name: 'Tidy loop' })).body as LoopDraftResponse).draft;
    expect((await loops()).pending!.map((d) => d.name)).toEqual(['Tidy loop']);
    expect((await call(discardLoopDraft, 'POST', '/api/v1/loops/new-discard', { owner: true, body: { id: other.id } })).status).toBe(200);
    expect((await loops()).pending).toEqual([]);
    expect((await call(discardLoopDraft, 'POST', '/api/v1/loops/new-discard', { owner: true, body: { id: other.id } })).status).toBe(404);
    // After a week, one that never ran stops showing.
    await make({ name: 'Old loop' });
    tick(8 * 24 * 60);
    expect((await loops()).pending).toEqual([]);
  });

  it("makes a loop made as the lead the project's lead at its first run, in place of the one before", async () => {
    const loops = async () => ((await call(listLoops, 'GET', '/api/v1/loops', { owner: true })).body as LoopsResponse).loops;
    const runAs = (agentId: string, name: string) => call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId, name, cadenceSeconds: 1200 } });
    await runAs(SESSION, 'Task loop');
    const task = (await loops())[0]!;
    await call(updateLoop, 'POST', '/api/v1/loops/update', { owner: true, body: { id: task.id, lead: true } });
    expect((await make({ name: 'Lead loop', lead: true })).body as LoopDraftResponse).toMatchObject({ draft: { lead: true } });
    const other = 'pc/claude/s2';
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: other, kind: 'claude-code', machine: 'pc', name: 'Otter', project: 'Game', state: 'working' } });
    const first = (await runAs(other, 'Lead loop')).body as LoopRunResponse;
    expect(first.warnings.some((w) => w.includes("Game's lead loop"))).toBe(true);
    const after = await loops();
    expect(after.find((l) => l.name === 'Lead loop')?.lead).toBe(true);
    expect(after.find((l) => l.id === task.id)?.lead).toBe(false);
  });

  it("makes a loop the person asked an agent for, started on a PC that takes messages, as the agent's", async () => {
    const ask = (body: Record<string, unknown>) =>
      call(askLoopDraft, 'POST', '/api/v1/loops/new-asked', { key, body: { agentId: SESSION, name: 'Lead loop', project: 'Game', goal: 'Hand out the work.', instructions: 'Give every task an owner.', cadenceSeconds: 1200, machine: 'pc', asked: true, lead: true, ...body } });
    // Only at the person's word, and only with a key.
    expect((await ask({ asked: undefined })).status).toBe(400);
    expect((await call(askLoopDraft, 'POST', '/api/v1/loops/new-asked', { body: { agentId: SESSION, asked: true } })).status).toBe(401);
    // Only to a PC that opens sessions now.
    expect((await ask({ machine: undefined })).status).toBe(400);
    await beat(false);
    const off = await ask({});
    expect(off.status).toBe(409);
    expect((off.body as { error: string }).error).toContain('Messages are off');
    await beat(true);
    const made = (await ask({ machine: 'PC' })).body as LoopDraftResponse;
    expect(made.draft).toMatchObject({ by: `agent ${SESSION}`, byAgent: SESSION, lead: true, start: { machine: 'pc', status: 'asked' } });
    expect((await beat(true)).newLoops).toEqual([{ draft: made.draft.id, project: 'Game', name: 'Lead loop', cadenceSeconds: 1200, runSettings: null }]);
    // Its first run: the instructions and cadence are the agent's, its goal a proposed tagline, and it leads.
    await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Lead loop', cadenceSeconds: 1200 } });
    const loop = ((await call(listLoops, 'GET', '/api/v1/loops', { owner: true })).body as LoopsResponse).loops[0]!;
    expect(loop).toMatchObject({ instructions: 'Give every task an owner.', instructionsBy: 'agent', cadenceBy: 'agent', proposedSummary: 'Hand out the work.', lead: true });
    expect(loop.summary ?? null).toBeNull();
  });

  it('gives up on a PC that never answers', async () => {
    await make({ machine: 'pc' });
    tick(11);
    expect((await drafts()).drafts[0]!.start).toMatchObject({ status: 'failed', reason: expect.stringContaining("didn't pick it up") });
  });
});

describe('copying a loop into another project', () => {
  const realAsk = chatCloud.ask;
  let prompts: string[];
  let reply: string;
  beforeEach(async () => {
    prompts = [];
    reply = JSON.stringify({
      goal: 'Polish one level a run.',
      instructions: 'Polish one level a run.\nRun <the test command>.',
      report: { summary: 'A polish loop for Other.', kept: ['One piece a run'], changed: ['boss -> level'], dropped: ['Arena checks'], check: ['The test command'] },
    });
    chatCloud.ask = async (_key, prompt) => {
      prompts.push(prompt);
      return { text: `Here it is:\n${reply}`, failed: null };
    };
    await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Boss loop', cadenceSeconds: 3000, instructions: 'Polish one boss a run, in its arena.' } });
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: 'pc/claude/s2', kind: 'claude-code', machine: 'pc', name: 'Otter', project: 'Other', state: 'working' } });
  });
  afterEach(() => {
    chatCloud.ask = realAsk;
  });
  const copy = (body: Record<string, unknown>) => call(copyLoopDraft, 'POST', '/api/v1/loops/new-copy', { owner: true, body });

  it('offers the loops there are, and needs an API key', async () => {
    const info = await drafts();
    expect(info.loops).toEqual([expect.objectContaining({ name: 'Boss loop', project: 'Game' })]);
    expect(info.canCopy).toBe(false);
    const id = info.loops![0]!.id;
    expect((await copy({ loop: id, project: 'Other' })).status).toBe(409);
    expect(prompts).toHaveLength(0);
  });

  it("rewrites the instructions for the project, with the report, and saves nothing", async () => {
    await call(setChatKey, 'POST', '/api/v1/chat/key', { owner: true, body: { key: 'sk-ant-api03-' + 'x'.repeat(40) } });
    const id = (await drafts()).loops![0]!.id;
    const res = await copy({ loop: id, project: 'Other', goal: 'Levels' });
    expect(res.status).toBe(200);
    const body = res.body as LoopCopyResponse;
    expect(body).toMatchObject({ name: 'Boss loop', goal: 'Polish one level a run.', cadenceSeconds: 3600, from: { project: 'Game', name: 'Boss loop' } });
    expect(body.instructions).toContain('<the test command>');
    expect(body.report).toMatchObject({ changed: ['boss -> level'], dropped: ['Arena checks'], check: ['The test command'] });
    expect(prompts[0]).toContain('Polish one boss a run, in its arena.');
    expect(prompts[0]).toContain('"Other"');
    expect(prompts[0]).toContain('Levels');
    expect((await drafts()).drafts).toHaveLength(0);
    // An answer with no instructions in it is an error, not an empty loop.
    reply = 'Sorry.';
    expect((await copy({ loop: id, project: 'Other' })).status).toBe(502);
    expect((await copy({ loop: 'nope', project: 'Other' })).status).toBe(404);
  });
});

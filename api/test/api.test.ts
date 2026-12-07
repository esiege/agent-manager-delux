import { beforeEach, describe, expect, it } from 'vitest';
import type {
  ReportingResponse,
  AgentDetailResponse,
  AgentsResponse,
  CreateKeyResponse,
  HeartbeatResponse,
  HideAgentsResponse,
  InboxResponse,
  ReportResponse,
  SendMessageResponse,
} from '@agent-manager-delux/shared';
import { OWNER_WRITE_HEADER, unfinishedReason } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { hideAgents } from '../src/handlers/hide';
import { reporting } from '../src/handlers/reporting';
import { createKey, listKeys, revokeKey } from '../src/handlers/keys';
import { ackMessage, inbox, sendMessage } from '../src/handlers/messages';
import { agent, agents, me } from '../src/handlers/read';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

let clock: Date;
let ctx: Ctx;

function principal(login: string) {
  return Buffer.from(JSON.stringify({ identityProvider: 'aad', userDetails: login })).toString('base64');
}

function call(
  handler: Handler,
  method: string,
  path: string,
  opts: { body?: unknown; key?: string; owner?: string; writeHeader?: boolean } = {},
) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) headers.set('x-ms-client-principal', principal(opts.owner));
  // The UI adds this to every owner POST; tests leave it out to play another site.
  if (opts.owner && method === 'POST' && opts.writeHeader !== false) headers.set(OWNER_WRITE_HEADER, '1');
  const req: Req = {
    method,
    url: `https://manager.test${path}`,
    headers,
    body: opts.body === undefined ? '' : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
  };
  return guarded(handler, () => {})(req, ctx);
}

const OWNER = 'owner@example.com';
const asOwner = { owner: OWNER };

async function makeKey(name = 'pc-studio') {
  const res = await call(createKey, 'POST', '/api/v1/keys', { ...asOwner, body: { name } });
  expect(res.status).toBe(201);
  return (res.body as CreateKeyResponse).secret;
}

function tick(seconds: number) {
  clock = new Date(clock.getTime() + seconds * 1000);
}

beforeEach(() => {
  resetAuthState();
  clock = new Date('2026-10-10T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
});

describe('owner sign-in', () => {
  it('needs a sign-in', async () => {
    expect(await call(me, 'GET', '/api/v1/me')).toEqual({ status: 401, body: { error: 'Sign in to use Agent Manager Delux' } });
  });
  it('turns away other accounts', async () => {
    const res = await call(me, 'GET', '/api/v1/me', { owner: 'someone@else.com' });
    expect(res).toEqual({ status: 403, body: { error: "Signed in as someone@else.com, which isn't the owner account" } });
  });
  it('lets the owner in, ignoring case', async () => {
    const res = await call(me, 'GET', '/api/v1/me', { owner: 'Owner@Example.com' });
    expect(res).toEqual({ status: 200, body: { login: 'Owner@Example.com', provider: 'aad' } });
  });
  it('ignores DEV_OWNER in Azure', async () => {
    ctx.env = { ...ctx.env, DEV_OWNER: 'dev', WEBSITE_INSTANCE_ID: 'x' };
    expect((await call(me, 'GET', '/api/v1/me')).status).toBe(401);
  });
});

describe('machine keys', () => {
  it('rejects a missing, malformed or unknown key', async () => {
    const body = { agentId: 'a', kind: 'other', machine: 'pc' };
    expect((await call(report, 'POST', '/api/v1/report', { body })).status).toBe(401);
    expect((await call(report, 'POST', '/api/v1/report', { body, key: 'nope' })).body).toEqual({
      error: 'That is not an Agent Manager Delux key; keys look like am_<id>_<secret>',
    });
    const fake = 'am_abcdefghij_' + 'A'.repeat(43);
    expect((await call(report, 'POST', '/api/v1/report', { body, key: fake })).body).toEqual({
      error: 'Unknown machine key; make one on the Keys tab',
    });
  });

  it('stops working once revoked', async () => {
    const key = await makeKey();
    const id = key.split('_')[1];
    await call(revokeKey, 'POST', '/api/v1/keys/revoke', { ...asOwner, body: { id } });
    const res = await call(report, 'POST', '/api/v1/report', { key, body: { agentId: 'a', kind: 'other', machine: 'pc' } });
    expect(res).toEqual({ status: 401, body: { error: 'This key was revoked on 2026-10-10; make a new one on the Keys tab' } });
  });

  it('never returns the hash, and refuses duplicate names', async () => {
    await makeKey('pc-1');
    const list = await call(listKeys, 'GET', '/api/v1/keys', asOwner);
    expect(JSON.stringify(list.body)).not.toContain('hash');
    const dup = await call(createKey, 'POST', '/api/v1/keys', { ...asOwner, body: { name: 'PC-1' } });
    expect(dup.status).toBe(409);
  });

  it('limits each key to 10 calls a second after a burst', async () => {
    const key = await makeKey();
    const body = { agentId: 'a', kind: 'other', machine: 'pc' };
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) statuses.push((await call(report, 'POST', '/api/v1/report', { key, body })).status);
    expect(statuses.filter((s) => s === 429).length).toBe(5);
  });
});

describe('reports', () => {
  let key: string;
  beforeEach(async () => {
    key = await makeKey();
  });

  const send = (body: Record<string, unknown>) =>
    call(report, 'POST', '/api/v1/report', { key, body: { agentId: 'pc/claude/s1', kind: 'claude-code', machine: 'pc', ...body } });

  it('creates an agent and links to its page', async () => {
    const res = await send({ name: 'musik-4a', state: 'working', activity: 'Building' });
    expect(res.status).toBe(200);
    const body = res.body as ReportResponse;
    expect(body.agentUrl).toBe('https://manager.test/agents/detail?id=pc%2Fclaude%2Fs1');
    expect(body.stored).toMatchObject({ name: 'musik-4a', state: 'working', activity: 'Building', keyName: 'pc-studio' });
  });

  it('stores nothing for a test call', async () => {
    const res = await send({ test: true });
    expect((res.body as ReportResponse).test).toBe(true);
    expect(await ctx.store.getAgent('pc/claude/s1')).toBeNull();
  });

  it('keeps newer state when an older report arrives late', async () => {
    await send({ state: 'idle', activity: 'Finished', at: '2026-10-10T12:00:05Z' });
    await send({ state: 'working', activity: 'Running tests', at: '2026-10-10T12:00:01Z' });
    const stored = await ctx.store.getAgent('pc/claude/s1');
    expect(stored).toMatchObject({ state: 'idle', activity: 'Finished' });
    expect(await ctx.store.listEvents('pc/claude/s1', 10)).toHaveLength(2);
  });

  it('merges details and keeps fields a report leaves out', async () => {
    await send({ name: 'first', project: 'musik', details: { model: 'opus' } });
    await send({ details: { branch: 'main' } });
    expect(await ctx.store.getAgent('pc/claude/s1')).toMatchObject({
      name: 'first',
      project: 'musik',
      details: { model: 'opus', branch: 'main' },
    });
  });

  it('stores story, task and prompt, masking secrets', async () => {
    const res = await send({ story: 'AM-7: Export', task: 'Writing the CSV', prompt: 'use token=abcdef123456 please', turn: 'start', at: '2026-10-10T12:00:00Z' });
    expect((res.body as ReportResponse).stored).toMatchObject({
      story: 'AM-7: Export',
      task: 'Writing the CSV',
      prompt: 'use token=[masked] please',
      promptAt: '2026-10-10T12:00:00.000Z',
      turn: { outcome: 'running', prompt: 'use token=[masked] please' },
    });
    await send({ task: 'Next step' });
    expect(await ctx.store.getAgent('pc/claude/s1')).toMatchObject({ story: 'AM-7: Export', task: 'Next step' });
  });

  it('ends turns: finished, failed, cut off by a new prompt, or closed mid-request', async () => {
    await send({ state: 'working', prompt: 'one', turn: 'start' });
    await send({ state: 'idle', turn: 'end' });
    expect((await ctx.store.getAgent('pc/claude/s1'))?.turn).toMatchObject({ outcome: 'finished', prompt: 'one' });

    await send({ state: 'working', prompt: 'two', turn: 'start' });
    await send({ state: 'working', prompt: 'three', turn: 'start' });
    const events = await ctx.store.listEvents('pc/claude/s1', 20);
    expect(events.find((e) => e.type === 'turn' && e.turn?.prompt === 'two')?.turn).toMatchObject({
      outcome: 'interrupted',
      reason: 'A new prompt came before it finished',
    });

    await send({ state: 'idle', activity: 'Waiting for your next prompt' });
    expect((await ctx.store.getAgent('pc/claude/s1'))?.turn).toMatchObject({ outcome: 'interrupted', prompt: 'three', reason: 'Stopped before it finished' });

    await send({ state: 'working', prompt: 'again', turn: 'start' });
    await send({ state: 'failed', activity: 'Stopped by an API error (overloaded)' });
    expect((await ctx.store.getAgent('pc/claude/s1'))?.turn).toMatchObject({ outcome: 'failed', reason: 'Stopped by an API error (overloaded)' });

    await send({ state: 'working', prompt: 'four', turn: 'start' });
    const hb = await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [] } });
    expect(hb.status).toBe(200);
    expect((await ctx.store.getAgent('pc/claude/s1'))?.turn).toMatchObject({ outcome: 'interrupted', reason: 'Closed mid-request' });
  });

  it('shows a request still running on a lost agent as cut off', async () => {
    await send({ state: 'working', prompt: 'go', turn: 'start' });
    tick(181);
    const list = (await call(agents, 'GET', '/api/v1/agents', asOwner)).body as AgentsResponse;
    expect(unfinishedReason(list.agents[0]!)).toBe('Connection lost mid-request');
  });

  it('stores a report of finished work with the prompt it answers', async () => {
    await send({ state: 'working', prompt: 'Group the rows', turn: 'start' });
    const res = await send({
      state: 'idle',
      turn: 'end',
      result: { title: 'Group sessions', summary: '- One row per project', checks: ['Open Agents'], commitUrl: 'https://github.com/o/r/commit/abc', pushed: true },
    });
    expect(res.status).toBe(200);
    expect((res.body as ReportResponse).stored.result).toMatchObject({
      title: 'Group sessions',
      prompt: 'Group the rows',
      checks: ['Open Agents'],
      commit: null,
      pushed: true,
    });
    const bad = await send({ result: { title: 'x', summary: 'y', commitUrl: 'javascript:alert(1)' } });
    expect(bad.status).toBe(400);
  });

  it('answers bad bodies with one line', async () => {
    expect((await call(report, 'POST', '/api/v1/report', { key, body: '{oops' })).status).toBe(400);
    const big = await send({ activity: 'x', details: { blob: 'y'.repeat(70_000) } });
    expect(big.status).toBe(413);
  });

  it('shows agents as lost after silence, and counts running sub-agents', async () => {
    await send({ state: 'working' });
    await call(report, 'POST', '/api/v1/report', {
      key,
      body: { agentId: 'pc/claude/s1/sub', kind: 'claude-code', machine: 'pc', parentId: 'pc/claude/s1', state: 'working' },
    });
    let list = (await call(agents, 'GET', '/api/v1/agents', asOwner)).body as AgentsResponse;
    expect(list.agents.find((a) => a.id === 'pc/claude/s1')).toMatchObject({ effectiveState: 'working', runningChildren: 1 });

    tick(181);
    list = (await call(agents, 'GET', '/api/v1/agents', asOwner)).body as AgentsResponse;
    expect(list.agents.map((a) => a.effectiveState)).toEqual(['lost', 'lost']);

    const detail = (await call(agent, 'GET', '/api/v1/agent?id=pc%2Fclaude%2Fs1', asOwner)).body as AgentDetailResponse;
    expect(detail.children.map((c) => c.id)).toEqual(['pc/claude/s1/sub']);
    expect(detail.events).toHaveLength(1);
  });
});

describe('reporting', () => {
  let key: string;
  beforeEach(async () => {
    key = await makeKey();
  });

  const send = (body: Record<string, unknown>) =>
    call(report, 'POST', '/api/v1/report', {
      key,
      body: { agentId: 'pc/claude/s1', kind: 'claude-code', machine: 'pc', project: 'musik', ...body },
    });
  const usage = (output: number) => [{ model: 'claude-opus-5-5', input: 10, output, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 100 }];
  const read = async (days?: number) => {
    const res = await call(reporting, 'GET', `/api/v1/reporting${days ? `?days=${days}` : ''}`, asOwner);
    expect(res.status).toBe(200);
    return res.body as ReportingResponse;
  };

  it('returns requests with the story and work type they ended on, and token usage', async () => {
    await send({ story: 'AM-7: Level 3 blockout', workType: 'level-design', prompt: 'Block out level 3', turn: 'start', state: 'working' });
    tick(600);
    await send({ turn: 'end', state: 'idle', usage: usage(500) });
    const body = await read();
    expect(body.turns).toEqual([
      {
        agentId: 'pc/claude/s1',
        startedAt: '2026-10-10T12:00:00.000Z',
        endedAt: '2026-10-10T12:10:00.000Z',
        outcome: 'finished',
        prompt: 'Block out level 3',
        story: 'AM-7: Level 3 blockout',
        workType: 'level-design',
      },
    ]);
    expect(body.usage).toEqual([{ agentId: 'pc/claude/s1', at: '2026-10-10T12:10:00.000Z', usage: usage(500), story: null, workType: null }]);
    expect(body.agents[0]).toMatchObject({ id: 'pc/claude/s1', project: 'musik', workType: 'level-design' });
  });

  it("returns what the manager itself cost with the usage it came with, and refuses a bad count", async () => {
    const managerUsage = { model: 'claude-opus-5-5', requests: 3, sources: [{ source: 'instructions', calls: 0, written: 0, added: 0, reread: 1500 }, { source: 'loop run', calls: 1, written: 20, added: 300, reread: 640 }] };
    await send({ turn: 'end', state: 'idle', usage: usage(500), managerUsage });
    expect((await read()).usage).toEqual([{ agentId: 'pc/claude/s1', at: '2026-10-10T12:00:00.000Z', usage: usage(500), manager: managerUsage, story: null, workType: null }]);
    expect((await send({ usage: usage(5), managerUsage: { requests: 1, sources: [{ source: 'Rm -rf', calls: 1 }] } })).status).toBe(400);
    expect((await send({ usage: usage(5), managerUsage: { requests: 1, sources: [{ source: 'done', written: -4 }] } })).status).toBe(400);
  });

  it('says which loop a usage report counted for, so the Reporting tab can add up loops', async () => {
    await send({ state: 'working', usage: usage(500), loop: '0123456789abcdef0123456789abcdef' });
    expect((await read()).usage[0]).toMatchObject({ agentId: 'pc/claude/s1', loop: '0123456789abcdef0123456789abcdef' });
  });

  it('counts a usage report sent twice at once only once', async () => {
    await send({ state: 'working', usage: usage(500) });
    await send({ state: 'working', usage: usage(500) });
    tick(5);
    await send({ state: 'working', usage: usage(500) });
    expect((await read()).usage).toHaveLength(2);
  });

  it('keeps a running total of tokens per model on the agent', async () => {
    await send({ usage: usage(500) });
    await send({ usage: [...usage(5), { model: 'claude-haiku-5-5', input: 1, output: 2, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 }] });
    await send({ activity: 'No usage' });
    const res = await call(agent, 'GET', '/api/v1/agent?id=pc/claude/s1', asOwner);
    expect((res.body as AgentDetailResponse).agent.usageTotals).toEqual([
      { model: 'claude-opus-5-5', input: 20, output: 505, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 200 },
      { model: 'claude-haiku-5-5', input: 1, output: 2, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 },
    ]);
  });

  it('counts a request still running', async () => {
    await send({ prompt: 'Add tests', turn: 'start', state: 'working' });
    tick(60);
    expect((await read()).turns).toMatchObject([{ outcome: 'running', endedAt: null, prompt: 'Add tests' }]);
  });

  it('keeps reporting events after other events expire', async () => {
    await send({ prompt: 'One', turn: 'start', state: 'working', activity: 'Starting' });
    tick(60);
    await send({ turn: 'end', state: 'idle', usage: usage(5) });
    tick(40 * 86_400);
    await send({ activity: 'Later' }); // the store prunes when events are added
    const events = await ctx.store.listEvents('pc/claude/s1', 50);
    expect(events.map((e) => e.type).sort()).toEqual(['report', 'state', 'turn']);
    expect((await read(60)).turns).toHaveLength(1);
  });

  it('refuses a window it does not keep', async () => {
    const res = await call(reporting, 'GET', '/api/v1/reporting?days=400', asOwner);
    expect(res.status).toBe(400);
  });

  it('refuses unknown work types and bad token counts', async () => {
    expect((await send({ workType: 'napping' })).status).toBe(400);
    expect((await send({ usage: [{ model: 'x', output: -1 }] })).status).toBe(400);
  });
});

describe('heartbeats', () => {
  it('keeps listed agents alive, stops the rest, and names unknown ids', async () => {
    const key = await makeKey();
    for (const id of ['a', 'b']) {
      await call(report, 'POST', '/api/v1/report', { key, body: { agentId: id, kind: 'claude-code', machine: 'pc', state: 'idle' } });
    }
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: 'claw', kind: 'openclaw', machine: 'pc', state: 'idle' } });

    tick(170);
    const res = await call(heartbeat, 'POST', '/api/v1/heartbeat', {
      key,
      body: { machine: 'pc', kind: 'claude-code', agentIds: ['a', 'new'] },
    });
    expect((res.body as HeartbeatResponse).stored).toEqual({ alive: 1, stopped: ['b'], unknown: ['new'] });

    tick(60);
    const list = (await call(agents, 'GET', '/api/v1/agents', asOwner)).body as AgentsResponse;
    const states = Object.fromEntries(list.agents.map((a) => [a.id, a.effectiveState]));
    // "a" was refreshed, "b" stopped, and the OpenClaw agent (another kind) was left alone.
    expect(states).toEqual({ a: 'idle', b: 'stopped', claw: 'lost' });
  });
});

describe('messages to agents', () => {
  const SESSION = 'pc/claude/s1';
  let key: string;
  beforeEach(async () => {
    key = await makeKey('pc-studio');
    await call(report, 'POST', '/api/v1/report', {
      key,
      body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', state: 'idle', details: { permissionMode: 'default' } },
    });
  });

  const send = (body: Record<string, unknown>, opts: { writeHeader?: boolean } = {}) =>
    call(sendMessage, 'POST', '/api/v1/messages', { ...asOwner, ...opts, body: { agentId: SESSION, text: 'Run the tests', ...body } });
  const collect = (withKey = key) =>
    call(inbox, 'POST', '/api/v1/inbox', { key: withKey, body: { machine: 'pc' } }).then((r) => r.body as InboxResponse);
  const detail = async () =>
    (await call(agent, 'GET', `/api/v1/agent?id=${encodeURIComponent(SESSION)}`, asOwner)).body as AgentDetailResponse;

  it('refuses owner changes without the site header, so another site cannot post them', async () => {
    const res = await send({}, { writeHeader: false });
    expect(res.status).toBe(403);
    const keyRes = await call(createKey, 'POST', '/api/v1/keys', { ...asOwner, writeHeader: false, body: { name: 'x' } });
    expect(keyRes.status).toBe(403);
  });

  it('queues a message for the key that reports the session, and records it in the timeline', async () => {
    const res = await send({});
    expect(res.status).toBe(201);
    const { message } = res.body as SendMessageResponse;
    expect(message).toMatchObject({ agentId: SESSION, machine: 'pc', keyName: 'pc-studio', from: OWNER, status: 'pending' });
    expect(message.expiresAt).toBe('2026-10-10T12:10:00.000Z');

    expect((await collect()).messages.map((m) => m.text)).toEqual(['Run the tests']);
    const d = await detail();
    expect(d.messages.map((m) => m.status)).toEqual(['pending']);
    expect(d.events).toContainEqual(expect.objectContaining({ type: 'message', activity: `Message sent by ${OWNER}: Run the tests` }));
  });

  it('keeps messages from other machine keys', async () => {
    await send({});
    const other = await makeKey('pc-laptop');
    expect((await collect(other)).messages).toEqual([]);
    const { message } = (await send({})).body as SendMessageResponse;
    const ack = await call(ackMessage, 'POST', '/api/v1/inbox/ack', { key: other, body: { id: message.id, machine: 'pc', status: 'delivered' } });
    expect(ack.status).toBe(404);
  });

  it('marks a message delivered or failed once, and stops offering it', async () => {
    const { message } = (await send({})).body as SendMessageResponse;
    const ack = (status: string, reason?: string) =>
      call(ackMessage, 'POST', '/api/v1/inbox/ack', { key, body: { id: message.id, machine: 'pc', status, reason } });
    expect((await ack('delivered')).status).toBe(200);
    expect((await ack('failed', 'late')).body).toMatchObject({ message: { status: 'delivered', reason: null } });
    expect((await collect()).messages).toEqual([]);
    const d = await detail();
    expect(d.messages[0]).toMatchObject({ status: 'delivered', doneAt: '2026-10-10T12:00:00.000Z' });
    expect(d.events).toContainEqual(expect.objectContaining({ type: 'message', activity: "Message posted to the session's inbox" }));
  });

  it('expires a message nobody collects within 10 minutes', async () => {
    await send({});
    tick(601);
    // Keep the session fresh so only the message is late.
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', state: 'idle' } });
    expect((await collect()).messages).toEqual([]);
    expect((await detail()).messages[0]!.status).toBe('expired');
  });

  it('only goes to running, top-level Claude Code sessions that ask for permission', async () => {
    await call(report, 'POST', '/api/v1/report', {
      key,
      body: { agentId: `${SESSION}/sub`, kind: 'claude-code', machine: 'pc', parentId: SESSION },
    });
    expect((await send({ agentId: `${SESSION}/sub` })).status).toBe(409);
    expect((await send({ agentId: 'nobody' })).status).toBe(404);
    expect((await send({ text: '   ' })).status).toBe(400);

    await call(report, 'POST', '/api/v1/report', {
      key,
      body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', details: { permissionMode: 'bypassPermissions' } },
    });
    expect((await send({})).body).toEqual({ error: "The session skips permission prompts, so it doesn't take messages from Agent Manager Delux" });

    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', state: 'stopped' } });
    expect((await send({})).body).toEqual({ error: 'The session is stopped, so nothing would deliver the message' });
  });
});

describe('hiding agents', () => {
  const SESSION = 'pc/claude/s1';
  let key: string;
  beforeEach(async () => {
    key = await makeKey();
    await send({ state: 'stopped' });
  });

  const send = (body: Record<string, unknown>) =>
    call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', ...body } });
  const hide = (body: unknown, opts: { writeHeader?: boolean } = {}) =>
    call(hideAgents, 'POST', '/api/v1/agents/hide', { ...asOwner, ...opts, body });
  const listed = async () => ((await call(agents, 'GET', '/api/v1/agents', asOwner)).body as AgentsResponse).agents[0]!;

  it('hides and shows agents, skipping unknown ids', async () => {
    const res = await hide({ agentIds: [SESSION, 'nobody'], hidden: true });
    expect(res).toEqual({ status: 200, body: { agentIds: [SESSION] } satisfies HideAgentsResponse });
    expect((await listed()).hiddenAt).toBe(clock.toISOString());
    await hide({ agentIds: [SESSION], hidden: false });
    expect((await listed()).hiddenAt).toBeNull();
  });

  it('keeps it hidden through later reports and prompts', async () => {
    await hide({ agentIds: [SESSION], hidden: true });
    tick(5);
    await send({ state: 'working', turn: 'start', prompt: 'Carry on' });
    expect((await listed()).hiddenAt).not.toBeNull();
  });

  it('refuses bad input and posts from other sites', async () => {
    expect((await hide({ agentIds: [], hidden: true })).status).toBe(400);
    expect((await hide({ agentIds: [SESSION] })).status).toBe(400);
    expect((await hide({ agentIds: [SESSION], hidden: true }, { writeHeader: false })).status).toBe(403);
  });
});

describe('Cosmos agent documents', () => {
  it('store agent ids with slashes under a safe document id and give the real id back', async () => {
    const { agentDocId, toAgentDoc, fromAgentDoc } = await import('../src/store/cosmos');
    const agent = { id: 'pc-studio/claude/4b1e/sub1', parentId: 'pc-studio/claude/4b1e' } as never;
    const doc = toAgentDoc(agent);
    expect(doc.id).toMatch(/^[0-9a-f]{64}$/);
    expect(doc.id).toBe(agentDocId('pc-studio/claude/4b1e/sub1'));
    expect(doc.agentId).toBe('pc-studio/claude/4b1e/sub1');
    expect(fromAgentDoc(doc)).toEqual(agent);
  });
});

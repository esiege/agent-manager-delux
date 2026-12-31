import { beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  type AgentDetailResponse,
  type AgentMessage,
  type BlockedResponse,
  type CreateKeyResponse,
  type Feedback,
  type FeedbackListResponse,
  type InboxResponse,
  type ResolvePermissionResponse,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { feedbackList, respondFeedback } from '../src/handlers/feedback';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { ackMessage, inbox } from '../src/handlers/messages';
import { resolvePermission } from '../src/handlers/permissions';
import { agent, blocked } from '../src/handlers/read';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';
const PROMPT = 'prompt-0001';
const QUESTION = {
  question: 'How should I get in?',
  header: 'Site access',
  options: [
    { label: 'Reopen sign-in window (Recommended)', description: 'You sign in with GitHub.' },
    { label: 'Local copy, demo data', description: 'No sign-in needed.' },
  ],
};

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

const send = (body: Record<string, unknown>) =>
  call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Promo shots', at: clock.toISOString(), ...body } });

const askPermission = (extra: Record<string, unknown> = {}) =>
  send({ state: 'waiting', activity: 'Needs your permission: Run the tests', permission: { id: PROMPT, tool: 'Bash', summary: 'Run the tests', at: clock.toISOString(), ...extra } });

const stored = async () => ((await call(agent, 'GET', `/api/v1/agent?id=${encodeURIComponent(SESSION)}`, { owner: true })).body as AgentDetailResponse).agent;

const resolve = (action: string, requestId = PROMPT) =>
  call(resolvePermission, 'POST', '/api/v1/agents/permission', { owner: true, body: { agentId: SESSION, requestId, action } });

const collect = async () => ((await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body as InboxResponse).messages;

const ack = (m: AgentMessage, status: 'delivered' | 'failed', reason?: string, stillOpen = false) =>
  call(ackMessage, 'POST', '/api/v1/inbox/ack', { key, body: { id: m.id, machine: 'pc', status, ...(reason ? { reason } : {}), ...(stillOpen ? { stillOpen } : {}) } });

const blockedNow = async () => ((await call(blocked, 'GET', '/api/v1/agents/blocked', { owner: true })).body as BlockedResponse).blocked;

const feedback = async () => ((await call(feedbackList, 'GET', '/api/v1/feedback', { owner: true })).body as FeedbackListResponse).feedback;

const tick = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000);
};

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-11-30T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } })).body as CreateKeyResponse).secret;
  await send({ state: 'working', details: { permissionMode: 'default' } });
});

describe('a permission prompt', () => {
  it('is kept on the agent, and survives the reports that come with it', async () => {
    tick(10);
    expect((await askPermission()).status).toBe(200);
    // The tool's own "working" report, from the same moment, arrives late.
    await send({ state: 'working', activity: 'Run the tests' });
    // Claude Code's own notice, a few seconds on.
    tick(6);
    await send({ state: 'waiting', activity: 'Claude needs your permission to use Bash' });
    const a = await stored();
    expect(a.state).toBe('waiting');
    expect(a.permissions).toMatchObject([{ id: PROMPT, tool: 'Bash', summary: 'Run the tests' }]);
  });

  it('goes once the session carries on: it was answered on the PC', async () => {
    await askPermission();
    tick(20);
    await send({ state: 'working', activity: 'Editing files' });
    expect((await stored()).permissions).toEqual([]);
    expect((await resolve('approve')).status).toBe(409);
  });

  it('is approved from the UI: the decision goes to the PC, and the prompt goes when the PC takes it', async () => {
    await askPermission();
    const res = await resolve('approve');
    expect(res.status).toBe(200);
    expect((res.body as ResolvePermissionResponse).agent.permissions).toMatchObject([{ id: PROMPT, decision: 'allow', decidedBy: OWNER }]);
    // A second click changes nothing while the first is on its way.
    expect((await resolve('deny')).status).toBe(409);

    const [m] = await collect();
    expect(m).toMatchObject({ agentId: SESSION, text: 'Approved: Bash: Run the tests', decision: { requestId: PROMPT, behavior: 'allow' } });
    await ack(m!, 'delivered');
    expect((await stored()).permissions).toEqual([]);
  });

  it('is denied with a line for the session', async () => {
    await askPermission();
    await resolve('deny');
    const [m] = await collect();
    expect(m!.decision).toEqual({ requestId: PROMPT, behavior: 'deny', message: `${OWNER} denied this from Agent Manager Delux.` });
  });

  it('goes too when the PC says it was answered there first', async () => {
    await askPermission();
    await resolve('approve');
    const [m] = await collect();
    await ack(m!, 'failed', 'The prompt was answered on the PC already');
    expect((await stored()).permissions).toEqual([]);
  });

  it('can be decided again when the decision never reached the PC', async () => {
    await askPermission();
    await resolve('approve');
    tick(601);
    await send({ state: 'waiting', activity: 'Still waiting' });
    expect((await resolve('approve')).status).toBe(200);
  });

  it('refuses a session that is not running, and strangers', async () => {
    await askPermission();
    expect((await call(resolvePermission, 'POST', '/api/v1/agents/permission', { body: { agentId: SESSION, requestId: PROMPT, action: 'approve' } })).status).toBe(401);
    expect((await resolve('maybe')).status).toBe(400);
    await send({ state: 'stopped' });
    expect((await resolve('approve')).status).toBe(409);
  });
});

describe('the sessions waiting on the person', () => {
  it('lists one while its prompt is open, whatever a report from the same moment said, since when it asked', async () => {
    expect(await blockedNow()).toEqual([]);
    await send({ state: 'working', story: 'T-7: The soundtrack videos' });
    tick(30);
    const since = clock.toISOString();
    await askPermission();
    await send({ state: 'working', activity: 'Run the tests' });
    tick(60);
    expect(await blockedNow()).toMatchObject([{ id: SESSION, taskKey: 'T-7', since, effectiveState: 'waiting', permissions: [{ id: PROMPT, summary: 'Run the tests' }] }]);
    expect((await stored()).effectiveState).toBe('waiting');
  });

  it('puts the one waiting longest first, and keeps since when through repeated notices', async () => {
    await send({ agentId: 'pc/claude/s2', name: 'Second', state: 'waiting', activity: 'Waiting for you' });
    const since = clock.toISOString();
    tick(60);
    await askPermission();
    await send({ agentId: 'pc/claude/s2', state: 'waiting', activity: 'Still waiting for you' });
    expect((await blockedNow()).map((b) => [b.id, b.since])).toEqual([
      ['pc/claude/s2', since],
      [SESSION, clock.toISOString()],
    ]);
  });

  it('goes on at once when the site’s answer is taken: a long command says nothing until it ends', async () => {
    await askPermission();
    await resolve('approve');
    // Until the PC takes it, it's still waiting.
    expect(await blockedNow()).toHaveLength(1);
    const [m] = await collect();
    await ack(m!, 'delivered');
    expect(await blockedNow()).toEqual([]);
    expect(await stored()).toMatchObject({ state: 'working', effectiveState: 'working', activity: 'Approved: Bash: Run the tests' });
  });

  it('goes on when it was answered in the terminal, and only for that prompt', async () => {
    await askPermission();
    tick(1);
    await askPermission({ id: 'prompt-0002', summary: 'Push it' });
    tick(1);
    await send({ state: 'working', activity: 'Prompt answered in the session', permissionOver: PROMPT });
    expect(await blockedNow()).toMatchObject([{ permissions: [{ id: 'prompt-0002' }] }]);
    await send({ state: 'working', activity: 'Prompt answered in the session', permissionOver: 'prompt-0002' });
    expect(await blockedNow()).toEqual([]);
    expect((await stored()).state).toBe('working');
    // Word of it that comes after the request ended doesn't start it again.
    await send({ state: 'idle', activity: 'Finished its turn' });
    await send({ state: 'working', activity: 'Prompt answered in the session', permissionOver: 'prompt-0002' });
    expect(await stored()).toMatchObject({ state: 'idle', activity: 'Finished its turn' });
  });

  it('keeps the prompt, with why, when the decision never reached it', async () => {
    await askPermission();
    await resolve('approve');
    const [m] = await collect();
    await ack(m!, 'failed', 'The waiting prompt didn’t take the decision', true);
    const [b] = await blockedNow();
    expect(b!.permissions[0]).toMatchObject({ id: PROMPT, missed: { decision: 'allow', reason: 'The waiting prompt didn’t take the decision' } });
    expect(b!.permissions[0]!.decision).toBeUndefined();
    // It can be tried again at once.
    expect((await resolve('approve')).status).toBe(200);
    expect((await blockedNow())[0]!.permissions[0]!.missed).toBeUndefined();
  });

  it('leaves out one that died while it waited: closed, or gone silent', async () => {
    await askPermission();
    tick(3 * 3600);
    expect(await blockedNow()).toEqual([]);
    expect((await stored()).effectiveState).toBe('lost');
    await send({ state: 'waiting', activity: 'Back' });
    expect(await blockedNow()).toHaveLength(1);
    await send({ state: 'stopped', activity: 'Session closed' });
    expect(await blockedNow()).toEqual([]);
  });

  it('is only the owner’s to read and to decide: an agent’s key can’t approve, its own or another’s', async () => {
    await askPermission();
    const approve = { agentId: SESSION, requestId: PROMPT, action: 'approve' };
    expect((await call(resolvePermission, 'POST', '/api/v1/agents/permission', { key, body: approve })).status).toBe(401);
    expect((await call(blocked, 'GET', '/api/v1/agents/blocked', { key })).status).toBe(401);
    expect(await collect()).toEqual([]);
    expect((await stored()).permissions![0]!.decision).toBeUndefined();
  });
});

describe('a question', () => {
  const askQuestion = () => askPermission({ tool: 'AskUserQuestion', summary: 'Asking you a question', questions: [QUESTION] });

  const toFeedback = async (): Promise<Feedback> => {
    const res = await resolve('approve');
    expect(res.status).toBe(201);
    const id = (res.body as ResolvePermissionResponse).feedbackId!;
    return (await feedback()).find((f) => f.id === id)!;
  };

  it('becomes a feedback request, once, with its options and the recommended one picked', async () => {
    await askQuestion();
    const f = await toFeedback();
    expect(f).toMatchObject({
      title: 'How should I get in?',
      status: 'open',
      agentId: SESSION,
      permission: { requestId: PROMPT },
      questions: [{ id: 'q1', type: 'choice', prompt: 'How should I get in?', recommended: '1', options: [{ id: '1' }, { id: '2', label: 'Local copy, demo data', detail: 'No sign-in needed.' }] }],
    });
    // Asking again gives the same request.
    expect(((await resolve('approve')).body as ResolvePermissionResponse).feedbackId).toBe(f.id);
    expect(await collect()).toEqual([]);
  });

  it('is answered into the prompt, and the request closes when the session takes it', async () => {
    await askQuestion();
    const f = await toFeedback();
    await call(respondFeedback, 'POST', '/api/v1/feedback/respond', { owner: true, body: { id: f.id, action: 'send', answers: { q1: '2' }, note: 'Keep real names out' } });
    const [m] = await collect();
    expect(m!.decision).toEqual({
      requestId: PROMPT,
      behavior: 'allow',
      answers: { 'How should I get in?': 'Local copy, demo data\nNote: Keep real names out' },
    });
    await ack(m!, 'delivered');
    expect((await stored()).permissions).toEqual([]);
    const done = (await feedback()).find((x) => x.id === f.id)!;
    expect(done.status).toBe('closed');
    expect(done.history.at(-1)).toMatchObject({ status: 'closed', note: 'Answered in the session' });
  });

  it('takes an answer in the owner’s own words, from the note under it', async () => {
    await askQuestion();
    const f = await toFeedback();
    await call(respondFeedback, 'POST', '/api/v1/feedback/respond', { owner: true, body: { id: f.id, action: 'send', notes: { q1: 'Use the staging site' } } });
    const [m] = await collect();
    expect(m!.decision!.answers).toEqual({ 'How should I get in?': 'Use the staging site' });
  });

  it('sends the answer as a message instead when the question was answered on the PC first', async () => {
    await askQuestion();
    const f = await toFeedback();
    await call(respondFeedback, 'POST', '/api/v1/feedback/respond', { owner: true, body: { id: f.id, action: 'send', answers: { q1: '1' } } });
    const [m] = await collect();
    await ack(m!, 'failed', 'The prompt was answered on the PC already');
    const [again] = await collect();
    expect(again!.decision).toBeUndefined();
    expect(again!.text).toContain('Reopen sign-in window');
    expect(again!.feedbackId).toBe(f.id);
    const kept = (await feedback()).find((x) => x.id === f.id)!;
    expect(kept.status).toBe('sent');
    expect(kept.messageId).toBe(again!.id);
  });

  it('is skipped with a deny, which closes the request made from it', async () => {
    await askQuestion();
    const f = await toFeedback();
    expect((await resolve('deny')).status).toBe(200);
    const [m] = await collect();
    expect(m!.decision).toMatchObject({ behavior: 'deny' });
    expect((await feedback()).find((x) => x.id === f.id)!.status).toBe('closed');
  });
});

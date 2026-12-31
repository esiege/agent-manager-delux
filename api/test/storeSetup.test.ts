// Release profiles for Steam and Epic: Epic's own panel, and setting either up from the Chat tab.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  type ChatAskResponse,
  type ChatChangeResponse,
  type ChatThread,
  type EpicResponse,
  type Release,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { actOnChatChange, answerCloud, askChat, chatCloud, setChatKey, setChatSettings } from '../src/handlers/chat';
import { listEpic, markEpicLive, saveEpicSettings } from '../src/handlers/epic';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const GAME = 'Vanworld';
const PORTAL = 'https://dev.epicgames.com/portal/en-US/org/products/van';
const STEAM_ID = '76561198000000001';
let ctx: Ctx;
let clock: Date;

function call(handler: Handler, method: string, body?: unknown, owner = true) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: 'https://manager.test/api/v1/x', headers, body: body === undefined ? '' : JSON.stringify(body) };
  return guarded(handler, () => {})(req, ctx);
}
const release = (version: string, day: string): Release => ({
  id: version.padEnd(32, '0'),
  agentId: 'a',
  agentName: 'dev',
  kind: 'claude-code',
  project: GAME,
  machine: 'pc',
  version,
  title: null,
  url: 'https://example.com',
  links: [],
  notes: `Notes of ${version}`,
  comment: null,
  releasedAt: `${day}T00:00:00Z`,
  createdAt: `${day}T00:00:00Z`,
  updatedAt: `${day}T00:00:00Z`,
  keyName: 'k',
});

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-31T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  for (const r of [release('v0.44.0', '2026-12-23'), release('v0.45.0', '2026-12-28'), release('v0.46.0', '2026-12-30')]) await ctx.store.putRelease(r);
});

describe('Epic', () => {
  const look = async () => ((await call(listEpic, 'GET')).body as EpicResponse).games[0]!;
  const setup = (config: unknown) => call(saveEpicSettings, 'POST', { game: GAME, config });
  const live = (version: string) => call(markEpicLive, 'POST', { game: GAME, version });

  it('shows what is new since the version marked live, and records each', async () => {
    expect((await setup({ portalUrl: PORTAL })).status).toBe(200);
    expect(await look()).toMatchObject({ latest: { version: 'v0.46.0' }, live: null });
    expect((await live('v0.44.0')).status).toBe(200);
    const v = await look();
    expect(v.live!.version).toBe('v0.44.0');
    expect(v.changesCount).toBe(2);
    clock = new Date('2026-12-31T13:00:00Z');
    expect((await live('v0.46.0')).status).toBe(200);
    expect((await live('v0.46.0')).status).toBe(409);
    expect((await live('v9')).status).toBe(400);
    const shipped = (await ctx.store.listReleases(100)).find((r) => r.product === 'Production (Epic)' && r.version === 'v0.46.0')!;
    expect(shipped.notes).toContain('Notes of v0.45.0');
    expect(shipped.url).toBe(PORTAL);
    // The games' own list is as it was: what agents announced.
    expect((await look()).latest!.version).toBe('v0.46.0');
  });
  it('takes only Epic addresses, from the owner', async () => {
    for (const portalUrl of ['http://dev.epicgames.com/x', 'https://dev.epicgames.com.evil.test/', 'javascript:alert(1)', ''])
      expect((await setup({ portalUrl })).status).toBe(400);
    expect((await setup({ portalUrl: PORTAL, storeUrl: 'https://example.com/' })).status).toBe(400);
    expect((await call(saveEpicSettings, 'POST', { game: GAME, config: null }, false)).status).toBe(401);
    expect((await call(markEpicLive, 'POST', { game: GAME, version: 'v0.46.0' }, false)).status).toBe(401);
  });
});

describe('setting a store up from the chat', () => {
  const real = chatCloud.ask;
  let reply: string;
  let prompts: string[];
  beforeEach(async () => {
    prompts = [];
    await call(setChatKey, 'POST', { key: `sk-ant-${'x'.repeat(40)}` });
    chatCloud.ask = async (_key, prompt) => {
      prompts.push(prompt);
      return { text: reply, failed: null };
    };
  });
  afterEach(() => {
    chatCloud.ask = real;
    vi.unstubAllGlobals();
  });
  const block = (profile: unknown) => `It's ready to apply.\n\n[[change:store]]\n${JSON.stringify(profile)}\n[[/change]]`;
  const answer = async (text = 'Set up a Steam release profile') => {
    const { thread } = (await call(askChat, 'POST', { project: GAME, text, where: 'cloud' })).body as ChatAskResponse;
    const t = ((await call(answerCloud, 'POST', { project: GAME, thread: thread.id })).body as { thread: ChatThread }).thread;
    return { thread: t.id, message: t.messages.at(-1)! };
  };
  const apply = (a: Awaited<ReturnType<typeof answer>>) =>
    call(actOnChatChange, 'POST', { project: GAME, thread: a.thread, message: a.message.id, change: a.message.changes![0]!.id, action: 'apply' });
  const STEAM = { store: 'steam', appId: 480, steamId: STEAM_ID, stagingBranch: 'staging' };

  it('is told how to guide, and what is there already', async () => {
    reply = 'What is the app ID?';
    await answer();
    expect(prompts[0]).toContain('[[change:store]]');
    expect(prompts[0]).toContain('Never ask for a key');
    expect(prompts[0]).toContain('Steam publisher key: not set yet');
    expect(prompts[0]).toContain('Steam profile: none');
    await call(setChatSettings, 'POST', { capabilities: { stores: false } });
    reply = block(STEAM);
    const off = await answer();
    expect(prompts[1]).not.toContain('[[change:store]]');
    expect(off.message.changes).toBeUndefined();
  });

  it('leaves the guide out of chats about anything else', async () => {
    reply = 'Fine.';
    await answer('How are the tests doing?');
    expect(prompts[0]).not.toContain('[[change:store]]');
    expect(prompts[0]).not.toContain('Store releases');
  });

  it('saves the Steam profile only on Apply, with promotions off whatever the answer says', async () => {
    reply = block({ ...STEAM, appId: '480', promotions: true });
    const a = await answer();
    expect(a.message.text).toBe("It's ready to apply.");
    expect(a.message.changes![0]).toMatchObject({ kind: 'store', status: 'proposed', profile: STEAM });
    expect(await ctx.store.getSteamRecords()).toHaveLength(0);
    const res = await apply(a);
    expect(res.status).toBe(200);
    expect((res.body as ChatChangeResponse).change!.status).toBe('applied');
    expect((await ctx.store.getSteamRecords())[0]).toMatchObject({ game: GAME, appId: 480, steamId: STEAM_ID, promotions: false });
  });

  it('takes a whole upload profile, with no SteamID, and shows it back', async () => {
    await ctx.store.putMachine({ machine: 'Grokkenberg', kind: 'claude-code', beatAt: clock.toISOString(), agentctl: { sha256: 'x', autoUpdate: true, messages: true } } as never);
    const upload = {
      name: 'Friends test',
      depotId: '481',
      machine: 'Grokkenberg',
      package: 'Saved/Release/Windows',
      build: 'v0.46.0 (abc1234)',
      steps: [
        { title: 'Check', kind: 'check', script: 'Scripts/up.ps1', says: ['READY {build}'] },
        { title: 'Upload', kind: 'upload', script: 'Scripts/up.ps1', args: ['-Upload'], firstArgs: ['-First'], never: ['ERROR'] },
      ],
    };
    reply = block({ store: 'steam', appId: 480, stagingBranch: 'friends-test', upload });
    const a = await answer();
    expect(prompts[0]).toContain('"kind": "check" | "preview" | "upload"');
    expect((await apply(a)).status).toBe(200);
    expect((await ctx.store.getSteamRecords())[0]).toMatchObject({ steamId: '', promotions: false, upload: { depotId: 481, machine: 'Grokkenberg' } });
    reply = 'Done.';
    await answer('Is the Steam profile set?');
    expect(prompts.at(-1)).toContain('no build yet, so the next upload is the first');
  });

  it('checks Steam on Apply when the key is set, and keeps promotions as the person has them', async () => {
    ctx.env.STEAM_PUBLISHER_KEY = 'A'.repeat(32);
    let betas: Record<string, unknown> = { public: { BuildID: 1 } };
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json({ response: url.includes('GetAppBetas') ? { betas } : { builds: { 1: { BuildID: 1, Description: 'v0.44.0' } } } }),
    );
    reply = block(STEAM);
    const a = await answer();
    const refused = await apply(a);
    expect(refused.status).toBe(502);
    expect((refused.body as { error: string }).error).toContain('no branch named staging');
    expect(await ctx.store.getSteamRecords()).toHaveLength(0);
    betas = { ...betas, staging: { BuildID: 1 } };
    expect((await apply(a)).status).toBe(200);
    const [r] = await ctx.store.getSteamRecords();
    await ctx.store.putSteamRecords([{ ...r!, promotions: true }]);
    expect((await apply(await answer())).status).toBe(200);
    expect((await ctx.store.getSteamRecords())[0]!.promotions).toBe(true);
    expect(prompts.at(-1)).toContain('players have v0.44.0');
    expect(prompts.join()).not.toContain('A'.repeat(32));
    // Another app starts off again.
    reply = block({ ...STEAM, appId: 481 });
    expect((await apply(await answer())).status).toBe(200);
    expect((await ctx.store.getSteamRecords())[0]!.promotions).toBe(false);
  });

  it('saves an Epic profile, and says what it could not read', async () => {
    reply = block({ store: 'epic', portalUrl: PORTAL, storeUrl: null });
    expect((await apply(await answer('And Epic'))).status).toBe(200);
    expect((await ctx.store.getEpicRecords())[0]).toMatchObject({ game: GAME, portalUrl: PORTAL, storeUrl: null });
    reply = block({ ...STEAM, steamId: '12' });
    const bad = await answer();
    expect(bad.message.changes).toBeUndefined();
    expect(bad.message.text).toContain('SteamID is 17 digits');
  });
});

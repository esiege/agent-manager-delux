import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type TaskSearchResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { forgetTaskTexts, searchTasks } from '../src/handlers/taskSearch';
import { saveTask } from '../src/handlers/tasks';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';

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

const save = (body: Record<string, unknown>) => call(saveTask, 'POST', '/api/v1/tasks', { key, body: { agentId: SESSION, points: 3, ...body } });
const search = async (q: string, extra = '') => (await call(searchTasks, 'GET', `/api/v1/tasks/search?q=${encodeURIComponent(q)}${extra}`, { owner: true })).body as TaskSearchResponse;

beforeEach(async () => {
  resetAuthState();
  forgetTaskTexts();
  clock = new Date('2026-12-04T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  const res = await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } });
  key = (res.body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', {
    key,
    body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaverlogger', project: 'Twisted Vanworld', state: 'idle' },
  });
});

describe('task search', () => {
  it('finds words in descriptions, every project, titles first, with the part of the description round them', async () => {
    await save({ key: 'T-1', title: 'Online: host and join over the internet', body: '## Asked\nUse the Epic Online Services sandbox (Live) and its four ids.' });
    await save({ key: 'T-2', title: 'Epic: image generation', body: 'Stories about images.' });
    await save({ key: 'T-3', title: 'Snow on the roofs', body: 'Winter.' });
    clock = new Date('2026-12-04T13:00:00Z');
    await save({ project: 'Shroomancer', key: 'S-1', title: 'Store page', body: 'Épic screenshots for the store.' });

    const r = await search('epic');
    expect(r.words).toEqual(['epic']);
    expect(r.hits.map((h) => [h.project, h.key, h.in])).toEqual([
      ['Twisted Vanworld', 'T-2', 'title'],
      // The latest added first; accents don't count.
      ['Shroomancer', 'S-1', 'description'],
      ['Twisted Vanworld', 'T-1', 'description'],
    ]);
    expect(r.hits[2]!.snippet).toContain('Epic Online Services sandbox');
    expect(r.hits[0]!.snippet).toBeNull();

    // Every word, some in the title and some in the description; a phrase in quotes stays whole.
    expect((await search('online sandbox')).hits.map((h) => h.key)).toEqual(['T-1']);
    expect((await search('"epic online"')).hits.map((h) => h.key)).toEqual(['T-1']);
    expect((await search('"online epic"')).hits).toEqual([]);
    expect((await search('epic', '&project=shroomancer')).hits.map((h) => h.key)).toEqual(['S-1']);
    expect((await search('   ')).hits).toEqual([]);
  });

  it('needs the owner or a machine key', async () => {
    expect((await call(searchTasks, 'GET', '/api/v1/tasks/search?q=epic')).status).toBe(401);
    expect((await call(searchTasks, 'GET', '/api/v1/tasks/search?q=epic', { key })).status).toBe(200);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentMessage } from '@agent-manager-delux/shared';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChat, savePictures, saveTexts, startChat, wrapLines } from '../src/chat';
import type { ClaudeOptions } from '../src/review';
import type { Config } from '../src/config';

const config = { machine: 'pc', messages: true } as Config;
const message = (chat: AgentMessage['chat']) => ({ id: 'm1', agentId: 'pc/claude/s1', chat }) as AgentMessage;

describe('startChat', () => {
  it('starts agentctl chat-run in the folder of a session of the project', async () => {
    const start = vi.fn(async () => undefined);
    const ack = await startChat(config, message({ project: 'Vanworld', thread: 't1', question: 'q1' }), start, () => 'C:/games/vanworld');
    expect(start).toHaveBeenCalledWith(['chat-run', 'Vanworld', 't1', 'q1', '--cwd', 'C:/games/vanworld'], 'C:/games/vanworld');
    expect(ack).toEqual({ id: 'm1', machine: 'pc', status: 'delivered' });
  });

  it('says why when there is no folder to answer from', async () => {
    const ack = await startChat(config, message({ project: 'Vanworld', thread: 't1', question: 'q1' }), vi.fn(), () => null);
    expect(ack).toMatchObject({ status: 'failed', reason: expect.stringContaining('no record of a session of Vanworld') });
  });
});

describe('savePictures', () => {
  it('saves each picture and says where, and what failed', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'chat-pics-')), 'q1');
    const pic = (id: string, about: string) => ({ id, contentType: 'image/png', name: `${id}.png`, bytes: 3, path: `/chat/media?media=${id}`, about });
    const fetchFile = async (path: string) => {
      if (path.includes('gone')) throw new Error('404');
      return Buffer.from('png');
    };
    const text = await savePictures(config, [pic('a1', 'sent with the question'), pic('gone', 'on T-3')], dir, fetchFile);
    const file = join(dir, '1-a1.png');
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('png');
    expect(text).toContain(`- ${file}: sent with the question (a1.png)`);
    expect(text).toContain("couldn't be fetched: 404");
  });

  it('says nothing when there are none', async () => {
    expect(await savePictures(config, [], 'unused')).toBe('');
  });
});

describe('saveTexts', () => {
  it('saves a long message with no line too long to read, and loses no words', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'chat-texts-')), 'q1');
    const long = `${'word '.repeat(100_000)}THE END\nLast line`;
    const said = await saveTexts([{ id: 'a', chars: long.length, name: 'message-a.txt', path: '/x' }], dir, async () => long);
    const saved = readFileSync(join(dir, 'message-a.txt'), 'utf8');
    expect(Math.max(...saved.split('\n').map((l) => l.length))).toBeLessThanOrEqual(1000);
    expect(saved.split(/\s+/)).toEqual(long.split(/\s+/));
    expect(said).toContain('message-a.txt');
    expect(wrapLines('x'.repeat(2500)).replace(/\n/g, '')).toBe('x'.repeat(2500));
  });
});

describe('runChat', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('ends the session, and sends no answer, once the manager says the question no longer waits', async () => {
    const posted: string[] = [];
    vi.stubGlobal('fetch', async (url: string | URL) => {
      const path = String(url);
      posted.push(path);
      return new Response(JSON.stringify(path.includes('/chat/job') ? { prompt: 'Hi', resume: 'sess-aaaa1' } : { ok: false }), { status: 200 });
    });
    const ask = vi.fn((_p: string, _c: string, _r?: string, _t?: number, _on?: unknown, opts?: ClaudeOptions) => {
      opts!.onText!('So far', null, []);
      return new Promise<{ text: string; sessionId: null; usd: null; failed: string }>((done) =>
        opts!.stop!.addEventListener('abort', () => done({ text: '', sessionId: null, usd: null, failed: 'Stopped' })),
      );
    });
    await runChat({ url: 'https://manager.test', key: 'k', machine: 'pc' } as unknown as Config, 'Vanworld', 't1', 'q1', '.', ask, () => null);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(posted.some((p) => p.includes('/chat/partial'))).toBe(true);
    expect(posted.some((p) => p.includes('/chat/answer'))).toBe(false);
  });
});

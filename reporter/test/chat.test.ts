import { describe, expect, it, vi } from 'vitest';
import type { AgentMessage } from '@agent-manager-delux/shared';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { savePictures, startChat } from '../src/chat';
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

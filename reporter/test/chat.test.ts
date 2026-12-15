import { describe, expect, it, vi } from 'vitest';
import type { AgentMessage } from '@agent-manager-delux/shared';
import { startChat } from '../src/chat';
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

import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { PING_ARGS, pingAccounts, pingLimits } from '../src/ping';

const posts = vi.hoisted(() => [] as { path: string; body: unknown }[]);
vi.mock('../src/send', () => ({
  post: async (_config: unknown, path: string, body: unknown) => {
    posts.push({ path, body });
    return {};
  },
}));

// What Claude Code 2.1.340 printed for a ping, trimmed.
const EVENT = {
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'allowed',
    resetsAt: 1796854800,
    rateLimitType: 'five_hour',
    unifiedWindows: {
      five_hour: { utilization: 0.01, resetsAt: 1796854800, status: 'allowed' },
      seven_day: { utilization: 0.88, resetsAt: 1796986800, status: 'allowed' },
    },
  },
};

describe('pinging an account', () => {
  it('reads the 5-hour and weekly windows from the rate limit event', () => {
    const out = ['{"type":"system","subtype":"init"}', JSON.stringify(EVENT), '{"type":"result","result":"ok"}', ''].join('\n');
    expect(pingLimits(out)).toEqual({
      fiveHour: { usedPercent: 1, resetsAt: '2026-12-09T22:20:00.000Z' },
      sevenDay: { usedPercent: 88, resetsAt: '2026-12-11T11:00:00.000Z' },
    });
    // Only the window the event names, when it has no others.
    const one = { type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'seven_day', utilization: 0.5, resetsAt: 1796986800 } };
    expect(pingLimits(JSON.stringify(one))).toEqual({ fiveHour: null, sevenDay: { usedPercent: 50, resetsAt: '2026-12-11T11:00:00.000Z' } });
    expect(pingLimits('{"type":"result"}\nnot json rate_limit_event')).toBeNull();
  });

  it('asks for the cheapest request: Haiku, no system prompt, tools, settings or MCP servers', () => {
    expect(PING_ARGS).toEqual(expect.arrayContaining(['-p', 'stream-json', '--verbose', 'haiku', '--strict-mcp-config', '--no-session-persistence']));
    expect(PING_ARGS[PING_ARGS.indexOf('--tools') + 1]).toBe('');
    expect(PING_ARGS[PING_ARGS.indexOf('--setting-sources') + 1]).toBe('');
  });

  it('sends what each ping found, or why it failed', async () => {
    const config: Config = { url: 'http://127.0.0.1:9', key: 'k', machine: 'pc', messages: true };
    const found = { fiveHour: null, sevenDay: { usedPercent: 0, resetsAt: '2026-12-11T11:00:00.000Z' } };
    await pingAccounts(config, [{ id: 'p1', subscription: 'jls' }, { id: 'p2', subscription: 'main' }], async (sub) => (sub === 'jls' ? found : { failed: 'Claude Code was not found' }));
    expect(posts).toEqual([
      { path: '/subscriptions/ping-result', body: { id: 'p1', machine: 'pc', ...found } },
      { path: '/subscriptions/ping-result', body: { id: 'p2', machine: 'pc', failed: 'Claude Code was not found' } },
    ]);
  });
});

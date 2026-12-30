import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { beat } from '../src/daemon';

// The manager's answer to a beat carries its orders, and takes over 5 seconds with many loops.
describe('a slow answer to a heartbeat', () => {
  let home: string;
  let server: Server;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'agentctl-beat-'));
    process.env.AGENT_MANAGER_HOME = home;
  });
  afterEach(() => {
    server.close();
    delete process.env.AGENT_MANAGER_HOME;
    rmSync(home, { recursive: true, force: true });
  });

  it('is waited for, and its orders are acted on', async () => {
    const acks: string[] = [];
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (!req.url!.endsWith('/heartbeat')) {
          acks.push(`${req.url} ${body}`);
          return res.end('{"ok":true}');
        }
        setTimeout(() => res.end(JSON.stringify({ ok: true, stored: { alive: 0, stopped: [], unknown: [] }, warnings: [], taskStarts: [{ start: 's1', project: 'game', key: 'T-12' }] })), 6000);
      });
    }).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    // Messages off: the order is answered with why, and opens nothing.
    await beat({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key: 'k', machine: 'pc', messages: false });
    expect(acks).toHaveLength(1);
    expect(acks[0]).toContain('/tasks/start-ack');
    expect(acks[0]).toContain('Messages are off');
    expect(readFileSync(join(home, 'reporter.log'), 'utf8')).not.toContain('Could not reach');
  }, 20_000);
});

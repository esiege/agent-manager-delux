import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalsScript, askForApprovals } from '../src/approvals';
import type { Config } from '../src/config';

const posts = vi.hoisted(() => [] as { path: string; body: unknown }[]);
vi.mock('../src/send', () => ({
  post: async (_config: unknown, path: string, body: unknown) => {
    posts.push({ path, body });
    return {};
  },
}));

const config: Config = { url: 'http://127.0.0.1:9', key: 'k', machine: 'pc', messages: true };
const askedAt = '2026-12-09T19:00:00.000Z';
let home: string;

beforeEach(() => {
  posts.length = 0;
  home = mkdtempSync(join(tmpdir(), 'am-approvals-home-'));
  process.env.AGENT_MANAGER_HOME = home;
});
afterEach(() => {
  delete process.env.AGENT_MANAGER_HOME;
});

describe('turning approvals on when the site asks', () => {
  it('asks Y or N in the window, and turns them on only after a Y', () => {
    const s = approvalsScript({ machine: 'pc & "x"', askedAt, node: 'C:\\node.exe', agentctl: 'C:\\am\\agentctl.js' });
    const lines = s.split('\r\n');
    const choice = lines.findIndex((l) => l.startsWith('choice /c YN'));
    const install = lines.findIndex((l) => l.endsWith('install --allow-approvals'));
    expect(choice).toBeGreaterThan(0);
    expect(install).toBeGreaterThan(lines.indexOf(':yes'));
    expect(lines.indexOf(':yes')).toBeGreaterThan(choice);
    expect(lines.slice(choice + 1, lines.indexOf(':yes'))).toEqual(['if errorlevel 2 goto no', 'if errorlevel 1 goto yes', 'goto no']);
    expect(s).toContain(`"C:\\node.exe" "C:\\am\\agentctl.js" approvals-report ${askedAt} declined`);
    expect(s).toContain('on pc  x.'); // the machine name can't break out of the echo
  });

  it("opens the window and says so; says why not when it can't", async () => {
    const opened: string[] = [];
    const open = async (c: { file: string; args: string[] }) => void opened.push(c.args.join(' '));
    await askForApprovals(config, { askedAt }, open, 'win32');
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain('start "Approvals"');
    const file = readdirSync(join(home, 'resume')).find((f) => f.startsWith('approvals-'));
    expect(readFileSync(join(home, 'resume', file!), 'utf8')).toContain('choice /c YN');
    expect(posts).toEqual([{ path: '/agentctl/approvals-ack', body: { machine: 'pc', askedAt, status: 'opened' } }]);

    posts.length = 0;
    await askForApprovals({ ...config, messages: false }, { askedAt }, open, 'win32');
    await askForApprovals(config, { askedAt }, open, 'linux');
    await askForApprovals({ ...config, approvals: true }, { askedAt }, open, 'win32');
    await askForApprovals(config, { askedAt: 'now & del' }, open, 'win32');
    expect(opened).toHaveLength(1);
    expect(posts.map((p) => (p.body as { status: string; reason?: string }).reason ?? (p.body as { status: string }).status)).toEqual([
      expect.stringContaining('Messages are off'),
      expect.stringContaining('Windows only'),
      'on',
    ]);
  });
});

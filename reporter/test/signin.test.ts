import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { extensionClaude, findClaude, signInAccounts, signInReason, signInScript } from '../src/signin';
import { savedAccountVariables } from '../src/userVariable';

const posts = vi.hoisted(() => [] as { path: string; body: unknown }[]);
vi.mock('../src/send', () => ({
  post: async (_config: unknown, path: string, body: unknown) => {
    posts.push({ path, body });
    return {};
  },
}));

const config: Config = { url: 'http://127.0.0.1:9', key: 'k', machine: 'pc', messages: true };
const order = { id: 'abc123', subscription: 'second-ultra', name: 'Second Ultra' };
let home: string;

/** A home folder with the Claude Code extension at these versions. */
function extensions(versions: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'am-signin-'));
  for (const v of versions) {
    const bin = join(dir, '.vscode', 'extensions', `anthropic.claude-code-${v}-win32-x64`, 'resources', 'native-binary');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'claude.exe'), '');
  }
  return dir;
}

beforeEach(() => {
  posts.length = 0;
  home = mkdtempSync(join(tmpdir(), 'am-signin-home-'));
  process.env.AGENT_MANAGER_HOME = home;
});
afterEach(() => {
  delete process.env.AGENT_MANAGER_HOME;
});

describe('finding Claude Code', () => {
  it('takes claude on the PATH, else the newest VS Code extension', () => {
    expect(findClaude(() => 'C:\\npm\\claude.cmd', extensions(['2.1.340']))).toBe('C:\\npm\\claude.cmd');
    // 2.1.340 is newer than 2.1.99, though not by its name's letters.
    const dir = extensions(['2.1.99', '2.1.340', '2.0.500']);
    expect(findClaude(() => null, dir)).toContain('anthropic.claude-code-2.1.340-win32-x64');
    expect(extensionClaude(mkdtempSync(join(tmpdir(), 'am-none-')))).toBeNull();
  });
});

describe('the sign-in window', () => {
  const script = signInScript({
    id: 'abc123',
    name: "Bob's plan ü",
    variable: 'CLAUDE_SUB_SECOND_ULTRA',
    claude: "C:\\Users\\O'Neil\\claude.exe",
    node: 'C:\\Program Files\\nodejs\\node.exe',
    agentctl: 'C:\\Users\\me\\.agent-manager\\agentctl.js',
  });

  it('runs the sign-in, saves the token in the variable and reports, with every value quoted', () => {
    expect(script).toContain("$variable = 'CLAUDE_SUB_SECOND_ULTRA'");
    expect(script).toContain("$claude = 'C:\\Users\\O''Neil\\claude.exe'");
    expect(script).toContain("$name = 'Bob''s plan ?'");
    expect(script).toContain("-ArgumentList 'setup-token'");
    expect(script).toContain("[Environment]::SetEnvironmentVariable($variable, $token, 'User')");
    expect(script).toContain("'signin-report', 'abc123', $status");
    // The session variables the heartbeat inherited are cleared first.
    expect(script).toContain("'^CLAUDE(CODE|_CODE_\\w+)$'");
    // Read the same in any code page.
    expect(/^[\x09\x0A\x0D\x20-\x7E]*$/.test(script)).toBe(true);
  });

  it.runIf(process.platform === 'win32')('is a script Windows PowerShell can parse', () => {
    const file = join(home, 'signin.ps1');
    writeFileSync(file, `\uFEFF${script}`, 'utf8');
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-Command', `$e = $null; $null = [System.Management.Automation.Language.Parser]::ParseFile('${file}', [ref]$null, [ref]$e); $e.Count`],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(out.trim()).toBe('0');
  });
});

describe("the accounts saved on this PC", () => {
  it('lists the CLAUDE_SUB_ variables with a value, by name only', () => {
    const reg = [
      'HKEY_CURRENT_USER\\Environment',
      '    Path    REG_EXPAND_SZ    C:\\bin',
      '    CLAUDE_SUB_JLS    REG_SZ    sk-ant-oat01-x',
      '    CLAUDE_SUB_EMPTY    REG_SZ    ',
      '    claude_sub_api_credits    REG_SZ    sk-ant-api03-y',
      '',
    ].join('\r\n');
    expect(savedAccountVariables({}, 'win32', () => reg)).toEqual(['CLAUDE_SUB_API_CREDITS', 'CLAUDE_SUB_JLS']);
    expect(savedAccountVariables({}, 'win32', () => null)).toEqual([]);
    expect(savedAccountVariables({ CLAUDE_SUB_X: 'token', CLAUDE_SUB_Y: ' ', HOME: '/h' }, 'linux')).toEqual(['CLAUDE_SUB_X']);
  });
});

describe('acting on sign-in orders', () => {
  it('opens a window for each and says so, or why not', async () => {
    const opened: { file: string; args: string[] }[] = [];
    const open = async (command: { file: string; args: string[] }) => {
      opened.push(command);
    };
    await signInAccounts({ ...config, messages: false }, [order], open, () => 'claude.exe', 'win32');
    await signInAccounts(config, [order], open, () => null, 'win32');
    await signInAccounts(config, [order], open, () => 'claude.exe', 'linux');
    expect(opened).toHaveLength(0);
    expect(posts.map((p) => (p.body as { reason: string }).reason)).toEqual([
      expect.stringContaining('Messages are off'),
      expect.stringContaining("Couldn't find Claude Code"),
      expect.stringContaining('Windows only'),
    ]);

    posts.length = 0;
    await signInAccounts(config, [order, { ...order, id: 'bad id"' }], open, () => 'C:\\claude.exe', 'win32');
    expect(opened).toHaveLength(1);
    expect(opened[0]!.args[0]).toMatch(/^\/d \/c start "Sign in" powershell\.exe -NoProfile -ExecutionPolicy Bypass -File ".*signin-abc123\.ps1"$/);
    const file = join(home, 'resume', 'signin-abc123.ps1');
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain("$variable = 'CLAUDE_SUB_SECOND_ULTRA'");
    expect(posts).toEqual([{ path: '/subscriptions/sign-in-ack', body: { id: 'abc123', machine: 'pc', status: 'opened' } }]);
  });

  it('says why a window failed', () => {
    expect(signInReason('exit', '1', 'pc')).toContain('ended with code 1 on pc');
    expect(signInReason('no-token', undefined, 'pc')).toContain('saw no token');
    expect(signInReason(undefined, undefined, 'pc')).toBe('The sign-in failed on pc');
  });
});

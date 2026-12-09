// Signing an account in on this PC, asked for from the Subscriptions tab (shared/src/subscriptions.ts).
// The heartbeat gets the order and opens a PowerShell window that runs Claude Code's own sign-in,
// `claude setup-token`, which opens Claude's page in the browser. When it ends, the window reads
// the token off its own screen (it prints it there), saves it in the account's user variable and
// clears the screen. The token goes nowhere else: not to agentctl, a file or the manager, which
// hears only "saved" or why not, through `agentctl signin-report`.
// Only with messages on: the same trust as opening a loop's session.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { subscriptionVar, type SignInAckInput, type SignInOrder } from '@agent-manager-delux/shared';
import { UsageError } from './args';
import { loadConfig, type Config } from './config';
import { logLine } from './files';
import { paths } from './paths';
import { spawnWindow } from './resume';
import { post } from './send';

/** A sign-in's id as the manager makes them: nothing else goes in a file name or the script. */
const SIGN_IN_ID = /^[A-Za-z0-9-]{1,40}$/;

/** Where editors keep their extensions, under the user's home: Claude Code's VS Code extension carries its own claude.exe. */
const EXTENSION_DIRS = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf'];

/** `where claude`: the claude.exe or claude.cmd on the PATH, or null. */
function whereClaude(): string | null {
  try {
    const out = execFileSync('where', ['claude'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
    const found = out.split(/\r?\n/).map((l) => l.trim());
    return found.find((l) => /\.exe$/i.test(l)) ?? found.find((l) => /\.cmd$/i.test(l)) ?? null;
  } catch {
    return null;
  }
}

/** "2.1.340" from "anthropic.claude-code-2.1.340-win32-x64", as numbers to compare. */
function extensionVersion(name: string): number[] {
  const m = /^anthropic\.claude-code-(\d+(?:\.\d+)*)/.exec(name);
  return m ? m[1]!.split('.').map(Number) : [];
}

function newer(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** The claude.exe in the newest Claude Code extension under these editors' folders, or null. */
export function extensionClaude(home: string = homedir()): string | null {
  const found: { exe: string; version: number[] }[] = [];
  for (const editor of EXTENSION_DIRS) {
    const dir = join(home, editor, 'extensions');
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.startsWith('anthropic.claude-code-')) continue;
      const exe = join(dir, name, 'resources', 'native-binary', 'claude.exe');
      if (existsSync(exe)) found.push({ exe, version: extensionVersion(name) });
    }
  }
  found.sort((a, b) => newer(b.version, a.version));
  return found[0]?.exe ?? null;
}

/** Claude Code on this PC: `claude` on the PATH, else the one inside the VS Code extension. Null when neither is there. */
export function findClaude(where: () => string | null = whereClaude, home: string = homedir()): string | null {
  return where() ?? extensionClaude(home);
}

/** A PowerShell single-quoted string: only ' needs doubling. */
const ps = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * The window's script. It runs `claude setup-token` in its own console, so the sign-in looks and
 * works as in a terminal (a code can be pasted if the browser can't hand it back), and watches its
 * screen for the token while it runs: the last one seen is saved. If none was seen, the person can
 * paste it. Then the screen and the scrollback are cleared, and agentctl tells the manager how it went.
 */
export function signInScript(o: { id: string; name: string; variable: string; claude: string; node: string; agentctl: string }): string {
  // ASCII only, so the file reads the same in any code page; the name comes in through a string.
  const name = o.name.replace(/[^\x20-\x7E]/g, '?');
  return [
    "$ErrorActionPreference = 'Continue'",
    `$name = ${ps(name)}`,
    `$variable = ${ps(o.variable)}`,
    `$claude = ${ps(o.claude)}`,
    "$Host.UI.RawUI.WindowTitle = 'Sign in: ' + $name",
    // The heartbeat started inside a session: Claude Code would take this for a session nested in it.
    "Get-ChildItem Env: | Where-Object { $_.Name -match '^CLAUDE(CODE|_CODE_\\w+)$' } | ForEach-Object { Remove-Item -LiteralPath ('Env:' + $_.Name) }",
    'function Send-Result([string]$status, [string]$why, [string]$code) {',
    `  $a = @(${ps(o.agentctl)}, 'signin-report', ${ps(o.id)}, $status)`,
    "  if ($why) { $a += @('--why', $why) }",
    "  if ($code) { $a += @('--code', $code) }",
    `  & ${ps(o.node)} @a | Out-Null`,
    '}',
    'function Stop-Failed([string]$why, [string]$code, [string]$text) {',
    "  Write-Host ''",
    '  Write-Host $text',
    '  Send-Result failed $why $code',
    "  Read-Host 'Press Enter to close this window' | Out-Null",
    '  exit 1',
    '}',
    // What the console shows now, a row a string: the window and a little above it.
    'function Read-Screen {',
    '  $raw = $Host.UI.RawUI',
    '  $width = $raw.BufferSize.Width',
    '  $bottom = [Math]::Min($raw.BufferSize.Height - 1, [Math]::Max($raw.CursorPosition.Y, $raw.WindowPosition.Y + $raw.WindowSize.Height - 1))',
    '  $top = [Math]::Max([Math]::Max(0, $bottom - 200), [Math]::Min($raw.WindowPosition.Y, $raw.CursorPosition.Y) - 10)',
    '  $cells = $raw.GetBufferContents((New-Object System.Management.Automation.Host.Rectangle 0, $top, ($width - 1), $bottom))',
    '  $rows = New-Object System.Collections.Generic.List[string]',
    '  for ($y = 0; $y -le $cells.GetUpperBound(0); $y++) {',
    '    $sb = New-Object System.Text.StringBuilder $width',
    '    for ($x = 0; $x -le $cells.GetUpperBound(1); $x++) { [void]$sb.Append($cells.GetValue($y, $x).Character) }',
    '    $rows.Add($sb.ToString())',
    '  }',
    '  return ,$rows.ToArray()',
    '}',
    // The last token on those rows. A long one wraps: the rows after it that hold only token characters carry on.
    'function Find-Token([string[]]$rows) {',
    '  $found = $null',
    '  $edge = "[\\s\\u2500-\\u257F]"',
    '  for ($i = 0; $i -lt $rows.Count; $i++) {',
    "    $m = [regex]::Match($rows[$i], 'sk-ant-oat[A-Za-z0-9_-]+')",
    '    if (-not $m.Success) { continue }',
    '    $token = $m.Value',
    "    $rest = $rows[$i].Substring($m.Index + $m.Length) -replace $edge, ''",
    '    $j = $i + 1',
    "    while ($rest -eq '' -and $j -lt $rows.Count) {",
    "      $next = $rows[$j] -replace \"^$edge+|$edge+$\", ''",
    "      if ($next -notmatch '^[A-Za-z0-9_-]+$') { break }",
    '      $token += $next',
    '      $j++',
    '    }',
    "    if ($token -match '^sk-ant-oat\\d+-[A-Za-z0-9_-]{20,}$') { $found = $token }",
    '  }',
    '  return $found',
    '}',
    "Write-Host ''",
    "Write-Host ('Signing in ' + $name + ' on this PC.')",
    "Write-Host \"Claude's sign-in page opens in your browser. Check that it names this account before you authorize. If it names another, close this window, log out of claude.ai in that browser, and press Sign in again on the Subscriptions tab.\"",
    "Write-Host ''",
    '$token = $null',
    '$code = $null',
    'try {',
    "  $p = Start-Process -FilePath $claude -ArgumentList 'setup-token' -NoNewWindow -PassThru",
    // Reading Handle now keeps ExitCode readable after it ends.
    '  $null = $p.Handle',
    '  while (-not $p.HasExited) {',
    '    Start-Sleep -Milliseconds 800',
    '    $t = Find-Token (Read-Screen)',
    '    if ($t) { $token = $t }',
    '  }',
    '  $p.WaitForExit()',
    '  $t = Find-Token (Read-Screen)',
    '  if ($t) { $token = $t }',
    '  $code = $p.ExitCode',
    '} catch {',
    "  Stop-Failed 'start' '' (\"Couldn't start Claude Code's sign-in: \" + $_.Exception.Message)",
    '}',
    'if (-not $token) {',
    "  Write-Host ''",
    "  Write-Host \"This window couldn't read a token on its screen. If you can see one above, copy it and paste it here (it won't show), then press Enter. Enter alone gives up.\"",
    "  $secure = Read-Host 'Token' -AsSecureString",
    '  $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))',
    "  $plain = $plain -replace '\\s', ''",
    "  if ($plain -match '^sk-ant-[A-Za-z0-9_-]{20,}$') { $token = $plain }",
    '  $plain = $null',
    '}',
    'if (-not $token) {',
    "  if ($code -and $code -ne 0) { Stop-Failed 'exit' ([string]$code) ('The sign-in ended with code ' + $code + ' and no token was saved.') }",
    "  Stop-Failed 'no-token' '' 'No token was saved.'",
    '}',
    'try {',
    "  [Environment]::SetEnvironmentVariable($variable, $token, 'User')",
    '} catch {',
    "  Stop-Failed 'save' '' (\"Couldn't save the user variable \" + $variable + ': ' + $_.Exception.Message)",
    '}',
    '$token = $null',
    // The token is still on the screen and in the scrollback: clear both.
    'Clear-Host',
    "Write-Host ([string][char]27 + '[3J') -NoNewline",
    "Write-Host ('Saved ' + $name + ' on this PC, in the user variable ' + $variable + '. Loops on it can run here now.')",
    "Send-Result saved '' ''",
    "Write-Host 'This window closes in a few seconds.'",
    'Start-Sleep -Seconds 6',
    '',
  ].join('\r\n');
}

/** The command that opens the script in a console window of its own. */
export function signInCommand(script: string): { file: string; args: string[] } {
  const file = process.env.ComSpec ?? 'cmd.exe';
  return { file, args: [`/d /c start "Sign in" powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${script.replace(/"/g, '')}"`] };
}

async function ack(config: Config, input: SignInAckInput) {
  await post(config, '/subscriptions/sign-in-ack', input).catch((e: Error) => logLine(`sign in: could not report on ${input.id}: ${e.message}`));
}

/** Acts on the heartbeat's sign-in orders: opens a sign-in window for each, and says it did (or why not). */
export async function signInAccounts(
  config: Config,
  orders: SignInOrder[] | undefined,
  open: (command: { file: string; args: string[] }, cwd: string) => Promise<void> = spawnWindow,
  find: () => string | null = () => findClaude(),
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  for (const order of orders ?? []) {
    if (!SIGN_IN_ID.test(order.id)) continue;
    const fail = (reason: string) => {
      logLine(`sign in: ${order.subscription}: ${reason}`);
      return ack(config, { id: order.id, machine: config.machine, status: 'failed', reason });
    };
    if (!config.messages) {
      await fail(`Messages are off on ${config.machine}: run agentctl install --allow-messages there to sign accounts in from the manager`);
      continue;
    }
    if (platform !== 'win32') {
      await fail(`Sign in from the manager works on Windows only for now, not on ${platform}: run claude setup-token there`);
      continue;
    }
    const variable = subscriptionVar(order.subscription);
    if (!variable) {
      await fail(`${order.subscription} isn't an account a token is saved for`);
      continue;
    }
    const claude = find();
    if (!claude) {
      await fail(`Couldn't find Claude Code on ${config.machine}: no claude on the PATH, and no Claude Code extension in VS Code`);
      continue;
    }
    const dir = join(dirname(paths.config()), 'resume');
    const file = join(dir, `signin-${order.id}.ps1`);
    try {
      mkdirSync(dir, { recursive: true });
      // With a byte-order mark, so Windows PowerShell reads it as UTF-8.
      writeFileSync(file, `﻿${signInScript({ id: order.id, name: order.name, variable, claude, node: process.execPath, agentctl: paths.script() })}`, 'utf8');
      await open(signInCommand(file), dir);
    } catch (e) {
      await fail(`Couldn't open the sign-in window: ${(e as Error).message}`);
      continue;
    }
    logLine(`sign in: opened the window for ${order.subscription}`);
    await ack(config, { id: order.id, machine: config.machine, status: 'opened' });
  }
}

/** Why a sign-in failed, from what its window reported. */
export function signInReason(why: string | undefined, code: string | undefined, machine: string): string {
  switch (why) {
    case 'exit':
      return `Claude Code's sign-in ended with code ${code || '?'} on ${machine}, and no token was saved`;
    case 'no-token':
      return `The sign-in on ${machine} ended, but its window saw no token on its screen and none was pasted`;
    case 'save':
      return `${machine} couldn't save the token in its user variable`;
    case 'start':
      return `Claude Code's sign-in couldn't start on ${machine}`;
    default:
      return `The sign-in failed on ${machine}`;
  }
}

/** `agentctl signin-report <id> saved|failed [--why ...] [--code n]`: the sign-in window says how it went. */
export async function signInReportCommand(positional: string[], flags: Record<string, string>): Promise<void> {
  const [id, status] = positional;
  if (!id || !SIGN_IN_ID.test(id) || (status !== 'saved' && status !== 'failed')) throw new UsageError('Usage: agentctl signin-report <id> saved|failed [--why exit|no-token|save|start] [--code n]');
  const config = loadConfig();
  const input: SignInAckInput = { id, machine: config.machine, status, ...(status === 'failed' ? { reason: signInReason(flags.why, flags.code, config.machine) } : {}) };
  await post(config, '/subscriptions/sign-in-ack', input, 15_000);
}

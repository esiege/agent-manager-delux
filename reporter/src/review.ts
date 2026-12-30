// Reviewing a loop from Agent Manager Delux: the owner asks for a review, and the heartbeat on the
// PC that ran the loop starts a reviewer for it: a fresh Claude Code session in the loop's folder
// that can only read (Read, Grep, Glob), with no window. Only with messages on (`agentctl install
// --allow-messages`): the same trust as Resume. The reviewer gets the manager's questions and
// numbers, and evidence only this PC has: what the loop's session did in its latest runs, tool by
// tool (from its transcript), and the project's recent commits. Its answer goes back as JSON.
// When the Subscriptions tab puts reviews on an API key, the job names it and the reviewer runs
// on that key (from the PC's user variable), so it draws on the plan's monthly API credits.
// Otherwise the job names the Claude plans to try, best first: one at its limit gives way to the next.

import { spawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { CHAT_STEP_LIMITS, MAIN_SUBSCRIPTION, subscriptionVar, type ChatStep } from '@agent-manager-delux/shared';
import type {
  LockReviewAnswerInput,
  LockReviewJob,
  LockReviewLaunchInput,
  LockReviewOrder,
  TestReviewAnswerInput,
  TestReviewJob,
  TestReviewOrder,
  TokenReviewAnswerInput,
  TokenReviewJob,
  TokenReviewOrder,
  LoopReviewAnswer,
  LoopReviewAnswerInput,
  LoopReviewJob,
  LoopReviewLaunchInput,
  LoopReviewOrder,
  TaskReviewAnswerInput,
  TaskReviewJob,
  TaskReviewLaunchInput,
  TaskReviewOrder,
  WriteResponse,
} from '@agent-manager-delux/shared';
import type { Config } from './config';
import { logLine } from './files';
import { findRepoRoot, repoSummary } from './git';
import { home, paths } from './paths';
import { get, post, SendError } from './send';
import { listSessions, readContext } from './sessions';
import { toolSource } from './tokenBreakdown';
import { readUserVariable } from './userVariable';

// ---- The heartbeat's side: start a reviewer for each order ----

type Start = (args: string[], cwd: string) => Promise<void>;

/** Acts on the heartbeat's review orders: starts a reviewer for each, and says how that went. */
export async function reviewLoops(config: Config, orders: LoopReviewOrder[] | undefined, start: Start = startReviewer): Promise<void> {
  for (const order of orders ?? []) {
    const ack = (status: LoopReviewLaunchInput['status'], reason?: string) => {
      if (reason) logLine(`review: ${order.name}: ${reason}`);
      return post(config, '/loops/review-launch', { loop: order.loop, review: order.review, machine: config.machine, status, ...(reason ? { reason } : {}) } satisfies LoopReviewLaunchInput).catch(
        (e: Error) => logLine(`review: could not report on ${order.name}: ${e.message}`),
      );
    };
    if (!config.messages) {
      await ack('failed', `Messages are off on ${config.machine}: run agentctl install --allow-messages there to let a review start its own session`);
      continue;
    }
    const sessions = listSessions();
    // The loop's own session; one of the same project will do for the folder.
    const own = sessions.find((s) => s.agentId === order.agentId);
    const session = own ?? sessions.filter((s) => order.project && s.project === order.project).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    if (!session || !existsSync(session.cwd)) {
      await ack('failed', session ? `The loop's folder is gone: ${session.cwd}` : `${config.machine} no longer has a record of a session in this project`);
      continue;
    }
    try {
      await start(['loop', 'review-run', order.loop, order.review, '--cwd', session.cwd, ...(own ? ['--session', own.sessionId] : [])], session.cwd);
    } catch (e) {
      await ack('failed', `Couldn't start the reviewer: ${(e as Error).message}`);
      continue;
    }
    logLine(`review: started a reviewer for ${order.name}`);
    await ack('started');
  }
}

/**
 * Acts on the heartbeat's orders for reviews of a project's tasks: starts a reviewer in the folder
 * of the session named (one of the same project will do), and says how that went.
 */
export function reviewTaskProjects(config: Config, orders: TaskReviewOrder[] | undefined, start: Start = startReviewer): Promise<void> {
  return reviewProjects(config, orders, { what: 'task review', launch: '/tasks/review-launch', command: 'tasks' }, start);
}

/** The same for reviews of a project's tests: agentctl tests review-run. */
export function reviewTestProjects(config: Config, orders: TestReviewOrder[] | undefined, start: Start = startReviewer): Promise<void> {
  return reviewProjects(config, orders, { what: 'test review', launch: '/tests/review-launch', command: 'tests' }, start);
}

/** The same for reviews of where a project's tokens go: agentctl tokens review-run. */
export function reviewTokenProjects(config: Config, orders: TokenReviewOrder[] | undefined, start: Start = startReviewer): Promise<void> {
  return reviewProjects(config, orders, { what: 'token review', launch: '/tokens/review-launch', command: 'tokens' }, start);
}

/** The same for reviews of a project's locks: agentctl locks review-run. */
export function reviewLockProjects(config: Config, orders: LockReviewOrder[] | undefined, start: Start = startReviewer): Promise<void> {
  return reviewProjects(config, orders, { what: 'lock review', launch: '/locks/review-launch', command: 'locks' }, start);
}

async function reviewProjects(
  config: Config,
  orders: (TaskReviewOrder | LockReviewOrder | TestReviewOrder | TokenReviewOrder)[] | undefined,
  kind: { what: string; launch: string; command: 'tasks' | 'locks' | 'tests' | 'tokens' },
  start: Start,
): Promise<void> {
  for (const order of orders ?? []) {
    const ack = (status: TaskReviewLaunchInput['status'], reason?: string) => {
      if (reason) logLine(`${kind.what}: ${order.project}: ${reason}`);
      return post(config, kind.launch, { project: order.project, review: order.review, machine: config.machine, status, ...(reason ? { reason } : {}) } satisfies TaskReviewLaunchInput & LockReviewLaunchInput).catch(
        (e: Error) => logLine(`${kind.what}: could not report on ${order.project}: ${e.message}`),
      );
    };
    if (!config.messages) {
      await ack('failed', `Messages are off on ${config.machine}: run agentctl install --allow-messages there to let a review start its own session`);
      continue;
    }
    const sessions = listSessions();
    const same = (p: string | null | undefined) => (p ?? '').trim().toLowerCase() === order.project.trim().toLowerCase();
    const session =
      sessions.find((s) => s.agentId === order.agentId && existsSync(s.cwd)) ??
      sessions.filter((s) => same(s.project) && existsSync(s.cwd)).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    if (!session) {
      await ack('failed', `${config.machine} has no record of a session of ${order.project} whose folder is still there`);
      continue;
    }
    try {
      await start([kind.command, 'review-run', order.project, order.review, '--cwd', session.cwd], session.cwd);
    } catch (e) {
      await ack('failed', `Couldn't start the reviewer: ${(e as Error).message}`);
      continue;
    }
    logLine(`${kind.what}: started a reviewer for ${order.project}`);
    await ack('started');
  }
}

function startReviewer(args: string[], cwd: string): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [process.argv[1] ?? paths.script(), ...args], { cwd, detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', fail);
    child.once('spawn', () => {
      child.unref();
      done();
    });
  });
}

// ---- The loop session's transcript, as evidence ----

/** Only this much of the end of a transcript is read: the latest runs are there. */
const DIGEST_BYTES = 48 * 1024 * 1024;
const DIGEST_RUNS = 8;
const DIGEST_MAX_CHARS = 14_000;

export interface RunWindow {
  startedAt: string;
  endedAt: string | null;
  idle: boolean;
  note: string | null;
}

type Block = { type?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; is_error?: boolean };
type DigestLine = {
  type?: string;
  isSidechain?: boolean;
  timestamp?: string;
  message?: { id?: string; content?: unknown; usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } };
};

interface Call {
  tool: string;
  what: string;
  at: number;
  seconds: number | null;
  failed: boolean;
}

interface RunDigest {
  window: RunWindow;
  calls: Call[];
  output: number;
  /** The context the last message of the run was sent with. */
  context: number;
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const span = (s: number) => (s < 90 ? `${Math.round(s)}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`);

/** What a tool call was, in a few words: the command, the file, the pattern. */
function describe(tool: string, input: Record<string, unknown> | undefined, cwd: string): string {
  const str = (k: string) => (typeof input?.[k] === 'string' ? (input[k] as string) : '');
  const rel = (p: string) => {
    const a = p.replace(/\\/g, '/');
    const root = cwd.replace(/\\/g, '/').replace(/\/$/, '');
    return a.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? a.slice(root.length + 1) : a;
  };
  if (tool === 'Bash' || tool === 'PowerShell') return short(str('command').replace(/\s+/g, ' ').trim(), 110);
  if (tool === 'Read' || tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit') return rel(str('file_path'));
  if (tool === 'Grep' || tool === 'Glob') return short(`${str('pattern')}${str('path') ? ` in ${rel(str('path'))}` : ''}`, 110);
  if (tool === 'Agent' || tool === 'Task') return short(str('description') || str('subagent_type'), 110);
  if (tool === 'Skill') return str('skill');
  return '';
}

function readTail(file: string, bytes: number): string {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    closeSync(fd);
  }
}

/** The transcript of a session: the one its tokens are counted from, else by its id under Claude Code's projects. */
export function transcriptOf(sessionId: string): string | null {
  const known = readContext(sessionId).usagePath;
  if (known && existsSync(known)) return known;
  const root = join(homedir(), '.claude', 'projects');
  try {
    for (const dir of readdirSync(root)) {
      const file = join(root, dir, `${sessionId}.jsonl`);
      if (existsSync(file)) return file;
    }
  } catch {
    // No projects folder.
  }
  return null;
}

/** The tool calls and tokens of each run, from transcript text. Best effort: the format is Claude Code's own. */
export function digestRuns(text: string, windows: RunWindow[], cwd: string, now = Date.now()): RunDigest[] {
  const runs: RunDigest[] = windows.map((window) => ({ window, calls: [], output: 0, context: 0 }));
  const bounds = windows.map((w) => [Date.parse(w.startedAt), w.endedAt ? Date.parse(w.endedAt) : now] as const);
  const first = Math.min(...bounds.map(([from]) => from));
  const runAt = (t: number) => runs[bounds.findIndex(([from, to]) => t >= from && t <= to)];
  const open = new Map<string, Call>();
  const counted = new Set<string>();
  for (const raw of text.split('\n')) {
    if (!raw.includes('"tool_use"') && !raw.includes('"tool_result"') && !raw.includes('"usage"')) continue;
    let line: DigestLine;
    try {
      line = JSON.parse(raw) as DigestLine;
    } catch {
      continue;
    }
    if (line.isSidechain || !line.timestamp) continue;
    const at = Date.parse(line.timestamp);
    if (!(at >= first)) continue;
    const content = Array.isArray(line.message?.content) ? (line.message!.content as Block[]) : [];
    if (line.type === 'assistant') {
      const run = runAt(at);
      const u = line.message?.usage;
      if (run && u) {
        // One line a content block, each repeating its message's usage: output counts once a message.
        const id = line.message?.id ?? raw.length.toString();
        if (!counted.has(id)) {
          counted.add(id);
          run.output += u.output_tokens ?? 0;
        }
        run.context = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      }
      for (const b of content) {
        if (b?.type !== 'tool_use' || !b.id || !b.name) continue;
        const call: Call = { tool: b.name, what: describe(b.name, b.input, cwd), at, seconds: null, failed: false };
        open.set(b.id, call);
        run?.calls.push(call);
      }
    } else if (line.type === 'user') {
      for (const b of content) {
        if (b?.type !== 'tool_result' || !b.tool_use_id) continue;
        const call = open.get(b.tool_use_id);
        if (!call) continue;
        call.seconds = Math.max(0, (at - call.at) / 1000);
        call.failed = b.is_error === true;
        open.delete(b.tool_use_id);
      }
    }
  }
  return runs;
}

/** The digest as text for the reviewer: each run's shape, then what repeats from run to run. */
export function digestText(runs: RunDigest[]): string {
  const withCalls = runs.filter((r) => r.calls.length > 0);
  if (withCalls.length === 0) return 'Nothing of these runs is in the part of the transcript that was read.';
  const lines: string[] = [];
  for (const r of withCalls) {
    const w = r.window;
    const took = w.endedAt ? (Date.parse(w.endedAt) - Date.parse(w.startedAt)) / 1000 : null;
    const byTool = new Map<string, { n: number; s: number }>();
    for (const c of r.calls) {
      const t = byTool.get(c.tool) ?? { n: 0, s: 0 };
      t.n++;
      t.s += c.seconds ?? 0;
      byTool.set(c.tool, t);
    }
    const tools = [...byTool.entries()].sort((a, b) => b[1].s - a[1].s).map(([name, t]) => `${name} ×${t.n} (${span(t.s)})`);
    const failed = r.calls.filter((c) => c.failed).length;
    lines.push(
      `Run ${w.startedAt.slice(5, 16).replace('T', ' ')} UTC${took !== null ? `, ${span(took)}` : ', still going'}${w.idle ? ', nothing to do' : ''}: ${r.calls.length} tool calls` +
        `${failed ? `, ${failed} failed` : ''}; ${Math.round(r.output / 1000)}k tokens written; context ${Math.round(r.context / 1000)}k at its end.${w.note ? ` Note: ${short(w.note, 160)}` : ''}`,
    );
    lines.push(`  By tool: ${tools.join(', ')}`);
    const slow = [...r.calls].filter((c) => (c.seconds ?? 0) >= 5).sort((a, b) => (b.seconds ?? 0) - (a.seconds ?? 0)).slice(0, 5);
    for (const c of slow) lines.push(`  ${span(c.seconds ?? 0)}  ${c.tool}: ${c.what}${c.failed ? '  (failed)' : ''}`);
  }
  // What comes back in most runs: the same files read, the same commands run.
  const n = withCalls.length;
  if (n >= 3) {
    const tally = (pick: (c: Call) => string | null) => {
      const seen = new Map<string, { runs: number; times: number; seconds: number }>();
      for (const r of withCalls) {
        const inRun = new Set<string>();
        for (const c of r.calls) {
          const key = pick(c);
          if (!key) continue;
          const t = seen.get(key) ?? { runs: 0, times: 0, seconds: 0 };
          t.times++;
          t.seconds += c.seconds ?? 0;
          if (!inRun.has(key)) t.runs++;
          inRun.add(key);
          seen.set(key, t);
        }
      }
      return [...seen.entries()].filter(([, t]) => t.runs >= Math.max(3, Math.ceil(n * 0.6))).sort((a, b) => b[1].seconds - a[1].seconds || b[1].times - a[1].times);
    };
    const reads = tally((c) => (c.tool === 'Read' && c.what ? c.what : null)).slice(0, 15);
    if (reads.length) {
      lines.push(`Files read in most of these ${n} runs:`);
      for (const [file, t] of reads) lines.push(`  ${file}: in ${t.runs} runs, ${t.times} times`);
    }
    const commands = tally((c) => ((c.tool === 'Bash' || c.tool === 'PowerShell') && c.what ? short(c.what, 70) : null)).slice(0, 15);
    if (commands.length) {
      lines.push(`Commands run in most of these ${n} runs:`);
      for (const [command, t] of commands) lines.push(`  ${command}: in ${t.runs} runs, ${t.times} times, ${span(t.seconds / t.times)} each`);
    }
    const [oldest, newest] = [withCalls[withCalls.length - 1]!, withCalls[0]!];
    if (oldest.context && newest.context) lines.push(`Context carried: ${Math.round(oldest.context / 1000)}k at the oldest of these runs, ${Math.round(newest.context / 1000)}k at the newest.`);
  }
  const text = lines.join('\n');
  return text.length > DIGEST_MAX_CHARS ? `${text.slice(0, DIGEST_MAX_CHARS)}\n(cut)` : text;
}

/** The evidence this PC adds to a review: the loop session's latest runs, and the project's recent commits. */
export function reviewEvidence(job: LoopReviewJob, cwd: string, sessionId: string | undefined, log: string | null): string {
  const parts: string[] = [];
  // The runs the loop's own session made, newest first.
  const own = job.loop.runs.filter((r) => r.agentId === job.loop.agentId);
  const windows = own.slice(0, DIGEST_RUNS);
  // A run a question names by its start (the outlier finding does) is digested too, though older.
  const asked = job.review.questions.join('\n');
  for (const r of own.slice(DIGEST_RUNS)) if (asked.includes(`${r.startedAt.slice(0, 16).replace('T', ' ')} UTC`)) windows.push(r);
  const file = sessionId ? transcriptOf(sessionId) : null;
  if (file && windows.length) {
    try {
      parts.push(`## What the loop's session did in its latest runs, and any run a question names (from its transcript on this PC; times are how long each tool call took)\n${digestText(digestRuns(readTail(file, DIGEST_BYTES), windows, cwd))}`);
    } catch (e) {
      parts.push(`## The loop's session\nIts transcript could not be read: ${(e as Error).message}`);
    }
  } else parts.push("## The loop's session\nIts transcript is not on this PC any more, so there is no record of what its runs did tool by tool.");
  if (log) parts.push(`## The project's latest commits (hash, month-day time, subject)\n${log}`);
  return parts.join('\n\n');
}

// ---- The reviewer itself ----

/** How long the reviewer may take. */
const REVIEW_TIMEOUT_MS = 30 * 60_000;

interface ClaudeResult {
  text: string;
  sessionId: string | null;
  usd: number | null;
  /** Input, output and cache writes, without cache reads. Missing when it didn't say. */
  tokens?: number;
  failed: string | null;
}

/**
 * Where Claude Code is on this PC: on the PATH, where its own installer puts it, or inside the
 * VS Code extension (the newest one), which brings its own and puts nothing on the PATH.
 */
export function findClaude(env: NodeJS.ProcessEnv = process.env, home = homedir()): string | null {
  const win = process.platform === 'win32';
  const names = win ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const inDir = (dir: string) => names.map((n) => join(dir, n)).find((p) => existsSync(p)) ?? null;
  if (env.AGENT_MANAGER_CLAUDE && existsSync(env.AGENT_MANAGER_CLAUDE)) return env.AGENT_MANAGER_CLAUDE;
  const dirs = [...(env.PATH ?? env.Path ?? '').split(win ? ';' : ':').filter(Boolean), join(home, '.local', 'bin'), join(home, '.claude', 'local')];
  for (const dir of dirs) {
    const found = inDir(dir);
    if (found) return found;
  }
  for (const editor of ['.vscode', '.vscode-insiders', '.cursor', '.windsurf']) {
    const root = join(home, editor, 'extensions');
    let extensions: string[];
    try {
      extensions = readdirSync(root).filter((d) => d.startsWith('anthropic.claude-code-'));
    } catch {
      continue;
    }
    // Newest version first: "2.1.334" over "2.1.99".
    const version = (d: string) => (/(\d+)\.(\d+)\.(\d+)/.exec(d) ?? []).slice(1).map(Number);
    extensions.sort((a, b) => {
      const [x, y] = [version(a), version(b)];
      return (y[0] ?? 0) - (x[0] ?? 0) || (y[1] ?? 0) - (x[1] ?? 0) || (y[2] ?? 0) - (x[2] ?? 0);
    });
    for (const ext of extensions) {
      const found = inDir(join(root, ext, 'resources', 'native-binary'));
      if (found) return found;
    }
  }
  return null;
}

/** What a run signs in with: an API key, or a plan's saved token; neither for the PC's own sign-in. */
export interface RunOn {
  apiKey?: string;
  token?: string;
}

/** The environment a reviewer runs in: on the API key or plan given, else the PC's own sign-in. */
export function reviewerEnv(env: NodeJS.ProcessEnv, on: RunOn = {}): NodeJS.ProcessEnv {
  // The heartbeat was started from inside a session: without these gone, Claude Code takes the
  // reviewer for a session nested in that one and refuses to start.
  // AGENT_MANAGER_QUIET: the reviewer is not an agent to show on the Agents tab (agentctl's hooks say nothing).
  const out: NodeJS.ProcessEnv = { ...Object.fromEntries(Object.entries(env).filter(([name]) => !/^CLAUDE(CODE|_CODE_\w+)$/.test(name))), AGENT_MANAGER_QUIET: '1' };
  if (on.apiKey) {
    // A bearer token outranks an API key in Claude Code: without it gone, the key would go unused.
    delete out.ANTHROPIC_AUTH_TOKEN;
    out.ANTHROPIC_API_KEY = on.apiKey;
  } else if (on.token) {
    // Both outrank a plan's token.
    delete out.ANTHROPIC_AUTH_TOKEN;
    delete out.ANTHROPIC_API_KEY;
    out.CLAUDE_CODE_OAUTH_TOKEN = on.token;
  }
  return out;
}

/** How a run differs from a reviewer's: another model, no tools at all, a short system prompt of its own. */
export interface ClaudeOptions {
  model?: string;
  tools?: 'none';
  systemPrompt?: string;
  /** Folders outside the working one the session may read (pictures for a chat). */
  addDirs?: string[];
  /** Hears the reply so far as it's written (the message under way; a new message starts it over), and what the session is doing. */
  onText?: (soFar: string, doing: string | null, steps: ChatStep[]) => void;
  /** Ends the run early: its reply isn't wanted any more. */
  stop?: AbortSignal;
}

type ClaudeOutput = { type?: unknown; result?: unknown; session_id?: unknown; total_cost_usd?: unknown; is_error?: unknown; usage?: Record<string, unknown> };

const used = (u: Record<string, unknown>) => ['input_tokens', 'output_tokens', 'cache_creation_input_tokens'].reduce((n, k) => n + (typeof u[k] === 'number' ? (u[k] as number) : 0), 0);

const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** What a tool was given, a line a field: "pattern: chatPartial". */
export function toolInput(input: Record<string, unknown>): string {
  return Object.entries(input)
    .map(([k, v]) => `${k}: ${cut(typeof v === 'string' ? v : JSON.stringify(v) ?? '', 400)}`)
    .join('\n');
}

/** A tool result's text: a string, or text blocks. */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('\n');
  return '';
}

/** A tool call in a few words: "Reading ChatPage.tsx". */
export function toolDoing(name: unknown, input: Record<string, unknown>): string {
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const file = (v: unknown) => str(v).split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  const cut = (t: string) => (t.length > 60 ? `${t.slice(0, 57)}...` : t);
  switch (name) {
    case 'Read':
      return file(input.file_path) ? `Reading ${cut(file(input.file_path))}` : 'Reading a file';
    case 'Grep':
      return str(input.pattern) ? `Searching for "${cut(str(input.pattern))}"` : 'Searching the files';
    case 'Glob':
      return str(input.pattern) ? `Looking for ${cut(str(input.pattern))}` : 'Looking for files';
    default:
      return typeof name === 'string' && name ? `Using ${cut(name)}` : 'Working';
  }
}

/**
 * Reads Claude Code's stream-json lines as they come: the text of the message under way goes to `onText`,
 * and the last line, the result, is what `--output-format json` would have printed.
 */
export function streamReader(onText: (soFar: string, doing: string | null, steps: ChatStep[]) => void): { add(chunk: string): void; result(): ClaudeOutput | null } {
  let rest = '';
  let soFar = '';
  let doing: string | null = null;
  let result: ClaudeOutput | null = null;
  // What it did on the way, for the page's steps; the tool calls by their id, to put each result with its call.
  const steps: ChatStep[] = [];
  const calls = new Map<string, ChatStep>();
  const step = (s: Omit<ChatStep, 'n'>) => {
    const made = { n: steps.length ? steps.at(-1)!.n + 1 : 0, ...s };
    steps.push(made);
    if (steps.length > CHAT_STEP_LIMITS.steps) steps.shift();
    return made;
  };
  const tell = () => onText(soFar, doing, steps);
  type Block = { type?: string; id?: unknown; name?: unknown; input?: Record<string, unknown>; tool_use_id?: unknown; content?: unknown };
  const line = (l: string) => {
    if (!l.trim()) return;
    let v: {
      type?: string;
      event?: { type?: string; delta?: { type?: string; text?: unknown; thinking?: unknown }; content_block?: { type?: string } };
      message?: { content?: Block[] | string };
    } & ClaudeOutput;
    try {
      v = JSON.parse(l) as typeof v;
    } catch {
      return;
    }
    const content = Array.isArray(v.message?.content) ? v.message.content : [];
    if (v.type === 'result') result = v;
    else if (v.type === 'assistant') {
      // A tool it calls: said in a few words while it waits, and kept as a step.
      const tools = content.filter((b) => b.type === 'tool_use');
      for (const tool of tools) {
        const id = typeof tool.id === 'string' ? tool.id : '';
        if (id && calls.has(id)) continue;
        const made = step({ kind: 'tool', title: toolDoing(tool.name, tool.input ?? {}), detail: toolInput(tool.input ?? {}), result: null });
        if (id) calls.set(id, made);
      }
      if (tools.length) {
        doing = toolDoing(tools.at(-1)!.name, tools.at(-1)!.input ?? {});
        tell();
      }
    } else if (v.type === 'user') {
      // What the tools gave back.
      let any = false;
      for (const b of content.filter((x) => x.type === 'tool_result')) {
        const call = typeof b.tool_use_id === 'string' ? calls.get(b.tool_use_id) : undefined;
        if (!call) continue;
        call.result = cut(toolResultText(b.content), CHAT_STEP_LIMITS.result);
        any = true;
      }
      if (any) tell();
    } else if (v.type === 'stream_event' && v.event) {
      if (v.event.type === 'message_start') {
        // What it wrote before going on (a tool call, more thinking) is a step; the answer is the last message's text.
        if (soFar.trim()) step({ kind: 'note', title: 'Wrote', detail: cut(soFar.trim(), CHAT_STEP_LIMITS.detail) });
        soFar = '';
      } else if (v.event.type === 'content_block_start' && v.event.content_block?.type === 'thinking') {
        doing = 'Thinking';
        step({ kind: 'thinking', title: 'Thinking', detail: '' });
        tell();
      } else if (v.event.type === 'content_block_delta' && v.event.delta?.type === 'thinking_delta' && typeof v.event.delta.thinking === 'string') {
        const last = steps.at(-1);
        if (last?.kind === 'thinking' && last.detail.length < CHAT_STEP_LIMITS.detail) {
          last.detail = cut(last.detail + v.event.delta.thinking, CHAT_STEP_LIMITS.detail);
          tell();
        }
      } else if (v.event.type === 'content_block_delta' && v.event.delta?.type === 'text_delta' && typeof v.event.delta.text === 'string') {
        soFar += v.event.delta.text;
        doing = null;
        tell();
      }
    }
  };
  return {
    add(chunk) {
      rest += chunk;
      const lines = rest.split('\n');
      rest = lines.pop() ?? '';
      lines.forEach(line);
    },
    result() {
      if (rest) line(rest);
      rest = '';
      return result;
    },
  };
}

/**
 * The settings a streamed run needs (the thinking summed up), as a file: passed as JSON text, the
 * Windows shell a claude.cmd runs through strips its quotes and Claude Code refuses it.
 */
export function streamSettingsFile(): string {
  const file = join(home(), 'chat-settings.json');
  const want = JSON.stringify({ showThinkingSummaries: true });
  try {
    if (readFileSync(file, 'utf8') === want) return file;
  } catch {
    // Not there yet.
  }
  mkdirSync(home(), { recursive: true });
  writeFileSync(file, want);
  return file;
}

/** Runs Claude Code once with no window, read-only, the prompt on its input; on the API key or plan given. */
export function runClaude(prompt: string, cwd: string, resume?: string, timeoutMs = REVIEW_TIMEOUT_MS, on?: RunOn, opts: ClaudeOptions = {}): Promise<ClaudeResult> {
  return new Promise((done) => {
    const env = reviewerEnv(process.env, on);
    const args = [
      '-p',
      '--output-format',
      // Streaming for the page: with the thinking summed up, which is otherwise left empty.
      ...(opts.onText ? ['stream-json', '--verbose', '--include-partial-messages', '--settings', streamSettingsFile()] : ['json']),
      ...(opts.tools === 'none' ? ['--tools', ''] : ['--allowedTools', 'Read,Grep,Glob']),
      ...(opts.model ? ['--model', opts.model] : []),
      ...(opts.systemPrompt ? ['--system-prompt', opts.systemPrompt] : []),
      ...(opts.addDirs ?? []).flatMap((d) => ['--add-dir', d]),
      ...(resume && /^[A-Za-z0-9-]{8,64}$/.test(resume) ? ['--resume', resume] : []),
    ];
    const claude = findClaude();
    if (!claude) return done({ text: '', sessionId: null, usd: null, failed: 'Claude Code was not found on this PC: not on the PATH, and not in a VS Code extension' });
    // A claude.cmd (an npm install) needs the shell: an empty argument or one with spaces goes in quotes (none has quotes of its own).
    const viaShell = /\.cmd$/i.test(claude);
    const quoted = args.map((a) => (a === '' || /\s/.test(a) ? `"${a}"` : a));
    const child = viaShell
      ? spawn(`"${claude}" ${quoted.join(' ')}`, { cwd, env, shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      : spawn(claude, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let over = false;
    const finish = (r: ClaudeResult) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      done(r);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ text: '', sessionId: null, usd: null, failed: `The reviewer took longer than ${timeoutMs / 60_000} minutes and was stopped` });
    }, timeoutMs);
    const halt = () => {
      child.kill();
      finish({ text: '', sessionId: null, usd: null, failed: 'Stopped' });
    };
    if (opts.stop?.aborted) halt();
    else opts.stop?.addEventListener('abort', halt, { once: true });
    const reader = opts.onText ? streamReader(opts.onText) : null;
    // As text, so a character split between two chunks comes whole.
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (text: string) => {
      if (reader) reader.add(text);
      else out += text;
    });
    child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    child.once('error', (e) => finish({ text: '', sessionId: null, usd: null, failed: `Claude Code could not be started: ${e.message}` }));
    child.once('close', (code) => {
      type Output = ClaudeOutput;
      const parsed = reader ? reader.result() : ((): Output | null => {
        try {
          const v = JSON.parse(out.trim()) as unknown;
          return v && typeof v === 'object' ? (v as Output) : null;
        } catch {
          // Not the JSON it was asked for: an error message, most likely.
          return null;
        }
      })();
      const text = typeof parsed?.result === 'string' ? parsed.result : out;
      const failed = code !== 0 || parsed?.is_error === true ? `Claude Code ended with code ${code}: ${short((text || err).trim().replace(/\s+/g, ' '), 400) || 'it said nothing'}` : null;
      finish({ text, sessionId: typeof parsed?.session_id === 'string' ? parsed.session_id : null, usd: typeof parsed?.total_cost_usd === 'number' ? parsed.total_cost_usd : null, ...(parsed?.usage ? { tokens: used(parsed.usage) } : {}), failed });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(prompt);
  });
}

/** Reads a user variable: the API key or plan token a run signs in with. */
type ReadKey = (name: string) => string | null;

/** A run that ended because its account can't answer now: at its limit, or its sign-in no longer works. */
const ACCOUNT_STOP = /\b(?:hit|reached) your\b.*\blimit\b|\blimit reached\b|\busage limit\b|failed to authenticate|invalid (?:api key|bearer token)|oauth token|not logged in|run \/login/i;

/**
 * What a job may run on, in order: its API key alone, or each plan this PC has a token for (main is
 * its own sign-in). Without the API key here it's refused, rather than run on a plan.
 */
export function runsOn(job: { apiKey?: { id: string; name: string } | null; plans?: { id: string; name: string }[] }, readKey: ReadKey): { name: string; on: RunOn }[] | { failed: string } {
  if (job.apiKey) {
    const name = subscriptionVar(job.apiKey.id);
    const apiKey = name && readKey(name);
    if (!apiKey) return { failed: `No API key for ${job.apiKey.name} on this PC: save it as the user variable ${name ?? job.apiKey.id}, as the Subscriptions tab shows` };
    return [{ name: job.apiKey.name, on: { apiKey } }];
  }
  const runs: { name: string; on: RunOn }[] = [];
  for (const plan of job.plans ?? []) {
    const name = subscriptionVar(plan.id);
    const token = name && readKey(name);
    if (plan.id === MAIN_SUBSCRIPTION) runs.push({ name: plan.name, on: {} });
    else if (token) runs.push({ name: plan.name, on: { token } });
  }
  return runs.length ? runs : [{ name: 'Main account', on: {} }];
}

/** Asks on the first account, moving to the next (and staying there) when one is at its limit or signed out. */
export function askOnFirstWithRoom(ask: typeof runClaude, runs: { name: string; on: RunOn }[]) {
  let at = 0;
  return async (prompt: string, cwd: string, resume?: string, timeoutMs?: number, opts?: ClaudeOptions): Promise<ClaudeResult> => {
    for (;;) {
      const run = await ask(prompt, cwd, resume, timeoutMs, runs[at]!.on, opts);
      if (!run.failed || !ACCOUNT_STOP.test(run.failed)) return run;
      if (at >= runs.length - 1) return runs.length > 1 ? { ...run, failed: `${runs[at]!.name}: ${run.failed} (tried ${runs.map((r) => r.name).join(', then ')})` } : run;
      logLine(`${runs[at]!.name} can't answer now, trying ${runs[at + 1]!.name}: ${run.failed}`);
      at++;
    }
  };
}

/** The JSON object in a reply that should have been nothing else: fenced, or with words around it. */
export function extractJson(text: string): Record<string, unknown> | null {
  const tries = [text.trim(), ...[...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]!.trim()).reverse()];
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  if (from >= 0 && to > from) tries.push(text.slice(from, to + 1));
  for (const t of tries) {
    try {
      const v = JSON.parse(t) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch {
      // The next one.
    }
  }
  return null;
}

/** Leaves out the references that are not files in the project, and says how many there were. */
export function checkRefs(answer: Record<string, unknown>, cwd: string): number {
  let dropped = 0;
  const real = (ref: unknown) => {
    if (typeof ref !== 'string') return false;
    const path = ref.trim().replace(/:[\d,\s-]+$/, '');
    const ok = path !== '' && existsSync(resolve(cwd, path));
    if (!ok) dropped++;
    return ok;
  };
  for (const key of ['working', 'notWorking', 'issues', 'suggestions', 'answers']) {
    const list = answer[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === 'object' && Array.isArray((item as { refs?: unknown }).refs)) {
        (item as { refs: unknown[] }).refs = (item as { refs: unknown[] }).refs.filter(real);
      }
    }
  }
  return dropped;
}

/** What a reviewer run needs to know about its review: how to get its job and send its answer. */
interface ReviewTarget {
  /** For the log. */
  review: string;
  job: () => Promise<{ review: { answer: unknown; failed?: string | null }; prompt: string; apiKey?: { id: string; name: string } | null; plans?: { id: string; name: string }[] }>;
  send: (body: Omit<LoopReviewAnswerInput, 'loop' | 'review'>) => Promise<unknown>;
  /** This PC's evidence, after the prompt. */
  evidence: (job: never, log: string | null) => string;
}

/** Gets the job, adds this PC's evidence, runs the reviewer and sends its answer (one retry when it's refused), or why there is none. */
async function reviewOnce(target: ReviewTarget, cwd: string, ask: typeof runClaude, readKey: ReadKey): Promise<void> {
  const started = Date.now();
  const { review } = target;
  const fail = async (reason: string) => {
    logLine(`review ${review}: ${reason}`);
    await target.send({ failed: reason }).catch((e: Error) => logLine(`review ${review}: could not report: ${e.message}`));
  };
  let job: Awaited<ReturnType<ReviewTarget['job']>>;
  try {
    job = await target.job();
  } catch (e) {
    return fail(`Couldn't get the review from the manager: ${(e as Error).message}`);
  }
  if (job.review.answer || job.review.failed) return;
  const runs = runsOn(job, readKey);
  if ('failed' in runs) return fail(runs.failed);
  const askReviewer = askOnFirstWithRoom(ask, runs);
  const root = findRepoRoot(cwd);
  const repo = root ? repoSummary(root) : { sha: null, fileBase: null, log: null };
  const evidence = target.evidence(job as never, repo.log);
  const prompt =
    `${job.prompt}\n\n${evidence ? `${evidence}\n\n` : ''}` +
    `You have no shell here and report to no one: ignore any standing instruction to run commands, commit or report. ` +
    `Now do the review. Your whole reply is the JSON object.`;
  let run = await askReviewer(prompt, cwd);
  if (run.failed) return fail(run.failed);
  let usd = run.usd;
  for (let attempt = 0; ; attempt++) {
    const answer = extractJson(run.text);
    let problem: string;
    if (!answer) problem = 'Your reply was not a JSON object.';
    else {
      const refsDropped = checkRefs(answer, cwd);
      try {
        await target.send({
          answer: answer as unknown as LoopReviewAnswer,
          ...(repo.sha ? { source: { sha: repo.sha, fileBase: repo.fileBase } } : {}),
          cost: { usd, seconds: Math.round((Date.now() - started) / 1000) },
          ...(refsDropped ? { refsDropped } : {}),
        });
        logLine(`review ${review}: answered`);
        return;
      } catch (e) {
        if (!(e instanceof SendError) || e.status !== 400) return fail(`Couldn't send the answer: ${(e as Error).message}`);
        problem = `The answer was refused: ${e.message}`;
      }
    }
    // One more go, in the same session, with what was wrong.
    if (attempt >= 1 || !run.sessionId) return fail(`The reviewer's answer couldn't be used. ${problem}`);
    run = await askReviewer(`${problem} Reply again with the corrected JSON object and nothing else.`, cwd, run.sessionId);
    if (run.failed) return fail(run.failed);
    if (run.usd !== null) usd = (usd ?? 0) + run.usd;
  }
}

/**
 * `agentctl loop review-run <loop> <review> --cwd <folder> [--session <id>]`, started by the
 * heartbeat: gets the review's job, adds this PC's evidence, runs the reviewer and sends its
 * answer, or why there is none.
 */
export function runReview(config: Config, loop: string, review: string, cwd: string, sessionId: string | undefined, ask = runClaude, readKey: ReadKey = readUserVariable): Promise<void> {
  return reviewOnce(
    {
      review,
      job: () => get<LoopReviewJob>(config, `/loops/review-job?loop=${encodeURIComponent(loop)}&review=${encodeURIComponent(review)}&machine=${encodeURIComponent(config.machine)}`),
      send: (body) => post<WriteResponse<unknown>>(config, '/loops/review-answer', { loop, review, ...body }, 20_000),
      evidence: (job: LoopReviewJob, log) => reviewEvidence(job, cwd, sessionId, log),
    },
    cwd,
    ask,
    readKey,
  );
}

/**
 * `agentctl locks review-run <project> <review> --cwd <folder>`, started by the heartbeat for a
 * review of a project's locks: the same, with the project's recent commits as its evidence.
 */
export function runLockReview(config: Config, project: string, review: string, cwd: string, ask = runClaude, readKey: ReadKey = readUserVariable): Promise<void> {
  const ids = `project=${encodeURIComponent(project)}&review=${encodeURIComponent(review)}&machine=${encodeURIComponent(config.machine)}`;
  return reviewOnce(
    {
      review,
      job: () => get<LockReviewJob>(config, `/locks/review-job?${ids}`),
      send: (body) => post<WriteResponse<unknown>>(config, '/locks/review-answer', { project, review, ...(body as Omit<LockReviewAnswerInput, 'project' | 'review'>) }, 20_000),
      evidence: (_job, log) => (log ? `## The project's latest commits (hash, month-day time, subject)
${log}` : ''),
    },
    cwd,
    ask,
    readKey,
  );
}

/**
 * `agentctl tests review-run <project> <review> --cwd <folder>`, started by the heartbeat for a
 * review of a project's tests: the same, with the project's recent commits as its evidence.
 */
export function runTestReview(config: Config, project: string, review: string, cwd: string, ask = runClaude, readKey: ReadKey = readUserVariable): Promise<void> {
  const ids = `project=${encodeURIComponent(project)}&review=${encodeURIComponent(review)}&machine=${encodeURIComponent(config.machine)}`;
  return reviewOnce(
    {
      review,
      job: () => get<TestReviewJob>(config, `/tests/review-job?${ids}`),
      send: (body) => post<WriteResponse<unknown>>(config, '/tests/review-answer', { project, review, ...(body as Omit<TestReviewAnswerInput, 'project' | 'review'>) }, 20_000),
      evidence: (_job, log) => (log ? `## The project's latest commits (hash, month-day time, subject)\n${log}` : ''),
    },
    cwd,
    ask,
    readKey,
  );
}

// ---- What this PC's transcripts say about a project's tokens ----

/** The project's latest sessions here, this many, and only the end of each. */
const EVIDENCE_SESSIONS = 12;
const EVIDENCE_BYTES = 24 * 1024 * 1024;

/** The files read most and the longest outputs in transcript texts: what a token review looks into. Paths and commands stay on this PC. */
export function tokenEvidence(texts: string[], cwd: string): string {
  type Row = { times: number; chars: number; largest: number; sessions: Set<number> };
  const files = new Map<string, Row>();
  const outputs = new Map<string, Row>();
  const add = (to: Map<string, Row>, key: string, chars: number, session: number) => {
    const r = to.get(key) ?? { times: 0, chars: 0, largest: 0, sessions: new Set<number>() };
    r.times++;
    r.chars += chars;
    r.largest = Math.max(r.largest, chars);
    r.sessions.add(session);
    to.set(key, r);
  };
  texts.forEach((text, session) => {
    const open = new Map<string, { tool: string; what: string }>();
    for (const raw of text.split('\n')) {
      if (!raw.includes('"tool_use"') && !raw.includes('"tool_result"')) continue;
      let line: DigestLine;
      try {
        line = JSON.parse(raw) as DigestLine;
      } catch {
        continue;
      }
      if (!Array.isArray(line.message?.content)) continue;
      for (const b of line.message.content as (Block & { content?: unknown })[]) {
        if (b?.type === 'tool_use' && b.id && b.name) open.set(b.id, { tool: b.name, what: describe(b.name, b.input, cwd) || toolSource(b.name, b.input).replace(/^tool:/, '') });
        else if (b?.type === 'tool_result' && b.tool_use_id) {
          const call = open.get(b.tool_use_id);
          open.delete(b.tool_use_id);
          if (!call) continue;
          const chars = toolResultText(b.content).length;
          if (call.tool === 'Read') add(files, call.what, chars, session);
          else add(outputs, `${call.tool}: ${call.what}`, chars, session);
        }
      }
    }
  });
  const k = (chars: number) => `${(chars / 3000).toFixed(1)}K tokens`;
  const top = (from: Map<string, Row>) =>
    [...from]
      .sort((a, b) => b[1].chars - a[1].chars)
      .slice(0, 25)
      .map(([key, r]) => `- ${key}: ${r.times} times in ${r.sessions.size} sessions, about ${k(r.chars)} in all, the longest ${k(r.largest)}`);
  const parts: string[] = [];
  if (files.size) parts.push(`Files read, most text first:\n${top(files).join('\n')}`);
  if (outputs.size) parts.push(`Other tool calls by what came back, longest in all first:\n${top(outputs).join('\n')}`);
  return parts.length ? `## What the project's latest ${texts.length} sessions on this PC read (from their transcripts, sub-agents' left out)\n${parts.join('\n\n')}` : '';
}

/** The ends of the project's latest transcripts on this PC. */
function projectTranscripts(project: string): string[] {
  const same = (p: string | null | undefined) => (p ?? '').trim().toLowerCase() === project.trim().toLowerCase();
  const out: string[] = [];
  for (const s of listSessions().filter((x) => same(x.project)).sort((a, b) => b.startedAt.localeCompare(a.startedAt))) {
    if (out.length >= EVIDENCE_SESSIONS) break;
    const file = transcriptOf(s.sessionId);
    try {
      if (file) out.push(readTail(file, EVIDENCE_BYTES));
    } catch {
      // Gone, or not readable now: the others will do.
    }
  }
  return out;
}

/**
 * `agentctl tokens review-run <project> <review> --cwd <folder>`, started by the heartbeat for a
 * review of where a project's tokens go: the same, with what its transcripts here show and its
 * recent commits as evidence.
 */
export function runTokenReview(config: Config, project: string, review: string, cwd: string, ask = runClaude, readKey: ReadKey = readUserVariable): Promise<void> {
  const ids = `project=${encodeURIComponent(project)}&review=${encodeURIComponent(review)}&machine=${encodeURIComponent(config.machine)}`;
  return reviewOnce(
    {
      review,
      job: () => get<TokenReviewJob>(config, `/tokens/review-job?${ids}`),
      send: (body) => post<WriteResponse<unknown>>(config, '/tokens/review-answer', { project, review, ...(body as Omit<TokenReviewAnswerInput, 'project' | 'review'>) }, 20_000),
      evidence: (_job, log) => [tokenEvidence(projectTranscripts(project), cwd), log ? `## The project's latest commits (hash, month-day time, subject)\n${log}` : ''].filter(Boolean).join('\n\n'),
    },
    cwd,
    ask,
    readKey,
  );
}

/**
 * `agentctl tasks review-run <project> <review> --cwd <folder>`, started by the heartbeat for a
 * review of a project's tasks: the same, with the project's recent commits as its evidence.
 */
export function runTaskReview(config: Config, project: string, review: string, cwd: string, ask = runClaude, readKey: ReadKey = readUserVariable): Promise<void> {
  const ids = `project=${encodeURIComponent(project)}&review=${encodeURIComponent(review)}&machine=${encodeURIComponent(config.machine)}`;
  return reviewOnce(
    {
      review,
      job: () => get<TaskReviewJob>(config, `/tasks/review-job?${ids}`),
      send: (body) => post<WriteResponse<unknown>>(config, '/tasks/review-answer', { project, review, ...(body as Omit<TaskReviewAnswerInput, 'project' | 'review'>) }, 20_000),
      evidence: (_job, log) => (log ? `## The project's latest commits (hash, month-day time, subject)\n${log}` : ''),
    },
    cwd,
    ask,
    readKey,
  );
}

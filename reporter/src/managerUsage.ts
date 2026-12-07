// What Agent Manager Delux itself costs a session in tokens, read from its transcript beside the
// usage (transcript.ts readUsage): the Agent Manager Delux section of CLAUDE.md, which every
// request reads, and each agentctl command: the command line the agent wrote, what agentctl
// printed back, and both read again by every later request until the session is compacted.
// Nothing here has a tokenizer, so text counts at about 4 characters a token.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ManagerSourceUsage, ManagerUsage } from '@agent-manager-delux/shared';

export const CHARS_PER_TOKEN = 4;
export const tokensOf = (chars: number): number => (chars > 0 ? Math.ceil(chars / CHARS_PER_TOKEN) : 0);

/** The source the CLAUDE.md section counts under. */
export const INSTRUCTIONS = 'instructions';

/** The section's heading: "## Agent Manager Delux", or "## Agent Manager" in older installs. */
const HEADING = /^##\s+Agent Manager(?: Delux)?\s*$/;

/** The Agent Manager Delux section of a CLAUDE.md, heading included; empty when there is none. */
export function managerSection(text: string): string {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => HEADING.test(l.trim()));
  if (start < 0) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n').trimEnd();
}

/**
 * The section's tokens in the CLAUDE.md files a session started in `cwd` loads: the user's own,
 * and the project's (in `cwd` and each folder above it).
 */
export function instructionsTokens(cwd: string | undefined, home = homedir()): number {
  const files = new Set<string>([join(home, '.claude', 'CLAUDE.md')]);
  let dir = cwd;
  for (let i = 0; dir && i < 16; i++) {
    files.add(join(dir, 'CLAUDE.md'));
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  let chars = 0;
  for (const file of files) {
    try {
      chars += managerSection(readFileSync(file, 'utf8')).length;
    } catch {
      // No such file.
    }
  }
  return tokensOf(chars);
}

/** Commands whose second word says what they do ("loop run", "feedback ask"). */
const WITH_SUB: Record<string, readonly string[] | null> = {
  loop: ['run', 'status', 'end', 'set', 'reply', 'review', 'list'],
  feedback: ['ask', 'status', 'list'],
  release: ['plan', 'list', 'move'],
  tasks: null, // any word
  perf: null,
};

/** An agentctl call at the start of a shell command: `node "$HOME/.agent-manager/agentctl.js" story ...` or `agentctl story ...`. */
const CALL = /^(?:&\s*)?(?:node(?:\.exe)?\s+)?["']?[^\s"']*agentctl(?:\.js)?["']?\s+([a-z][a-z-]*)(?=\s|$)(?:\s+([a-z][a-z-]*)(?=\s|$|[;|&)]))?/;
/** Commands that don't add output of their own worth counting against agentctl's. */
const QUIET = /^(?:cd|pushd|popd|set-location|echo|write-host|write-output|true|:|tail|head|grep|select-object|select-string|out-null|out-string|sort|sleep)(?=\s|$)/i;

/** Splits a shell command at ; && || | and new lines, outside quotes. */
function segments(command: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < command.length) cur += command[i++]!;
      cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
      continue;
    }
    const two = command.slice(i, i + 2);
    if (c === ';' || c === '\n' || two === '&&' || two === '||' || c === '|') {
      out.push(cur);
      cur = '';
      if (two === '&&' || two === '||') i++;
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

export interface AgentctlCalls {
  /** Each agentctl call, with the length of its command line. */
  calls: { source: string; chars: number }[];
  /** True when the command runs nothing but agentctl (and quiet helpers), so its output is agentctl's. */
  only: boolean;
}

/** The agentctl calls in one shell command. */
export function agentctlCalls(command: string): AgentctlCalls {
  const calls: AgentctlCalls['calls'] = [];
  let only = true;
  for (const seg of segments(command)) {
    const m = CALL.exec(seg.replace(/^(?:[A-Z_][A-Z0-9_]*=\S*\s+)+/, ''));
    if (m) {
      const first = m[1]!;
      const subs = Object.prototype.hasOwnProperty.call(WITH_SUB, first) ? WITH_SUB[first] : undefined;
      let source = first;
      if (subs !== undefined && m[2] && (subs === null || subs.includes(m[2]))) source = `${first} ${m[2]}`;
      else if (first === 'feedback') source = 'feedback read';
      calls.push({ source, chars: seg.length });
    } else if (!QUIET.test(seg)) {
      only = false;
    }
  }
  return { calls, only: only && calls.length > 0 };
}

/** What a session's count carries from one read to the next. */
export interface ManagerState {
  /** Tokens of the CLAUDE.md section, read with every request. */
  sectionTokens: number;
  /** Manager tokens in the session's context now, per source: every later request reads them again. */
  carry: Record<string, number>;
}

type Block = { type?: string; id?: string; name?: string; input?: { command?: unknown }; tool_use_id?: string; content?: unknown };

const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

/** The text of a tool result: a string, or a list of text blocks. */
function resultChars(content: unknown): number {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const c of content as { type?: string; text?: unknown }[]) if (c?.type === 'text' && typeof c.text === 'string') n += c.text.length;
  return n;
}

/** Counts manager usage line by line, in transcript order. */
export class ManagerCounter {
  private readonly rows = new Map<string, Omit<ManagerSourceUsage, 'source'>>();
  /** Tool calls whose output is agentctl's, waiting for their result. */
  private readonly pending = new Map<string, string[]>();
  private carry: Record<string, number>;
  private requests = 0;

  constructor(private readonly state: ManagerState) {
    this.carry = { ...state.carry };
  }

  private row(source: string) {
    let row = this.rows.get(source);
    if (!row) this.rows.set(source, (row = { calls: 0, written: 0, added: 0, reread: 0 }));
    return row;
  }

  private hold(source: string, tokens: number) {
    if (tokens > 0) this.carry[source] = (this.carry[source] ?? 0) + tokens;
  }

  /** A new request to the model: it reads the section and everything carried again. */
  request(): void {
    this.requests++;
    for (const [source, tokens] of Object.entries(this.carry)) if (tokens > 0) this.row(source).reread += tokens;
  }

  /** An assistant message's content blocks: its shell commands that run agentctl. */
  assistant(content: unknown): void {
    if (!Array.isArray(content)) return;
    for (const b of content as Block[]) {
      if (b?.type !== 'tool_use' || !SHELL_TOOLS.has(b.name ?? '') || typeof b.input?.command !== 'string') continue;
      const { calls, only } = agentctlCalls(b.input.command);
      for (const c of calls) {
        const row = this.row(c.source);
        const written = tokensOf(c.chars);
        row.calls += 1;
        row.written += written;
        this.hold(c.source, written);
      }
      if (only && b.id) this.pending.set(b.id, calls.map((c) => c.source));
    }
  }

  /** A user line's content blocks: the output of agentctl calls, shared evenly between them. */
  results(content: unknown): void {
    if (!Array.isArray(content)) return;
    for (const b of content as Block[]) {
      if (b?.type !== 'tool_result' || !b.tool_use_id) continue;
      const sources = this.pending.get(b.tool_use_id);
      if (!sources) continue;
      this.pending.delete(b.tool_use_id);
      const share = tokensOf(resultChars(b.content) / sources.length);
      for (const source of sources) {
        this.row(source).added += share;
        this.hold(source, share);
      }
    }
  }

  /** The conversation was summarised: what it carried is gone. */
  compacted(): void {
    this.carry = {};
  }

  /** The usage counted, or null when there was none, and what the next read carries on with. */
  finish(model: string | undefined): { usage: ManagerUsage | null; carry: Record<string, number> } {
    if (this.requests > 0 && this.state.sectionTokens > 0) this.row(INSTRUCTIONS).reread += this.state.sectionTokens * this.requests;
    const sources = [...this.rows]
      .map(([source, r]) => ({ source, ...r }))
      .filter((s) => s.calls > 0 || s.written + s.added + s.reread > 0)
      .sort((a, b) => b.written + b.added + b.reread - (a.written + a.added + a.reread))
      .slice(0, 40);
    const usage = this.requests > 0 || sources.length > 0 ? { model: model ?? null, requests: this.requests, sources } : null;
    return { usage, carry: this.carry };
  }
}

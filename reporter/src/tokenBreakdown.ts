// What a session's tokens were, read from its transcript beside the usage (transcript.ts readUsage).
// The API gives exact counts for each request: new input, cache reads, and output with its thinking.
// This splits them between what caused them (shared tokenBreakdown.ts):
// - Output: the thinking it reports, and the rest by the length of each text and tool call.
// - New input: what was in the cache a request ago and isn't now is a rebuild, put down to its cause.
//   The rest is what joined the conversation since: tool results, prompts, the agent's own last
//   message, by their length. A session's first request is its start.
// - Cache reads: everything in the conversation so far, by how much of it each source added.
// Every split adds up to the count it came from. Sources are names (a tool, a program, a kind of
// file), never paths, command lines or text.

import {
  TOKEN_BREAKDOWN_LIMITS,
  TOKEN_SOURCE,
  addSource,
  capSources,
  contextBand,
  emptyBands,
  type ContextBand,
  type TokenBreakdown,
  type TokenSource,
} from '@agent-manager-delux/shared';
import { segments } from './managerUsage';

/** Characters a token, where nothing says how many tokens a text was: code and JSON run shorter than prose. */
const CHARS_PER_TOKEN = 3;
/** An image counts by its size on screen, not its bytes: about this many tokens. */
const IMAGE_CHARS = 1500 * CHARS_PER_TOKEN;
const CACHE_MS = 5 * 60_000;
const CACHE_1H_MS = 60 * 60_000;
/** A cache that comes back this little short is how it's cut up, not a rebuild. */
const REBUILD_MIN = 2000;
const REBUILD_SHARE = 0.1;

/** Something that joined the conversation, waiting for the request that sends it. */
interface Item {
  source: string;
  chars: number;
  /** One thing that came in (a result, a prompt), so the largest can be told. */
  single?: boolean;
}

/** What a session's count carries from one read to the next. */
export interface BreakdownState {
  /** The last request: its message id, the conversation it read, when, and on what model. Null before the first. */
  last: { id: string | null; context: number; at: number; model: string } | null;
  /** Nothing was sent before: the next request is the session's start. */
  fresh?: boolean;
  /** The conversation was just summed up. */
  compacted?: boolean;
  /** Its cache lasts an hour. */
  hour?: boolean;
  /** Tokens in the conversation, by source. */
  held: Record<string, number>;
  waiting: Item[];
}

/** The state to count on from in a transcript whose lines so far weren't counted. */
export const startState = (before: string): BreakdownState => ({ last: null, ...(before.includes('"usage"') ? {} : { fresh: true }), held: {}, waiting: [] });

/** Splits a whole number by weight into whole numbers that add up to it. */
export function split(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!(sum > 0) || total <= 0) return weights.map(() => 0);
  let used = 0;
  let seen = 0;
  return weights.map((w) => {
    seen += w;
    const upTo = Math.round((total * seen) / sum);
    const n = upTo - used;
    used = upTo;
    return n;
  });
}

const clean = (s: string) =>
  s
    .replace(/[:\p{Cc}]+/gu, ' ')
    .trim()
    .slice(0, 60);
const WITH_SUB = new Set(['git', 'npm', 'npx', 'pnpm', 'yarn', 'gh', 'az', 'docker', 'dotnet', 'cargo', 'go', 'pip', 'kubectl']);
/** Segments that only get ready for the command: a folder change, a variable set. */
const HELPER = /^(?:(?:cd|pushd|popd|set-location|export|set|echo|sleep|true|:)(?=\s|$)|[A-Za-z_]\w*=|\$[\w:]+\s*=|#)/i;
const SHELL_WORDS = new Set(['for', 'while', 'until', 'if', 'do', 'then', 'case', 'function', 'foreach', 'try']);

/** The program a shell command runs, with its first word where that says what it does: "git log", "node". Never more of the line. */
export function programOf(command: string): string {
  const parts = segments(command.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\2(?=\n|$)/g, '')).map((s) =>
    s.replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, ''),
  );
  const line = parts.find((s) => !HELPER.test(s)) ?? parts[0] ?? '';
  if (/agentctl(?:\.js)?["']?(?:\s|$)/.test(line)) return 'agentctl';
  const [first = '', second = ''] = line.replace(/^&\s*/, '').split(/\s+/);
  // A quoted word is text (PowerShell prints it), unless it's a path to a program.
  if (/^["']/.test(first) && !/^(["']).*[\\/].*\1$/.test(first)) return 'script';
  const program = first
    .replace(/["']/g, '')
    .split(/[\\/]/)
    .at(-1)!
    .replace(/\.(?:exe|cmd)$/i, '')
    .toLowerCase();
  if (!/^[a-z][\w.-]{0,30}$/.test(program) || SHELL_WORDS.has(program) || first.includes('=')) return 'script';
  return WITH_SUB.has(program) && /^[a-z][a-z-]{1,20}$/.test(second) ? `${program} ${second}` : program;
}

type Input = Record<string, unknown> | undefined;

/** The source a tool call counts under. */
export function toolSource(name: string, input: Input): string {
  const str = (k: string) => (typeof input?.[k] === 'string' ? (input[k] as string) : '');
  const of = (n: string, detail = '') => {
    const s = `tool:${clean(n) || 'unnamed'}${clean(detail) ? `:${clean(detail)}` : ''}`;
    return TOKEN_SOURCE.test(s) ? s : 'tool:unnamed';
  };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) return of(`${mcp[1]} (MCP)`, mcp[2]);
  if (name === 'Bash' || name === 'PowerShell') return of(name, programOf(str('command')));
  if (name === 'Read' || name === 'Edit' || name === 'Write' || name === 'NotebookEdit') {
    const ext = /[^\\/](\.[A-Za-z0-9]{1,8})$/.exec(str('file_path') || str('notebook_path'));
    return of(name, ext ? ext[1]!.toLowerCase() : 'no extension');
  }
  if (name === 'Agent' || name === 'Task') return of('Agent', str('subagent_type') || 'general-purpose');
  if (name === 'Skill') return of('Skill', str('skill').replace(/:/g, ' '));
  return of(name);
}

type Block = { type?: string; id?: string; name?: string; input?: Record<string, unknown>; text?: unknown; tool_use_id?: string; content?: unknown };
type Line = {
  type?: string;
  subtype?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  timestamp?: string;
  effort?: string;
  perTurnEffort?: string;
  attachment?: Record<string, unknown> & { type?: string };
  message?: {
    id?: string;
    model?: string;
    content?: unknown;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation?: { ephemeral_1h_input_tokens?: number };
      output_tokens_details?: { thinking_tokens?: number };
    };
  };
};

/** Kept with the conversation for Claude Code's own use, not sent as they are. */
const NOT_SENT = new Set(['prompt_snapshot', 'deferred_tools_record', 'credential_org', 'remote_session_change']);

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

function charsOf(content: unknown): number {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  return (content as Block[]).reduce(
    (n, b) =>
      n + (b?.type === 'image' || b?.type === 'document' ? IMAGE_CHARS : typeof b?.text === 'string' ? b.text.length : b ? JSON.stringify(b).length : 0),
    0,
  );
}

interface Counts {
  fresh: number;
  reads: number;
  output: number;
  thinking: number | null;
  hour: boolean;
}

/** The breakdown of transcript lines, per model, and the state the next read carries on with. */
export function scanBreakdown(lines: readonly string[], subagent: boolean, from: BreakdownState): { breakdown: TokenBreakdown[]; state: BreakdownState } {
  const parsed: Line[] = [];
  // Each message's counts, at their largest: it comes a line per block, each repeating them.
  const counts = new Map<string, Counts>();
  let unnamed = 0;
  const ids = new Map<Line, string>();
  for (const raw of lines) {
    if (!raw || !/"(?:assistant|user|attachment|compact_boundary)"/.test(raw)) continue;
    let line: Line;
    try {
      line = JSON.parse(raw) as Line;
    } catch {
      continue;
    }
    if (line.isSidechain && !subagent) continue;
    parsed.push(line);
    const m = line.message;
    if (line.type !== 'assistant' || !m?.usage || !m.model || m.model.startsWith('<')) continue;
    const id = m.id ?? `unnamed-${unnamed++}`;
    ids.set(line, id);
    const u = m.usage;
    const c = counts.get(id) ?? { fresh: 0, reads: 0, output: 0, thinking: null, hour: false };
    c.fresh = Math.max(c.fresh, num(u.input_tokens) + num(u.cache_creation_input_tokens));
    c.reads = Math.max(c.reads, num(u.cache_read_input_tokens));
    c.output = Math.max(c.output, num(u.output_tokens));
    if (typeof u.output_tokens_details?.thinking_tokens === 'number') c.thinking = Math.max(c.thinking ?? 0, num(u.output_tokens_details.thinking_tokens));
    c.hour ||= num(u.cache_creation?.ephemeral_1h_input_tokens) > 0;
    counts.set(id, c);
  }

  const models = new Map<string, { effort: string | null; requests: number; bands: ContextBand[]; sources: Map<string, TokenSource> }>();
  const state: BreakdownState = { ...from, held: { ...from.held }, waiting: [...from.waiting] };
  const calls = new Map<string, string>();
  const seenCalls = new Set<string>();
  const seen = new Set<string>();
  let inputAt = 0;
  /** Skill text comes as a message of its own right after the Skill call. */
  let skill: string | null = null;
  // In an object, as the functions below change it.
  const now: { open: { id: string; model: string; counts: Counts; blocks: Item[]; thought: boolean } | null } = { open: null };

  const modelOf = (model: string) => {
    let m = models.get(model);
    if (!m) models.set(model, (m = { effort: null, requests: 0, bands: emptyBands(), sources: new Map() }));
    return m;
  };
  const count = (model: string, source: string, add: Partial<Omit<TokenSource, 'source'>>) =>
    addSource(modelOf(model).sources, { source, calls: 0, written: 0, added: 0, reread: 0, largest: 0, ...add });
  const wait = (source: string, chars: number, single = false) => {
    if (chars > 0) state.waiting.push({ source, chars, ...(single ? { single: true } : {}) });
  };
  const hold = (source: string, tokens: number) => {
    if (tokens > 0) state.held[source] = (state.held[source] ?? 0) + tokens;
  };

  /** The message is whole: its output is split between its thinking, text and tool calls, which join the next request. */
  const close = () => {
    if (!now.open) return;
    const { model, counts: c, blocks, thought } = now.open;
    const visible = blocks.reduce((n, b) => n + b.chars, 0);
    const thinking = Math.min(c.output, c.thinking ?? (thought ? Math.max(0, c.output - Math.ceil(visible / CHARS_PER_TOKEN)) : 0));
    const shown = blocks.length ? blocks : [{ source: 'reply', chars: 1 }];
    if (thinking > 0) {
      count(model, 'thinking', { calls: 1, written: thinking });
      wait('thinking', thinking * CHARS_PER_TOKEN);
    }
    split(
      c.output - thinking,
      shown.map((b) => b.chars),
    ).forEach((tokens, i) => {
      count(model, shown[i]!.source, { written: tokens });
      wait(shown[i]!.source, tokens * CHARS_PER_TOKEN);
    });
    now.open = null;
  };

  /** A new request: its new input and cache reads, split between what they were. */
  const request = (id: string, model: string, c: Counts, at: number) => {
    const m = modelOf(model);
    const context = c.fresh + c.reads;
    const band = m.bands[contextBand(context)]!;
    m.requests++;
    band.requests++;
    band.tokens += c.fresh + c.output;
    band.cacheReads += c.reads;
    const last = state.last;
    const items = state.waiting;
    const estimate = items.reduce((n, i) => n + i.chars, 0) / CHARS_PER_TOKEN;

    // Cache reads: the conversation as it was.
    const held = Object.entries(state.held).filter(([, t]) => t > 0);
    const readAs = held.length && !state.compacted ? held : [[state.fresh || state.compacted ? 'start:base' : 'other:earlier', 1] as [string, number]];
    split(
      c.reads,
      readAs.map(([, t]) => t),
    ).forEach((tokens, i) => count(model, readAs[i]![0], { reread: tokens }));
    if (state.compacted) state.held = {};
    if (!held.length || state.compacted) hold(readAs[0]![0], c.reads);

    // New input: what isn't what joined the conversation is the start, or a rebuild.
    let rest = 0;
    let restAs = 'other';
    if (state.fresh) {
      rest = Math.max(0, c.fresh - Math.ceil(estimate));
      restAs = 'start:base';
    } else if (state.compacted) {
      rest = c.fresh;
      restAs = 'rebuild:compacted';
    } else if (!last) {
      if (c.fresh > c.reads) {
        rest = Math.max(0, c.fresh - Math.ceil(estimate));
        restAs = 'rebuild:resumed';
      }
    } else if (last.id !== id) {
      const missing = last.context - c.reads;
      if (missing > Math.max(REBUILD_MIN, last.context * REBUILD_SHARE)) {
        rest = Math.min(missing, c.fresh);
        const gap = at && last.at ? at - last.at : 0;
        restAs = last.model !== model ? 'rebuild:model' : gap > (state.hour ? CACHE_1H_MS : CACHE_MS) ? 'rebuild:expired' : 'rebuild:changed';
      }
    }
    const joined = c.fresh - rest;
    if (rest > 0) {
      const rebuilt = restAs.startsWith('rebuild:');
      count(model, restAs, { added: rest, calls: 1, largest: rest });
      // A rebuild writes what was held already: only a summary or an earlier session's conversation is new here.
      if (!rebuilt || restAs === 'rebuild:compacted' || !held.length) hold(restAs === 'rebuild:resumed' ? 'other:earlier' : restAs, rest);
    }
    if (joined > 0) {
      const as = estimate > 0 ? items : [{ source: 'other', chars: 1 }];
      split(
        joined,
        as.map((i) => i.chars),
      ).forEach((tokens, i) => {
        const item = as[i]!;
        count(model, item.source, { added: tokens, ...(item.single ? { largest: tokens } : {}) });
        hold(item.source, tokens);
      });
    }
    // Old results cleared, thinking dropped: the conversation is never more than the request read.
    const total = Object.values(state.held).reduce((a, b) => a + b, 0);
    if (total > context * 1.02) for (const k of Object.keys(state.held)) state.held[k] = Math.round((state.held[k]! * context) / total);
    if (c.hour) state.hour = true;
    delete state.fresh;
    delete state.compacted;
    state.waiting = [];
    state.last = { id, context, at, model };
  };

  for (const line of parsed) {
    const at = line.timestamp ? Date.parse(line.timestamp) || 0 : 0;
    const content = line.message?.content;
    if (line.type === 'assistant') {
      const id = ids.get(line);
      if (!id) continue;
      const model = line.message!.model!;
      if (now.open?.id !== id) {
        close();
        if (!seen.has(id)) {
          seen.add(id);
          const c = counts.get(id)!;
          request(id, model, c, inputAt || at);
          now.open = { id, model, counts: c, blocks: [], thought: false };
        }
      }
      const said = line.perTurnEffort ?? line.effort;
      if (typeof said === 'string' && /^[a-z]{2,10}$/.test(said)) modelOf(model).effort = said;
      if (state.last?.id === id && at) state.last.at = at;
      inputAt = 0;
      for (const b of Array.isArray(content) ? (content as Block[]) : []) {
        if (b?.type === 'thinking' || b?.type === 'redacted_thinking') {
          if (now.open) now.open.thought = true;
        } else if (b?.type === 'text' && typeof b.text === 'string') now.open?.blocks.push({ source: 'reply', chars: b.text.length || 1 });
        else if (b?.type === 'tool_use' && typeof b.name === 'string') {
          if (b.id && seenCalls.has(b.id)) continue;
          const source = toolSource(b.name, b.input);
          if (b.id) {
            seenCalls.add(b.id);
            calls.set(b.id, source);
          }
          count(model, source, { calls: 1 });
          now.open?.blocks.push({ source, chars: JSON.stringify(b.input ?? {}).length + b.name.length });
        }
      }
    } else if (line.type === 'system' && line.subtype === 'compact_boundary') {
      close();
      state.compacted = true;
      state.waiting = [];
    } else if (line.type === 'attachment' && line.attachment?.type) {
      const { type, ...rest } = line.attachment;
      if (NOT_SENT.has(type!)) continue;
      const chars = JSON.stringify(rest).length;
      if (type === 'queued_command') wait('prompt:queued', chars, true);
      else wait(`${state.fresh ? 'start' : 'reminder'}:${clean(type!) || 'unnamed'}`, chars, true);
    } else if (line.type === 'user') {
      if (at) inputAt = at;
      const blocks: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? (content as Block[]) : [];
      for (const b of blocks) {
        if (b?.type === 'tool_result') {
          const source = (b.tool_use_id && calls.get(b.tool_use_id)) || 'tool:unnamed';
          if (b.tool_use_id) calls.delete(b.tool_use_id);
          skill = source.startsWith('tool:Skill') ? source : null;
          wait(source, charsOf(b.content), true);
        } else if (line.isMeta) wait(skill ?? 'reminder:notes', charsOf([b]), true);
        else {
          const text = typeof b?.text === 'string' ? b.text : '';
          wait(
            subagent ? 'prompt:task' : /^\s*<(?:task-notification|system-reminder|cron|scheduled)/i.test(text) ? 'prompt:wake' : 'prompt:typed',
            charsOf([b]),
            true,
          );
        }
      }
    }
  }
  close();
  // Kept small: what waits for the next request, one line a source.
  const waiting = new Map<string, Item>();
  for (const i of state.waiting) waiting.set(i.source, { source: i.source, chars: (waiting.get(i.source)?.chars ?? 0) + i.chars });
  state.waiting = [...waiting.values()];
  return {
    breakdown: [...models].map(([model, m]) => ({
      model,
      effort: m.effort,
      requests: m.requests,
      bands: m.bands,
      sources: capSources([...m.sources.values()], TOKEN_BREAKDOWN_LIMITS.sources),
    })),
    state,
  };
}

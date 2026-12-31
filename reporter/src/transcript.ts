// Reads what a session's transcript says about it: its title, and the first line of what the
// agent last said it was doing. The transcript's format is internal to Claude Code and changes
// between versions, so this is best effort: anything unexpected gives nulls, never an error.

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { Compaction, ManagerUsage, SessionStart, StartPart, TokenUsage } from '@agent-manager-delux/shared';
import { ManagerCounter, tokensOf, type ManagerState, type ManagerStep } from './managerUsage';
import { scanTestRuns, type LocalTestRun } from './testRuns';
import { scanArtifacts } from './artifacts';
import { countConnectorUses, countWork } from './connectors';
import type { ArtifactInput, ConnectorUseInput, RequestWork, TokenBreakdown } from '@agent-manager-delux/shared';
import { scanBreakdown, startState, type BreakdownState } from './tokenBreakdown';

/** Only the end of the transcript is read, so a long session costs the same as a short one. */
const TAIL_BYTES = 512 * 1024;
/** Further back for a request's own commits, read once as it ends: a long one may commit early on. */
const COMMITS_TAIL_BYTES = 8 * 1024 * 1024;
const NARRATION_MAX = 200;

export interface TranscriptInfo {
  /** The session's title: one the person set, else the one Claude Code generated. */
  title: string | null;
  /** The first line of the agent's latest message in the current turn. */
  narration: string | null;
}

export const NO_TRANSCRIPT: TranscriptInfo = { title: null, narration: null };

export function readTranscript(file: string | undefined): TranscriptInfo {
  if (!file) return NO_TRANSCRIPT;
  try {
    return parseTranscript(readTail(file, TAIL_BYTES));
  } catch {
    return NO_TRANSCRIPT;
  }
}

function readTail(file: string, bytes: number): string {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    // Starting mid-file means the first line is a fragment.
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    closeSync(fd);
  }
}

type Line = {
  type?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  aiTitle?: string;
  customTitle?: string;
  message?: { content?: unknown };
};

function parse(line: string): Line | null {
  try {
    return JSON.parse(line) as Line;
  } catch {
    return null;
  }
}

/** True for the person's own message, which starts a turn (tool results are user lines too). */
function isPrompt(line: Line): boolean {
  if (line.type !== 'user' || line.isMeta || line.isSidechain) return false;
  const content = line.message?.content;
  if (typeof content === 'string') return true;
  return Array.isArray(content) && content.some((c) => (c as { type?: string })?.type === 'text');
}

function assistantText(line: Line): string | null {
  if (line.type !== 'assistant' || line.isSidechain) return null;
  const content = line.message?.content;
  if (!Array.isArray(content)) return null;
  for (const c of content as { type?: string; text?: unknown }[]) {
    if (c?.type === 'text' && typeof c.text === 'string' && c.text.trim()) return c.text;
  }
  return null;
}

export function parseTranscript(text: string): TranscriptInfo {
  const lines = text.split('\n');
  let customTitle: string | null = null;
  let aiTitle: string | null = null;
  let narration: string | null = null;
  let turnStarted = false;

  // Newest first. Only lines that can matter are parsed: tool results can be large.
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i]!;
    if (!raw) continue;
    if (!customTitle && raw.includes('"custom-title"')) {
      customTitle = parse(raw)?.customTitle?.trim() || null;
    } else if (!aiTitle && raw.includes('"ai-title"')) {
      aiTitle = parse(raw)?.aiTitle?.trim() || null;
    } else if (!narration && !turnStarted && raw.includes('"assistant"') && raw.includes('"text"')) {
      const line = parse(raw);
      const said = line && assistantText(line);
      if (said) narration = firstLine(said, NARRATION_MAX);
    } else if (!turnStarted && raw.includes('"user"') && !raw.includes('"tool_result"')) {
      const line = parse(raw);
      if (line && isPrompt(line)) turnStarted = true;
    }
    if (customTitle && (narration || turnStarted)) break;
  }
  return { title: customTitle ?? aiTitle, narration };
}

/** The first line git prints for a commit: "[main 1a2b3c4] Subject", "[main (root-commit) 1a2b3c4] ...". */
const COMMIT_LINE = /\[(?:detached HEAD|[\w./-]+)(?: \(root-commit\))? ([0-9a-f]{7,40})\] /g;

/**
 * The commits this request made, newest first: the short ids its own `git commit` output printed
 * (its tool results, sub-agents' too). In a checkout shared with other agents, HEAD is often
 * another agent's commit; this is the session's own.
 */
export function readCommitsMade(file: string | undefined): string[] {
  if (!file) return [];
  try {
    return parseCommitsMade(readTail(file, COMMITS_TAIL_BYTES));
  } catch {
    return [];
  }
}

export function parseCommitsMade(text: string): string[] {
  const lines = text.split('\n');
  const found: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i]!;
    if (!raw || !raw.includes('"user"')) continue;
    if (raw.includes('"tool_result"')) {
      const ids = [...raw.matchAll(COMMIT_LINE)].map((m) => m[1]!);
      for (const id of ids.reverse()) if (!found.includes(id)) found.push(id);
      continue;
    }
    const line = parse(raw);
    if (line && isPrompt(line)) break;
  }
  return found;
}

/** The first non-empty line of Markdown as plain text, cut to `max` characters. */
export function firstLine(text: string, max: number): string | null {
  for (const raw of text.split('\n')) {
    const line = raw
      .replace(/^\s*(?:#+|[-*>]|\d+\.)\s+/, '')
      .replace(/\*\*|__|`/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (line) return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
  }
  return null;
}

// ---- Token usage ----

/** A turn bigger than this is skipped rather than read into memory; its tokens go uncounted. */
const USAGE_MAX_BYTES = 64 * 1024 * 1024;

export interface UsageRead {
  /** Tokens per model in the lines read. */
  usage: TokenUsage[];
  /** The model of the last assistant message in the lines read: the one in use now. */
  model?: string;
  /** The effort that message was made with (low to max), as Claude Code wrote it. */
  effort?: string;
  /** The tokens the conversation holds: what its latest reply read, or what a compaction since left. */
  context?: number;
  /** What the session's first request held, in the read that first counts it. */
  start?: SessionStart;
  /** The compactions in the lines read; without an offset, those of the last minutes. */
  compactions?: Compaction[];
  /** Where the next read starts: just past the last whole line. */
  offset: number;
  /** What Agent Manager Delux cost in the lines read, when asked for (managerUsage.ts). */
  manager?: { usage: ManagerUsage | null; carry: Record<string, number>; step?: ManagerStep | null };
  /** The test runs in the lines read (testRuns.ts), for the Tests tab. */
  tests?: LocalTestRun[];
  /** The skills and MCP servers used in the lines read, for the Connectors tab. */
  connectors?: ConnectorUseInput[];
  /** The artifacts published in the lines read, for the Artifacts tab. */
  artifacts?: ArtifactInput[];
  /** Steps, tool calls and tool errors in the lines read. */
  work?: RequestWork;
  /** What the tokens were, per model (tokenBreakdown.ts), and what the next read carries on with. */
  breakdown?: { parts: TokenBreakdown[]; state: BreakdownState };
}

/**
 * The tokens used in the transcript from byte `offset` on. Without an offset (a session this
 * agentctl hasn't counted yet) it counts nothing and starts from the end, so history that was
 * never counted, or a resumed session's, isn't counted now as if it just happened.
 */
export function readUsage(file: string | undefined, offset: number | undefined, subagent = false, manager?: ManagerState, before?: BreakdownState | null): UsageRead | null {
  if (!file) return null;
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const size = fstatSync(fd).size;
    // A shorter file than before was rewritten: start over from its end.
    if (offset === undefined || offset > size) {
      const tail = readTail(file, TAIL_BYTES);
      // Compacted while it was closed (a restart between a loop's runs), it's said by the session that reopens.
      const { context, compactions } = scanContext(tail.split('\n'), subagent);
      const recent = compactions.filter((c) => Date.now() - Date.parse(c.at) < COMPACTED_LATELY_MS);
      return { usage: [], offset: size, breakdown: { parts: [], state: startState(tail) }, ...(recent.length ? { compactions: recent, ...(context ? { context } : {}) } : {}) };
    }
    if (size - offset > USAGE_MAX_BYTES) return { usage: [], offset: size };
    const buf = Buffer.alloc(size - offset);
    readSync(fd, buf, 0, buf.length, offset);
    // A line still being written is left for the next read.
    const end = buf.lastIndexOf(0x0a) + 1;
    const text = buf.subarray(0, end).toString('utf8');
    const scan = scanUsage(text, subagent, manager);
    const { usage, model, effort } = scan;
    const lines = text.split('\n');
    let tests: LocalTestRun[] = [];
    try {
      tests = scanTestRuns(lines);
    } catch {
      // A transcript this can't read costs the Tests tab a run, never the report.
    }
    let connectors: ConnectorUseInput[] = [];
    let work: RequestWork | null = null;
    try {
      connectors = countConnectorUses(lines, subagent);
      work = countWork(lines, subagent);
    } catch {
      // Likewise for the Connectors tab.
    }
    let artifacts: ArtifactInput[] = [];
    try {
      artifacts = scanArtifacts(lines, subagent);
    } catch {
      // And for the Artifacts tab.
    }
    const { context, compactions } = scanContext(lines, subagent);
    // From the top: what it began with was written before the first count.
    const start = usage.length && (offset === 0 || before?.fresh) ? scanStart((offset === 0 ? text : readHead(file, START_BYTES)).split('\n'), subagent) : null;
    let breakdown: UsageRead['breakdown'];
    try {
      const { breakdown: parts, state } = scanBreakdown(lines, subagent, before ?? { last: null, ...(offset === 0 ? { fresh: true } : {}), held: {}, waiting: [] });
      breakdown = { parts, state };
    } catch {
      // And for the Token usage subtab.
    }
    return {
      usage,
      offset: offset + end,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(context ? { context } : {}),
      ...(start ? { start } : {}),
      ...(compactions.length ? { compactions } : {}),
      ...(scan.manager ? { manager: scan.manager } : {}),
      ...(tests.length ? { tests } : {}),
      ...(connectors.length ? { connectors } : {}),
      ...(artifacts.length ? { artifacts } : {}),
      ...(work && (work.steps || work.toolCalls) ? { work } : {}),
      ...(breakdown ? { breakdown } : {}),
    };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** A compaction this recent is told by the session that starts after it. */
const COMPACTED_LATELY_MS = 15 * 60_000;

/** How big the conversation is at the end of these lines, and each time it was compacted in them. */
export function scanContext(lines: readonly string[], subagent = false): { context?: number; compactions: Compaction[] } {
  let context: number | undefined;
  const compactions: Compaction[] = [];
  for (const raw of lines) {
    if (raw.includes('"compact_boundary"')) {
      const line = parse(raw) as (UsageLine & { timestamp?: string; compactMetadata?: { preTokens?: number; postTokens?: number } }) | null;
      if (line?.type !== 'system' || line.subtype !== 'compact_boundary' || (line.isSidechain && !subagent)) continue;
      const from = count(line.compactMetadata?.preTokens);
      const to = count(line.compactMetadata?.postTokens) || null;
      if (from && line.timestamp) compactions.push({ at: line.timestamp, from, to });
      context = to ?? undefined;
    } else if (raw.includes('"usage"') && raw.includes('"assistant"')) {
      const line = parse(raw) as UsageLine | null;
      const u = line?.message?.usage;
      if (line?.type !== 'assistant' || (line.isSidechain && !subagent) || !u || line.message?.model?.startsWith('<')) continue;
      context = count(u.input_tokens) + count(u.cache_creation_input_tokens) + count(u.cache_read_input_tokens) || context;
    }
  }
  return { ...(context ? { context } : {}), compactions };
}

/** Enough of a transcript to reach its first reply. */
const START_BYTES = 4 * 1024 * 1024;

function readHead(file: string, bytes: number): string {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(bytes, fstatSync(fd).size));
    readSync(fd, buf, 0, buf.length, 0);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** The part of a start each of Claude Code's notes to the session is. */
const START_PART: Record<string, StartPart> = {
  skill_listing: 'skills',
  mcp_instructions_delta: 'connectors',
  deferred_tools_delta: 'tools',
  agent_listing_delta: 'agents',
  instructions: 'instructions',
};

/** What the first request in these lines held, and what was in it. Null before there's a reply. */
export function scanStart(lines: readonly string[], subagent = false): SessionStart | null {
  const parts: SessionStart['parts'] = {};
  for (const raw of lines) {
    if (raw.includes('"attachment"')) {
      const line = parse(raw) as { type?: string; attachment?: { type?: string } } | null;
      const { type, ...rest } = line?.type === 'attachment' ? (line.attachment ?? {}) : {};
      const part = type ? START_PART[type] : undefined;
      if (part) parts[part] = (parts[part] ?? 0) + tokensOf(JSON.stringify(rest).length);
    } else if (raw.includes('"usage"') && raw.includes('"assistant"')) {
      const line = parse(raw) as UsageLine | null;
      const u = line?.message?.usage;
      if (line?.type !== 'assistant' || (line.isSidechain && !subagent) || !u || line.message?.model?.startsWith('<')) continue;
      const tokens = count(u.input_tokens) + count(u.cache_creation_input_tokens) + count(u.cache_read_input_tokens);
      return tokens ? { tokens, parts } : null;
    }
  }
  return null;
}

type UsageLine = {
  type?: string;
  subtype?: string;
  isSidechain?: boolean;
  /** The session's effort, and the one this turn ran at when set for it alone. */
  effort?: string;
  perTurnEffort?: string;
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
    };
  };
};

const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/**
 * Sums the usage of the assistant messages in transcript lines. Claude Code writes one line per
 * content block, each repeating its message's usage, so each message counts once, at its largest.
 * A session's transcript can hold its sub-agents' lines (isSidechain) too; those are counted from
 * the sub-agents' own transcripts instead, where every line is a sidechain one (`subagent`).
 */
export function parseUsage(text: string, subagent = false): TokenUsage[] {
  return scanUsage(text, subagent).usage;
}

/**
 * parseUsage, plus the model of the last assistant message: the one the session uses now. With
 * `manager`, also what Agent Manager Delux cost in these lines, carrying on from the last read.
 */
export function scanUsage(
  text: string,
  subagent = false,
  manager?: ManagerState,
): { usage: TokenUsage[]; model?: string; effort?: string; manager?: UsageRead['manager'] } {
  const messages = new Map<string, TokenUsage>();
  let unnamed = 0;
  let model: string | undefined;
  let effort: string | undefined;
  const counter = manager && !subagent ? new ManagerCounter(manager) : null;
  for (const raw of text.split('\n')) {
    if (counter && raw.includes('"tool_result"') && raw.includes('"user"')) {
      const line = parse(raw) as UsageLine | null;
      if (line?.type === 'user' && !line.isSidechain) counter.results(line.message?.content);
      continue;
    }
    if (counter && raw.includes('"compact_boundary"')) {
      const line = parse(raw) as UsageLine | null;
      if (line?.type === 'system' && line.subtype === 'compact_boundary') counter.compacted();
      continue;
    }
    if (!raw.includes('"usage"') || !raw.includes('"assistant"')) continue;
    const line = parse(raw) as UsageLine | null;
    const m = line?.message;
    if (!line || line.type !== 'assistant' || (line.isSidechain && !subagent) || !m?.usage || !m.model || m.model.startsWith('<')) continue;
    const u = m.usage;
    model = m.model;
    const said = line.perTurnEffort ?? line.effort;
    if (typeof said === 'string' && /^[a-z]{2,10}$/.test(said)) effort = said;
    const next: TokenUsage = {
      model: m.model,
      input: count(u.input_tokens),
      output: count(u.output_tokens),
      cacheWrite: count(u.cache_creation_input_tokens),
      cacheWrite1h: count(u.cache_creation?.ephemeral_1h_input_tokens),
      cacheRead: count(u.cache_read_input_tokens),
    };
    const id = m.id ?? `unnamed-${unnamed++}`;
    const seen = messages.get(id);
    messages.set(id, seen ? maxUsage(seen, next) : next);
    // Each message is one request; its blocks come a line each.
    if (counter && !line.isSidechain) {
      if (!seen) counter.request(m.id ?? null, next.input + next.cacheWrite + next.cacheRead);
      counter.assistant(m.content);
    }
  }
  const byModel = new Map<string, TokenUsage>();
  for (const u of messages.values()) {
    const total = byModel.get(u.model);
    byModel.set(u.model, total ? addUsage(total, u) : { ...u });
  }
  return {
    usage: [...byModel.values()].filter((u) => u.input + u.output + u.cacheWrite + u.cacheRead > 0),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(counter ? { manager: counter.finish(model) } : {}),
  };
}

const FIELDS = ['input', 'output', 'cacheWrite', 'cacheWrite1h', 'cacheRead'] as const;

function maxUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const out = { ...a };
  for (const f of FIELDS) out[f] = Math.max(a[f], b[f]);
  return out;
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const out = { ...a };
  for (const f of FIELDS) out[f] = a[f] + b[f];
  return out;
}

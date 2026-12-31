// What a session's tokens were, piece by piece: agentctl works it out from the transcript as it
// counts the tokens (reporter/src/tokenBreakdown.ts) and sends it beside them. The totals are the
// API's own counts, split between the things that caused them by how long each is, so a breakdown
// always adds up to the usage it came with. Names only: a tool, a program, a kind of file. Never a
// path, a command line or any text.
//
// A source is "kind:name:detail":
//   start     the session's first request: the system prompt and tools, skill list, CLAUDE.md, ...
//   prompt    what the person (or a wake-up) sent
//   reminder  what Claude Code adds along the way
//   reply     the text the agent wrote; thinking: what it thought
//   tool      a tool: what the agent wrote to call it, and what came back ("tool:Read:.ts", "tool:Bash:git status")
//   rebuild   the conversation written to the cache again, though it had been there ("rebuild:expired")
//   other     what nothing in the transcript explains

export const TOKEN_SOURCE_KINDS = ['start', 'prompt', 'reminder', 'reply', 'thinking', 'tool', 'rebuild', 'other'] as const;
export type TokenSourceKind = (typeof TOKEN_SOURCE_KINDS)[number];

export interface TokenSource {
  source: string;
  /** Times it happened: tool calls, prompts, rebuilds. */
  calls: number;
  /** Output tokens: what the agent wrote. */
  written: number;
  /** New input tokens: what it added to the conversation (fresh input and cache writes). */
  added: number;
  /** Cache reads: what it added, read again by later requests. */
  reread: number;
  /** The most one tool result, prompt or rebuild added. */
  largest: number;
}

/** Requests by how long the conversation was: up to these many tokens, the last with no limit. */
export const CONTEXT_STEPS = [50_000, 100_000, 200_000, 400_000] as const;
export const CONTEXT_LABELS = ['Under 50K', '50K to 100K', '100K to 200K', '200K to 400K', 'Over 400K'] as const;

export interface ContextBand {
  requests: number;
  /** New tokens (input, cache writes and output) of those requests. */
  tokens: number;
  cacheReads: number;
}

/** What one model's tokens in a report were. */
export interface TokenBreakdown {
  model: string;
  effort: string | null;
  /** Requests to the model. */
  requests: number;
  /** One per step of CONTEXT_STEPS, and one past the last. */
  bands: ContextBand[];
  sources: TokenSource[];
}

export const TOKEN_BREAKDOWN_LIMITS = {
  /** Sources in one model's breakdown: the smallest go under their tool's name, then "other". */
  sources: 60,
  sourceLength: 100,
} as const;

/** Printable, one line: "tool:Bash:npm run". */
export const TOKEN_SOURCE = /^(?:start|prompt|reminder|reply|thinking|tool|rebuild|other)(?::[^:\p{Cc}]{1,60}(?::[^\p{Cc}]{1,60})?)?$/u;

export const contextBand = (tokens: number): number => {
  const i = CONTEXT_STEPS.findIndex((s) => tokens < s);
  return i < 0 ? CONTEXT_STEPS.length : i;
};

export const emptyBands = (): ContextBand[] => CONTEXT_LABELS.map(() => ({ requests: 0, tokens: 0, cacheReads: 0 }));

export interface SourceParts {
  kind: TokenSourceKind;
  name: string | null;
  detail: string | null;
}

export function sourceParts(source: string): SourceParts {
  const [kind, name, ...rest] = source.split(':');
  return {
    kind: (TOKEN_SOURCE_KINDS as readonly string[]).includes(kind ?? '') ? (kind as TokenSourceKind) : 'other',
    name: name || null,
    detail: rest.length ? rest.join(':') : null,
  };
}

/** Its new tokens: what the agent wrote and what was added to the conversation. */
export const sourceTokens = (s: Pick<TokenSource, 'written' | 'added'>) => s.written + s.added;

export function addSource(into: Map<string, TokenSource>, s: TokenSource, key = s.source): void {
  const t = into.get(key);
  if (!t) into.set(key, { ...s, source: key });
  else {
    t.calls += s.calls;
    t.written += s.written;
    t.added += s.added;
    t.reread += s.reread;
    t.largest = Math.max(t.largest, s.largest);
  }
}

/** At most `max` sources: the smallest lose their detail, then join "other", so nothing is lost from the totals. */
export function capSources(list: readonly TokenSource[], max: number): TokenSource[] {
  const weight = (s: TokenSource) => sourceTokens(s) + s.reread * 0.1;
  let out = [...list].sort((a, b) => weight(b) - weight(a));
  for (const fold of [(s: TokenSource) => s.source.split(':').slice(0, 2).join(':'), () => 'other']) {
    if (out.length <= max) break;
    const by = new Map<string, TokenSource>();
    out.forEach((s, i) => addSource(by, s, i < max / 2 ? s.source : fold(s)));
    out = [...by.values()].sort((a, b) => weight(b) - weight(a));
  }
  return out;
}

/** What a rebuild is put down to, with what to do about it. */
export const REBUILD_INFO: Record<string, { label: string; about: string }> = {
  expired: {
    label: 'The cache had expired',
    about: 'The session sat longer than the cache lasts (5 minutes, or an hour) before its next request, so the whole conversation was written again.',
  },
  compacted: {
    label: 'After a compaction',
    about: 'The conversation was summed up to make room, and the summary and what was kept were written as a new start.',
  },
  resumed: { label: 'A session picked up again', about: 'A session was resumed or restarted, and its conversation written again.' },
  model: { label: 'The model changed', about: 'Each model has a cache of its own: a switch writes the whole conversation again.' },
  changed: {
    label: 'Earlier text changed',
    about: 'Something before the end of the conversation changed (the tools, a reminder, old results cleared), so all after it was written again.',
  },
};

const START_LABEL: Record<string, string> = {
  base: 'System prompt and tools',
  instructions: 'CLAUDE.md and memory',
  skill_listing: 'List of skills',
  mcp_instructions_delta: 'MCP server instructions',
  deferred_tools_delta: 'List of tools to load',
  agent_listing_delta: 'List of sub-agent types',
};

/** "queued_command" as "Queued command". */
const words = (s: string) => {
  const t = s.replace(/_delta$/, '').replace(/[_-]+/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export const SOURCE_KIND_INFO: Record<TokenSourceKind, { label: string; about: string }> = {
  start: { label: 'Starting up', about: 'What every session and sub-agent begins with, before any work: the system prompt, tools, skill list and CLAUDE.md.' },
  prompt: { label: 'Prompts', about: 'What you, a loop or a wake-up sent, and the task a sub-agent was given.' },
  reminder: { label: 'Reminders', about: 'What Claude Code adds to the conversation along the way.' },
  reply: { label: 'Replies', about: 'The text the agents wrote, and that text joining the conversation.' },
  thinking: { label: 'Thinking', about: 'What the models thought before answering.' },
  tool: { label: 'Tools', about: 'Each tool: what the agent wrote to call it, and what came back into the conversation.' },
  rebuild: {
    label: 'Cache rebuilds',
    about: 'Conversation that was in the cache already and had to be written again. Little of it does any work: this is the first place to save.',
  },
  other: { label: 'Not explained', about: 'Tokens nothing in the transcript explains.' },
};

/** A source's own name, inside its kind. */
export function sourceLabel(source: string): string {
  const { kind, name, detail } = sourceParts(source);
  if (!name) return SOURCE_KIND_INFO[kind].label;
  if (kind === 'start') return START_LABEL[name] ?? words(name);
  if (kind === 'rebuild') return REBUILD_INFO[name]?.label ?? words(name);
  if (kind === 'prompt') return name === 'wake' ? 'Wake-ups and notices' : name === 'task' ? 'Tasks given to sub-agents' : words(name);
  if (kind === 'other') return name === 'earlier' ? 'Conversation from before counting began' : words(name);
  if (kind === 'tool') return detail ?? (name === 'unnamed' ? 'A tool called earlier' : name);
  return words(name);
}

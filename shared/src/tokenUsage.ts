// The Reporting tab's Token usage subtab: every token, split any way there is a record of. Two parts:
// - Slices: what each report's tokens belong to (project, loop, model, session, hour, ...), from the
//   usage the Reporting tab already has. Any slice can be split by any other (sliceTokens).
// - What the tokens were: agentctl's breakdowns (tokenBreakdown.ts), added up (addBreakdowns).
// Tokens leave cache reads out (totalTokens); cache reads are always a count of their own.
// The review of a project's tokens (tokenReview.ts) works from the same numbers.

import type { ReportingAgent, ReportingResponse, ReportingTurn, TokenUsage, WorkType } from './contract';
import { loopAttribution, type AttributedLoop } from './loopAttribution';
import { totalTokens } from './pricing';
import {
  addSource,
  emptyBands,
  sourceParts,
  sourceTokens,
  type ContextBand,
  type TokenBreakdown,
  type TokenSource,
  type TokenSourceKind,
} from './tokenBreakdown';
import { WORK_TYPE_INFO, workType } from './work';

const NONE = '(no project)';

/** One model's tokens in one report, with everything it can be split by. */
export interface TokenItem {
  at: number;
  agentId: string;
  /** The session it belongs to: its own, or the one that started the sub-agent. */
  session: string;
  sessionName: string;
  /** The sub-agent's type, or null for a session's own. */
  subagent: string | null;
  project: string;
  machine: string;
  /** The loop it counts for, by name. */
  loop: string | null;
  part: TokenPart;
  model: string;
  effort: string | null;
  type: WorkType;
  story: string | null;
  /** All its report's tokens, every model. */
  reportTokens: number;
  /** The first of its report: reports are counted by it. */
  first: boolean;
  usage: TokenUsage;
}

export type TokenPart = 'run' | 'between' | 'loop-sub' | 'session' | 'session-sub';
const PART_LABEL: Record<TokenPart, string> = {
  run: "Loops' runs",
  between: 'Loops, between runs',
  'loop-sub': "Loops' sub-agents",
  session: 'Other sessions',
  'session-sub': "Other sessions' sub-agents",
};

export interface TokenLoop extends AttributedLoop {
  name: string;
  title?: string | null;
}

/** The story a session was on at a time: its request's, as the Stories subtab has it. */
function storyFinder(turns: readonly ReportingTurn[], sessionOf: (id: string) => string) {
  const by = new Map<string, { start: number; story: string | null }[]>();
  for (const t of turns) {
    const id = sessionOf(t.agentId);
    by.set(id, [...(by.get(id) ?? []), { start: Date.parse(t.startedAt), story: t.story }]);
  }
  for (const list of by.values()) list.sort((a, b) => a.start - b.start);
  return (agentId: string, at: number): string | null => {
    const list = by.get(sessionOf(agentId)) ?? [];
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]!.start <= at) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 ? list[lo - 1]!.story : null;
  };
}

export interface TokenFilter {
  project?: string | null;
  model?: string | null;
  /** Only after this time (ms). */
  since?: number;
  /** Only before this time (ms). */
  until?: number;
}

export type UsageData = Pick<ReportingResponse, 'agents' | 'turns' | 'usage'>;

export function tokenItems(data: UsageData, loops: readonly TokenLoop[], filter: TokenFilter = {}): TokenItem[] {
  const agents = new Map<string, ReportingAgent>(data.agents.map((a) => [a.id, a]));
  const root = (id: string) => {
    const a = agents.get(id);
    return a?.parentId ? (agents.get(a.parentId) ?? a) : a;
  };
  const sessionOf = (id: string) => agents.get(id)?.parentId ?? id;
  const storyAt = storyFinder(data.turns, sessionOf);
  const loopOf = loopAttribution(loops, data.usage, new Map(data.agents.map((a) => [a.id, a.parentId])));
  const names = new Map(loops.map((l) => [l.id, l.title || l.name]));
  const out: TokenItem[] = [];
  for (const u of data.usage) {
    const at = Date.parse(u.at);
    if (filter.since !== undefined && at <= filter.since) continue;
    if (filter.until !== undefined && at > filter.until) continue;
    const agent = agents.get(u.agentId);
    const session = root(u.agentId);
    const project = agent?.project ?? session?.project ?? NONE;
    if (filter.project && project !== filter.project) continue;
    const owner = loopOf(u.agentId, at, u.loop);
    const sub = Boolean(agent?.parentId) || Boolean(owner?.sub);
    const story = u.story ?? storyAt(u.agentId, at);
    const { type } = workType({ declared: u.workType ?? session?.workType ?? null, kind: session?.kind ?? 'other', texts: [story, session?.story] });
    const reportTokens = u.usage.reduce((n, x) => n + totalTokens(x), 0);
    let first = true;
    for (const usage of u.usage) {
      if (filter.model && usage.model !== filter.model) continue;
      out.push({
        at,
        agentId: u.agentId,
        session: sessionOf(u.agentId),
        sessionName: session?.name ?? u.agentId,
        subagent: sub ? (agent?.name ?? 'sub-agent') : null,
        project,
        machine: agent?.machine ?? session?.machine ?? '(unknown)',
        loop: owner ? (names.get(owner.loop) ?? 'A deleted loop') : null,
        part: owner ? (owner.sub ? 'loop-sub' : owner.tagged ? 'run' : 'between') : sub ? 'session-sub' : 'session',
        model: usage.model,
        effort: u.effort ?? null,
        type,
        story,
        reportTokens,
        first,
        usage,
      });
      first = false;
    }
  }
  return out;
}

const two = (n: number) => String(n).padStart(2, '0');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SIZES: [number, string][] = [
  [10_000, 'Under 10K'],
  [50_000, '10K to 50K'],
  [200_000, '50K to 200K'],
  [1_000_000, '200K to 1M'],
  [Infinity, 'Over 1M'],
];

export interface TokenDimension {
  id: string;
  label: string;
  about: string;
  /** What an item counts under: its key, and what the page calls it. */
  of: (i: TokenItem) => { key: string; label: string };
  /** The rows go by their key (hours, days, sizes), not most tokens first. */
  ordered?: boolean;
}

const plain = (v: string | null, none: string) => (v ? { key: v, label: v } : { key: '', label: none });

export const TOKEN_DIMENSIONS = [
  { id: 'project', label: 'Project', about: 'The project the session works in.', of: (i) => plain(i.project, NONE) },
  {
    id: 'loop',
    label: 'Loop',
    about: 'The loop it counts for: its runs, its session between runs and its sub-agents.',
    of: (i) => plain(i.loop, 'Not a loop'),
  },
  {
    id: 'part',
    label: 'Loop or session',
    about: "Loops' runs, the time between them, and sessions you started, each with their sub-agents.",
    of: (i) => ({ key: i.part, label: PART_LABEL[i.part] }),
  },
  {
    id: 'subagent',
    label: 'Sub-agent type',
    about: 'Which kind of sub-agent, or the sessions themselves.',
    of: (i) => plain(i.subagent, 'The sessions themselves'),
  },
  { id: 'model', label: 'Model', about: 'The model that did the work.', of: (i) => plain(i.model, '(unknown)') },
  {
    id: 'effort',
    label: 'Effort',
    about: 'The effort the replies ran at. Known from reports since agentctl began breaking tokens down.',
    of: (i) => plain(i.effort, 'Not known'),
  },
  {
    id: 'type',
    label: 'Kind of work',
    about: 'What the agent said it was doing, or what its story reads like.',
    of: (i) => ({ key: i.type, label: WORK_TYPE_INFO[i.type].label }),
  },
  { id: 'story', label: 'Story', about: 'The task or goal the session was on.', of: (i) => plain(i.story, 'No story named') },
  { id: 'session', label: 'Session', about: 'One conversation, with its sub-agents.', of: (i) => ({ key: i.session, label: i.sessionName }) },
  { id: 'machine', label: 'Computer', about: 'The PC it ran on.', of: (i) => plain(i.machine, '(unknown)') },
  {
    id: 'size',
    label: 'Size of the request',
    about: 'How many tokens one request used from start to finish, by its report: many small ones, or a few huge ones.',
    ordered: true,
    of: (i) => {
      const n = SIZES.findIndex(([to]) => i.reportTokens < to);
      return { key: String(n), label: SIZES[n]![1] };
    },
  },
  {
    id: 'day',
    label: 'Day',
    about: 'The day it was reported.',
    ordered: true,
    of: (i) => {
      const d = new Date(i.at);
      return {
        key: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
        label: d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
      };
    },
  },
  {
    id: 'weekday',
    label: 'Day of the week',
    about: 'Every Monday together, and so on.',
    ordered: true,
    of: (i) => {
      const d = new Date(i.at).getDay();
      return { key: String((d + 6) % 7), label: DAYS[d]! };
    },
  },
  {
    id: 'hour',
    label: 'Hour of the day',
    about: 'The hour it was reported, in your time.',
    ordered: true,
    of: (i) => {
      const h = new Date(i.at).getHours();
      return { key: two(h), label: `${two(h)}:00 to ${two((h + 1) % 24)}:00` };
    },
  },
] as const satisfies readonly TokenDimension[];

export type TokenDimensionId = (typeof TOKEN_DIMENSIONS)[number]['id'];
export const tokenDimension = (id: string | null | undefined): TokenDimension | null => TOKEN_DIMENSIONS.find((d) => d.id === id) ?? null;

export interface TokenSums {
  /** New tokens: written, fresh and saved to the cache. Cache reads left out. */
  tokens: number;
  output: number;
  input: number;
  cacheWrite: number;
  /** Of cacheWrite, what was saved for an hour. */
  cacheWrite1h: number;
  cacheReads: number;
  /** Reports counted: a request from its prompt to its end, or a sub-agent. */
  reports: number;
}

export interface TokenSlice extends TokenSums {
  key: string;
  label: string;
  /** Split again, when asked for. */
  parts: TokenSlice[];
}

const noTokens = (): TokenSums => ({ tokens: 0, output: 0, input: 0, cacheWrite: 0, cacheWrite1h: 0, cacheReads: 0, reports: 0 });

export function sumTokens(items: readonly TokenItem[]): TokenSums {
  const s = noTokens();
  for (const i of items) {
    s.tokens += totalTokens(i.usage);
    s.output += i.usage.output;
    s.input += i.usage.input;
    s.cacheWrite += i.usage.cacheWrite;
    s.cacheWrite1h += i.usage.cacheWrite1h;
    s.cacheReads += i.usage.cacheRead;
    if (i.first) s.reports++;
  }
  return s;
}

/** The items split by one dimension, and each row by another: every token is in exactly one row. */
export function sliceTokens(items: readonly TokenItem[], by: TokenDimension, then: TokenDimension | null = null): TokenSlice[] {
  const groups = new Map<string, { label: string; items: TokenItem[] }>();
  for (const i of items) {
    const { key, label } = by.of(i);
    const g = groups.get(key);
    if (g) g.items.push(i);
    else groups.set(key, { label, items: [i] });
  }
  const rows = [...groups].map(([key, g]): TokenSlice => ({ key, label: g.label, ...sumTokens(g.items), parts: then ? sliceTokens(g.items, then) : [] }));
  return rows.sort(by.ordered ? (a, b) => a.key.localeCompare(b.key) : (a, b) => b.tokens - a.tokens);
}

// ---- What the tokens were ----

/** One report's breakdown, with when it came. */
export interface BreakdownReport {
  at: string;
  breakdown: readonly TokenBreakdown[];
}

export interface TokenParts {
  /** Requests to the models, and their new tokens and cache reads: what the breakdown covers. */
  requests: number;
  tokens: number;
  cacheReads: number;
  bands: ContextBand[];
  /** Most new tokens first. */
  sources: TokenSource[];
  /** New tokens by kind over time, by the hour they were reported in (ISO), or a longer stretch. */
  trend: { at: string; kinds: Partial<Record<TokenSourceKind, number>> }[];
}

export function addBreakdowns(reports: Iterable<BreakdownReport>, model: string | null = null, trendMs = 3_600_000): TokenParts {
  const bands = emptyBands();
  const sources = new Map<string, TokenSource>();
  const trend = new Map<number, Partial<Record<TokenSourceKind, number>>>();
  let requests = 0;
  for (const r of reports) {
    const slot = Math.floor(Date.parse(r.at) / trendMs) * trendMs;
    for (const b of r.breakdown) {
      if (model && b.model !== model) continue;
      requests += b.requests;
      b.bands.forEach((x, i) => {
        const t = bands[i];
        if (!t) return;
        t.requests += x.requests;
        t.tokens += x.tokens;
        t.cacheReads += x.cacheReads;
      });
      for (const s of b.sources) {
        addSource(sources, s);
        const tokens = sourceTokens(s);
        if (!tokens) continue;
        const kinds = trend.get(slot) ?? {};
        const { kind } = sourceParts(s.source);
        kinds[kind] = (kinds[kind] ?? 0) + tokens;
        trend.set(slot, kinds);
      }
    }
  }
  const list = [...sources.values()].sort((a, b) => sourceTokens(b) - sourceTokens(a) || b.reread - a.reread);
  return {
    requests,
    tokens: list.reduce((n, s) => n + sourceTokens(s), 0),
    cacheReads: list.reduce((n, s) => n + s.reread, 0),
    bands,
    sources: list,
    trend: [...trend].sort(([a], [b]) => a - b).map(([at, kinds]) => ({ at: new Date(at).toISOString(), kinds })),
  };
}

export interface SourceNode extends TokenSource {
  children: SourceNode[];
}

/** Sources as a tree: kind, then name (a tool), then detail (a program, a kind of file). Each level adds up to the one above. */
export function sourceTree(sources: readonly TokenSource[]): SourceNode[] {
  const level = (list: readonly TokenSource[], depth: number): SourceNode[] => {
    const by = new Map<string, TokenSource[]>();
    for (const s of list) {
      const key = s.source.split(':').slice(0, depth).join(':');
      by.set(key, [...(by.get(key) ?? []), s]);
    }
    return [...by]
      .map(([key, own]): SourceNode => {
        const total = new Map<string, TokenSource>();
        for (const s of own) addSource(total, s, key);
        const children = depth < 3 && own.some((s) => s.source !== key) ? level(own, depth + 1) : [];
        return { ...total.get(key)!, children };
      })
      .sort((a, b) => sourceTokens(b) - sourceTokens(a) || b.reread - a.reread);
  };
  return level(sources, 1);
}

/** The new tokens of the sources of a kind, or of one of them ("rebuild", "rebuild:expired"). */
export const tokensFrom = (sources: readonly TokenSource[], prefix: string): number =>
  sources.reduce((n, s) => (s.source === prefix || s.source.startsWith(`${prefix}:`) ? n + sourceTokens(s) : n), 0);

/** GET /api/v1/reporting/tokens?days=&minutes=&project=&model=, as the owner. */
export interface TokenPartsResponse {
  now: string;
  parts: TokenParts;
}

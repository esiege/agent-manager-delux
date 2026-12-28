// Where a project's tokens go, reviewed from the Token usage subtab like a loop, a lock or its tests:
// what the manager's numbers show (findings, worked out here so the subtab shows them with no one
// asked), then a fresh, read-only session in the project's folder, which gets the numbers and what
// its PC's transcripts say (the files read most, the longest outputs), reads the instructions and
// scripts behind them, and answers how to use fewer tokens for the same work. Reviews are kept on the
// project's record (TaskProject.tokenReviews). A suggestion is asked of the project's lead loop (a
// comment), or skipped.

import type { LoopFinding, LoopReviewItem, LoopReviewSource } from './contract';
import { percent, shortSpan, tokenCount } from './loopReview';
import type { EffectRow, SuggestionEffect } from './reviewOutcome';
import { CONTEXT_LABELS, REBUILD_INFO, SOURCE_KIND_INFO, sourceLabel, sourceParts, sourceTokens, type TokenSource } from './tokenBreakdown';
import {
  TOKEN_DIMENSIONS,
  sliceTokens,
  sourceTree,
  sumTokens,
  tokensFrom,
  type TokenDimensionId,
  type TokenItem,
  type TokenParts,
  type TokenSlice,
  type TokenSums,
} from './tokenUsage';

export const TOKEN_REVIEW_QUESTIONS = [
  {
    id: 'waste',
    title: 'What is wasted',
    text: 'Which tokens do no work: files read again and again, output nobody needs, the conversation written to the cache again, agents or runs that start only to find nothing to do? What causes each?',
  },
  {
    id: 'outputs',
    title: 'Long outputs',
    text: 'Which commands, scripts and file reads bring the most into the conversation, and how could they bring less: quieter flags, a filter, a summary, a part of the file, a smaller file?',
  },
  {
    id: 'instructions',
    title: 'What every session starts with',
    text: "What is in CLAUDE.md, the skills, the MCP servers and the loops' instructions that most sessions don't need? What could be cut, or loaded only when it's needed?",
  },
  {
    id: 'models',
    title: 'Model and effort',
    text: 'Which work runs on a bigger model or a higher effort than it needs, and which sub-agents or loops could use a smaller one without doing worse?',
  },
  { id: 'next', title: 'What next', text: 'What should change first, in order, and about how many tokens would each save?' },
] as const;

export type TokenReviewQuestionId = (typeof TOKEN_REVIEW_QUESTIONS)[number]['id'];

/** instructions: CLAUDE.md, skills, a loop's instructions; script: what a command or script prints; loop: how often it runs, when it compacts; model: a model or effort; other. */
export const TOKEN_REVIEW_KINDS = ['instructions', 'script', 'loop', 'model', 'other'] as const;
export type TokenReviewKind = (typeof TOKEN_REVIEW_KINDS)[number];

/** A project's tokens in numbers when a review was asked: what it's measured against. */
export interface TokenReviewMetrics {
  days: number;
  tokens: number;
  output: number;
  cacheReads: number;
  /** Requests from their prompt to their end, and sub-agents. */
  reports: number;
  /** Reports of finished work. */
  results: number;
  /** Of the tokens broken down (null when none were): the shares that went on rebuilding the cache and on starting up, and what a request to the model read on average. */
  rebuildShare: number | null;
  startShare: number | null;
  context: number | null;
  /** Effort points of the project's tasks finished in it. Missing on reviews from before it was kept. */
  points?: number;
}

/** A change the review suggests, most worth doing first. */
export interface TokenReviewSuggestion {
  text: string;
  why?: string;
  /** What it would save, in a few words: "about 2M tokens a day". */
  saves?: string;
  effort?: 'small' | 'medium' | 'large';
  kind?: TokenReviewKind;
  /** The loops it is about, by name. */
  loops?: string[];
  refs?: string[];
  /** Asked of the lead loop or a session of the project (a comment, whose answer says it's done), or skipped. */
  state?: 'asked' | 'skipped';
  stateAt?: string;
  commentId?: string;
  /** The project's tokens just before it was accepted, saved then: what its effect is measured against. */
  baseline?: TokenReviewMetrics;
  /** Its effect, saved for good once the time it's measured over has passed. */
  measured?: import('./reviewOutcome').SuggestionEffect;
  /** The loop it was asked of (its id), or null when a session of the project was. */
  askedLoop?: string | null;
  /** In GET /tokens/reviews only: the answer to the comment it was asked in, and who gave it. */
  reply?: string | null;
  repliedBy?: string | null;
  repliedAt?: string | null;
  /** The earlier suggestion it takes back, by its number there ("1.3"): earlier reviews are given numbered. */
  undoes?: string;
  /** In the reviews the owner reads only: where it has got to (done once the tasks it was filed as are), and its effect since. */
  progress?: import('./reviewOutcome').SuggestionProgress | null;
  effect?: import('./reviewOutcome').SuggestionEffect | null;
}

export interface TokenReviewAnswer {
  summary: string;
  working: LoopReviewItem[];
  notWorking: LoopReviewItem[];
  issues: LoopReviewItem[];
  suggestions: TokenReviewSuggestion[];
  answers: { question: string; answer: string; refs?: string[] }[];
}

export interface TokenReview {
  id: string;
  by: string;
  askedAt: string;
  project: string;
  /** The period its numbers cover. */
  days: number;
  questions: string[];
  findings: LoopFinding[];
  metrics: TokenReviewMetrics;
  /** The manager's numbers on the tokens as text, sent with the questions. */
  facts: string;
  /** What came of the earlier reviews of the same item, as the reviewer was told it. Missing on the first, and on reviews from before. */
  earlier?: string;
  /** The PC asked to start the reviewer, and the session whose folder it reads. */
  machine: string;
  agentId: string;
  agentName: string;
  launch: { sentAt: string | null; status: 'started' | 'failed' | null; reason: string | null };
  startedAt: string | null;
  failed: string | null;
  answeredAt: string | null;
  answer: TokenReviewAnswer | null;
  source?: LoopReviewSource | null;
  cost?: { usd: number | null; seconds: number | null } | null;
  refsDropped?: number;
}

export const TOKEN_REVIEW_LIMITS = {
  /** On a project. */
  reviewsKept: 20,
  extraLength: 4000,
} as const;

export const TOKEN_REVIEW_DAYS = [1, 3, 7, 14, 30] as const;

/** GET /api/v1/tokens/reviews?project=&days=, as the owner: the project's token reviews, newest first. */
export interface TokenReviewsResponse {
  project: string;
  reviews: TokenReview[];
  /** What the numbers of the last `days` show, when asked for. */
  findings?: LoopFinding[];
}

/** POST /api/v1/tokens/review, as the owner. */
export interface TokenReviewAskInput {
  project: string;
  questions: TokenReviewQuestionId[];
  extra?: string;
  days?: number;
}

/** A review for a PC's heartbeat to start a reviewer for, in the folder of a session of the project. */
export interface TokenReviewOrder {
  project: string;
  review: string;
  agentId: string;
}

/** POST /api/v1/tokens/review-launch, with a machine key. */
export interface TokenReviewLaunchInput {
  project: string;
  review: string;
  machine: string;
  status: 'started' | 'failed';
  reason?: string;
}

/** GET /api/v1/tokens/review-job?project=&review=, with a machine key. */
export interface TokenReviewJob {
  review: TokenReview;
  prompt: string;
  apiKey?: { id: string; name: string } | null;
  /** As LoopReviewJob's. */
  plans?: { id: string; name: string }[];
}

/** POST /api/v1/tokens/review-answer, with a machine key: the reviewer's answer, or why there is none. */
export interface TokenReviewAnswerInput {
  project: string;
  review: string;
  answer?: TokenReviewAnswer;
  failed?: string;
  source?: LoopReviewSource;
  cost?: { usd: number | null; seconds: number | null };
  refsDropped?: number;
}

/** POST /api/v1/tokens/review-suggestion, as the owner: ask for it, skip it, or take that back. */
export interface TokenReviewSuggestionInput {
  project: string;
  review: string;
  index: number;
  action: 'do' | 'skip' | 'reset';
}

// ---- The numbers ----

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);
export const tokenPeriodText = (days: number) => (days === 1 ? 'the last 24 hours' : `the last ${days} days`);

export interface TokenNumbers {
  items: readonly TokenItem[];
  sums: TokenSums;
  parts: TokenParts;
  results: number;
  days: number;
  /** The new tokens of the period's first and second half. */
  halves: [number, number];
}

/** A project's tokens over a period, worked into what a review is given. */
export function tokenNumbers(items: readonly TokenItem[], parts: TokenParts, results: number, days: number, until: number): TokenNumbers {
  const middle = until - (days * 86_400_000) / 2;
  const half = (later: boolean) => sumTokens(items.filter((i) => i.at > middle === later)).tokens;
  return { items, sums: sumTokens(items), parts, results, days, halves: [half(false), half(true)] };
}

export function tokenReviewMetrics(n: TokenNumbers): TokenReviewMetrics {
  const known = n.parts.tokens > 0;
  return {
    days: n.days,
    tokens: n.sums.tokens,
    output: n.sums.output,
    cacheReads: n.sums.cacheReads,
    reports: n.sums.reports,
    results: n.results,
    rebuildShare: known ? share(tokensFrom(n.parts.sources, 'rebuild'), n.parts.tokens) : null,
    startShare: known ? share(tokensFrom(n.parts.sources, 'start'), n.parts.tokens) : null,
    context: n.parts.requests ? contextOf(n.parts) : null,
  };
}

/** The conversation a request read, on average: its new input and cache reads. */
const contextOf = (p: TokenParts) => (p.cacheReads + p.sources.reduce((t, s) => t + s.added, 0)) / Math.max(1, p.requests);

const slicesBy = (items: readonly TokenItem[], id: TokenDimensionId) =>
  sliceTokens(
    items,
    TOKEN_DIMENSIONS.find((d) => d.id === id)!,
  );
const toolName = (s: TokenSource) => {
  const { name, detail } = sourceParts(s.source);
  return detail ? `${name} (${detail})` : (name ?? 'a tool');
};

/** What the numbers on a project's tokens show, most tokens first, each with the question it raises. */
export function tokenFindings(n: TokenNumbers): LoopFinding[] {
  const out: (LoopFinding & { weight: number })[] = [];
  const { parts, sums } = n;
  const period = tokenPeriodText(n.days);
  if (!sums.tokens) return [];
  const known = parts.tokens;
  const scale = known > 0 ? sums.tokens / known : 0;

  const rebuilt = tokensFrom(parts.sources, 'rebuild');
  if (share(rebuilt, known) >= 0.1) {
    const causes = parts.sources.filter((s) => s.source.startsWith('rebuild:') && s.added > 0);
    const main = causes[0]!;
    out.push({
      id: 'rebuilds',
      severity: share(rebuilt, known) >= 0.25 ? 'high' : 'medium',
      title: `${percent(share(rebuilt, known))} of tokens rebuild the cache`,
      detail: `The conversation was written to the cache again ${plural(
        causes.reduce((t, s) => t + s.calls, 0),
        'time',
      )}: ${causes
        .slice(0, 3)
        .map((s) => `${sourceLabel(s.source).toLowerCase()} (${s.calls}, ${tokenCount(s.added)})`)
        .join('; ')}.`,
      question:
        sourceParts(main.source).name === 'expired'
          ? 'Which sessions or loops wait past the life of their cache before their next request, and could they wait less, do the waiting in a script, or start each run in a fresh, small conversation instead?'
          : `What makes the conversation be written to the cache again (mostly: ${REBUILD_INFO[sourceParts(main.source).name ?? '']?.label.toLowerCase() ?? 'an unknown cause'}), and how can it be avoided?`,
      weight: rebuilt * scale,
    });
  }

  const start = parts.sources.filter((s) => sourceParts(s.source).kind === 'start');
  const started = start.reduce((t, s) => t + sourceTokens(s), 0);
  if (share(started, known) >= 0.1) {
    const top = [...start].sort((a, b) => b.added + b.reread - a.added - a.reread).slice(0, 3);
    out.push({
      id: 'startup',
      severity: share(started, known) >= 0.25 ? 'high' : 'medium',
      title: `${percent(share(started, known))} of tokens go on starting up`,
      detail: `Sessions and sub-agents used ${tokenCount(started)} before any work, on: ${top.map((s) => sourceLabel(s.source)).join(', ')}.`,
      question: 'Are there more fresh sessions and sub-agents than the work needs, and what in what they start with (CLAUDE.md, skills, MCP servers) could go?',
      weight: started * scale,
    });
  }

  const results = parts.sources.filter((s) => s.source.startsWith('tool:') && share(sourceTokens(s), known) >= 0.08);
  if (results.length) {
    const tokens = results.reduce((t, s) => t + sourceTokens(s), 0);
    out.push({
      id: 'tools',
      severity: share(tokens, known) >= 0.35 ? 'high' : 'medium',
      title: `${plural(results.length, 'tool')} ${results.length === 1 ? 'takes' : 'take'} ${percent(share(tokens, known))} of tokens`,
      detail:
        results
          .slice(0, 4)
          .map((s) => `${toolName(s)}: ${tokenCount(sourceTokens(s))} in ${plural(s.calls, 'call')}, the largest result ${tokenCount(s.largest)}`)
          .join('; ') + '.',
      question: `What do these bring into the conversation (${results.slice(0, 4).map(toolName).join(', ')}), how much of it is used, and how could the same work read less?`,
      weight: tokens * scale,
    });
  }

  const long = parts.bands.slice(3);
  const longReads = long.reduce((t, b) => t + b.cacheReads, 0);
  if (share(longReads, parts.cacheReads) >= 0.4) {
    out.push({
      id: 'long-conversations',
      severity: 'medium',
      title: `${percent(share(longReads, parts.cacheReads))} of cache reads are in long conversations`,
      detail: `${plural(
        long.reduce((t, b) => t + b.requests, 0),
        'request',
      )} read a conversation of over 200K tokens. Every request reads all of it again.`,
      question: 'Which sessions grow this long, and could they compact sooner, start fresh between tasks, or hand long reading to a sub-agent?',
      weight: longReads * scale * 0.1,
    });
  }

  const thought = tokensFrom(parts.sources, 'thinking');
  const written = parts.sources.reduce((t, s) => t + s.written, 0);
  const thinking = parts.sources.reduce((t, s) => (s.source === 'thinking' ? t + s.written : t), 0);
  if (share(thinking, written) >= 0.4 && share(thought, known) >= 0.05) {
    out.push({
      id: 'thinking',
      severity: 'low',
      title: `${percent(share(thinking, written))} of what the models write is thinking`,
      detail: `${tokenCount(thinking)} of ${tokenCount(written)} written in ${period}.`,
      question: 'Which work runs at a higher effort than it needs, and what would be lost at a lower one?',
      weight: thought * scale,
    });
  }

  const [loop] = slicesBy(n.items, 'loop').filter((r) => r.key);
  if (loop && share(loop.tokens, sums.tokens) >= 0.4) {
    out.push({
      id: 'one-loop',
      severity: 'medium',
      title: `${loop.label} uses ${percent(share(loop.tokens, sums.tokens))} of tokens`,
      detail: `${tokenCount(loop.tokens)} in ${period}: its runs, the time between them, and its sub-agents.`,
      question: `Does ${loop.label} get done what its share is worth? What in its instructions, cadence, model or sub-agents makes it use this much?`,
      weight: loop.tokens * 0.5,
    });
  }

  const subs = n.items.filter((i) => i.subagent !== null);
  const sub = sumTokens(subs);
  if (share(sub.tokens, sums.tokens) >= 0.3) {
    out.push({
      id: 'subagents',
      severity: 'medium',
      title: `Sub-agents use ${percent(share(sub.tokens, sums.tokens))} of tokens`,
      detail: `${plural(sub.reports, 'sub-agent report')}, ${tokenCount(sub.tokens / Math.max(1, sub.reports))} each: ${slicesBy(subs, 'subagent')
        .slice(0, 3)
        .map((r) => `${r.label} ${tokenCount(r.tokens)}`)
        .join(', ')}.`,
      question: 'Which sub-agents are worth starting, which could the session do itself, and which could run on a smaller model?',
      weight: sub.tokens * 0.5,
    });
  }

  const [before, after] = n.halves;
  if (n.days >= 2 && before > 0 && after / before >= 1.4) {
    out.push({
      id: 'growing',
      severity: 'medium',
      title: `Up ${percent(after / before - 1)} within the period`,
      detail: `${tokenCount(after)} in the second half of ${period}, ${tokenCount(before)} in the first.`,
      question: 'What changed in the second half (more work, a new loop, a longer cadence, bigger files), and is it worth it?',
      weight: after - before,
    });
  }

  const covered = share(known, sums.tokens);
  if (covered < 0.5) {
    out.push({
      id: 'coverage',
      severity: 'low',
      title: known ? `Only ${percent(covered)} of tokens are broken down` : 'No tokens are broken down yet',
      detail: 'What the tokens were (tools, cache rebuilds, starting up) is known only from reports since each PC got the newest agentctl.',
      question: 'What do the instructions and scripts themselves show about where the tokens go, where the numbers do not say?',
      weight: 0,
    });
  }
  return out.sort((a, b) => b.weight - a.weight).map(({ weight: _weight, ...f }) => f);
}

/** The manager's numbers on a project's tokens, for its reviewer. */
export function tokenReviewFacts(project: string, n: TokenNumbers): string {
  const { sums, parts } = n;
  const lines = [
    `Tokens here leave cache reads out: they are what the agents wrote, fresh input, and what was saved to the cache. Cache reads (the conversation each request reads again) are given apart; each costs about a tenth of a token.`,
    '',
    `${project}, ${tokenPeriodText(n.days)}: ${tokenCount(sums.tokens)} (${tokenCount(sums.tokens / n.days)} a day) in ${plural(sums.reports, 'report')} (requests from prompt to end, and sub-agents). ` +
      `Written ${tokenCount(sums.output)}, fresh input ${tokenCount(sums.input)}, saved to the cache ${tokenCount(sums.cacheWrite)} (${tokenCount(sums.cacheWrite1h)} of it for an hour). Cache reads: ${tokenCount(sums.cacheReads)}.` +
      ` Finished work reported: ${n.results}${n.results ? `, ${tokenCount(sums.tokens / n.results)} each` : ''}.`,
  ];
  if (parts.tokens) {
    lines.push(
      '',
      `What the tokens were (${percent(Math.min(1, share(parts.tokens, sums.tokens)))} of them are broken down; shares are of those), by what caused them: written, added to the conversation, then read again from the cache:`,
    );
    const row = (s: TokenSource, name: string, indent: string) =>
      `${indent}- ${name}: ${percent(share(sourceTokens(s), parts.tokens))}, ${tokenCount(s.written)} written, ${tokenCount(s.added)} added, ${tokenCount(s.reread)} read again${s.calls ? `, ${plural(s.calls, 'time')}, largest ${tokenCount(s.largest)}` : ''}`;
    for (const kind of sourceTree(parts.sources)) {
      lines.push(row(kind, SOURCE_KIND_INFO[sourceParts(kind.source).kind].label, ''));
      for (const c of kind.children.slice(0, 8)) {
        lines.push(row(c, sourceLabel(c.source), '  '));
        for (const d of c.children.slice(0, 6)) lines.push(row(d, d.source === c.source ? 'the rest' : sourceLabel(d.source), '    '));
      }
    }
    lines.push(
      '',
      `Requests to the models by how long the conversation was (${plural(parts.requests, 'request')}, ${tokenCount(contextOf(parts))} read on average):`,
    );
    parts.bands.forEach((b, i) => {
      if (b.requests)
        lines.push(`- ${CONTEXT_LABELS[i]}: ${plural(b.requests, 'request')}, ${tokenCount(b.tokens)}, ${tokenCount(b.cacheReads)} of cache reads`);
    });
  }
  const table = (id: TokenDimensionId, title: string, max: number) => {
    const rows = slicesBy(n.items, id);
    if (rows.length < 2) return;
    lines.push('', `${title}:`);
    for (const r of rows.slice(0, max)) lines.push(`- ${sliceLine(r, sums.tokens)}`);
    if (rows.length > max) lines.push(`- ${rows.length - max} more`);
  };
  table('loop', 'By loop', 12);
  table('part', "Loops' runs, sessions and sub-agents", 6);
  table('subagent', 'By type of sub-agent', 8);
  table('model', 'By model', 8);
  table('effort', 'By effort', 6);
  table('type', 'By kind of work', 8);
  table('size', 'By size of the request', 5);
  table('story', 'By story', 12);
  return lines.join('\n');
}

const sliceLine = (r: TokenSlice, whole: number) =>
  `${r.label.slice(0, 120)}: ${tokenCount(r.tokens)} (${percent(share(r.tokens, whole))}), ${tokenCount(r.output)} written, ${tokenCount(r.cacheReads)} of cache reads, ${plural(r.reports, 'report')}`;

/** Days that must pass after a suggestion was done before its effect is shown. */
export const TOKEN_DAYS_TO_COMPARE = 1;
/** The days after a suggestion was done that its effect is measured over: at least this, and as many as before it. */
export const TOKEN_EFFECT_DAYS = 7;

/** A suggestion the person accepted, with the tokens before and after it: GET /api/v1/tokens/accepted. */
export interface AcceptedSuggestion {
  project: string;
  review: string;
  index: number;
  text: string;
  acceptedAt: string;
  /** When the change was in; null while it isn't. */
  doneAt: string | null;
  /** The tasks it was filed as were all dropped. */
  dropped: boolean;
  before: TokenReviewMetrics;
  /** The numbers since it was done; null until it is, or when a newer review came before that. */
  effect: SuggestionEffect | null;
  /** The effect is final: its whole time has passed. */
  final: boolean;
}

export interface AcceptedSuggestionsResponse {
  suggestions: AcceptedSuggestion[];
}

/** A project's tokens when the review was asked, against the time since the suggestion was done. */
export function tokenSuggestionEffect(before: TokenReviewMetrics, after: TokenReviewMetrics, from: string, until: string | null): SuggestionEffect {
  const perDay = (m: TokenReviewMetrics, v: number) => (m.days > 0 ? v / m.days : null);
  const each = (v: number, of: number) => (of > 0 ? v / of : null);
  const row = (label: string, of: (m: TokenReviewMetrics) => number | null, unit: EffectRow['unit'], better: EffectRow['better']): EffectRow => ({
    label,
    before: of(before),
    after: of(after),
    unit,
    better,
  });
  return {
    from,
    until,
    enough: after.days >= TOKEN_DAYS_TO_COMPARE && after.tokens > 0,
    beforeText: plural(before.days, 'day'),
    afterText: after.days >= 1 ? plural(Math.round(after.days * 10) / 10, 'day') : shortSpan(after.days * 86_400),
    rows: [
      row('Tokens per effort point', (m) => each(m.tokens, m.points ?? 0), 'tokens', 'lower'),
      row('Tokens a finished piece of work', (m) => each(m.tokens, m.results), 'tokens', 'lower'),
      row('Tokens a request', (m) => each(m.tokens, m.reports), 'tokens', 'lower'),
      row('Tokens a day', (m) => perDay(m, m.tokens), 'tokens', 'lower'),
      row('Cache reads a day', (m) => perDay(m, m.cacheReads), 'tokens', 'lower'),
      row('Rebuilding the cache', (m) => m.rebuildShare, 'share', 'lower'),
      row('Starting up', (m) => m.startShare, 'share', 'lower'),
      row('Conversation a request reads', (m) => m.context, 'tokens', 'lower'),
      row('Finished work a day', (m) => perDay(m, m.results), 'count', 'higher'),
    ],
  };
}

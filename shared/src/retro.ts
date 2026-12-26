// The Retro tab: each loop's daily retro. It opens with a summary of the day (worked on, successes,
// failures), then Add, Keep, Drop and Improve items. A proposal that changes a loop's instructions
// carries the exact wording, before and after: approving it on the tab changes the instructions.

import { maskSecrets } from './mask';

export const RETRO_KINDS = ['add', 'keep', 'drop', 'improve'] as const;
export type RetroKind = (typeof RETRO_KINDS)[number];
export const RETRO_KIND_LABEL: Record<RetroKind, string> = { add: 'Add', keep: 'Keep', drop: 'Drop', improve: 'Improve' };

export const RETRO_LIMITS = {
  text: 500,
  evidence: 1000,
  measure: 500,
  summary: 1500,
  change: 8000,
  corrections: 10,
  /** Items one agent may send on a loop's day. */
  items: 8,
  /** Items a loop's day holds in all. */
  itemsKept: 40,
  note: 1000,
  /** Days the tab shows. */
  days: 30,
} as const;

/** `noted`: nothing to decide (a Keep, or the person's own item). */
export type RetroStatus = 'proposed' | 'approved' | 'rejected' | 'noted';

/** The rule to change, word for word. No `before`: `after` is added at the end. An empty `after`: the rule goes. */
export interface RetroChange {
  before: string | null;
  after: string;
}

export interface RetroItemInput {
  kind: RetroKind;
  text: string;
  /** What happened that day behind it. */
  evidence: string | null;
  /** How it will show that it helped. */
  measure: string | null;
  change: RetroChange | null;
}

export interface RetroVerdict {
  verdict: 'yes' | 'no';
  reason: string;
  by: string;
  at: string;
}

export interface RetroItem extends RetroItemInput {
  id: string;
  from: 'loop' | 'reviewer' | 'owner';
  by: string;
  at: string;
  review: RetroVerdict | null;
  status: RetroStatus;
  decidedAt: string | null;
  decidedBy: string | null;
  /** What the person said with their answer. */
  note: string | null;
  /** The instructions' revision that approving it made; null when it was handed to the loop to carry out. */
  appliedRev: number | null;
}

export interface RetroSummary {
  workedOn: string;
  successes: string;
  failures: string;
}

/** What a reviewer found the summary got wrong, by the records. */
export interface RetroCorrection {
  text: string;
  by: string;
  at: string;
}

/** One loop's retro: one per retro event, or per day for one sent with none on. */
export interface Retro {
  id: string;
  project: string;
  /** YYYY-MM-DD. */
  day: string;
  loop: string;
  loopName: string;
  /** The retro event it answered. */
  event: string | null;
  /** The time it covers; no `from` when it's the loop's first. */
  from: string | null;
  to: string;
  createdAt: string;
  summary: RetroSummary | null;
  corrections: RetroCorrection[];
  items: RetroItem[];
  updatedAt: string;
}

/** POST /api/v1/retros, with a machine key: a loop's retro for a day. Sending it again replaces its own undecided items. */
export interface RetroInput {
  loop: string;
  day: string;
  /** The retro event it answers; found when left out. */
  event: string | null;
  summary: RetroSummary;
  items: RetroItemInput[];
}

/** POST /api/v1/retros/review, with a machine key: what the Lead makes of another loop's retro. */
export interface RetroReviewInput {
  loop: string;
  day: string;
  corrections: string[];
  verdicts: { item: string; verdict: 'yes' | 'no'; reason: string }[];
  items: RetroItemInput[];
}

export interface RetrosResponse {
  retros: Retro[];
}
export interface RetroResponse {
  retro: Retro;
}

/** Waiting for the person's yes or no. */
export const retroWaiting = (retros: readonly Retro[]): number => retros.reduce((n, r) => n + r.items.filter((i) => i.status === 'proposed').length, 0);

export const isRetroDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toJSON()?.slice(0, 10) === v;

const lf = (s: string) => s.replace(/\r\n/g, '\n');

/** The instructions with the change made, or why it can't be. A change that's in already leaves them as they are. */
export function applyRetroChange(instructions: string | null, change: RetroChange): { text: string } | { error: string } {
  const now = lf(instructions ?? '');
  const after = lf(change.after);
  if (change.before === null) return { text: now.includes(after) ? now : now.trim() ? `${now.trimEnd()}\n\n${after}` : after };
  const before = lf(change.before);
  const parts = now.split(before);
  if (parts.length === 2) return { text: parts.join(after) };
  if (parts.length > 2) return { error: 'the wording to change is in the instructions more than once: quote more of it' };
  if (after && now.includes(after)) return { text: now };
  return { error: "the wording to change isn't in the loop's instructions as they are now" };
}

type Read<T> = { ok: true; value: T } | { ok: false; error: string };
class Bad extends Error {}

function text(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string' || !v.trim()) throw new Bad(`${name} is required`);
  if (v.length > max) throw new Bad(`${name} is longer than ${max} characters`);
  return maskSecrets(lf(v).trim());
}
const optional = (v: unknown, name: string, max: number) => (v === undefined || v === null || v === '' ? null : text(v, name, max));

function object(v: unknown, name: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Bad(`${name} must be an object`);
  return v as Record<string, unknown>;
}
function list(v: unknown, name: string, max: number): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Bad(`${name} must be a list`);
  if (v.length > max) throw new Bad(`${name} holds at most ${max}`);
  return v;
}

function item(v: unknown, i: number): RetroItemInput {
  const at = `items[${i}]`;
  const raw = object(v, at);
  if (!RETRO_KINDS.includes(raw.kind as RetroKind)) throw new Bad(`${at}.kind must be one of ${RETRO_KINDS.join(', ')}`);
  const kind = raw.kind as RetroKind;
  let change: RetroChange | null = null;
  if (raw.change !== undefined && raw.change !== null) {
    if (kind === 'keep') throw new Bad(`${at}: a keep changes nothing, so it has no change`);
    const c = object(raw.change, `${at}.change`);
    const before = optional(c.before, `${at}.change.before`, RETRO_LIMITS.change);
    const after = optional(c.after, `${at}.change.after`, RETRO_LIMITS.change) ?? '';
    if (before === null && !after) throw new Bad(`${at}.change needs before, after or both`);
    change = { before, after };
  }
  return {
    kind,
    text: text(raw.text, `${at}.text`, RETRO_LIMITS.text),
    evidence: kind === 'keep' ? optional(raw.evidence, `${at}.evidence`, RETRO_LIMITS.evidence) : text(raw.evidence, `${at}.evidence`, RETRO_LIMITS.evidence),
    measure: optional(raw.measure, `${at}.measure`, RETRO_LIMITS.measure),
    change,
  };
}

function read<T>(body: unknown, make: (raw: Record<string, unknown>, base: { loop: string; day: string }) => T): Read<T> {
  try {
    const raw = object(body, 'The body');
    if (!isRetroDay(raw.day)) throw new Bad('day must be a date such as 2026-12-22');
    return { ok: true, value: make(raw, { loop: text(raw.loop, 'loop', 64), day: raw.day }) };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message };
    throw e;
  }
}

export const readRetro = (body: unknown): Read<RetroInput> =>
  read(body, (raw, base) => {
    const s = object(raw.summary, 'summary');
    const part = (name: keyof RetroSummary) => text(s[name], `summary.${name} ("none" when there's none)`, RETRO_LIMITS.summary);
    return { ...base, event: optional(raw.event, 'event', 64), summary: { workedOn: part('workedOn'), successes: part('successes'), failures: part('failures') }, items: list(raw.items, 'items', RETRO_LIMITS.items).map(item) };
  });

export const readRetroReview = (body: unknown): Read<RetroReviewInput> =>
  read(body, (raw, base) => ({
    ...base,
    corrections: list(raw.corrections, 'corrections', RETRO_LIMITS.corrections).map((c, i) => text(c, `corrections[${i}]`, RETRO_LIMITS.summary)),
    verdicts: list(raw.verdicts, 'verdicts', RETRO_LIMITS.itemsKept).map((v, i) => {
      const r = object(v, `verdicts[${i}]`);
      if (r.verdict !== 'yes' && r.verdict !== 'no') throw new Bad(`verdicts[${i}].verdict must be yes or no`);
      return { item: text(r.item, `verdicts[${i}].item`, 64), verdict: r.verdict, reason: text(r.reason, `verdicts[${i}].reason`, RETRO_LIMITS.evidence) };
    }),
    items: list(raw.items, 'items', RETRO_LIMITS.items).map(item),
  }));

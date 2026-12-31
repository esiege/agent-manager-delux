// The Retro tab: the team's themes, over each loop's retro. A loop sends a summary (worked on,
// successes, failures) and at most two items, only what needs the person or touches other loops. The
// project's lead merges them into a few themes, each with one decision. A loop's exact wording is a
// loop review's job; items from before 2026-12-26 may still carry some, which Approve applies.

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
  /** Items a loop (or a reviewer) may send on a loop's day. */
  items: 2,
  /** Themes a lead may send for one round. */
  themes: 5,
  themeTitle: 120,
  itemTitle: 80,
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
  /** The item in about 5 words, for lists. Null or missing when none was given. */
  title?: string | null;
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

/** What the retros of several loops say together, with at most one decision for the person. */
export interface RetroThemeInput {
  title: string;
  /** What happened, and why it matters to the project. */
  text: string;
  /** What Approve would have the lead do; null when there's nothing to decide. */
  proposal: string | null;
  /** The loops it comes from, by name. */
  loops: string[];
  /** The loops' items it covers, by id: they're decided with it. */
  items: string[];
}

export interface RetroTheme extends RetroThemeInput {
  id: string;
  status: RetroStatus;
  decidedAt: string | null;
  decidedBy: string | null;
  note: string | null;
}

/** A project's themes for one round of retros: one retro event, or one day's sent with none on. */
export interface RetroThemes {
  id: string;
  project: string;
  day: string;
  event: string | null;
  /** The lead loop that wrote them, which carries out what's approved. */
  loop: string;
  by: string;
  themes: RetroTheme[];
  createdAt: string;
  updatedAt: string;
}

/** POST /api/v1/retros/themes, with a machine key. No event or day: the project's latest round. */
export interface RetroThemesInput {
  loop: string;
  event: string | null;
  day: string | null;
  themes: RetroThemeInput[];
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
  themes: RetroThemes[];
}
export interface RetroThemesResponse {
  themes: RetroThemes;
}
export interface RetroResponse {
  retro: Retro;
}

/** The theme each covered item is decided with, by the item's id. */
export const retroCovered = (themes: readonly RetroThemes[]): Map<string, RetroTheme> => new Map(themes.flatMap((t) => t.themes.flatMap((x) => x.items.map((i) => [i, x] as const))));

/** Waiting for the person's yes or no: items no theme covers. */
export const retroWaiting = (retros: readonly Retro[], covered: ReadonlyMap<string, RetroTheme> = new Map()): number =>
  retros.reduce((n, r) => n + r.items.filter((i) => i.status === 'proposed' && !covered.has(i.id)).length, 0);
export const themesWaiting = (themes: readonly RetroThemes[]): number => themes.reduce((n, t) => n + t.themes.filter((x) => x.status === 'proposed').length, 0);

/** The round a retro belongs to: its event's, or its day's. */
export const retroRound = (r: Pick<Retro, 'event' | 'day'>): string => (r.event ? `event ${r.event}` : r.day);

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

/** The items, with what to do when there are too many. */
function items(v: unknown): RetroItemInput[] {
  if (Array.isArray(v) && v.length > RETRO_LIMITS.items) throw new Bad(`items holds at most ${RETRO_LIMITS.items}: keep those that need the person or touch other loops, and make the small fixes to your own rules and scripts yourself`);
  return list(v, 'items', RETRO_LIMITS.items).map(item);
}

function item(v: unknown, i: number): RetroItemInput {
  const at = `items[${i}]`;
  const raw = object(v, at);
  if (!RETRO_KINDS.includes(raw.kind as RetroKind)) throw new Bad(`${at}.kind must be one of ${RETRO_KINDS.join(', ')}`);
  const kind = raw.kind as RetroKind;
  if (raw.change !== undefined && raw.change !== null) throw new Bad(`${at}.change: retros no longer carry instruction wording. Say what should change in text; a small fix to the loop's own rules or scripts needs no approval, so just make it`);
  return {
    kind,
    title: optional(raw.title, `${at}.title`, RETRO_LIMITS.itemTitle),
    text: text(raw.text, `${at}.text`, RETRO_LIMITS.text),
    evidence: kind === 'keep' ? optional(raw.evidence, `${at}.evidence`, RETRO_LIMITS.evidence) : text(raw.evidence, `${at}.evidence`, RETRO_LIMITS.evidence),
    measure: optional(raw.measure, `${at}.measure`, RETRO_LIMITS.measure),
    change: null,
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
    return { ...base, event: optional(raw.event, 'event', 64), summary: { workedOn: part('workedOn'), successes: part('successes'), failures: part('failures') }, items: items(raw.items) };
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
    items: items(raw.items),
  }));

export function readRetroThemes(body: unknown): Read<RetroThemesInput> {
  try {
    const raw = object(body, 'The body');
    if (raw.day !== undefined && raw.day !== null && !isRetroDay(raw.day)) throw new Bad('day must be a date such as 2026-12-22');
    const themes = list(raw.themes, 'themes', RETRO_LIMITS.themes).map((v, i): RetroThemeInput => {
      const at = `themes[${i}]`;
      const t = object(v, at);
      const names = (key: 'loops' | 'items', max: number) => [...new Set(list(t[key], `${at}.${key}`, max).map((n, j) => text(n, `${at}.${key}[${j}]`, 200)))];
      const theme = { title: text(t.title, `${at}.title`, RETRO_LIMITS.themeTitle), text: text(t.text, `${at}.text`, RETRO_LIMITS.evidence), proposal: optional(t.proposal, `${at}.proposal`, RETRO_LIMITS.text), loops: names('loops', 50), items: names('items', RETRO_LIMITS.itemsKept) };
      if (!theme.loops.length) throw new Bad(`${at}.loops must name the loops it comes from`);
      if (theme.items.length && !theme.proposal) throw new Bad(`${at} covers items, so it needs a proposal: they're decided with it`);
      return theme;
    });
    if (!themes.length) throw new Bad('themes needs at least one');
    const covered = themes.flatMap((t) => t.items);
    if (new Set(covered).size !== covered.length) throw new Bad('An item can be in one theme only');
    return { ok: true, value: { loop: text(raw.loop, 'loop', 64), event: optional(raw.event, 'event', 64), day: (raw.day as string | null | undefined) ?? null, themes } };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message };
    throw e;
  }
}

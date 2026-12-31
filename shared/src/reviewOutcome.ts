// What came of a review's suggestions, for all four kinds of review (loops, locks, tasks, tests).
//
// A suggestion counts as done when the change is in, not when someone planned it: an agent asked to
// do one often files a task and answers "filed as T-12". Its answer naming tasks means the change is
// in once those tasks are done (suggestionProgress). From then on its effect is the item's numbers
// before the review against those since it was done (the *Effect functions), and the next review of
// the same item is told all of it (earlierReviewsText), so it can keep what worked and undo what didn't.

import type { Loop, LoopReviewMetrics } from './contract';
import { loopReviewMetrics, percent, reviewTokens, shortSpan, tokenCount } from './loopReview';
import { lockMetricsBetween, type LockReviewMetrics } from './lockReview';
import type { LocksResponse } from './locks';
import { STUCK_DAYS, addedUnknown, importMoments, taskLastMoved, type TaskReviewMetrics } from './taskReview';
import { doneDateUnknown, taskMentionsIn, type TaskStatus, type TaskSummary } from './tasks';
import { testNumbers, testReviewMetrics, type TestReviewMetrics } from './testReview';
import type { TestCase, TestRun } from './testRuns';

const DAY = 86_400_000;

/** A task an answer names: the suggestion was filed as it. */
export interface ProgressTask {
  key: string;
  title: string;
  status: TaskStatus;
  doneAt: string | null;
  commit: string | null;
  commitUrl: string | null;
}

/** Where an asked suggestion has got to, from the answer to the comment it was asked in. */
export interface SuggestionProgress {
  /** When the change was in: the answer, or when the last task it was filed as got done. Null while not yet. */
  doneAt: string | null;
  /** The project's tasks the answer names: it counts as done once they all are. */
  tasks: ProgressTask[];
  /** Every task it was filed as was dropped: it won't be done that way. */
  dropped?: boolean;
}

const finished = (s: TaskStatus) => s === 'done' || s === 'dropped';
const latest = (xs: string[]) => xs.reduce((a, b) => (b > a ? b : a));

/**
 * Where an asked suggestion has got to. No answer yet: null. An answer that names none of the
 * project's tasks: done when it was given. One that names tasks: done when the last of them is
 * (and never before it was asked: a task done earlier was already in the numbers it's measured against).
 */
export function suggestionProgress(
  reply: string | null | undefined,
  repliedAt: string | null | undefined,
  askedAt: string | null | undefined,
  tasks: readonly TaskSummary[],
  /** Tasks the suggestion itself is about ("split T-12"): naming them is no sign it was filed as them. */
  about: readonly string[] = [],
): SuggestionProgress | null {
  if (!reply || !repliedAt) return null;
  const byKey = new Map(tasks.map((t) => [t.key.toUpperCase(), t]));
  const skip = new Set(about.map((k) => k.toUpperCase()));
  const named: TaskSummary[] = [];
  for (const m of taskMentionsIn(reply)) {
    if (skip.has(m.key.toUpperCase())) continue;
    const t = byKey.get(m.key.toUpperCase());
    if (t && !named.includes(t)) named.push(t);
  }
  if (!named.length) return { doneAt: repliedAt, tasks: [] };
  const list = named.map((t) => ({ key: t.key, title: t.title, status: t.status, doneAt: t.doneAt, commit: t.commit ?? null, commitUrl: t.commitUrl ?? null }));
  if (named.some((t) => !finished(t.status))) return { doneAt: null, tasks: list };
  const done = named.filter((t) => t.status === 'done');
  if (!done.length) return { doneAt: null, tasks: list, dropped: true };
  const at = latest(done.map((t) => t.doneAt ?? repliedAt));
  return { doneAt: askedAt && askedAt > at ? askedAt : at, tasks: list };
}

/** The line that says where a suggestion has got to, for a person or a reviewer. */
export function progressText(p: SuggestionProgress | null, opts: { asked: boolean }): string {
  if (!opts.asked) return 'not asked for';
  if (!p) return 'asked, no answer yet';
  const tasks = p.tasks.map((t) => `${t.key} (${t.status}${t.commit ? `, commit ${t.commit.slice(0, 9)}` : ''})`).join(', ');
  if (p.dropped) return `filed as ${tasks}, all dropped: not done`;
  if (!p.doneAt) return `filed as ${tasks}: not done yet, so not measured yet`;
  return p.tasks.length ? `done ${p.doneAt.slice(0, 10)}, as ${tasks}` : `done ${p.doneAt.slice(0, 10)}`;
}

// ---- Effects: the numbers before a review against those since a suggestion was done ----

export type EffectUnit = 'span' | 'tokens' | 'share' | 'count' | 'hours' | 'ms';

export interface EffectRow {
  label: string;
  before: number | null;
  after: number | null;
  unit: EffectUnit;
  /** Which way is better; null where neither is. */
  better: 'lower' | 'higher' | null;
}

export interface SuggestionEffect {
  /** When it was done, and the end of the time measured: the next review, or null for now. */
  from: string;
  until: string | null;
  /** Enough since for the numbers to say anything. */
  enough: boolean;
  /** What "before" and "after" cover, in a few words: "20 runs", "4.5 days". */
  beforeText: string;
  afterText: string;
  rows: EffectRow[];
}

/** A value as the effect tables show it. */
export function effectValue(unit: EffectUnit, v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '–';
  switch (unit) {
    case 'span':
      return shortSpan(v);
    case 'ms':
      return shortSpan(v / 1000);
    case 'hours':
      return v < 48 ? `${Math.round(v)}h` : `${(v / 24).toFixed(1)}d`;
    case 'tokens':
      return tokenCount(v);
    case 'share':
      return percent(v);
    case 'count':
      return v < 10 ? (Math.round(v * 10) / 10).toString() : Math.round(v).toString();
  }
}

/** How a row moved: its change as a share of before, and whether that's better. Under 10% is no move. */
export function effectChange(r: EffectRow): { change: number; moved: boolean; better: boolean | null } | null {
  if (r.before === null || r.after === null) return null;
  const change = r.before > 0 ? (r.after - r.before) / r.before : r.after > 0 ? 1 : 0;
  const moved = Math.abs(change) >= 0.1 && Math.abs(r.after - r.before) > 1e-9;
  const better = !moved || r.better === null ? null : r.better === 'lower' ? change < 0 : change > 0;
  return { change, moved, better };
}

/** Runs that must end after a loop's suggestion was done before its effect is shown. */
export const LOOP_RUNS_TO_COMPARE = 3;

/** A loop's numbers when the review was asked, against its runs since the suggestion was done. */
export function loopSuggestionEffect(loop: Pick<Loop, 'runs'>, before: LoopReviewMetrics, from: string, until: string | null): SuggestionEffect {
  const after = loopReviewMetrics(loop, from, until);
  const tokens = reviewTokens(before, after);
  return {
    from,
    until,
    enough: after.runs >= LOOP_RUNS_TO_COMPARE,
    beforeText: `${before.runs} runs`,
    afterText: `${after.runs} runs`,
    rows: [
      { label: 'A run takes', before: before.runSeconds, after: after.runSeconds, unit: 'span', better: 'lower' },
      { label: 'A run uses', before: tokens.before, after: tokens.since, unit: 'tokens', better: 'lower' },
      { label: 'Runs with nothing to do', before: before.idleShare, after: after.idleShare, unit: 'share', better: 'lower' },
      { label: 'Locked', before: before.lockedShare, after: after.lockedShare, unit: 'share', better: 'lower' },
      { label: 'Startup', before: before.orientShare, after: after.orientShare, unit: 'share', better: 'lower' },
      { label: 'Finished work a run', before: before.resultsPerRun, after: after.resultsPerRun, unit: 'count', better: 'higher' },
    ],
  };
}

/** Hours that must pass after a lock's suggestion was done before its effect is shown. */
export const LOCK_HOURS_TO_COMPARE = 1;

/** A lock's numbers when the review was asked, against the time since the suggestion was done. Null when the report holds none of that time. */
export function lockSuggestionEffect(report: LocksResponse, lockKey: string, before: LockReviewMetrics, from: string, until: string | null): (SuggestionEffect & { cut: boolean }) | null {
  const after = lockMetricsBetween(report, lockKey, from, until);
  if (!after) return null;
  const perDay = (m: LockReviewMetrics, v: number) => (m.days > 0 ? v / m.days : 0);
  const avg = (m: LockReviewMetrics) => (m.waits ? m.seconds / m.waits : null);
  const unheld = (m: LockReviewMetrics) => (m.seconds > 0 ? m.unheld / m.seconds : null);
  return {
    from,
    until,
    cut: after.cut,
    enough: after.days * 24 >= LOCK_HOURS_TO_COMPARE,
    beforeText: `${before.days} days`,
    afterText: `${shortSpan(after.days * 86_400)}${after.cut ? ' (cut to the period shown)' : ''}`,
    rows: [
      { label: 'Waiting a day', before: perDay(before, before.seconds), after: perDay(after, after.seconds), unit: 'span', better: 'lower' },
      { label: 'Waits a day', before: perDay(before, before.waits), after: perDay(after, after.waits), unit: 'count', better: 'lower' },
      { label: 'A wait takes', before: avg(before), after: avg(after), unit: 'span', better: 'lower' },
      { label: 'Longest wait', before: before.longest, after: after.longest, unit: 'span', better: 'lower' },
      { label: 'Nothing reported running', before: unheld(before), after: unheld(after), unit: 'share', better: 'lower' },
      { label: 'Jobs never started, a day', before: perDay(before, before.neverStarted), after: perDay(after, after.neverStarted), unit: 'count', better: 'lower' },
    ],
  };
}

/** Test runs that must come after a suggestion was done before its effect is shown. */
export const TEST_RUNS_TO_COMPARE = 3;

/** A project's tests when the review was asked, against the runs since the suggestion was done. */
export function testSuggestionEffect(
  runs: readonly TestRun[],
  cases: readonly TestCase[],
  project: string,
  before: TestReviewMetrics,
  from: string,
  until: string | null,
  now: number,
): SuggestionEffect {
  const end = until ? Date.parse(until) : now;
  const start = Date.parse(from);
  const days = Math.max(0, (end - start) / DAY);
  const after = testReviewMetrics(
    testNumbers(
      runs.filter((r) => Date.parse(r.at) < end),
      cases,
      project,
      start,
    ),
    days,
  );
  const failedShare = (m: TestReviewMetrics) => (m.runs ? m.failedRuns / m.runs : null);
  const perDay = (m: TestReviewMetrics, v: number) => (m.days > 0 ? v / m.days : null);
  const waited = (m: TestReviewMetrics) => (m.runs ? m.waitedMs / m.runs : null);
  return {
    from,
    until,
    enough: after.runs >= TEST_RUNS_TO_COMPARE,
    beforeText: `${before.runs} runs in ${before.days} days`,
    afterText: `${after.runs} runs in ${shortSpan(days * 86_400)}`,
    rows: [
      { label: 'Runs that failed', before: failedShare(before), after: failedShare(after), unit: 'share', better: 'lower' },
      { label: 'Tests failing on and off', before: before.flaky, after: after.flaky, unit: 'count', better: 'lower' },
      { label: 'A run takes (middle)', before: before.medianMs, after: after.medianMs, unit: 'ms', better: 'lower' },
      { label: 'Waits for a lock, a run', before: waited(before), after: waited(after), unit: 'ms', better: 'lower' },
      { label: 'Runs a day', before: perDay(before, before.runs), after: perDay(after, after.runs), unit: 'count', better: null },
      // The catalog is as it is now: only worth setting against before while nothing ends the time.
      ...(until ? [] : [{ label: 'Tests in the repo', before: before.tests, after: after.tests, unit: 'count' as const, better: 'higher' as const }]),
    ],
  };
}

/** Days that must pass after a task suggestion was done before its effect is shown. */
export const TASK_DAYS_TO_COMPARE = 2;

/** A project's tasks when the review was asked (its last 30 days, a week's worth), against the time since the suggestion was done. */
export function taskSuggestionEffect(tasks: readonly TaskSummary[], before: TaskReviewMetrics, from: string, until: string | null, now: number): SuggestionEffect {
  const end = until ? Date.parse(until) : now;
  const start = Date.parse(from);
  const days = Math.max(0, (end - start) / DAY);
  const within = (iso: string | null) => iso !== null && Date.parse(iso) >= start && Date.parse(iso) < end;
  const moments = importMoments(tasks);
  let done = 0;
  let points = 0;
  let added = 0;
  let dropped = 0;
  const lead: number[] = [];
  for (const t of tasks) {
    const unknown = addedUnknown(t, moments);
    if (!unknown && within(t.createdAt)) added++;
    if (doneDateUnknown(t)) continue;
    if (t.status === 'done' && within(t.doneAt)) {
      done++;
      points += t.points ?? 0;
      if (!unknown) lead.push((Date.parse(t.doneAt!) - Date.parse(t.createdAt)) / 3_600_000);
    }
    if (t.status === 'dropped' && within(t.doneAt)) dropped++;
  }
  const week = (n: number, d: number) => (d > 0 ? (n * 7) / d : null);
  const rows: EffectRow[] = [
    { label: 'Done a week', before: week(before.done30, 30), after: week(done, days), unit: 'count', better: 'higher' },
    ...(before.points30 !== undefined ? [{ label: 'Points done a week', before: week(before.points30, 30), after: week(points, days), unit: 'count' as const, better: 'higher' as const }] : []),
    { label: 'Added a week', before: week(before.added30, 30), after: week(added, days), unit: 'count', better: null },
    { label: 'Dropped a week', before: week(before.dropped30, 30), after: week(dropped, days), unit: 'count', better: null },
    { label: 'Added to done (middle)', before: before.leadHours, after: lead.length ? [...lead].sort((a, b) => a - b)[Math.floor(lead.length / 2)]! : null, unit: 'hours', better: 'lower' },
  ];
  // Counts of the board as it stands: only now, while nothing ends the time.
  if (!until) {
    const open = tasks.filter((t) => t.status === 'new' || t.status === 'doing' || t.status === 'blocked');
    rows.push(
      { label: 'Open', before: before.open, after: open.length, unit: 'count', better: null },
      { label: 'Blocked', before: before.blocked, after: open.filter((t) => t.status === 'blocked').length, unit: 'count', better: 'lower' },
      { label: `In progress, no move in ${STUCK_DAYS} days`, before: before.stuck, after: open.filter((t) => t.status === 'doing' && now - taskLastMoved(t) >= STUCK_DAYS * DAY).length, unit: 'count', better: 'lower' },
    );
  }
  return { from, until, enough: days >= TASK_DAYS_TO_COMPARE, beforeText: 'the 30 days before', afterText: shortSpan(days * 86_400), rows };
}

/** An effect in a line or two of text, for a reviewer. */
export function effectText(e: SuggestionEffect | null): string {
  if (!e) return 'no numbers since it was done in the period looked at';
  const head = `measured ${e.until ? `from done to the next review (${e.afterText})` : `since done (${e.afterText})`} against before (${e.beforeText})`;
  if (!e.enough) return `${head}: too little since to say`;
  const parts = e.rows.flatMap((r) => {
    const c = effectChange(r);
    if (!c) return [];
    const verdict = !c.moved ? 'about the same' : c.better === null ? `${c.change > 0 ? '+' : '−'}${Math.round(Math.abs(c.change) * 100)}%` : `${c.better ? 'better' : 'worse'}, ${c.change > 0 ? '+' : '−'}${Math.round(Math.abs(c.change) * 100)}%`;
    return [`${r.label} ${effectValue(r.unit, r.before)} → ${effectValue(r.unit, r.after)} (${verdict})`];
  });
  return `${head}: ${parts.join('; ') || 'nothing to compare'}`;
}

// ---- What the next review is told ----

/** One suggestion of an earlier review, with what came of it. */
export interface EarlierSuggestion {
  text: string;
  kind?: string;
  state?: string;
  reply?: string | null;
  progress: SuggestionProgress | null;
  effect: SuggestionEffect | null;
}

export interface EarlierReview {
  askedAt: string;
  summary: string;
  suggestions: EarlierSuggestion[];
}

/** Earlier reviews told to the next one, at most. */
export const EARLIER_REVIEWS_TOLD = 3;

/**
 * The earlier reviews of the same item as text for the next reviewer: each suggestion, whether it
 * was done (and as which tasks and commits), what the agent said, and how the numbers moved since.
 * Empty when there were none.
 */
export function earlierReviewsText(reviews: readonly EarlierReview[]): string {
  if (!reviews.length) return '';
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return reviews
    .map((r, ri) => {
      const lines = r.suggestions.map((s, i) => {
        const state = s.state === 'skipped' ? 'skipped by the owner' : s.state === 'linked' ? 'its tasks linked as related' : progressText(s.progress, { asked: s.state === 'asked' || s.state === 'named' });
        const out = [`  ${ri + 1}.${i + 1}. ${clip(s.text, 300)}${s.kind ? ` [${s.kind}]` : ''}`, `     What came of it: ${state}.`];
        if (s.reply) out.push(`     The agent's answer: ${clip(s.reply.replace(/\s+/g, ' '), 500)}`);
        if (s.progress?.doneAt) out.push(`     Effect: ${effectText(s.effect)}.`);
        return out.join('\n');
      });
      return `Review ${ri + 1}, asked ${r.askedAt.slice(0, 10)}. Its summary: ${clip(r.summary.replace(/\s+/g, ' '), 600)}\n${lines.length ? lines.join('\n') : '  (no suggestions)'}`;
    })
    .join('\n\n');
}

/** The rule every review prompt carries when there were earlier reviews. */
export const EARLIER_REVIEWS_RULE =
  `- Earlier reviews of the same thing, and what came of their suggestions, are given above. Start from them: don't suggest again what was done, ` +
  `and weigh each done change by its effect and the commits that made it. Where one made things worse, or didn't help and still costs something ` +
  `(time, tokens, waiting, complexity), suggest undoing it: say so in text ("Undo 1.3: ..."), give its number in the suggestion's undoes field ("undoes": "1.3"), and the evidence in why. ` +
  `Where one was asked for and never done, say whether it still matters.`;

/** The section of a review prompt on earlier reviews: empty when there were none. */
export function earlierReviewsSection(earlier: string | null | undefined): string {
  return earlier ? `## Earlier reviews and what came of them\n${earlier}\n\n` : '';
}

/** Which earlier review of the same item measures up to when: the next one asked after it. */
export function nextReviewAsked<R extends { askedAt: string; failed?: string | null }>(reviews: readonly R[], review: R): string | null {
  const later = reviews.filter((r) => r.askedAt > review.askedAt && !r.failed).map((r) => r.askedAt).sort();
  return later[0] ?? null;
}

/** The answered reviews to tell the next one about, newest first. */
export function reviewsToTell<R extends { askedAt: string; answer: unknown; failed?: string | null }>(reviews: readonly R[]): R[] {
  return [...reviews].filter((r) => r.answer && !r.failed).sort((a, b) => b.askedAt.localeCompare(a.askedAt)).slice(0, EARLIER_REVIEWS_TOLD);
}


/** What a suggestion carries that outcomes are worked from. */
interface OutcomeSuggestion {
  text: string;
  /** The tasks it is about (task reviews). */
  tasks?: string[];
  kind?: string;
  state?: string;
  stateAt?: string;
  progress?: SuggestionProgress | null;
  effect?: SuggestionEffect | null;
}

interface OutcomeReview<S extends OutcomeSuggestion> {
  askedAt: string;
  failed?: string | null;
  answer: { summary: string; suggestions: S[] } | null;
}

/**
 * Each review with its suggestions' progress and effect worked out: asked ones from the answer to
 * the comment they were asked in (`replyOf`), ones done here at once (a lock named, tasks linked)
 * from when that was done. The effect runs from done to the next review of the item, or to now.
 */
type SuggestionOf<R extends OutcomeReview<OutcomeSuggestion>> = NonNullable<R['answer']>['suggestions'][number];

export function withOutcomes<R extends OutcomeReview<OutcomeSuggestion>>(
  reviews: readonly R[],
  tasks: readonly TaskSummary[],
  replyOf: (s: SuggestionOf<R>) => { reply: string | null; repliedAt: string | null } | null,
  effectOf: (review: R, from: string, until: string | null, s: SuggestionOf<R>) => SuggestionEffect | null,
  /** Suggestions with a before of their own: measured whenever they were done, whatever reviews came since. */
  ownBefore: (s: SuggestionOf<R>) => boolean = () => false,
): R[] {
  return reviews.map((r) => {
    if (!r.answer) return r;
    const until = nextReviewAsked(reviews, r);
    const suggestions = r.answer.suggestions.map((s: SuggestionOf<R>) => {
      let progress: SuggestionProgress | null = null;
      if ((s.state === 'named' || s.state === 'linked') && s.stateAt) progress = { doneAt: s.stateAt, tasks: [] };
      else if (s.state === 'asked') {
        const got = replyOf(s);
        const about = [...(s.tasks ?? []), ...taskMentionsIn(s.text).map((m) => m.key)];
        progress = suggestionProgress(got?.reply, got?.repliedAt, s.stateAt, tasks, about);
      }
      // Done after the next review was asked: it belongs to that one's time, and shows there.
      const end = ownBefore(s) ? null : until;
      const effect = progress?.doneAt && (!end || progress.doneAt < end) ? effectOf(r, progress.doneAt, end, s) : null;
      return { ...s, progress, effect };
    });
    return { ...r, answer: { ...r.answer, suggestions } };
  });
}

/** The text a new review is told of the earlier ones (worked out by withOutcomes): empty when there are none. */
export function earlierFromOutcomes<R extends OutcomeReview<OutcomeSuggestion>>(reviews: readonly R[], replyOf: (s: SuggestionOf<R>) => { reply: string | null } | null): string {
  return earlierReviewsText(
    reviewsToTell(reviews).map((r) => ({
      askedAt: r.askedAt,
      summary: r.answer!.summary,
      suggestions: r.answer!.suggestions.map((s: SuggestionOf<R>) => ({ text: s.text, kind: s.kind, state: s.state, reply: s.state === 'asked' ? (replyOf(s)?.reply ?? null) : null, progress: s.progress ?? null, effect: s.effect ?? null })),
    })),
  );
}

/** How the agent asked to do a suggestion is told when it counts as done. */
export const SUGGESTION_DONE_ASK =
  `Answer once the change is in (committed, or the instructions saved), with what changed and its commit: its effect is measured from then. ` +
  `If you file it as a task instead of doing it now, name the task's key in your answer: it counts as done, and is measured, from when that task is done.`;

import { describe, expect, it } from 'vitest';
import {
  earlierFromOutcomes,
  suggestionProgress,
  taskReviewMetrics,
  taskSuggestionEffect,
  validateLoopReviewAnswer,
  withOutcomes,
  type TaskReview,
  type TaskReviewSuggestion,
  type TaskSummary,
} from '../src';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();

let n = 0;
function task(extra: Partial<TaskSummary>): TaskSummary {
  n++;
  return {
    id: `t${n}`,
    project: 'Vanworld',
    key: `T-${n}`,
    title: `Task ${n}`,
    bodyChars: 0,
    status: 'new',
    type: null,
    group: null,
    source: null,
    note: null,
    agentId: null,
    agentName: null,
    createdAt: iso(60),
    updatedAt: iso(60),
    startedAt: null,
    doneAt: null,
    keyName: null,
    ...extra,
  };
}

describe('when a review suggestion counts as done', () => {
  it('is not done without an answer', () => {
    expect(suggestionProgress(null, null, iso(5), [])).toBeNull();
  });

  it('is done when answered, if the answer names no task', () => {
    expect(suggestionProgress('Cut the build step; commit abc123.', iso(3), iso(5), [])).toEqual({ doneAt: iso(3), tasks: [] });
  });

  it('is not done while the task it was filed as is open, and done when that task is', () => {
    const open = task({ key: 'T-40', status: 'doing' });
    const p = suggestionProgress('Filed as T-40 for the next sprint.', iso(4), iso(5), [open]);
    expect(p?.doneAt).toBeNull();
    expect(p?.tasks.map((t) => t.key)).toEqual(['T-40']);

    const done = { ...open, status: 'done' as const, doneAt: iso(1), commit: 'deadbeef12' };
    const q = suggestionProgress('Filed as T-40 for the next sprint.', iso(4), iso(5), [done]);
    expect(q?.doneAt).toBe(iso(1));
    expect(q?.tasks[0]?.commit).toBe('deadbeef12');
  });

  it('waits for every task it was filed as, and is never done before it was asked', () => {
    const a = task({ key: 'T-41', status: 'done', doneAt: iso(10) });
    const b = task({ key: 'T-42', status: 'new' });
    expect(suggestionProgress('Split into T-41 and T-42.', iso(4), iso(5), [a, b])?.doneAt).toBeNull();
    // Done long before the suggestion was asked: it counts from the asking.
    expect(suggestionProgress('Already done in T-41.', iso(4), iso(5), [a])?.doneAt).toBe(iso(5));
  });

  it('is not done when every task it was filed as was dropped', () => {
    const t = task({ key: 'T-43', status: 'dropped', doneAt: iso(1) });
    expect(suggestionProgress('Filed as T-43.', iso(4), iso(5), [t])).toMatchObject({ doneAt: null, dropped: true });
  });

  it("ignores the tasks the suggestion itself is about", () => {
    const t = task({ key: 'T-44', status: 'doing' });
    expect(suggestionProgress('Split T-44 as asked.', iso(4), iso(5), [t], ['T-44'])).toEqual({ doneAt: iso(4), tasks: [] });
  });
});

describe('what the next review is told', () => {
  const metrics = taskReviewMetrics([], Date.parse(iso(20)));
  const review = (id: string, daysAgo: number, suggestions: TaskReviewSuggestion[]): TaskReview => ({
    id,
    by: 'owner',
    askedAt: iso(daysAgo),
    questions: [],
    findings: [],
    metrics,
    facts: '',
    machine: 'pc',
    agentId: 'a',
    agentName: 'a',
    launch: { sentAt: null, status: null, reason: null },
    startedAt: null,
    failed: null,
    answeredAt: iso(daysAgo),
    answer: { summary: 'The backlog is stuck.', working: [], notWorking: [], issues: [], suggestions, answers: [] },
  });

  it('gives each suggestion, what came of it, the answer and the effect, numbered for undoing', () => {
    const filed = task({ key: 'T-50', status: 'doing' });
    const tasks = [filed, task({ status: 'done', createdAt: iso(8), doneAt: iso(2) }), task({ status: 'done', createdAt: iso(9), doneAt: iso(3) })];
    const comments: Record<string, { reply: string; repliedAt: string }> = {
      c1: { reply: 'Done: dropped the 30 stale tasks.', repliedAt: iso(9) },
      c2: { reply: 'Filed as T-50.', repliedAt: iso(9) },
    };
    const reviews = withOutcomes(
      [
        review('r1', 10, [
          { text: 'Drop the stale tasks.', kind: 'task', state: 'asked', stateAt: iso(10), commentId: 'c1' },
          { text: 'Give the loop a status for builds.', kind: 'loop', state: 'asked', stateAt: iso(10), commentId: 'c2' },
          { text: 'Rename the epics.', state: 'skipped', stateAt: iso(10) },
        ]),
      ],
      tasks,
      (s) => (s.commentId ? (comments[s.commentId] ?? null) : null),
      (r, from, until) => taskSuggestionEffect(tasks, r.metrics, from, until, NOW),
    );
    const [first, second] = reviews[0]!.answer!.suggestions;
    expect(first!.progress?.doneAt).toBe(iso(9));
    expect(first!.effect?.enough).toBe(true);
    expect(second!.progress?.doneAt).toBeNull();
    expect(second!.effect).toBeNull();

    const text = earlierFromOutcomes(reviews, (s) => (s.commentId ? (comments[s.commentId] ?? null) : null));
    expect(text).toContain('Review 1, asked');
    expect(text).toContain('1.1. Drop the stale tasks.');
    expect(text).toContain('Done a week');
    expect(text).toContain('1.2. Give the loop a status for builds.');
    expect(text).toContain('filed as T-50 (doing): not done yet, so not measured yet');
    expect(text).toContain('1.3. Rename the epics.');
    expect(text).toContain('skipped by the owner');
  });

  it('measures a suggestion up to the next review of the same thing', () => {
    const reviews = withOutcomes(
      [review('r1', 10, [{ text: 'A', state: 'asked', stateAt: iso(10), commentId: 'c1' }]), review('r2', 4, [])],
      [],
      () => ({ reply: 'Done.', repliedAt: iso(9) }),
      (r, from, until) => taskSuggestionEffect([], r.metrics, from, until, NOW),
    );
    expect(reviews[0]!.answer!.suggestions[0]!.effect?.until).toBe(iso(4));
  });

  it("keeps a suggestion's short title", () => {
    const shape = { summary: 's', working: [], notWorking: [], issues: [], answers: [], suggestions: [{ title: 'Check the queue first', text: 'Read the queue before the build.' }] };
    const result = validateLoopReviewAnswer({ loop: 'a'.repeat(32), review: 'r', answer: shape });
    expect(result.ok && result.value.answer?.suggestions[0]?.title).toBe('Check the queue first');
  });

  it('keeps the earlier suggestion a new one undoes', () => {
    const shape = { summary: 's', working: [], notWorking: [], issues: [], answers: [], suggestions: [{ text: 'Undo 1.2: put the status back.', undoes: '1.2' }] };
    const result = validateLoopReviewAnswer({ loop: 'a'.repeat(32), review: 'r', answer: shape });
    expect(result.ok && result.value.answer?.suggestions[0]?.undoes).toBe('1.2');
  });
});

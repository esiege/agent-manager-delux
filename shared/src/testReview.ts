// A project's tests, reviewed from the Tests tab like a lock or a loop: what the manager's numbers on
// its runs and its catalog show (findings, worked out here so the tab shows them with no one asked),
// then a fresh, read-only session in the project's folder, which reads its tests and the scripts
// that run them and answers what to test, fix or speed up. Reviews are kept on the project's record
// (TaskProject.testReviews), beside its task and lock reviews. A suggestion is asked of the project's
// lead loop (a comment), or skipped.

import type { LoopFinding, LoopReviewItem, LoopReviewSource } from './contract';
import type { TestCase, TestRun } from './testRuns';

export const TEST_REVIEW_QUESTIONS = [
  {
    id: 'coverage',
    title: 'What goes untested',
    text: 'Which parts of the game or app that change often, or broke lately (see the commits), have no test? Which tests would catch the most for the least?',
  },
  { id: 'failing', title: 'Failing and flaky', text: 'Why do the failing or on-and-off tests fail: the test, the code, or the way they are run? Which should be fixed, rewritten or dropped?' },
  { id: 'speed', title: 'Speed', text: 'What makes the slow runs slow, and how could they be faster: run fewer at a time, split, share a build, or wait less for a lock?' },
  {
    id: 'reporting',
    title: 'Gaps in the reporting',
    text: 'Where do the numbers here miss: runs that never reach the Tests tab, runs with no time or counts, tests the catalog does not list? What causes each?',
  },
  { id: 'next', title: 'What next', text: 'What should change first, in order, and why?' },
] as const;

export type TestReviewQuestionId = (typeof TEST_REVIEW_QUESTIONS)[number]['id'];

/** test: add, fix or drop a test; script: change how tests are run or reported; loop: what a loop does; other. */
export const TEST_REVIEW_KINDS = ['test', 'script', 'loop', 'other'] as const;
export type TestReviewKind = (typeof TEST_REVIEW_KINDS)[number];

/** A project's tests in numbers when a review was asked: what it's measured against. */
export interface TestReviewMetrics {
  days: number;
  runs: number;
  failedRuns: number;
  /** Tests in the catalog, the files they're in, and those with no description. */
  tests: number;
  files: number;
  undescribed: number;
  /** Tests that failed in some runs and passed in later ones. */
  flaky: number;
  /** The middle run's time, and runs with none. */
  medianMs: number | null;
  untimed: number;
  /** Time runs waited for a lock before they ran. */
  waitedMs: number;
}

/** A change the review suggests, most worth doing first. */
export interface TestReviewSuggestion {
  text: string;
  why?: string;
  /** What it would gain, in a few words: "catches the drill rocket breaking again". */
  saves?: string;
  effort?: 'small' | 'medium' | 'large';
  kind?: TestReviewKind;
  /** The loops it is about, by name. */
  loops?: string[];
  refs?: string[];
  /** Asked of the lead loop or a session of the project (a comment, whose answer says it's done), or skipped. */
  state?: 'asked' | 'skipped';
  stateAt?: string;
  commentId?: string;
  /** The loop it was asked of (its id), or null when a session of the project was. */
  askedLoop?: string | null;
  /** In GET /tests/reviews only: the answer to the comment it was asked in, and who gave it. */
  reply?: string | null;
  repliedBy?: string | null;
  repliedAt?: string | null;
  /** The earlier suggestion it takes back, by its number there ("1.3"): earlier reviews are given numbered. */
  undoes?: string;
  /** In the reviews the owner reads only: where it has got to (done once the tasks it was filed as are), and its effect since. */
  progress?: import('./reviewOutcome').SuggestionProgress | null;
  effect?: import('./reviewOutcome').SuggestionEffect | null;
}

export interface TestReviewAnswer {
  summary: string;
  working: LoopReviewItem[];
  notWorking: LoopReviewItem[];
  issues: LoopReviewItem[];
  suggestions: TestReviewSuggestion[];
  answers: { question: string; answer: string; refs?: string[] }[];
}

export interface TestReview {
  id: string;
  by: string;
  askedAt: string;
  project: string;
  /** The period its numbers cover. */
  days: number;
  questions: string[];
  findings: LoopFinding[];
  metrics: TestReviewMetrics;
  /** The manager's numbers on the tests as text, sent with the questions. */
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
  answer: TestReviewAnswer | null;
  source?: LoopReviewSource | null;
  cost?: { usd: number | null; seconds: number | null } | null;
  refsDropped?: number;
}

export const TEST_REVIEW_LIMITS = {
  /** On a project. */
  reviewsKept: 20,
  extraLength: 4000,
} as const;

export const TEST_REVIEW_DAYS = [1, 3, 7, 14, 30] as const;

/** GET /api/v1/tests/reviews?project=, as the owner: the project's test reviews, newest first. */
export interface TestReviewsResponse {
  project: string;
  reviews: TestReview[];
}

/** POST /api/v1/tests/review, as the owner. */
export interface TestReviewAskInput {
  project: string;
  questions: TestReviewQuestionId[];
  extra?: string;
  days?: number;
}

/** A review for a PC's heartbeat to start a reviewer for, in the folder of a session of the project. */
export interface TestReviewOrder {
  project: string;
  review: string;
  agentId: string;
}

/** POST /api/v1/tests/review-launch, with a machine key. */
export interface TestReviewLaunchInput {
  project: string;
  review: string;
  machine: string;
  status: 'started' | 'failed';
  reason?: string;
}

/** GET /api/v1/tests/review-job?project=&review=, with a machine key. */
export interface TestReviewJob {
  review: TestReview;
  prompt: string;
  apiKey?: { id: string; name: string } | null;
  /** As LoopReviewJob's. */
  plans?: { id: string; name: string }[];
}

/** POST /api/v1/tests/review-answer, with a machine key: the reviewer's answer, or why there is none. */
export interface TestReviewAnswerInput {
  project: string;
  review: string;
  answer?: TestReviewAnswer;
  failed?: string;
  source?: LoopReviewSource;
  cost?: { usd: number | null; seconds: number | null };
  refsDropped?: number;
}

/** POST /api/v1/tests/review-suggestion, as the owner: ask for it, skip it, or take that back. */
export interface TestReviewSuggestionInput {
  project: string;
  review: string;
  index: number;
  action: 'do' | 'skip' | 'reset';
}

// ---- The numbers ----

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
const minutes = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** A command as one kind of run: the same script with other filters is the same kind. */
export function testCommandKind(command: string): string {
  const c = command.replace(/\s+/g, ' ').trim();
  const head = c.split(/\s(?:-{1,2}\w|\(|\|)/)[0] ?? c;
  return head.length > 80 ? `${head.slice(0, 79)}…` : head;
}

export interface TestNumbers {
  runs: TestRun[];
  failedRuns: number;
  /** Each failed test, how often it failed, and whether it passed in a run of the same kind after. */
  failing: { name: string; failures: number; flaky: boolean; last: string }[];
  /** Each kind of run: how many, how many failed, the middle time. */
  kinds: { kind: string; runs: number; failed: number; medianMs: number | null; lastAt: string; lastOutcome: string }[];
  medianMs: number | null;
  untimed: number;
  waitedMs: number;
  latest: TestRun | null;
  tests: number;
  files: number;
  undescribed: number;
}

/** The project's runs in the period (oldest first) and its catalog, worked into what a review is given. */
export function testNumbers(allRuns: readonly TestRun[], cases: readonly TestCase[], project: string, since: number): TestNumbers {
  const runs = allRuns.filter((r) => fold(r.project) === fold(project) && Date.parse(r.at) >= since).sort((a, b) => a.at.localeCompare(b.at));
  const failing = new Map<string, { name: string; failures: number; flaky: boolean; last: string; kind: string }>();
  for (const r of runs) {
    for (const name of r.failures) {
      const f = failing.get(name) ?? { name, failures: 0, flaky: false, last: r.at, kind: testCommandKind(r.command) };
      f.failures++;
      f.last = r.at;
      failing.set(name, f);
    }
  }
  // On and off: it failed, a later run of its kind passed, and then it failed again.
  for (const f of failing.values()) {
    let failed = false;
    let passedAfter = false;
    for (const r of runs) {
      if (testCommandKind(r.command) !== f.kind) continue;
      if (r.failures.includes(f.name)) {
        if (passedAfter) f.flaky = true;
        failed = true;
      } else if (failed && r.outcome === 'passed') passedAfter = true;
    }
  }
  const kinds = new Map<string, TestRun[]>();
  for (const r of runs) {
    const k = testCommandKind(r.command);
    kinds.set(k, [...(kinds.get(k) ?? []), r]);
  }
  const timed = runs.map((r) => r.durationMs).filter((d): d is number => d !== null);
  const own = cases.filter((c) => fold(c.project) === fold(project));
  return {
    runs,
    failedRuns: runs.filter((r) => r.outcome === 'failed').length,
    failing: [...failing.values()].sort((a, b) => b.failures - a.failures).map(({ kind: _kind, ...f }) => f),
    kinds: [...kinds.entries()]
      .map(([kind, rs]) => ({
        kind,
        runs: rs.length,
        failed: rs.filter((r) => r.outcome === 'failed').length,
        medianMs: median(rs.map((r) => r.durationMs).filter((d): d is number => d !== null)),
        lastAt: rs[rs.length - 1]!.at,
        lastOutcome: rs[rs.length - 1]!.outcome,
      }))
      .sort((a, b) => b.runs - a.runs),
    medianMs: median(timed),
    untimed: runs.length - timed.length,
    waitedMs: runs.reduce((n, r) => n + (r.held?.waitedMs ?? 0), 0),
    latest: runs[runs.length - 1] ?? null,
    tests: own.length,
    files: new Set(own.map((c) => c.file)).size,
    undescribed: own.filter((c) => !c.description).length,
  };
}

export function testReviewMetrics(n: TestNumbers, days: number): TestReviewMetrics {
  return {
    days,
    runs: n.runs.length,
    failedRuns: n.failedRuns,
    tests: n.tests,
    files: n.files,
    undescribed: n.undescribed,
    flaky: n.failing.filter((f) => f.flaky).length,
    medianMs: n.medianMs,
    untimed: n.untimed,
    waitedMs: n.waitedMs,
  };
}

/** What the numbers on a project's tests show, most pressing first, each with the question it raises. */
export function testFindings(n: TestNumbers, days: number): LoopFinding[] {
  const out: LoopFinding[] = [];
  const period = days === 1 ? 'the last 24 hours' : `the last ${days} days`;
  if (!n.runs.length) {
    out.push({
      id: 'no-runs',
      severity: n.tests ? 'high' : 'medium',
      title: 'No test runs reported',
      detail: n.tests ? `The repo holds ${plural(n.tests, 'test')}, but no run of them reached the Tests tab in ${period}.` : `No run reached the Tests tab in ${period}, and no tests are listed.`,
      question: 'Are the tests run at all? If they are, how do they run (a script, in the background, from the editor), and why does no run reach the Tests tab?',
    });
    return out;
  }
  const latest = n.latest!;
  if (latest.outcome === 'failed') {
    out.push({
      id: 'failing-now',
      severity: 'high',
      title: 'The latest run failed',
      detail: `${testCommandKind(latest.command)} failed ${latest.failed ?? 'some'} of its tests${latest.failures.length ? `: ${latest.failures.slice(0, 3).join(', ')}` : ''}.`,
      question: `Why does ${testCommandKind(latest.command)} fail now: the code, the tests or how they are run? What fixes it?`,
    });
  }
  const flaky = n.failing.filter((f) => f.flaky);
  if (flaky.length) {
    out.push({
      id: 'flaky',
      severity: 'medium',
      title: `${plural(flaky.length, 'test')} failing on and off`,
      detail: `${flaky.slice(0, 4).map((f) => `${f.name} (${plural(f.failures, 'failure')})`).join(', ')} failed in some runs and passed in others.`,
      question: 'Why do these tests fail only some of the time (timing, order, a shared state, the PC being busy), and how should they be made steady?',
    });
  }
  const repeat = n.failing.filter((f) => !f.flaky && f.failures >= 3);
  if (repeat.length) {
    out.push({
      id: 'repeat-failures',
      severity: 'medium',
      title: `${plural(repeat.length, 'test')} failing again and again`,
      detail: `${repeat.slice(0, 4).map((f) => `${f.name} (${f.failures} times)`).join(', ')}.`,
      question: 'Are these tests still right, or is something broken that nobody fixed? Should they be fixed, changed or dropped?',
    });
  }
  const failShare = n.failedRuns / n.runs.length;
  if (failShare >= 0.3 && n.runs.length >= 5) {
    out.push({
      id: 'fail-share',
      severity: 'medium',
      title: `${Math.round(failShare * 100)}% of runs failed`,
      detail: `${n.failedRuns} of ${n.runs.length} runs in ${period} failed.`,
      question: 'Why do so many runs fail: work in progress tested too early, broken tests, or the way they are run?',
    });
  }
  const slow = n.kinds.filter((k) => (k.medianMs ?? 0) >= 10 * 60_000);
  if (slow.length) {
    out.push({
      id: 'slow',
      severity: 'low',
      title: 'Slow runs',
      detail: slow.slice(0, 3).map((k) => `${k.kind} takes ${minutes(k.medianMs!)} (middle of ${plural(k.runs, 'run')})`).join('; ') + '.',
      question: 'What makes these runs slow, and what would make them faster without testing less?',
    });
  }
  if (n.waitedMs >= 10 * 60_000) {
    out.push({
      id: 'lock-waits',
      severity: 'medium',
      title: `Runs waited ${minutes(n.waitedMs)} for locks`,
      detail: `Test runs waited ${minutes(n.waitedMs)} in all for the lock they ran under before they could start.`,
      question: 'Do the tests need that lock for all of their run? Could they run off it (from a build snapshot) or at another time?',
    });
  }
  if (n.untimed / n.runs.length >= 0.3) {
    out.push({
      id: 'untimed',
      severity: 'low',
      title: `${plural(n.untimed, 'run')} with no time`,
      detail: `${n.untimed} of ${n.runs.length} runs came in without how long they took.`,
      question: 'How are these runs reported (agentctl tests add?), and how can they send their time (--duration, or from inside the queue job)?',
    });
  }
  if (!n.tests) {
    out.push({
      id: 'no-catalog',
      severity: 'low',
      title: 'No tests listed',
      detail: 'Runs come in, but the Tests view lists none of the tests: agentctl did not recognize the test files.',
      question: 'Where do the tests live and how are they written, so they can be listed?',
    });
  } else if (n.undescribed / n.tests >= 0.5) {
    out.push({
      id: 'undescribed',
      severity: 'low',
      title: `${plural(n.undescribed, 'test')} without a description`,
      detail: `${n.undescribed} of ${n.tests} tests have no description of what they check.`,
      question: 'Are the tests named well enough to tell what they check? Which matter most and should be described first?',
    });
  }
  return out;
}

/** The manager's numbers on a project's tests, for its reviewer: kept short. */
export function testReviewFacts(project: string, n: TestNumbers, cases: readonly TestCase[], days: number): string {
  const period = days === 1 ? 'the last 24 hours' : `the last ${days} days`;
  const lines: string[] = [];
  lines.push(
    `${project}, ${period}: ${plural(n.runs.length, 'test run')}, ${n.failedRuns} failed. ` +
      `${n.medianMs !== null ? `A run takes ${minutes(n.medianMs)} (the middle one)` : 'No run gave its time'}${n.untimed ? `; ${n.untimed} gave no time` : ''}.` +
      `${n.waitedMs ? ` Runs waited ${minutes(n.waitedMs)} for locks.` : ''}`,
  );
  if (n.kinds.length) {
    lines.push('', 'Kinds of run (the command, without its filters):');
    for (const k of n.kinds.slice(0, 12))
      lines.push(`- ${k.kind}: ${plural(k.runs, 'run')}, ${k.failed} failed${k.medianMs !== null ? `, ${minutes(k.medianMs)} each` : ''}; the last ${k.lastOutcome} ${k.lastAt.slice(0, 16).replace('T', ' ')}`);
  }
  if (n.failing.length) {
    lines.push('', 'Tests that failed (times; on and off when it also passed later):');
    for (const f of n.failing.slice(0, 20)) lines.push(`- ${f.name}: ${f.failures}${f.flaky ? ', on and off' : ''}`);
  }
  const runners = [...new Set(n.runs.map((r) => r.runner ?? 'their own script'))];
  if (runners.length) lines.push('', `Run by: ${runners.join(', ')}. Sent by: ${[...new Set(n.runs.map((r) => (r.agentId.startsWith('script/') ? 'a script' : (r.loop ?? r.agentName))))].slice(0, 8).join(', ')}.`);
  const own = cases.filter((c) => fold(c.project) === fold(project));
  if (own.length) {
    const byFile = new Map<string, number>();
    for (const c of own) byFile.set(c.file, (byFile.get(c.file) ?? 0) + 1);
    lines.push('', `The catalog lists ${plural(own.length, 'test')} in ${plural(byFile.size, 'file')} (${n.undescribed} without a description). The files with the most:`);
    for (const [file, count] of [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) lines.push(`- ${file}: ${count}`);
  } else lines.push('', 'The catalog lists no tests for this project.');
  return lines.join('\n');
}

// The Tests tab: the test runs agents make. agentctl picks them out of a session's transcript (the
// command that ran a test runner and the summary it printed) and sends them with the report that
// ends the request; `agentctl tests add` reports one a script ran.

import { LOOP_JOB_MAX_SECONDS } from './contract';
import type { LockJob } from './locks';

export const TEST_OUTCOMES = ['passed', 'failed'] as const;
export type TestOutcome = (typeof TEST_OUTCOMES)[number];

export const TEST_RUN_LIMITS = {
  /** Runs one report carries. */
  perReport: 40,
  commandLength: 300,
  runnerLength: 40,
  /** Names of failed tests kept per run. */
  failures: 20,
  failureLength: 200,
  /** The end of a failed run's output. */
  excerptLength: 1500,
  idLength: 120,
} as const;

/** One run of a test command, as agentctl sends it. */
export interface TestRunInput {
  /** Unique per run: the tool call's id, so a run read twice is kept once. */
  id: string;
  /** The command, cut short. */
  command: string;
  /** The test runner it looks like (vitest, pytest, cargo, ...), when one was recognized. */
  runner: string | null;
  outcome: TestOutcome;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  /** How long the runner said it took. */
  durationMs: number | null;
  /** The failed tests' names, as the runner printed them. */
  failures: string[];
  /** The end of the output of a failed run. */
  excerpt: string | null;
  /** When it finished, ISO 8601. */
  at: string;
  /** The queue job it ran in (`loop job queue` printed it; AGENT_MANAGER_JOB), when known. */
  jobId?: string | null;
  /** The lock it held, when the script named one and no job is known (AGENT_MANAGER_LOCK). */
  lock?: string | null;
}

/** The lock a run held: the queue job it ran in. */
export interface TestRunLock {
  /** The job's id. */
  job: string;
  /** The job's kind ("Tests") and the lock it waited for, where the queue named one. */
  name: string;
  lock: string | null;
  /** The loop that queued it. */
  loop: string;
  /** How long it waited for the lock before it ran; null when it was queued already running. */
  waitedMs: number | null;
}

/** A stored run: the input, plus who ran it and where. */
export interface TestRun extends TestRunInput {
  agentId: string;
  /** The agent's name when it ran, and the session it belongs to (a sub-agent's parent). */
  agentName: string;
  sessionId: string;
  machine: string;
  project: string | null;
  branch: string | null;
  /** The story the agent was on. */
  story: string | null;
  /** The loop's title, when a loop's run ran it. */
  loop: string | null;
  /** The lock it held while it ran, when it ran in a queue job (or the script named a lock). */
  held?: TestRunLock | null;
  receivedAt: string;
}

/** A job counts as still holding its lock this long after a run that reported before the job said done. */
const JOB_SLACK_MS = 2 * 60_000;

/**
 * The queue job a run ran in: the one it names, else a job on its PC (and project) that held its
 * lock when the run ended, preferring its loop's, then a test job, then the latest to start.
 */
export function jobForRun(jobs: LockJob[], run: { at: string; jobId?: string | null; machine: string; project: string | null; loop: string | null }): LockJob | null {
  if (run.jobId) {
    const named = jobs.find((j) => j.id === run.jobId);
    if (named) return named;
  }
  const at = Date.parse(run.at);
  const held = jobs.filter((j) => {
    if (j.machine !== run.machine || !j.startedAt) return false;
    if (run.project && j.project && j.project !== run.project) return false;
    const start = Date.parse(j.startedAt);
    const end = j.endedAt ? Date.parse(j.endedAt) : start + LOOP_JOB_MAX_SECONDS * 1000;
    return start <= at && at <= end + JOB_SLACK_MS;
  });
  if (!held.length) return null;
  const score = (j: LockJob) => (run.loop && j.loop === run.loop ? 4 : 0) + (/test|scenario|spec/i.test(`${j.name} ${j.reason ?? ''}`) ? 2 : 0);
  return held.sort((a, b) => score(b) - score(a) || Date.parse(b.startedAt!) - Date.parse(a.startedAt!))[0]!;
}

/** The lock a run held, from its job; and its time, from the job's, when the run gave none. */
export function withHeldLock<T extends TestRun>(run: T, job: LockJob | null): T {
  if (!job) return run.lock ? { ...run, held: { job: '', name: 'Tests', lock: run.lock, loop: run.loop ?? '', waitedMs: null } } : run;
  const started = Date.parse(job.startedAt!);
  const waited = started - Date.parse(job.queuedAt);
  const ran = (job.endedAt ? Math.min(Date.parse(job.endedAt), Date.parse(run.at)) : Date.parse(run.at)) - started;
  return {
    ...run,
    durationMs: run.durationMs ?? (ran > 0 ? ran : null),
    held: { job: job.id, name: job.name, lock: job.lock ?? run.lock ?? null, loop: job.loop, waitedMs: waited > 1000 ? waited : null },
  };
}

export interface TestRunsResponse {
  now: string;
  runs: TestRun[];
}

/** How long runs are kept. */
export const TEST_RUN_RETENTION_DAYS = 60;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function cut(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t) return null;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function count(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 10_000_000 ? v : null;
}

/**
 * The runs in a report, cleaned: a run with no id or command, or a bad outcome, is dropped (with a
 * warning) rather than failing the report it came with.
 */
export function readTestRuns(raw: unknown, warnings: string[], fallbackAt: string): TestRunInput[] {
  if (!Array.isArray(raw)) {
    warnings.push('tests must be an array of test runs; it was ignored');
    return [];
  }
  const runs: TestRunInput[] = [];
  for (const [i, entry] of raw.slice(0, TEST_RUN_LIMITS.perReport).entries()) {
    if (!isObject(entry)) {
      warnings.push(`tests[${i}] must be a JSON object; it was ignored`);
      continue;
    }
    const id = cut(entry.id, TEST_RUN_LIMITS.idLength);
    const command = cut(entry.command, TEST_RUN_LIMITS.commandLength);
    const outcome = (TEST_OUTCOMES as readonly unknown[]).includes(entry.outcome) ? (entry.outcome as TestOutcome) : null;
    if (!id || !command || !outcome) {
      warnings.push(`tests[${i}] needs an id, a command and an outcome (passed or failed); it was ignored`);
      continue;
    }
    const at = typeof entry.at === 'string' && !Number.isNaN(Date.parse(entry.at)) ? new Date(entry.at).toISOString() : fallbackAt;
    runs.push({
      id,
      command,
      runner: cut(entry.runner, TEST_RUN_LIMITS.runnerLength),
      outcome,
      passed: count(entry.passed),
      failed: count(entry.failed),
      skipped: count(entry.skipped),
      durationMs: count(entry.durationMs),
      failures: Array.isArray(entry.failures)
        ? entry.failures
            .map((f) => cut(f, TEST_RUN_LIMITS.failureLength))
            .filter((f): f is string => f !== null)
            .slice(0, TEST_RUN_LIMITS.failures)
        : [],
      excerpt: cut(entry.excerpt, TEST_RUN_LIMITS.excerptLength),
      at,
      jobId: cut(entry.jobId, 80),
      lock: cut(entry.lock, 60),
    });
  }
  if (raw.length > TEST_RUN_LIMITS.perReport) warnings.push(`Only the first ${TEST_RUN_LIMITS.perReport} test runs were kept`);
  return runs;
}

// ---- Logs: each run's output, kept apart from the run (too big for the report that carries it) ----

/** The end of a run's output that is kept. */
export const TEST_LOG_BYTES = 48 * 1024;

export interface TestLogResponse {
  id: string;
  log: string;
}

// ---- The catalog: each test in a project, with its source and a short description ----

export const TEST_CASE_LIMITS = {
  /** Source kept per test. */
  sourceLength: 6000,
  nameLength: 300,
  fileLength: 300,
  descriptionLength: 600,
  /** Files per POST /tests/catalog. */
  filesPerCall: 40,
  /** Tests per file. */
  testsPerFile: 400,
  /** Files a project's catalog keeps. */
  files: 3000,
  /** Tests one POST /tests/describe describes. */
  describeBatch: 30,
} as const;

/** One test, as a scan of the repo found it. */
export interface TestCaseInput {
  /** The test's name, its suites first: "reports > keeps runs". */
  name: string;
  /** Where it starts, 1-based. */
  line: number;
  /** Its code: the test's own block, cut short. */
  source: string;
}

export interface TestFileInput {
  /** The path from the repo's root, with forward slashes. */
  file: string;
  /** The language or framework: ts, py, go, rust, cs, java, gd. */
  language: string;
  tests: TestCaseInput[];
}

/** POST /api/v1/tests/catalog: the files of a scan, a batch at a time. */
export interface TestCatalogInput {
  project: string;
  files: TestFileInput[];
  /** With the scan's last batch: every test file the repo has now; the others are dropped. */
  allFiles?: string[];
}

export interface TestCase {
  /** Stable per project, file and name. */
  id: string;
  project: string;
  file: string;
  language: string;
  name: string;
  line: number;
  /** Left out of lists: GET /tests/case gives it. */
  source?: string;
  /** A short description of what it checks, and who wrote it ("Claude", or the agent's name). */
  description: string | null;
  describedBy: string | null;
  describedAt: string | null;
  /** The source changed since the description was written. */
  descriptionStale?: boolean;
  /** A hash of the source, to tell when it changed. */
  sourceHash: string;
  updatedAt: string;
}

export interface TestCasesResponse {
  now: string;
  cases: TestCase[];
  /** Whether descriptions can be written on the site (a Claude API key is set on the Chat tab). */
  canDescribe: boolean;
}

export interface TestCaseResponse {
  case: TestCase;
}

export interface TestDescribeResponse {
  described: TestCase[];
  failed: string | null;
}

/** A test's id: the same for the same project, file and name. */
export function testCaseId(project: string, file: string, name: string): string {
  // FNV-1a, two ways, as hex: short, stable and the same in every runtime.
  const text = `${project.toLowerCase()}\u0000${file}\u0000${name}`;
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
  }
  return `tc-${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

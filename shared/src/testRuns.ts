// The Tests tab: the test runs agents make. agentctl picks them out of a session's transcript (the
// command that ran a test runner and the summary it printed) and sends them with the report that
// ends the request; `agentctl tests add` reports one a script ran.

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
  receivedAt: string;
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
    });
  }
  if (raw.length > TEST_RUN_LIMITS.perReport) warnings.push(`Only the first ${TEST_RUN_LIMITS.perReport} test runs were kept`);
  return runs;
}

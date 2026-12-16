// The run history of one test file on the Tests tab: which of a project's runs ran it, and whether
// it passed in each. Runs don't list the files they ran, so this goes by the command and the
// failures the runner printed.

import type { TestCase, TestRun } from '@agent-manager-delux/shared';

export type FileOutcome = 'passed' | 'failed' | 'unclear';

/** The languages each runner runs; a runner not listed may run any. */
const RUNNER_LANGUAGES: Record<string, string[]> = {
  vitest: ['ts'],
  jest: ['ts'],
  playwright: ['ts'],
  mocha: ['ts'],
  bun: ['ts'],
  deno: ['ts'],
  pytest: ['py'],
  unittest: ['py'],
  cargo: ['rust'],
  go: ['go'],
  dotnet: ['cs'],
  gradle: ['java'],
  maven: ['java'],
  gut: ['gd'],
  rspec: [],
  phpunit: [],
};

const baseName = (file: string) => file.split('/').pop()!;
/** The name without its extensions: "auth.test.ts" → "auth". */
const stem = (file: string) => baseName(file).split('.')[0]!;

function mentions(text: string, file: string): boolean {
  const t = text.toLowerCase();
  if (t.includes(baseName(file).toLowerCase())) return true;
  const s = stem(file).toLowerCase();
  return s.length >= 4 && new RegExp(`(?:^|[^a-z0-9_])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9_])`).test(t);
}

/** Whether a failure the runner printed is in this file: by its name, or one of its tests'. */
function failureInFile(failure: string, file: string, tests: TestCase[]): boolean {
  if (mentions(failure, file)) return true;
  return tests.some((t) => {
    const last = t.name.split(' > ').pop()!;
    return last.length >= 6 && failure.includes(last);
  });
}

/**
 * How the file did in a run, or null when the run didn't run it: a run of another language's
 * runner, or one whose command names other test files and not this one.
 */
export function fileOutcome(run: TestRun, file: string, language: string, tests: TestCase[], otherFiles: string[]): FileOutcome | null {
  if (run.failures.some((f) => failureInFile(f, file, tests))) return 'failed';
  const langs = run.runner ? RUNNER_LANGUAGES[run.runner] : undefined;
  if (langs && !langs.includes(language)) return null;
  if (!mentions(run.command, file) && otherFiles.some((o) => mentions(run.command, o))) return null;
  if (run.outcome === 'passed') return 'passed';
  // It failed elsewhere: this file's tests passed, unless the runner named no failures at all.
  return run.failures.length ? 'passed' : 'unclear';
}

export interface HistoryBar {
  when: string;
  Passed: number;
  Failed: number;
  'Failed, tests not named': number;
}

export interface FileHistory {
  bars: HistoryBar[];
  runs: { run: TestRun; outcome: FileOutcome }[];
}

/** The file's runs (newest first) and their outcomes, counted per day (per hour over one day). */
export function fileHistory(
  runs: TestRun[],
  project: string,
  file: string,
  language: string,
  tests: TestCase[],
  otherFiles: string[],
  days: number,
  now = Date.now(),
): FileHistory {
  const mine: FileHistory['runs'] = [];
  for (const run of runs) {
    if (run.project !== project) continue;
    const outcome = fileOutcome(run, file, language, tests, otherFiles);
    if (outcome) mine.push({ run, outcome });
  }
  const hourly = days <= 1;
  const step = hourly ? 3_600_000 : 86_400_000;
  const count = hourly ? 24 : days;
  const end = hourly ? Math.floor(now / step) * step : new Date(new Date(now).toDateString()).getTime();
  const bars: HistoryBar[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const at = new Date(end - i * step);
    bars.push({
      when: hourly ? at.toLocaleTimeString(undefined, { hour: 'numeric' }) : at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      Passed: 0,
      Failed: 0,
      'Failed, tests not named': 0,
    });
  }
  for (const { run, outcome } of mine) {
    const t = Date.parse(run.at);
    const start = hourly ? Math.floor(t / step) * step : new Date(new Date(t).toDateString()).getTime();
    const i = count - 1 - Math.round((end - start) / step);
    const bar = bars[i];
    if (!bar) continue;
    if (outcome === 'passed') bar.Passed++;
    else if (outcome === 'failed') bar.Failed++;
    else bar['Failed, tests not named']++;
  }
  return { bars, runs: mine };
}

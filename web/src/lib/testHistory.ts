// The run history of the test files on the Tests tab: which of a project's runs ran each file, and
// whether it passed in each. Runs don't list the files they ran, so this goes by the command and the
// failures the runner printed.

import type { TestCase, TestRun } from '@agent-manager-delux/shared';
import { BUCKET_TEXT, bucketFor, bucketKey, bucketStart, nextBucket, periodLabel, periodStart } from './taskMetrics';

export type FileOutcome = 'passed' | 'failed' | 'unclear';
export interface FileRun {
  run: TestRun;
  outcome: FileOutcome;
}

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

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Tells whether a text names a file: by its name ("auth.test.ts"), or its stem ("auth") as a word. */
function matcher(file: string): (text: string) => boolean {
  const base = file.split('/').pop()!.toLowerCase();
  const stem = base.split('.')[0]!;
  const word = stem.length >= 4 ? new RegExp(`(?:^|[^a-z0-9_])${escape(stem)}(?:$|[^a-z0-9_])`) : null;
  return (text) => {
    const t = text.toLowerCase();
    return t.includes(base) || (word !== null && word.test(t));
  };
}

interface FileInfo {
  file: string;
  language: string;
  names: (text: string) => boolean;
  /** Its tests' own names, long enough not to match by chance. */
  testNames: string[];
}

function fileInfos(tests: TestCase[]): FileInfo[] {
  const by = new Map<string, TestCase[]>();
  for (const t of tests) by.set(t.file, [...(by.get(t.file) ?? []), t]);
  return [...by.entries()].map(([file, ts]) => ({
    file,
    language: ts[0]!.language,
    names: matcher(file),
    testNames: ts.map((t) => t.name.split(' > ').pop()!).filter((n) => n.length >= 6),
  }));
}

/** Whether a command names the file, or one of its tests (a script's `-Filter Hud.NoTextOverlaps`). */
const runsFile = (command: string, f: FileInfo) => f.names(command) || f.testNames.some((n) => command.includes(n));

/**
 * How a file did in a run, or null when the run didn't run it: a run of another language's runner,
 * or one whose command names other test files and not this one. `namedFiles` is how many of the
 * project's test files the command names.
 */
function outcomeIn(run: TestRun, f: FileInfo, namedFiles: number): FileOutcome | null {
  if (run.failures.some((x) => f.names(x) || f.testNames.some((n) => x.includes(n)))) return 'failed';
  const langs = run.runner ? RUNNER_LANGUAGES[run.runner] : undefined;
  if (langs && !langs.includes(f.language)) return null;
  if (!runsFile(run.command, f) && namedFiles > 0) return null;
  if (run.outcome === 'passed') return 'passed';
  // It failed elsewhere: this file's tests passed, unless the runner named no failures at all.
  return run.failures.length ? 'passed' : 'unclear';
}

/** Each of a project's test files' runs (newest first, as `runs` come), keyed by file. */
export function runsByFile(runs: TestRun[], project: string, tests: TestCase[]): Map<string, FileRun[]> {
  const files = fileInfos(tests.filter((t) => t.project === project));
  const out = new Map<string, FileRun[]>(files.map((f) => [f.file, []]));
  for (const run of runs) {
    if (run.project !== project) continue;
    const named = files.filter((f) => runsFile(run.command, f)).length;
    for (const f of files) {
      const outcome = outcomeIn(run, f, named);
      if (outcome) out.get(f.file)!.push({ run, outcome });
    }
  }
  return out;
}

/** One file's runs: one run of `runs`, for tests. */
export function fileOutcome(run: TestRun, file: string, language: string, tests: TestCase[], otherFiles: string[]): FileOutcome | null {
  const f = fileInfos(tests.length ? tests.map((t) => ({ ...t, file, language })) : [{ file, language, name: '' } as TestCase])[0]!;
  const named = [file, ...otherFiles].filter((o) => matcher(o)(run.command)).length;
  return outcomeIn(run, f, named);
}

export interface FileStats {
  runs: number;
  passed: number;
  failed: number;
  unclear: number;
  /** Runs whose time is known, their total and mean. */
  timed: number;
  totalMs: number;
  avgMs: number | null;
  last: FileRun | null;
}

export function fileStats(runs: FileRun[]): FileStats {
  const timed = runs.filter((r) => r.run.durationMs !== null);
  const totalMs = timed.reduce((sum, r) => sum + r.run.durationMs!, 0);
  return {
    runs: runs.length,
    passed: runs.filter((r) => r.outcome === 'passed').length,
    failed: runs.filter((r) => r.outcome === 'failed').length,
    unclear: runs.filter((r) => r.outcome === 'unclear').length,
    timed: timed.length,
    totalMs,
    avgMs: timed.length ? totalMs / timed.length : null,
    last: runs[0] ?? null,
  };
}

export interface HistoryBar {
  when: string;
  Passed: number;
  Failed: number;
  'Failed, tests not named': number;
}

/** A file's runs counted per part of the period, as the Tasks tab splits it (5 minutes to a week). */
export function historyBars(runs: FileRun[], days: number, now = Date.now()): { bars: HistoryBar[]; per: string } {
  const bucket = bucketFor(days);
  const bars: HistoryBar[] = [];
  const index = new Map<string, HistoryBar>();
  for (let ms = bucketStart(periodStart(days, now), bucket); ms <= now; ms = nextBucket(ms, bucket)) {
    const key = bucketKey(ms, bucket);
    const bar = { when: periodLabel(key, bucket), Passed: 0, Failed: 0, 'Failed, tests not named': 0 };
    bars.push(bar);
    index.set(key, bar);
  }
  for (const { run, outcome } of runs) {
    const bar = index.get(bucketKey(bucketStart(Date.parse(run.at), bucket), bucket));
    if (!bar) continue;
    if (outcome === 'passed') bar.Passed++;
    else if (outcome === 'failed') bar.Failed++;
    else bar['Failed, tests not named']++;
  }
  return { bars, per: BUCKET_TEXT[bucket] };
}

/** A length of time in a few words: "850 ms", "42 s", "3 min 5 s", "2 h 10 min". */
export function shortDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${s % 60 ? ` ${s % 60} s` : ''}`;
  const h = Math.floor(m / 60);
  return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

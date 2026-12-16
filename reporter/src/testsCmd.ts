// agentctl tests: the Tests tab from a session's or a script's side. Runs an agent makes in its own
// shell are picked up by themselves (testRuns.ts); `tests add` reports one they can't see, such as
// a run a game build or a scheduled script made.

import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  TEST_CASE_LIMITS,
  TEST_LOG_BYTES,
  TEST_RUN_LIMITS,
  type TestCasesResponse,
  type TestFileInput,
  type TestRunInput,
  type TestRunsResponse,
} from '@agent-manager-delux/shared';
import { UsageError, type ParsedArgs } from './args';
import type { Config } from './config';
import { projectName } from './git';
import { paths } from './paths';
import { get, post, SendError } from './send';
import { scanRepo } from './testCatalog';
import { readSummary, REPORTED_LINE, testRunner } from './testRuns';

export const TESTS_USAGE =
  'Usage: agentctl tests [list] [--game <name>] [--days <n>] [--json] | ' +
  'tests add "<command>" [--output <file>] [--passed <n>] [--failed <n>] [--skipped <n>] [--duration <seconds> | --started <time>] [--job <id>] [--lock <name>] [--game <name>] | ' +
  'tests catalog [--game <name>] [--undescribed] [--json] | tests describe <test id> "<what it checks>" | ' +
  'tests scan [--repo <folder>] [--game <name>] [--force]';

/** Keeps test runs' output on this PC until `tests sync` sends it. */
export function spoolTestLogs(logs: { id: string; log: string }[]): void {
  try {
    mkdirSync(paths.testLogs(), { recursive: true });
    for (const { id, log } of logs) writeFileSync(join(paths.testLogs(), `${createHash('sha1').update(id).digest('hex')}.json`), JSON.stringify({ id, log }));
  } catch {
    // The run is still on the Tests tab; only its output is lost.
  }
}

/** Sends the waiting logs; each file goes once it's sent, or turned away. */
async function sendTestLogs(config: Config): Promise<number> {
  let files: string[] = [];
  try {
    files = readdirSync(paths.testLogs()).filter((f) => f.endsWith('.json'));
  } catch {
    return 0;
  }
  let sent = 0;
  for (const name of files) {
    const file = join(paths.testLogs(), name);
    try {
      const { id, log } = JSON.parse(readFileSync(file, 'utf8')) as { id: string; log: string };
      await post(config, '/tests/log', { id, log: log.slice(-TEST_LOG_BYTES) }, 20_000);
      sent++;
    } catch (e) {
      // Unreachable: try again next time. A refusal or a bad file: drop it.
      if (!(e instanceof SyntaxError) && !(e instanceof SendError && e.status !== undefined)) continue;
    }
    rmSync(file, { force: true });
  }
  return sent;
}

interface CatalogState {
  project: string;
  /** Each file's hash as last sent. */
  files: Record<string, string>;
}

/**
 * Sends the repo's tests to the catalog: the files that changed since the last scan from this PC,
 * and with the last batch the list of them all, so removed ones are dropped.
 */
export async function scanAndSend(config: Config, repo: string, project: string, force = false): Promise<{ files: number; tests: number; sent: number }> {
  const found = scanRepo(repo);
  const stateFile = join(paths.testCatalogs(), `${createHash('sha1').update(resolve(repo).toLowerCase()).digest('hex')}.json`);
  let before: CatalogState = { project, files: {} };
  try {
    before = JSON.parse(readFileSync(stateFile, 'utf8')) as CatalogState;
  } catch {
    // First scan here.
  }
  if (before.project !== project) before = { project, files: {} };
  const hashOf = (f: TestFileInput) => createHash('sha1').update(JSON.stringify(f)).digest('hex');
  const now: Record<string, string> = Object.fromEntries(found.map((f) => [f.file, hashOf(f)]));
  const changed = found.filter((f) => force || before.files[f.file] !== now[f.file]);
  const removed = Object.keys(before.files).some((f) => !(f in now));
  const tests = found.reduce((n, f) => n + f.tests.length, 0);
  if (!changed.length && !removed) return { files: found.length, tests, sent: 0 };
  const batches: TestFileInput[][] = [];
  for (let i = 0; i < changed.length; i += TEST_CASE_LIMITS.filesPerCall) batches.push(changed.slice(i, i + TEST_CASE_LIMITS.filesPerCall));
  if (!batches.length) batches.push([]);
  for (const [i, files] of batches.entries()) {
    const last = i === batches.length - 1;
    await post(config, '/tests/catalog', { project, files, ...(last ? { allFiles: found.map((f) => f.file) } : {}) }, 60_000);
  }
  mkdirSync(paths.testCatalogs(), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ project, files: now } satisfies CatalogState));
  return { files: found.length, tests, sent: changed.length };
}

interface Caller {
  agentId?: string;
  agentName?: string;
  project?: string | null;
  story?: string | null;
  branch?: string | null;
}

function int(flags: ParsedArgs['flags'], name: string): number | null {
  const v = flags[name];
  if (v === undefined) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new UsageError(`--${name} must be a whole number`);
  return n;
}

export async function testsCommand(args: ParsedArgs, config: () => Config, caller: () => Caller): Promise<void> {
  const { positional, flags } = args;
  const [verb = 'list', ...rest] = positional;

  if (verb === 'list') {
    const days = int(flags, 'days') ?? 7;
    const fold = (s: string | null) => (s ?? '').toLowerCase();
    const runs = (await get<TestRunsResponse>(config(), `/tests?days=${days}`)).runs.filter(
      (r) => !flags.game || fold(r.project) === fold(flags.game),
    );
    if ('json' in flags) {
      console.log(JSON.stringify(runs, null, 2));
      return;
    }
    if (!runs.length) console.log(`No test runs in the last ${days} days.`);
    for (const r of runs) {
      const counts = [r.passed !== null ? `${r.passed} passed` : '', r.failed ? `${r.failed} failed` : ''].filter(Boolean).join(', ');
      console.log(`${r.at.slice(0, 16).replace('T', ' ')}  ${r.outcome.toUpperCase().padEnd(6)}  ${r.project ?? '-'}  ${counts}  ${r.command}`);
    }
    return;
  }

  if (verb === 'add') {
    const command = rest.join(' ').trim();
    if (!command) throw new UsageError(`Name the command that ran the tests. ${TESTS_USAGE}`);
    let output = '';
    // A log written over the run: from when it was made to when it was last written.
    let logSpan: number | null = null;
    if (flags.output) {
      try {
        output = readFileSync(flags.output, 'utf8');
        const st = statSync(flags.output);
        const span = st.mtimeMs - (st.birthtimeMs || st.ctimeMs);
        if (span >= 1000 && span <= 6 * 3600_000) logSpan = Math.round(span);
      } catch {
        throw new UsageError(`Could not read ${flags.output}`);
      }
    }
    const summary = output ? readSummary(output) : null;
    let durationMs: number | null = null;
    if (flags.duration !== undefined) {
      const s = Number(flags.duration);
      if (!Number.isFinite(s) || s < 0) throw new UsageError('--duration is in seconds, such as 95 or 1.5');
      durationMs = Math.round(s * 1000);
    } else if (flags.started !== undefined) {
      const t = /^\d+$/.test(flags.started) ? Number(flags.started) * (flags.started.length > 11 ? 1 : 1000) : Date.parse(flags.started);
      if (!Number.isFinite(t) || t > Date.now()) throw new UsageError('--started is when the run began: a time such as 2026-12-15T10:04:00Z, or seconds since 1970');
      durationMs = Date.now() - t;
    }
    const passed = int(flags, 'passed') ?? summary?.passed ?? null;
    const failed = int(flags, 'failed') ?? summary?.failed ?? null;
    if (passed === null && failed === null) throw new UsageError('Give --passed and --failed, or --output with the runner\'s output');
    const outcome = (failed ?? 0) > 0 ? 'failed' : 'passed';
    const tail = output.trimEnd();
    const run: TestRunInput = {
      id: randomUUID(),
      command,
      runner: testRunner(command),
      outcome,
      passed,
      failed,
      skipped: int(flags, 'skipped') ?? summary?.skipped ?? null,
      durationMs: durationMs ?? summary?.durationMs ?? logSpan,
      jobId: (flags.job ?? process.env.AGENT_MANAGER_JOB ?? '').trim() || null,
      lock: (flags.lock ?? process.env.AGENT_MANAGER_LOCK ?? '').trim() || null,
      failures: outcome === 'failed' ? (summary?.failures ?? []) : [],
      excerpt: outcome === 'failed' && tail ? tail.slice(-TEST_RUN_LIMITS.excerptLength) : null,
      at: new Date().toISOString(),
    };
    let who: Caller = {};
    try {
      who = caller();
    } catch {
      // Not from a session: a script's run, under this PC's name.
    }
    const project = flags.game ?? who.project ?? null;
    if (output) await post(config(), '/tests/log', { id: run.id, log: output.slice(-TEST_LOG_BYTES) }, 20_000).catch(() => {});
    await post(config(), '/tests', {
      machine: config().machine,
      ...(who.agentId ? { agentId: who.agentId, agentName: who.agentName } : {}),
      project,
      story: who.story ?? null,
      branch: who.branch ?? null,
      tests: [run],
    });
    console.log(`Reported: ${outcome}${passed !== null ? `, ${passed} passed` : ''}${failed ? `, ${failed} failed` : ''}. ${REPORTED_LINE}`);
    return;
  }

  if (verb === 'sync' || verb === 'scan') {
    const repo = resolve(flags.repo ?? process.cwd());
    let who: Caller = {};
    try {
      who = caller();
    } catch {
      // Not from a session: the folder names the project.
    }
    const project = flags.game ?? who.project ?? projectName(repo);
    const logs = verb === 'sync' ? await sendTestLogs(config()) : 0;
    const r = await scanAndSend(config(), repo, project, 'force' in flags);
    if (!('quiet' in flags)) {
      console.log(`${project}: ${r.tests} tests in ${r.files} files; ${r.sent ? `sent ${r.sent} changed files` : 'nothing changed'}${logs ? `; ${logs} run logs sent` : ''}. They're on the Tests tab.`);
    }
    return;
  }

  if (verb === 'catalog') {
    let project = flags.game ?? null;
    if (!project) {
      try {
        project = caller().project ?? null;
      } catch {
        project = null;
      }
    }
    const res = await get<TestCasesResponse>(config(), `/tests/cases${project ? `?project=${encodeURIComponent(project)}` : ''}`);
    const cases = res.cases.filter((c) => !('undescribed' in flags) || !c.description || c.descriptionStale);
    if ('json' in flags) {
      console.log(JSON.stringify(cases, null, 2));
      return;
    }
    if (!cases.length) console.log('undescribed' in flags ? 'Every test has a description.' : 'No tests in the catalog yet: run agentctl tests scan in the repo.');
    for (const c of cases) console.log(`${c.id}  ${c.file}:${c.line}  ${c.name}${c.description ? `\n    ${c.descriptionStale ? '(stale) ' : ''}${c.description}` : ''}`);
    return;
  }

  if (verb === 'describe') {
    const [id, ...words] = rest;
    const description = words.join(' ').trim();
    if (!id || !description) throw new UsageError('Usage: agentctl tests describe <test id> "<what it checks, in a sentence or two>" (ids: agentctl tests catalog --undescribed)');
    let by: string | undefined;
    try {
      by = caller().agentName;
    } catch {
      by = undefined;
    }
    const r = await post<{ described: number }>(config(), '/tests/descriptions', { descriptions: [{ id, description }], ...(by ? { by } : {}) });
    console.log(r.described ? 'Described. It shows on the Tests tab.' : `No test with id ${id} in the catalog.`);
    return;
  }

  throw new UsageError(TESTS_USAGE);
}

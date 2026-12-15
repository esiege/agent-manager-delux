// agentctl tests: the Tests tab from a session's or a script's side. Runs an agent makes in its own
// shell are picked up by themselves (testRuns.ts); `tests add` reports one they can't see, such as
// a run a game build or a scheduled script made.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TEST_RUN_LIMITS, type TestRunInput, type TestRunsResponse } from '@agent-manager-delux/shared';
import { UsageError, type ParsedArgs } from './args';
import type { Config } from './config';
import { get, post } from './send';
import { readSummary, testRunner } from './testRuns';

export const TESTS_USAGE =
  'Usage: agentctl tests [list] [--game <name>] [--days <n>] [--json] | ' +
  'tests add "<command>" [--output <file>] [--passed <n>] [--failed <n>] [--skipped <n>] [--game <name>]';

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
    if (flags.output) {
      try {
        output = readFileSync(flags.output, 'utf8');
      } catch {
        throw new UsageError(`Could not read ${flags.output}`);
      }
    }
    const summary = output ? readSummary(output) : null;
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
      durationMs: summary?.durationMs ?? null,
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
    await post(config(), '/tests', {
      machine: config().machine,
      ...(who.agentId ? { agentId: who.agentId, agentName: who.agentName } : {}),
      project,
      story: who.story ?? null,
      branch: who.branch ?? null,
      tests: [run],
    });
    console.log(`Reported: ${outcome}${passed !== null ? `, ${passed} passed` : ''}${failed ? `, ${failed} failed` : ''}. It's on the Tests tab.`);
    return;
  }

  throw new UsageError(TESTS_USAGE);
}

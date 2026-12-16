// Picks the test runs out of transcript lines (the Tests tab): a Bash or PowerShell call whose
// command runs a test runner, and the summary its output printed. Pure, so it can be tested.

import { TEST_LOG_BYTES, TEST_RUN_LIMITS, type TestRunInput } from '@agent-manager-delux/shared';

/** A run as read here: with its whole output, which goes up apart from the report (agentctl tests sync). */
export type LocalTestRun = TestRunInput & { log: string };

/** Runners, by what the command says. The first match names the run. */
const RUNNERS: [string, RegExp][] = [
  ['vitest', /\bvitest\b/],
  ['jest', /\bjest\b/],
  ['playwright', /\bplaywright\s+test\b/],
  ['mocha', /\bmocha\b/],
  ['pytest', /\b(?:pytest|py\.test)\b/],
  ['unittest', /\bpython\d?(?:\.exe)?\s+-m\s+unittest\b/],
  ['cargo', /\bcargo\s+(?:test|nextest)\b/],
  ['go', /\bgo\s+test\b/],
  ['dotnet', /\bdotnet\s+test\b/],
  ['rspec', /\brspec\b/],
  ['phpunit', /\bphpunit\b/],
  ['ctest', /\bctest\b/],
  ['gradle', /\bgradlew?(?:\.bat)?\b[^|;&]*\btest\b/],
  ['maven', /\bmvnw?\b[^|;&]*\btest\b/],
  ['gut', /\bgodot\b[^|;&]*\b(?:gut|test)/i],
  ['unreal', /\bUnrealEditor(?:-Cmd)?(?:\.exe)?\b[^|;&]*\bAutomation\s+RunTests?\b/i],
  ['bun', /\bbun\s+test\b/],
  ['deno', /\bdeno\s+test\b/],
];

/** A test script run through a package manager or a script of the project's own. */
const SCRIPT = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+|-w\s+\S+\s+run\s+)?(?:t|test(?:[:\w-]*)?)\b|\bnpm\s+(?:-\w+\s+\S+\s+)*(?:t|test)\b|\bmake\s+(?:test|check)\b/i;

/**
 * A project's own test script, by its name: a script file named for tests, scenarios or specs
 * (tools/run_scenarios.ps1, test.sh, e2e-smoke.py), or a command like run_net_test or
 * Invoke-Tests. Only counted when its output holds a summary, so a near miss costs nothing.
 */
const OWN_SCRIPT = /(?:^|[\s/\\&;|('"])[\w.-]*(?:tests?|scenarios?|specs?|e2e|smoke)[\w.-]*\.(?:ps1|sh|bat|cmd|py|mjs|js)\b|\b(?:run|invoke|start)[_-]?\w*?(?:tests?|scenarios?|specs?|e2e|smoke)\w*\b/i;

/** Commands that only mention tests: reading, searching or committing them doesn't run them. */
const NOT_A_RUN = /^\s*(?:git|grep|rg|cat|ls|find|sed|head|tail|echo|code|Get-Content|Select-String)\b/;

export function testRunner(command: string): string | null {
  if (NOT_A_RUN.test(command)) return null;
  if (/--(?:help|version)\b|\s-h\b/.test(command)) return null;
  for (const [name, re] of RUNNERS) if (re.test(command)) return name;
  return SCRIPT.test(command) || OWN_SCRIPT.test(command) ? 'script' : null;
}

interface Summary {
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  durationMs: number | null;
  failures: string[];
}

const num = (s: string | undefined) => (s === undefined ? 0 : Number(s));

function seconds(value: string, unit: string): number {
  const n = Number(value);
  if (unit === 'ms') return Math.round(n);
  if (unit.startsWith('m') && unit !== 'ms') return Math.round(n * 60_000);
  return Math.round(n * 1000);
}

// Strips colors and the like, so the summaries match.
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** The counts and failed tests a runner printed. Null when the output holds no summary. */
export function readSummary(output: string): Summary | null {
  const text = output.replace(ANSI, '').replace(/\r/g, '');
  let passed: number | null = null;
  let failed: number | null = null;
  let skipped: number | null = null;
  let durationMs: number | null = null;
  const add = (p: number, f: number, s: number) => {
    passed = (passed ?? 0) + p;
    failed = (failed ?? 0) + f;
    skipped = (skipped ?? 0) + s;
  };

  // vitest: "Tests  2 failed | 340 passed | 1 skipped (343)"; summed when a workspace prints several.
  const vitest = [...text.matchAll(/^[ \t]*Tests {2,}((?:\d+ \w+(?: \| )?)+) *\(\d+\)/gm)];
  // jest: "Tests:       1 failed, 2 skipped, 40 passed, 43 total"
  const jest = [...text.matchAll(/^\s*Tests:\s+(.*?\d+ total)/gm)];
  // dotnet: "Failed!  - Failed:     1, Passed:    12, Skipped:     0, Total:    13, Duration: 2 s"
  const dotnet = [...text.matchAll(/(?:Passed|Failed)!\s+-\s+Failed:\s*(\d+),\s*Passed:\s*(\d+),\s*Skipped:\s*(\d+)/g)];
  // cargo: "test result: ok. 12 passed; 0 failed; 1 ignored; ... finished in 0.20s"
  const cargo = [...text.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/g)];
  // pytest: "==== 2 failed, 40 passed, 1 skipped in 3.21s ===="
  const pytest = [...text.matchAll(/^=+ (.*?\d+ (?:passed|failed|errors?|skipped).*?) in ([\d.]+)s(?: \([^)]*\))? =+$/gm)];
  // mocha: "40 passing (2s)", "1 failing", "2 pending"
  const passing = text.match(/^\s*(\d+) passing\b/m);
  // rspec: "43 examples, 1 failure, 2 pending"
  const rspec = text.match(/^(\d+) examples?, (\d+) failures?(?:, (\d+) pending)?/m);
  // go: "--- PASS: TestX" with -v, else "ok  pkg" / "FAIL pkg" per package
  const goPass = text.match(/^\s*--- PASS:/gm)?.length ?? 0;
  const goFail = text.match(/^\s*--- FAIL:/gm)?.length ?? 0;
  const goSkip = text.match(/^\s*--- SKIP:/gm)?.length ?? 0;
  // unittest: "Ran 12 tests in 0.1s" then "OK" or "FAILED (failures=1, errors=1)"
  const unittest = text.match(/^Ran (\d+) tests? in ([\d.]+)s\s*\n+\s*(OK|FAILED)(?: \(([^)]*)\))?/m);
  // Unreal automation: "Test Completed. Result={Success} Name={Atomic Flip} Path={Level.AtomicFlip}"
  const unreal = [...text.matchAll(/Test Completed\. Result=\{(\w+)\}/g)].map((m) => m[1]!.toLowerCase());

  if (vitest.length) {
    for (const m of vitest) {
      const part = (word: string) => num(m[1]!.match(new RegExp(`(\\d+) ${word}`))?.[1]);
      add(part('passed'), part('failed'), part('skipped') + part('todo'));
    }
    const d = text.match(/^\s*Duration\s+([\d.]+)(ms|s|m)\b/m);
    if (d) durationMs = seconds(d[1]!, d[2]!);
  } else if (jest.length) {
    for (const m of jest) {
      const part = (word: string) => num(m[1]!.match(new RegExp(`(\\d+) ${word}`))?.[1]);
      add(part('passed'), part('failed'), part('skipped') + part('todo'));
    }
    const d = text.match(/^Time:\s+([\d.]+)\s*(ms|s|m)\b/m);
    if (d) durationMs = seconds(d[1]!, d[2]!);
  } else if (dotnet.length) {
    for (const m of dotnet) add(num(m[2]), num(m[1]), num(m[3]));
  } else if (cargo.length) {
    for (const m of cargo) add(num(m[1]), num(m[2]), num(m[3]));
  } else if (pytest.length) {
    const m = pytest[pytest.length - 1]!;
    const part = (re: RegExp) => num(m[1]!.match(re)?.[1]);
    add(part(/(\d+) passed/), part(/(\d+) failed/) + part(/(\d+) errors?/), part(/(\d+) skipped/) + part(/(\d+) xfailed/));
    durationMs = seconds(m[2]!, 's');
  } else if (passing) {
    add(num(passing[1]), num(text.match(/^\s*(\d+) failing\b/m)?.[1]), num(text.match(/^\s*(\d+) pending\b/m)?.[1]));
  } else if (rspec) {
    add(num(rspec[1]) - num(rspec[2]) - num(rspec[3]), num(rspec[2]), num(rspec[3]));
  } else if (goPass + goFail > 0) {
    add(goPass, goFail, goSkip);
  } else if (unreal.length) {
    const ok = unreal.filter((r) => r === 'success' || r === 'passed').length;
    const skip = unreal.filter((r) => r === 'skipped' || r === 'notrun').length;
    add(ok, unreal.length - ok - skip, skip);
    // Its log lines start "[2026.12.15-10.04.12:345]": the first to the last is how long it ran.
    const stamps = [...text.matchAll(/^\[(\d{4})\.(\d\d)\.(\d\d)-(\d\d)\.(\d\d)\.(\d\d):(\d{3})\]/gm)].map((m) =>
      Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!, +m[7]!),
    );
    if (stamps.length > 1 && stamps[stamps.length - 1]! > stamps[0]!) durationMs = stamps[stamps.length - 1]! - stamps[0]!;
  } else if (unittest) {
    const ran = num(unittest[1]);
    const bad = unittest[3] === 'FAILED' ? [...(unittest[4] ?? '').matchAll(/(?:failures|errors)=(\d+)/g)].reduce((n, m) => n + num(m[1]), 0) : 0;
    const skip = num(unittest[4]?.match(/skipped=(\d+)/)?.[1]);
    add(ran - bad - skip, bad, skip);
    durationMs = seconds(unittest[2]!, 's');
  } else {
    // Anything else that counts: "12 passed", "3 failed", "Passed: 12".
    const p = text.match(/\b(\d+) (?:tests? )?pass(?:ed|ing)\b/i) ?? text.match(/\bpass(?:ed)?:\s*(\d+)/i);
    const f = text.match(/\b(\d+) (?:tests? )?fail(?:ed|ing|ures?)\b/i) ?? text.match(/\bfail(?:ed|ures)?:\s*(\d+)/i);
    if (!p && !f) {
      const go = text.match(/^(ok|FAIL)\s+\S+/gm);
      if (!go) return null;
      add(go.filter((l) => l.startsWith('ok')).length, go.filter((l) => l.startsWith('FAIL')).length, 0);
    } else add(num(p?.[1]), num(f?.[1]), 0);
  }
  if (durationMs === null) {
    const d = text.match(/\b(?:finished|Duration:?|Time:|in)\s+([\d.]+)\s*(ms|s|sec|seconds|m|min)\b/);
    if (d) durationMs = seconds(d[1]!, d[2]!.startsWith('mi') ? 'm' : d[2]!.startsWith('s') ? 's' : d[2]!);
  }
  return { passed, failed, skipped, durationMs, failures: failedNames(text) };
}

/** The failed tests' names, in the order printed, each once. */
function failedNames(text: string): string[] {
  const found: string[] = [];
  const patterns = [
    /^[ \t]*(?:FAIL|×|✗|✕) +(.+?)(?: +\d+m?s)?$/gm, // vitest, jest (go prints "FAIL\tpkg")
    /^\s*●\s+(.+›.+)$/gm, // jest
    /^FAILED\s+(\S+::\S+)/gm, // pytest
    /^\s*--- FAIL:\s+(\S+)/gm, // go
    /^test (\S+) \.\.\. FAILED$/gm, // cargo
    /^\s*Failed\s+(\S+)\s+\[/gm, // dotnet
    /^\s*\d+\) (.+)$/gm, // mocha
    /^(?:FAIL|ERROR): (\S+ \([^)]+\))/gm, // unittest
    /Test Completed\. Result=\{(?:Fail|Failed|Error)\}.*?Path=\{([^}]+)\}/gi, // Unreal automation
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const name = m[1]!.trim();
      // A file line of vitest ("FAIL  src/a.test.ts > suite > name") and its test lines say the same: keep the longest.
      if (!name || found.includes(name) || /^\d+ /.test(name)) continue;
      found.push(name);
      if (found.length >= TEST_RUN_LIMITS.failures) return found;
    }
  }
  return found;
}

/** The end of a failed run's output: what to look at first. */
function excerptOf(output: string): string {
  const text = output.replace(ANSI, '').replace(/\r/g, '').trimEnd();
  const max = TEST_RUN_LIMITS.excerptLength;
  return text.length > max ? `…${text.slice(text.length - max + 1)}` : text;
}

/** A run's output as kept: colors out, the end when long. */
function logOf(output: string): string {
  const text = output.replace(ANSI, '').replace(/\r/g, '').trimEnd();
  return text.length > TEST_LOG_BYTES ? `…${text.slice(text.length - TEST_LOG_BYTES + 1)}` : text;
}

/** What a tool result holds: its text, and whether the command failed. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => (c && typeof c === 'object' && (c as { type?: string }).type === 'text' ? String((c as { text?: unknown }).text ?? '') : ''))
    .join('\n');
}

const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

/** What `agentctl tests add` prints when it has sent a run. */
export const REPORTED_LINE = "It's on the Tests tab.";

interface Pending {
  command: string;
  runner: string;
  /** When the call was made: with the result's time, how long it ran. */
  startedAt: number | null;
}

type Line = {
  type?: string;
  timestamp?: string;
  message?: { content?: unknown };
};

/**
 * The test runs in transcript lines. `pending` carries calls whose results haven't been read
 * yet across reads; calls it finds results for are taken out of it.
 */
export function scanTestRuns(lines: string[], pending: Map<string, Pending> = new Map()): LocalTestRun[] {
  const runs: LocalTestRun[] = [];
  for (const raw of lines) {
    if (raw.includes('"tool_use"') && raw.includes('"assistant"')) {
      const line = parseLine(raw);
      const content = line?.message?.content;
      if (line?.type !== 'assistant' || !Array.isArray(content)) continue;
      for (const block of content) {
        const b = block as { type?: string; id?: string; name?: string; input?: { command?: unknown; run_in_background?: unknown } };
        if (b?.type !== 'tool_use' || !b.id || !SHELL_TOOLS.has(b.name ?? '')) continue;
        const command = typeof b.input?.command === 'string' ? b.input.command : '';
        // A background run's result is only "started": its output never comes back here.
        if (!command || b.input?.run_in_background === true) continue;
        const runner = testRunner(command);
        const startedAt = line.timestamp ? Date.parse(line.timestamp) : NaN;
        if (runner) pending.set(b.id, { command, runner, startedAt: Number.isNaN(startedAt) ? null : startedAt });
      }
      continue;
    }
    if (!pending.size || !raw.includes('"tool_result"') || !raw.includes('"user"')) continue;
    const line = parseLine(raw);
    const content = line?.message?.content;
    if (line?.type !== 'user' || !Array.isArray(content)) continue;
    for (const block of content) {
      const b = block as { type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean };
      if (b?.type !== 'tool_result' || !b.tool_use_id) continue;
      const call = pending.get(b.tool_use_id);
      if (!call) continue;
      pending.delete(b.tool_use_id);
      const output = resultText(b.content);
      // The script reported its run itself (`agentctl tests add`): don't count it twice.
      if (output.includes(REPORTED_LINE)) continue;
      const summary = readSummary(output);
      // No summary: it didn't get as far as running tests (a typo, a build error), or printed nothing we know.
      if (!summary) continue;
      const failed = (summary.failed ?? 0) > 0 || (b.is_error === true && (summary.passed ?? 0) === 0);
      const command = call.command.replace(/\s+/g, ' ').trim();
      const endedAt = line.timestamp ? Date.parse(line.timestamp) : NaN;
      // The runner didn't say how long: the time from the call to its result.
      const took = call.startedAt !== null && endedAt > call.startedAt ? endedAt - call.startedAt : null;
      runs.push({
        id: b.tool_use_id,
        command: command.length > TEST_RUN_LIMITS.commandLength ? `${command.slice(0, TEST_RUN_LIMITS.commandLength - 1)}…` : command,
        runner: call.runner === 'script' ? null : call.runner,
        outcome: failed ? 'failed' : 'passed',
        passed: summary.passed,
        failed: summary.failed,
        skipped: summary.skipped,
        durationMs: summary.durationMs ?? took,
        failures: failed ? summary.failures : [],
        excerpt: failed ? excerptOf(output) : null,
        log: logOf(output),
        at: line.timestamp && !Number.isNaN(Date.parse(line.timestamp)) ? new Date(line.timestamp).toISOString() : new Date().toISOString(),
      });
      if (runs.length >= TEST_RUN_LIMITS.perReport) return runs;
    }
  }
  return runs;
}

function parseLine(raw: string): Line | null {
  try {
    return JSON.parse(raw) as Line;
  } catch {
    return null;
  }
}

import { describe, expect, it } from 'vitest';
import { readSummary, scanTestRuns, testRunner } from '../src/testRuns';

const call = (id: string, command: string, name = 'Bash') =>
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: { command } }] } });
const result = (id: string, text: string, isError = false) =>
  JSON.stringify({ type: 'user', timestamp: '2026-12-15T10:00:00.000Z', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] } });

describe('which commands run tests', () => {
  it('knows the runners and test scripts', () => {
    expect(testRunner('npx vitest run api/test')).toBe('vitest');
    expect(testRunner('cd x && npm test 2>&1 | tail -30')).toBe('script');
    expect(testRunner('npm run test:unit')).toBe('script');
    expect(testRunner('python -m pytest -q')).toBe('pytest');
    expect(testRunner('cargo test --all')).toBe('cargo');
    expect(testRunner('go test ./...')).toBe('go');
    expect(testRunner('dotnet test Game.sln')).toBe('dotnet');
    expect(testRunner('powershell -File scripts/run-tests.ps1')).toBe('script');
  });
  it("knows a project's own test scripts by their names", () => {
    expect(testRunner('powershell -File Tools/run_scenarios.ps1 -Filter Clunk.EveryAbilityWorks')).toBe('script');
    expect(testRunner('& .\\Tools\\run_scenarios.ps1')).toBe('script');
    expect(testRunner('run_net_test -Port 7777')).toBe('script');
    expect(testRunner('Invoke-Tests -Fast')).toBe('script');
    expect(testRunner('bash e2e-smoke.sh')).toBe('script');
    expect(testRunner('UnrealEditor-Cmd.exe Game.uproject -ExecCmds="Automation RunTests Level" -unattended')).toBe('unreal');
    expect(testRunner('Get-Content Saved/Logs/Scenarios_graphics-loop.log -Tail 40')).toBeNull();
    expect(testRunner('cat run_scenarios.ps1')).toBeNull();
    expect(testRunner('python tools/build.py')).toBeNull();
  });
  it('leaves out commands that only mention tests', () => {
    expect(testRunner('git add test/a.test.ts')).toBeNull();
    expect(testRunner('grep -rn vitest package.json')).toBeNull();
    expect(testRunner('npx vitest --version')).toBeNull();
    expect(testRunner('npm run build')).toBeNull();
  });
});

describe('how long a run took', () => {
  it("takes the time from the call to its result when the runner didn't say", () => {
    const at = (id: string, ts: string, command: string) =>
      JSON.stringify({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
    const runs = scanTestRuns([at('t1', '2026-12-15T09:58:30.000Z', 'run_scenarios'), result('t1', '3 passed')]);
    expect(runs[0]?.durationMs).toBe(90_000);
  });
  it('times Unreal automation from its log lines', () => {
    const out = [
      '[2026.12.15-10.00.00:000][  0]LogInit: Display: Starting',
      '[2026.12.15-10.01.05:500][ 10]LogAutomationController: Display: Test Completed. Result={Success} Name={A} Path={Level.A}',
    ].join('\n');
    expect(readSummary(out)).toMatchObject({ passed: 1, durationMs: 65_500 });
  });
});

describe('runs a script reported itself', () => {
  it('counts them once', () => {
    const lines = [call('t1', 'powershell -File Tools/run_scenarios.ps1'), result('t1', '3 passed\nReported: passed, 3 passed. It\'s on the Tests tab.')];
    expect(scanTestRuns(lines)).toEqual([]);
    expect(scanTestRuns([call('t2', 'powershell -File Tools/run_scenarios.ps1'), result('t2', '3 passed')])).toHaveLength(1);
  });
});

describe('reading summaries', () => {
  it('reads vitest', () => {
    const out = ' FAIL  api/test/a.test.ts > reports > keeps runs\n\n Test Files  1 failed | 40 passed (41)\n      Tests  2 failed | 340 passed | 1 skipped (343)\n   Duration  12.5s\n';
    expect(readSummary(out)).toMatchObject({ passed: 340, failed: 2, skipped: 1, durationMs: 12_500, failures: ['api/test/a.test.ts > reports > keeps runs'] });
  });
  it('reads jest, pytest, cargo, dotnet and go', () => {
    expect(readSummary('Tests:       1 failed, 2 skipped, 40 passed, 43 total\nTime:        3.2 s')).toMatchObject({ passed: 40, failed: 1, skipped: 2, durationMs: 3200 });
    expect(readSummary('FAILED tests/test_a.py::test_b - assert 1 == 2\n==== 1 failed, 40 passed, 1 skipped in 3.21s ====')).toMatchObject({ passed: 40, failed: 1, skipped: 1, failures: ['tests/test_a.py::test_b'] });
    expect(readSummary('test result: ok. 12 passed; 0 failed; 1 ignored; 0 measured\ntest result: ok. 3 passed; 0 failed; 0 ignored;')).toMatchObject({ passed: 15, failed: 0, skipped: 1 });
    expect(readSummary('Failed!  - Failed:     1, Passed:    12, Skipped:     0, Total:    13')).toMatchObject({ passed: 12, failed: 1 });
    expect(readSummary('--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.01s)\nFAIL\tgame/x\t0.2s')).toMatchObject({ passed: 1, failed: 1, failures: ['TestB'] });
  });
  it('reads Unreal automation', () => {
    const out = [
      'LogAutomationController: Display: Test Completed. Result={Success} Name={Atomic Flip} Path={Level.AtomicFlip}',
      'LogAutomationController: Error: Test Completed. Result={Fail} Name={Every Kind Spawns} Path={Debug.EveryKindSpawns}',
      'LogAutomationController: Display: Test Completed. Result={Success} Name={Blends} Path={World.AtmosphereBlends}',
    ].join('\n');
    expect(readSummary(out)).toMatchObject({ passed: 2, failed: 1, skipped: 0, failures: ['Debug.EveryKindSpawns'] });
  });
  it('finds nothing in output without a summary', () => {
    expect(readSummary('error TS2304: Cannot find name foo')).toBeNull();
  });
});

describe('test runs in a transcript', () => {
  it('pairs each test command with its result', () => {
    const lines = [
      call('t1', 'npx vitest run'),
      call('t2', 'git status'),
      result('t2', 'On branch main'),
      result('t1', ' Test Files  1 failed (1)\n      Tests  1 failed | 9 passed (10)\n   Duration  2s\n', true),
    ];
    const runs = scanTestRuns(lines);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ id: 't1', runner: 'vitest', outcome: 'failed', passed: 9, failed: 1, at: '2026-12-15T10:00:00.000Z' });
    expect(runs[0]!.excerpt).toContain('Tests  1 failed');
  });
  it('keeps a passing run without its output, and skips background runs', () => {
    const lines = [
      call('a', 'npm test'),
      result('a', 'Tests  12 passed (12)'),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'npm test', run_in_background: true } }] } }),
      result('b', 'Command running in background'),
    ];
    const runs = scanTestRuns(lines);
    expect(runs).toEqual([expect.objectContaining({ id: 'a', outcome: 'passed', passed: 12, failed: 0, excerpt: null, runner: null })]);
  });
});

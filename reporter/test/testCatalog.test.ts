import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findTests, markedFileLanguage, markedTests, scanRepo, testFileLanguage } from '../src/testCatalog';

describe('finding tests', () => {
  it('knows test files', () => {
    expect(testFileLanguage('api/test/a.test.ts')).toBe('ts');
    expect(testFileLanguage('tests/test_game.py')).toBe('py');
    expect(testFileLanguage('pkg/x_test.go')).toBe('go');
    expect(testFileLanguage('test/unit/test_player.gd')).toBe('gd');
    expect(testFileLanguage('src/index.ts')).toBeNull();
  });

  it('names JS tests with their suites and keeps their code', () => {
    const text = [
      "describe('reports', () => {",
      "  it('keeps runs', async () => {",
      '    expect(1).toBe(1);',
      '  });',
      "  describe.skip('nested', () => {});",
      "  it('drops bad ones', () => {",
      "    const s = '}';",
      '  });',
      '});',
      "test('top level', () => {});",
    ].join('\n');
    const tests = findTests(text, 'ts');
    expect(tests.map((t) => t.name)).toEqual(['reports > keeps runs', 'reports > drops bad ones', 'top level']);
    expect(tests[0]).toMatchObject({ line: 2, source: "it('keeps runs', async () => {\n  expect(1).toBe(1);\n});" });
    expect(tests[1]!.source.split('\n')).toHaveLength(3);
  });

  it('reads Python, Go, Rust, C# and GDScript', () => {
    expect(findTests('class TestGame:\n    @pytest.mark.slow\n    def test_jump(self):\n        assert True\n\ndef test_top():\n    pass\n', 'py').map((t) => t.name)).toEqual(['TestGame > test_jump', 'test_top']);
    expect(findTests('func TestAdd(t *testing.T) {\n\tif 1 != 1 {\n\t}\n}\n', 'go')[0]).toMatchObject({ name: 'TestAdd', source: 'func TestAdd(t *testing.T) {\n\tif 1 != 1 {\n\t}\n}' });
    expect(findTests('mod tests {\n    #[test]\n    fn adds() {\n        assert!(true);\n    }\n}\n', 'rust').map((t) => t.name)).toEqual(['adds']);
    expect(findTests('public class PlayerTests {\n  [Test]\n  public void Jumps() {\n  }\n}\n', 'cs').map((t) => t.name)).toEqual(['PlayerTests > Jumps']);
    expect(findTests('extends GutTest\nfunc test_moves():\n\tassert_true(true)\n', 'gd').map((t) => t.name)).toEqual(['test_moves']);
  });

  it('reads Unreal automation tests and specs', () => {
    const text = [
      'IMPLEMENT_SIMPLE_AUTOMATION_TEST(FGrillTest, "GoodCookin.Kitchen.Grill",',
      '  EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)',
      'IMPLEMENT_CUSTOM_SIMPLE_AUTOMATION_TEST(FQueueTest, FBaseTest, TEXT("GoodCookin.Queue"), Flags)',
      '',
      'bool FGrillTest::RunTest(const FString& Parameters)',
      '{',
      '  TestTrue(TEXT("hot"), true);',
      '  return true;',
      '}',
      '',
      'BEGIN_DEFINE_SPEC(FOrderSpec, "GoodCookin.Orders", Flags)',
      'END_DEFINE_SPEC(FOrderSpec)',
      'void FOrderSpec::Define()',
      '{',
      '  Describe("serving", [this]()',
      '  {',
      '    It("pays", [this]() { TestTrue("paid", true); });',
      '    LatentIt(TEXT("waits"), [this](const FDoneDelegate& Done) { Done.Execute(); });',
      '  });',
      '  It("starts empty", [this]() {});',
      '}',
    ].join('\n');
    expect(testFileLanguage('Source/GoodCookin/Private/Tests/KitchenTests.cpp')).toBe('cpp');
    const tests = findTests(text, 'cpp');
    expect(tests.map((t) => t.name)).toEqual([
      'GoodCookin > Kitchen > Grill',
      'GoodCookin > Queue',
      'GoodCookin > Orders > serving > pays',
      'GoodCookin > Orders > serving > waits',
      'GoodCookin > Orders > starts empty',
    ]);
    expect(tests[0]).toMatchObject({ line: 1 });
    expect(tests[0]!.source).toContain('TestTrue(TEXT("hot"), true);');
  });

  it('lists the tests a script names in Tests tab comments', () => {
    expect(markedFileLanguage('Scripts/regress.ps1')).toBe('powershell');
    expect(markedFileLanguage('docs/notes.md')).toBeNull();
    const text = [
      '$suites = @{',
      '  # Tests tab: queue',
      '  # Serves three orders in a row.',
      '  queue = @{',
      '    map = "Queue"',
      '  }',
      '  # Tests tab: grill > burns nothing',
      '  grill = @{ map = "Grill" }',
      '}',
      '',
      '// Tests tab: smoke',
      'Run-Smoke',
      'Check-Log',
      '',
      'Write-Host done',
    ].join('\r\n');
    const tests = markedTests(text);
    expect(tests.map((t) => t.name)).toEqual(['queue', 'grill > burns nothing', 'smoke']);
    expect(tests[0]).toMatchObject({ line: 2 });
    expect(tests[0]!.source.split('\n')).toHaveLength(5);
    expect(tests[1]!.source).toBe('# Tests tab: grill > burns nothing\ngrill = @{ map = "Grill" }');
    expect(tests[2]!.source).toBe('// Tests tab: smoke\nRun-Smoke\nCheck-Log');
  });

  it('scans a real repo: this one', () => {
    const files = scanRepo(resolve(__dirname, '../..'));
    expect(files.length).toBeGreaterThan(50);
    expect(files.find((f) => f.file === 'reporter/test/testRuns.test.ts')?.tests.map((t) => t.name)).toContain('which commands run tests > knows the runners and test scripts');
  });
});

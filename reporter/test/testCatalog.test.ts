import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findTests, scanRepo, testFileLanguage } from '../src/testCatalog';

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

  it('scans a real repo: this one', () => {
    const files = scanRepo(resolve(__dirname, '../..'));
    expect(files.length).toBeGreaterThan(50);
    expect(files.find((f) => f.file === 'reporter/test/testRuns.test.ts')?.tests.map((t) => t.name)).toContain('which commands run tests > knows the runners and test scripts');
  });
});

// The Tests tab's catalog from a repo's side: finds the test files git tracks and each test in
// them (its name, with its suites, the line it starts on and its code). Best effort, by pattern,
// not by parsing: a test this misses still runs, it just isn't listed.

import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { TEST_CASE_LIMITS, type TestCaseInput, type TestFileInput } from '@agent-manager-delux/shared';

/** Test files, by path; the language is what the file is read as. */
const FILES: [RegExp, string][] = [
  [/\.(?:test|spec)\.[cm]?[jt]sx?$/, 'ts'],
  [/(?:^|\/)__tests__\/.+\.[cm]?[jt]sx?$/, 'ts'],
  [/(?:^|\/)test_[^/]*\.py$|_test\.py$/, 'py'],
  [/_test\.go$/, 'go'],
  [/\.rs$/, 'rust'],
  [/\.cs$/, 'cs'],
  [/(?:Test|Tests|Spec)\.(?:java|kt)$/, 'java'],
  [/(?:^|\/)test_[^/]*\.gd$/, 'gd'],
];

/** Files past this are skipped: generated, or data. */
const MAX_FILE_BYTES = 400 * 1024;
/** Lines kept of one test's code. */
const MAX_LINES = 120;

export function testFileLanguage(path: string): string | null {
  for (const [re, language] of FILES) if (re.test(path)) return language;
  return null;
}

/** A line with its strings and line comment taken out, for counting brackets. */
function code(line: string): string {
  return line.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$/, '');
}

function depthChange(line: string): number {
  let d = 0;
  for (const ch of code(line)) {
    if (ch === '{' || ch === '(' || ch === '[') d++;
    else if (ch === '}' || ch === ')' || ch === ']') d--;
  }
  return d;
}

function clip(lines: string[]): string {
  // As indented as it was, less the indent all its lines share.
  const indents = lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length);
  const shared = indents.length ? Math.min(...indents) : 0;
  const text = lines
    .map((l) => l.slice(Math.min(shared, l.length - l.trimStart().length)))
    .join('\n')
    .trimEnd();
  return text.length > TEST_CASE_LIMITS.sourceLength ? `${text.slice(0, TEST_CASE_LIMITS.sourceLength - 1)}…` : text;
}

/** The lines from `start` to where its brackets close again. */
function bracketLines(lines: string[], start: number): string[] {
  let depth = 0;
  let opened = false;
  let end = start;
  for (let i = start; i < lines.length && i < start + MAX_LINES; i++) {
    depth += depthChange(lines[i]!);
    if (depth > 0) opened = true;
    end = i;
    if (opened && depth <= 0) break;
  }
  return lines.slice(start, end + 1);
}

/** The lines from `start` while they're indented deeper than it (Python, GDScript). */
function indentLines(lines: string[], start: number): string[] {
  const indent = (l: string) => l.length - l.trimStart().length;
  const base = indent(lines[start]!);
  let end = start;
  for (let i = start + 1; i < lines.length && i < start + MAX_LINES; i++) {
    const l = lines[i]!;
    if (l.trim() === '') continue;
    if (indent(l) <= base) break;
    end = i;
  }
  return lines.slice(start, end + 1);
}

const JS_TEST = /^\s*(?:it|test|specify)(?:\.(?:only|skip|todo|concurrent|fails|each\s*\(.*?\)\s*))*\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/;
const JS_SUITE = /^\s*(?:describe|suite|context)(?:\.(?:only|skip|concurrent|each\s*\(.*?\)\s*))*\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/;

function jsTests(lines: string[]): TestCaseInput[] {
  const tests: TestCaseInput[] = [];
  const suites: { name: string; depth: number }[] = [];
  let depth = 0;
  lines.forEach((line, i) => {
    const suite = JS_SUITE.exec(line);
    const test = suite ? null : JS_TEST.exec(line);
    if (suite) suites.push({ name: suite[2]!, depth });
    if (test) tests.push({ name: [...suites.map((s) => s.name), test[2]!].join(' > '), line: i + 1, source: clip(bracketLines(lines, i)) });
    depth += depthChange(line);
    // A suite closes when the brackets fall back to where it opened (a one-line suite, at once).
    while (suites.length && depth <= suites[suites.length - 1]!.depth) suites.pop();
  });
  return tests;
}

function pyTests(lines: string[], gd: boolean): TestCaseInput[] {
  const tests: TestCaseInput[] = [];
  let cls: { name: string; indent: number } | null = null;
  lines.forEach((line, i) => {
    const indent = line.length - line.trimStart().length;
    if (cls && line.trim() && indent <= cls.indent) cls = null;
    const c = gd ? null : /^\s*class\s+(\w+)/.exec(line);
    if (c) {
      cls = { name: c[1]!, indent };
      return;
    }
    const f = gd ? /^\s*func\s+(test_\w+)\s*\(/.exec(line) : /^\s*(?:async\s+)?def\s+(test\w*)\s*\(/.exec(line);
    if (!f) return;
    // Decorators above it belong to it.
    let start = i;
    while (start > 0 && /^\s*@/.test(lines[start - 1]!)) start--;
    tests.push({ name: cls ? `${cls.name} > ${f[1]}` : f[1]!, line: i + 1, source: clip([...lines.slice(start, i), ...indentLines(lines, i)]) });
  });
  return tests;
}

function goTests(lines: string[]): TestCaseInput[] {
  const tests: TestCaseInput[] = [];
  lines.forEach((line, i) => {
    const m = /^func\s+((?:Test|Benchmark|Fuzz)\w*)\s*\(/.exec(line);
    if (m) tests.push({ name: m[1]!, line: i + 1, source: clip(bracketLines(lines, i)) });
  });
  return tests;
}

/** Rust, C#, Java and Kotlin: an attribute or annotation marks a test; the function after it is one. */
function markedTests(lines: string[], marker: RegExp, fn: RegExp): TestCaseInput[] {
  const tests: TestCaseInput[] = [];
  let cls: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const c = /^\s*(?:(?:public|private|internal|sealed|static|abstract|partial|pub)\s+)*(?:class|mod)\s+(\w+)/.exec(lines[i]!);
    if (c) cls = c[1]!;
    if (!marker.test(lines[i]!)) continue;
    for (let j = i; j < Math.min(lines.length, i + 8); j++) {
      const m = fn.exec(lines[j]!);
      if (!m) continue;
      const name = cls && cls !== 'tests' ? `${cls} > ${m[1]}` : m[1]!;
      if (!tests.some((t) => t.name === name)) tests.push({ name, line: j + 1, source: clip([...lines.slice(i, j), ...bracketLines(lines, j)]) });
      i = j;
      break;
    }
  }
  return tests;
}

/** The tests in one file's text. */
export function findTests(text: string, language: string): TestCaseInput[] {
  const lines = text.replace(/\r/g, '').split('\n');
  switch (language) {
    case 'ts':
      return jsTests(lines);
    case 'py':
      return pyTests(lines, false);
    case 'gd':
      return pyTests(lines, true);
    case 'go':
      return goTests(lines);
    case 'rust':
      return markedTests(lines, /^\s*#\[(?:\w+::)*test\b/, /\bfn\s+(\w+)\s*[(<]/);
    case 'cs':
      return markedTests(lines, /^\s*\[(?:Test|Fact|Theory|TestMethod|TestCase|UnityTest)\b/, /\b(?:void|Task|IEnumerator)\s+(\w+)\s*\(/);
    case 'java':
      return markedTests(lines, /^\s*@(?:Test|ParameterizedTest)\b/, /\b(?:void|fun)\s+`?([\w ]+?)`?\s*\(/);
    default:
      return [];
  }
}

/** Every test file git tracks in the repo, with its tests. Files with none are left out. */
export function scanRepo(repo: string): TestFileInput[] {
  let tracked: string[];
  try {
    tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true }).split('\0').filter(Boolean);
  } catch {
    return [];
  }
  const files: TestFileInput[] = [];
  for (const file of tracked) {
    const language = testFileLanguage(file);
    if (!language) continue;
    try {
      const path = join(repo, file);
      if (statSync(path).size > MAX_FILE_BYTES) continue;
      const text = readFileSync(path, 'utf8');
      // Rust and C# files are only test files when they hold a test.
      if (language === 'rust' && !text.includes('test]')) continue;
      if (language === 'cs' && !/\[(?:Test|Fact|Theory|TestMethod|UnityTest)/.test(text)) continue;
      const tests = findTests(text, language).slice(0, TEST_CASE_LIMITS.testsPerFile);
      if (tests.length) files.push({ file, language, tests });
    } catch {
      // Gone or unreadable since git listed it.
    }
    if (files.length >= TEST_CASE_LIMITS.files) break;
  }
  return files;
}

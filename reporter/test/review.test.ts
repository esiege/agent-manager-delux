import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkRefs, digestRuns, digestText, extractJson, findClaude } from '../src/review';

const at = (minute: number, second = 0) => `2026-12-02T10:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}.000Z`;
const use = (minute: number, second: number, id: string, name: string, input: Record<string, unknown>, usage = { input_tokens: 10, output_tokens: 500, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 0 }) =>
  JSON.stringify({ type: 'assistant', timestamp: at(minute, second), message: { id: `m-${id}`, usage, content: [{ type: 'tool_use', id, name, input }] } });
const result = (minute: number, second: number, id: string, failed = false) =>
  JSON.stringify({ type: 'user', timestamp: at(minute, second), message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: failed }] } });

describe('review', () => {
  it("digests a session's runs from its transcript: tools, the slow calls, what repeats", () => {
    const cwd = 'C:\\repos\\game';
    const windows = [2, 1, 0].map((i) => ({ startedAt: at(i * 10), endedAt: at(i * 10 + 5), idle: false, note: `run ${i}` }));
    const lines: string[] = [];
    for (const i of [0, 1, 2]) {
      const m = i * 10;
      lines.push(use(m, 1, `r${i}`, 'Read', { file_path: 'C:\\repos\\game\\docs\\loop.md' }), result(m, 2, `r${i}`));
      lines.push(use(m, 3, `b${i}`, 'Bash', { command: 'npm run build' }), result(m + 2, 3, `b${i}`, i === 1));
    }
    // A sub-agent's lines, and one from before the runs, don't count.
    lines.push(JSON.stringify({ type: 'assistant', isSidechain: true, timestamp: at(1), message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { command: 'side' } }] } }));
    const runs = digestRuns(lines.join('\n'), windows, cwd, Date.parse(at(59)));
    expect(runs.map((r) => r.calls.length)).toEqual([2, 2, 2]);
    expect(runs[0]!.calls[1]).toMatchObject({ tool: 'Bash', what: 'npm run build', seconds: 120, failed: false });
    expect(runs[0]!.output).toBe(1000);
    const text = digestText(runs);
    expect(text).toContain('2 tool calls, 1 failed');
    expect(text).toContain('2m  Bash: npm run build');
    expect(text).toContain('docs/loop.md: in 3 runs, 3 times');
    expect(text).toContain('npm run build: in 3 runs, 3 times, 2m each');
    expect(text).toContain('context 90k at its end');
    expect(text).not.toContain('side');
    expect(digestText(digestRuns('', windows, cwd))).toContain('Nothing of these runs');
  });

  it('finds the JSON in a reply with words or a fence around it', () => {
    expect(extractJson('{"summary":"a"}')).toEqual({ summary: 'a' });
    expect(extractJson('Here it is:\n```json\n{"summary":"b"}\n```\nDone.')).toEqual({ summary: 'b' });
    expect(extractJson('Sure. {"summary":"c","issues":[{"text":"}"}]} Thanks')).toEqual({ summary: 'c', issues: [{ text: '}' }] });
    expect(extractJson('No JSON here')).toBeNull();
    expect(extractJson('[1,2]')).toBeNull();
  });

  it('leaves out references that are not files in the project', () => {
    const dir = mkdtempSync(join(tmpdir(), 'am-review-'));
    mkdirSync(join(dir, 'tools'));
    writeFileSync(join(dir, 'tools', 'build.ps1'), '');
    const answer = {
      issues: [{ text: 'x', refs: ['tools/build.ps1:12-30', 'tools/gone.ps1:1', 'tools/build.ps1'] }],
      suggestions: [{ text: 'y', refs: ['nope.ts:3'] }, { text: 'z' }],
    };
    expect(checkRefs(answer, dir)).toBe(2);
    expect(answer.issues[0]!.refs).toEqual(['tools/build.ps1:12-30', 'tools/build.ps1']);
    expect(answer.suggestions[0]!.refs).toEqual([]);
  });

  it('finds Claude Code on the PATH, or in the newest VS Code extension', () => {
    const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const home = mkdtempSync(join(tmpdir(), 'am-home-'));
    expect(findClaude({ PATH: '' }, home)).toBeNull();
    for (const v of ['2.1.99', '2.1.334', '2.1.4']) {
      const dir = join(home, '.vscode', 'extensions', `anthropic.claude-code-${v}-win32-x64`, 'resources', 'native-binary');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), '');
    }
    expect(findClaude({ PATH: '' }, home)).toContain('2.1.334');
    const bin = join(home, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, name), '');
    expect(findClaude({ PATH: bin }, home)).toBe(join(bin, name));
  });
});

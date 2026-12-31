import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resumeScript, vscodeResumeScript } from '../src/resume';
import { readUsage } from '../src/transcript';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'compact-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const reply = (id: string, cacheRead: number) => ({ type: 'assistant', message: { id, model: 'claude-opus-5-5', content: [], usage: { input_tokens: 1000, cache_creation_input_tokens: 2000, cache_read_input_tokens: cacheRead, output_tokens: 50 } } });
const boundary = (at: string, preTokens: number, postTokens?: number) => ({ type: 'system', subtype: 'compact_boundary', timestamp: at, compactMetadata: { trigger: 'auto', preTokens, ...(postTokens ? { postTokens } : {}) } });
const write = (...lines: object[]) => {
  const file = join(dir, 't.jsonl');
  writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  return file;
};

describe('how long the conversation is', () => {
  it('reads its size from the latest reply, and what a compaction made of it', () => {
    const at = '2026-12-28T12:00:00.000Z';
    expect(readUsage(write(reply('a', 100_000), reply('b', 150_000)), 0)).toMatchObject({ context: 153_000 });
    expect(readUsage(write(reply('a', 100_000), boundary(at, 368_000, 46_000)), 0)).toMatchObject({ context: 46_000, compactions: [{ at, from: 368_000, to: 46_000 }] });
    expect(readUsage(write(boundary(at, 368_000), reply('b', 40_000)), 0)).toMatchObject({ context: 43_000, compactions: [{ at, from: 368_000, to: null }] });
  });

  it('tells of a compaction made while the session was closed, but not of old ones', () => {
    const now = new Date().toISOString();
    expect(readUsage(write(boundary('2026-01-01T00:00:00.000Z', 300_000, 9000), boundary(now, 160_000, 5000)), undefined)).toMatchObject({ usage: [], context: 5000, compactions: [{ at: now, from: 160_000, to: 5000 }] });
    const old = readUsage(write(boundary('2026-01-01T00:00:00.000Z', 300_000, 9000)), undefined)!;
    expect(old.compactions).toBeUndefined();
    expect(old.context).toBeUndefined();
  });
});

describe('compacting before a session reopens', () => {
  const session = { sessionId: '595cf437-c69f-4a50-bacd-fc216351e762', cwd: 'C:\\games' };

  it('runs /compact on the closed session with the loop\'s flags, then reopens it', () => {
    const script = resumeScript(session, 'go', 'C:\\x.exit', [], ['--model', 'opus', '--chrome'], undefined, null, ['--model', 'opus'])!.split('\r\n');
    const compact = script.findIndex((l) => l === `call claude -p --resume ${session.sessionId} --model opus "/compact" < nul`);
    expect(script[compact - 1]).toBe('set "AGENT_MANAGER_QUIET=1"');
    expect(script[compact + 1]).toBe('set "AGENT_MANAGER_QUIET="');
    expect(script.findIndex((l) => l.startsWith(`call claude --resume ${session.sessionId} --model opus --chrome "go"`))).toBeGreaterThan(compact);
    expect(resumeScript(session, 'go', 'C:\\x.exit', [])).not.toContain('/compact');
  });

  it('does so for a VS Code session too', () => {
    expect(vscodeResumeScript(session, 'go', 'C:\\x.exit', [], 'C:\\cc', true)).toContain('"/compact" < nul');
    expect(vscodeResumeScript(session, 'go', 'C:\\x.exit', [])).not.toContain('/compact');
  });
});

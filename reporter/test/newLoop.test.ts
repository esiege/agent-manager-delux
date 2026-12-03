import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { newLoopPrompt } from '@agent-manager-delux/shared';
import { newLoopScript, projectFolder } from '../src/resume';
import type { SessionRecord } from '../src/sessions';

const session = (project: string, cwd: string, startedAt: string): SessionRecord => ({ sessionId: 's', agentId: 'a', name: 'n', project, cwd, pid: null, startedAt, endedAt: null, details: {} });

describe('starting a new loop on this PC', () => {
  it("finds the project's folder from its latest session that still exists", () => {
    const a = mkdtempSync(join(tmpdir(), 'am-nl-'));
    const b = join(a, 'b');
    mkdirSync(b);
    expect(projectFolder('Game', [session('Game', b, '2026-12-01'), session('Game', join(a, 'gone'), '2026-12-02'), session('Other', a, '2026-12-03')])).toBe(b);
    expect(projectFolder('None', [])).toBeNull();
  });

  it('opens a new session with the prompt, without the parent session variables', () => {
    const prompt = newLoopPrompt('Boss loop', 1200);
    const script = newLoopScript('C:\\repos\\game', prompt, 'C:\\done.exit', ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'PATH']);
    expect(script).toContain('set CLAUDECODE=');
    expect(script).toContain('set CLAUDE_CODE_ENTRYPOINT=');
    expect(script).not.toContain('set PATH=');
    expect(script).toContain('cd /d "C:\\repos\\game"');
    expect(script).toContain(`call claude "${prompt}"`);
    expect(script).not.toContain('--resume');
  });
});

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoProject } from '../src/git';
import { scanArtifacts, scanTranscripts } from '../src/artifacts';

const AT = '2026-12-08T22:36:15.733Z';
const use = (id: string, name: string, input: unknown = {}, extra = {}) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, ...extra });
const result = (id: string, text: string, extra: Record<string, unknown> = {}, block = {}) =>
  JSON.stringify({ type: 'user', timestamp: AT, message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], ...block }] }, ...extra });
const published = JSON.stringify({ slug: '11111111-2222-4333-8444-555555555555', title: 'Loop hierarchy', url: 'https://claude.ai/artifact/ExampleGuide1234567890', version: '1700000000-abcd' });

describe('finding published artifacts', () => {
  it("reads the artifacts server's answer, and Claude Code's own tool's", () => {
    const lines = [
      use('t1', 'mcp__claude-artifacts__publish_files', { title: 'x' }),
      result('t1', published),
      use('t2', 'Artifact', { file_path: 'C:\\tmp\\mockup.html', description: 'A mockup' }),
      result('t2', 'Published C:\\tmp\\mockup.html at https://claude.ai/code/artifact/66666666-7777-4888-8999-000000000000.'),
    ];
    expect(scanArtifacts(lines)).toEqual([
      { url: 'https://claude.ai/artifact/ExampleGuide1234567890', slug: '11111111-2222-4333-8444-555555555555', title: 'Loop hierarchy', version: '1700000000-abcd', at: AT },
      { url: 'https://claude.ai/code/artifact/66666666-7777-4888-8999-000000000000', title: 'mockup.html', description: 'A mockup', at: AT },
    ]);
  });

  it('leaves out reads, lists, failed publishes and links in other tools’ output', () => {
    const lines = [
      use('t1', 'mcp__claude-artifacts__read_artifact'), result('t1', published),
      use('t2', 'mcp__claude-artifacts__publish_version'), result('t2', published, {}, { is_error: true }),
      use('t3', 'Bash', { command: 'cat x' }), result('t3', published),
      use('t4', 'Artifact', { action: 'list' }), result('t4', published),
      use('t5', 'mcp__claude_ai_Claude_Docs__batch', { container: { kind: 'project', id: 'x' } }), result('t5', published),
    ];
    expect(scanArtifacts(lines)).toEqual([]);
  });

  it('notes a delete, and reads sub-agents only from their own transcript', () => {
    expect(scanArtifacts([use('t1', 'mcp__claude-artifacts__delete_artifact', { slug: 'abcdef12' }), result('t1', 'Deleted')])).toEqual([{ slug: 'abcdef12', deleted: true, at: AT }]);
    const side = [use('t1', 'mcp__claude-artifacts__publish_files', {}, { isSidechain: true }), result('t1', published, { isSidechain: true })];
    expect(scanArtifacts(side)).toEqual([]);
    expect(scanArtifacts(side, true)).toHaveLength(1);
  });

  it("reads a PC's older transcripts, with the session and project of each", async () => {
    const root = mkdtempSync(join(tmpdir(), 'artifacts-'));
    mkdirSync(join(root, 'p', 's1', 'subagents'), { recursive: true });
    const where = { sessionId: 's1', cwd: join(root, 'MyGame') };
    writeFileSync(join(root, 'p', 's1.jsonl'), [use('t1', 'mcp__claude-artifacts__publish_files'), 'not json', result('t1', published, where)].join('\n'));
    writeFileSync(join(root, 'p', 's1', 'subagents', 'agent-a1.jsonl'), [use('t9', 'mcp__claude-artifacts__publish_files', {}, { isSidechain: true }), result('t9', published, { ...where, isSidechain: true })].join('\n'));
    const found = await scanTranscripts(root, 'pc');
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({ agentId: 'pc/claude/s1', project: 'MyGame', title: 'Loop hierarchy' });
    expect(await scanTranscripts(join(root, 'nope'), 'pc')).toEqual([]);
  });

  it("names a worktree's project after its main repo, and guesses nothing for a folder that's gone", () => {
    const root = mkdtempSync(join(tmpdir(), 'repo-'));
    const git = join(root, 'MyGame', '.git');
    mkdirSync(join(git, 'worktrees', 'copy'), { recursive: true });
    writeFileSync(join(git, 'worktrees', 'copy', 'commondir'), '../..\n');
    mkdirSync(join(root, '.wt-copy', 'src'), { recursive: true });
    writeFileSync(join(root, '.wt-copy', '.git'), `gitdir: ${join(git, 'worktrees', 'copy')}\n`);
    expect(repoProject(join(root, 'MyGame'))).toBe('MyGame');
    expect(repoProject(join(root, '.wt-copy', 'src'))).toBe('MyGame');
    expect(repoProject(join(root, 'gone'))).toBeNull();
  });
});

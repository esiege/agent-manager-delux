import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { connectorKey } from '@agent-manager-delux/shared';
import { countConnectorUses, countWork, frontMatter, inventoryHash, scanProjectConnectors, scanUserConnectors } from '../src/connectors';

const assistant = (blocks: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'assistant', message: { id: 'm1', content: blocks }, ...extra });
const tool = (id: string, name: string, input: unknown = {}) => ({ type: 'tool_use', id, name, input });

describe('counting uses', () => {
  it('counts MCP tool calls by server, Skill calls and slash commands, each call once', () => {
    const lines = [
      assistant([tool('a', 'mcp__claude_ai_Gmail__search_threads'), tool('b', 'mcp__claude_ai_Gmail__get_thread')]),
      // The same block written again.
      assistant([tool('a', 'mcp__claude_ai_Gmail__search_threads')]),
      assistant([tool('c', 'Skill', { skill: 'engineering:debug' }), tool('d', 'Bash', { command: 'ls' })]),
      JSON.stringify({ type: 'user', message: { content: '<command-name>/loop</command-name><command-args>5m</command-args>' } }),
      JSON.stringify({ type: 'user', message: { content: '<command-name>/compact</command-name>' } }),
      assistant([tool('e', 'mcp__slack__post')], { isSidechain: true }),
    ];
    expect(countConnectorUses(lines)).toEqual([
      { kind: 'mcp', name: 'claude_ai_Gmail', calls: 2 },
      { kind: 'skill', name: 'engineering:debug', calls: 1 },
      { kind: 'skill', name: 'loop', calls: 1 },
    ]);
    // A sub-agent's own transcript counts its sidechain lines.
    expect(countConnectorUses([lines[5]!], true)).toEqual([{ kind: 'mcp', name: 'slack', calls: 1 }]);
  });

  it('matches what sessions call a server with what the setup names it', () => {
    expect(connectorKey('mcp', 'claude.ai Gmail')).toBe(connectorKey('mcp', 'claude_ai_Gmail'));
    expect(connectorKey('mcp', 'plugin:engineering:slack')).toBe(connectorKey('mcp', 'plugin_engineering_slack'));
    expect(connectorKey('skill', 'Engineering:Debug')).toBe('skill:engineering:debug');
  });
});

describe('counting the work', () => {
  it('counts steps, tool calls and failed tool calls, a sub-agent\'s lines left out', () => {
    const lines = [
      JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [tool('a', 'Bash')] } }),
      JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [tool('b', 'Read')] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'exit 1' }] } }),
      JSON.stringify({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'done' }] } }),
      JSON.stringify({ type: 'assistant', isSidechain: true, message: { id: 'm3', content: [tool('c', 'Bash')] } }),
    ];
    expect(countWork(lines)).toEqual({ steps: 2, toolCalls: 2, toolErrors: 1 });
    expect(countWork(lines, true)).toEqual({ steps: 3, toolCalls: 3, toolErrors: 1 });
  });
});

describe('scanning a PC', () => {
  function fakeHome() {
    const root = mkdtempSync(join(tmpdir(), 'conn-'));
    const claudeDir = join(root, '.claude');
    const put = (path: string, text: string) => {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, text);
    };
    put(join(claudeDir, 'skills', 'mine', 'SKILL.md'), '---\nname: mine\ndescription: >\n  Does my thing\n  well.\n---\nbody');
    put(join(claudeDir, 'commands', 'ship.md'), '---\ndescription: Ships it\n---\n');
    const plugin = join(claudeDir, 'plugins', 'cache', 'mk', 'eng', '1.0.0');
    put(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'eng', version: '1.0.0', description: 'Engineering' }));
    put(join(plugin, 'skills', 'debug', 'SKILL.md'), '---\nname: debug\ndescription: Debugs\n---\n');
    put(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { slack: { type: 'http', url: 'https://secret.example/token' } } }));
    put(join(claudeDir, 'plugins', 'marketplaces', 'mk', 'other', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'not-installed' }));
    put(join(claudeDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'eng@mk': false } }));
    const repo = join(root, 'repo');
    put(join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'node', args: ['--password', 'x'] } } }));
    const claudeJson = join(root, '.claude.json');
    put(
      claudeJson,
      JSON.stringify({
        mcpServers: { files: { command: 'npx', env: { TOKEN: 'x' } } },
        projects: { [repo.replace(/\\/g, '/')]: { mcpServers: { local1: { type: 'sse', url: 'https://x' } } } },
        claudeAiMcpEverConnected: ['claude.ai Gmail'],
        skillUsage: { mine: { usageCount: 4, lastUsedAt: 1797000000000 }, loop: { usageCount: 9, lastUsedAt: 1797000000000 } },
        pluginUsage: { 'cc-plugin-tips@builtin': { usageCount: 0 } },
      }),
    );
    return { home: { claudeDir, claudeJson }, repo };
  }

  it('lists skills, plugins and servers with names and kinds only', () => {
    const { home, repo } = fakeHome();
    const items = scanUserConnectors(home);
    const names = items.map((i) => `${i.kind} ${i.scope} ${i.name}`);
    expect(names).toEqual(
      expect.arrayContaining([
        'skill user mine',
        'skill user ship',
        'plugin user eng',
        'skill plugin eng:debug',
        'mcp plugin plugin:eng:slack',
        'mcp user files',
        'mcp claude.ai claude.ai Gmail',
        'skill builtin loop',
        'plugin builtin cc-plugin-tips',
      ]),
    );
    expect(names.some((n) => n.includes('not-installed'))).toBe(false);
    expect(items.find((i) => i.name === 'mine')).toMatchObject({ description: 'Does my thing well.', uses: 4 });
    expect(items.find((i) => i.name === 'eng')).toMatchObject({ enabled: false, version: '1.0.0' });
    expect(items.find((i) => i.name === 'eng:debug')?.enabled).toBe(false);
    // Nothing of a server's command, URL or environment goes up.
    expect(JSON.stringify(items)).not.toMatch(/secret|token|npx|password/i);

    const project = scanProjectConnectors(repo, home).map((i) => `${i.kind} ${i.scope} ${i.name} ${i.transport}`);
    expect(project).toEqual(['mcp project db stdio', 'mcp local local1 sse']);
  });

  it("sends a skill's text and its folder's other files, and a repo skill's date from git", () => {
    const { home, repo } = fakeHome();
    const dir = join(repo, '.claude', 'skills', 'perf');
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: perf\ndescription: Measure it\n---\nRun the profiler.');
    writeFileSync(join(dir, 'scripts', 'ab.sh'), 'echo');
    const perf = scanProjectConnectors(repo, home, () => '2026-12-01T10:00:00.000Z').find((i) => i.name === 'perf');
    expect(perf).toMatchObject({ source: '---\nname: perf\ndescription: Measure it\n---\nRun the profiler.', files: ['scripts/ab.sh'], addedAt: '2026-12-01T10:00:00.000Z' });
    // Not in git yet: when the file was made.
    expect(scanProjectConnectors(repo, home, () => null).find((i) => i.name === 'perf')?.addedAt).toMatch(/^\d{4}-/);
    const mine = scanUserConnectors(home).find((i) => i.name === 'mine');
    expect(mine?.source).toContain('body');
  });

  it("doesn't count Claude Code's counters as a change", () => {
    const { home } = fakeHome();
    const items = scanUserConnectors(home);
    expect(inventoryHash(items.map((i) => ({ ...i, uses: (i.uses ?? 0) + 1 })))).toBe(inventoryHash(items));
  });

  it('reads folded front matter', () => {
    expect(frontMatter('---\nname: "x"\ndescription: |\n  one\n  two\n---')).toEqual({ name: 'x', description: 'one two' });
  });
});

describe('adding on this PC', () => {
  it('writes a skill for every session into ~/.claude/skills, and turns away a project it has no folder of', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'conn-add-'));
    process.env.CLAUDE_CONFIG_DIR = dir;
    try {
      const { installConnector } = await import('../src/connectorsCmd');
      const done = await installConnector({ id: 'i1', project: null, spec: { kind: 'skill', name: 'deploy', description: 'Use when deploying', body: 'Run it.' } }, null);
      expect(done.status).toBe('done');
      expect(readFileSync(join(dir, 'skills', 'deploy', 'SKILL.md'), 'utf8')).toContain('description: Use when deploying');
      const none = await installConnector({ id: 'i2', project: 'NoSuchProject', spec: { kind: 'plugin', name: 'x' } }, null);
      expect(none).toMatchObject({ status: 'failed' });
      const noClaude = await installConnector({ id: 'i3', project: null, spec: { kind: 'plugin', name: 'x' } }, null);
      expect(noClaude.detail).toMatch(/Claude Code wasn't found/);
    } finally {
      delete process.env.CLAUDE_CONFIG_DIR;
    }
  });
});

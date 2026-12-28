import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { importsIn, projectStartup, userStartup } from '../src/startup';
import { readUsage, scanStart } from '../src/transcript';

let home: string;
let repo: string;
const put = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'startup-'));
  repo = join(home, 'repos', 'garden');
  mkdirSync(repo, { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('the files a session loads at its start', () => {
  it("finds the repo's, those above it, what they import and the memory, by size only", () => {
    put(join(repo, 'CLAUDE.md'), `See @docs/style.md and \`@docs/no.md\`, mail me@example.com\n${'x'.repeat(5000)}`);
    put(join(repo, 'docs', 'style.md'), 'secret words '.repeat(20));
    put(join(repo, 'docs', 'no.md'), 'not loaded');
    put(join(repo, 'web', 'CLAUDE.md'), 'loads later');
    put(join(repo, '.claude', 'rules', 'all.md'), 'Always.');
    put(join(repo, '.claude', 'rules', 'some.md'), '---\npaths:\n  - "src/**"\n---\nOnly there.');
    put(join(home, 'repos', 'CLAUDE.md'), 'Above.');
    put(join(home, '.claude', 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'), 'memory', 'MEMORY.md'), 'a line\n'.repeat(1000));
    const files = projectStartup(repo, join(home, '.claude'), home);
    expect(files.map((f) => [f.kind, f.name, f.chars])).toEqual([
      ['project', 'CLAUDE.md', 5100],
      ['import', 'docs/style.md', 300],
      ['project', 'CLAUDE.md in repos', 100],
      ['rule', '.claude/rules/all.md', 100],
      ['memory', 'MEMORY.md', 1400],
    ]);
    expect(JSON.stringify(files)).not.toContain('secret');
  });

  it("reads AGENTS.md only without a CLAUDE.md, and the person's own files apart", () => {
    put(join(repo, 'AGENTS.md'), 'Agents.');
    put(join(home, '.claude', 'CLAUDE.md'), 'Mine.');
    expect(projectStartup(repo, join(home, '.claude'), home).map((f) => f.name)).toEqual(['AGENTS.md']);
    expect(userStartup(join(home, '.claude'), home)).toEqual([{ kind: 'personal', name: '~/.claude/CLAUDE.md', chars: 100 }]);
  });

  it('takes imports outside code only', () => {
    expect(importsIn('@README.md then @~/x.md\n```\n@no.md\n```\n`@nor.md` a@b.com')).toEqual(['README.md', '~/x.md']);
  });
});

describe('what a session started with', () => {
  const lines = [
    { type: 'attachment', attachment: { type: 'skill_listing', content: 'x'.repeat(4000) } },
    { type: 'attachment', attachment: { type: 'todo', content: 'y' } },
    { type: 'user', message: { content: 'go' } },
    { type: 'assistant', message: { id: 'a', model: 'claude-opus-5-5', content: [], usage: { input_tokens: 10, cache_creation_input_tokens: 9000, cache_read_input_tokens: 40_000, output_tokens: 5 } } },
    { type: 'assistant', message: { id: 'b', model: 'claude-opus-5-5', content: [], usage: { input_tokens: 10, cache_read_input_tokens: 90_000, output_tokens: 5 } } },
  ].map((l) => JSON.stringify(l));

  it('is its first request, with the parts Claude Code wrote down', () => {
    expect(scanStart(lines)).toEqual({ tokens: 49_010, parts: { skills: expect.closeTo(1004, -1) } });
    expect(scanStart(lines.slice(0, 3))).toBeNull();
  });

  it('is told once: by the read that first counts the session', () => {
    const file = join(home, 't.jsonl');
    writeFileSync(file, `${lines[0]}\n`);
    const first = readUsage(file, undefined)!;
    expect(first.start).toBeUndefined();
    writeFileSync(file, `${lines.join('\n')}\n`);
    const next = readUsage(file, first.offset, false, undefined, first.breakdown!.state)!;
    expect(next.start).toMatchObject({ tokens: 49_010, parts: { skills: expect.any(Number) } });
    writeFileSync(file, `${[...lines, lines[4]].join('\n')}\n`);
    expect(readUsage(file, next.offset, false, undefined, next.breakdown!.state)!.start).toBeUndefined();
  });
});

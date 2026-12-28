// The files a session here loads at its start, by name and size only (shared startup.ts): the
// person's own CLAUDE.md and rules, the repo's and those of the folders above it, what they
// import, and the project's memory. What loads later (a subfolder's CLAUDE.md, a rule for some
// paths) isn't counted. Best effort: a file that can't be read is left out.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { STARTUP_LIMITS, type StartupFile, type StartupKind } from '@agent-manager-delux/shared';
import { frontMatter } from './connectors';

const MAX_IMPORT_DEPTH = 4;
/** Claude Code loads this much of MEMORY.md. */
const MEMORY_LINES = 200;
const MEMORY_BYTES = 25_000;

const read = (file: string): string | null => {
  try {
    // Counted alike on every PC: without Windows' extra line-end characters.
    return readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
};

/** Rounded, so an inventory isn't new for a changed word. */
const size = (chars: number) => Math.max(100, Math.round(chars / 100) * 100);

/** The files a CLAUDE.md imports with @path, outside code. */
export function importsIn(text: string): string[] {
  const plain = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '');
  return [...plain.matchAll(/(?:^|\s)@((?:~\/|\.{0,2}\/)?[\w./\\-]*\w)/g)].map((m) => m[1]!);
}

class Found {
  readonly files: StartupFile[] = [];
  private readonly seen = new Set<string>();

  constructor(private readonly root: string | null, private readonly home: string) {}

  /** Inside the repo, its path there; elsewhere only its name. */
  private label(file: string): string {
    const near = this.root ? relative(this.root, file) : '';
    return near && !near.startsWith('..') && !isAbsolute(near) ? near.replace(/\\/g, '/') : basename(file);
  }

  add(kind: StartupKind, file: string, name = this.label(file), depth = 0): void {
    const key = resolve(file).toLowerCase();
    if (this.seen.has(key) || this.files.length >= STARTUP_LIMITS.files) return;
    const text = read(file);
    if (!text?.trim()) return;
    this.seen.add(key);
    this.files.push({ kind, name, chars: size(text.length) });
    if (depth >= MAX_IMPORT_DEPTH) return;
    for (const path of importsIn(text)) {
      const to = path.startsWith('~/') ? join(this.home, path.slice(2)) : resolve(dirname(file), path);
      if (/\.\w+$/.test(to) && existsSync(to)) this.add('import', to, undefined, depth + 1);
    }
  }

  rules(dir: string, kind: StartupKind, prefix: string): void {
    let names: string[];
    try {
      names = readdirSync(dir, { recursive: true }).map(String);
    } catch {
      return;
    }
    for (const n of names.filter((x) => x.endsWith('.md')).sort()) {
      const file = join(dir, n);
      const text = read(file);
      if (text && !/^---\r?\n[\s\S]*?^paths\s*:/m.test(text.split(/\r?\n---/)[0] ?? '') && !frontMatter(text).paths) this.add(kind, file, `${prefix}${n.replace(/\\/g, '/')}`);
    }
  }
}

/** What every session on this PC loads. */
export function userStartup(claudeDir: string, home = homedir()): StartupFile[] {
  const f = new Found(null, home);
  f.add('personal', join(claudeDir, 'CLAUDE.md'), '~/.claude/CLAUDE.md');
  f.rules(join(claudeDir, 'rules'), 'personal', '~/.claude/rules/');
  return f.files;
}

/** What a session in the repo loads besides. */
export function projectStartup(repo: string, claudeDir: string, home = homedir()): StartupFile[] {
  const f = new Found(repo, home);
  const own = ['CLAUDE.md', join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md'];
  for (const n of own) f.add('project', join(repo, n));
  let had = f.files.length > 0;
  // Up to the home folder, whose .claude is the person's own and counted already.
  for (let dir = dirname(repo), i = 0; i < 16 && dirname(dir) !== dir; dir = dirname(dir), i++) {
    const atHome = resolve(dir).toLowerCase() === resolve(home).toLowerCase();
    for (const n of own) if (!(atHome && n.startsWith('.claude'))) f.add('project', join(dir, n), `${n.replace(/\\/g, '/')} in ${basename(dir)}`);
    had ||= f.files.length > 0;
    if (atHome) break;
  }
  if (!had) f.add('project', join(repo, 'AGENTS.md'));
  f.rules(join(repo, '.claude', 'rules'), 'rule', '.claude/rules/');
  const memory = read(join(claudeDir, 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'), 'memory', 'MEMORY.md'));
  if (memory?.trim()) f.files.push({ kind: 'memory', name: 'MEMORY.md', chars: size(Math.min(MEMORY_BYTES, memory.split('\n').slice(0, MEMORY_LINES).join('\n').length)) });
  return f.files;
}

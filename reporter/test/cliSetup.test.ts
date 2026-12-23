import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chromeFlags, markCliSetUp } from '../src/cliSetup';

describe("the terminal Claude Code's first-run setup, marked done before a loop window opens", () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'agentctl-cli-setup-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('marks it done and keeps everything else in the file', () => {
    const file = join(dir, '.claude.json');
    writeFileSync(file, JSON.stringify({ projects: { 'c:/repo': { hasTrustDialogAccepted: true } }, userID: 'u' }));
    expect(markCliSetUp(file)).toBe(true);
    const state = JSON.parse(readFileSync(file, 'utf8'));
    expect(state).toEqual({ projects: { 'c:/repo': { hasTrustDialogAccepted: true } }, userID: 'u', hasCompletedOnboarding: true });
  });

  it('leaves a file already set up untouched', () => {
    const file = join(dir, '.claude.json');
    const before = JSON.stringify({ hasCompletedOnboarding: true, theme: 'light' });
    writeFileSync(file, before);
    expect(markCliSetUp(file)).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('turns the browser off for a loop window only where the Chrome question is still to come', () => {
    const file = join(dir, '.claude.json');
    expect(chromeFlags(file)).toEqual(['--no-chrome']);
    writeFileSync(file, '{"half":');
    expect(chromeFlags(file)).toEqual(['--no-chrome']);
    writeFileSync(file, JSON.stringify({ hasCompletedOnboarding: true }));
    expect(chromeFlags(file)).toEqual(['--no-chrome']);
    writeFileSync(file, JSON.stringify({ hasCompletedClaudeInChromeOnboarding: true }));
    expect(chromeFlags(file)).toEqual([]);
  });

  it("makes the file when there's none, and leaves one that isn't JSON alone", () => {
    const none = join(dir, 'none.json');
    expect(markCliSetUp(none)).toBe(true);
    expect(JSON.parse(readFileSync(none, 'utf8'))).toEqual({ hasCompletedOnboarding: true });
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{"half":');
    expect(markCliSetUp(broken)).toBe(false);
    expect(readFileSync(broken, 'utf8')).toBe('{"half":');
  });
});

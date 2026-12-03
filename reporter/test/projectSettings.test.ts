import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeFolderSettings } from '../src/projectSettings';

describe('project settings on a PC', () => {
  it("writes the local settings file, keeping what's in it, and leaves a broken one alone", () => {
    const dir = mkdtempSync(join(tmpdir(), 'am-ps-'));
    mkdirSync(join(dir, '.claude'));
    const file = join(dir, '.claude', 'settings.local.json');
    writeFileSync(file, JSON.stringify({ permissions: { allow: ['Read'] }, fastMode: true }));
    writeFolderSettings(dir, { project: 'Game', rev: 'r1', values: { autoCompactWindow: 150_000 } }, ['fastMode']);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ permissions: { allow: ['Read'] }, autoCompactWindow: 150_000 });

    writeFileSync(file, '{ "half": ');
    expect(() => writeFolderSettings(dir, { project: 'Game', rev: 'r2', values: {} }, [])).toThrow(/not valid JSON/);
    expect(readFileSync(file, 'utf8')).toBe('{ "half": ');

    const fresh = mkdtempSync(join(tmpdir(), 'am-ps-'));
    writeFolderSettings(fresh, { project: 'Game', rev: 'r1', values: { model: 'sonnet' } }, []);
    expect(JSON.parse(readFileSync(join(fresh, '.claude', 'settings.local.json'), 'utf8'))).toEqual({ model: 'sonnet' });
  });
});

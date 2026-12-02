import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { INSTRUCTIONS_UPDATED, INSTRUCTIONS_VERSION } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { NOTICE_MS, noticeAfterUpdate, noticeDue, noticeText, parseUpdateLog, parseVersion } from '../src/notice';

const now = new Date('2026-12-01T12:00:00.000Z');

describe('the note a self-update leaves', () => {
  it('reads the instructions version agentctl prints', () => {
    expect(parseVersion('agentctl, instructions version 12 (2026-11-30)\n')).toBe(12);
    expect(parseVersion('agentctl')).toBeNull();
  });

  it('is left only when the instructions changed', () => {
    expect(noticeAfterUpdate(13, 13, null, now)).toBeNull();
    expect(noticeAfterUpdate(12, 13, null, now)).toEqual({ from: 12, to: 13, at: now.toISOString() });
    expect(noticeAfterUpdate(null, 13, null, now)).toEqual({ from: null, to: 13, at: now.toISOString() });
  });

  it('keeps the older version of a note still showing', () => {
    const earlier = { from: 9, to: 12, at: new Date(now.getTime() - 3_600_000).toISOString() };
    expect(noticeAfterUpdate(12, 13, earlier, now)?.from).toBe(9);
    const expired = { ...earlier, at: new Date(now.getTime() - NOTICE_MS - 1).toISOString() };
    expect(noticeAfterUpdate(12, 13, expired, now)?.from).toBe(12);
  });

  it('shows once in each session, for a week', () => {
    const notice = { from: 12, to: 13, at: now.toISOString() };
    expect(noticeDue(notice, undefined, now)).toBe(true);
    expect(noticeDue(notice, notice.at, now)).toBe(false);
    expect(noticeDue(notice, 'an earlier note', now)).toBe(true);
    expect(noticeDue(notice, undefined, new Date(now.getTime() + NOTICE_MS))).toBe(false);
  });

  it('says where to read what changed when it has no log', () => {
    const text = noticeText({ from: 12, to: 13, at: now.toISOString() }, 'https://manager.example', '');
    expect(text).toContain('from instructions version 12 to version 13');
    expect(text).toContain('https://manager.example/instructions.md');
    expect(noticeText({ from: null, to: 13, at: now.toISOString() }, 'u', '')).toContain('from instructions an older version');
  });

  it("shows the update log's entries since the version the PC had, newest first", () => {
    const log = [
      "## What's new",
      '',
      '### Version 15 · 2026-12-02',
      '',
      '- Jobs. See `$MANAGER_URL/instructions.md`.',
      '',
      '### Version 14 · 2026-12-01',
      '- Statuses.',
      '',
      '### Version 13 · 2026-11-30',
      '- Old news.',
      '<!-- end of update log -->',
      '## Claude Code',
    ].join('\r\n');
    expect(parseUpdateLog(log).map((e) => [e.version, e.date])).toEqual([
      [15, '2026-12-02'],
      [14, '2026-12-01'],
      [13, '2026-11-30'],
    ]);
    const text = noticeText({ from: 13, to: 15, at: now.toISOString() }, 'https://m.test', log);
    expect(text).toContain('## Version 15 · 2026-12-02\n- Jobs. See `https://m.test/instructions.md`.');
    expect(text.indexOf('Version 15')).toBeLessThan(text.indexOf('Version 14'));
    expect(text).not.toContain('Old news');
  });

  it('starts the log in the instructions with the version agentctl reports', () => {
    const instructions = readFileSync(resolve(__dirname, '../../web/public/instructions.md'), 'utf8');
    const [newest] = parseUpdateLog(instructions);
    expect(newest).toMatchObject({ version: INSTRUCTIONS_VERSION, date: INSTRUCTIONS_UPDATED });
    expect(instructions).toContain('<!-- end of update log -->');
  });
});

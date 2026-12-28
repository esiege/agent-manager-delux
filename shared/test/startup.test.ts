import { describe, expect, it } from 'vitest';
import { projectStarts, readSessionStart, readStartupFiles, startupTooLong } from '../src/startup';

describe('session starts', () => {
  it('keeps names and sizes only, and drops what is not right', () => {
    expect(readStartupFiles([{ kind: 'project', name: ' CLAUDE.md ', chars: 258_000, text: 'no' }, { kind: 'odd', name: 'x', chars: 1 }, { kind: 'rule', name: 'y', chars: -1 }, null])).toEqual([{ kind: 'project', name: 'CLAUDE.md', chars: 258_000 }]);
    expect(readStartupFiles('x')).toEqual([]);
    expect(readSessionStart({ tokens: 49_000, parts: { skills: 6000, odd: 3 } })).toEqual({ tokens: 49_000, parts: { skills: 6000 } });
    expect(readSessionStart({ tokens: -1 })).toBeNull();
  });

  it('warns of a very long file, not of a normal one', () => {
    expect(startupTooLong({ chars: 258_000 })).toBe(true);
    expect(startupTooLong({ chars: 9000 })).toBe(false);
  });

  it("sums up a project's starts, sub-agents apart", () => {
    const s = (tokens: number, skills = 6000) => ({ tokens, parts: { skills } });
    expect(
      projectStarts([
        { project: 'Garden', start: s(49_000) },
        { project: 'garden', start: s(160_000) },
        { project: 'Garden', start: s(50_000) },
        { project: 'Garden', parentId: 'x', start: s(20_000) },
        { project: 'Garden' },
        { project: null, start: s(1) },
      ]),
    ).toEqual([
      { project: 'Garden', sub: false, count: 3, tokens: 50_000, largest: 160_000, parts: { skills: 6000 } },
      { project: 'Garden', sub: true, count: 1, tokens: 20_000, largest: 20_000, parts: { skills: 6000 } },
    ]);
  });
});

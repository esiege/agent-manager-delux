import { describe, expect, it } from 'vitest';
import { diffLines, foldDiff } from '../src/lib/diff';

describe('diffLines', () => {
  it('keeps what is the same, and marks what was taken out and put in', () => {
    expect(diffLines('a\nb\nc', 'a\nB\nc\nd')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'del', text: 'b' },
      { type: 'add', text: 'B' },
      { type: 'same', text: 'c' },
      { type: 'add', text: 'd' },
    ]);
    expect(diffLines('same', 'same').every((l) => l.type === 'same')).toBe(true);
    expect(diffLines('', 'new')).toEqual([{ type: 'del', text: '' }, { type: 'add', text: 'new' }]);
  });

  it('folds long unchanged stretches', () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
    const folded = foldDiff(diffLines(before, before.replace('line 10', 'changed')), 1);
    expect(folded).toEqual([
      { type: 'fold', count: 9 },
      { type: 'same', text: 'line 9' },
      { type: 'del', text: 'line 10' },
      { type: 'add', text: 'changed' },
      { type: 'same', text: 'line 11' },
      { type: 'fold', count: 8 },
    ]);
  });
});

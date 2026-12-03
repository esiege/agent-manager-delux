import { describe, expect, it } from 'vitest';
import { loopSummary } from '../src/loops';

describe('loopSummary', () => {
  it("takes the owner's own line first", () => {
    expect(loopSummary({ summary: 'Builds the game', instructions: 'Goal: other' })).toBe('Builds the game');
  });
  it('takes the goal, then the first line of prose, skipping headings and front matter', () => {
    expect(loopSummary({ instructions: '# Loop\nEach run:\nGoal: **Fix** the [bugs](x). Then more.' })).toBe('Fix the bugs.');
    expect(loopSummary({ instructions: '---\nname: pass\n---\n# Pass\n- Works the board in order.' })).toBe('Works the board in order.');
    expect(loopSummary({ instructions: null })).toBeNull();
  });
  it('cuts a long line at a word', () => {
    const out = loopSummary({ instructions: 'word '.repeat(60) })!;
    expect(out.length).toBeLessThanOrEqual(140);
    expect(out.endsWith('word…')).toBe(true);
  });
});

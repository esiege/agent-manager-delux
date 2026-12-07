import { describe, expect, it } from 'vitest';
import { loopPurpose, loopSummary } from '../src/loops';

describe('loopPurpose', () => {
  it("gives the person's name for the loop and their line on it", () => {
    expect(loopPurpose({ name: 'Dev loop', title: 'Dev-Optimize loop', summary: 'Finds optimizations in the dev process' })).toBe(
      `The person's name for this loop: "Dev-Optimize loop" (it runs as "Dev loop").\nWhat it's for, in the person's words: Finds optimizations in the dev process`,
    );
  });
  it('gives either one alone', () => {
    expect(loopPurpose({ name: 'Dev loop', title: 'Dev-Optimize loop' })).toBe(`The person's name for this loop: "Dev-Optimize loop" (it runs as "Dev loop").`);
    expect(loopPurpose({ name: 'Dev loop', title: null, summary: 'Builds the game' })).toBe("What it's for, in the person's words: Builds the game");
  });
  it('is null without either, or with a title that is the name itself', () => {
    expect(loopPurpose({ name: 'Dev loop' })).toBeNull();
    expect(loopPurpose({ name: 'Dev loop', title: ' Dev loop ', summary: '  ' })).toBeNull();
  });
});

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

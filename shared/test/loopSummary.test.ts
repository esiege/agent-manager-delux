import { describe, expect, it } from 'vitest';
import { LOOP_SUMMARY_TAKEN_LENGTH, loopPurpose, loopSummary } from '../src/loops';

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
    expect(loopSummary({ summary: 'Builds the game', proposedSummary: 'Mine', instructions: 'Goal: other' })).toBe('Builds the game');
  });
  it("takes its agent's proposed line before one from the instructions", () => {
    expect(loopSummary({ summary: null, proposedSummary: 'Builds the game, a region a run.', instructions: 'Goal: other' })).toBe('Builds the game, a region a run.');
  });
  it('takes the goal, then the first line of prose, skipping headings and front matter', () => {
    expect(loopSummary({ instructions: '# Loop\nEach run:\nGoal: **Fix** the [bugs](x). Then more.' })).toBe('Fix the bugs.');
    expect(loopSummary({ instructions: '---\nname: pass\n---\n# Pass\n- Works the board in order.' })).toBe('Works the board in order.');
    expect(loopSummary({ instructions: null })).toBeNull();
  });
  it('takes a whole first sentence, and cuts only a wall of text, at a word', () => {
    const sentence = `Makes development itself faster and better: the build lock and its queue, build, import and test times, the loops' skills and memory files, the task board, disk.`;
    expect(loopSummary({ instructions: `# Dev loop

${sentence} More.` })).toBe(sentence);
    const out = loopSummary({ instructions: 'word '.repeat(80) })!;
    expect(out.length).toBeLessThanOrEqual(LOOP_SUMMARY_TAKEN_LENGTH);
    expect(out.length).toBeGreaterThan(260);
    expect(out.endsWith('word…')).toBe(true);
  });
});

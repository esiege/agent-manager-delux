import { describe, expect, it } from 'vitest';
import type { Loop, LoopReview } from '@agent-manager-delux/shared';
import { reviewPrompt } from '../src/handlers/loops';

const review = { id: 'r1', by: 'owner', reviewer: 'session', facts: 'Runs: 8', findings: [], questions: [] } as unknown as LoopReview;
const loop = (more: Partial<Loop>) => ({ name: 'Dev loop', instructions: 'Each run: the morning release.', instructionsRev: 2, ...more }) as Loop;

describe('reviewPrompt', () => {
  it("sets the loop against what the person says it is for, before its instructions", () => {
    const prompt = reviewPrompt(loop({ title: 'Dev-Optimize loop', summary: 'Finds optimizations in the dev process' }), review);
    expect(prompt).toContain(`## What the person says the loop is for\nThe person's name for this loop: "Dev-Optimize loop" (it runs as "Dev loop").`);
    expect(prompt).toContain("What it's for, in the person's words: Finds optimizations in the dev process");
    expect(prompt).toContain('report that as an issue and say where the work belongs');
    expect(prompt.indexOf('What the person says')).toBeLessThan(prompt.indexOf("## The loop's instructions"));
  });
  it('says nothing of it when the person gave neither a name nor a line', () => {
    expect(reviewPrompt(loop({ title: null, summary: null }), review)).not.toContain('What the person says');
  });
});

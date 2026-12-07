import { describe, expect, it } from 'vitest';
import { runEndFrom } from '../src/runEnd';

describe("a loop run's end, read from the final message", () => {
  it('takes the last "Run:" or "Idle:" line, bold or not', () => {
    expect(runEndFrom('Fixed the glint.\n\nRun: Fixed the G5 glint; 2 tests added')).toEqual({ note: 'Fixed the G5 glint; 2 tests added', idle: false });
    expect(runEndFrom('**Run:** Nerfed the Hornbuss')).toEqual({ note: 'Nerfed the Hornbuss', idle: false });
    expect(runEndFrom('**Idle**: no new feedback')).toEqual({ note: 'no new feedback', idle: true });
    expect(runEndFrom('Run: first try\nmore work\nRun: what it really did')).toEqual({ note: 'what it really did', idle: false });
  });

  it('says "Nothing to do" for a bare Idle: line', () => {
    expect(runEndFrom('Idle:')).toEqual({ note: 'Nothing to do', idle: true });
  });

  it('ignores list items, code blocks, lowercase words and messages without one', () => {
    expect(runEndFrom('## How to check\n- Run: npm test\n- Idle: nothing')).toBeNull();
    expect(runEndFrom('```\nRun: inside a block\n```')).toBeNull();
    expect(runEndFrom('run: npm test to see it')).toBeNull();
    expect(runEndFrom('Run:')).toBeNull();
    expect(runEndFrom('All done.')).toBeNull();
    expect(runEndFrom(undefined)).toBeNull();
  });
});

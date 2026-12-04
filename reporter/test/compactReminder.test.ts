import { describe, expect, it } from 'vitest';
import { compactLoopReminder } from '../src/hook';

describe('compactLoopReminder', () => {
  const now = new Date('2026-12-04T12:00:00Z');
  it('reminds a session that ran a loop to keep reporting each run', () => {
    const text = compactLoopReminder({ loopRan: { name: 'Task loop', every: '30m', at: '2026-12-04T11:00:00Z' } }, now)!;
    expect(text).toContain('agentctl loop run "Task loop" --every 30m');
    expect(text).toContain('background job');
  });
  it('says nothing for a session with no loop, or one it ran days ago', () => {
    expect(compactLoopReminder({}, now)).toBeNull();
    expect(compactLoopReminder({ loopRan: { name: 'Old', every: null, at: '2026-11-01T00:00:00Z' } }, now)).toBeNull();
  });
});

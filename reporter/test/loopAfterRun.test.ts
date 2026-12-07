import { describe, expect, it } from 'vitest';
import { loopAfterRun } from '../src/sessions';

describe('the loop a session carries on from after its run', () => {
  const id = 'a'.repeat(32);
  const ended = Date.parse('2026-12-07T12:00:00Z');

  it('is the one it ran last, for as long as its tokens after the run count for it', () => {
    const context = { loopRan: { id, name: 'Task loop', every: '2h', at: '2026-12-07T11:00:00Z', endedAt: '2026-12-07T12:00:00Z' } };
    // Three cadences, or three hours at least, from the end of the run's request.
    expect(loopAfterRun(context, ended + 5 * 3600_000)).toEqual({ id, name: 'Task loop' });
    expect(loopAfterRun(context, ended + 7 * 3600_000)).toBeNull();
    expect(loopAfterRun({ loopRan: { ...context.loopRan, every: '20m' } }, ended + 2 * 3600_000)).toEqual({ id, name: 'Task loop' });
    expect(loopAfterRun({ loopRan: { ...context.loopRan, every: '20m' } }, ended + 4 * 3600_000)).toBeNull();
  });

  it('goes by when the run started while its request is still going, and needs the id older versions never kept', () => {
    expect(loopAfterRun({ loopRan: { id, name: 'Task loop', every: null, at: '2026-12-07T12:00:00Z' } }, ended + 3600_000)).toEqual({ id, name: 'Task loop' });
    expect(loopAfterRun({ loopRan: { name: 'Task loop', every: null, at: '2026-12-07T12:00:00Z' } }, ended)).toBeNull();
    expect(loopAfterRun({}, ended)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { cadenceNotice } from '../src/loopCadence';

const at = '2026-12-03T10:00:00.000Z';

describe('cadenceNotice', () => {
  it("prints the person's cadence at every run, as the one to schedule by", () => {
    const text = cadenceNotice({ name: 'Weapon', cadenceSeconds: 1200, cadenceBy: 'owner', cadenceChange: null });
    expect(text).toContain('Cadence: every 20 min (1200 s), set by the person. It overrides');
    expect(text).toContain('schedule the next run 20 min after this one');
    expect(text).not.toContain('LATE');
  });

  it("tells the run that sees a change to reschedule, and a late one that it's late", () => {
    const change = { seconds: 1800, fromSeconds: 3600, by: 'owner' as const, steps: [{ step: 'asked' as const, at }, { step: 'seen' as const, at }] };
    const seen = cadenceNotice({ name: 'Weapon', cadenceSeconds: 1800, cadenceBy: 'owner', cadenceChange: change });
    expect(seen).toContain('It changed from every 1 hour');
    expect(seen).toContain('agentctl loop set "Weapon" --every 30m');
    const late = cadenceNotice({ name: 'Weapon', cadenceSeconds: 1800, cadenceBy: 'owner', cadenceChange: change }, { seconds: 1800, gapSeconds: 3541, runs: 3 });
    expect(late).toContain('LATE: this run came 59 min after the last one, not 30 min (3 runs in a row)');
    expect(late).not.toContain('It changed');
  });

  it('gives the longer wait while the loop is slowed down', () => {
    const text = cadenceNotice({ name: 'Bot', cadenceSeconds: 300, cadenceBy: 'owner', cadenceChange: null, idleSlow: { seconds: 1200, runs: 4, at } });
    expect(text).toContain('schedule the next run 20 min after this one, and every 5 min again as soon as a run has work');
  });

  it("gives the agent's own cadence as it is, and asks for one when there's none", () => {
    expect(cadenceNotice({ name: 'Bot', cadenceSeconds: 3600, cadenceBy: 'agent', cadenceChange: null })).toBe('Cadence: every 1 hour (3600 s), as this loop\'s runs give it.');
    expect(cadenceNotice({ name: 'Bot', cadenceSeconds: null, cadenceChange: null })).toContain('agentctl loop set "Bot" --every <5m|30m|1h|1d>');
  });
});

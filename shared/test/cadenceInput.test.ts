import { describe, expect, it } from 'vitest';
import { parseCadenceInput } from '../src/loops';

describe('parseCadenceInput', () => {
  it('reads cadences as people type them', () => {
    expect(parseCadenceInput('20m')).toEqual({ seconds: 1200 });
    expect(parseCadenceInput('20 minutes')).toEqual({ seconds: 1200 });
    expect(parseCadenceInput('20')).toEqual({ seconds: 1200 });
    expect(parseCadenceInput('1h 30m')).toEqual({ seconds: 5400 });
    expect(parseCadenceInput('1.5 hours')).toEqual({ seconds: 5400 });
    expect(parseCadenceInput('2 days')).toEqual({ seconds: 172_800 });
  });
  it('says why when it is not one', () => {
    expect(parseCadenceInput('soon')).toHaveProperty('error');
    expect(parseCadenceInput('30s')).toEqual({ error: 'At least a minute' });
    expect(parseCadenceInput('90s')).toHaveProperty('error');
    expect(parseCadenceInput('8d')).toEqual({ error: 'At most a week' });
    expect(parseCadenceInput('5 parsecs')).toHaveProperty('error');
  });
});

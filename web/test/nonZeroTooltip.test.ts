import { describe, expect, it } from 'vitest';
import { withoutZeros } from '../src/components/NonZeroTooltip';

describe('chart tooltips without zero rows', () => {
  const point = { when: '1 PM', task: 0, boss: 0, other: 2 };
  const row = (name: string) => ({ name, dataKey: name, value: point[name as keyof typeof point], payload: point });

  it('keeps only the series that are not 0 at that spot', () => {
    expect(withoutZeros([row('task'), row('boss'), row('other')]).map((r) => r.name)).toEqual(['other']);
  });

  it('reads a stacked range as its length, and leaves nothing when every series is 0', () => {
    const stacked = { name: 'boss', dataKey: 'boss', value: [3, 3], payload: { boss: [3, 3] } };
    expect(withoutZeros([stacked])).toEqual([]);
    expect(withoutZeros(undefined)).toEqual([]);
  });
});

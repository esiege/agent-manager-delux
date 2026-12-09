import { describe, expect, it } from 'vitest';
import { formatStamp } from '../src/lib/time';

describe('formatStamp', () => {
  const now = new Date('2026-12-09T12:00:00');

  it('gives the date and time, with the year only when it is not this one', () => {
    const thisYear = formatStamp('2026-12-08T14:05:00', now);
    expect(thisYear).toMatch(/8/);
    expect(thisYear).not.toMatch(/2026/);
    expect(formatStamp('2025-03-02T09:30:00', now)).toMatch(/2025/);
  });

  it('gives nothing for a missing or broken date', () => {
    expect(formatStamp(null, now)).toBe('');
    expect(formatStamp('not a date', now)).toBe('');
  });
});

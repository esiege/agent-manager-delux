import { describe, expect, it } from 'vitest';
import { canAgentMove, feedbackIdsIn } from '../src';

describe('feedback filed as tasks', () => {
  it('finds the feedback ids a task cites, once each, in lower case', () => {
    const id = '55f94c27-78d6-4bf2-9a0b-dbb839c5fd0b';
    const body = `## Asked\n\n(Feedback ${id}) and again (Feedback ${id.toUpperCase()}); Before/after as Feedback 5758adc8 (short, so not a link).`;
    expect(feedbackIdsIn(body)).toEqual([id]);
    expect(feedbackIdsIn(null)).toEqual([]);
    expect(feedbackIdsIn(`x${id}y`)).toEqual([]);
  });

  it('lets an agent file an answered request, file it again, and close it, but not take it back', () => {
    expect(canAgentMove('planning', 'filed')).toBe(true);
    expect(canAgentMove('sent', 'filed')).toBe(true);
    expect(canAgentMove('open', 'filed')).toBe(false);
    expect(canAgentMove('filed', 'filed')).toBe(true);
    expect(canAgentMove('filed', 'closed')).toBe(true);
    expect(canAgentMove('filed', 'planning')).toBe(false);
    expect(canAgentMove('closed', 'filed')).toBe(false);
  });
});

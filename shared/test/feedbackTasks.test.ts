import { describe, expect, it } from 'vitest';
import { canAgentMove, feedbackIdsIn, feedbackStatusLabel, type FeedbackTaskLink } from '../src';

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

  it('reads Task already exists only for a filed request whose tasks were all there before it', () => {
    const link = (existing?: boolean): FeedbackTaskLink => ({ project: 'P', key: 'T-1', title: 'x', at: '2026-12-09T00:00:00Z', existing });
    expect(feedbackStatusLabel({ status: 'filed', tasks: [link(true)] })).toBe('Task already exists');
    expect(feedbackStatusLabel({ status: 'filed', tasks: [link(true), link(false)] })).toBe('Filed as task');
    expect(feedbackStatusLabel({ status: 'filed', tasks: [link()] })).toBe('Filed as task');
    expect(feedbackStatusLabel({ status: 'filed', tasks: [] })).toBe('Filed as task');
    expect(feedbackStatusLabel({ status: 'closed', tasks: [link(true)] })).toBe('Approved and closed');
  });
});

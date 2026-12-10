import { describe, expect, it } from 'vitest';
import { taskKeysInMarkdown, taskMentionsIn } from '../src';

const linked = (text: string, leading = false) => taskMentionsIn(text, { leading }).map((m) => [text.slice(m.start, m.end), m.key]);

describe('taskMentionsIn', () => {
  it('finds keys written out, in any case, not inside longer words', () => {
    expect(linked('Fixes T-12 and o-008 (see AC-01).')).toEqual([
      ['T-12', 'T-12'],
      ['o-008', 'O-008'],
      ['AC-01', 'AC-01'],
    ]);
    expect(linked('re-T-12 and T-12-ish and T-12x')).toEqual([]);
  });

  it('finds "task 1763" and a list of numbered tasks as T-<n>', () => {
    expect(linked('Done: task 1763, tasks 1690, #1688 and 1705.')).toEqual([
      ['1763', 'T-1763'],
      ['1690', 'T-1690'],
      ['#1688', 'T-1688'],
      ['1705', 'T-1705'],
    ]);
  });

  it('takes the number a list item starts with only when asked, before a colon or a dash', () => {
    expect(linked('1020: UFOs only in Las Vegas', true)).toEqual([['1020', 'T-1020']]);
    expect(linked('1020: UFOs only in Las Vegas')).toEqual([]);
    expect(linked('#1031 — The boss', true)).toEqual([['#1031', 'T-1031']]);
    expect(linked('**1037**: Debug option', true)).toEqual([['1037', 'T-1037']]);
    expect(linked('1043', true)).toEqual([['1043', 'T-1043']]);
    expect(linked('60 fps on LOW', true)).toEqual([]);
    expect(linked('1.5: a patch', true)).toEqual([]);
    expect(linked('1505: on EASY, see T-9 too', true)).toEqual([
      ['1505', 'T-1505'],
      ['T-9', 'T-9'],
    ]);
  });
});

describe('taskKeysInMarkdown', () => {
  it('reads each line, with the number a list item starts with', () => {
    const notes = [
      '## Every task in this release',
      '',
      '- 1020: UFOs only in Las Vegas',
      '* [x] 1031: The boss',
      '  1. **1037**: Debug option',
      '> - 1043: quoted',
      '1047: not a list item, so not a task',
      'Also fixes T-5 and task 12.',
    ].join('\n');
    expect(taskKeysInMarkdown(notes)).toEqual(['T-1020', 'T-1031', 'T-1037', 'T-1043', 'T-5', 'T-12']);
    expect(taskKeysInMarkdown(null)).toEqual([]);
  });
});

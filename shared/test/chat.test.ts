import { describe, expect, it } from 'vitest';
import { chatChangesIn, chatTagsIn, chatTitle } from '../src/chat';

describe('chatTagsIn', () => {
  it('finds tags, with and without labels, and skips what only looks like one', () => {
    const text = 'See [[task:T-12]] and [[loop:abc|Boss loop]], not [[story:x]] or [task:T-3].';
    expect(chatTagsIn(text).map(({ kind, id, label }) => ({ kind, id, label }))).toEqual([
      { kind: 'task', id: 'T-12', label: null },
      { kind: 'loop', id: 'abc', label: 'Boss loop' },
    ]);
    const [first] = chatTagsIn(text);
    expect(text.slice(first!.start, first!.end)).toBe('[[task:T-12]]');
  });
});

describe('chatTitle', () => {
  it('flattens and cuts the first question', () => {
    expect(chatTitle('Where\nis it?')).toBe('Where is it?');
    expect(chatTitle('x'.repeat(200))).toHaveLength(80);
  });
});

describe('chatChangesIn', () => {
  it('takes blocks out of the text, in a fence or not, closed or not', () => {
    const answer = [
      'Changed it.',
      '```',
      '[[change:loop-instructions:[[loop:abc]]]]',
      'Line one.',
      '```md',
      'kept fence',
      '```',
      '[[/change]]',
      '```',
      'And a task:',
      '[[change:task]]',
      '{"title": "Lint"}',
    ].join('\n');
    const { text, changes } = chatChangesIn(answer);
    expect(text).toBe('Changed it.\nAnd a task:');
    expect(changes).toEqual([
      { kind: 'loop-instructions', arg: 'abc', text: 'Line one.\n```md\nkept fence\n```' },
      { kind: 'task', arg: '', text: '{"title": "Lint"}' },
    ]);
  });

  it('leaves an answer with no blocks as it is', () => {
    expect(chatChangesIn('Plain.\n```\ncode\n```')).toEqual({ text: 'Plain.\n```\ncode\n```', changes: [] });
  });
});

import { describe, expect, it, vi } from 'vitest';
import { CHAT_LIMITS, chatChanges, chatChangesIn, chatFacts, chatName, chatRefs, chatTagsIn, chatTitle, chatTranscript, clipSteps, throttledText, type ChatState } from '../src/chat';
import type { Asset } from '../src/assets';
import { effortJumped } from '../src/tasks';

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

describe('asset tags', () => {
  const asset = (id: string, name: string, kind: Asset['kind'], status: Asset['status'] = 'ready') =>
    ({ id, project: 'Game', name, fileName: `${name}.png`, kind, contentType: 'image/png', bytes: 10, category: 'Key art', tags: [], notes: '', source: 'upload', status, by: 'me', createdAt: '2026-12-16T00:00:00Z', updatedAt: '2026-12-16T00:00:00Z' }) as unknown as Asset;
  const state = { project: 'Game', agents: [], loops: [], tasks: [], feedback: [], assets: [asset('a1', 'The Van', 'image'), asset('a2', 'Half done', 'audio', 'uploading')] } as unknown as ChatState;

  it('resolves a ready asset by id or name, with what to show', () => {
    expect(chatRefs('Here: [[asset:a1]] and [[asset:the van]] and [[asset:a2]]', state, 0)).toEqual([
      { kind: 'asset', id: 'a1', label: 'The Van', status: 'Key art', detail: 'The Van.png', media: 'image' },
    ]);
  });

  it('lists assets with their tags in the facts', () => {
    expect(chatFacts(state, 0)).toContain('- [[asset:a1]] "The Van" in Key art');
  });
});

describe('throttledText', () => {
  it('sends the latest text at most once a while, one at a time, and nothing after stop', async () => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      const t = throttledText(async (text) => void sent.push(text), 100);
      t.push('a');
      t.push('ab');
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual(['ab']);
      t.push('abc');
      t.push('abcd');
      await vi.advanceTimersByTimeAsync(50);
      expect(sent).toEqual(['ab']);
      await vi.advanceTimersByTimeAsync(60);
      expect(sent).toEqual(['ab', 'abcd']);
      t.push('abcde');
      await t.stop();
      await vi.advanceTimersByTimeAsync(500);
      expect(sent).toEqual(['ab', 'abcd']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('releases in chat', () => {
  const release = (id: string, version: string, at: string) =>
    ({ id, version, url: 'https://example.test/r', type: 'game', title: null, product: null, agentName: 'Lead', notes: 'Faster vans.', releasedAt: at, createdAt: at }) as unknown;
  const state = {
    project: 'Game',
    agents: [],
    loops: [],
    tasks: [],
    feedback: [],
    releases: [release('r1', '0.30.0', '2026-12-01T10:00:00Z'), release('r2', '0.31.0', '2026-12-10T10:00:00Z')],
    releaseRequest: { at: '2026-12-16T09:00:00Z', by: 'owner', task: 'T-9', taskStatus: 'doing' },
  } as unknown as ChatState;

  it('lists them newest first with their tags, and the release asked for', () => {
    const facts = chatFacts(state, 0);
    expect(facts).toContain('Requested and not out yet');
    expect(facts).toContain('[[task:T-9]] is in progress');
    expect(facts.indexOf('[[release:r2]] 0.31.0')).toBeLessThan(facts.indexOf('[[release:r1]] 0.30.0'));
  });

  it('resolves a release tag by id or version', () => {
    expect(chatRefs('[[release:r1]] and [[release:v0.31.0]]', state, 0)).toEqual([
      { kind: 'release', id: 'r1', label: '0.30.0', status: 'Game', detail: null },
      { kind: 'release', id: 'r2', label: '0.31.0', status: 'Game', detail: null },
    ]);
  });
});

describe('clipSteps', () => {
  it('keeps the latest steps, cut short, and drops what is malformed', () => {
    const many = Array.from({ length: 50 }, (_, n) => ({ n, kind: 'tool', title: 'Reading a', detail: 'x'.repeat(5000), result: null }));
    const kept = clipSteps([...many, { n: 'x' }, { n: 51, kind: 'other', title: '', detail: '' }]);
    expect(kept).toHaveLength(40);
    expect(kept[0]!.n).toBe(10);
    expect(kept[0]!.detail.length).toBe(3000);
    expect(clipSteps('nope')).toEqual([]);
  });
});

describe('effort in chat', () => {
  const state = {
    project: 'Game',
    agents: [],
    loops: [],
    feedback: [],
    tasks: [{ key: 'T-1', title: 'New background', status: 'new', points: 3, group: null, type: null, note: null }],
  } as unknown as ChatState;
  const read = (json: string) => chatChanges([{ kind: 'task', arg: '', text: json }] as never, state, { tasks: true }, () => 'x').changes[0];

  it('tells the chat each task\'s effort, and puts it on the task\'s tag', () => {
    expect(chatFacts(state, 0)).toContain('[[task:T-1]] New background (effort 3)');
    expect(chatRefs('[[task:T-1]]', state, 0)[0]).toMatchObject({ id: 'T-1', points: 3 });
  });

  it('keeps the old and new effort of a change, and the task\'s own when it stays', () => {
    expect(read('{"key": "T-1", "points": 21}')).toMatchObject({ before: { points: 3 }, fields: { points: 21 } });
    expect(read('{"key": "T-1", "priority": "high"}')).toMatchObject({ points: 3 });
    expect(read('{"title": "Another", "points": 4}')).toMatchObject({ fields: { points: 5 } });
  });

  it('knows a jump from a small step', () => {
    expect([effortJumped(3, 21), effortJumped(2, 5), effortJumped(8, 13), effortJumped(3, 5), effortJumped(21, 3), effortJumped(null, 21)]).toEqual([true, true, true, false, false, false]);
  });
});

describe('naming a chat', () => {
  it('takes the name out of a reply', () => {
    expect(chatName('**"Friends test 2 on Steam."**')).toBe('Friends test 2 on Steam');
    expect(chatName("Here's a name:\n\nTitle: [[task:T-12]] promo video")).toBe('T-12 promo video');
    expect(chatName('## [[loop:abc|Boss loop]] locks')).toBe('Boss loop locks');
    expect(chatName(' \n""')).toBeNull();
    expect(chatName('word '.repeat(60))!.length).toBeLessThanOrEqual(CHAT_LIMITS.titleLength);
  });

  it('keeps every message, and cuts only the longest when the chat is too long', () => {
    const messages = [{ role: 'user' as const, text: 'Short one' }, { role: 'agent' as const, text: `START${'x'.repeat(5000)}END` }, { role: 'user' as const, text: 'Last one' }];
    expect(chatTranscript(messages, 10_000)).toBe(`Person: Short one\n\nAgent: ${messages[1]!.text}\n\nPerson: Last one`);
    const cut = chatTranscript(messages, 1000);
    expect(cut.length).toBeLessThan(1100);
    for (const part of ['Short one', 'START', 'END', 'Last one']) expect(cut).toContain(part);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Drafts live in localStorage: a plain in-memory one stands in for the browser's.
const map = new Map<string, string>();
const store = {
  getItem: (k: string) => map.get(k) ?? null,
  setItem: (k: string, v: string) => void map.set(k, v),
  removeItem: (k: string) => void map.delete(k),
  key: (i: number) => [...map.keys()][i] ?? null,
  get length() {
    return map.size;
  },
};
(globalThis as { localStorage?: unknown }).localStorage = store;

const { readDraft, writeDraft, pruneDrafts } = await import('../src/lib/useDraft');

beforeEach(() => {
  map.clear();
  vi.useRealTimers();
});

describe('comment drafts', () => {
  it('keeps typed text per box and gives it back', () => {
    writeDraft('task.comment.a', 'half a thought');
    writeDraft('task.comment.b', 'another');
    expect(readDraft('task.comment.a')).toBe('half a thought');
    expect(readDraft('task.comment.b')).toBe('another');
    expect(readDraft('task.comment.c')).toBe('');
  });

  it('drops the draft when the box is emptied or sent', () => {
    writeDraft('loop.comment.x', 'hello');
    writeDraft('loop.comment.x', '   ');
    expect(readDraft('loop.comment.x')).toBe('');
    expect(map.size).toBe(0);
  });

  it('forgets drafts left alone for over a month', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
    writeDraft('old', 'stale');
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'));
    writeDraft('new', 'fresh');
    vi.setSystemTime(new Date('2026-12-05T00:00:00Z'));
    map.set('other.key', 'not a draft');
    pruneDrafts();
    expect(readDraft('old')).toBe('');
    expect(readDraft('new')).toBe('fresh');
    expect(map.get('other.key')).toBe('not a draft');
  });

  it('ignores a broken entry', () => {
    map.set('am.draft.bad', '{not json');
    expect(readDraft('bad')).toBe('');
  });
});

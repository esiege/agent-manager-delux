import type { Asset, YouTubeUploadInput } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { YouTubeQueue, type QueueItem } from '../src/lib/youtubeQueue';

const details = { title: 't', description: '', tags: [], privacy: 'private' as const, madeForKids: false, syntheticMedia: false };
const item = (id: string): QueueItem => ({
  id,
  name: id,
  details: { ...details, title: id },
  channelId: 'UC2',
  channel: 'Idle Flower',
  had: [],
  state: 'waiting',
});

/** A manager and a browser's storage; `tab()` is a tab of the site, so a second one is a reload. */
function site(ids: string[], fail: Record<string, string> = {}) {
  const all = new Map(ids.map((id) => [id, { id, kind: 'video', bytes: 10 } as Asset]));
  const started: YouTubeUploadInput[] = [];
  const places: string[] = [];
  const s = { saved: null as string | null, busy: false, left: new Set<string>(), onSend: (_id: string) => {} };
  const finish = (id: string) => {
    const a: Asset = { ...all.get(id)!, youtubeUpload: undefined, youtube: [{ videoId: `v-${id}`, channel: 'Idle Flower' } as never] };
    all.set(id, a);
  };
  const tab = () =>
    new YouTubeQueue({
      load: () => JSON.parse(s.saved ?? 'null'),
      save: (v) => void (s.saved = v && JSON.stringify(v)),
      assets: async () => [...all.values()],
      start: async (input) => {
        if (fail[input.id]) throw new Error(fail[input.id]);
        started.push(input);
        all.set(input.id, { ...all.get(input.id)!, youtubeUpload: { title: input.title, sent: 0, bytes: 10 } as never });
        return all.get(input.id)!;
      },
      send: async (a, _onChange, place) => {
        places.push(place);
        s.left.delete(a.id);
        s.onSend(a.id);
        await new Promise((r) => setTimeout(r, 1));
        if (s.left.has(a.id)) return 'left';
        finish(a.id);
        return 'done';
      },
      leave: (id) => void s.left.add(id),
      alone: async (fn) => {
        if (s.busy) return false;
        s.busy = true;
        await fn().finally(() => (s.busy = false));
        return true;
      },
    });
  return { tab, all, started, places, s, finish, fail };
}
const states = (q: YouTubeQueue) => q.snapshot().items.map((i) => i.state);

describe('videos in line for YouTube', () => {
  it('sends them one after another, each with its own details', async () => {
    const t = site(['a', 'b', 'c']);
    const q = t.tab();
    await q.add([item('a'), item('b'), item('c')]);
    expect(t.started.map((i) => [i.id, i.title, i.channelId])).toEqual([
      ['a', 'a', 'UC2'],
      ['b', 'b', 'UC2'],
      ['c', 'c', 'UC2'],
    ]);
    expect(t.places).toEqual(['1 of 3', '2 of 3', '3 of 3']);
    expect(states(q)).toEqual(['done', 'done', 'done']);
    q.clear();
    expect(t.s.saved).toBeNull();
  });

  it('pauses in the middle of a video, and a reload goes on with that same upload', async () => {
    const t = site(['a', 'b']);
    const q = t.tab();
    t.s.onSend = () => q.pause();
    await q.add([item('a'), item('b')]);
    expect(states(q)).toEqual(['waiting', 'waiting']);
    t.s.onSend = () => {};
    const after = t.tab();
    await after.run();
    expect(t.started).toHaveLength(1);
    await after.resume();
    expect(states(after)).toEqual(['done', 'done']);
    expect(t.started.map((i) => i.id)).toEqual(['a', 'b']);
  });

  it("doesn't upload a video twice when the site closed right as it was done", async () => {
    const t = site(['a', 'b']);
    t.s.saved = JSON.stringify({ items: [item('a'), item('b')], paused: false, problem: null });
    t.finish('a');
    const q = t.tab();
    await q.run();
    expect(t.started.map((i) => i.id)).toEqual(['b']);
    expect(states(q)).toEqual(['done', 'done']);
  });

  it('sets one bad video aside, but pauses when two in a row fail, and tries them again', async () => {
    const t = site(['a', 'b', 'c', 'd', 'e'], { a: 'Bad file' });
    const q = t.tab();
    await q.add([item('a'), item('b')]);
    expect(q.snapshot().items).toMatchObject([{ state: 'failed', error: 'Bad file' }, { state: 'done' }]);
    Object.assign(t.fail, { c: 'Used up today', d: 'Used up today' });
    await q.add([item('c'), item('d'), item('e')]);
    expect(q.snapshot()).toMatchObject({ paused: true, problem: 'Used up today', status: 'idle' });
    expect(states(q)).toEqual(['failed', 'failed', 'waiting']);
    for (const k of Object.keys(t.fail)) delete t.fail[k];
    await q.resume();
    expect(states(q)).toEqual(['done', 'done', 'done']);
  });

  it('leaves out one stopped by hand, and takes what another tab adds', async () => {
    const t = site(['a', 'b', 'c']);
    const q = t.tab();
    const other = t.tab();
    t.s.onSend = (id) => {
      if (id !== 'a') return;
      t.s.left.add('a');
      void other.add([item('c')]);
    };
    await q.add([item('a'), item('b')]);
    expect(other.snapshot().status).toBe('elsewhere');
    expect(q.snapshot().items.map((i) => [i.id, i.state])).toEqual([
      ['b', 'done'],
      ['c', 'done'],
    ]);
    expect(t.started.map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });
});

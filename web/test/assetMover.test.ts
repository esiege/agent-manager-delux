import type { Asset, AssetMoveResponse } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { AssetMover, bytesLeft, pickNext, storageSplit, toMove } from '../src/lib/assetMover';

const MB = 1024 * 1024;
const asset = (id: string, over: Partial<Asset> = {}): Asset => ({
  id, project: 'Game', name: id, fileName: `${id}.mp4`, kind: 'video', contentType: 'video/mp4', bytes: 10 * MB, category: id, tags: [], notes: '',
  source: { type: 'upload' }, status: 'ready', by: 'me', createdAt: '', updatedAt: '', storage: 'manager', ...over,
});
const old = (version: number, storage: 'manager' | 'drive', bytes: number) => ({ version, storage, bytes, fileName: 'x', contentType: 'video/mp4', by: 'me', createdAt: '' });

/** A manager that moves a file in parts of 5 MB; `fail` names files that can't be moved. */
function server(assets: Asset[], fail = new Set<string>()) {
  const all = new Map(assets.map((a) => [a.id, a]));
  const wanted: (string | null)[] = [];
  const at = { now: 0, most: 0, busy: 0, calls: 0 };
  const mover = new AssetMover({
    assets: async () => [...all.values()],
    move: async (id): Promise<AssetMoveResponse> => {
      at.calls++;
      at.most = Math.max(at.most, ++at.busy);
      await new Promise((r) => setTimeout(r, 1));
      at.busy--;
      at.now += 1000;
      if (fail.has(id)) throw new Error('Drive said no');
      const a = all.get(id)!;
      const sent = (a.moving?.sent ?? 0) + 5 * MB;
      const next: Asset = sent >= a.bytes ? { ...a, storage: 'drive', moving: undefined } : { ...a, moving: { to: 'drive', sent } };
      all.set(id, next);
      return { asset: next, done: !next.moving };
    },
    wait: async () => {},
    now: () => at.now,
    want: (to) => wanted.push(to),
    alone: async (fn) => (await fn(), true),
  });
  return { mover, all, at, wanted };
}

describe('what there is to move', () => {
  it('counts earlier versions, and what has gone of the file on its way', () => {
    const a = asset('a', { history: [old(1, 'manager', 4 * MB)], moving: { to: 'drive', sent: 3 * MB } });
    expect(bytesLeft(a, 'drive')).toBe(11 * MB);
    expect(bytesLeft(a, 'manager')).toBe(0);
    expect(bytesLeft(asset('u', { status: 'uploading' }), 'drive')).toBe(0);
    const only = asset('b', { storage: 'drive', history: [old(1, 'manager', 4 * MB)] });
    expect(toMove([a, only, asset('c', { storage: 'drive' }), asset('d', { status: 'uploading' })], 'drive').map((x) => x.id)).toEqual(['a', 'b']);
    expect(storageSplit([a, only])).toMatchObject({ files: { manager: 1, drive: 1 }, bytes: { manager: 18 * MB, drive: 10 * MB }, kinds: [{ kind: 'video', files: 2 }] });
  });

  it('never starts two files that would each make the same folder', () => {
    const [a, b, c, d] = [asset('a', { category: 'Art' }), asset('b', { category: 'art' }), asset('c', { category: 'Music' }), asset('d', { project: 'Other' })];
    expect(pickNext([b, c, d], [a], new Set())?.id).toBe('d');
    expect(pickNext([b, c], [a], new Set())).toBeNull();
    expect(pickNext([b, c], [a], new Set(['game']))?.id).toBe('c');
  });
});

describe('the mover', () => {
  it('says no speed while the files are tiny', async () => {
    const small = server(Array.from({ length: 9 }, (_, i) => asset(`s${i}`, { bytes: 1000 })));
    await small.mover.start('drive');
    expect(small.mover.snapshot().speed).toBeNull();
    const big = server(Array.from({ length: 9 }, (_, i) => asset(`b${i}`)));
    await big.mover.start('drive');
    expect(big.mover.snapshot().speed).toBeGreaterThan(0);
  });

  it('moves everything, a few at once, and forgets that it was wanted', async () => {
    const s = server(Array.from({ length: 12 }, (_, i) => asset(`f${i}`)));
    await s.mover.start('drive');
    expect(s.mover.snapshot()).toMatchObject({ status: 'done', moved: 12, waiting: 0, failed: [], running: [] });
    expect([...s.all.values()].every((a) => a.storage === 'drive')).toBe(true);
    expect(s.at.most).toBe(3);
    expect(s.wanted).toEqual(['drive', null]);
  });

  it('goes on past a file that fails, and moves it on another try', async () => {
    const fail = new Set(['f1']);
    const s = server([asset('f0'), asset('f1'), asset('f2')], fail);
    await s.mover.start('drive');
    expect(s.mover.snapshot()).toMatchObject({ status: 'done', moved: 2, failed: [{ asset: { id: 'f1' }, error: 'Drive said no' }] });
    fail.clear();
    await s.mover.start('drive');
    expect(s.mover.snapshot()).toMatchObject({ status: 'done', moved: 1, failed: [] });
  });

  it('pauses itself when file after file fails, and still wants to carry on', async () => {
    const assets = Array.from({ length: 20 }, (_, i) => asset(`f${i}`));
    const s = server(assets, new Set(assets.map((a) => a.id)));
    await s.mover.start('drive');
    expect(s.mover.snapshot().status).toBe('paused');
    expect(s.mover.snapshot().problem).toContain('Drive said no');
    expect(s.mover.snapshot().failed.length).toBeLessThan(8);
  });

  it('pauses between parts and carries on where each file was', async () => {
    const s = server([asset('f0'), asset('f1', { bytes: 40 * MB })]);
    const run = s.mover.start('drive');
    await new Promise((r) => setTimeout(r, 6));
    s.mover.pause();
    await run;
    expect(s.mover.snapshot().status).toBe('paused');
    const calls = s.at.calls;
    await s.mover.start('drive');
    expect(s.mover.snapshot().status).toBe('done');
    // 2 parts of one and 8 of the other: none went twice.
    expect(calls).toBeLessThan(10);
    expect(s.at.calls).toBe(10);
  });
});

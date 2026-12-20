import { beforeEach, describe, expect, it } from 'vitest';

// The queue keeps its changes in localStorage: a plain in-memory one stands in for the browser's.
class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}
const store = new MemoryStorage();
(globalThis as { localStorage?: unknown }).localStorage = store;

const q = await import('../src/lib/offlineQueue');

beforeEach(() => {
  store.clear();
  q.resetOfflineForTests();
});

describe('offline queue', () => {
  it('keeps a change in storage and lists it as waiting', () => {
    const kept = q.keepChange('/tasks', { title: 'Fix the jump' });
    expect(kept?.label).toBe('Save task');
    expect(kept?.detail).toBe('Fix the jump');
    expect(q.getOfflineState().items).toHaveLength(1);
    expect(JSON.parse(store.getItem('am:offlineQueue') ?? '[]')).toHaveLength(1);
  });

  it("doesn't keep changes that need their answer at once, or when switched off", () => {
    expect(q.keepChange('/keys', { name: 'x' })).toBeNull();
    expect(q.keepChange('/assets', { name: 'x' })).toBeNull();
    expect(q.canKeep('/chat/media?project=p', true)).toBe(false);
    expect(q.canKeep('/tasks/media?project=p&key=K-1', true)).toBe(true);
    q.setOfflineSettings({ enabled: false });
    expect(q.keepChange('/tasks', { title: 'x' })).toBeNull();
  });

  it('sends in order, keeps server failures as failed and moves on', async () => {
    q.keepChange('/tasks', { title: 'one' });
    q.keepChange('/tasks/delete', { id: 'two' });
    q.keepChange('/tasks', { title: 'three' });
    const seen: string[] = [];
    q.setOfflineSender(async (change) => {
      seen.push(change.detail ?? '');
      return change.detail === 'two' ? { ok: false, network: false, message: 'Not found' } : { ok: true };
    });
    await q.flushOffline();
    expect(seen).toEqual(['one', 'two', 'three']);
    const { items, sent } = q.getOfflineState();
    expect(items.map((i) => [i.detail, i.status, i.error])).toEqual([['two', 'failed', 'Not found']]);
    expect(sent.map((s) => s.detail)).toEqual(['three', 'one']);
  });

  it('stops at the first change that still can\'t reach the manager, and retries later', async () => {
    q.keepChange('/tasks', { title: 'one' });
    q.keepChange('/tasks', { title: 'two' });
    let reachable = false;
    const seen: string[] = [];
    q.setOfflineSender(async (change) => {
      seen.push(change.detail ?? '');
      return reachable ? { ok: true } : { ok: false, network: true, message: "Can't reach" };
    });
    await q.flushOffline();
    expect(seen).toEqual(['one']);
    expect(q.getOfflineState().items.map((i) => i.status)).toEqual(['waiting', 'waiting']);
    expect(q.hasWaiting()).toBe(true);
    reachable = true;
    await q.flushOffline();
    expect(q.getOfflineState().items).toHaveLength(0);
  });

  it('retries and discards failed changes on request', async () => {
    const kept = q.keepChange('/tasks', { title: 'one' })!;
    q.setOfflineSender(async () => ({ ok: false, network: false, message: 'Bad' }));
    await q.flushOffline();
    expect(q.getOfflineState().items[0]?.status).toBe('failed');
    q.setOfflineSender(async () => ({ ok: true }));
    await q.retryChange(kept.id);
    expect(q.getOfflineState().items).toHaveLength(0);

    const other = q.keepChange('/tasks', { title: 'two' })!;
    q.discardChange(other.id);
    expect(q.getOfflineState().items).toHaveLength(0);
    expect(store.getItem('am:offlineQueue')).toBeNull();
  });

  it('a change cut off mid-send waits again after a reload', () => {
    store.setItem('am:offlineQueue', JSON.stringify([{ id: 'a', path: '/tasks', label: 'Save task', queuedAt: '2026-12-19T00:00:00Z', status: 'sending', attempts: 1 }]));
    q.resetOfflineForTests();
    expect(q.getOfflineState().items[0]?.status).toBe('waiting');
  });

  it('round-trips files through base64', async () => {
    const blob = new Blob([new Uint8Array([0, 1, 2, 250, 255])], { type: 'image/png' });
    const back = q.base64ToBlob(await q.blobToBase64(blob), 'image/png');
    expect([...new Uint8Array(await back.arrayBuffer())]).toEqual([0, 1, 2, 250, 255]);
  });

  it('names paths it has no label for by their words', () => {
    expect(q.labelFor('/loops/run-now')).toBe('Loops · run now');
  });
});

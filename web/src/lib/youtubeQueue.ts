// Videos picked on the Assets tab that go to YouTube one after another, for as long as the site is
// open on any of its pages. The list is kept in the browser and the server keeps how far each video
// is, so a reload or a closed browser loses nothing: opening the site again carries on.

import type { Asset, YouTubeDetails, YouTubeUploadInput } from '@agent-manager-delux/shared';
import { useSyncExternalStore } from 'react';
import { api } from './api';
import { leaveYouTubeUpload, sendToYouTube, type SendResult } from './youtubeUpload';

const KEY = 'youtube-queue';
/** Failing in a row before it pauses itself: the day's limit or the sign-in, not one bad video. */
const GIVE_UP_AFTER = 2;

export interface QueueItem {
  id: string;
  name: string;
  details: YouTubeDetails;
  channelId: string;
  channel: string;
  /** The YouTube videos the asset had already: a new one means this is done, even if nobody heard. */
  had: string[];
  state: 'waiting' | 'done' | 'failed';
  error?: string;
}
interface Saved {
  items: QueueItem[];
  paused: boolean;
  problem: string | null;
}
export interface QueueState extends Saved {
  /** idle: nothing is being sent by this tab. elsewhere: another tab is sending. */
  status: 'idle' | 'running' | 'pausing' | 'elsewhere';
  /** The video on its way, as far as it is. */
  current: Asset | null;
}

interface Deps {
  load: () => Saved | null;
  save: (s: Saved | null) => void;
  assets: () => Promise<Asset[]>;
  start: (input: YouTubeUploadInput) => Promise<Asset>;
  send: (asset: Asset, onChange: (a: Asset) => void, place: string) => Promise<SendResult>;
  leave: (id: string) => void;
  /** Runs `fn` as the only tab sending; false when another one is. */
  alone: (fn: () => Promise<void>) => Promise<boolean>;
}

const EMPTY: Saved = { items: [], paused: false, problem: null };

export class YouTubeQueue {
  private state: QueueState;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: Deps) {
    this.state = { ...(deps.load() ?? EMPTY), status: 'idle', current: null };
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  snapshot = () => this.state;
  private set(change: Partial<QueueState>) {
    this.state = { ...this.state, ...change };
    for (const fn of this.listeners) fn();
  }
  /** Changes the saved list, as it is now: another tab may have added to it or paused it. */
  private edit(change: (s: Saved) => Saved) {
    const next = change(this.deps.load() ?? EMPTY);
    this.deps.save(next.items.length ? next : null);
    this.set(next);
  }
  /** Another tab changed the list. */
  reload = () => this.set(this.deps.load() ?? EMPTY);

  add(items: QueueItem[]): Promise<void> {
    this.edit((s) => {
      // A list that's over makes room for the new one.
      const kept = s.items.some((i) => i.state === 'waiting') ? s.items : [];
      const waiting = new Set(kept.filter((i) => i.state === 'waiting').map((i) => i.id));
      return { items: [...kept, ...items.filter((i) => !waiting.has(i.id))], paused: false, problem: null };
    });
    return this.run();
  }

  pause() {
    this.edit((s) => ({ ...s, paused: true }));
    if (this.state.status !== 'running') return;
    this.set({ status: 'pausing' });
    if (this.state.current) this.deps.leave(this.state.current.id);
  }

  /** Goes on; those that failed get another try. */
  resume(): Promise<void> {
    this.edit((s) => ({ items: s.items.map((i) => (i.state === 'failed' ? { ...i, state: 'waiting', error: undefined } : i)), paused: false, problem: null }));
    return this.run();
  }

  /** Forgets those not sent yet; one on its way is finished, unless it's paused. */
  clear() {
    const now = this.state.current?.id;
    this.edit((s) => ({ ...s, items: s.items.filter((i) => i.id === now && i.state === 'waiting') }));
  }

  /** Sends what waits. Does nothing while this tab, or another, already does. */
  async run(): Promise<void> {
    if (this.state.status === 'running' || this.state.status === 'pausing') return;
    if (this.state.paused || !this.state.items.some((i) => i.state === 'waiting')) return;
    this.set({ status: 'running' });
    const ran = await this.deps
      .alone(() => this.all())
      .catch((e: Error) => {
        this.edit((s) => ({ ...s, paused: true, problem: e.message }));
        return true;
      });
    this.set({ status: ran ? 'idle' : 'elsewhere', current: null });
  }

  private async all() {
    let inARow = 0;
    let assets: Map<string, Asset> | null = null;
    for (;;) {
      const { items, paused } = this.deps.load() ?? EMPTY;
      const item = items.find((i) => i.state === 'waiting');
      if (paused || !item) return;
      // Read again after a failure: YouTube may have got further than the answer said.
      assets ??= new Map((await this.deps.assets()).map((a) => [a.id, a]));
      let asset = assets.get(item.id);
      let result: SendResult;
      if (!asset && inARow === 0 && !items.some((i) => i.state === 'failed')) {
        asset = (assets = new Map((await this.deps.assets()).map((a) => [a.id, a]))).get(item.id);
      }
      if (!asset) result = { error: 'This video is gone from Assets' };
      else if (asset.youtube?.some((v) => v.channel === item.channel && !item.had.includes(v.videoId))) result = 'done';
      else {
        try {
          const place = `${items.filter((i) => i.state !== 'waiting').length + 1} of ${items.length}`;
          const going = asset.youtubeUpload ? asset : await this.deps.start({ id: item.id, ...item.details, channelId: item.channelId });
          this.set({ current: going });
          // Paused while it started.
          result = this.deps.load()?.paused ? 'left' : await this.deps.send(going, (a) => this.set({ current: a }), place);
        } catch (e) {
          result = { error: (e as Error).message };
        }
      }
      this.set({ current: null });
      if (result === 'left') {
        if (this.deps.load()?.paused) return;
        // Stopped by hand, in the video's own menu.
        this.edit((s) => ({ ...s, items: s.items.filter((i) => i !== s.items.find((x) => x.id === item.id && x.state === 'waiting')) }));
        assets = null;
        continue;
      }
      const error = result === 'done' ? undefined : result.error;
      inARow = error ? inARow + 1 : 0;
      if (error) assets = null;
      this.edit((s) => {
        const at = s.items.findIndex((i) => i.id === item.id && i.state === 'waiting');
        const next = s.items.map((i, n): QueueItem => (n === at ? { ...i, state: error ? 'failed' : 'done', error } : i));
        return inARow >= GIVE_UP_AFTER && next.some((i) => i.state === 'waiting') ? { items: next, paused: true, problem: error! } : { ...s, items: next };
      });
    }
  }
}

export const youtubeQueue = new YouTubeQueue({
  load: () => {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
    } catch {
      return null;
    }
  },
  save: (s) => {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  },
  assets: async () => (await api.assets()).assets,
  start: async (input) => (await api.startYouTubeUpload(input)).asset,
  send: sendToYouTube,
  leave: leaveYouTubeUpload,
  alone: async (fn) => {
    if (!navigator.locks) {
      await fn();
      return true;
    }
    return navigator.locks.request(KEY, { ifAvailable: true }, async (lock) => {
      if (!lock) return false;
      await fn();
      return true;
    });
  },
});

export const useYouTubeQueue = () => useSyncExternalStore(youtubeQueue.subscribe, youtubeQueue.snapshot);

/** Carries on with a list the site was closed or reloaded in the middle of, and hears of other tabs' changes. */
export function resumeYouTubeQueue() {
  const heard = (e: StorageEvent) => {
    if (e.key === KEY) youtubeQueue.reload();
  };
  window.addEventListener('storage', heard);
  void youtubeQueue.run();
  return () => window.removeEventListener('storage', heard);
}

// Moves every asset to one storage (Settings, "Asset storage"), a few files at once, for as long as
// the site is open on any of its pages. The server keeps how far each file is, so a pause, a
// reload or a closed browser loses nothing: opening the site again carries on.

import type { Asset, AssetKind, AssetMoveResponse, AssetStorage } from '@agent-manager-delux/shared';
import { useSyncExternalStore } from 'react';
import { api, ApiRequestError } from './api';

const AT_ONCE = 3;
const TRIES = 3;
/** Files failing in a row before it pauses itself: Drive is full or the sign-in ended, not one bad file. */
const GIVE_UP_AFTER = 4;
const SPEED_WINDOW_MS = 60_000;
/** The speed shows once parts are this big on average. */
const SPEED_FROM_BYTES = 2 * 1024 * 1024;
const WANTED_KEY = 'am-asset-move';
const LOCK = 'am-asset-move';

export const whereIs = (a: Pick<Asset, 'storage'>): AssetStorage => a.storage ?? 'manager';

/** Bytes of the asset (its earlier versions too) in each storage. */
export function bytesIn(a: Asset): Record<AssetStorage, number> {
  const out = { manager: 0, drive: 0 };
  out[whereIs(a)] += a.bytes;
  for (const v of a.history ?? []) out[v.storage] += v.bytes;
  return out;
}

export const other = (s: AssetStorage): AssetStorage => (s === 'drive' ? 'manager' : 'drive');

/** Bytes still to go to `to`, less what has gone of the file on its way. */
export function bytesLeft(a: Asset, to: AssetStorage): number {
  // An upload under way, or given up on, isn't a file yet: it doesn't move.
  if (a.status !== 'ready') return 0;
  const left = bytesIn(a)[other(to)];
  return left === 0 ? 0 : left - (a.moving?.to === to ? a.moving.sent : 0);
}

export const toMove = (assets: Asset[], to: AssetStorage) => assets.filter((a) => a.status === 'ready' && bytesIn(a)[other(to)] > 0);

export interface StorageSplit {
  files: Record<AssetStorage, number>;
  bytes: Record<AssetStorage, number>;
  kinds: { kind: AssetKind; files: number; bytes: Record<AssetStorage, number> }[];
}

export function storageSplit(assets: Asset[]): StorageSplit {
  const split: StorageSplit = { files: { manager: 0, drive: 0 }, bytes: { manager: 0, drive: 0 }, kinds: [] };
  for (const kind of ['video', 'audio', 'image', 'other'] as const) {
    const row = { kind, files: 0, bytes: { manager: 0, drive: 0 } };
    for (const a of assets) {
      if (a.kind !== kind || a.status !== 'ready') continue;
      const b = bytesIn(a);
      row.files++;
      split.files[whereIs(a)]++;
      for (const s of ['manager', 'drive'] as const) {
        row.bytes[s] += b[s];
        split.bytes[s] += b[s];
      }
    }
    if (row.files) split.kinds.push(row);
  }
  return split;
}

const projectKey = (a: Asset) => (a.project ?? '').trim().toLowerCase();
const folderKey = (a: Asset) => `${projectKey(a)}/${a.category.trim().toLowerCase()}`;

/**
 * The next file to start, or null when it has to wait for one under way. Two files never start in
 * the same folder at once, nor in a project none has reached yet: each would make the folder in
 * Drive, and there would be two.
 */
export function pickNext(queue: Asset[], running: Asset[], reached: ReadonlySet<string>): Asset | null {
  const folders = new Set(running.map(folderKey));
  const projects = new Set(running.map(projectKey));
  return queue.find((a) => !folders.has(folderKey(a)) && (reached.has(projectKey(a)) || !projects.has(projectKey(a)))) ?? null;
}

export interface MoveFailure {
  asset: Asset;
  error: string;
}

export interface MoveState {
  status: 'idle' | 'starting' | 'running' | 'pausing' | 'paused' | 'done' | 'elsewhere';
  to: AssetStorage;
  /** Every asset, as the move has left it. */
  assets: Asset[];
  running: Asset[];
  waiting: number;
  failed: MoveFailure[];
  /** Files moved, and bytes gone over, since it started. */
  moved: number;
  /** Bytes a second over the last minute; null until there's enough to say, and while the files are too small to tell. */
  speed: number | null;
  /** Why it paused by itself. */
  problem: string | null;
}

const IDLE: MoveState = { status: 'idle', to: 'drive', assets: [], running: [], waiting: 0, failed: [], moved: 0, speed: null, problem: null };

interface Deps {
  assets: () => Promise<Asset[]>;
  move: (id: string) => Promise<AssetMoveResponse>;
  wait: (ms: number) => Promise<void>;
  now: () => number;
  /** Remembers that a move is wanted, for the next time the site opens. */
  want: (to: AssetStorage | null) => void;
  /** Runs `fn` as the only tab moving files; false when another one is. */
  alone: (fn: () => Promise<void>) => Promise<boolean>;
}

export class AssetMover {
  private state = IDLE;
  private readonly listeners = new Set<() => void>();
  private all = new Map<string, Asset>();
  private queue: Asset[] = [];
  private running = new Map<string, Asset>();
  private reached = new Set<string>();
  private failed: MoveFailure[] = [];
  private inARow = 0;
  private stopping = false;
  private samples: { at: number; bytes: number }[] = [];

  constructor(private readonly deps: Deps) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  snapshot = () => this.state;

  private set(change: Partial<MoveState>) {
    this.state = { ...this.state, ...change };
    for (const fn of this.listeners) fn();
  }

  private show(change: Partial<MoveState> = {}) {
    this.set({ assets: [...this.all.values()], running: [...this.running.values()], waiting: this.queue.length, failed: this.failed, speed: this.speed(), ...change });
  }

  private speed(): number | null {
    const from = this.deps.now() - SPEED_WINDOW_MS;
    this.samples = this.samples.filter((s) => s.at >= from);
    const first = this.samples[0];
    const span = first ? this.deps.now() - first.at : 0;
    if (this.samples.length < 3 || span < 3000) return null;
    const bytes = this.samples.reduce((n, s) => n + s.bytes, 0);
    // Small files spend their time starting, not moving: by them, 50 GB would take days.
    if (bytes / this.samples.length < SPEED_FROM_BYTES) return null;
    return (bytes / span) * 1000;
  }

  /** Moves everything not in `to` there. The server moves toward what Settings has picked, so pick it first. */
  async start(to: AssetStorage): Promise<void> {
    if (['starting', 'running', 'pausing'].includes(this.state.status)) return;
    this.set({ ...IDLE, status: 'starting', to, assets: this.state.assets });
    this.deps.want(to);
    const ran = await this.deps.alone(() => this.run(to)).catch((e) => {
      this.show({ status: 'paused', problem: (e as Error).message });
      return true;
    });
    if (!ran) this.set({ status: 'elsewhere' });
  }

  /** Stops once the parts on their way have arrived. */
  pause() {
    this.deps.want(null);
    if (this.state.status !== 'running' && this.state.status !== 'starting') return;
    this.stopping = true;
    this.set({ status: 'pausing' });
  }

  private async run(to: AssetStorage) {
    this.stopping = false;
    this.failed = [];
    this.inARow = 0;
    this.samples = [];
    this.reached = new Set();
    this.running = new Map();
    const assets = await this.deps.assets();
    this.all = new Map(assets.map((a) => [a.id, a]));
    // Those part way first, then small to large: most files are over soon, and a problem shows early.
    this.queue = toMove(assets, to).sort((a, b) => Number(Boolean(b.moving)) - Number(Boolean(a.moving)) || a.bytes - b.bytes);
    if (!this.stopping) this.show({ status: 'running' });
    await new Promise<void>((finished) => {
      const fill = () => {
        while (!this.stopping && this.running.size < AT_ONCE) {
          const next = pickNext(this.queue, [...this.running.values()], this.reached);
          if (!next) break;
          this.queue = this.queue.filter((a) => a !== next);
          this.running.set(next.id, next);
          void this.one(next, to).then(() => {
            this.running.delete(next.id);
            fill();
          });
        }
        this.show();
        if (this.running.size === 0) finished();
      };
      fill();
    });
    const over = !this.stopping;
    if (over) this.deps.want(null);
    this.show({ status: over ? 'done' : 'paused' });
  }

  private async one(asset: Asset, to: AssetStorage) {
    for (let tries = 1; ; ) {
      if (this.stopping) return;
      try {
        const was = this.all.get(asset.id)!;
        const res = await this.deps.move(asset.id);
        this.all.set(asset.id, res.asset);
        this.running.set(asset.id, res.asset);
        this.samples.push({ at: this.deps.now(), bytes: Math.max(0, bytesLeft(was, to) - bytesLeft(res.asset, to)) });
        this.inARow = 0;
        if (res.done) {
          this.reached.add(projectKey(asset));
          this.show({ moved: this.state.moved + 1 });
          return;
        }
        this.show();
      } catch (e) {
        const gone = e instanceof ApiRequestError && e.status === 404;
        if (!gone && tries < TRIES) {
          tries++;
          await this.deps.wait(2000 * tries);
          continue;
        }
        this.failed = [...this.failed, { asset, error: (e as Error).message }];
        if (++this.inARow >= GIVE_UP_AFTER && !this.stopping) {
          this.stopping = true;
          this.set({ problem: `${this.inARow} files in a row couldn't be moved: ${(e as Error).message}` });
        }
        return;
      }
    }
  }
}

export const assetMover = new AssetMover({
  assets: async () => (await api.assets()).assets,
  move: (id) => api.moveAsset(id),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  want: (to) => {
    try {
      if (to) localStorage.setItem(WANTED_KEY, to);
      else localStorage.removeItem(WANTED_KEY);
    } catch {
      // Private windows may refuse: the move just won't carry on by itself.
    }
  },
  alone: async (fn) => {
    if (!navigator.locks) {
      await fn();
      return true;
    }
    return navigator.locks.request(LOCK, { ifAvailable: true }, async (lock) => {
      if (!lock) return false;
      await fn();
      return true;
    });
  },
});

export const useAssetMover = () => useSyncExternalStore(assetMover.subscribe, assetMover.snapshot);

/** Carries on a move the site was closed or reloaded in the middle of. */
export function resumeAssetMove() {
  let to: string | null = null;
  try {
    to = localStorage.getItem(WANTED_KEY);
  } catch {
    return;
  }
  if (to === 'drive' || to === 'manager') void assetMover.start(to);
}

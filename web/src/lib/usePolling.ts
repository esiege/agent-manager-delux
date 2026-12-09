// Loads data, then reloads it every `intervalMs` while the browser tab is visible (U-09).
// What each key loaded last is kept while the site is open: a page opened again shows it at once,
// marked stale, and reloads behind it. Pages that load the same thing use the same key, to share it.

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiRequestError, toRequestError } from './api';
import { notifyError } from './notify';

export interface Polled<T> {
  data: T | undefined;
  error: ApiRequestError | null;
  /** True while a request is in flight. */
  loading: boolean;
  /** When data last arrived (browser clock, ms). */
  updatedAt: number | null;
  /** The data is what an earlier visit loaded: this one's first load hasn't arrived yet. */
  stale: boolean;
  /** Reloads now. */
  refresh: () => void;
}

export interface PollOptions {
  /** null loads once (and on refresh) without polling. */
  intervalMs: number | null;
  /** Statuses shown in the page rather than as a notification, for example 404. */
  quietStatuses?: readonly number[];
}

interface Snapshot<T> {
  key: string;
  data: T | undefined;
  error: ApiRequestError | null;
  updatedAt: number | null;
  stale: boolean;
}

/** Keys kept; past this the one loaded longest ago goes. Agent, task and crash pages each have their own key. */
const CACHE_KEYS = 60;
const cache = new Map<string, { data: unknown; updatedAt: number }>();

function remember(key: string, data: unknown, updatedAt: number): void {
  cache.delete(key);
  cache.set(key, { data, updatedAt });
  if (cache.size > CACHE_KEYS) cache.delete(cache.keys().next().value!);
}

/** What `key` loaded last, if anything, as the snapshot a page starts from. */
function fromCache<T>(key: string): Snapshot<T> {
  const hit = cache.get(key);
  return hit
    ? { key, data: hit.data as T, error: null, updatedAt: hit.updatedAt, stale: true }
    : { key, data: undefined, error: null, updatedAt: null, stale: false };
}

/** Keeps data loaded outside usePolling (the Feedback tab's badge) for the pages that poll `key`. */
export function primePolling<T>(key: string, data: T): void {
  remember(key, data, Date.now());
}

/**
 * `key` identifies what is loaded: when it changes, the page shows what that key loaded last (stale), if
 * anything, and loads it again.
 * Errors show as a notification once, not on every poll, until a load succeeds again.
 * A 401 shows nothing here: the sign-in gate takes over.
 */
export function usePolling<T>(key: string, load: (signal: AbortSignal) => Promise<T>, options: PollOptions): Polled<T> {
  const { intervalMs } = options;
  const loadRef = useRef(load);
  const quietRef = useRef(options.quietStatuses);
  useEffect(() => {
    loadRef.current = load;
    quietRef.current = options.quietStatuses;
  });

  const [snapshot, setSnapshot] = useState<Snapshot<T>>(() => fromCache<T>(key));
  const [loading, setLoading] = useState(true);
  const runRef = useRef<() => void>(() => {});
  const lastErrorRef = useRef<string | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;

    const schedule = () => {
      clearTimeout(timer);
      if (intervalMs !== null && document.visibilityState === 'visible') timer = setTimeout(run, intervalMs);
    };

    async function run() {
      clearTimeout(timer);
      controller?.abort();
      const current = new AbortController();
      controller = current;
      setLoading(true);
      try {
        const data = await loadRef.current(current.signal);
        if (current.signal.aborted) return;
        lastErrorRef.current = null;
        const at = Date.now();
        remember(key, data, at);
        setSnapshot({ key, data, error: null, updatedAt: at, stale: false });
      } catch (e) {
        if (current.signal.aborted) return;
        const error = toRequestError(e);
        setSnapshot((s) => ({ ...(s.key === key ? s : fromCache<T>(key)), error }));
        const quiet = error.status === 401 || (quietRef.current?.includes(error.status) ?? false);
        if (!quiet && error.message !== lastErrorRef.current) notifyError(error);
        lastErrorRef.current = error.message;
      } finally {
        if (!current.signal.aborted) {
          setLoading(false);
          schedule();
        }
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') clearTimeout(timer);
      else if (intervalMs !== null) void run();
    };

    runRef.current = () => void run();
    void run();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [key, intervalMs]);

  const refresh = useCallback(() => runRef.current(), []);
  const current = snapshot.key === key ? snapshot : fromCache<T>(key);
  return { data: current.data, error: current.error, loading, updatedAt: current.updatedAt, stale: current.stale, refresh };
}

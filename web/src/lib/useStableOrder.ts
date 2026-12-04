import { useRef } from 'react';

/** How long an arrival counts as new: long enough for its fade-in, short enough not to replay on a page change. */
const FRESH_MS = 1500;

interface Held {
  key: string;
  order: string[];
  added: Map<string, number>;
}

/**
 * A temporary order, so a list that reloads doesn't move under you: what you've already seen keeps its place,
 * and what arrives later goes at the end (in the list's own order) and counts as fresh for a moment, to fade in.
 * A new `resetKey` (another sort, filter or tab) takes the list's own order again. Before `ready` (nothing
 * loaded yet) nothing is held, so the first load is never marked as new.
 */
export function useStableOrder<T>(list: T[], id: (item: T) => string, resetKey: string, ready: boolean): { items: T[]; isFresh: (item: T) => boolean } {
  const held = useRef<Held | null>(null);
  if (!ready) return { items: list, isFresh: () => false };

  const now = Date.now();
  let h = held.current;
  if (!h || h.key !== resetKey) {
    h = { key: resetKey, order: list.map(id), added: new Map() };
    held.current = h;
  } else {
    const known = new Set(h.order);
    for (const item of list) {
      const k = id(item);
      if (!known.has(k)) {
        h.order.push(k);
        h.added.set(k, now);
      }
    }
    for (const [k, at] of h.added) if (now - at > FRESH_MS) h.added.delete(k);
  }

  const rank = new Map(h.order.map((k, i) => [k, i]));
  const items = [...list].sort((a, b) => rank.get(id(a))! - rank.get(id(b))!);
  const added = h.added;
  return { items, isFresh: (item) => added.has(id(item)) };
}

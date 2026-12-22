import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';

/** Where a comment box keeps what you typed and haven't sent: this browser's storage, one entry per box. */
const PREFIX = 'am.draft.';
/** A draft left alone this long is dropped, so old boxes don't pile up. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

type Stored = { text: string; at: number };

function storageKey(key: string): string {
  return PREFIX + key;
}

/** The draft kept for this box, or '' when there is none (or storage is off). */
export function readDraft(key: string): string {
  try {
    const raw = localStorage.getItem(storageKey(key));
    if (!raw) return '';
    const v = JSON.parse(raw) as Partial<Stored>;
    if (typeof v.text !== 'string' || typeof v.at !== 'number' || Date.now() - v.at > KEEP_MS) {
      localStorage.removeItem(storageKey(key));
      return '';
    }
    return v.text;
  } catch {
    return '';
  }
}

/** Keeps the text for this box; an empty (or blank) text removes the draft. */
export function writeDraft(key: string, text: string): void {
  try {
    if (text.trim() === '') localStorage.removeItem(storageKey(key));
    else localStorage.setItem(storageKey(key), JSON.stringify({ text, at: Date.now() } satisfies Stored));
  } catch {
    // No storage, or it's full: the text lasts for this page.
  }
}

/** Drops drafts nobody has touched in KEEP_MS. Run once when the app starts. */
export function pruneDrafts(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX)) readDraft(k.slice(PREFIX.length));
    }
  } catch {
    // No storage: nothing to prune.
  }
}

/**
 * useState for a comment box's text that outlives a refresh or a trip to another tab: what you type is
 * kept in this browser under `key` until it's sent (set it to '' then). A different key (another task,
 * another loop) loads that box's own draft. `initial` is the text when there's no draft.
 */
export function useDraft(key: string, initial = ''): [string, (v: SetStateAction<string>) => void] {
  const [state, setState] = useState(() => ({
    key,
    text: readDraft(key) || initial,
  }));
  // The same component can be shown for another item (a new key): load that one's draft.
  let current = state;
  if (state.key !== key) {
    current = { key, text: readDraft(key) || initial };
    setState(current);
  }
  const keyRef = useRef(key);
  keyRef.current = key;
  const textRef = useRef(current.text);
  textRef.current = current.text;

  const set = useCallback((v: SetStateAction<string>) => {
    const k = keyRef.current;
    const next = typeof v === 'function' ? v(textRef.current) : v;
    textRef.current = next;
    writeDraft(k, next);
    setState({ key: k, text: next });
  }, []);

  // Another tab of the site editing the same box: follow it.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === storageKey(key)) setState({ key, text: readDraft(key) });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);

  return [current.text, set];
}

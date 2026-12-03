// Filters and sort order live in the URL so a view can be bookmarked (U-10).

import type { OnChangeFn, SortingState } from '@tanstack/react-table';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { NavigationType, useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router';

export type UrlPatch = Record<string, string | readonly string[] | null | undefined>;

/** The current query string, and a way to change several keys at once. Empty values are removed. */
export function useUrlState() {
  const [params, setParams] = useSearchParams();
  const update = useCallback(
    (patch: UrlPatch) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(patch)) {
            next.delete(key);
            if (value === null || value === undefined) continue;
            if (typeof value === 'string') {
              if (value !== '') next.set(key, value);
            } else {
              for (const v of value) if (v !== '') next.append(key, v);
            }
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  return { params, update };
}

/** "-lastSeen,name" means last seen descending, then name ascending. */
export function parseSort(value: string | null, fallback: SortingState): SortingState {
  if (value === null) return fallback;
  return value
    .split(',')
    .filter(Boolean)
    .map((part) => (part.startsWith('-') ? { id: part.slice(1), desc: true } : { id: part, desc: false }));
}

export function formatSort(sorting: SortingState): string {
  return sorting.map((s) => (s.desc ? `-${s.id}` : s.id)).join(',');
}

/** Sort state for a TanStack table, kept in the URL under `key`. */
export function useSortParam(key: string, fallback: SortingState): [SortingState, OnChangeFn<SortingState>] {
  const { params, update } = useUrlState();
  const raw = params.get(key);
  const fallbackText = formatSort(fallback);
  // Parse from the text so the array is stable between renders.
  const sorting = useMemo(() => parseSort(raw ?? fallbackText, []), [raw, fallbackText]);
  const onChange = useCallback<OnChangeFn<SortingState>>(
    (updater) => {
      const next = typeof updater === 'function' ? updater(sorting) : updater;
      const text = formatSort(next);
      update({ [key]: text === fallbackText ? null : text });
    },
    [sorting, update, key, fallbackText],
  );
  return [sorting, onChange];
}

const FILTERS_KEY = 'am:filters:';
/** Keys that point at one item rather than filter a list: a link carrying one shows that item, as sent. */
const ITEM_KEYS = ['id'];

function readSaved(pathname: string): string | null {
  try {
    return localStorage.getItem(FILTERS_KEY + pathname);
  } catch {
    return null;
  }
}

function writeSaved(pathname: string, search: string): void {
  try {
    if (search === '') localStorage.removeItem(FILTERS_KEY + pathname);
    else localStorage.setItem(FILTERS_KEY + pathname, search);
  } catch {
    // Private mode or a full disk: the filters last for this visit only.
  }
}

/**
 * Remembers each page's filters in local storage, so they're still set on the next visit.
 * A change made on the page (a replace) is saved; arriving at a page with no filters in its
 * link brings the saved ones back. A link that carries its own filters, or an item id, wins.
 */
export function useRememberedFilters(): void {
  const { pathname, search } = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const lastPathname = useRef<string | null>(null);
  useEffect(() => {
    const samePage = lastPathname.current === pathname;
    lastPathname.current = pathname;
    const params = new URLSearchParams(search);
    if (ITEM_KEYS.some((key) => params.has(key))) return;
    // A redirect (such as /blockers to /feedback) is a replace too, but not a change made on the page.
    if (navigationType === NavigationType.Replace && samePage) {
      writeSaved(pathname, params.toString());
      return;
    }
    if ([...params.keys()].length > 0) return;
    const saved = readSaved(pathname);
    if (saved) navigate({ pathname, search: `?${saved}` }, { replace: true });
  }, [pathname, search, navigationType, navigate]);
}

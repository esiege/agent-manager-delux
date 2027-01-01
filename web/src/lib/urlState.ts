// Filters and sort order live in the URL so a view can be bookmarked (U-10).

import type { OnChangeFn, SortingState } from '@tanstack/react-table';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router';
import { filterStep, searchRenamed, setSiteProject, siteProject, useRenamedProjects } from './siteProject';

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
 * The project is the whole site's, not the page's: see filterStep (lib/siteProject).
 */
export function useRememberedFilters(): void {
  const { pathname, search } = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const last = useRef<{ pathname: string; search: string } | null>(null);
  const renamed = useRenamedProjects();
  // A link from before its project was renamed.
  useEffect(() => {
    const next = searchRenamed(pathname, search, renamed);
    if (next !== null) navigate({ pathname, search: `?${next}` }, { replace: true });
  }, [pathname, search, renamed, navigate]);
  useEffect(() => {
    const prev = last.current;
    last.current = { pathname, search };
    const step = filterStep({ pathname, search, prev, navigation: navigationType, saved: readSaved(pathname), project: siteProject() });
    if (step.project !== undefined) setSiteProject(step.project);
    if (step.save !== undefined) writeSaved(pathname, step.save);
    if (step.search !== undefined) navigate({ pathname, search: step.search ? `?${step.search}` : '' }, { replace: true });
  }, [pathname, search, navigationType, navigate]);
}

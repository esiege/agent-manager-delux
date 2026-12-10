// The Tasks tab's search of descriptions: asks the API once per search (the board's own summaries
// are matched without it), every project at once.

import { searchWords, type TaskSearchHit } from '@agent-manager-delux/shared';
import { useEffect, useState } from 'react';
import { api } from './api';

export interface TaskSearchState {
  /** The hits by task id; empty until the answer comes. */
  hits: Map<string, TaskSearchHit>;
  loading: boolean;
  failed: boolean;
  /** More matched than the API sends. */
  truncated: boolean;
}

const NONE: TaskSearchState = { hits: new Map(), loading: false, failed: false, truncated: false };

/** What the API found for `q`: null with no search. */
export function useTaskSearch(q: string): TaskSearchState | null {
  const active = searchWords(q).length > 0;
  const [state, setState] = useState<{ q: string; s: TaskSearchState }>({ q: '', s: NONE });
  useEffect(() => {
    if (!active) return;
    const ac = new AbortController();
    setState({ q, s: { ...NONE, loading: true } });
    api
      .searchTasks(q, ac.signal)
      .then((res) => setState({ q, s: { hits: new Map(res.hits.map((h) => [h.id, h])), loading: false, failed: false, truncated: res.truncated } }))
      .catch(() => {
        if (!ac.signal.aborted) setState({ q, s: { ...NONE, failed: true } });
      });
    return () => ac.abort();
  }, [q, active]);
  if (!active) return null;
  // Until this search's answer starts, it's loading.
  return state.q === q ? state.s : { ...NONE, loading: true };
}

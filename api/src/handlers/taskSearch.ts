// Searching every project's tasks, descriptions too: the Tasks tab has only the summaries, and all
// the descriptions together are megabytes, so the API looks through them (taskSearch.ts in shared
// says how a search matches). Each instance keeps them for a short while, so a search typed word by
// word reads them once.

import {
  TASK_SEARCH_LIMITS,
  findWord,
  hasWords,
  searchSnippet,
  searchText,
  searchWords,
  taskSearchText,
  type TaskSearchHit,
  type TaskSearchResponse,
} from '@agent-manager-delux/shared';
import { requireOwnerOrKey } from '../auth';
import { ok, query, type Handler } from '../http';
import type { Store, TaskText } from '../store/types';

/** How long an instance reuses the descriptions it read: a task saved since shows up after this. */
const TEXTS_KEPT_MS = 30_000;

let kept: { store: Store; at: number; texts: Promise<TaskText[]> } | null = null;

function taskTexts(store: Store, now: number): Promise<TaskText[]> {
  if (kept && kept.store === store && now - kept.at < TEXTS_KEPT_MS) return kept.texts;
  const texts = store.listTaskTexts();
  kept = { store, at: now, texts };
  // A failed read isn't kept.
  texts.catch(() => {
    if (kept?.texts === texts) kept = null;
  });
  return texts;
}

/** For tests: forget the descriptions kept. */
export function forgetTaskTexts() {
  kept = null;
}

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** GET /api/v1/tasks/search?q=<words>[&project=<name>]: the tasks whose key, title, group, note or description has every word. */
export const searchTasks: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const params = query(req);
  const q = (params.get('q') ?? '').slice(0, TASK_SEARCH_LIMITS.queryLength);
  const project = params.get('project')?.trim();
  const words = searchWords(q);
  const body: TaskSearchResponse = { q, words, hits: [], truncated: false };
  if (!words.length) return ok(body);

  const texts = await taskTexts(ctx.store, ctx.now().getTime());
  const found: (TaskSearchHit & { createdAt: string })[] = [];
  for (const t of texts) {
    if (project && fold(t.project) !== fold(project)) continue;
    const short = taskSearchText(t);
    if (hasWords(short, words)) {
      found.push({ id: t.id, project: t.project, key: t.key, in: 'title', snippet: null, createdAt: t.createdAt });
      continue;
    }
    // Some words may be in the title and the rest in the description.
    if (!t.body || !hasWords(`${short} ${t.body}`, words)) continue;
    const shortText = searchText(short);
    const inBody = words.filter((w) => findWord(shortText, w) < 0);
    found.push({ id: t.id, project: t.project, key: t.key, in: 'description', snippet: searchSnippet(t.body, inBody), createdAt: t.createdAt });
  }
  found.sort((a, b) => (a.in === b.in ? 0 : a.in === 'title' ? -1 : 1) || b.createdAt.localeCompare(a.createdAt));
  body.truncated = found.length > TASK_SEARCH_LIMITS.hits;
  body.hits = found.slice(0, TASK_SEARCH_LIMITS.hits).map(({ createdAt: _at, ...hit }) => hit);
  return ok(body);
};

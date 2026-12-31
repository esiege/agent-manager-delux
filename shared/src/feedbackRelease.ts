// Which release a feedback request's change went out in, for the version tag on its panel.

import { releasedAtOf, type Feedback, type FeedbackRelease, type Release } from './contract';
import { feedbackIdsIn } from './feedback';
import { taskKeysInMarkdown } from './tasks';

const fold = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

/**
 * When the agent finished the change: the last "closed" step, if the agent closed it or worked on
 * it first (a request the person closed themselves changed nothing). Null otherwise.
 */
function finishedAt(f: Pick<Feedback, 'history' | 'agentName'>): string | null {
  const closed = [...f.history].reverse().find((s) => s.status === 'closed');
  if (!closed) return null;
  const worked = closed.by === f.agentName || f.history.some((s) => s.status === 'implementing');
  return worked ? closed.at : null;
}

const tagOf = (r: Release): FeedbackRelease => ({ id: r.id, version: r.version, product: r.product ?? null, releasedAt: releasedAtOf(r), url: r.url });

/**
 * The release each request's change is in, by request id: the first of its game's releases whose
 * notes cite it (its id, or a task it was filed as), else, for one the agent closed, the first of the
 * game's own releases (not a product's, such as a guide) out after it closed. Null: done, and its game
 * has releases, but none has it yet. Requests without a game, still in progress, or whose game has no
 * releases are left out.
 */
export function feedbackReleases(list: readonly Feedback[], releases: readonly Release[]): Record<string, FeedbackRelease | null> {
  const byGame = new Map<string, Release[]>();
  for (const r of releases) {
    if (!r.project) continue;
    const game = fold(r.project);
    byGame.set(game, [...(byGame.get(game) ?? []), r]);
  }
  for (const rs of byGame.values()) rs.sort((a, b) => releasedAtOf(a).localeCompare(releasedAtOf(b)) || a.createdAt.localeCompare(b.createdAt));
  // What each release's notes cite, read once.
  const cites = new Map<string, { ids: Set<string>; keys: Set<string> }>();
  const citesOf = (r: Release) => {
    let c = cites.get(r.id);
    if (!c) {
      c = { ids: new Set(feedbackIdsIn(r.notes)), keys: new Set(taskKeysInMarkdown(r.notes).map((k) => k.toUpperCase())) };
      cites.set(r.id, c);
    }
    return c;
  };

  const out: Record<string, FeedbackRelease | null> = {};
  for (const f of list) {
    // A comment on an artifact is done when the artifact is: no release brings it.
    if (f.artifact) continue;
    const rs = f.project ? byGame.get(fold(f.project)) : undefined;
    if (!rs?.length) continue;
    const keys = (f.tasks ?? []).filter((t) => fold(t.project) === fold(f.project)).map((t) => t.key.toUpperCase());
    const named = rs.find((r) => {
      const c = citesOf(r);
      return c.ids.has(f.id.toLowerCase()) || keys.some((k) => c.keys.has(k));
    });
    if (named) {
      out[f.id] = tagOf(named);
      continue;
    }
    if (f.status !== 'closed') continue;
    const at = finishedAt(f);
    if (!at) continue;
    // The game's own releases; a game that only releases products (a guide) takes those.
    const own = rs.filter((r) => !r.product);
    const after = (own.length ? own : rs).find((r) => releasedAtOf(r) >= at);
    out[f.id] = after ? tagOf(after) : null;
  }
  return out;
}

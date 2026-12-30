// What the Artifacts tab lists, and its filters.

import type { ArtifactRow } from '@agent-manager-delux/shared';

export const NO_PROJECT = '(no project)';

/** Hidden by the owner, or deleted on claude.ai: listed only when asked for. */
export const isOffList = (a: Pick<ArtifactRow, 'hiddenAt' | 'deletedAt'>): boolean => Boolean(a.hiddenAt || a.deletedAt);

export function filterArtifacts(all: readonly ArtifactRow[], f: { project: string | null; search: string; showHidden: boolean }): ArtifactRow[] {
  const words = f.search.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter((a) => {
    if (!f.showHidden && isOffList(a)) return false;
    if (f.project && (a.project ?? NO_PROJECT) !== f.project) return false;
    const text = [a.title, a.description, a.project, a.agentName, a.loop, ...a.mentions.map((m) => m.label)].join('\n').toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** Each project with how many artifacts it lists, by name. */
export function projectCounts(all: readonly ArtifactRow[], showHidden: boolean): { project: string; count: number }[] {
  const by = new Map<string, number>();
  for (const a of all) if (showHidden || !isOffList(a)) by.set(a.project ?? NO_PROJECT, (by.get(a.project ?? NO_PROJECT) ?? 0) + 1);
  return [...by].map(([project, count]) => ({ project, count })).sort((a, b) => a.project.localeCompare(b.project));
}

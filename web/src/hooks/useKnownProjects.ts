// The projects agents reported from in the last 30 days (GET /api/v1/projects), whether or not
// they have tasks or loops yet: so a project an agent just started in can get its first task or
// loop, and the Overview tab can say it's new.

import { NEW_PROJECT_MS, type KnownProject, type KnownProjectsResponse } from '@agent-manager-delux/shared';
import { useEffect, useMemo } from 'react';
import { api } from '../lib/api';
import { setRenamedProjects } from '../lib/siteProject';
import { usePolling } from '../lib/usePolling';

const POLL_MS = 120_000;
const load = (signal: AbortSignal) => api.knownProjects(signal);

/** The projects agents reported from lately, the most recently first seen first; [] until loaded. */
export function useKnownProjects(): KnownProject[] {
  const { data } = usePolling<KnownProjectsResponse>('known-projects', load, { intervalMs: POLL_MS });
  useEffect(() => {
    if (data?.renamed) setRenamedProjects(data.renamed);
  }, [data]);
  return useMemo(() => data?.projects ?? [], [data]);
}

/** The names in `have`, then those of `known` not among them (case ignored), in their order. */
export function withKnownProjects(have: readonly string[], known: readonly KnownProject[]): string[] {
  const seen = new Set(have.map((p) => p.toLowerCase()));
  return [...have, ...known.map((k) => k.project).filter((p) => !seen.has(p.toLowerCase()))];
}

/** The projects first seen within the last week. */
export const newProjects = (known: readonly KnownProject[], now: number): KnownProject[] => known.filter((k) => now - Date.parse(k.firstSeen) < NEW_PROJECT_MS);

/** A project dropdown's choices: those first seen within the last week on top, under "New this week", then the rest in their order. */
export function projectChoices(projects: readonly string[], known: readonly KnownProject[], now: number): string[] | { group: string; items: string[] }[] {
  const fresh = new Set(newProjects(known, now).map((k) => k.project.toLowerCase()));
  const isNew = (p: string) => fresh.has(p.toLowerCase());
  const top = projects.filter(isNew);
  const rest = projects.filter((p) => !isNew(p));
  if (!top.length || !rest.length) return [...projects];
  return [
    { group: 'New this week', items: top },
    { group: 'Other projects', items: rest },
  ];
}

/** For a project dropdown: taller than the default but within the window, with a scrollbar always in view when there are more. */
export const PROJECT_LIST = { maxDropdownHeight: 'min(420px, 40vh)', scrollAreaProps: { type: 'auto' } } as const;

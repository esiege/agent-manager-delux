// The project the whole site is filtered to, picked once in the header (components/SiteProjectPicker).
// Pages that filter by project read it from their link (?project= or ?game=), so a view can still be
// bookmarked and sent: the step below keeps that and the pick the same. A link that names a project
// switches the site to it; a link that names none gets the one picked.

import { renamedProject } from '@agent-manager-delux/shared';
import { useEffect, useSyncExternalStore } from 'react';
import { isManagerProject } from './newProject';

/** Work of no project, where a page can show just that. */
export const NO_PROJECT = '(no project)';

const KEY = 'am:project';
const RECENT_KEY = 'am:recentProjects';
const RENAMED_KEY = 'am:renamedProjects';
/** How many recent projects the picker puts on top. */
const RECENT_MAX = 4;

export interface ProjectRoute {
  /** The link's key that holds the project. */
  param: string;
  /** Keys that mean something only within one project: another project clears them. */
  drop?: readonly string[];
  /** Keys that name one item: a link with one shows it as sent, whatever the project picked. */
  items?: readonly string[];
  /** The page writes the project it fell back to in its own link, which isn't a pick. */
  fills?: true;
  /** It can show just the work of no project. */
  none?: true;
}

/** The pages that filter by the project in their link. Assets reads the pick itself. */
export const PROJECT_ROUTES: Readonly<Record<string, ProjectRoute>> = {
  '/artifacts': { param: 'project', none: true },
  // ?id= is the report shown, not an item of a filtered list.
  '/bottlenecks': { param: 'project', items: [] },
  '/chat': { param: 'project', drop: ['thread'], fills: true },
  '/connectors': { param: 'project' },
  '/feedback': { param: 'game', drop: ['loop', 'group'] },
  '/locks': { param: 'project' },
  '/loops': { param: 'project' },
  '/performance': { param: 'game', drop: ['build'] },
  '/releases': { param: 'game' },
  '/reporting': { param: 'project', none: true },
  '/retros': { param: 'project', drop: ['day'], fills: true },
  '/tasks': { param: 'project', drop: ['group', 'loop', 'assigned', 'closed', 'closer', 'topic'], items: ['id', 'task'] },
  '/tests': { param: 'project', none: true },
};

const ITEM_KEYS = ['id'];
const hasItem = (route: ProjectRoute | undefined, params: URLSearchParams) => (route?.items ?? ITEM_KEYS).some((k) => params.has(k));
const canShow = (route: ProjectRoute, project: string | null): project is string => project !== null && (project !== NO_PROJECT || route.none === true);

export interface StepInput {
  pathname: string;
  search: string;
  /** Where the site was before this, if anywhere. */
  prev: { pathname: string; search: string } | null;
  navigation: 'PUSH' | 'POP' | 'REPLACE';
  /** The page's filters as last left. */
  saved: string | null;
  project: string | null;
}

export interface Step {
  /** The site's project is now this (null: every project). */
  project?: string | null;
  /** Go on to this query string instead. */
  search?: string;
  /** Remember these as the page's filters. */
  save?: string;
}

/**
 * What to do when the address changes. A change made on the page (a replace) is saved as its filters;
 * arriving with no filters brings the saved ones back; a link with filters of its own, or an item, wins.
 */
export function filterStep({ pathname, search, prev, navigation, saved, project }: StepInput): Step {
  const route = PROJECT_ROUTES[pathname];
  const params = new URLSearchParams(search);
  // A redirect (such as /blockers to /feedback) is a replace too, but not a change made on the page.
  const changedHere = navigation === 'REPLACE' && prev?.pathname === pathname;
  const item = hasItem(route, params);
  const arrived = !changedHere && [...params.keys()].length === 0;

  if (!route) {
    if (item) return {};
    if (changedHere) return { save: params.toString() };
    return arrived && saved ? { search: saved } : {};
  }

  const named = params.get(route.param);
  if (named) {
    const step: Step = {};
    if (named !== project && !(route.fills && project === null && navigation !== 'PUSH')) step.project = named;
    if (changedHere && !item) step.save = params.toString();
    return step;
  }
  if (item) return {};

  const before = new URLSearchParams(prev?.search ?? '');
  // The page itself went back to every project (its All tile).
  if (changedHere && before.has(route.param) && !hasItem(route, before)) return { project: null, save: params.toString() };

  const next = arrived ? new URLSearchParams(saved ?? '') : new URLSearchParams(params);
  const wanted = canShow(route, project) ? project : null;
  const had = next.get(route.param);
  if (arrived && had !== wanted && !(route.fills && wanted === null)) {
    for (const key of route.drop ?? []) next.delete(key);
    next.delete(route.param);
  }
  if (wanted !== null) next.set(route.param, wanted);
  const text = next.toString();
  if (text !== params.toString()) return { search: text };
  return changedHere ? { save: text } : {};
}

/** A page's query string once another project is picked in the header; null when the page has none in its link. */
export function searchForProject(pathname: string, search: string, project: string | null): string | null {
  const route = PROJECT_ROUTES[pathname];
  if (!route) return null;
  const next = new URLSearchParams(search);
  for (const key of [...(route.items ?? ITEM_KEYS), ...(route.drop ?? []), route.param]) next.delete(key);
  if (canShow(route, project)) next.set(route.param, project);
  return next.toString();
}

/** What a page shows by its link: an item's link can name no project whatever is picked. */
export function projectOnPage(pathname: string, search: string, project: string | null): string | null {
  const route = PROJECT_ROUTES[pathname];
  if (!route) return project;
  const params = new URLSearchParams(search);
  return hasItem(route, params) ? params.get(route.param) : canShow(route, project) ? project : null;
}

// Its folder, its site and its releases each name the manager their own way.
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || s;
const letters = (s: string) => (isManagerProject(s) ? 'agentmanagerdelux' : plain(s));

/** The project as this page's data spells it ("Twisted Vanworld" for TwistedVanworld), else as it is. */
export function spelledAs(project: string | null, names: readonly string[]): string | null {
  if (project === null || names.includes(project)) return project;
  const key = letters(project);
  return names.find((n) => letters(n) === key) ?? project;
}

/** One project's count, from counts by project: the one a page would show for it (spelledAs). */
export const countIn = (counts: Readonly<Record<string, number>>, project: string): number =>
  counts[spelledAs(project, Object.keys(counts)) ?? project] ?? 0;

/** Every name once, whatever its case or spacing (the first spelling wins), A to Z.
 * The manager's own names stay apart: each can have a task board of its own. */
export function mergeProjects(...lists: readonly (readonly string[])[]): string[] {
  const seen = new Map<string, string>();
  for (const name of lists.flat()) {
    const key = plain(name);
    if (name && name !== NO_PROJECT && !seen.has(key)) seen.set(key, name);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

// ---- The pick: this window's, kept for the next visit ----

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

function load(): string | null {
  try {
    return localStorage.getItem(KEY) || null;
  } catch {
    return null;
  }
}

// ---- Projects renamed in Settings: picks, recents and links from before go to the new name ----

type Renamed = readonly { from: string; to: string }[];

function loadRenamed(): Renamed {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RENAMED_KEY) ?? '[]');
    return Array.isArray(saved) ? (saved as Renamed) : [];
  } catch {
    return [];
  }
}

let renamed: Renamed = loadRenamed();
export const useRenamedProjects = (): Renamed => useSyncExternalStore(subscribe, () => renamed);

/** The query string with a renamed project by its name now; null when it names none. */
export function searchRenamed(pathname: string, search: string, list: Renamed): string | null {
  const param = PROJECT_ROUTES[pathname]?.param;
  const params = new URLSearchParams(search);
  const named = param ? params.get(param) : null;
  if (!param || !named || renamedProject(list, named) === named) return null;
  params.set(param, renamedProject(list, named));
  return params.toString();
}

/** What the manager says was renamed (useKnownProjects). */
export function setRenamedProjects(list: Renamed): void {
  if (JSON.stringify(list) === JSON.stringify(renamed)) return;
  renamed = list;
  if (picked !== null) picked = renamedProject(list, picked);
  recent = [...new Set(recent.map((p) => renamedProject(list, p)))];
  try {
    localStorage.setItem(RENAMED_KEY, JSON.stringify(list));
    localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
    if (picked !== null) localStorage.setItem(KEY, picked);
  } catch {
    // Private mode: for this visit only.
  }
  changed();
}

let picked: string | null = load();

function loadRecent(): readonly string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    if (Array.isArray(saved) && saved.length) return saved.filter((p): p is string => typeof p === 'string');
  } catch {
    // Unreadable, or private mode: start over.
  }
  return withRecent([], picked);
}

/** The recent projects once this one is picked: it first, each once, the oldest dropped. */
export function withRecent(recent: readonly string[], project: string | null): readonly string[] {
  if (project === null || project === NO_PROJECT) return recent;
  return [project, ...recent.filter((p) => plain(p) !== plain(project))].slice(0, RECENT_MAX);
}

/** The names picked lately, latest first, and the rest in their order. */
export function splitRecent(names: readonly string[], recent: readonly string[]): { recent: string[]; rest: string[] } {
  const top = [...new Set(recent.map((p) => spelledAs(p, names)))].filter((p): p is string => p !== null && names.includes(p));
  return { recent: top, rest: names.filter((n) => !top.includes(n)) };
}

let recent: readonly string[] = loadRecent();

/** The projects picked lately in this browser, latest first. */
export const useRecentProjects = (): readonly string[] => useSyncExternalStore(subscribe, () => recent);

export const siteProject = (): string | null => picked;

export function setSiteProject(wanted: string | null): void {
  const project = wanted === null ? null : renamedProject(renamed, wanted);
  if (project === picked) return;
  picked = project;
  recent = withRecent(recent, project);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
    if (project === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, project);
  } catch {
    // Private mode: the pick lasts for this visit only.
  }
  changed();
}

/** The project picked in the header; null: every project. */
export const useSiteProject = (): string | null => useSyncExternalStore(subscribe, siteProject);

// ---- What the open page tells the picker ----

export interface PageProjects {
  /** Projects its data names, so the picker lists them even when no agent reported from them lately. */
  projects: readonly string[];
  /** A page that always shows one project: the one it shows now. */
  one?: string | null;
  /** It has work of no project to show. */
  none?: boolean;
}

const NOTHING: PageProjects = { projects: [] };
let page: PageProjects = NOTHING;
const setPage = (next: PageProjects) => {
  page = next;
  changed();
};

/** Tells the header's picker which projects this page has and, if it always shows one, which that is. */
export function usePageProjects({ projects, one, none }: PageProjects): void {
  const text = JSON.stringify({ projects, one, none });
  useEffect(() => setPage(JSON.parse(text) as PageProjects), [text]);
  useEffect(() => () => setPage(NOTHING), []);
}

export const useOpenPageProjects = (): PageProjects => useSyncExternalStore(subscribe, () => page);

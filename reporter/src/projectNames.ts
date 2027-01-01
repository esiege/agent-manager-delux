// Projects renamed in Settings (shared/src/projectNames.ts). A project is named after its folder, and
// the folder keeps its name: the heartbeat's answer says what each old name is now, and this PC goes
// by that, so orders for the project find its sessions and folder. The manager turns old names into
// new ones in what it's sent, so a PC that hasn't heard yet does no harm.

import { projectNameLookup, renamedProject, renameProjects } from '@agent-manager-delux/shared';
import { readJsonFile, writeJsonFile } from './files';
import { paths } from './paths';

type Renamed = { from: string; to: string }[];

/** Read for each name: hooks are short, and the daemon must see a change at once. */
const renamed = (): Renamed => {
  const saved = readJsonFile<{ renamed?: Renamed }>(paths.projectNames())?.renamed;
  return Array.isArray(saved) ? saved.filter((r) => typeof r?.from === 'string' && typeof r.to === 'string') : [];
};

/** Keeps what a heartbeat said; the file is left alone when it's the same. */
export function keepProjectNames(next: Renamed | undefined): void {
  if (!next || JSON.stringify(next) === JSON.stringify(renamed())) return;
  writeJsonFile(paths.projectNames(), { renamed: next });
}

/** A project by its name now. */
export const projectNow = (name: string): string => renamedProject(renamed(), name);

/** Records kept here (sessions, task folders) with their projects by their names now. */
export function projectsNow<T>(records: T): T {
  const names = renamed();
  return names.length ? renameProjects(records, projectNameLookup(names)) : records;
}

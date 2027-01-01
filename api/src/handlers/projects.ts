// Project settings: Claude Code session settings the owner sets per project. The heartbeat hands
// each PC the settings of the projects its sessions are in; agentctl writes them into the
// project's .claude/settings.local.json and says so in its next heartbeat.

import {
  checkProjectSettingValues,
  LIMITS,
  type KnownProject,
  type KnownProjectsResponse,
  type ProjectSettingsAck,
  type ProjectSettingsOrder,
  type ProjectSettingsRecord,
  type ProjectSettingsResponse,
} from '@agent-manager-delux/shared';
import { requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
import { renamedProjects } from './projectNames';

/** Projects seen this recently are offered on the page. */
const PROJECTS_SINCE_MS = 30 * 86_400_000;

/**
 * GET /api/v1/projects, as the owner: the projects agents (top-level sessions) reported from in the
 * last 30 days, whether or not they have tasks or loops yet, the most recently first seen first.
 */
export const listKnownProjects: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const since = new Date(ctx.now().getTime() - PROJECTS_SINCE_MS).toISOString();
  const by = new Map<string, KnownProject>();
  for (const a of await ctx.store.listAgentsSeenSince(since)) {
    if (a.kind !== 'claude-code' || a.parentId || !a.project) continue;
    const p = by.get(a.project) ?? { project: a.project, firstSeen: a.firstSeen, lastSeen: a.lastSeen, machines: [] };
    if (a.firstSeen < p.firstSeen) p.firstSeen = a.firstSeen;
    if (a.lastSeen > p.lastSeen) p.lastSeen = a.lastSeen;
    if (!p.machines.includes(a.machine)) p.machines.push(a.machine);
    by.set(a.project, p);
  }
  const projects = [...by.values()].map((p) => ({ ...p, machines: p.machines.sort() })).sort((a, b) => b.firstSeen.localeCompare(a.firstSeen) || a.project.localeCompare(b.project));
  const body: KnownProjectsResponse = { projects, renamed: await renamedProjects(ctx) };
  return ok(body);
};

/** GET /api/v1/projects/settings, as the owner. */
export const listProjectSettings: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const settings = await ctx.store.getProjectSettings();
  const since = new Date(ctx.now().getTime() - PROJECTS_SINCE_MS).toISOString();
  const machines = new Map<string, Set<string>>();
  const see = (project: string | null | undefined, machine: string | null | undefined) => {
    if (!project) return;
    const set = machines.get(project) ?? new Set<string>();
    if (machine) set.add(machine);
    machines.set(project, set);
  };
  for (const a of await ctx.store.listAgentsSeenSince(since)) if (a.kind === 'claude-code' && !a.parentId) see(a.project, a.machine);
  for (const l of await ctx.store.listLoops(500)) see(l.project, l.machine);
  for (const s of settings) see(s.project, null);
  const projects = [...machines].map(([project, set]) => ({ project, machines: [...set].sort() })).sort((a, b) => a.project.localeCompare(b.project));
  const body: ProjectSettingsResponse = { settings, projects };
  return ok(body);
};

/** POST /api/v1/projects/settings {"project","values"}, as the owner: replaces the project's settings. */
export const saveProjectSettings: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 16 * 1024) as { project?: unknown; values?: unknown } | null;
  const project = raw?.project;
  if (typeof project !== 'string' || !project.trim() || project.length > LIMITS.nameLength) throw new HttpError(400, 'project is required');
  const checked = checkProjectSettingValues(raw?.values);
  if (!checked.ok) throw new HttpError(400, checked.error);
  const all = await ctx.store.getProjectSettings();
  const before = all.find((r) => r.project === project);
  const record: ProjectSettingsRecord = {
    project,
    values: checked.values,
    updatedAt: ctx.now().toISOString(),
    updatedBy: owner.login,
    // What PCs wrote stays, so the page can say which have the new settings yet.
    applied: before?.applied ?? {},
  };
  await ctx.store.putProjectSettings([...all.filter((r) => r.project !== project), record]);
  return ok({ settings: record });
};

/**
 * For a heartbeat: records what the PC wrote, and gives it the settings of its sessions' projects.
 * A project whose settings were all cleared is still sent (with no values) so the PC takes its
 * old ones out of the file.
 */
export async function projectSettingsFor(ctx: Ctx, machine: string, agentIds: string[], acks: ProjectSettingsAck[] | undefined, test: boolean): Promise<ProjectSettingsOrder[]> {
  let all = await ctx.store.getProjectSettings();
  if (!all.length) return [];
  if (acks?.length && !test) {
    const at = ctx.now().toISOString();
    let changed = false;
    all = all.map((r) => {
      const ack = acks.find((a) => a.project === r.project);
      if (!ack) return r;
      changed = true;
      return { ...r, applied: { ...r.applied, [machine]: { rev: ack.rev, at, folders: ack.folders, error: ack.error } } };
    });
    if (changed) await ctx.store.putProjectSettings(all);
  }
  const projects = new Set<string>();
  for (const id of agentIds) {
    const agent = await ctx.store.getAgent(id);
    if (agent?.project) projects.add(agent.project);
  }
  return all.filter((r) => projects.has(r.project)).map((r) => ({ project: r.project, rev: r.updatedAt, values: r.values }));
}

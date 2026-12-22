// New Claude models and the PCs' Claude Code (shared/src/claudeReleases.ts). The manager reads
// Claude Code's release list from npm and its changelog from GitHub, at most once a day, when
// the Overview asks. The owner's "Update Claude Code on all PCs" is answered at each PC's next
// heartbeat with the version to move to (reporter/src/claudeUpdate.ts).

import {
  MODELS_MAX,
  NEW_MODEL_DAYS,
  RELEASES_STALE_MS,
  claudeUpdateDue,
  compareVersions,
  modelFamily,
  olderModel,
  parseChangelog,
  type ClaudeCodeMachine,
  type ClaudeCodeUpdateInput,
  type ClaudeCodeUpdateOrder,
  type ClaudeCodeUpdateRequest,
  type ClaudeCodeUpdateResponse,
  type ClaudeModelRelease,
  type ClaudeReleaseInfo,
  type ClaudeReleasesResponse,
  type HeartbeatInput,
  type PinnedLoop,
} from '@agent-manager-delux/shared';
import { requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';

export const NPM_URL = 'https://registry.npmjs.org/@anthropic-ai/claude-code';
export const CHANGELOG_URL = 'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md';
/** The changelog's start is enough: about the last 50 versions. */
const CHANGELOG_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
/** A read that failed is tried again after this long. */
const FAILED_RETRY_MS = 60 * 60_000;
/** PCs not heard from in this long aren't listed. */
const MACHINE_DAYS = 30;
/** A PC's models are those its sessions used in this long. */
const MODEL_DAYS = 7;

export type Fetch = typeof fetch;

/** Reads npm and the changelog now. Models read before are kept, so one past the changelog's start isn't lost. */
export async function readReleases(now: Date, before: ClaudeReleaseInfo | null, fetchImpl: Fetch = fetch): Promise<ClaudeReleaseInfo> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const [npmRes, logRes] = await Promise.all([
    fetchImpl(NPM_URL, { signal, headers: { accept: 'application/json' } }),
    fetchImpl(CHANGELOG_URL, { signal, headers: { range: `bytes=0-${CHANGELOG_BYTES - 1}` } }),
  ]);
  if (!npmRes.ok) throw new Error(`npm answered ${npmRes.status}`);
  if (!logRes.ok) throw new Error(`the changelog answered ${logRes.status}`);
  const npm = (await npmRes.json()) as { 'dist-tags'?: Record<string, string>; time?: Record<string, string> };
  const time = npm.time ?? {};
  const tags = npm['dist-tags'] ?? {};
  const latest = typeof tags.latest === 'string' ? tags.latest : null;
  const added: ClaudeModelRelease[] = parseChangelog(await logRes.text()).flatMap((v) =>
    v.added.map((m) => ({ id: m.id, name: m.name, claudeCode: v.version, at: time[v.version] ?? null })),
  );
  const models = [...added];
  for (const m of before?.models ?? []) if (!models.some((x) => x.id === m.id)) models.push(m);
  models.sort((a, b) => compareVersions(b.claudeCode, a.claudeCode));
  return {
    checkedAt: now.toISOString(),
    latest: latest ? { version: latest, at: time[latest] ?? null } : (before?.latest ?? null),
    stable: typeof tags.stable === 'string' ? tags.stable : (before?.stable ?? null),
    models: models.slice(0, MODELS_MAX),
  };
}

/** The stored release info, read again first when it's a day old. A failed read keeps the old one, with why. */
export async function currentReleases(ctx: Ctx, fetchImpl: Fetch = fetch): Promise<ClaudeReleaseInfo | null> {
  const before = await ctx.store.getClaudeReleases();
  const now = ctx.now();
  // A failed read is tried again an hour on, not a day: not at every look either.
  const staleMs = before?.error ? FAILED_RETRY_MS : RELEASES_STALE_MS;
  if (before && now.getTime() - Date.parse(before.checkedAt) < staleMs) return before;
  let info: ClaudeReleaseInfo;
  try {
    info = await readReleases(now, before, fetchImpl);
  } catch (e) {
    const error = (e as Error).message.slice(0, 200) || 'The read failed';
    info = { checkedAt: now.toISOString(), latest: before?.latest ?? null, stable: before?.stable ?? null, models: before?.models ?? [], error };
  }
  await ctx.store.putClaudeReleases(info);
  return info;
}

/** Models added in the last NEW_MODEL_DAYS days, newest first. */
export function newModels(info: ClaudeReleaseInfo | null, now: Date): ClaudeModelRelease[] {
  const since = now.getTime() - NEW_MODEL_DAYS * 86_400_000;
  return (info?.models ?? []).filter((m) => m.at !== null && Date.parse(m.at) >= since);
}

let fetchForTests: Fetch | null = null;
/** Tests hand in their own fetch. */
export function setReleasesFetch(f: Fetch | null) {
  fetchForTests = f;
}

/** GET /api/v1/claude-releases: new models, each PC's Claude Code and models, and loops pinned to an older model. */
export const claudeReleases: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const now = ctx.now();
  const info = await currentReleases(ctx, fetchForTests ?? fetch);
  const fresh = newModels(info, now);
  const needs = fresh.reduce<string | null>((max, m) => (max === null || compareVersions(m.claudeCode, max) > 0 ? m.claudeCode : max), null);

  const machineSince = now.getTime() - MACHINE_DAYS * 86_400_000;
  const agents = await ctx.store.listAgentsSeenSince(new Date(now.getTime() - MODEL_DAYS * 86_400_000).toISOString());
  const machines: ClaudeCodeMachine[] = (await ctx.store.listMachines())
    .filter((m) => m.kind === 'claude-code' && Date.parse(m.beatAt) >= machineSince)
    .map((m) => {
      const models = new Set<string>();
      for (const a of agents) if (a.machine === m.machine && a.kind === 'claude-code') for (const u of a.usageTotals ?? []) if (modelFamily(u.model)) models.add(u.model);
      return { machine: m.machine, beatAt: m.beatAt, claudeCode: m.claudeCode ?? null, autoUpdate: m.agentctl.autoUpdate, models: [...models].sort() };
    })
    .sort((a, b) => a.machine.localeCompare(b.machine));

  const pinnedLoops: PinnedLoop[] = [];
  for (const loop of await ctx.store.listLoops(500)) {
    const model = loop.runSettings?.model;
    if (!model || loop.kind !== 'claude-code') continue;
    const newer = fresh.find((m) => olderModel(model, m.id));
    if (newer) pinnedLoops.push({ id: loop.id, name: loop.name, project: loop.project, model, newer: newer.id });
  }

  const body: ClaudeReleasesResponse = {
    now: now.toISOString(),
    info,
    newModels: fresh,
    needs,
    request: await ctx.store.getClaudeCodeUpdateRequest(),
    machines,
    pinnedLoops,
    machineNames: await ctx.store.getMachineNames(),
  };
  return ok(body);
};

const VERSION = /^\d+\.\d+\.\d+$/;

/** POST /api/v1/claude-releases/update: every PC on an older Claude Code moves to the version given, else npm's latest. */
export const requestClaudeCodeUpdate: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (req.body.trim() ? readJson(req, 1024) : null) as ClaudeCodeUpdateInput | null;
  if (raw?.version !== undefined && (typeof raw.version !== 'string' || !VERSION.test(raw.version))) throw new HttpError(400, 'version must look like 2.1.354');
  const version = raw?.version ?? (await currentReleases(ctx, fetchForTests ?? fetch))?.latest?.version;
  if (!version) throw new HttpError(409, "The latest Claude Code version isn't known yet: npm couldn't be read. Try again in a minute");
  const request: ClaudeCodeUpdateRequest = { requestedAt: ctx.now().toISOString(), by: owner.login, version };
  await ctx.store.putClaudeCodeUpdateRequest(request);
  const body: ClaudeCodeUpdateResponse = { ok: true, request };
  return ok(body);
};

/** The heartbeat's order to update Claude Code here: asked for, this PC older, self-updates on, not already tried. */
export async function claudeCodeOrderFor(ctx: Ctx, input: HeartbeatInput): Promise<ClaudeCodeUpdateOrder | undefined> {
  if (input.test || input.kind !== 'claude-code' || !input.agentctl?.autoUpdate) return undefined;
  const request = await ctx.store.getClaudeCodeUpdateRequest();
  if (!request || !claudeUpdateDue(input.claudeCode, request, ctx.now())) return undefined;
  return { requestedAt: request.requestedAt, version: request.version };
}

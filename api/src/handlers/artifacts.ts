// The Artifacts tab (shared/src/artifacts.ts): the Claude artifacts agents' reports say they
// published (ingest.ts), the ones agentctl found in a PC's older transcripts, and those only a
// release or a feedback request links to.

import {
  ARTIFACT_LIMITS,
  artifactKey,
  artifactLinks,
  LIMITS,
  readArtifact,
  releaseNameOf,
  releasedAtOf,
  type Agent,
  type Artifact,
  type ArtifactInput,
  type ArtifactMention,
  type ArtifactRow,
  type ArtifactsResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';

interface Source {
  project: string | null;
  machine: string | null;
  agentId: string | null;
  agentName: string | null;
  loop: string | null;
}

const NO_SOURCE: Source = { project: null, machine: null, agentId: null, agentName: null, loop: null };

const keysOf = (a: ArtifactInput): string[] => [...new Set([a.slug, a.url ? artifactKey(a.url) : null].filter((k): k is string => Boolean(k)))];

/** An artifact with one more publish (or its delete) in it. The earliest publish says who made it. */
function withPublish(had: Artifact | null, a: ArtifactInput, from: Source): Artifact | null {
  const keys = keysOf(a);
  if (a.deleted) return had ? { ...had, deletedAt: a.at } : null;
  if (!a.url) return null;
  const publish = a.version ?? a.at;
  // No publishes: only the mark that the owner hid a link (hideArtifact).
  if (!had?.publishes.length) {
    return { id: had?.id ?? keys[0]!, url: a.url, keys, title: a.title ?? null, description: a.description ?? null, ...from, publishes: [publish], createdAt: a.at, updatedAt: a.at, hiddenAt: had?.hiddenAt ?? null, deletedAt: null };
  }
  const newer = a.at >= had.updatedAt;
  const first = a.at < had.createdAt || !had.agentId;
  return {
    ...had,
    keys: [...new Set([...had.keys, ...keys])],
    title: (newer ? (a.title ?? had.title) : (had.title ?? a.title)) ?? null,
    description: (newer ? (a.description ?? had.description) : (had.description ?? a.description)) ?? null,
    ...(first && from.agentId ? from : { project: had.project ?? from.project }),
    publishes: had.publishes.includes(publish) ? had.publishes : [...had.publishes, publish].slice(-ARTIFACT_LIMITS.publishes),
    createdAt: a.at < had.createdAt ? a.at : had.createdAt,
    updatedAt: newer ? a.at : had.updatedAt,
    // Published after it was deleted: it's there after all.
    deletedAt: had.deletedAt && a.at > had.deletedAt ? null : (had.deletedAt ?? null),
  };
}

async function store(ctx: Ctx, list: { artifact: ArtifactInput; from: Source }[]): Promise<number> {
  if (!list.length) return 0;
  const byKey = new Map<string, Artifact>();
  for (const a of await ctx.store.listArtifacts()) for (const k of a.keys) byKey.set(k, a);
  const changed = new Map<string, Artifact>();
  for (const { artifact, from } of list) {
    const had = keysOf(artifact).map((k) => byKey.get(k)).find(Boolean) ?? null;
    const next = withPublish(had, artifact, from);
    if (!next) continue;
    for (const k of next.keys) byKey.set(k, next);
    changed.set(next.id, next);
  }
  for (const a of changed.values()) await ctx.store.putArtifact(a);
  return changed.size;
}

/** The artifacts a report says its agent published. A sub-agent's are its session's. */
export async function storeArtifacts(ctx: Ctx, agent: Agent, artifacts: ArtifactInput[], loop: string | null): Promise<void> {
  const session = agent.parentId ? await ctx.store.getAgent(agent.parentId).catch(() => null) : agent;
  const from: Source = { project: agent.project ?? session?.project ?? null, machine: agent.machine, agentId: session?.id ?? agent.id, agentName: session?.name ?? agent.name, loop };
  await store(ctx, artifacts.map((artifact) => ({ artifact, from })));
}

/** POST /api/v1/artifacts {machine, artifacts}, with a key: publishes found in old transcripts, or one an agent names. */
export const addArtifacts: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const body = readJson(req, 512 * 1024) as { machine?: unknown; artifacts?: unknown } | null;
  if (!Array.isArray(body?.artifacts)) throw new HttpError(400, 'artifacts must be an array');
  if (body.artifacts.length > ARTIFACT_LIMITS.perPost) throw new HttpError(400, `Send at most ${ARTIFACT_LIMITS.perPost} artifacts at once`);
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const machine = text(body.machine, LIMITS.nameLength) ?? key.name;
  const now = ctx.now().toISOString();
  const agents = new Map<string, Agent | null>();
  const list: { artifact: ArtifactInput; from: Source }[] = [];
  for (const raw of body.artifacts) {
    const artifact = readArtifact(raw, now);
    if (!artifact) continue;
    const r = raw as Record<string, unknown>;
    const agentId = text(r.agentId, 300);
    if (agentId && !agents.has(agentId)) agents.set(agentId, await ctx.store.getAgent(agentId));
    const agent = agentId ? agents.get(agentId) : null;
    // The manager's own record of the session knows its project best: a folder's name is a guess.
    list.push({ artifact, from: { project: agent?.project ?? text(r.project, LIMITS.nameLength), machine: agent?.machine ?? machine, agentId: agent?.id ?? null, agentName: agent?.name ?? null, loop: null } });
  }
  return ok({ ok: true, stored: await store(ctx, list) });
};

/** GET /api/v1/artifacts: every artifact, the latest published first, with the releases and requests that link to it. */
export const listArtifacts: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const [stored, releases, feedback] = await Promise.all([ctx.store.listArtifacts(), ctx.store.listReleases(ARTIFACT_LIMITS.linked), ctx.store.listFeedbackMentioning('claude.ai/', ARTIFACT_LIMITS.linked)]);
  const byKey = new Map<string, ArtifactRow>();
  const rows: ArtifactRow[] = stored.filter((a) => a.publishes.length).map((a) => ({ ...a, mentions: [] }));
  const hidden = new Map(stored.filter((a) => !a.publishes.length).flatMap((a) => a.keys.map((k) => [k, a.hiddenAt ?? null] as const)));
  for (const row of rows) for (const k of row.keys) byKey.set(k, row);

  /** `title` names an artifact known only by this link. */
  const mention = (url: string, m: ArtifactMention, title: string | null, from: Source) => {
    const key = artifactKey(url)!;
    let row = byKey.get(key);
    if (!row) {
      row = { id: key, url, keys: [key], title, description: null, ...from, publishes: [], createdAt: m.at, updatedAt: m.at, hiddenAt: hidden.get(key) ?? null, deletedAt: null, mentions: [] };
      byKey.set(key, row);
      rows.push(row);
    } else if (!row.publishes.length) {
      // Nothing but links to go by: the first and last of them stand in for its publishes.
      if (m.at < row.createdAt) row.createdAt = m.at;
      if (m.at > row.updatedAt) row.updatedAt = m.at;
    }
    row.mentions.push(m);
  };

  for (const r of releases) {
    const from: Source = { ...NO_SOURCE, project: r.project, machine: r.machine, agentId: r.agentId, agentName: r.agentName };
    const m: ArtifactMention = { kind: 'release', id: r.id, label: `${releaseNameOf(r)} ${r.version}`, at: releasedAtOf(r) };
    const labels = new Map(r.links.flatMap((l) => artifactLinks(l.url).map((u) => [artifactKey(u), l.label] as const)));
    const main = artifactLinks(r.url)[0];
    for (const url of new Set([...artifactLinks(r.url), ...r.links.flatMap((l) => artifactLinks(l.url)), ...artifactLinks(r.notes), ...artifactLinks(r.comment)])) {
      mention(url, m, url === main ? (r.title ?? releaseNameOf(r)) : (labels.get(artifactKey(url)) ?? null), from);
    }
  }
  for (const f of feedback) {
    const from: Source = { ...NO_SOURCE, project: f.project, machine: f.machine, agentId: f.agentId, agentName: f.agentName, loop: f.loop?.name ?? null };
    for (const url of artifactLinks(f.body)) mention(url, { kind: 'feedback', id: f.id, label: f.title, at: f.createdAt, status: f.status }, f.title, from);
  }
  for (const row of rows) row.mentions.sort((a, b) => b.at.localeCompare(a.at));
  rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const body: ArtifactsResponse = { now: ctx.now().toISOString(), artifacts: rows };
  return ok(body);
};

/** POST /api/v1/artifacts/hide {"url","hidden"}, as the owner: takes one off the list, or puts it back. Its page on claude.ai stays. */
export const hideArtifact: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const body = readJson(req, 4 * 1024) as { url?: unknown; hidden?: unknown } | null;
  const url = typeof body?.url === 'string' ? artifactLinks(body.url)[0] : undefined;
  if (!url || typeof body?.hidden !== 'boolean') throw new HttpError(400, 'Send the url of an artifact, and hidden: true or false');
  const now = ctx.now().toISOString();
  const key = artifactKey(url)!;
  const had = (await ctx.store.listArtifacts()).find((a) => a.keys.includes(key));
  // One only a release or a request links to has no record: this makes one with no publishes, for the mark alone.
  const artifact: Artifact = had ?? { id: key, url, keys: [key], title: null, description: null, ...NO_SOURCE, publishes: [], createdAt: now, updatedAt: now };
  await ctx.store.putArtifact({ ...artifact, hiddenAt: body.hidden ? now : null });
  return ok({ ok: true });
};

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
  type Feedback,
  type ReleaseNotesResponse,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, publicOrigin, readJson, type Ctx, type Handler } from '../http';
import { artifactComment } from './feedback';
import { noteTexts } from './releases';
import { taskId, type TaskKeyBook } from './tasks';

interface Source {
  project: string | null;
  machine: string | null;
  agentId: string | null;
  agentName: string | null;
  loop: string | null;
  /** The project is sure, not a guess: it replaces the one listed. */
  projectKnown?: boolean;
  /** Added by hand, so not a publish when it's listed already. */
  added?: boolean;
}

const NO_SOURCE: Source = { project: null, machine: null, agentId: null, agentName: null, loop: null };

const keysOf = (a: ArtifactInput): string[] => [...new Set([a.slug, a.url ? artifactKey(a.url) : null].filter((k): k is string => Boolean(k)))];

/** An artifact with one more publish (or its delete) in it. The earliest publish says who made it. */
function withPublish(had: Artifact | null, a: ArtifactInput, { projectKnown, added, ...from }: Source): Artifact | null {
  const keys = keysOf(a);
  if (a.deleted) return had ? { ...had, deletedAt: a.at } : null;
  if (!a.url) return null;
  const publish = a.version ?? a.at;
  // No publishes: only the mark that the owner hid a link (hideArtifact).
  if (!had?.publishes.length) {
    return { id: had?.id ?? keys[0]!, url: a.url, keys, title: a.title ?? null, description: a.description ?? null, ...from, ...(had?.projectByOwner ? { project: had.project, projectByOwner: true } : {}), publishes: [publish], createdAt: a.at, updatedAt: a.at, hiddenAt: had?.hiddenAt ?? null, deletedAt: null };
  }
  const project = had.projectByOwner ? had.project : projectKnown ? (from.project ?? had.project) : (had.project ?? from.project);
  if (added) return { ...had, title: a.title ?? had.title, project };
  const newer = a.at >= had.updatedAt;
  const first = a.at < had.createdAt || !had.agentId;
  return {
    ...had,
    keys: [...new Set([...had.keys, ...keys])],
    title: (newer ? (a.title ?? had.title) : (had.title ?? a.title)) ?? null,
    description: (newer ? (a.description ?? had.description) : (had.description ?? a.description)) ?? null,
    ...(first && from.agentId ? from : {}),
    project,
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
    const project = text(r.project, LIMITS.nameLength);
    const projectKnown = r.projectKnown === true && project !== null;
    // Unless the repo itself named it, the session's record knows better than its folder's name.
    list.push({ artifact, from: { projectKnown, added: r.added === true, project: projectKnown ? project : (agent?.project ?? project), machine: agent?.machine ?? machine, agentId: agent?.id ?? null, agentName: agent?.name ?? null, loop: null } });
  }
  return ok({ ok: true, stored: await store(ctx, list) });
};

/** Every artifact, the latest published first, with the releases and requests that link to it. */
async function artifactRows(ctx: Ctx): Promise<ArtifactRow[]> {
  const [stored, releases, feedback] = await Promise.all([ctx.store.listArtifacts(), ctx.store.listReleases(ARTIFACT_LIMITS.linked), ctx.store.listFeedbackMentioning('claude.ai/', ARTIFACT_LIMITS.linked)]);
  const byKey = new Map<string, ArtifactRow>();
  const rows: ArtifactRow[] = stored.filter((a) => a.publishes.length).map((a) => ({ ...a, mentions: [] }));
  // What the owner set on ones only links tell of.
  const marks = new Map(stored.filter((a) => !a.publishes.length).flatMap((a) => a.keys.map((k) => [k, a] as const)));
  for (const row of rows) for (const k of row.keys) byKey.set(k, row);

  /** `title` names an artifact known only by this link. */
  const mention = (url: string, m: ArtifactMention, title: string | null, from: Source) => {
    const key = artifactKey(url)!;
    let row = byKey.get(key);
    if (!row) {
      const mark = marks.get(key);
      row = { id: key, url, keys: [key], title, description: null, ...from, ...(mark?.projectByOwner ? { project: mark.project, projectByOwner: true } : {}), publishes: [], createdAt: m.at, updatedAt: m.at, hiddenAt: mark?.hiddenAt ?? null, deletedAt: null, mentions: [] };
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
    // A comment on an artifact is listed as that, not as a request linking to it.
    if (f.artifact) continue;
    const from: Source = { ...NO_SOURCE, project: f.project, machine: f.machine, agentId: f.agentId, agentName: f.agentName, loop: f.loop?.name ?? null };
    for (const url of artifactLinks(f.body)) mention(url, { kind: 'feedback', id: f.id, label: f.title, at: f.createdAt, status: f.status }, f.title, from);
  }
  for (const row of rows) row.mentions.sort((a, b) => b.at.localeCompare(a.at));
  rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return rows;
}

/** GET /api/v1/artifacts: every artifact, with (for the owner) the comments on them. */
export const listArtifacts: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const artifacts = await artifactRows(ctx);
  const body: ArtifactsResponse = { now: ctx.now().toISOString(), artifacts };
  if (!req.headers.get('x-agent-manager-key')) {
    body.comments = (await ctx.store.listOwnerNotes()).filter((f) => f.artifact);
    body.tasks = await ctx.store.getTaskSummaries(body.comments.flatMap((f) => (f.tasks ?? []).map((t) => taskId(t.project, t.key))));
  }
  return ok(body);
};

/** The artifact a body names by its url, or a 400. */
function linkIn(body: { url?: unknown } | null): string {
  const url = typeof body?.url === 'string' ? artifactLinks(body.url)[0] : undefined;
  if (!url) throw new HttpError(400, 'url is required: the link of an artifact');
  return url;
}

/**
 * POST /api/v1/artifacts/edit {"url","hidden"?,"project"?}, as the owner: takes one off the list or
 * puts it back, and says which project it's for. Its page on claude.ai stays as it is.
 */
export const editArtifact: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const body = readJson(req, 4 * 1024) as { url?: unknown; hidden?: unknown; project?: unknown } | null;
  const url = linkIn(body);
  const project = typeof body?.project === 'string' ? body.project.trim().slice(0, LIMITS.nameLength) : '';
  if (typeof body?.hidden !== 'boolean' && !project) throw new HttpError(400, 'Send hidden (true or false) or a project');
  const now = ctx.now().toISOString();
  const key = artifactKey(url)!;
  const had = (await ctx.store.listArtifacts()).find((a) => a.keys.includes(key));
  // One only a release or a request links to has no record: this makes one with no publishes, for the marks alone.
  const artifact: Artifact = had ?? { id: key, url, keys: [key], title: null, description: null, ...NO_SOURCE, publishes: [], createdAt: now, updatedAt: now };
  await ctx.store.putArtifact({
    ...artifact,
    ...(typeof body?.hidden === 'boolean' ? { hiddenAt: body.hidden ? now : null } : {}),
    ...(project ? { project, projectByOwner: true } : {}),
  });
  return ok({ ok: true });
};

/** An agent seen this recently on a project can lend its key to a comment whose own session is gone. */
const PROJECT_AGENT_MS = 30 * 86_400_000;

/**
 * POST /api/v1/artifacts/comments {"url","notes":["…"],"draft"?}, as the owner: comments on an
 * artifact, each with its task to update it. "draft": true keeps them open, so pictures can be
 * attached first (then POST /feedback/respond sends each).
 */
export const addArtifactComments: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const body = readJson(req, LIMITS.reportBytes) as { url?: unknown; notes?: unknown; draft?: unknown } | null;
  const key = artifactKey(linkIn(body))!;
  const notes = noteTexts(body?.notes);
  const row = (await artifactRows(ctx)).find((a) => a.keys.includes(key));
  if (!row) throw new HttpError(404, 'That artifact is not on the Artifacts tab');
  if (!row.project) throw new HttpError(400, "This artifact has no project, so there's no board for its task: set its project first");
  const project = row.project;
  const since = new Date(ctx.now().getTime() - PROJECT_AGENT_MS).toISOString();
  const maker = row.agentId ? await ctx.store.getAgent(row.agentId) : null;
  const fallback = maker
    ? null
    : ((await ctx.store.listAgentsSeenSince(since)).filter((a) => a.project === project && !a.parentId).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))[0] ?? null);
  const about = { url: row.url, title: row.title ?? 'Untitled artifact', project, agentId: row.agentId };
  const page = `${publicOrigin(req, ctx.env)}/artifacts?id=${encodeURIComponent(row.id)}`;
  const feedback: Feedback[] = [];
  // Each sent comment gets its task: one read of the board for them all.
  const book: TaskKeyBook = new Map();
  for (const note of notes) feedback.push(await artifactComment(ctx, about, fallback, owner.login, note, page, body?.draft !== true, book));
  const res: ReleaseNotesResponse = { feedback };
  return ok(res, 201);
};

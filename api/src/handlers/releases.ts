// Releases: agents announce what they've shipped (a link, change notes and their comments) with a
// machine key. The Releases tab reads them as the owner, who can add playtest notes to one (each a
// Feedback item for the agent that sent it); agents read them too.
// Sending the same game, product and version again corrects that release instead of adding another:
// what's left out stays as it was, so an agent can fix just the notes or the date.
// A game is one name; a guide, site or roadmap that belongs to it is a product of that game.

import { createHash, randomUUID } from 'node:crypto';
import {
  isOwnerNote,
  LIMITS,
  LOOP_ID,
  maskSecrets,
  releasedAtOf,
  releaseNameOf,
  releaseTypeOf,
  RELEASE_TYPES,
  validateRelease,
  checkReleaseSettings,
  estimateIncoming,
  progressOpen,
  readReleaseProgress,
  RELEASE_PROGRESS_LIMITS,
  parseVersion,
  planRelease,
  releaseWorkMinutes,
  RELEASE_REQUEST_TASK_TITLE,
  RELEASE_WORK_SAMPLES,
  TASK_LIMITS,
  releaseSettingsFor,
  requestOpen,
  versionBump,
  taskKeysInMarkdown,
  type Agent,
  type AgentEvent,
  type Feedback,
  type IncomingRelease,
  type IncomingReleasesResponse,
  type ReleaseProgress,
  type ReleaseProgressResponse,
  type Loop,
  type PlanStory,
  type ReleasePlan,
  type ReleaseCancelResponse,
  type ReleaseRequest,
  type ReleaseRequestResponse,
  type ReleaseSettingsRecord,
  type ReleaseSettingsResponse,
  type Release,
  type ReleaseCreateResponse,
  type ReleaseLoopResponse,
  type ReleaseMoveResponse,
  type ReleaseNotesListResponse,
  type ReleaseNoteDeleteResponse,
  type ReleaseNotesResponse,
  type ReleaseScreenshot,
  type ReleasesResponse,
  type ReleaseTask,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { releaseInstructionsOf } from './releaseInstructions';
import { needDrive, newUpload, startUpload, withUploads } from './releaseUpload';
import { HttpError, fail, ok, publicOrigin, query, readJson, type Ctx, type Handler } from '../http';
import type { MediaStore } from '../store/media';
import { dropMedia, fileName, looksLike, moveReleaseNotes, parseRange, playtestNote } from './feedback';
import { postOwnerComment } from './loops';
import { preview, queueMessage, whyNoMessages } from './messages';
import { postComment, projectOf, taskProjectId } from './taskProjects';
import { dropNoteTask } from './feedbackTasks';
import { addOwnerTask, finishTask, taskId, taskPage, type TaskKeyBook } from './tasks';

const MAX_RELEASES = 500;
const DEFAULT_RELEASES = 200;
/** The most tasks GET /releases?tasks=1 looks up: the newest releases' first. */
const MAX_NAMED_TASKS = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
const ownerOf = (project: string | null, agentName: string) => fold(project ?? `agent:${agentName}`);

/** One release per game (or agent, without one), product and version, whatever their case. */
export function releaseId(project: string | null, agentName: string, version: string, product?: string | null): string {
  const of = fold(product) ? `\nproduct:${fold(product)}` : '';
  return createHash('sha256').update(`${ownerOf(project, agentName)}\n${fold(version)}${of}`).digest('hex').slice(0, 32);
}

/**
 * The release with this game, product and version. Usually the one with their id; a release that
 * was moved to another game or product kept its old id, so look through them all for it too.
 */
async function findRelease(ctx: Ctx, project: string | null, agentName: string, version: string, product: string | null): Promise<Release | null> {
  const same = (r: Release) => ownerOf(r.project, r.agentName) === ownerOf(project, agentName) && fold(r.product) === fold(product) && fold(r.version) === fold(version);
  const direct = await ctx.store.getRelease(releaseId(project, agentName, version, product));
  if (direct && same(direct)) return direct;
  return (await ctx.store.listReleases(MAX_RELEASES)).find(same) ?? null;
}

export function releasePage(origin: string, id: string): string {
  return `${origin}/releases?id=${encodeURIComponent(id)}`;
}

const mask = (v: string | null | undefined) => (v ? maskSecrets(v) : null);

const SCREENSHOT_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function releaseMedia(ctx: Ctx): MediaStore {
  if (!ctx.releaseMedia) throw new HttpError(503, "Screenshots aren't set up on this Agent Manager Delux (no BLOB_ACCOUNT); the release was kept without them");
  return ctx.releaseMedia;
}

/** Removes screenshot files, best effort: a file left behind costs little, a failed request more. */
async function dropScreenshots(ctx: Ctx, releaseIdValue: string, shots: readonly ReleaseScreenshot[]) {
  if (!ctx.releaseMedia || shots.length === 0) return;
  await Promise.all(shots.map((s) => ctx.releaseMedia!.delete(`${releaseIdValue}/${s.id}`).catch(() => {})));
}

function idParam(value: string | null | undefined): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{32}$/.test(value)) throw new HttpError(400, 'id is required: the release (its id from agentctl release --json or the answer when it was sent)');
  return value;
}

/** POST /api/v1/releases: announce a release, or update one sent before. */
export const createRelease: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const result = validateRelease(readJson(req, LIMITS.reportBytes));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;

  const agent = await ctx.store.getAgent(input.agentId);
  if (!agent) throw new HttpError(404, `No agent with id ${input.agentId}: report it first (POST /api/v1/report), then send the release`);

  const project = input.project ?? agent.project ?? null;
  const product = input.product ?? null;
  const existing = await findRelease(ctx, project, agent.name, input.version, product);
  const made = releaseId(project, agent.name, input.version, product);
  // A project renamed since took its releases along under their ids: one of those may have this one.
  const id = existing?.id ?? ((await ctx.store.getRelease(made)) ? randomUUID().replace(/-/g, '') : made);
  const page = releasePage(publicOrigin(req, ctx.env), id);
  if (input.upload) await needDrive(ctx);
  // With a file to come and no link of its own, its page here stands in until the file is up.
  const ownUrl = input.url ?? (existing?.upload?.isRelease ? undefined : existing?.url);
  const upload = input.upload ? newUpload(ctx, input.upload, !ownUrl) : existing?.upload && input.url ? { ...existing.upload, isRelease: false } : existing?.upload;
  const url = ownUrl ?? (input.upload ? page : existing?.url);
  if (!url) return fail(400, 'url is required: where the release is (its GitHub release, store page or download)');
  const at = ctx.now().toISOString();
  if (input.releasedAt && Date.parse(input.releasedAt) > ctx.now().getTime() + DAY_MS) {
    throw new HttpError(400, `releasedAt ${input.releasedAt} is in the future: give the date it came out`);
  }
  const release: Release = {
    id,
    agentId: agent.id,
    agentName: agent.name,
    kind: agent.kind,
    project,
    ...(product ? { product: maskSecrets(product) } : {}),
    // A resend without a type keeps the one sent before.
    ...((input.type ?? existing?.type) ? { type: input.type ?? existing?.type } : {}),
    machine: agent.machine,
    version: maskSecrets(input.version),
    title: input.title !== undefined ? mask(input.title) : (existing?.title ?? null),
    url,
    links: input.links ? input.links.map((l) => ({ label: maskSecrets(l.label), url: l.url })) : (existing?.links ?? []),
    notes: input.notes !== undefined ? mask(input.notes) : (existing?.notes ?? null),
    comment: input.comment !== undefined ? mask(input.comment) : (existing?.comment ?? null),
    screenshots: input.clearScreenshots ? [] : (existing?.screenshots ?? []),
    // A resend without a date keeps the one sent before.
    releasedAt: input.releasedAt ?? (existing ? releasedAtOf(existing) : at),
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
    keyName: key.name,
    // Handed to a loop by the person: it stays the loop's.
    ...(existing?.loop ? { loop: existing.loop } : {}),
    ...(upload ? { upload } : {}),
  };
  const releaseUrl = page;
  const versionNotes = existing ? [] : await versionWarnings(ctx, release).catch(() => []);
  const body: ReleaseCreateResponse = {
    ok: true,
    test: Boolean(input.test),
    stored: release,
    updated: Boolean(existing),
    releaseUrl,
    warnings: [...result.warnings, ...versionNotes],
  };
  if (input.test) return ok(body);

  if (input.upload) await startUpload(ctx, id, upload!);
  await ctx.store.putRelease(release);
  if (input.clearScreenshots) await dropScreenshots(ctx, id, existing?.screenshots ?? []);
  const event: AgentEvent = {
    id: randomUUID(),
    agentId: agent.id,
    type: 'release',
    at,
    receivedAt: at,
    state: null,
    activity: `${existing ? 'Updated release' : 'Released'} ${release.version}${release.title ? `: ${release.title}` : ''}`.slice(0, LIMITS.activityLength),
    link: releaseUrl,
    details: null,
  };
  await ctx.store.addEvents([event]);
  // The game's main build went out: the person's request for one is done.
  if (!existing && project && !product) {
    await closeRequest(ctx, project, release, { by: agent.name, agentId: agent.id, agentName: agent.name, keyName: key.name }).catch(() => {});
  }
  return ok(body, existing ? 200 : 201);
};

/**
 * GET /api/v1/releases[?game=<name>][&type=<game|website|artifact>][&limit=<n>][&tasks=1]: newest
 * release date first. tasks=1 adds the tasks their change notes name, for the page to link.
 */
export const listReleases: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const params = query(req);
  const game = params.get('game')?.trim().toLowerCase();
  const type = params.get('type')?.trim().toLowerCase();
  if (type && !(RELEASE_TYPES as readonly string[]).includes(type)) throw new HttpError(400, `type must be one of ${RELEASE_TYPES.join(', ')}`);
  const limitParam = params.get('limit');
  const limit = limitParam === null ? DEFAULT_RELEASES : Number(limitParam);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RELEASES) {
    throw new HttpError(400, `limit must be a whole number from 1 to ${MAX_RELEASES}`);
  }
  // Read them all, then filter and order by release date here: there are few releases, a game's
  // may be old, and an old one announced today belongs further down. Older ones lack a date.
  const found = (await ctx.store.listReleases(MAX_RELEASES)).map((r) => ({ ...r, releasedAt: releasedAtOf(r), screenshots: r.screenshots ?? [] }));
  const matching = found
    .filter((r) => (!game || (r.project ?? '').toLowerCase() === game) && (!type || releaseTypeOf(r) === type))
    .sort((a, b) => b.releasedAt.localeCompare(a.releasedAt) || b.createdAt.localeCompare(a.createdAt));
  const releases = await withUploads(ctx, matching.slice(0, limit));
  const body: ReleasesResponse = {
    now: ctx.now().toISOString(),
    releases,
    truncated: matching.length > limit,
    ...(params.get('tasks') === '1' ? { tasks: await namedTasks(ctx, releases) } : {}),
  };
  return ok(body);
};

/** The tasks releases' change notes name that are on their project's board, so the page can link them. */
async function namedTasks(ctx: Ctx, releases: readonly Release[]): Promise<ReleaseTask[]> {
  const ids = new Set<string>();
  for (const r of releases) {
    if (!r.project) continue;
    for (const key of taskKeysInMarkdown(r.notes)) {
      if (ids.size >= MAX_NAMED_TASKS) break;
      ids.add(taskId(r.project, key));
    }
  }
  const found = await ctx.store.getTaskSummaries([...ids]);
  return found.map((t) => ({ project: t.project, key: t.key, title: t.title, status: t.status }));
}

/**
 * POST /api/v1/releases/move {"from","project"[,"product"][,"fromProduct"]}: puts the releases sent
 * under one game name under another, with a product if given. For releases announced under the
 * wrong name ("Vanworld Field Guide" as a game, instead of Vanworld's Field Guide).
 */
export const moveReleases: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = readJson(req, 4096) as Record<string, unknown> | null;
  const name = (key: string, required: boolean): string | null | undefined => {
    const v = raw?.[key];
    if (v === undefined && !required) return undefined;
    if (v === null && !required) return null;
    if (typeof v !== 'string' || v.trim().length > LIMITS.idLength || (required && !v.trim())) {
      throw new HttpError(400, `${key} must be text of at most ${LIMITS.idLength} characters`);
    }
    return v.trim() || null;
  };
  const from = name('from', true)!;
  const project = maskSecrets(name('project', true)!);
  const fromProduct = name('fromProduct', false);
  const toProduct = name('product', false);
  const all = await ctx.store.listReleases(MAX_RELEASES);
  const at = ctx.now().toISOString();
  const taken = new Set(all.map((r) => `${ownerOf(r.project, r.agentName)}\n${fold(r.product)}\n${fold(r.version)}`));
  const body: ReleaseMoveResponse = { ok: true, test: raw?.test === true, moved: [], skipped: [] };
  for (const r of all) {
    if (fold(r.project) !== fold(from) || (fromProduct !== undefined && fold(r.product) !== fold(fromProduct))) continue;
    const product = toProduct === undefined ? (r.product ?? null) : toProduct ? maskSecrets(toProduct) : null;
    if (fold(r.project) === fold(project) && fold(r.product) === fold(product)) continue;
    const key = `${fold(project)}\n${fold(product)}\n${fold(r.version)}`;
    if (taken.has(key)) {
      body.skipped.push(r.version);
      continue;
    }
    taken.add(key);
    body.moved.push(r.version);
    const { product: _, ...rest } = r;
    if (!body.test) await ctx.store.putRelease({ ...rest, project, ...(product ? { product } : {}), updatedAt: at });
  }
  return ok(body);
};

/** POST /api/v1/releases/delete {"id"}: the owner removes a release. */
export const deleteRelease: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { id?: unknown };
  if (typeof raw?.id !== 'string' || !/^[0-9a-f]{32}$/.test(raw.id)) throw new HttpError(400, 'id is required: the release to delete');
  const found = await ctx.store.getRelease(raw.id);
  await ctx.store.deleteRelease(raw.id);
  await dropScreenshots(ctx, raw.id, found?.screenshots ?? []);
  return ok({ ok: true });
};

/** The notes to save, or a 400 that says what's wrong with them. */
export function noteTexts(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.some((n) => typeof n !== 'string')) throw new HttpError(400, 'notes must be a list of text');
  const notes = (raw as string[]).map((n) => n.trim()).filter(Boolean);
  if (notes.length === 0) throw new HttpError(400, 'Write a note first');
  if (notes.length > LIMITS.releaseNotesPerSave) throw new HttpError(400, `Save at most ${LIMITS.releaseNotesPerSave} notes at once`);
  if (notes.some((n) => n.length > LIMITS.feedbackAnswerLength)) throw new HttpError(400, `A note is longer than ${LIMITS.feedbackAnswerLength} characters`);
  return notes;
}

/**
 * POST /api/v1/releases/notes {"id","notes":["…"]}: the owner's playtest notes on a release.
 * "draft": true keeps them open instead of sending them, so pictures can be attached first.
 */
export const addReleaseNotes: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, LIMITS.reportBytes) as { id?: unknown; notes?: unknown; draft?: unknown };
  const id = idParam(typeof raw?.id === 'string' ? raw.id : null);
  const notes = noteTexts(raw?.notes);
  const release = await ctx.store.getRelease(id);
  if (!release) throw new HttpError(404, `No release with id ${id}`);
  const url = releasePage(publicOrigin(req, ctx.env), id);
  const feedback = [];
  // Each sent note gets its task: one read of the board for them all.
  const book: TaskKeyBook = new Map();
  for (const note of notes) feedback.push(await playtestNote(ctx, release, owner.login, note, url, raw.draft !== true, book));
  const body: ReleaseNotesResponse = { feedback };
  return ok(body, 201);
};

/** Playtest notes are feedback requests: their ids are UUIDs. */
const NOTE_ID = /^[0-9a-f-]{36}$/;

/**
 * Withdraws a playtest note that hasn't reached the agent: its message not collected yet, or it
 * waits for its loop's next run. True when it hadn't reached the agent (or never went: held open
 * for its pictures). Gives the loop as it is after, for the caller to tell.
 */
async function withdrawNote(ctx: Ctx, f: Feedback, at: string): Promise<{ unread: boolean; loop: Loop | null }> {
  let unread = f.status === 'open';
  if (f.status === 'sent' && f.messageId) {
    const [m] = await ctx.store.getMessages([f.messageId]).catch(() => []);
    // Expired, it may have been read from the agent's feedback list instead: not withdrawn.
    if (m && m.status === 'pending' && m.expiresAt > at) {
      await ctx.store.putMessage({ ...m, status: 'failed', doneAt: at, reason: 'Withdrawn: the playtest note it carried was deleted' });
      unread = true;
    }
  }
  let loop = f.loop ? await ctx.store.getLoop(f.loop.id) : null;
  if (loop?.feedbackWaiting?.includes(f.id)) {
    loop = { ...loop, feedbackWaiting: loop.feedbackWaiting.filter((id) => id !== f.id) };
    await ctx.store.putLoop(loop);
    if (f.status === 'sent') unread = true;
  }
  return { unread, loop };
}

/** Tells the agent that has a deleted note to drop it: its session, or else its loop. Gives what happened, for the page. */
async function tellNoteDeleted(ctx: Ctx, f: Feedback, loop: Loop | null, by: string, now: Date): Promise<string> {
  const release = f.release ? await ctx.store.getRelease(f.release) : null;
  const where = release ? `${releaseNameOf(release)} ${release.version}` : (f.group ?? 'a release');
  const note = f.response?.note ?? f.draft?.note ?? f.title;
  const what = f.artifact ? 'to drop it' : 'it was posted by mistake';
  const quoted = note.length > 300 ? `${note.slice(0, 299)}…` : note;
  // The task made for it is dropped already (deleteReleaseNote): only those the agent filed it as.
  const tasks = (f.tasks ?? []).filter((t) => !t.existing && !t.made).map((t) => t.key);
  const text =
    (f.artifact
      ? `${by} deleted a comment they left on the artifact "${f.artifact.title}" (${f.id}). `
      : `${by} deleted a playtest note they posted on ${where} (${f.id}): it was meant for another release, posted here by mistake. `) +
    `Drop it: don't act on it any further, and stop any work you started for it.` +
    (tasks.length ? ` You filed it as ${tasks.join(', ')}: drop ${tasks.length === 1 ? 'that task' : 'those tasks'} (agentctl tasks drop <key> --note "${f.artifact ? 'Comment deleted' : 'Playtest note posted on the wrong release'}").` : '') +
    (f.artifact ? '' : ` If it belongs on another release, they'll post it there and it reaches you as a new note.`) +
    `\n\nThe note was:\n> ${quoted.replace(/\r?\n/g, '\n> ')}`;
  const agent = await ctx.store.getAgent(f.agentId);
  const refused = agent ? whyNoMessages(agent, now) : 'the session that had it is gone';
  if (agent && !refused) {
    await queueMessage(ctx, agent, text, by, `${f.artifact ? 'Comment' : 'Playtest note'} deleted by ${by}: ${preview(f.title)}`);
    return `${agent.name} is told ${what}, as a message. It arrives if messages are on for ${agent.machine}.`;
  }
  // Its loop, or the one its session ran, as answers go (answerToLoop).
  const ran = loop ?? (agent?.loopRan ? await ctx.store.getLoop(agent.loopRan.id) : null);
  if (ran) {
    const posted = await postOwnerComment(ctx, ran, by, text, now);
    await ctx.store.putLoop(posted.loop);
    const name = ran.title || ran.name;
    return posted.comment.sentNow ? `The loop "${name}" is told ${what}, as a message.` : `The loop "${name}" is told ${what} at its next run.`;
  }
  return `The agent wasn't told: ${refused!.charAt(0).toLowerCase()}${refused!.slice(1)}. It won't get the note from now on.`;
}

/**
 * POST /api/v1/releases/notes/delete {"id"}: the owner takes back a playtest note, posted on the
 * wrong release, say, or a comment on an artifact. It goes for good, with its pictures. One that hasn't reached the agent yet is
 * withdrawn; the agent that may have read it is told it was posted by mistake and to drop it.
 */
export const deleteReleaseNote: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { id?: unknown } | null;
  if (typeof raw?.id !== 'string' || !NOTE_ID.test(raw.id)) throw new HttpError(400, 'id is required: the playtest note to delete');
  const f = await ctx.store.getFeedback(raw.id);
  if (!f || !isOwnerNote(f)) throw new HttpError(404, `No playtest note or comment with id ${raw.id}`);
  const now = ctx.now();
  const at = now.toISOString();
  const { unread, loop } = await withdrawNote(ctx, f, at);
  const dropped = await dropNoteTask(ctx, f, f.artifact ? 'Comment deleted' : 'Playtest note deleted: posted on the wrong release');
  const told =
    (unread ? "It hadn't reached the agent yet, so it was withdrawn." : await tellNoteDeleted(ctx, f, loop, owner.login, now)) +
    (dropped ? ` Its task ${dropped} is dropped.` : '');
  await ctx.store.deleteFeedback(f.id);
  await dropMedia(ctx, f.id, [...f.media, ...(f.answerMedia ?? [])]);
  const event: AgentEvent = {
    id: randomUUID(),
    agentId: f.agentId,
    type: 'feedback',
    at,
    receivedAt: at,
    state: null,
    activity: `${f.artifact ? `Comment deleted by ${owner.login}` : `Playtest note deleted by ${owner.login} (posted on the wrong release)`}: ${preview(f.title)}`,
    link: null,
    details: null,
  };
  await ctx.store.addEvents([event]);
  const body: ReleaseNoteDeleteResponse = { id: f.id, told };
  return ok(body);
};

/**
 * GET /api/v1/releases/notes, as the owner: every playtest note, whatever its status or age (the
 * Feedback list drops finished ones after a week), with the tasks they were filed as, as they are now.
 */
export const listReleaseNotes: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const feedback = (await ctx.store.listOwnerNotes()).filter((f) => f.release);
  const tasks = await ctx.store.getTaskSummaries(feedback.flatMap((f) => (f.tasks ?? []).map((t) => taskId(t.project, t.key))));
  const body: ReleaseNotesListResponse = { now: ctx.now().toISOString(), feedback, tasks };
  return ok(body);
};

/**
 * POST /api/v1/releases/loop {"id","loop"}: hands a release to a loop, as the person or with a
 * machine key: its playtest notes go to the session running that loop from now on, and the notes
 * no session has read yet go there now. `loop` is the loop's id, as GET /api/v1/loops gives it.
 */
export const setReleaseLoop: Handler = async (req, ctx) => {
  // An agent can hand one over too (the person asked it to): the person's writes need the write header.
  const by = req.headers.get('x-agent-manager-key') ? `an agent (key ${(await requireKey(req, ctx)).name})` : requireOwnerWrite(req, ctx).login;
  const raw = readJson(req, 4096) as { id?: unknown; loop?: unknown } | null;
  const id = idParam(typeof raw?.id === 'string' ? raw.id : null);
  if (typeof raw?.loop !== 'string' || !LOOP_ID.test(raw.loop)) throw new HttpError(400, 'loop is required: the loop id, as GET /api/v1/loops gives it');
  const release = await ctx.store.getRelease(id);
  if (!release) throw new HttpError(404, `No release with id ${id}`);
  const loop = await ctx.store.getLoop(raw.loop);
  if (!loop) throw new HttpError(404, `No loop with id ${raw.loop}`);
  const next: Release = { ...release, loop: { id: loop.id, name: loop.title || loop.name }, updatedAt: ctx.now().toISOString() };
  await ctx.store.putRelease(next);
  const moved = await moveReleaseNotes(ctx, next, loop, by);
  const body: ReleaseLoopResponse = { release: next, moved };
  return ok(body);
};

/**
 * POST /api/v1/releases/screenshot?id=<release>&name=<file name>: adds a screenshot to a release.
 * The body is the picture itself (PNG, JPEG, WebP or GIF), with its Content-Type.
 */
export const addReleaseScreenshot: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const params = query(req);
  const id = idParam(params.get('id'));
  const found = await ctx.store.getRelease(id);
  if (!found) throw new HttpError(404, `No release with id ${id}`);
  if ((found.screenshots ?? []).length >= LIMITS.releaseScreenshots) {
    throw new HttpError(409, `A release holds at most ${LIMITS.releaseScreenshots} screenshots; send it again with clearScreenshots to replace them`);
  }
  const contentType = (req.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!SCREENSHOT_TYPES.includes(contentType)) throw new HttpError(415, `Content-Type must be one of ${SCREENSHOT_TYPES.join(', ')}`);
  const type = contentType as ReleaseScreenshot['contentType'];
  const bytes = req.raw ?? Buffer.from(req.body, 'utf8');
  if (bytes.length === 0) throw new HttpError(400, 'The body is empty; send the picture itself');
  if (bytes.length > LIMITS.feedbackImageBytes) {
    throw new HttpError(413, `The picture is ${bytes.length} bytes; the limit is ${LIMITS.feedbackImageBytes / 1024 / 1024} MB. Shrink it.`);
  }
  if (!looksLike(type, bytes)) throw new HttpError(415, `The file doesn't look like ${type}`);
  const shot: ReleaseScreenshot = { id: randomUUID(), contentType: type, bytes: bytes.length, name: fileName(params.get('name')), at: ctx.now().toISOString() };
  await releaseMedia(ctx).put(`${id}/${shot.id}`, bytes, type);
  // Read again: two pictures sent at once must both be kept.
  const latest = (await ctx.store.getRelease(id)) ?? found;
  await ctx.store.putRelease({ ...latest, screenshots: [...(latest.screenshots ?? []), shot] });
  return ok({ ok: true, test: false, stored: shot, warnings: [] }, 201);
};

/** GET /api/v1/releases/screenshot?id=<release>&shot=<id>: one screenshot, for the owner or a key. */
export const releaseScreenshot: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const params = query(req);
  const id = idParam(params.get('id'));
  const found = await ctx.store.getRelease(id);
  const shot = found?.screenshots?.find((s) => s.id === params.get('shot'));
  if (!shot) throw new HttpError(404, 'No such screenshot');
  const range = parseRange(req.headers.get('range'), shot.bytes);
  const file = await releaseMedia(ctx).get(`${id}/${shot.id}`, range ?? undefined);
  if (!file) throw new HttpError(404, 'The screenshot is gone');
  const headers: Record<string, string> = {
    'content-type': shot.contentType,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=86400, immutable',
    // Agents send these files: never let one run as a page.
    'content-security-policy': "default-src 'none'; sandbox",
    'content-disposition': 'inline',
  };
  if (range) headers['content-range'] = `bytes ${range.start}-${range.start + file.bytes.length - 1}/${file.size}`;
  return { status: range ? 206 : 200, body: null, bytes: file.bytes, headers };
};

// ---- Release settings and the plan ----

/** Before a game's first release, stories this far back count. */
const FIRST_RELEASE_DAYS = 90;

/** GET /api/v1/releases/settings, as the owner: every game's release settings, and the default (game ""). */
export const listReleaseSettings: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const body: ReleaseSettingsResponse = { settings: await ctx.store.getReleaseSettings() };
  return ok(body);
};

/** POST /api/v1/releases/settings {"game","values"}, as the owner. game "" is the default; values null drops a game's own. */
export const saveReleaseSettings: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 8 * 1024) as { game?: unknown; values?: unknown } | null;
  const game = typeof raw?.game === 'string' ? raw.game.trim() : null;
  if (game === null || game.length > LIMITS.idLength) throw new HttpError(400, 'game is required: the project, or "" for every project');
  const all = await ctx.store.getReleaseSettings();
  const others = all.filter((r) => fold(r.game) !== fold(game));
  if (raw?.values === null) {
    await ctx.store.putReleaseSettings(others);
    return ok({ settings: null });
  }
  const checked = checkReleaseSettings(raw?.values);
  if (!checked.ok) throw new HttpError(400, checked.error);
  const record: ReleaseSettingsRecord = { game, values: checked.values, updatedAt: ctx.now().toISOString(), updatedBy: owner.login };
  await ctx.store.putReleaseSettings([...others, record]);
  return ok({ settings: record });
};

/**
 * Stories finished on a game since a time: `agentctl done` reports by agents in the game's project,
 * or in a project whose agents released it. One per story; a report without a story counts alone.
 */
async function storiesSince(ctx: Ctx, game: string, releases: readonly Release[], since: string): Promise<PlanStory[]> {
  const own = releases.filter((r) => fold(r.project) === fold(game));
  const [work, seen] = await Promise.all([ctx.store.listFinishedWork(since), ctx.store.listAgentsSeenSince(since)]);
  const agents = new Map<string, Agent | null>(seen.map((a) => [a.id, a]));
  // Those not seen since, all at once: one after another takes too long for a project with many releases.
  const missing = [...new Set([...own, ...work].map((x) => x.agentId))].filter((id) => !agents.has(id));
  await Promise.all(missing.map(async (id) => agents.set(id, await ctx.store.getAgent(id))));
  const agentOf = async (id: string): Promise<Agent | null> => {
    if (!agents.has(id)) agents.set(id, await ctx.store.getAgent(id));
    return agents.get(id) ?? null;
  };
  const projects = new Set([fold(game)]);
  for (const r of own) {
    const a = await agentOf(r.agentId);
    if (a?.project) projects.add(fold(a.project));
  }
  const stories = new Map<string, PlanStory>();
  for (const e of work) {
    if (e.at <= since) continue;
    let a = await agentOf(e.agentId);
    if (a?.parentId && !a.project) a = await agentOf(a.parentId);
    if (!a || !projects.has(fold(a.project))) continue;
    const story = e.story?.trim() || e.title;
    const key = e.story?.trim() ? `story:${fold(e.story)}` : `result:${e.id}`;
    const seen = stories.get(key);
    if (!seen || seen.at < e.at) stories.set(key, { story, at: e.at });
  }
  return [...stories.values()];
}

/**
 * The person's request for a release of the game now, while its task is open: a task moved to Done
 * or Dropped ends it (planRelease also drops one older than the last release).
 */
async function releaseRequestOf(ctx: Ctx, game: string): Promise<ReleaseRequest | null> {
  const found = await ctx.store.getTaskProject(taskProjectId(game));
  const request = found?.releaseRequest ?? null;
  if (!request?.task) return request;
  const task = await ctx.store.getTask(taskId(game, request.task));
  return task && (task.status === 'done' || task.status === 'dropped') ? null : request;
}

/** A release of the game's main build went out after the person asked for one: its task goes to Done. */
async function closeRequest(ctx: Ctx, game: string, release: Release, who: Parameters<typeof finishTask>[3]): Promise<void> {
  const request = (await ctx.store.getTaskProject(taskProjectId(game)))?.releaseRequest;
  if (!request?.task || requestOpen(request, { releasedAt: release.releasedAt })) return;
  await finishTask(ctx, game, request.task, who, `Released ${release.version}`);
}

export async function planFor(ctx: Ctx, game: string, product: string | null): Promise<ReleasePlan> {
  const releases = (await ctx.store.listReleases(MAX_RELEASES)).map((r) => ({ ...r, releasedAt: releasedAtOf(r) }));
  const own = releases
    .filter((r) => fold(r.project) === fold(game) && fold(r.product) === fold(product))
    .sort((a, b) => b.releasedAt.localeCompare(a.releasedAt) || b.createdAt.localeCompare(a.createdAt));
  const last = own[0];
  const now = ctx.now();
  const oldest = new Date(now.getTime() - FIRST_RELEASE_DAYS * DAY_MS).toISOString();
  const since = last?.releasedAt ?? oldest;
  // When MINOR last went up: the first release with the last one's MAJOR.MINOR. At most 90 days are read.
  const v = last && parseVersion(last.version);
  const series = v ? own.filter((r) => ((o) => o?.major === v.major && o.minor === v.minor)(parseVersion(r.version))) : [];
  const started = series.at(-1)?.releasedAt ?? since;
  const from = started < oldest ? oldest : started;
  const stories = await storiesSince(ctx, game, releases, from < since ? from : since);
  const { values, source } = releaseSettingsFor(await ctx.store.getReleaseSettings(), game);
  return planRelease({
    game,
    product,
    settings: values,
    source,
    last: last ? { version: last.version, releasedAt: last.releasedAt, id: last.id } : null,
    stories: stories.filter((s) => s.at > since),
    storiesSinceMinor: stories.filter((s) => s.at > from).length,
    now,
    // A request is for the game's main build, not a guide or site that belongs to it.
    request: product ? null : await releaseRequestOf(ctx, game),
  });
}

/**
 * POST /api/v1/releases/request {"game"}, as the owner (Request one now, in Release settings): asks
 * for a release of the game now. Adds a High priority task to its board, which loops take before
 * their other work, and asks the project's lead loop to see to it now (a session of the project
 * when it has none). `release plan` says a release is due until one goes out, and announcing it
 * moves the task to Done. Asking again while one is open gives that one back.
 */
export const requestRelease: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { game?: unknown } | null;
  const game = typeof raw?.game === 'string' ? raw.game.trim() : '';
  if (!game || game.length > LIMITS.idLength) throw new HttpError(400, 'game is required: the project to release');
  const origin = publicOrigin(req, ctx.env);
  const before = await planFor(ctx, game, null);
  if (before.requested) {
    const body: ReleaseRequestResponse = {
      request: before.requested,
      created: false,
      taskUrl: before.requested.task ? taskPage(origin, game, before.requested.task) : null,
      plan: before,
      delivery: `Already asked for at ${before.requested.at.slice(0, 16).replace('T', ' ')} UTC${before.requested.task ? `: ${before.requested.task} is still open` : ''}. It stands until a release goes out.`,
    };
    return ok(body);
  }

  const now = ctx.now();
  const at = now.toISOString();
  const name = (await projectOf(ctx, game)).project;
  const plan = `agentctl release plan --game "${name}"`;
  const task = await addOwnerTask(ctx, name, {
    title: RELEASE_REQUEST_TASK_TITLE,
    body:
      `The person asked for a release now, from Release settings on the Releases tab (${at.slice(0, 16).replace('T', ' ')} UTC). Take it before other work.\n\n` +
      `1. \`${plan}\` gives the version; it says a release is due until one goes out.\n` +
      `2. Build and ship it the way this project ships.\n` +
      `3. Announce it: \`agentctl release "<version>" --game "${name}" --url <where it is> --notes "<change notes>" --comment "<what to try first>"\`. That moves this task to Done.\n\n` +
      `If something stops a release (a broken build, work half-done), block this task with the reason instead (\`agentctl tasks block <key> --game "${name}" --note "<why>"\`).`,
    priority: 'high',
    type: 'infra',
    points: 2,
  });
  const request: ReleaseRequest = { at, by: owner.login, task: task.key };
  const text =
    `Please release a new build of ${name} now: I asked for one on the Releases tab. It's the High priority task ${task.key} (${taskPage(origin, name, task.key)}). ` +
    `Take it now, not at the next run: do it yourself, or hand it to the loop that ships builds (its "Loop:" line). ` +
    `${plan} gives the version; announcing the release with agentctl release moves ${task.key} to Done. If something stops a release, block ${task.key} with the reason and say what it is.`;
  const lead = (await ctx.store.listLoops(500)).find((l) => l.lead && fold(l.project) === fold(name)) ?? null;
  // Read after adding the task, which can note the project too.
  let found = await projectOf(ctx, game);
  let delivery: string;
  if (lead) {
    const posted = await postOwnerComment(ctx, lead, owner.login, text, now);
    await ctx.store.putLoop(posted.loop);
    delivery = `Added ${task.key} (High) to ${name}'s tasks and asked ${lead.title ?? lead.name}, the lead loop. ${posted.delivery}`;
  } else {
    const posted = await postComment(ctx, found, owner.login, text, now, origin);
    found = posted.project;
    delivery = `Added ${task.key} (High) to ${name}'s tasks; loops take it before their other work. ${name} has no lead loop, so a session of it was asked too: ${posted.delivery}`;
  }
  await ctx.store.putTaskProject({ ...found, releaseRequest: request, updatedAt: at });
  const body: ReleaseRequestResponse = { request, created: true, taskUrl: taskPage(origin, name, task.key), plan: await planFor(ctx, game, null), delivery };
  return ok(body, 201);
};

/**
 * GET /api/v1/releases/plan?game=<name>[&product=<name>] (or &agentId=<id>, for its project), as the
 * owner or with a key: the next version and whether a release is due.
 */
export const releasePlan: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const params = query(req);
  let game = params.get('game')?.trim() || null;
  const agentId = params.get('agentId');
  if (!game && agentId) game = (await ctx.store.getAgent(agentId))?.project ?? null;
  if (!game || game.length > LIMITS.idLength) throw new HttpError(400, 'game is required: the game or app to plan the next release of');
  const [plan, instructions] = await Promise.all([planFor(ctx, game, params.get('product')?.trim() || null), releaseInstructionsOf(ctx, game)]);
  return ok({ ...plan, instructions } satisfies ReleasePlan);
};

/**
 * POST /api/v1/releases/cancel {"game"}, as the owner (Cancel, on an incoming release): takes back a
 * request for a release. Its task is dropped, and those asked are told not to release: the lead loop
 * (a session of the project when it has none), and the agent on the task when one had started it.
 */
export const cancelReleaseRequest: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { game?: unknown } | null;
  const game = typeof raw?.game === 'string' ? raw.game.trim() : '';
  if (!game || game.length > LIMITS.idLength) throw new HttpError(400, 'game is required: the project whose release to cancel');
  const request = (await planFor(ctx, game, null)).requested;
  if (!request) throw new HttpError(404, `No release of ${game} is asked for: it went out, or was cancelled already`);
  const now = ctx.now();
  const at = now.toISOString();
  const origin = publicOrigin(req, ctx.env);
  const name = (await projectOf(ctx, game)).project;
  const before = request.task ? await ctx.store.getTask(taskId(name, request.task)) : null;
  if (request.task) await finishTask(ctx, name, request.task, { by: owner.login, agentId: null, agentName: null, keyName: null }, 'Cancelled from the Releases tab', 'dropped');
  const text =
    `Cancelled: no need to release ${name} now. I took back the release I asked for on the Releases tab${request.task ? `, and ${request.task} was dropped` : ''}. ` +
    `If you've started on it, stop where it's safe to, and don't announce a release.`;
  const told: string[] = [];
  // The agent already on it, if it isn't the one asked below.
  const lead = (await ctx.store.listLoops(500)).find((l) => l.lead && fold(l.project) === fold(name)) ?? null;
  const worker = before?.status === 'doing' && before.agentId ? await ctx.store.getAgent(before.agentId) : null;
  if (worker && worker.id !== lead?.agentId && !whyNoMessages(worker, now)) {
    await queueMessage(ctx, worker, text, owner.login, `Release of ${name} cancelled by ${owner.login}`);
    told.push(`${worker.name}, which was on it`);
  }
  let found = await projectOf(ctx, game);
  if (lead) {
    const posted = await postOwnerComment(ctx, lead, owner.login, text, now);
    await ctx.store.putLoop(posted.loop);
    told.push(`${lead.title ?? lead.name}, the lead loop (${posted.comment.sentNow ? 'sent now' : 'at its next run'})`);
  } else {
    const posted = await postComment(ctx, found, owner.login, text, now, origin);
    found = posted.project;
    told.push(posted.comment.sentToName ? `${posted.comment.sentToName}, a session of ${name}` : `the next session of ${name} to start`);
  }
  await ctx.store.putTaskProject({ ...found, releaseRequest: null, updatedAt: at });
  const body: ReleaseCancelResponse = { cancelled: request, delivery: `Cancelled the release of ${name}${request.task ? ` and dropped ${request.task}` : ''}. Told ${told.join(' and ')}.` };
  return ok(body);
};

/**
 * POST /api/v1/releases/progress, with a key (agentctl release progress): the agent working on a
 * release says where it is: what it's doing now, an error, a retry, or what blocks it. The incoming
 * release on the Releases tab shows it. A post after a release went out, or for another version,
 * starts the steps over.
 */
export const postReleaseProgress: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = readReleaseProgress(readJson(req, 16_384));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;
  const agent = await ctx.store.getAgent(input.agentId);
  if (!agent) throw new HttpError(404, `No agent with id ${input.agentId}: report it first (POST /api/v1/report)`);
  const game = input.game ?? agent.project ?? null;
  if (!game) throw new HttpError(400, 'game is required: the project being released');
  const found = await projectOf(ctx, game);
  const plan = await planFor(ctx, found.project, null);
  const at = ctx.now().toISOString();
  const mask = (v: string | undefined) => (v ? maskSecrets(v) : null);
  const before = progressOpen(found.releaseProgress, plan.last) ? found.releaseProgress : null;
  const version = input.version ?? before?.version ?? null;
  const same = before && (!input.version || !before.version || fold(before.version) === fold(input.version)) ? before : null;
  const step = { at, status: maskSecrets(input.status), error: mask(input.error), retry: mask(input.retry), blocked: mask(input.blocked) };
  const progress: ReleaseProgress = {
    game: found.project,
    version,
    agentId: agent.id,
    agentName: agent.name,
    startedAt: same?.startedAt ?? at,
    updatedAt: at,
    blocked: step.blocked,
    steps: [...(same?.steps ?? []), step].slice(-RELEASE_PROGRESS_LIMITS.steps),
  };
  await ctx.store.putTaskProject({ ...found, releaseProgress: progress, updatedAt: at });
  const body: ReleaseProgressResponse = { progress };
  return ok(body);
};

/**
 * The games whose cadence can make a release due by itself (scheduled, or a count of stories): those
 * with settings of their own that aren't manual, and, when the default isn't manual, the games that
 * have released without settings of their own.
 */
async function cadenceGames(ctx: Ctx): Promise<string[]> {
  const records = await ctx.store.getReleaseSettings();
  const own = records.filter((r) => r.game.trim());
  const games = new Map<string, string>();
  for (const r of own) if (r.values.cadence !== 'manual') games.set(fold(r.game), r.game);
  const fallback = records.find((r) => !r.game.trim());
  if (fallback && fallback.values.cadence !== 'manual') {
    const named = new Set(own.map((r) => fold(r.game)));
    for (const r of await ctx.store.listReleases(MAX_RELEASES)) {
      if (!r.project || r.product || releaseTypeOf(r) !== 'game' || named.has(fold(r.project))) continue;
      if (!games.has(fold(r.project))) games.set(fold(r.project), r.project);
    }
  }
  return [...games.values()];
}

/**
 * GET /api/v1/releases/incoming[?game=<name>], as the owner or with a key: the releases that haven't
 * gone out yet, those the person asked for (Request one now) and those the game's cadence says are
 * due (a scheduled time passed, or enough stories), each with where it is and a guess of when it will
 * be out (estimateIncoming), soonest first.
 */
export const listIncomingReleases: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const only = query(req).get('game')?.trim();
  const now = ctx.now();
  const wanted = (game: string) => !only || fold(game) === fold(only);
  const projects = (await ctx.store.listTaskProjects()).filter((p) => wanted(p.project));
  const games = new Map<string, string>();
  for (const p of projects) if (p.releaseRequest || p.releaseProgress) games.set(fold(p.project), p.project);
  for (const g of await cadenceGames(ctx)) if (wanted(g) && !games.has(fold(g))) games.set(fold(g), g);
  const incoming: IncomingRelease[] = [];
  if (games.size) {
    const [loops, tasks] = await Promise.all([ctx.store.listLoops(500), ctx.store.listTasks(TASK_LIMITS.listed)]);
    // Requested releases that went out: the owner's release tasks, done, the latest first.
    const done = tasks
      .filter((t) => t.title === RELEASE_REQUEST_TASK_TITLE && !t.keyName && t.status === 'done' && t.doneAt)
      .sort((a, b) => b.doneAt!.localeCompare(a.doneAt!))
      .slice(0, RELEASE_WORK_SAMPLES);
    const workMinutes = releaseWorkMinutes(done);
    for (const game of games.values()) {
      const plan = await planFor(ctx, game, null);
      const posted = projects.find((p) => fold(p.project) === fold(game))?.releaseProgress;
      const progress = progressOpen(posted, plan.last) ? posted : null;
      if (!plan.due && !progress) continue;
      const loopsOf = loops.filter((l) => fold(l.project) === fold(game));
      const shared = { game, next: progress?.version ?? plan.next, storiesSince: plan.storiesSince, progress };
      if (plan.requested) {
        const found = plan.requested.task ? await ctx.store.getTask(taskId(game, plan.requested.task)) : null;
        const task = found
          ? { key: found.key, status: found.status, agentName: found.agentName, loop: found.loop ?? null, startedAt: found.status === 'new' ? null : found.startedAt, note: found.note }
          : null;
        const estimate = estimateIncoming({ request: plan.requested, task, progress, loops: loopsOf, workMinutes, now });
        incoming.push({ ...shared, reason: 'requested', request: plan.requested, dueSince: plan.requested.at, task, ...estimate });
      } else {
        const reason = plan.due && plan.settings.cadence !== 'manual' ? plan.settings.cadence : 'started';
        const estimate = estimateIncoming({ request: null, task: null, progress, loops: loopsOf, workMinutes, now });
        incoming.push({ ...shared, reason, request: null, dueSince: reason === 'started' ? (progress?.startedAt ?? null) : (plan.dueSince ?? null), task: null, ...estimate });
      }
    }
  }
  const since = (i: IncomingRelease) => i.dueSince ?? now.toISOString();
  incoming.sort((a, b) => (a.eta ?? '\uffff').localeCompare(b.eta ?? '\uffff') || since(a).localeCompare(since(b)));
  const body: IncomingReleasesResponse = { now: now.toISOString(), incoming };
  return ok(body);
};

/** Warnings for a new release whose version goes against the release settings. */
async function versionWarnings(ctx: Ctx, release: Release): Promise<string[]> {
  if (!release.project) return [];
  const plan = await planFor(ctx, release.project, release.product ?? null);
  if (!plan.last) return [];
  const bump = versionBump(plan.last.version, release.version);
  if (bump === 'major') return [`${release.version} raises the major version, which only the person does (release settings on the Releases tab); the plan was ${plan.next ?? 'a minor or patch release'}.`];
  if (bump === 'minor' && plan.bump !== 'minor') {
    return [`${release.version} is a minor release, but it's only due after ${plan.settings.minorStories} stories or releases since MINOR last went up, and there are ${plan.storiesSinceMinor} and ${plan.releasesSinceMinor}; the plan was ${plan.next}.`];
  }
  return [];
}

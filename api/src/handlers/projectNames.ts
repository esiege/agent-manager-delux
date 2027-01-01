// Project names (Settings): rename a project everywhere, make two names one, or take a stray name
// away. Three parts:
//   - the rules, kept in the settings: what each old name is now. PCs name a project after its
//     folder, so the old one keeps coming in; withProjectNames turns it into the new one in every
//     call, before its handler sees it. Heartbeats tell PCs, which match orders on their own names.
//   - the rename of what's stored. Calls have under 45 s, so it runs in steps the page asks for, and
//     what's left to do is read from the data itself: a step that stops halfway loses nothing.
//   - the list of names in use, for the page.
// Words people and agents wrote (titles, notes, instructions) are left as they are; a command in them
// that names the old project still works, by the rules.

import {
  ASSET_SHARED_FOLDER,
  LIMITS,
  PROJECT_NAME_KINDS,
  PROJECT_WORK_KINDS,
  projectNameLookup,
  renameProjects,
  retroRound,
  TASK_LIMITS,
  taskKeyNumber,
  testCaseId,
  withProjectRule,
  type Asset,
  type ConnectorInventory,
  type ConnectorUseDay,
  type Loop,
  type ProjectNameJob,
  type ProjectNameKind,
  type ProjectNameRule,
  type ProjectNamesRecord,
  type ProjectNamesResponse,
  type ProjectNameUse,
  type ProjectRenameCheck,
  type ProjectRenameProgress,
  type Release,
  type RetroThemes,
  type Task,
  type TaskProject,
  type TestCase,
} from '@agent-manager-delux/shared';
import { requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler, type Req, type Res } from '../http';
import type { MediaStore } from '../store/media';
import { PROJECT_CONTAINERS, type AssetStorageRecord, type ProjectContainer, type ProjectDoc } from '../store/types';
import { driveFor, loadStorage, storageOf, withDrive } from './assetStorage';
import { placeInDrive } from './assets';
import { chatFiles } from './chat';
import { connectorInventoryId, connectorUseId, mergeUseDays } from './connectors';
import { themesId } from './retros';
import { taskProjectId } from './taskProjects';
import { taskId } from './tasks';

const fold = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

// ---- The rules ----

/** How long an instance goes on with the rules it read: a rename isn't done before the others have them. */
const RULES_MS = 5_000;
const rulesRead = new WeakMap<object, { at: number; rules: ProjectNameRule[] }>();

/** What was renamed. Best effort: without the rules a call goes on with the names it came with. */
export async function projectRules(ctx: Ctx): Promise<ProjectNameRule[]> {
  const now = ctx.now().getTime();
  const had = rulesRead.get(ctx.store);
  if (had && now >= had.at && now - had.at < RULES_MS) return had.rules;
  try {
    const rules = (await ctx.store.getProjectNames())?.rules ?? [];
    rulesRead.set(ctx.store, { at: now, rules });
    return rules;
  } catch (e) {
    console.error(`Reading the renamed projects failed: ${(e as Error).message}`);
    return had?.rules ?? [];
  }
}

async function save(ctx: Ctx, record: ProjectNamesRecord): Promise<void> {
  await ctx.store.putProjectNames(record);
  rulesRead.delete(ctx.store);
}

/** A project or game by its name now. */
export async function projectNow(ctx: Ctx, name: string): Promise<string> {
  return projectNameLookup(await projectRules(ctx))(name) ?? name;
}

/** The task a link from before its project was renamed means: its id was made from the old name. Null when there's none. */
export async function movedTask(ctx: Ctx, id: string): Promise<Task | null> {
  for (const { from, to, keys = {} } of await projectRules(ctx)) {
    if (to === null) continue;
    const had = new Map(Object.entries(keys).map(([old, key]) => [key, old]));
    for (const t of await ctx.store.findProjectDocs('tasks', to, ['id', 'key'])) {
      const key = String(t.key).toUpperCase();
      // One that took a key the other project's had isn't that one.
      const old = had.get(key) ?? (keys[key] ? null : key);
      if (old && taskId(from, old) === id) return ctx.store.getTask(t.id);
    }
  }
  return null;
}

/** The renames, as PCs and browsers get them. */
export async function renamedProjects(ctx: Ctx): Promise<{ from: string; to: string }[]> {
  return (await projectRules(ctx)).flatMap((r) => (r.to === null ? [] : [{ from: r.from, to: r.to }]));
}

const OWN_PATH = /\/projects\/names(\/|$)/;

/** The call with renamed projects by their names now; or its answer, when it's only about a name taken away. */
async function translate(req: Req, ctx: Ctx): Promise<Req | Res> {
  const rules = await projectRules(ctx);
  const url = new URL(req.url);
  if (!rules.length || OWN_PATH.test(url.pathname)) return req;
  const lookup = projectNameLookup(rules);
  let out = req;
  for (const k of ['project', 'game']) {
    const to = lookup(url.searchParams.get(k) ?? '');
    if (!to || to === url.searchParams.get(k)) continue;
    url.searchParams.set(k, to);
    out = { ...out, url: url.toString() };
  }
  if (!/^\s*\{/.test(req.body) || !/"(project|game|projects)"/.test(req.body)) return out;
  let body: unknown;
  try {
    body = JSON.parse(req.body);
  } catch {
    return out; // The handler says what's wrong with it.
  }
  let next = renameProjects(body, lookup) as Record<string, unknown>;
  if (typeof next.project === 'string' && lookup(next.project) === null) {
    // A name taken away: its sessions report with no project, and what its folder holds isn't kept.
    if (url.pathname.endsWith('/report')) next = { ...next, project: null };
    else if (url.pathname.endsWith('/connectors/inventory')) return ok({ ok: true, items: 0, warnings: [`${next.project} was removed from the projects in Settings`] });
  }
  if (next === body) return out;
  const text = JSON.stringify(next);
  return { ...out, body: text, raw: Buffer.from(text, 'utf8') };
}

/** Wraps every handler (index.ts): renamed projects come in by their new name. */
export function withProjectNames(handler: Handler): Handler {
  return async (req, ctx) => {
    const next = await translate(req, ctx);
    return 'status' in next ? next : handler(next, ctx);
  };
}

// ---- The names in use ----

const KIND: Record<ProjectContainer, ProjectNameKind> = {
  tasks: 'tasks',
  loops: 'loops',
  releases: 'releases',
  assets: 'assets',
  blockers: 'feedback',
  agents: 'sessions',
  taskProjects: 'board',
  artifacts: 'artifacts',
  testRuns: 'testRuns',
  testCases: 'testCases',
  perfSessions: 'performance',
  crashes: 'crashes',
  connectorInventories: 'connectors',
  connectorUse: 'connectors',
  connectorInstalls: 'connectors',
  lockJobs: 'other',
  retros: 'other',
  retroThemes: 'other',
  calendar: 'other',
  jevRuns: 'other',
  bottlenecks: 'other',
  messages: 'other',
  alerts: 'other',
  settings: 'other',
};

/** What a project's own document holds that the person would miss. */
const boardHolds = (p: TaskProject) => Boolean(p.comments?.length || p.chats?.length || p.reviews?.length || p.lockReviews?.length || p.testReviews?.length || p.tokenReviews?.length);

/** Every project a settings document names. */
function namesIn(value: unknown, add: (name: string) => void): void {
  if (Array.isArray(value)) value.forEach((v) => namesIn(v, add));
  else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      if ((k === 'project' || k === 'game') && typeof v === 'string') add(v);
      else if (k === 'projects' && Array.isArray(v)) v.forEach((p) => (typeof p === 'string' ? add(p) : namesIn(p, add)));
      else namesIn(v, add);
    }
  }
}

async function namesInUse(ctx: Ctx): Promise<ProjectNameUse[]> {
  const by = new Map<string, ProjectNameUse & { on: Set<string> }>();
  const add = (kind: ProjectNameKind, name: string, at: string | null = null, machine: string | null = null) => {
    if (!name.trim()) return;
    const u = by.get(name) ?? { name, counts: {}, total: 0, lastAt: null, machines: [], on: new Set<string>() };
    u.counts[kind] = (u.counts[kind] ?? 0) + 1;
    u.total++;
    if (at && at > (u.lastAt ?? '')) u.lastAt = at;
    if (machine) u.on.add(machine);
    by.set(name, u);
  };
  await Promise.all(
    PROJECT_CONTAINERS.map(async (c) => {
      if (c === 'messages') return; // Gone in a day.
      if (c === 'taskProjects') {
        for (const p of await ctx.store.listTaskProjects()) add(boardHolds(p) ? 'board' : 'other', p.project);
      } else if (c === 'settings' || c === 'alerts') {
        for (const d of await ctx.store.findProjectDocs(c, '')) namesIn(d, (n) => add(KIND[c], n));
      } else for (const m of await ctx.store.listProjectMentions(c)) add(KIND[c], m.name, m.at, m.machine);
    }),
  );
  return [...by.values()].map(({ on, ...u }) => ({ ...u, machines: [...on].sort() })).sort((a, b) => a.name.localeCompare(b.name));
}

/** GET /api/v1/projects/names, as the owner: each name as it's spelled, with what's under it. */
export const listProjectNames: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const [names, record] = await Promise.all([namesInUse(ctx), ctx.store.getProjectNames()]);
  return ok({ names, rules: record?.rules ?? [], job: record?.job ?? null } satisfies ProjectNamesResponse);
};

// ---- Renaming ----

/** A project's document stays under Cosmos DB's 2 MB. */
const BOARD_BYTES = 1_800_000;

interface Plan extends ProjectRenameCheck {
  keys: Record<string, string>;
}

/** What a rename would do, and what stands in its way. */
async function plan(ctx: Ctx, from: string, asked: string | null): Promise<Plan> {
  const names = await namesInUse(ctx);
  const problems: string[] = [];
  if (asked === null) {
    const counts: Partial<Record<ProjectNameKind, number>> = {};
    for (const n of names) if (fold(n.name) === fold(from)) for (const [k, c] of Object.entries(n.counts) as [ProjectNameKind, number][]) counts[k] = (counts[k] ?? 0) + c;
    const work = PROJECT_WORK_KINDS.filter((k) => counts[k]).map((k) => `${counts[k]} ${PROJECT_NAME_KINDS[k][counts[k] === 1 ? 0 : 1]}`);
    if (work.length) problems.push(`${from} has ${work.join(', ')}. Merge it into another project, or delete those first.`);
    return { from, to: null, merge: false, problems, rekeyed: [], keys: {} };
  }
  const sameLetters = fold(from) === fold(asked);
  const there = names.filter((n) => fold(n.name) === fold(asked)).sort((a, b) => b.total - a.total);
  // A name in use keeps its spelling, unless it's the spelling that changes.
  const to = sameLetters || there.some((n) => n.name === asked) ? asked : (there[0]?.name ?? asked);
  const merge = !sameLetters && there.length > 0;
  const keys: Record<string, string> = {};
  if (merge) {
    const [mine, theirs, myLoops, theirLoops, boards] = await Promise.all([
      ctx.store.findProjectDocs('tasks', from, ['id', 'key']),
      ctx.store.findProjectDocs('tasks', to, ['id', 'key']),
      ctx.store.findProjectDocs('loops', from, ['id', 'name']),
      ctx.store.findProjectDocs('loops', to, ['id', 'name']),
      ctx.store.listTaskProjects(),
    ]);
    const taken = new Set(theirs.map((t) => String(t.key).toUpperCase()));
    const all = new Set([...taken, ...mine.map((t) => String(t.key).toUpperCase())]);
    for (const t of [...mine].sort((a, b) => taskKeyNumber(String(a.key)) - taskKeyNumber(String(b.key)))) {
      const key = String(t.key).toUpperCase();
      if (taken.has(key)) all.add((keys[key] = freeKey(all)));
    }
    const names = new Set(theirLoops.map((l) => fold(l.name)));
    for (const l of myLoops) if (names.has(fold(l.name))) problems.push(`Both have a loop named "${String(l.name)}". Delete one of them on the Loops tab first.`);
    const bytes = boards.filter((b) => [fold(from), fold(to)].includes(fold(b.project))).reduce((n, b) => n + Buffer.byteLength(JSON.stringify(b)), 0);
    if (bytes > BOARD_BYTES) problems.push('Their chats and reviews are too much for one project. Delete some old chats of either one first.');
  }
  return { from, to, merge, problems, rekeyed: Object.entries(keys).map(([a, b]) => `${a} becomes ${b}`), keys };
}

/** The next free T-<n>. */
function freeKey(taken: ReadonlySet<string>): string {
  let max = 0;
  for (const k of taken) if (k.startsWith('T-')) max = Math.max(max, taskKeyNumber(k));
  return `T-${max + 1}`;
}

/**
 * POST /api/v1/projects/names {from, to, merge?, check?}, as the owner. With `check` it only says
 * what would happen. Else the rule is on from now, and the page calls /names/step until it's done.
 */
export const renameProject: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as { from?: unknown; to?: unknown; check?: unknown; merge?: unknown } | null;
  const from = typeof raw?.from === 'string' ? raw.from.trim() : '';
  if (!from || from.length > LIMITS.idLength) throw new HttpError(400, 'from is required: the project to rename');
  const to = raw!.to === null ? null : typeof raw!.to === 'string' ? raw!.to.trim().replace(/\s+/g, ' ') : '';
  if (to === '') throw new HttpError(400, 'Type the new name');
  if (to !== null && to.length > LIMITS.nameLength) throw new HttpError(400, `A project's name is at most ${LIMITS.nameLength} characters`);
  if (to !== null && (fold(to) === fold(ASSET_SHARED_FOLDER) || fold(to) === '(no project)')) throw new HttpError(400, `"${to}" stands for work of no project: pick another name`);
  if (to === from) throw new HttpError(400, 'That is its name already');

  const before = (await ctx.store.getProjectNames()) ?? { rules: [], job: null };
  if (before.job) throw new HttpError(409, `${before.job.from} is still being ${before.job.to === null ? 'removed' : 'renamed'}: let that finish first`);
  const { keys, ...check } = await plan(ctx, from, to);
  if (raw!.check === true) return ok(check);
  if (check.problems.length) throw new HttpError(409, check.problems.join(' '));
  if (check.merge && raw!.merge !== true) throw new HttpError(409, `There's a project named ${check.to} already: confirm that the two become one`);

  const at = ctx.now().toISOString();
  const job: ProjectNameJob = { from, to: check.to, by: owner.login, startedAt: at, merge: check.merge, keys, moved: 0 };
  await save(ctx, { rules: withProjectRule(before.rules, { from, to: check.to, at, by: owner.login, ...(Object.keys(keys).length ? { keys } : {}) }), job });
  return ok({ job, moved: 0, wait: 0 } satisfies ProjectRenameProgress);
};

/** POST /api/v1/projects/names/forget {from}, as the owner: the old name is a name of its own again when it comes in. */
export const forgetProjectName: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const from = fold((readJson(req, 4096) as { from?: unknown } | null)?.from);
  const before = await ctx.store.getProjectNames();
  if (!before?.rules.some((r) => fold(r.from) === from)) throw new HttpError(404, "That name isn't a renamed one");
  if (before.job && fold(before.job.from) === from) throw new HttpError(409, 'It is still being renamed: let that finish first');
  const next = { ...before, rules: before.rules.filter((r) => fold(r.from) !== from) };
  await save(ctx, next);
  return ok({ rules: next.rules });
};

/** How long one step works before it answers. */
const STEP_MS = 20_000;
/** Documents written at once. */
const AT_ONCE = 16;

/** POST /api/v1/projects/names/step, as the owner: renames as much as fits in one call. */
export const stepProjectRename: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const record = await ctx.store.getProjectNames();
  const job = record?.job;
  if (!job) return ok({ job: null, moved: 0, wait: 0 } satisfies ProjectRenameProgress);
  const work = new Work(ctx, job);
  let whole = false;
  try {
    whole = await work.run(Date.now() + STEP_MS);
  } finally {
    job.moved += work.changed;
    const now = (await ctx.store.getProjectNames()) ?? record;
    // A pass that found nothing left, once every instance has the rule: nothing comes in under the old name.
    const since = ctx.now().getTime() - Date.parse(job.startedAt);
    const done = whole && work.changed === 0 && since > RULES_MS + 1000;
    await work.rekey();
    if (work.note) job.note = work.note;
    // Links to tasks that had another key find them by these.
    const rules = Object.keys(job.keys).length ? now.rules.map((r) => (fold(r.from) === fold(job.from) ? { ...r, keys: job.keys } : r)) : now.rules;
    if (work.changed || work.note || done) await save(ctx, { rules, job: done ? null : job });
    if (!done && whole && work.changed === 0) work.wait = Math.max(1, Math.ceil((RULES_MS + 1001 - since) / 1000));
    work.done = done;
  }
  return ok({ job: work.done ? null : job, moved: job.moved, wait: work.wait, ...(job.note ? { note: job.note } : {}) } satisfies ProjectRenameProgress);
};

/** What a document becomes: itself when there's nothing to do, or null to delete it. */
type Change = (doc: ProjectDoc) => ProjectDoc | null;
interface How {
  change?: Change;
  /** The id it goes by after, when ids are made from the project. */
  id?: (doc: ProjectDoc) => string;
  /** Another document has that id: what the two become, 'theirs' to keep that one, 'both' to keep this one under its old id, or 'later' to leave it for the next pass. */
  meet?: (theirs: ProjectDoc, mine: ProjectDoc) => ProjectDoc | 'theirs' | 'both' | 'later';
  /** What goes along, before the old one is deleted. */
  along?: (old: ProjectDoc, next: ProjectDoc) => Promise<void>;
  /** After the old one is deleted. */
  after?: (old: ProjectDoc) => Promise<void>;
}

const as = <T>(doc: ProjectDoc) => doc as unknown as T;
const doc = (value: object) => value as unknown as ProjectDoc;

/** Settings that are a list with one entry a project: of two, the one that had the name stays. */
const ONE_EACH = new Set(['project-settings', 'release-settings', 'steam', 'epic']);

/** Documents of a game's own, under an id made from its name (steamUpload.ts, releaseInstructions.ts). */
const GAME_DOC = /^(steam[-:](?:runs|said|packaged|instructions)-)([A-Za-z0-9_-]+)$/;

/** One pass over everything that names the project. */
class Work {
  changed = 0;
  wait = 0;
  done = false;
  /** Why Drive files were left where they are. */
  note = '';
  private until = 0;
  private readonly is: (name: unknown) => boolean;
  private readonly lookup: (name: string) => string | undefined;
  private readonly keyOf: (key: string) => string;

  constructor(
    private readonly ctx: Ctx,
    private readonly job: ProjectNameJob,
  ) {
    const { from, to, keys } = job;
    this.is = (name) => fold(name) === fold(from);
    this.lookup = (name) => (to !== null && this.is(name) ? to : undefined);
    this.keyOf = (key) => keys[key.toUpperCase()] ?? key;
  }

  /** True when it got through everything in time. Tasks and loops first: agents use those all the time. Drive last: it's the slowest, and can refuse. */
  async run(until: number): Promise<boolean> {
    this.until = until;
    await this.look();
    for (const c of ['tasks', 'loops', 'taskProjects', ...PROJECT_CONTAINERS.filter((x) => !['tasks', 'loops', 'taskProjects', 'assets'].includes(x)), 'assets'] as ProjectContainer[]) {
      if (!(await this.container(c, this.how(c)))) return false;
    }
    return true;
  }

  private async container(c: ProjectContainer, how: How): Promise<boolean> {
    const change = how.change ?? ((d: ProjectDoc) => this.rename(d));
    const found = await this.ctx.store.findProjectDocs(c, this.job.from);
    const todo = found.map((old) => ({ old, next: change(old) })).filter((x) => x.next !== x.old);
    for (let i = 0; i < todo.length; i += AT_ONCE) {
      if (Date.now() > this.until) return false;
      await Promise.all(todo.slice(i, i + AT_ONCE).map(({ old, next }) => this.write(c, how, old, next)));
      this.changed += Math.min(AT_ONCE, todo.length - i);
    }
    // Tasks whose key was taken meanwhile get a free one first: what names them follows.
    if (this.clashes.length) return false;
    if (c === 'assets') await this.tidyDrive();
    return true;
  }

  /** A write that lost to another one is left: the next pass finds it again. */
  private async write(c: ProjectContainer, how: How, old: ProjectDoc, next: ProjectDoc | null): Promise<void> {
    const { store } = this.ctx;
    if (!next) return void (await store.deleteProjectDoc(c, old));
    const id = how.id?.(next) ?? old.id;
    if (id === old.id) {
      if (await store.saveProjectDoc(c, next)) await how.along?.(old, next);
      return;
    }
    if (!(await store.addProjectDoc(c, { ...next, id }))) {
      const theirs = await store.getProjectDoc(c, id);
      if (!theirs) return;
      const met = how.meet?.(theirs, { ...next, id }) ?? 'theirs';
      if (met === 'later') return;
      if (met === 'both') return void (await store.saveProjectDoc(c, next));
      if (met !== 'theirs' && !(await store.saveProjectDoc(c, met))) return;
    }
    await how.along?.(old, { ...next, id });
    if (await store.deleteProjectDoc(c, old)) await how.after?.(old);
  }

  private rename(d: ProjectDoc): ProjectDoc {
    if (this.job.to !== null) return renameProjects(d, this.lookup, this.keyOf);
    return this.is(d.project) ? { ...d, project: null } : d;
  }

  private how(c: ProjectContainer): How {
    const { ctx, job } = this;
    const { to } = job;
    if (to === null) return this.removal(c);
    switch (c) {
      case 'tasks':
        return {
          change: (d) => {
            const t = as<Task>(this.rename(d));
            if (doc(t) === d) return d;
            const rekeyed = t.key !== as<Task>(d).key;
            return doc({
              ...t,
              ...(t.related ? { related: t.related.map(this.keyOf) } : {}),
              ...(t.dependsOn ? { dependsOn: t.dependsOn.map(this.keyOf) } : {}),
              ...(rekeyed ? { history: [...t.history, { at: job.startedAt, status: t.status, by: 'owner', note: `Was ${String(d.key)} in ${job.from}` }].slice(-TASK_LIMITS.historyKept) } : {}),
            });
          },
          id: (d) => taskId(to, String(d.key)),
          // Its own copy, from a step that stopped halfway (and maybe worked on since). Else one added meanwhile under its key.
          meet: (theirs, mine) => {
            if (theirs.createdAt === mine.createdAt) return 'theirs';
            this.clashes.push(String(mine.key).toUpperCase());
            return 'later';
          },
          along: async (old, next) => {
            await this.copy(ctx.media, old.id, next.id, as<Task>(old).media ?? []);
            const commits = old.id === next.id ? null : await ctx.store.getTaskCommits(old.id);
            if (commits && !(await ctx.store.getTaskCommits(next.id))) await ctx.store.putTaskCommits({ ...commits, id: next.id, project: to, key: String(next.key) });
          },
          after: async (old) => {
            await ctx.store.deleteTaskCommits(old.id);
            await this.drop(ctx.media, old.id, (as<Task>(old).media ?? []).map((m) => m.id));
          },
        };
      case 'loops':
        // Its id stays (loopNamed finds it by name), so its runs, jobs and retros stay its own. The project it joins keeps its lead.
        return {
          change: (d) => {
            const next = this.withoutLead(d, this.rename(d));
            const queue = as<Loop>(next).queue;
            return next !== d && queue ? { ...next, queue: queue.map((q) => ({ ...q, key: this.keyOf(q.key) })) } : next;
          },
        };
      case 'releases':
        return {
          change: (d) => {
            const r = as<Release>(this.rename(d));
            // Out twice under one version: this one shows as a product of its own.
            return doc(r) !== d && this.versions.has(versionOf(r)) ? doc({ ...r, product: r.product ? `${job.from} ${r.product}` : job.from }) : doc(r);
          },
        };
      case 'taskProjects':
        return {
          change: (d) => {
            const p = as<TaskProject>(this.rename(d));
            if (!this.is(d.project) || doc(p) === d || !p.releaseRequest?.task) return doc(p);
            return doc({ ...p, releaseRequest: { ...p.releaseRequest, task: this.keyOf(p.releaseRequest.task) } });
          },
          id: (d) => taskProjectId(String(d.project)),
          meet: (theirs, mine) => ({ ...doc(mergeBoards(as<TaskProject>(theirs), as<TaskProject>(mine))), _etag: theirs._etag }),
          along: async (old, next) => {
            if (old.id !== next.id) for (const f of chatFiles(as<TaskProject>(old))) await this.copy(ctx.media, `chat-${old.id}`, `chat-${next.id}`, [f]);
          },
          after: async (old) => this.drop(ctx.media, `chat-${old.id}`, chatFiles(as<TaskProject>(old)).map((f) => f.id)),
        };
      case 'testCases':
        return { id: (d) => testCaseId(String(d.project), as<TestCase>(d).file, as<TestCase>(d).name) };
      case 'connectorInventories':
        return {
          id: (d) => connectorInventoryId(as<ConnectorInventory>(d).machine, as<ConnectorInventory>(d).project),
          meet: (theirs, mine) => (as<ConnectorInventory>(theirs).scannedAt >= as<ConnectorInventory>(mine).scannedAt ? 'theirs' : { ...mine, _etag: theirs._etag }),
        };
      case 'connectorUse':
        return this.useDays();
      case 'retroThemes':
        return { id: (d) => themesId(as<RetroThemes>(d).project, retroRound(as<RetroThemes>(d))), meet: () => 'both' };
      case 'assets':
        return { along: (_old, next) => this.place(as<Asset>(next)) };
      case 'settings':
        return {
          change: (d) => this.setting(d),
          id: (d) => this.gameDocId(d.id) ?? d.id,
          meet: (theirs, mine) => (mine.id.includes('instructions-') ? joinFiles(theirs, mine) : 'theirs'),
        };
      default:
        return {};
    }
  }

  private useDays(): How {
    return {
      id: (d) => {
        const u = as<ConnectorUseDay>(d);
        return connectorUseId(u.day, u.key, u.project, u.machine);
      },
      meet: (theirs, mine) => ({ ...doc(mergeUseDays(as<ConnectorUseDay>(theirs), as<ConnectorUseDay>(mine))), _etag: theirs._etag }),
    };
  }

  /** A stray name goes: what sessions did stays, under no project; what only describes its folder is deleted. */
  private removal(c: ProjectContainer): How {
    switch (c) {
      case 'connectorInventories':
      case 'testCases':
      case 'jevRuns':
      case 'retros':
      case 'retroThemes':
      case 'taskProjects':
        return { change: (d) => (this.is(d.project) ? null : d) };
      case 'connectorUse':
        return this.useDays();
      // Work: there's none (plan), and what comes meanwhile isn't thrown away.
      case 'tasks':
      case 'loops':
      case 'releases':
      case 'assets':
      case 'perfSessions':
      case 'crashes':
      case 'messages':
        return { change: (d) => d };
      case 'alerts':
        return {
          change: (d) => {
            const projects = (d.projects as string[] | undefined) ?? [];
            const rest = projects.filter((p) => !this.is(p));
            // None left would mean every project.
            return rest.length && rest.length < projects.length ? { ...d, projects: rest } : d;
          },
        };
      case 'settings':
        return { change: (d) => (this.gameDocId(d.id) === null ? null : this.without(d)) };
      default:
        return {};
    }
  }

  /** The settings document's id after the rename; null when it's of a game that goes. */
  private gameDocId(id: string): string | null {
    const m = GAME_DOC.exec(id);
    if (!m || !this.is(Buffer.from(m[2]!, 'base64url').toString('utf8'))) return id;
    return this.job.to === null ? null : `${m[1]}${Buffer.from(fold(this.job.to)).toString('base64url')}`;
  }

  private setting(d: ProjectDoc): ProjectDoc {
    const had = (v: unknown) => fold((v as { project?: unknown; game?: unknown })?.project ?? (v as { game?: unknown })?.game);
    let next = this.rename(d);
    if (d.id === 'task-starts' && next !== d) next = withTaskIds(next) as ProjectDoc;
    if (next !== d) {
      const lists = (v: unknown, before: unknown): unknown => {
        if (!Array.isArray(v) || !Array.isArray(before)) return v;
        const own = new Set(before.map(had).filter((n) => n !== fold(this.job.from)));
        return v.filter((_, i) => had(before[i]) !== fold(this.job.from) || this.sameLetters || !own.has(fold(this.job.to)));
      };
      if (ONE_EACH.has(d.id)) next = Object.fromEntries(Object.entries(next).map(([k, v]) => [k, lists(v, d[k])])) as ProjectDoc;
      const at = next.record ? 'record' : 'value';
      const storage = d.id === 'asset-storage' ? (next[at] as { projectFolders?: { project: string | null; name: string }[] } | undefined) : undefined;
      if (storage?.projectFolders) {
        const seen = new Set<string>();
        const folders = storage.projectFolders.filter((f) => !seen.has(`${fold(f.project)}/${fold(f.name)}`) && seen.add(`${fold(f.project)}/${fold(f.name)}`));
        next = { ...next, [at]: { ...storage, projectFolders: folders } };
      }
    }
    // Its id changes with the name, whatever it holds.
    return next === d && this.gameDocId(d.id) !== d.id ? { ...d } : next;
  }

  /** The value without what's of the project. */
  private without<T>(value: T): T {
    if (Array.isArray(value)) {
      const mine = (v: unknown) => typeof v === 'object' && v !== null && (this.is((v as { project?: unknown }).project) || this.is((v as { game?: unknown }).game));
      const rest = value.filter((v) => !mine(v)).map((v: unknown) => this.without(v));
      return rest.length === value.length && rest.every((v, i) => v === value[i]) ? value : (rest as T);
    }
    if (typeof value !== 'object' || value === null) return value;
    let out: Record<string, unknown> | null = null;
    for (const [k, v] of Object.entries(value)) {
      const next: unknown = k === 'projects' && Array.isArray(v) && v.some((p) => this.is(p)) ? v.filter((p) => !this.is(p)) : this.without(v as unknown);
      if (next !== v) (out ??= { ...(value as Record<string, unknown>) })[k] = next;
    }
    return (out as T | null) ?? value;
  }

  private get sameLetters(): boolean {
    return fold(this.job.from) === fold(this.job.to);
  }

  /** Releases and the lead loop of the project this one joins; read once a pass. */
  private versions = new Set<string>();
  private hasLead = false;
  async look(): Promise<void> {
    const { to, merge } = this.job;
    if (to === null || !merge) return;
    const [releases, loops] = await Promise.all([this.ctx.store.findProjectDocs('releases', to, ['id', 'version', 'product']), this.ctx.store.findProjectDocs('loops', to, ['id', 'lead'])]);
    this.versions = new Set(releases.map((r) => versionOf(as<Release>(r))));
    this.hasLead = loops.some((l) => l.lead === true);
  }
  private withoutLead(old: ProjectDoc, next: ProjectDoc): ProjectDoc {
    return next !== old && this.hasLead && as<Loop>(next).lead ? { ...next, lead: false } : next;
  }

  /** Keys tasks were to have here, that ones added meanwhile took. */
  private readonly clashes: string[] = [];
  /** Gives those a free key, for the next pass. */
  async rekey(): Promise<void> {
    const { from, to, keys } = this.job;
    if (!this.clashes.length || to === null) return;
    const docs = await Promise.all([from, to].map((p) => this.ctx.store.findProjectDocs('tasks', p, ['id', 'key'])));
    const taken = new Set([...docs.flat().map((t) => String(t.key).toUpperCase()), ...Object.values(keys)]);
    for (const wanted of this.clashes) {
      const old = Object.entries(keys).find(([, v]) => v === wanted)?.[0] ?? wanted;
      taken.add((keys[old] = freeKey(taken)));
    }
  }

  private async copy(media: MediaStore | null | undefined, from: string, to: string, files: readonly { id: string; contentType: string }[]): Promise<void> {
    if (!media || from === to) return;
    for (const f of files) {
      const file = await media.get(`${from}/${f.id}`);
      if (file) await media.put(`${to}/${f.id}`, file.bytes, f.contentType);
    }
  }
  /** Best effort: a file left behind costs little. */
  private async drop(media: MediaStore | null | undefined, folder: string, ids: readonly string[]): Promise<void> {
    if (media) await Promise.all(ids.map((id) => media.delete(`${folder}/${id}`).catch(() => {})));
  }

  // ---- Google Drive: a folder per project ----

  /** Where files have to be moved one by one: null when the folder itself was renamed, or there's no Drive. */
  private folders: Promise<{ rec: AssetStorageRecord; old: string } | null> | null = null;
  private drive(): Promise<{ rec: AssetStorageRecord; old: string } | null> {
    return (this.folders ??= this.inDrive(async () => {
      const rec = await loadStorage(this.ctx);
      const drive = driveFor(rec);
      const { from, to } = this.job;
      const old = drive && to !== null ? await drive.client.findFolder(from, drive.folderId) : null;
      if (!drive || to === null || !old) return null;
      const there = await drive.client.findFolder(to, drive.folderId);
      if (there && there !== old) return { rec, old };
      // Its files go along with it, as they are.
      await drive.client.moveTo(old, drive.folderId, to);
      return null;
    }));
  }
  /** Drive can refuse. The manager finds files there by their id, so the rename goes on, and says so. */
  private async inDrive<T>(fn: () => Promise<T | null>): Promise<T | null> {
    try {
      return await withDrive(this.ctx, fn);
    } catch (e) {
      console.error(`Renaming in Google Drive failed: ${(e as Error).message}`);
      this.note = `Google Drive didn't take all of it, so some files may still be in its ${this.job.from} folder: ${(e as Error).message}`;
      return null;
    }
  }
  private async place(next: Asset): Promise<void> {
    if (storageOf(next) !== 'drive' && !next.history?.some((v) => v.storage === 'drive')) return;
    const at = await this.drive();
    if (at) await this.inDrive(() => placeInDrive(this.ctx, at.rec, next).then(() => null));
  }
  /** Trashes the old folder once nothing is left in it. Only empty folders go. */
  private async tidyDrive(): Promise<void> {
    if (this.job.to === null || this.sameLetters) return;
    const at = await this.drive();
    const drive = at && driveFor(at.rec);
    if (!at || !drive) return;
    await this.inDrive(async () => {
      const inside = (await drive.client.tree(at.old)).folders.sort((a, b) => b.path.length - a.path.length);
      for (const f of [...inside, { id: at.old }]) if (await drive.client.isEmpty(f.id)) await drive.client.trash(f.id);
      return null;
    });
  }
}

/** Starts of tasks by their tasks' ids now. */
function withTaskIds(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withTaskIds);
  if (typeof v !== 'object' || v === null) return v;
  const o = v as { taskId?: unknown; project?: unknown; key?: unknown };
  if (typeof o.taskId === 'string' && typeof o.project === 'string' && typeof o.key === 'string') return { ...o, taskId: taskId(o.project, o.key) };
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withTaskIds(x)]));
}

const versionOf = (r: Pick<Release, 'version' | 'product'>) => `${fold(r.product)}\n${fold(r.version)}`;

/** A list with what the other has and it doesn't, by id. */
function joined<T extends { id: string }>(a: readonly T[] | undefined, b: readonly T[] | undefined, at: (v: T) => string, newestFirst = true): T[] {
  const ids = new Set((a ?? []).map((v) => v.id));
  return [...(a ?? []), ...(b ?? []).filter((v) => !ids.has(v.id))].sort((x, y) => (newestFirst ? at(y).localeCompare(at(x)) : at(x).localeCompare(at(y))));
}

/** Two projects' comments, reviews and chats as one's. */
export function mergeBoards(theirs: TaskProject, mine: TaskProject): TaskProject {
  const asked = (r: { askedAt: string }) => r.askedAt;
  const some = <K extends keyof TaskProject>(k: K, v: unknown[]) => (v.length ? { [k]: v } : {});
  return {
    ...mine,
    ...theirs,
    comments: joined(theirs.comments, mine.comments, (c) => c.at, false),
    reviews: joined(theirs.reviews, mine.reviews, asked),
    ...some('lockReviews', joined(theirs.lockReviews, mine.lockReviews, asked)),
    ...some('testReviews', joined(theirs.testReviews, mine.testReviews, asked)),
    ...some('tokenReviews', joined(theirs.tokenReviews, mine.tokenReviews, asked)),
    ...some('chats', joined(theirs.chats, mine.chats, (c) => c.updatedAt)),
    updatedAt: theirs.updatedAt > mine.updatedAt ? theirs.updatedAt : mine.updatedAt,
  };
}

/** Two games' release instructions as one's; of two files with one name, the other game's own stays. */
function joinFiles(theirs: ProjectDoc, mine: ProjectDoc): ProjectDoc {
  const list = (d: ProjectDoc) => (Array.isArray(d.value) ? (d.value as { name: string }[]) : []);
  const names = new Set(list(theirs).map((f) => fold(f.name)));
  return { ...theirs, value: [...list(theirs), ...list(mine).filter((f) => !names.has(fold(f.name)))] };
}

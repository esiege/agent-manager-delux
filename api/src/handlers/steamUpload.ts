// Uploads to Steam from a PC (shared/src/steamUpload.ts). The owner's calls start one, stop it, and
// say its branch is made. With a machine key an agent can start the checks, never an upload, and the
// window on the PC says where it is: it asks before each step, so what the owner stopped, or a step
// the run may not do, isn't begun. The runs are written as the PC reports; what the owner says about
// them is a document of its own, so a report never undoes a stop.
//
// Which build is next comes from the PC: its heartbeat says when the finished package there is another
// one, so nobody types its name. A run keeps the build it was started for.

import { randomUUID } from 'node:crypto';
import {
  STEAM_UPLOAD,
  isSteamBuildName,
  maskSecrets,
  steamRunActive,
  steamRunNow,
  steamRunSteps,
  steamRunUploaded,
  type SteamPackageWatch,
  type SteamPcResponse,
  type SteamRecord,
  type SteamRun,
  type SteamRunScope,
  type SteamUpload,
  type SteamUploadView,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
import { cantStart } from './loopDrafts';
import { gameIn } from './storeReleases';

/** `built`: the apps Steam has a build of, kept after the run that uploaded it is gone from the list. */
type Runs = { runs: SteamRun[]; built: number[] };
/** The finished package a PC found. Another PC's, or another folder's, says nothing about this one. */
type Packaged = { machine: string; package: string; build: string; builtAt: string };
type Said = { stopped: string[]; branchMade: string | null };

const fold = (s: string) => s.trim().toLowerCase();
/** A game's name can hold what a document's can't. */
const docOf = (kind: 'runs' | 'said' | 'packaged', game: string) => `${kind}-${Buffer.from(fold(game)).toString('base64url')}`;
const runsOf = async (ctx: Ctx, game: string): Promise<Runs> => (await ctx.store.getSteamDoc<Runs>(docOf('runs', game))) ?? { runs: [], built: [] };
const saidOf = async (ctx: Ctx, game: string): Promise<Said> => (await ctx.store.getSteamDoc<Said>(docOf('said', game))) ?? { stopped: [], branchMade: null };

async function packagedOf(ctx: Ctx, game: string, upload: SteamUpload): Promise<Packaged | null> {
  const p = await ctx.store.getSteamDoc<Packaged>(docOf('packaged', game));
  return p && fold(p.machine) === fold(upload.machine) && p.package === upload.package ? p : null;
}

const asItIs = (run: SteamRun, said: Said, now: Date): SteamRun =>
  said.stopped.includes(run.id) && steamRunActive(run) ? { ...run, state: 'stopped', error: null } : steamRunNow(run, now);

/** The PC a profile names, as the manager knows it. */
export async function steamUploadMachine(ctx: Ctx, upload: SteamUpload): Promise<SteamUpload> {
  const pcs = (await ctx.store.listMachines()).filter((m) => m.kind === 'claude-code').map((m) => m.machine);
  const machine = pcs.find((m) => fold(m) === fold(upload.machine));
  if (!machine) throw new HttpError(400, `The manager knows no PC named ${upload.machine}. It knows ${pcs.sort().join(', ') || 'none yet'}`);
  return { ...upload, machine };
}

export async function steamUploadView(ctx: Ctx, record: SteamRecord): Promise<SteamUploadView | null> {
  if (!record.upload) return null;
  const { machine, hasBuild } = record.upload;
  const [{ runs, built }, said, machines, packaged] = await Promise.all([
    runsOf(ctx, record.game),
    saidOf(ctx, record.game),
    ctx.store.listMachines(),
    packagedOf(ctx, record.game, record.upload),
  ]);
  const now = ctx.now();
  const latest = runs.find(steamRunUploaded);
  return {
    runs: runs.map((r) => asItIs(r, said, now)),
    build: packaged?.build ?? (record.upload.build || null),
    builtAt: packaged?.builtAt ?? null,
    first: !hasBuild && !built.includes(record.appId),
    why: cantStart(
      machine,
      machines.find((m) => m.kind === 'claude-code' && fold(m.machine) === fold(machine)),
      now,
    ),
    branchToMake: latest?.first && latest.appId === record.appId && said.branchMade !== latest.id ? { run: latest.id, buildId: latest.buildId } : null,
  };
}

async function profile(ctx: Ctx, game: string): Promise<SteamRecord & { upload: SteamUpload }> {
  const record = (await ctx.store.getSteamRecords()).find((r) => fold(r.game) === fold(game));
  if (!record?.upload) throw new HttpError(404, `${game}'s Steam profile has no upload from a PC`);
  return record as SteamRecord & { upload: SteamUpload };
}

async function start(ctx: Ctx, record: SteamRecord & { upload: SteamUpload }, scope: SteamRunScope, by: string, saw?: { build: unknown; first: unknown }): Promise<SteamRun> {
  const view = (await steamUploadView(ctx, record))!;
  if (!view.build) throw new HttpError(409, `${record.upload.machine} has found no finished build in ${record.upload.package} yet`);
  if (saw && saw.build !== view.build) throw new HttpError(409, `The build is ${view.build} now: look again before you start`);
  if (saw && saw.first !== view.first) throw new HttpError(409, 'Whether Steam has a build changed since you looked: look again before you start');
  if (view.why) throw new HttpError(409, view.why);
  if (view.runs.some(steamRunActive)) throw new HttpError(409, `One is under way on ${record.upload.machine} already: finish it or stop it first`);
  const run: SteamRun = {
    id: randomUUID().slice(0, 12),
    game: record.game,
    scope,
    first: view.first,
    appId: record.appId,
    branch: record.stagingBranch,
    upload: { ...record.upload, build: view.build },
    by,
    askedAt: ctx.now().toISOString(),
    state: 'asked',
    seenAt: null,
    endedAt: null,
    error: null,
    steps: record.upload.steps.map(() => ({ state: 'waiting', at: null, note: null })),
    buildId: null,
  };
  const doc = await runsOf(ctx, record.game);
  await ctx.store.putSteamDoc(docOf('runs', record.game), { ...doc, runs: [run, ...doc.runs].slice(0, STEAM_UPLOAD.runsKept) } satisfies Runs);
  return run;
}

// ---- The owner ----

/** POST /api/v1/releases/steam/upload {game, scope, build, first}: has the PC open the window. */
export const startSteamUpload: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as Record<string, unknown> | null;
  const record = await profile(ctx, gameIn(raw));
  const { scope, build, first } = raw!;
  if (scope !== 'checks' && scope !== 'upload') throw new HttpError(400, 'scope must be checks or upload');
  return ok({ run: await start(ctx, record, scope, owner.login, { build, first }) });
};

/** POST /api/v1/releases/steam/upload/stop {game}: it stops before its next step. */
export const stopSteamUpload: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const game = gameIn(readJson(req, 4096) as Record<string, unknown> | null);
  const [{ runs }, said] = await Promise.all([runsOf(ctx, game), saidOf(ctx, game)]);
  const run = runs.map((r) => asItIs(r, said, ctx.now())).find(steamRunActive);
  if (!run) throw new HttpError(404, 'Nothing is under way');
  if (run.upload.steps.some((s, i) => s.kind === 'upload' && run.steps[i]?.state === 'running'))
    throw new HttpError(409, `The upload itself has begun: only closing its window on ${run.upload.machine} stops it`);
  await ctx.store.putSteamDoc(docOf('said', game), { ...said, stopped: [run.id, ...said.stopped].slice(0, STEAM_UPLOAD.runsKept) } satisfies Said);
  return ok({ ok: true });
};

/** POST /api/v1/releases/steam/upload/branch-made {game, run}: puts the reminder after the first upload away. */
export const steamBranchMade: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as Record<string, unknown> | null;
  const game = gameIn(raw);
  if (typeof raw!.run !== 'string' || !(await runsOf(ctx, game)).runs.some((r) => r.id === raw!.run)) throw new HttpError(404, 'No such upload');
  await ctx.store.putSteamDoc(docOf('said', game), { ...(await saidOf(ctx, game)), branchMade: raw!.run } satisfies Said);
  return ok({ ok: true });
};

// ---- Agents and the PC, with a machine key ----

/** GET /api/v1/steam/uploads: each game's upload and how its runs went, for agents. */
export const listSteamUploads: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const games = [];
  for (const r of await ctx.store.getSteamRecords())
    if (r.upload) games.push({ game: r.game, appId: r.appId, branch: r.stagingBranch, upload: r.upload, view: await steamUploadView(ctx, r) });
  return ok({ games });
};

/** POST /api/v1/steam/checks {game}: an agent starts the steps before the upload. The upload is the owner's alone. */
export const startSteamChecks: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const record = await profile(ctx, gameIn(readJson(req, 4096) as Record<string, unknown> | null));
  return ok({ run: await start(ctx, record, 'checks', `an agent on ${key.name}`) });
};

/** The runs this PC is to open a window for. Best effort: a beat never fails over it. */
export async function steamRunsFor(ctx: Ctx, machine: string): Promise<{ id: string; name: string }[]> {
  try {
    const out = [];
    for (const r of await ctx.store.getSteamRecords()) {
      if (!r.upload || fold(r.upload.machine) !== fold(machine)) continue;
      const [{ runs }, said] = await Promise.all([runsOf(ctx, r.game), saidOf(ctx, r.game)]);
      for (const run of runs)
        if (asItIs(run, said, ctx.now()).state === 'asked' && fold(run.upload.machine) === fold(machine)) out.push({ id: run.id, name: run.upload.name });
    }
    return out;
  } catch (e) {
    console.error(`Reading the Steam uploads failed: ${(e as Error).message}`);
    return [];
  }
}

/** The packages this PC is to look at, each with what it last said of it, so it only calls about a change. Best effort too. */
export async function steamPackagesFor(ctx: Ctx, machine: string): Promise<SteamPackageWatch[]> {
  try {
    const out: SteamPackageWatch[] = [];
    for (const { game, upload } of await ctx.store.getSteamRecords()) {
      if (!upload || fold(upload.machine) !== fold(machine)) continue;
      const known = await packagedOf(ctx, game, upload);
      out.push({ game, package: upload.package, build: known?.build ?? null, builtAt: known?.builtAt ?? null });
    }
    return out;
  } catch (e) {
    console.error(`Reading the Steam packages failed: ${(e as Error).message}`);
    return [];
  }
}

/** POST /api/v1/steam/packaged {game, machine, package, build, builtAt}: the finished package on the PC is another build. */
export const steamPackaged: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = readJson(req, 4096) as Record<string, unknown> | null;
  const { upload, game } = await profile(ctx, gameIn(raw));
  const { machine, package: folder, build, builtAt } = raw!;
  if (typeof machine !== 'string' || fold(machine) !== fold(upload.machine) || folder !== upload.package)
    throw new HttpError(409, `${game}'s Steam profile names another PC or package`);
  if (typeof build !== 'string' || !isSteamBuildName(build)) throw new HttpError(400, 'build must be a version and commit, such as v1.2.0 (abc1234)');
  const at = typeof builtAt === 'string' ? Date.parse(builtAt) : NaN;
  if (Number.isNaN(at)) throw new HttpError(400, 'builtAt must be a date and time');
  await ctx.store.putSteamDoc(docOf('packaged', game), { machine: upload.machine, package: folder, build, builtAt: new Date(at).toISOString() } satisfies Packaged);
  return ok({ ok: true });
};

/** POST /api/v1/steam/pc: the window on the PC takes a run, asks to begin a step, and says how it ended. */
export const steamPc: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = readJson(req, 8192) as Record<string, unknown> | null;
  const id = typeof raw?.id === 'string' ? raw.id : '';
  const machine = typeof raw?.machine === 'string' ? raw.machine : '';
  let game: string | null = null;
  let doc: Runs = { runs: [], built: [] };
  for (const r of await ctx.store.getSteamRecords()) {
    const d = await runsOf(ctx, r.game);
    if (d.runs.some((x) => x.id === id)) [game, doc] = [r.game, d];
  }
  const run = doc.runs.find((r) => r.id === id);
  if (!game || !run || fold(run.upload.machine) !== fold(machine)) throw new HttpError(404, 'No such upload for this PC');
  const now = ctx.now();
  const at = now.toISOString();
  const save = async (next: SteamRun) => {
    const uploaded = steamRunUploaded(next) && !doc.built.includes(next.appId);
    await ctx.store.putSteamDoc(docOf('runs', game!), {
      runs: doc.runs.map((r) => (r.id === id ? next : r)),
      built: uploaded ? [...doc.built, next.appId] : doc.built,
    } satisfies Runs);
    const body: SteamPcResponse = { run: next };
    return ok(body);
  };
  const said = await saidOf(ctx, game);
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? maskSecrets(v.trim()).slice(0, 500) : null);
  const step = raw!.step as number;
  const goesOn = () => {
    if (said.stopped.includes(id)) throw new HttpError(409, 'It was stopped on the Releases tab');
    if (doc.runs[0]!.id !== id) throw new HttpError(409, 'Another one was started since');
    if (run.state !== 'running') throw new HttpError(409, 'It has ended');
  };

  switch (raw!.do) {
    case 'take':
      if (asItIs(run, said, now).state !== 'asked') throw new HttpError(409, 'It was taken already, stopped, or asked for too long ago');
      return save({ ...run, state: 'running', seenAt: at });
    case 'alive':
      goesOn();
      return save({ ...run, seenAt: at });
    case 'begin': {
      goesOn();
      if (!Number.isInteger(step) || step < 0 || step >= steamRunSteps(run))
        throw new HttpError(403, "This run doesn't do that step: only the owner starts an upload");
      if (run.steps.some((s, i) => (i < step ? s.state !== 'ok' : i > step ? s.state !== 'waiting' : s.state !== 'waiting' && s.state !== 'running')))
        throw new HttpError(409, 'The steps go in order, each once');
      return save({ ...run, seenAt: at, steps: run.steps.map((s, i) => (i === step ? { state: 'running', at, note: null } : s)) });
    }
    case 'end': {
      // Taken even after a stop or a silence: what got to Steam must not be lost.
      if (run.steps[step]?.state !== 'running') throw new HttpError(409, "That step isn't running");
      const done = raw!.ok === true;
      const note = text(raw!.note);
      const steps = run.steps.map((s, i) => (i === step ? { state: done ? ('ok' as const) : ('failed' as const), at, note } : s));
      const uploads = run.upload.steps[step]!.kind === 'upload';
      const buildId = uploads && Number.isSafeInteger(raw!.buildId) && (raw!.buildId as number) > 0 ? (raw!.buildId as number) : run.buildId;
      const last = !done || step === steamRunSteps(run) - 1;
      return save({
        ...run,
        steps,
        buildId,
        seenAt: at,
        ...(last ? { state: done ? 'done' : 'failed', endedAt: at, error: done ? null : `${run.upload.steps[step]!.title} failed` } : {}),
      });
    }
    case 'fail':
      if (run.state !== 'running') throw new HttpError(409, 'It has ended');
      return save({
        ...run,
        state: 'failed',
        endedAt: at,
        error: text(raw!.error) ?? 'It stopped',
        steps: run.steps.map((s) => (s.state === 'running' ? { ...s, state: 'failed', at } : s)),
      });
    default:
      throw new HttpError(400, 'do must be take, alive, begin, end or fail');
  }
};

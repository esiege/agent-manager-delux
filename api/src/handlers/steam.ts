// Steam promotion (shared/src/steam.ts): what's live on staging and for players, and the owner's
// Promote to production and Roll back. Owner only: a machine key can't read or change any of it.
// The publisher key goes to Steam in a header, never in an address, an answer or an error.

import { randomUUID } from 'node:crypto';
import {
  changesBetween,
  checkSteamConfig,
  LIMITS,
  readSteamBranches,
  readSteamBuilds,
  releaseOfBuild,
  rollbackTarget,
  stagingReleases,
  STEAM_HISTORY,
  STEAM_PRODUCTION_PRODUCT,
  STEAM_PUBLIC_BRANCH,
  type Release,
  type SteamBuild,
  type SteamConfig,
  type SteamGameView,
  type SteamPromotion,
  type SteamRecord,
  type SteamResponse,
} from '@agent-manager-delux/shared';
import { requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
import { inAzure } from '../store';
import { releaseId } from './releases';

const STEAM_API = 'https://partner.steam-api.com';
const TIMEOUT_MS = 10_000;
const BUILDS_READ = 100;
const MAX_RELEASES = 500;
const fold = (s: string) => s.trim().toLowerCase();

const keyOf = (ctx: Ctx) => ctx.env.STEAM_PUBLISHER_KEY?.trim() || null;
/** Off Azure, STEAM_API_URL can point at a pretend Steam to try this out; the site ignores it. */
const apiOf = (ctx: Ctx) => (!inAzure(ctx.env) && ctx.env.STEAM_API_URL) || STEAM_API;

function needKey(ctx: Ctx): string {
  const key = keyOf(ctx);
  if (!key) throw new HttpError(409, "The Steam publisher key isn't in the site's settings yet");
  return key;
}

async function steamGet(ctx: Ctx, call: string, appId: number, extra: Record<string, string> = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${apiOf(ctx)}/ISteamApps/${call}/v1/?${new URLSearchParams({ appid: String(appId), ...extra })}`, {
      headers: { 'x-webapi-key': needKey(ctx) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, "Steam didn't answer; try again in a minute");
  }
  if (res.status === 401 || res.status === 403)
    throw new HttpError(
      502,
      `Steam refused the publisher key for app ${appId} (${res.status}): check that the key's group has this app, and any IP limit on the key`,
    );
  if (!res.ok) throw new HttpError(502, `Steam answered ${res.status} to ${call}`);
  return res.json().catch(() => null);
}

interface Live {
  staging: number | null;
  production: number | null;
  descriptions: Map<number, string | null>;
}

async function readSteam(ctx: Ctx, config: SteamConfig): Promise<Live> {
  const [betas, history] = await Promise.all([
    steamGet(ctx, 'GetAppBetas', config.appId),
    steamGet(ctx, 'GetAppBuilds', config.appId, { count: String(BUILDS_READ) }),
  ]);
  const branches = readSteamBranches(betas);
  const builds = readSteamBuilds(history);
  if (!branches || !builds)
    throw new HttpError(502, `Steam's ${branches ? 'build' : 'branch'} list isn't in a form the manager knows, so nothing can be promoted`);
  // Without these two, "nothing is live" would be a guess.
  if (!branches.has(STEAM_PUBLIC_BRANCH)) throw new HttpError(502, "Steam's branch list has no default branch, so what players have isn't known");
  const staging = config.stagingBranch.toLowerCase();
  if (!branches.has(staging)) throw new HttpError(502, `App ${config.appId} has no branch named ${config.stagingBranch}: make it in Steamworks`);
  return {
    staging: branches.get(staging)!,
    production: branches.get(STEAM_PUBLIC_BRANCH)!,
    descriptions: new Map(builds.map((b) => [b.buildId, b.description])),
  };
}

const configOf = (r: SteamRecord): SteamConfig => ({
  game: r.game,
  appId: r.appId,
  steamId: r.steamId,
  stagingBranch: r.stagingBranch,
  promotions: r.promotions,
});

/** Changes one game's record, read again first so another game's change isn't lost. */
async function change(ctx: Ctx, game: string, edit: (r: SteamRecord) => SteamRecord): Promise<SteamRecord> {
  const records = await ctx.store.getSteamRecords();
  const i = records.findIndex((r) => fold(r.game) === fold(game));
  if (i < 0) throw new HttpError(404, `${game} isn't set up for Steam`);
  records[i] = edit(records[i]!);
  await ctx.store.putSteamRecords(records);
  return records[i]!;
}

const recordOf = async (ctx: Ctx, game: string) => (await ctx.store.getSteamRecords()).find((r) => fold(r.game) === fold(game)) ?? null;
const releasesOf = async (ctx: Ctx, game: string) => stagingReleases(await ctx.store.listReleases(MAX_RELEASES), game);

function end(p: SteamPromotion, state: 'live' | 'stopped', at: string): (r: SteamRecord) => SteamRecord {
  return (r) => (r.pending?.id === p.id ? { ...r, pending: null, history: [{ ...p, state, endedAt: at }, ...r.history].slice(0, STEAM_HISTORY) } : r);
}

/** Steam shows the waiting build live: ends the promotion and records the production release. */
async function settle(ctx: Ctx, record: SteamRecord, live: Live, own: readonly Release[]): Promise<SteamRecord> {
  const p = record.pending;
  if (!p || live.production !== p.buildId) return record;
  const at = ctx.now().toISOString();
  const shipped = p.kind === 'promote' ? (own.find((r) => r.version === p.version) ?? null) : null;
  if (shipped) {
    const before = own.find((r) => r.version === p.fromVersion) ?? null;
    const { loop, ...rest } = shipped;
    const id = releaseId(shipped.project, shipped.agentName, shipped.version, STEAM_PRODUCTION_PRODUCT);
    const release: Release = {
      ...rest,
      id,
      ...(loop ? { loop } : {}),
      product: STEAM_PRODUCTION_PRODUCT,
      type: 'game',
      url: `https://store.steampowered.com/app/${record.appId}`,
      links: [],
      notes: changesBetween(own, before, shipped, LIMITS.releaseNotesLength).notes,
      comment: `Steam build ${p.buildId}, promoted from ${record.stagingBranch}.`,
      // Its pictures are stored under the staging release's id.
      screenshots: [],
      releasedAt: at,
      createdAt: (await ctx.store.getRelease(id))?.createdAt ?? at,
      updatedAt: at,
    };
    // Before the promotion ends: if this fails, the next look tries again.
    await ctx.store.putRelease(release);
  }
  return change(ctx, record.game, end(p, 'live', at));
}

async function view(ctx: Ctx, stored: SteamRecord): Promise<SteamGameView> {
  let record = stored;
  const base = { staging: null, production: null, previous: null, changes: null, changesCount: 0 };
  try {
    const own = await releasesOf(ctx, record.game);
    const live = await readSteam(ctx, record);
    record = await settle(ctx, record, live, own);
    const matched = (id: number | null) => (id ? releaseOfBuild(own, live.descriptions.get(id) ?? null) : null);
    const build = (id: number | null): SteamBuild | null => {
      const r = matched(id);
      return id ? { buildId: id, description: live.descriptions.get(id) ?? null, release: r && { id: r.id, version: r.version, title: r.title } } : null;
    };
    const changes =
      live.staging === live.production
        ? { notes: null, count: 0 }
        : changesBetween(own, matched(live.production), matched(live.staging), LIMITS.releaseNotesLength);
    return {
      config: configOf(record),
      staging: build(live.staging),
      production: build(live.production),
      pending: record.pending,
      history: record.history.slice(0, 10),
      previous: rollbackTarget(record.history, live.production),
      changes: changes.notes,
      changesCount: changes.count,
      error: null,
    };
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    return { ...base, config: configOf(record), pending: record.pending, history: record.history.slice(0, 10), error: e.message };
  }
}

/** GET /api/v1/releases/steam: every game set up for Steam, as Steam has it now. */
export const listSteam: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const records = await ctx.store.getSteamRecords();
  const games: SteamGameView[] = [];
  // One at a time: settling one writes the document they share.
  for (const r of records) games.push(await view(ctx, r));
  const body: SteamResponse = { keySet: Boolean(keyOf(ctx)), games };
  return ok(body);
};

function gameIn(raw: Record<string, unknown> | null): string {
  const game = typeof raw?.game === 'string' ? raw.game.trim() : '';
  if (!game || game.length > LIMITS.idLength) throw new HttpError(400, 'game is required: the project, as its releases name it');
  return game;
}

/** POST /api/v1/releases/steam/settings: sets a game up, or removes it. Turning promotions on checks Steam first. */
export const saveSteamSettings: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as Record<string, unknown> | null;
  const game = gameIn(raw);
  const before = await recordOf(ctx, game);
  if (raw!.config === null) {
    if (before?.pending) throw new HttpError(409, 'A promotion is waiting: finish it or stop waiting first');
    await ctx.store.putSteamRecords((await ctx.store.getSteamRecords()).filter((r) => fold(r.game) !== fold(game)));
    return ok({ ok: true });
  }
  const checked = checkSteamConfig(raw!.config);
  if (!checked.ok) throw new HttpError(400, checked.error);
  const config = checked.value;
  const otherApp = before && before.appId !== config.appId;
  if (before?.pending && (otherApp || before.stagingBranch !== config.stagingBranch))
    throw new HttpError(409, 'A promotion is waiting: finish it or stop waiting first');
  if (config.promotions) await readSteam(ctx, { game, ...config });
  const record: SteamRecord = {
    game: before?.game ?? game,
    ...config,
    pending: before?.pending ?? null,
    // Another app's builds are nothing to roll back to.
    history: otherApp ? [] : (before?.history ?? []),
    updatedAt: ctx.now().toISOString(),
    updatedBy: owner.login,
  };
  const others = (await ctx.store.getSteamRecords()).filter((r) => fold(r.game) !== fold(game));
  await ctx.store.putSteamRecords([...others, record]);
  return ok({ ok: true });
};

/** POST /api/v1/releases/steam/promote: makes staging's build, or the one before, live for players. */
export const promoteSteam: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as Record<string, unknown> | null;
  const game = gameIn(raw);
  const { kind, buildId, liveBuildId } = raw!;
  if (kind !== 'promote' && kind !== 'rollback') throw new HttpError(400, 'kind must be promote or rollback');
  if (!Number.isInteger(buildId) || (buildId as number) < 1) throw new HttpError(400, 'buildId is required: the build to make live');
  if (liveBuildId !== null && !Number.isInteger(liveBuildId))
    throw new HttpError(400, 'liveBuildId is required: the build that was live when you confirmed, or null');
  const record = await recordOf(ctx, game);
  if (!record) throw new HttpError(404, `${game} isn't set up for Steam`);
  if (!record.promotions) throw new HttpError(409, `Promotions are off for ${record.game}: turn them on in Steam settings`);
  const key = needKey(ctx);
  if (record.pending) throw new HttpError(409, 'A promotion is already waiting for Steam');

  const live = await readSteam(ctx, record);
  if (live.production !== liveBuildId) throw new HttpError(409, 'What players have changed since you looked: check it again before you promote');
  if (live.production === buildId) throw new HttpError(409, `Build ${buildId} is already live for players`);
  const target = kind === 'promote' ? live.staging : (rollbackTarget(record.history, live.production)?.buildId ?? null);
  if (target !== buildId)
    throw new HttpError(
      409,
      kind === 'promote' ? 'Staging has another build now: check it again before you promote' : "That isn't the build that was live before",
    );

  const own = await releasesOf(ctx, record.game);
  const versionOf = (id: number | null) => (id ? (releaseOfBuild(own, live.descriptions.get(id) ?? null)?.version ?? null) : null);
  const at = ctx.now().toISOString();
  const promotion: SteamPromotion = {
    id: randomUUID(),
    kind,
    buildId: buildId as number,
    version: versionOf(target) ?? (kind === 'rollback' ? (rollbackTarget(record.history, live.production)?.version ?? null) : null),
    fromBuildId: live.production,
    fromVersion: versionOf(live.production),
    state: 'waiting',
    note: null,
    by: owner.login,
    at,
    endedAt: null,
  };
  // Saved before Steam is asked, so an answer that gets lost still leaves it on the page.
  await change(ctx, record.game, (r) => {
    if (r.pending) throw new HttpError(409, 'A promotion is already waiting for Steam');
    return { ...r, pending: promotion };
  });
  const undo = () => change(ctx, record.game, (r) => (r.pending?.id === promotion.id ? { ...r, pending: null } : r));
  const note = (text: string) => change(ctx, record.game, (r) => (r.pending?.id === promotion.id ? { ...r, pending: { ...r.pending, note: text } } : r));

  let res: Response | null = null;
  try {
    res = await fetch(`${apiOf(ctx)}/ISteamApps/SetAppBuildLive/v2/`, {
      method: 'POST',
      headers: { 'x-webapi-key': key },
      body: new URLSearchParams({
        appid: String(record.appId),
        buildid: String(target),
        betakey: STEAM_PUBLIC_BRANCH,
        steamid: record.steamId,
        ...(promotion.version ? { description: promotion.version } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // Steam may have taken it: only its branch list can say.
  }
  if (!res || res.status >= 500) {
    await note("Steam didn't confirm it got this. It may still go through: check your phone and Steamworks.");
  } else if (!res.ok) {
    await undo();
    throw new HttpError(
      502,
      `Steam refused to make build ${target} live (${res.status}): check that the approving account has the Edit App and Publish permissions`,
    );
  } else if (res.status === 201) {
    await note('Approve it in the Steam mobile app.');
  } else {
    // Steam can also answer 200 with a result other than 1 (its "OK").
    const answer = (await res.json().catch(() => null)) as { response?: { result?: unknown; message?: unknown } } | null;
    const result = answer?.response?.result;
    if (result !== undefined && Number(result) !== 1) {
      await undo();
      throw new HttpError(502, `Steam refused to make build ${target} live (result ${String(result).slice(0, 20)})`);
    }
  }
  return ok(await view(ctx, (await recordOf(ctx, record.game))!));
};

/** POST /api/v1/releases/steam/stop {"game"}: stops waiting. It can't take the request back from Steam. */
export const stopSteamWait: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const game = gameIn(readJson(req, 4096) as Record<string, unknown> | null);
  const record = await recordOf(ctx, game);
  if (!record?.pending) throw new HttpError(404, 'Nothing is waiting for Steam');
  return ok(await view(ctx, await change(ctx, game, end(record.pending, 'stopped', ctx.now().toISOString()))));
};

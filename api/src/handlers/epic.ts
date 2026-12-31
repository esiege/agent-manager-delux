// Epic Games Store releases (shared/src/epic.ts): what's new since the version that's live there, and
// the owner's word that a version is live. Owner only. Nothing here talks to Epic: it has no API for it.

import {
  changesBetween,
  checkEpicConfig,
  EPIC_HISTORY,
  EPIC_PRODUCTION_PRODUCT,
  LIMITS,
  type EpicConfig,
  type EpicGameView,
  type EpicRecord,
  type EpicResponse,
} from '@agent-manager-delux/shared';
import { requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
import { gameIn, putProduction, releasesOf } from './storeReleases';

const fold = (s: string) => s.trim().toLowerCase();

export async function epicView(ctx: Ctx, r: EpicRecord): Promise<EpicGameView> {
  const own = await releasesOf(ctx, r.game);
  const latest = own[0] ?? null;
  const live = r.history[0] ?? null;
  const changes = changesBetween(own, own.find((x) => x.version === live?.version) ?? null, latest, LIMITS.releaseNotesLength);
  return {
    config: { game: r.game, portalUrl: r.portalUrl, storeUrl: r.storeUrl },
    latest: latest && { id: latest.id, version: latest.version, title: latest.title },
    live,
    changes: changes.notes,
    changesCount: changes.count,
  };
}

/** GET /api/v1/releases/epic: every game set up for Epic. */
export const listEpic: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const body: EpicResponse = { games: await Promise.all((await ctx.store.getEpicRecords()).map((r) => epicView(ctx, r))) };
  return ok(body);
};

/** Sets a game up for Epic, keeping what's been live. */
export async function saveEpicProfile(ctx: Ctx, by: string, game: string, config: Omit<EpicConfig, 'game'>): Promise<void> {
  const records = await ctx.store.getEpicRecords();
  const before = records.find((r) => fold(r.game) === fold(game));
  const record: EpicRecord = { game: before?.game ?? game, ...config, history: before?.history ?? [], updatedAt: ctx.now().toISOString(), updatedBy: by };
  await ctx.store.putEpicRecords([...records.filter((r) => r !== before), record]);
}

/** POST /api/v1/releases/epic/settings: sets a game up, or removes it. */
export const saveEpicSettings: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as Record<string, unknown> | null;
  const game = gameIn(raw);
  if (raw!.config === null) {
    await ctx.store.putEpicRecords((await ctx.store.getEpicRecords()).filter((r) => fold(r.game) !== fold(game)));
    return ok({ ok: true });
  }
  const checked = checkEpicConfig(raw!.config);
  if (!checked.ok) throw new HttpError(400, checked.error);
  await saveEpicProfile(ctx, owner.login, game, checked.value);
  return ok({ ok: true });
};

/** POST /api/v1/releases/epic/live: the owner pushed a version to Live on Epic; its production release is recorded. */
export const markEpicLive: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 4096) as Record<string, unknown> | null;
  const game = gameIn(raw);
  const records = await ctx.store.getEpicRecords();
  const i = records.findIndex((r) => fold(r.game) === fold(game));
  if (i < 0) throw new HttpError(404, `${game} isn't set up for Epic`);
  const record = records[i]!;
  const own = await releasesOf(ctx, record.game);
  const shipped = own.find((r) => r.version === raw!.version);
  if (!shipped) throw new HttpError(400, `version is required: one of ${record.game}'s releases`);
  const live = record.history[0] ?? null;
  if (live?.version === shipped.version) throw new HttpError(409, `${shipped.version} is already marked live on Epic`);
  const before = own.find((r) => r.version === live?.version) ?? null;
  await putProduction(ctx, own, shipped, before, {
    product: EPIC_PRODUCTION_PRODUCT,
    url: record.storeUrl ?? record.portalUrl,
    comment: 'Live on the Epic Games Store.',
  });
  records[i] = { ...record, history: [{ version: shipped.version, at: ctx.now().toISOString(), by: owner.login }, ...record.history].slice(0, EPIC_HISTORY) };
  await ctx.store.putEpicRecords(records);
  return ok(await epicView(ctx, records[i]!));
};

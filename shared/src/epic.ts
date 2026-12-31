// Epic Games Store releases. Epic has no way for a site to make a build live: on its Release
// Management page the owner pushes a build to the Stage sandbox, Epic's team reviews it, and the owner
// pushes it to Live. So the manager can't read or change Epic: it shows what's new since the version
// the owner last said is live, links to that page, and records the release once they say it's out.
// https://dev.epicgames.com/docs/epic-games-store/publishing-tools/publishing-process/release-management

/** The product Epic's production releases are recorded under: apart from Steam's, which can be on another version. */
export const EPIC_PRODUCTION_PRODUCT = 'Production (Epic)';
export const EPIC_HISTORY = 50;
export const EPIC_PORTAL = 'https://dev.epicgames.com/portal';

export interface EpicConfig {
  /** The game as releases name it. */
  game: string;
  /** The game's page in Epic's Dev Portal. */
  portalUrl: string;
  /** Its store page; null before it has one. */
  storeUrl: string | null;
}

/** A version the owner said is live. */
export interface EpicLive {
  version: string;
  at: string;
  by: string;
}

/** Stored, one for each game. */
export interface EpicRecord extends EpicConfig {
  /** Newest first: the first is what's live. */
  history: EpicLive[];
  updatedAt: string;
  updatedBy: string;
}

export interface EpicGameView {
  config: EpicConfig;
  /** The newest release agents announced. */
  latest: { id: string; version: string; title: string | null } | null;
  live: EpicLive | null;
  changes: string | null;
  changesCount: number;
}

/** GET /api/v1/releases/epic, as the owner. */
export interface EpicResponse {
  games: EpicGameView[];
}

/** POST /api/v1/releases/epic/settings, as the owner. `config` null removes the game's. */
export interface EpicSettingsInput {
  game: string;
  config: Omit<EpicConfig, 'game'> | null;
}

/** POST /api/v1/releases/epic/live {"game","version"}: the owner says a version is live on Epic. */
export interface EpicLiveInput {
  game: string;
  version: string;
}

function onHost(raw: unknown, host: string): string | null {
  if (typeof raw !== 'string' || raw.length > 500) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'https:' && url.hostname === host && !url.username && !url.port ? url.toString() : null;
  } catch {
    return null;
  }
}

export function checkEpicConfig(raw: unknown): { ok: true; value: Omit<EpicConfig, 'game'> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'config must be an object' };
  const r = raw as Record<string, unknown>;
  const portalUrl = onHost(r.portalUrl, 'dev.epicgames.com');
  if (!portalUrl) return { ok: false, error: "The Dev Portal link is the game's page there: it starts with https://dev.epicgames.com/" };
  const given = r.storeUrl === undefined || r.storeUrl === null || r.storeUrl === '' ? null : r.storeUrl;
  const storeUrl = given === null ? null : onHost(given, 'store.epicgames.com');
  if (given !== null && !storeUrl) return { ok: false, error: 'The store page starts with https://store.epicgames.com/' };
  return { ok: true, value: { portalUrl, storeUrl } };
}

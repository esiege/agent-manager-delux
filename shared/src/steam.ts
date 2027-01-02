// Steam promotion: a game's agents upload each build to Steam and set it live on a staging branch;
// the owner makes that same build live for players from the Releases tab (no rebuild, no agent).
// The manager talks to Steam's Web API with the publisher key in the site's settings
// (STEAM_PUBLISHER_KEY), which never reaches the browser. For a released game Steam also asks an
// account to approve the change in its mobile app, so a promotion waits until Steam shows it live.
// https://partner.steamgames.com/doc/webapi/ISteamApps

import { releasedAtOf, releaseTypeOf, type Release } from './contract';
import { checkSteamUpload, steamRunActive, type SteamRun, type SteamUpload, type SteamUploadView } from './steamUpload';

/** Steam's name for the branch players get, in its Web API. */
export const STEAM_PUBLIC_BRANCH = 'public';
/** The product production releases are recorded under, so each has its own entry and Latest. */
export const STEAM_PRODUCTION_PRODUCT = 'Production';
/** Promotions kept for each game. */
export const STEAM_HISTORY = 50;

export interface SteamConfig {
  /** The game as releases name it. */
  game: string;
  appId: number;
  /** SteamID64 of the account that approves on its phone, '' while promotions are off. Text: it's past what a number holds. */
  steamId: string;
  stagingBranch: string;
  /** Off until the owner turns it on, which needs a check of Steam to pass. */
  promotions: boolean;
  /** Uploading from a PC (steamUpload.ts). Null: none; left out in a change: as it was. */
  upload?: SteamUpload | null;
}

/** 'waiting': sent to Steam, not live yet. 'live': Steam showed it live. 'stopped': the owner stopped waiting. */
export type SteamPromotionState = 'waiting' | 'live' | 'stopped';

export interface SteamPromotion {
  id: string;
  kind: 'promote' | 'rollback';
  buildId: number;
  /** The release the build matched, when one did. */
  version: string | null;
  /** What was live before, to roll back to. */
  fromBuildId: number | null;
  fromVersion: string | null;
  state: SteamPromotionState;
  /** What Steam said, when there's something to know. */
  note: string | null;
  by: string;
  at: string;
  /** When the manager saw it live, or the owner stopped waiting. */
  endedAt: string | null;
}

/** Stored, one for each game. */
export interface SteamRecord extends SteamConfig {
  pending: SteamPromotion | null;
  /** Newest first. */
  history: SteamPromotion[];
  updatedAt: string;
  updatedBy: string;
}

export interface SteamBuild {
  buildId: number;
  description: string | null;
  /** The game's release whose version the description names. */
  release: { id: string; version: string; title: string | null } | null;
}

export interface SteamGameView {
  config: SteamConfig;
  staging: SteamBuild | null;
  production: SteamBuild | null;
  pending: SteamPromotion | null;
  history: SteamPromotion[];
  /** What Roll back puts live: the build before the one that's live now. */
  previous: { buildId: number; version: string | null } | null;
  /** The change notes a promotion would bring players. */
  changes: string | null;
  /** How many releases those cover. */
  changesCount: number;
  /** Why Steam couldn't be read. */
  error: string | null;
  /** The uploads from a PC, when the profile has that. */
  upload: SteamUploadView | null;
}

/** GET /api/v1/releases/steam, as the owner. */
export interface SteamResponse {
  /** Whether the publisher key is in the site's settings. Never the key. */
  keySet: boolean;
  games: SteamGameView[];
}

/** POST /api/v1/releases/steam/settings, as the owner. `config` null removes the game's. */
export interface SteamSettingsInput {
  game: string;
  config: Omit<SteamConfig, 'game'> | null;
}

/** POST /api/v1/releases/steam/promote, as the owner. */
export interface SteamPromoteInput {
  game: string;
  kind: 'promote' | 'rollback';
  buildId: number;
  /** The build the owner saw live when they confirmed: refused if it changed since. */
  liveBuildId: number | null;
}

const BRANCH = /^[A-Za-z0-9_.-]{1,64}$/;

export function checkSteamConfig(raw: unknown): { ok: true; value: Omit<SteamConfig, 'game'> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'config must be an object' };
  const r = raw as Record<string, unknown>;
  if (!Number.isInteger(r.appId) || (r.appId as number) < 1 || (r.appId as number) > 0xffffffff)
    return { ok: false, error: "The app ID is the number in the game's Steam address" };
  if (typeof r.promotions !== 'boolean') return { ok: false, error: 'promotions must be true or false' };
  // Only promotions need the account that approves.
  const steamId = r.steamId === undefined || r.steamId === null ? '' : r.steamId;
  if (typeof steamId !== 'string' || !(/^7656119\d{10}$/.test(steamId) || (steamId === '' && !r.promotions)))
    return { ok: false, error: 'The SteamID is 17 digits and starts with 7656119' };
  if (typeof r.stagingBranch !== 'string' || !BRANCH.test(r.stagingBranch))
    return { ok: false, error: 'The staging branch is its name in Steamworks: letters, numbers, dots, dashes and underscores' };
  if (['public', 'default'].includes(r.stagingBranch.toLowerCase()))
    return { ok: false, error: 'Staging needs a branch of its own: that one is what players get' };
  const value = { appId: r.appId as number, steamId, stagingBranch: r.stagingBranch, promotions: r.promotions };
  if (r.upload === undefined) return { ok: true, value };
  if (r.upload === null) return { ok: true, value: { ...value, upload: null } };
  const upload = checkSteamUpload(r.upload, value.appId);
  return upload.ok ? { ok: true, value: { ...value, upload: upload.value } } : upload;
}

// ---- Reading Steam's answers ----
// Steam doesn't document what these two calls return, so they're read loosely (a list, or an object
// keyed by build or branch; any letter case), and an answer that doesn't fit is an error, never a guess.

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const field = (o: Record<string, unknown>, ...names: string[]): unknown => {
  for (const [k, v] of Object.entries(o)) if (names.includes(k.toLowerCase())) return v;
  return undefined;
};
const wholeNumber = (v: unknown): number | null => {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
};

function entries(body: unknown, name: string): [string, Record<string, unknown>][] | null {
  const root = isObject(body) ? (field(body, 'response') ?? body) : null;
  const found = isObject(root) ? field(root, name) : undefined;
  if (Array.isArray(found)) return found.filter(isObject).map((v) => ['', v]);
  if (isObject(found)) return Object.entries(found).filter((e): e is [string, Record<string, unknown>] => isObject(e[1]));
  return null;
}

export function readSteamBuilds(body: unknown): { buildId: number; description: string | null }[] | null {
  const list = entries(body, 'builds');
  if (!list) return null;
  const out = [];
  for (const [key, v] of list) {
    const buildId = wholeNumber(field(v, 'buildid')) ?? wholeNumber(key || null);
    if (!buildId) return null;
    const d = field(v, 'description', 'desc');
    out.push({ buildId, description: typeof d === 'string' && d.trim() ? d.trim().slice(0, 300) : null });
  }
  return out;
}

/** Each branch's live build; null for a branch with none. */
export function readSteamBranches(body: unknown): Map<string, number | null> | null {
  const list = entries(body, 'betas');
  if (!list) return null;
  const out = new Map<string, number | null>();
  for (const [key, v] of list) {
    const named = field(v, 'betakey', 'name', 'betaname');
    const name = key || (typeof named === 'string' ? named : '');
    const buildId = wholeNumber(field(v, 'buildid'));
    if (!name || buildId === null) return null;
    out.set(name.toLowerCase(), buildId || null);
  }
  return out;
}

// ---- Builds and releases ----

/** Whether a build's description names a version: "v0.46.0 staging" names 0.46.0, not 0.46 or 0.46.0-rc1. */
export function namesVersion(description: string, version: string): boolean {
  const bare = version.trim().replace(/^v(?=\d)/i, '');
  if (!bare) return false;
  const escaped = bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^0-9A-Za-z.])v?${escaped}(?![0-9A-Za-z]|[.+-][0-9A-Za-z])`, 'i').test(description);
}

const newestFirst = (a: Release, b: Release) => releasedAtOf(b).localeCompare(releasedAtOf(a)) || b.createdAt.localeCompare(a.createdAt);

/** A game's own releases (not its guide's, and not the production ones), newest first. */
export function stagingReleases(releases: readonly Release[], game: string): Release[] {
  const fold = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
  return releases.filter((r) => fold(r.project) === fold(game) && !r.product).sort(newestFirst);
}

export function releaseOfBuild(own: readonly Release[], description: string | null): Release | null {
  if (!description) return null;
  return own.filter((r) => namesVersion(description, r.version)).sort((a, b) => b.version.length - a.version.length)[0] ?? null;
}

/**
 * The change notes from the release that's live (left out) to the one on staging. With nothing known
 * to be live, or staging older than it, just staging's own.
 */
export function changesBetween(own: readonly Release[], live: Release | null, staging: Release | null, max: number): { notes: string | null; count: number } {
  if (!staging || live?.id === staging.id) return { notes: null, count: 0 };
  const from = own.findIndex((r) => r.id === staging.id);
  const to = live ? own.findIndex((r) => r.id === live.id) : -1;
  const span = to > from ? own.slice(from, to) : [staging];
  let notes = '';
  for (const [i, r] of span.entries()) {
    const part = `## ${r.version}${r.title ? `: ${r.title}` : ''}\n\n${r.notes?.trim() || 'No change notes.'}`;
    const more = `\n\n_And ${span.length - i} earlier ${span.length - i === 1 ? 'release' : 'releases'}._`;
    const room = max - 60;
    if (notes.length + part.length + 2 > room) {
      notes = notes ? notes + more : `${part.slice(0, room)}…`;
      break;
    }
    notes += (notes ? '\n\n' : '') + part;
  }
  return { notes, count: span.length };
}

/**
 * What was live before the build that's live now, by the last promotion of it. Not by a roll back to
 * it: the build before that one is the one that was backed out.
 */
export function rollbackTarget(history: readonly SteamPromotion[], liveBuildId: number | null): { buildId: number; version: string | null } | null {
  const last = history.find((p) => p.state === 'live' && p.kind === 'promote' && p.buildId === liveBuildId);
  if (!last?.fromBuildId) return null;
  return { buildId: last.fromBuildId, version: last.fromVersion };
}

// ---- Each release's own part of it ----

/** What a game's Steam setup means for one of its releases: the Deploy to Steam part of its card. */
export interface SteamOfRelease {
  /** The finished package on the PC is this release's build, so it can be uploaded. */
  packaged: boolean;
  /** The release the finished package is of, when it's another one here. */
  packagedVersion: string | null;
  /** This release's last upload or checks. */
  run: SteamRun | null;
  /** Another release's upload or checks, under way on the same PC. */
  otherRun: SteamRun | null;
  /** Its first upload still needs the branch made in Steamworks. */
  branchToMake: boolean;
  staged: boolean;
  live: boolean;
  /** Promote makes this build live: staging's, when it's this release's. */
  promote: SteamBuild | null;
  rollback: SteamGameView['previous'];
  pending: SteamPromotion | null;
}

/**
 * By release id, for the game's own releases: not its guide's, its site's or its production ones.
 * What matches none of them goes to the newest, so it's never out of sight; an upload doesn't, since
 * that would offer one version's build on another's card.
 */
export function steamByRelease(view: SteamGameView, releases: readonly Release[]): Map<string, SteamOfRelease> {
  const own = stagingReleases(releases, view.config.game).filter((r) => releaseTypeOf(r) === 'game');
  const newest = own[0]?.id;
  const buildOf = (name: string | null | undefined) => releaseOfBuild(own, name ?? null);
  const packaged = buildOf(view.upload?.build);
  const runs = (view.upload?.runs ?? []).map((run) => ({ run, of: buildOf(run.upload.build)?.id }));
  const active = runs.find((r) => steamRunActive(r.run));
  const holder = (id: string | null | undefined, version?: string | null) =>
    own.find((r) => r.id === id)?.id ?? own.find((r) => version && r.version === version)?.id ?? newest;
  const staged = view.staging && holder(view.staging.release?.id);
  const waiting = view.pending && holder(null, view.pending.version);
  const back = view.previous && holder(null, view.previous.version);
  const toMake = view.upload?.branchToMake;
  const branchOf = toMake && (runs.find((r) => r.run.id === toMake.run)?.of ?? newest);
  const same = view.staging !== null && view.staging.buildId === view.production?.buildId;
  return new Map(
    own.map((r) => [
      r.id,
      {
        packaged: packaged?.id === r.id,
        packagedVersion: packaged && packaged.id !== r.id ? packaged.version : null,
        run: runs.find((x) => x.of === r.id)?.run ?? null,
        otherRun: active && active.of !== r.id ? active.run : null,
        branchToMake: branchOf === r.id,
        staged: view.staging?.release?.id === r.id,
        live: view.production?.release?.id === r.id,
        promote: staged === r.id && !same ? view.staging : null,
        rollback: back === r.id ? view.previous : null,
        pending: waiting === r.id ? view.pending : null,
      },
    ]),
  );
}

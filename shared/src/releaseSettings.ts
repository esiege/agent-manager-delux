// Release settings: when a game releases and how its versions go up, set by the owner on the
// Releases tab. Versions follow Semantic Versioning's MAJOR.MINOR.PATCH (https://semver.org):
// - MAJOR is the owner's: an agent never raises it.
// - MINOR goes up for a release with enough finished stories since the last one (15 by default).
// - PATCH goes up for any smaller release, such as a critical fix that can't wait.
// The cadence says when a release is due: when the owner says so, on a schedule (days and a time),
// or after a number of finished stories. `agentctl release plan` asks the manager for the next
// version and whether a release is due (planRelease()).

export const RELEASE_CADENCES = ['manual', 'scheduled', 'progress'] as const;
export type ReleaseCadence = (typeof RELEASE_CADENCES)[number];

export const RELEASE_CADENCE_LABEL: Record<ReleaseCadence, string> = {
  manual: 'When you say',
  scheduled: 'On a schedule',
  progress: 'After finished stories',
};

export const SEMVER_DOCS = 'https://semver.org';

export interface ReleaseSettingsValues {
  cadence: ReleaseCadence;
  /** For a scheduled cadence: days of the week (0 Sunday to 6 Saturday), at a time in a time zone. */
  days: number[];
  /** "HH:MM", 24-hour. */
  time: string;
  /** An IANA time zone, such as "America/Los_Angeles". */
  timeZone: string;
  /** For a progress cadence: release once this many stories are finished since the last release. */
  progressStories: number;
  /** MINOR goes up after this many finished stories, or this many PATCH releases, since it last did: PATCH never passes it. */
  minorStories: number;
  /** A critical fix may go out as a patch release between scheduled ones. */
  hotfixes: boolean;
}

export const DEFAULT_RELEASE_SETTINGS: ReleaseSettingsValues = {
  cadence: 'manual',
  days: [1, 2, 3, 4, 5],
  time: '08:00',
  timeZone: 'UTC',
  progressStories: 15,
  minorStories: 15,
  hotfixes: true,
};

/** Stored settings: one record per game, and one with game "" for every game without its own. */
export interface ReleaseSettingsRecord {
  /** The game as releases name it; "" for the default. */
  game: string;
  values: ReleaseSettingsValues;
  updatedAt: string;
  updatedBy: string;
}

/** GET /api/v1/releases/settings, as the owner. */
export interface ReleaseSettingsResponse {
  settings: ReleaseSettingsRecord[];
}

/** POST /api/v1/releases/settings, as the owner. `values` null removes the game's own settings. */
export interface ReleaseSettingsInput {
  game: string;
  values: ReleaseSettingsValues | null;
}

export const STORIES_MAX = 1000;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Checks settings someone sent: the clean values, or what's wrong. */
export function checkReleaseSettings(raw: unknown): { ok: true; values: ReleaseSettingsValues } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'values must be an object' };
  const r = raw as Record<string, unknown>;
  if (!(RELEASE_CADENCES as readonly unknown[]).includes(r.cadence)) return { ok: false, error: `cadence must be one of ${RELEASE_CADENCES.join(', ')}` };
  const days = r.days;
  if (!Array.isArray(days) || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return { ok: false, error: 'days must be a list of days of the week, 0 (Sunday) to 6' };
  if (r.cadence === 'scheduled' && days.length === 0) return { ok: false, error: 'Pick at least one day to release on' };
  if (typeof r.time !== 'string' || !TIME.test(r.time)) return { ok: false, error: 'time must be HH:MM (24-hour)' };
  if (typeof r.timeZone !== 'string' || r.timeZone.length > 64 || !isTimeZone(r.timeZone)) return { ok: false, error: 'timeZone must be a time zone, such as America/New_York' };
  for (const key of ['progressStories', 'minorStories'] as const) {
    const v = r[key];
    if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > STORIES_MAX) return { ok: false, error: `${key} must be a whole number from 1 to ${STORIES_MAX}` };
  }
  if (typeof r.hotfixes !== 'boolean') return { ok: false, error: 'hotfixes must be true or false' };
  return {
    ok: true,
    values: {
      cadence: r.cadence as ReleaseCadence,
      days: [...new Set(days as number[])].sort((a, b) => a - b),
      time: r.time,
      timeZone: r.timeZone,
      progressStories: r.progressStories as number,
      minorStories: r.minorStories as number,
      hotfixes: r.hotfixes,
    },
  };
}

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** The settings a game goes by: its own, else the default, else the built-in ones. */
export function releaseSettingsFor(records: readonly ReleaseSettingsRecord[], game: string): { values: ReleaseSettingsValues; source: 'game' | 'default' | 'built-in' } {
  const own = fold(game) ? records.find((r) => fold(r.game) === fold(game)) : undefined;
  if (own) return { values: own.values, source: 'game' };
  const fallback = records.find((r) => r.game === '');
  if (fallback) return { values: fallback.values, source: 'default' };
  return { values: DEFAULT_RELEASE_SETTINGS, source: 'built-in' };
}

// ---- Versions ----

export interface ParsedVersion {
  prefix: string;
  major: number;
  minor: number;
  patch: number;
  /** Anything after PATCH ("-beta.1"). */
  rest: string;
}

/** "v1.46.0", "1.46", "Web v1.46.0-rc1": the numbers, or null when there are none to go by. */
export function parseVersion(version: string): ParsedVersion | null {
  const m = /^(.*?)(\d+)\.(\d+)(?:\.(\d+))?(.*)$/.exec(version.trim());
  if (!m) return null;
  return { prefix: m[1]!, major: Number(m[2]), minor: Number(m[3]), patch: Number(m[4] ?? 0), rest: m[5]! };
}

export type VersionBump = 'major' | 'minor' | 'patch' | 'same' | 'older' | 'unknown';

/** How `next` differs from `last`. */
export function versionBump(last: string, next: string): VersionBump {
  const a = parseVersion(last);
  const b = parseVersion(next);
  if (!a || !b) return 'unknown';
  if (b.major !== a.major) return b.major > a.major ? 'major' : 'older';
  if (b.minor !== a.minor) return b.minor > a.minor ? 'minor' : 'older';
  if (b.patch !== a.patch) return b.patch > a.patch ? 'patch' : 'older';
  return 'same';
}

/** The next version after `last`: MINOR up (PATCH to 0) or PATCH up, with its prefix kept. */
export function bumpVersion(last: string, part: 'minor' | 'patch'): string | null {
  const v = parseVersion(last);
  if (!v) return null;
  return part === 'minor' ? `${v.prefix}${v.major}.${v.minor + 1}.0` : `${v.prefix}${v.major}.${v.minor}.${v.patch + 1}`;
}

// ---- Schedules ----

/** The wall-clock parts of an instant in a time zone. */
function zoned(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    weekday: 'short',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { year: +get('year'), month: +get('month'), day: +get('day'), hour: +get('hour'), minute: +get('minute'), second: +get('second'), weekday };
}

/** The instant a wall-clock time in a time zone falls on. */
function fromZoned(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  // The zone's offset at the guess, then again at the corrected time (for days the clocks change).
  let at = guess;
  for (let i = 0; i < 2; i++) {
    const z = zoned(new Date(at), timeZone);
    const shown = Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute, z.second);
    at = guess - (shown - at);
  }
  return new Date(at);
}

/** The scheduled release times around `now`: the latest at or before it, and the next after it. */
export function scheduleSlots(values: Pick<ReleaseSettingsValues, 'days' | 'time' | 'timeZone'>, now: Date): { previous: Date | null; next: Date | null } {
  if (values.days.length === 0) return { previous: null, next: null };
  const [hour, minute] = values.time.split(':').map(Number) as [number, number];
  const today = zoned(now, values.timeZone);
  let previous: Date | null = null;
  let next: Date | null = null;
  for (let offset = -7; offset <= 7; offset++) {
    // Walk calendar days in the zone: noon UTC of that date keeps clear of offsets.
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + offset, 12));
    if (!values.days.includes(date.getUTCDay())) continue;
    const slot = fromZoned(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute, values.timeZone);
    if (slot.getTime() <= now.getTime()) previous = slot;
    else if (!next) next = slot;
  }
  return { previous, next };
}

/** Whether two instants fall on the same calendar day in a time zone. */
function sameDay(a: Date, b: Date, timeZone: string): boolean {
  const x = zoned(a, timeZone);
  const y = zoned(b, timeZone);
  return x.year === y.year && x.month === y.month && x.day === y.day;
}

// ---- The plan ----

/** A finished story since the last release, as `release plan` lists it. */
export interface PlanStory {
  story: string;
  at: string;
}

/**
 * The person asked for a release now (Request one now, in Release settings): a High priority task on
 * the game's board that loops take first, and the plan says a release is due until one goes out.
 * Kept on the game's task project (TaskProject.releaseRequest).
 */
export interface ReleaseRequest {
  at: string;
  by: string;
  /** The task it added, on the game's Tasks board; null when it couldn't add one. */
  task: string | null;
}

/** POST /api/v1/releases/request {"game"}, as the owner. */
export interface ReleaseRequestInput {
  game: string;
}

export interface ReleaseRequestResponse {
  request: ReleaseRequest;
  /** False when one was already asked for and is still open: that one stands. */
  created: boolean;
  /** The task on the Tasks tab. */
  taskUrl: string | null;
  plan: ReleasePlan;
  /** What happens next, in a sentence for the person. */
  delivery: string;
}

/** POST /api/v1/releases/cancel {"game"}, as the owner: the request that was cancelled. */
export interface ReleaseCancelResponse {
  cancelled: ReleaseRequest;
  /** Who was told not to release, in a sentence for the person. */
  delivery: string;
}

/** GET /api/v1/releases/plan?game=<name>[&product=<name>]: what the next release should be. */
export interface ReleasePlan {
  game: string;
  product: string | null;
  settings: ReleaseSettingsValues;
  /** Whose settings these are: the game's own, the default for every game, or the built-in ones. */
  source: 'game' | 'default' | 'built-in';
  last: { version: string; releasedAt: string; id: string } | null;
  /** Stories finished since the last release (or in the last 90 days, before the first). */
  storiesSince: number;
  /** Stories finished since MINOR last went up: what the next version goes by. */
  storiesSinceMinor: number;
  /** PATCH releases since then: the last version's PATCH. */
  releasesSinceMinor: number;
  /** The newest stories since the last release, newest first. */
  stories: PlanStory[];
  /** The version to give a release now; null before the first release or when the last one has no numbers. */
  next: string | null;
  bump: 'minor' | 'patch' | null;
  /** A critical fix's version, when hotfixes are allowed. */
  hotfix: string | null;
  /** Whether the cadence says to release now. */
  due: boolean;
  /** Why, in a sentence. */
  why: string;
  /** For a schedule: the next release time. */
  nextAt: string | null;
  /** For a schedule, while a release is due: the scheduled time it missed. */
  dueSince?: string | null;
  /** The person's request for a release now, while no release has gone out since (the game's main product only). */
  requested: ReleaseRequest | null;
  /** The person's instructions for the game's releases: GET /releases/plan adds them. */
  instructions?: import('./releaseInstructions').ReleaseInstructionFile[];
}

export interface PlanInput {
  game: string;
  product: string | null;
  settings: ReleaseSettingsValues;
  source: ReleasePlan['source'];
  last: ReleasePlan['last'];
  stories: PlanStory[];
  /** Stories finished since MINOR last went up; those since the last release when it's left out. */
  storiesSinceMinor?: number;
  now: Date;
  /** The person's open request for a release, if any; one older than the last release is ignored. */
  request?: ReleaseRequest | null;
}

/** Whether a request still stands: nothing was released since it was made. */
export const requestOpen = (request: ReleaseRequest | null | undefined, last: { releasedAt: string } | null): boolean =>
  Boolean(request && (!last || Date.parse(last.releasedAt) < Date.parse(request.at)));

const plural = (n: number, word: string) => (n === 1 ? `${n} ${word}` : `${n} ${word.endsWith('y') ? `${word.slice(0, -1)}ies` : `${word}s`}`);

/** Works out the next version and whether a release is due. `stories` are those since the last release, any order. */
export function planRelease(input: PlanInput): ReleasePlan {
  const { settings: s, last, now } = input;
  const stories = [...input.stories].sort((a, b) => b.at.localeCompare(a.at));
  const count = stories.length;
  const storiesSinceMinor = input.storiesSinceMinor ?? count;
  const releasesSinceMinor = (last && parseVersion(last.version)?.patch) ?? 0;
  const full = releasesSinceMinor >= s.minorStories;
  const bump: 'minor' | 'patch' = full || storiesSinceMinor >= s.minorStories ? 'minor' : 'patch';
  const next = last ? bumpVersion(last.version, bump) : null;
  const hotfix = last && s.hotfixes ? bumpVersion(last.version, full ? 'minor' : 'patch') : null;
  const since = last ? `since ${last.version}` : 'so far';
  let due = false;
  let why: string;
  let nextAt: string | null = null;
  let dueSince: string | null = null;
  if (s.cadence === 'progress') {
    due = count >= s.progressStories;
    why = due
      ? `${plural(count, 'story')} finished ${since}: a release is due (one every ${plural(s.progressStories, 'story')}).`
      : `${plural(count, 'story')} finished ${since}; a release is due at ${s.progressStories}.`;
  } else if (s.cadence === 'scheduled') {
    const { previous, next: soonest } = scheduleSlots(s, now);
    // A release counts for its whole day in the schedule's time zone: one at 07:55 is that day's 08:00 release.
    const lastAt = last ? new Date(last.releasedAt) : null;
    const covers = (slot: Date) => lastAt !== null && (lastAt.getTime() >= slot.getTime() || sameDay(lastAt, slot, s.timeZone));
    const upcoming = soonest && covers(soonest) ? scheduleSlots(s, soonest).next : soonest;
    nextAt = upcoming?.toISOString() ?? null;
    const missed = previous && !covers(previous);
    due = Boolean(missed && count > 0);
    if (due) dueSince = previous!.toISOString();
    why = due
      ? `The release scheduled for ${previous!.toISOString()} hasn't gone out, with ${plural(count, 'story')} finished ${since}: release now.`
      : missed && count === 0
        ? `A release was scheduled for ${previous!.toISOString()}, but nothing was finished ${since}: skip it.`
        : `Released on schedule; the next is at ${nextAt ?? 'no time set'}.`;
  } else {
    why = 'Releases go out when the person says so.';
  }
  const requested = requestOpen(input.request, last) ? input.request! : null;
  if (requested) {
    due = true;
    why =
      `The person asked for a release now (${requested.at.slice(0, 16).replace('T', ' ')} UTC${requested.task ? `, as the High priority task ${requested.task}` : ''}): release now, ` +
      `with ${plural(count, 'story')} finished ${since}. Announcing it with agentctl release closes the request${requested.task ? ' and its task' : ''}.`;
  }
  if (last && !next) why += ` The last version (${last.version}) has no numbers to raise: pick the next one yourself.`;
  if (!last) why += ' There is no release yet: pick the first version yourself (such as 0.1.0 or 1.0.0).';
  return { game: input.game, product: input.product, settings: s, source: input.source, last, storiesSince: count, storiesSinceMinor, releasesSinceMinor, stories: stories.slice(0, 30), next, bump: next ? bump : null, hotfix, due, why, nextAt, dueSince, requested };
}

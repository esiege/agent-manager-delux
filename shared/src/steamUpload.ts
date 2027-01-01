// Uploading a build to Steam from a PC: the part of a game's Steam profile that says which package,
// on which PC, and which of the project's own scripts to run, in order. The owner starts an upload
// on the Releases tab; agents may start the checks only, never the upload. agentctl opens a window
// on that PC, runs the steps there and stops at the first that fails. The Steam sign-in is typed in
// that window, to Steam's own program: what's typed or shown during those steps is never read.

export const STEAM_UPLOAD = {
  /** What every step's script finds the profile's branch in, so the branch is set in one place. */
  branchEnv: 'STEAM_BRANCH',
  steps: 8,
  runsKept: 10,
  /** An order a PC hasn't taken in this time lapses: a window that opens hours later would surprise. */
  askedMs: 10 * 60_000,
  /** The window says it's still there this often, and is taken for closed after `goneMs`. */
  aliveMs: 30_000,
  goneMs: 3 * 60_000,
} as const;

/**
 * 'check': no sign-in, its output is read. 'preview': signs in to Steam, uploads nothing.
 * 'upload': signs in and uploads; only a run the owner started gets to it.
 */
export type SteamStepKind = 'check' | 'preview' | 'upload';

export interface SteamUploadStep {
  title: string;
  kind: SteamStepKind;
  /** A PowerShell script of the project, such as Scripts/steam_upload.ps1. */
  script: string;
  args: string[];
  /** Added while Steam has no build of the app yet. */
  firstArgs: string[];
  /** A check must print each of these. {build}, {app}, {depot} and {branch} stand for the profile's. */
  says: string[];
  /** Words no line may have: of the output (a check), or of SteamPipe's log (the others). */
  never: string[];
  /** The folder SteamPipe's logs go to, for the steps that sign in. */
  logs: string | null;
}

export interface SteamUpload {
  name: string;
  depotId: number;
  machine: string;
  /** The package's folder, inside the project's. */
  package: string;
  /**
   * The one build it may upload: its version and commit, as the package and Steam's build list name it.
   * In a profile it may be '', and only counts while the PC has found no build.txt beside the package;
   * in a run it's always the build the run is for.
   */
  build: string;
  /** Steam has a build of this app already, uploaded some other way. */
  hasBuild: boolean;
  steps: SteamUploadStep[];
}

export type SteamStepState = 'waiting' | 'running' | 'ok' | 'failed';
export interface SteamRunStep {
  state: SteamStepState;
  at: string | null;
  note: string | null;
}

/** 'checks' stops before the upload step, and is all an agent can start. */
export type SteamRunScope = 'checks' | 'upload';
export type SteamRunState = 'asked' | 'running' | 'done' | 'failed' | 'stopped';

export interface SteamRun {
  id: string;
  game: string;
  scope: SteamRunScope;
  /** Steam had no build when it started, so the upload goes live nowhere. */
  first: boolean;
  appId: number;
  branch: string;
  /** The profile as it was then: a change to it doesn't touch a run under way. */
  upload: SteamUpload;
  by: string;
  askedAt: string;
  state: SteamRunState;
  seenAt: string | null;
  endedAt: string | null;
  error: string | null;
  steps: SteamRunStep[];
  /** Steam's number for the build it uploaded. */
  buildId: number | null;
}

/** The upload part of a game's Steam panel. */
export interface SteamUploadView {
  runs: SteamRun[];
  /** The build the next run is for: the finished package's own name, else the profile's. null with neither. */
  build: string | null;
  /** When that package was finished; null when the name is the profile's. */
  builtAt: string | null;
  /** Whether the next upload is the app's first. */
  first: boolean;
  /** Why the PC can't be asked now. */
  why: string | null;
  /** The first upload whose branch the owner hasn't said is made. */
  branchToMake: { run: string; buildId: number | null } | null;
}

/** POST /api/v1/releases/steam/upload, as the owner. `build` and `first` are what they saw when they confirmed. */
export interface SteamUploadStartInput {
  game: string;
  scope: SteamRunScope;
  build: string;
  first: boolean;
}

/** In the heartbeat's answer: a package this PC looks at, and the build it last said is there. */
export interface SteamPackageWatch {
  game: string;
  package: string;
  build: string | null;
  builtAt: string | null;
}
/** POST /api/v1/steam/packaged, with a machine key: the finished package on this PC is another build now. */
export interface SteamPackagedInput {
  game: string;
  machine: string;
  package: string;
  build: string;
  builtAt: string;
}

/** POST /api/v1/steam/pc, with a machine key: the window on the PC says where it is. */
export type SteamPcInput = { id: string; machine: string } & (
  | { do: 'take' }
  | { do: 'alive' }
  | { do: 'begin'; step: number }
  | { do: 'end'; step: number; ok: boolean; note?: string | null; buildId?: number | null }
  | { do: 'fail'; error: string }
);
export interface SteamPcResponse {
  run: SteamRun;
}

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const SCRIPT = /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/){0,6}[A-Za-z0-9_-][A-Za-z0-9_.-]*\.ps1$/;
const FOLDER = /^(?:[A-Za-z0-9_-][A-Za-z0-9_. -]*\/){0,10}[A-Za-z0-9_-][A-Za-z0-9_. -]*$/;
// A switch, or a plain value for the one before it: nothing PowerShell would read as anything else.
const ARG = /^-?[A-Za-z0-9_][A-Za-z0-9_.\\/-]{0,100}$/;
const BUILD = /^[A-Za-z0-9][A-Za-z0-9 .()+_#-]{0,99}$/;
/** Whether a text can name a build: short, on one line, and nothing a script could read as more. */
export const isSteamBuildName = (s: string): boolean => BUILD.test(s);
const KINDS: readonly SteamStepKind[] = ['check', 'preview', 'upload'];

const slashes = (s: string) => s.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
const inside = (v: unknown, shape: RegExp): string | null => {
  if (typeof v !== 'string') return null;
  const s = slashes(v);
  return shape.test(s) && !s.split('/').some((part) => /^\.|\.$/.test(part)) ? s : null;
};
/** A list of texts; one text alone counts as a list of it, nothing as an empty one. */
const texts = (v: unknown, fits: (s: string) => boolean): string[] | null => {
  const list = v === undefined || v === null ? [] : typeof v === 'string' ? [v] : v;
  if (!Array.isArray(list) || list.length > 8) return null;
  const out = list.map((s) => (typeof s === 'string' ? s.trim() : ''));
  return out.every((s) => s && fits(s)) ? out : null;
};
const phrase = (s: string) => s.length <= 200 && !/[\r\n]/.test(s);

type Checked = { ok: true; value: SteamUpload } | { ok: false; error: string };

export function checkSteamUpload(raw: unknown, appId: number): Checked {
  const no = (error: string): Checked => ({ ok: false, error });
  if (!isObject(raw)) return no('upload must be an object');
  const name = typeof raw.name === 'string' ? raw.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 80) return no('The upload needs a name of up to 80 characters');
  const depotId = Number(raw.depotId);
  if (!Number.isInteger(depotId) || depotId < 1 || depotId > 0xffffffff) return no('The depot ID is its number in Steamworks, under SteamPipe, Depots');
  if (depotId === appId) return no("That depot ID is the app's own number");
  const machine = typeof raw.machine === 'string' ? raw.machine.trim() : '';
  if (!machine || machine.length > 100) return no('Name the PC the upload runs on');
  const pack = inside(raw.package, FOLDER);
  if (!pack) return no("The package is a folder inside the project's, such as Saved/Release/Windows");
  const build = typeof raw.build === 'string' ? raw.build.trim() : '';
  if (build && !isSteamBuildName(build)) return no('Name the build to upload, with its version and commit, such as v1.2.0 (abc1234)');
  if (!Array.isArray(raw.steps) || raw.steps.length < 2 || raw.steps.length > STEAM_UPLOAD.steps)
    return no(`It needs 2 to ${STEAM_UPLOAD.steps} steps, the last one the upload`);
  const steps: SteamUploadStep[] = [];
  for (const [i, s] of raw.steps.entries()) {
    const at = `Step ${i + 1}`;
    if (!isObject(s)) return no(`${at} must be an object`);
    const title = typeof s.title === 'string' ? s.title.trim().replace(/\s+/g, ' ') : '';
    if (!title || title.length > 80) return no(`${at} needs a title of up to 80 characters`);
    if (!KINDS.includes(s.kind as SteamStepKind)) return no(`${at} must be a check, a preview or an upload`);
    const kind = s.kind as SteamStepKind;
    const script = inside(s.script, SCRIPT);
    if (!script) return no(`${at} needs a PowerShell script of the project, such as Scripts/steam_upload.ps1`);
    const args = texts(s.args, (a) => ARG.test(a));
    const firstArgs = texts(s.firstArgs, (a) => ARG.test(a));
    if (!args || !firstArgs) return no(`${at}'s arguments can only be switches and plain values, such as -Preview`);
    const says = texts(s.says, phrase);
    const never = texts(s.never, phrase);
    if (!says || !never) return no(`${at}: the text to look for must be a short line`);
    if (kind === 'check' && !says.length && !never.length) return no(`${at} needs the text that says it passed`);
    if (kind !== 'check' && says.length) return no(`${at} signs in to Steam, so its output isn't read: it can't have text it must say`);
    const logs = s.logs === undefined || s.logs === null || s.logs === '' ? null : inside(s.logs, FOLDER);
    if (s.logs && !logs) return no(`${at}'s log folder must be inside the project's`);
    steps.push({ title, kind, script, args, firstArgs, says, never, logs: kind === 'check' ? null : logs });
  }
  if (steps.filter((s) => s.kind === 'upload').length !== 1 || steps.at(-1)!.kind !== 'upload')
    return no('The last step, and only that one, must be the upload');
  // This is what keeps any other build from going up.
  if (!steps.some((s) => s.kind === 'check' && s.says.some((t) => t.includes('{build}'))))
    return no('A check must say which build it found: put {build} in the text it must say');
  return { ok: true, value: { name, depotId, machine, package: pack, build, hasBuild: raw.hasBuild === true, steps } };
}

/** A step's text with the profile's values in it. */
export const fillSteamText = (text: string, run: Pick<SteamRun, 'appId' | 'branch' | 'upload'>): string =>
  text
    .replaceAll('{build}', run.upload.build)
    .replaceAll('{app}', String(run.appId))
    .replaceAll('{depot}', String(run.upload.depotId))
    .replaceAll('{branch}', run.branch);

export const steamStepArgs = (step: SteamUploadStep, first: boolean): string[] => [...step.args, ...(first ? step.firstArgs : [])];

/** How many of the steps a run does. */
export const steamRunSteps = (run: Pick<SteamRun, 'scope' | 'upload'>): number =>
  run.scope === 'upload' ? run.upload.steps.length : run.upload.steps.findIndex((s) => s.kind === 'upload');

/** The first line that has one of the words by itself: ERROR, but not TERRORS or ERRORLEVEL. */
export function lineWith(text: string, words: readonly string[]): string | null {
  const shapes = words.map((w) => new RegExp(`(?<![A-Za-z0-9_])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`));
  return (
    text
      .split(/\r?\n/)
      .find((l) => shapes.some((s) => s.test(l)))
      ?.trim() ?? null
  );
}

/** The number SteamPipe gave the build, from its log. The last one: a log can hold earlier uploads. */
export function steamBuildIdIn(log: string): number | null {
  const found = [...log.matchAll(/\bBuild\s?ID\b["\s:=]{0,4}(\d{1,12})\b/gi)].at(-1);
  return found ? Number(found[1]) || null : null;
}

/** A run as it is now: one nobody took, or whose window went quiet, has ended. */
export function steamRunNow(run: SteamRun, now: Date): SteamRun {
  const since = (at: string | null) => now.getTime() - Date.parse(at ?? run.askedAt);
  if (run.state === 'asked' && since(run.askedAt) > STEAM_UPLOAD.askedMs)
    return { ...run, state: 'failed', error: `${run.upload.machine} didn't open the window in 10 minutes: is it on, with an up-to-date agentctl?` };
  if (run.state === 'running' && since(run.seenAt) > STEAM_UPLOAD.goneMs) {
    const uploading = run.upload.steps.some((s, i) => s.kind === 'upload' && run.steps[i]?.state === 'running');
    return {
      ...run,
      state: 'failed',
      error: `The window on ${run.upload.machine} stopped answering.${uploading ? " The upload may have gone through: look at Steamworks' Builds page before you try again." : ''}`,
    };
  }
  return run;
}
export const steamRunActive = (run: SteamRun): boolean => run.state === 'asked' || run.state === 'running';
/** Whether a build got to Steam in this run. */
export const steamRunUploaded = (run: SteamRun): boolean =>
  run.buildId !== null || run.upload.steps.some((s, i) => s.kind === 'upload' && run.steps[i]?.state === 'ok');

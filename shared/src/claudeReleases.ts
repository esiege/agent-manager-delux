// New Claude models, and moving the PCs' Claude Code to a version that has them. The manager reads
// Claude Code's public release list (npm) and changelog, which names each model as a version adds
// it ("Added Claude Opus 5.6 (`claude-opus-5-6`)"): no API key needed. Each PC's heartbeat says
// which Claude Code it runs; the owner's "Update Claude Code" press asks every PC to move to the
// version it names, at its next heartbeat (reporter/src/claudeUpdate.ts).

/** A model a Claude Code version added, from the changelog. */
export interface ClaudeModelRelease {
  /** The model id, such as claude-opus-5-6. */
  id: string;
  /** Its name as the changelog gives it, such as Claude Opus 5.6. */
  name: string;
  /** The Claude Code version that added it. */
  claudeCode: string;
  /** When that version came out, ISO 8601; null when npm doesn't say. */
  at: string | null;
}

/** What the manager last read of Claude Code's releases. */
export interface ClaudeReleaseInfo {
  /** When it was read, ISO 8601. */
  checkedAt: string;
  /** The newest Claude Code version on npm (its "latest" tag) and when it came out. */
  latest: { version: string; at: string | null } | null;
  /** The version on the "stable" channel, which follows latest a few days behind. */
  stable: string | null;
  /** Models added in the changelog's recent versions, newest first. */
  models: ClaudeModelRelease[];
  /** Why the last read failed, in one line; what was read before is kept. */
  error?: string;
}

/** The changelog versions read for models, newest first: older ones are history. */
export const CHANGELOG_VERSIONS = 60;
/** At most this many models are kept. */
export const MODELS_MAX = 20;
/** Release info is read again once it's a day old: new models come out every few weeks. */
export const RELEASES_STALE_MS = 24 * 60 * 60_000;
/** A model added this long ago or less is new: the Overview's notice shows it. */
export const NEW_MODEL_DAYS = 30;

const ADDED_MODEL = /\bAdded\s+(?:the\s+)?(Claude\s+[A-Z][a-z]+\s+\d+(?:\.\d+)?)[^\n(]*\(`(claude-[a-z]+-\d+(?:-\d+)?)`\)/g;

/** The models each changelog version added, newest version first, from Claude Code's CHANGELOG.md. */
export function parseChangelog(md: string, versions = CHANGELOG_VERSIONS): { version: string; added: { id: string; name: string }[] }[] {
  const out: { version: string; added: { id: string; name: string }[] }[] = [];
  const sections = md.split(/^## /m).slice(1);
  for (const section of sections.slice(0, versions)) {
    const version = section.slice(0, section.indexOf('\n')).trim();
    if (!/^\d+\.\d+\.\d+/.test(version)) continue;
    const added: { id: string; name: string }[] = [];
    for (const m of section.matchAll(ADDED_MODEL)) {
      const [, name = '', id = ''] = m;
      if (!added.some((a) => a.id === id)) added.push({ id, name: name.replace(/\s+/g, ' ') });
    }
    out.push({ version, added });
  }
  return out;
}

/** -1, 0 or 1, comparing dotted versions such as 2.1.354 by their numbers; a missing part counts as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The version in `claude --version`'s output ("2.1.355 (Claude Code)"), or null. */
export function readClaudeVersion(out: string): string | null {
  return /\b(\d+\.\d+\.\d+)\b/.exec(out)?.[1] ?? null;
}

/** A model id's family and version: claude-opus-5-6 is opus 5.6; a date at the end is left out. */
export function modelFamily(id: string): { family: string; version: number[] } | null {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[.*\])?$/.exec(id.trim().toLowerCase());
  if (!m) return null;
  const [, family = '', major, minor] = m;
  return { family, version: minor !== undefined ? [Number(major), Number(minor)] : [Number(major)] };
}

/** "Opus 5.6" for claude-opus-5-6; the id itself when it isn't one. */
export function modelLabel(id: string): string {
  const f = modelFamily(id);
  return f ? `${f.family.charAt(0).toUpperCase()}${f.family.slice(1)} ${f.version.join('.')}` : id;
}

/** Whether model `a` is an older one of `b`'s family. */
export function olderModel(a: string, b: string): boolean {
  const fa = modelFamily(a);
  const fb = modelFamily(b);
  if (!fa || !fb || fa.family !== fb.family) return false;
  return compareVersions(fa.version.join('.'), fb.version.join('.')) < 0;
}

// ---- Updating Claude Code on the PCs ----

/** The Claude Code a PC runs, as its heartbeat tells it. */
export interface ClaudeCodeState {
  /** From `claude --version`; null when it couldn't be run. */
  version: string | null;
  /** When it was read. */
  at: string;
  /**
   * The Claude Code extension in each editor (VS Code, Cursor...): its sessions run the Claude Code
   * that comes with it, not the one on the PATH. Its newest installed version per editor.
   */
  extensions?: ClaudeCodeExtension[];
  /** The last update it tried, if any. */
  update?: ClaudeCodeUpdateAttempt;
}

export interface ClaudeCodeExtension {
  /** The editor's folder name without the dot: vscode, vscode-insiders, cursor, windsurf. */
  editor: string;
  version: string;
}

/** The oldest Claude Code on a PC: its CLI's or an editor extension's; null when none is known. */
export function oldestClaudeCode(state: ClaudeCodeState | null | undefined): string | null {
  const all = [state?.version, ...(state?.extensions ?? []).map((e) => e.version)].filter((v): v is string => typeof v === 'string');
  return all.reduce<string | null>((min, v) => (min === null || compareVersions(v, min) < 0 ? v : min), null);
}

export const CLAUDE_CODE_UPDATE_STATUSES = ['updating', 'updated', 'failed'] as const;
export type ClaudeCodeUpdateStatus = (typeof CLAUDE_CODE_UPDATE_STATUSES)[number];

export interface ClaudeCodeUpdateAttempt {
  /** The request it acted on: its requestedAt. */
  requestedAt: string;
  /** The version it was asked for. */
  version: string;
  status: ClaudeCodeUpdateStatus;
  at: string;
  /** The version it ran before. */
  from?: string | null;
  /** Why it failed, in one line. */
  error?: string;
  /** How many times it has tried this request (1 when left out). */
  tries?: number;
}

/** A failed Claude Code update is tried again this long after its last try, up to this many tries. */
export const CLAUDE_UPDATE_RETRY_MS = 15 * 60_000;
export const CLAUDE_UPDATE_TRIES = 3;

export function claudeUpdateRetryDue(attempt: ClaudeCodeUpdateAttempt, now: Date): boolean {
  return attempt.status === 'failed' && (attempt.tries ?? 1) < CLAUDE_UPDATE_TRIES && now.getTime() - Date.parse(attempt.at) >= CLAUDE_UPDATE_RETRY_MS;
}

/** The owner's "Update Claude Code on all PCs": each PC on an older one moves to this version. */
export interface ClaudeCodeUpdateRequest {
  requestedAt: string;
  by: string;
  /** The version the PCs should run at least. */
  version: string;
}

/** What the heartbeat answer asks of a PC. */
export interface ClaudeCodeUpdateOrder {
  requestedAt: string;
  version: string;
}

/** Whether a PC should be asked to update for this request. */
export function claudeUpdateDue(state: ClaudeCodeState | undefined, request: ClaudeCodeUpdateRequest | null, now: Date): boolean {
  const oldest = oldestClaudeCode(state);
  if (!state || !request || !oldest) return false;
  if (compareVersions(oldest, request.version) >= 0) return false;
  const tried = state.update;
  if (tried && tried.requestedAt === request.requestedAt && !claudeUpdateRetryDue(tried, now)) return false;
  return true;
}

/** One PC, as the Overview's notice lists it. */
export interface ClaudeCodeMachine {
  machine: string;
  beatAt: string;
  /** Null when its agentctl is too old to say, or `claude --version` didn't run. */
  claudeCode: ClaudeCodeState | null;
  /** False when self-updates are off there (agentctl install --no-auto-update). */
  autoUpdate: boolean;
  /** The models its sessions ran in the last week, by id. */
  models: string[];
}

/** A loop whose model is pinned to an older one than a new model of its family. */
export interface PinnedLoop {
  id: string;
  name: string;
  project: string | null;
  model: string;
  /** The newer model of its family. */
  newer: string;
}

/** GET /api/v1/claude-releases, as the owner. */
export interface ClaudeReleasesResponse {
  now: string;
  info: ClaudeReleaseInfo | null;
  /** Models added in the last NEW_MODEL_DAYS days, newest first. */
  newModels: ClaudeModelRelease[];
  /** The Claude Code version the newest of them needs, or null. */
  needs: string | null;
  request: ClaudeCodeUpdateRequest | null;
  machines: ClaudeCodeMachine[];
  pinnedLoops: PinnedLoop[];
  machineNames: Record<string, string>;
}

/** POST /api/v1/claude-releases/update, as the owner. With no version, the latest on npm. */
export interface ClaudeCodeUpdateInput {
  version?: string;
}

export interface ClaudeCodeUpdateResponse {
  ok: true;
  request: ClaudeCodeUpdateRequest;
}

const VERSION = /^\d+\.\d+\.\d+$/;
const ISO = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

/** A heartbeat's claudeCode, or undefined when it doesn't read as one (dropped, not the beat). */
export function readClaudeCodeState(raw: unknown): ClaudeCodeState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (!ISO(r.at)) return undefined;
  const version = typeof r.version === 'string' && VERSION.test(r.version) ? r.version : null;
  const out: ClaudeCodeState = { version, at: r.at };
  if (Array.isArray(r.extensions)) {
    const extensions = r.extensions
      .filter((e): e is { editor: string; version: string } => !!e && typeof e === 'object' && typeof e.editor === 'string' && /^[a-z-]{1,30}$/.test(e.editor) && typeof e.version === 'string' && VERSION.test(e.version))
      .slice(0, 6)
      .map((e) => ({ editor: e.editor, version: e.version }));
    if (extensions.length) out.extensions = extensions;
  }
  const u = r.update as Record<string, unknown> | undefined;
  if (u && typeof u === 'object' && ISO(u.requestedAt) && ISO(u.at) && typeof u.version === 'string' && VERSION.test(u.version) && CLAUDE_CODE_UPDATE_STATUSES.includes(u.status as ClaudeCodeUpdateStatus)) {
    out.update = {
      requestedAt: u.requestedAt,
      version: u.version,
      status: u.status as ClaudeCodeUpdateStatus,
      at: u.at,
      ...(typeof u.from === 'string' && VERSION.test(u.from) ? { from: u.from } : {}),
      ...(typeof u.error === 'string' && u.error ? { error: u.error.slice(0, 300) } : {}),
      ...(typeof u.tries === 'number' && Number.isInteger(u.tries) && u.tries > 0 && u.tries < 100 ? { tries: u.tries } : {}),
    };
  }
  return out;
}

export type ClaudeCodeReadiness =
  | { kind: 'ready' }
  | { kind: 'unknown' }
  | { kind: 'off' }
  | { kind: 'waiting' }
  | { kind: 'updating'; at: string }
  | { kind: 'failed'; at: string; error: string }
  | { kind: 'behind'; oldest: string };

/** Where one PC stands for the version the new models need, and the owner's update request. */
export function claudeCodeReadiness(m: Pick<ClaudeCodeMachine, 'claudeCode' | 'autoUpdate'>, needs: string, request: ClaudeCodeUpdateRequest | null): ClaudeCodeReadiness {
  const oldest = oldestClaudeCode(m.claudeCode);
  if (!oldest) return { kind: 'unknown' };
  if (compareVersions(oldest, needs) >= 0) return { kind: 'ready' };
  const asked = request && compareVersions(request.version, needs) >= 0 ? request : null;
  const attempt = m.claudeCode?.update;
  if (asked && attempt?.requestedAt === asked.requestedAt) {
    if (attempt.status === 'updating') return { kind: 'updating', at: attempt.at };
    if (attempt.status === 'failed') return { kind: 'failed', at: attempt.at, error: attempt.error ?? 'No reason given' };
  }
  if (!m.autoUpdate) return { kind: 'off' };
  if (asked) return { kind: 'waiting' };
  return { kind: 'behind', oldest };
}

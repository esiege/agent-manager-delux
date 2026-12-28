// What a loop's session runs with: its model, effort, fast mode and when it compacts. The owner
// picks them on the loop's card. They go on the command line (--model, --effort, --settings) when
// the manager starts or resumes the loop's session, so they're the loop's own, not its project's.

export const LOOP_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type LoopEffort = (typeof LOOP_EFFORTS)[number];

/** Models offered: aliases follow the latest of each family; full ids pin one. */
export const LOOP_MODELS: { value: string; label: string }[] = [
  { value: 'opus', label: 'Opus (latest)' },
  { value: 'sonnet', label: 'Sonnet (latest)' },
  { value: 'haiku', label: 'Haiku (latest)' },
  { value: 'claude-opus-5-5', label: 'Opus 5.5' },
  { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { value: 'claude-haiku-5-5', label: 'Haiku 5.5' },
  { value: 'claude-fable-5-2', label: 'Fable 5.2' },
];

/** Compact-at choices, in tokens. Claude Code takes no less than 100K. */
export const LOOP_COMPACT_AT = [100_000, 150_000, 200_000, 300_000, 400_000, 600_000, 800_000] as const;

/**
 * What happens to the loop's conversation between its runs, so a run doesn't re-read a long one:
 * light and balanced compact it once it's over a size, fresh starts every run in a new session.
 * During a run, compactAt is the limit; balanced has one of its own when that's unset.
 */
export const LOOP_COMPACT_MODES = ['light', 'balanced', 'fresh'] as const;
export type LoopCompactMode = (typeof LOOP_COMPACT_MODES)[number];
/** Between runs, compact a conversation over this many tokens. */
export const COMPACT_BETWEEN: Record<'light' | 'balanced', number> = { light: 250_000, balanced: 150_000 };
/** Balanced's limit during a run, unless the loop has its own. */
export const BALANCED_COMPACT_AT = 200_000;

/** The limit the loop's session compacts at during a run: its own, else balanced's, else null (the model's). */
export function compactAtOf(s: LoopRunSettings | null | undefined): number | null {
  return s?.compactAt ?? (s?.compact === 'balanced' ? BALANCED_COMPACT_AT : null);
}

/** Each one unset (null or missing) leaves it to the project's settings and the account default. */
export interface LoopRunSettings {
  model?: string | null;
  effort?: LoopEffort | null;
  fastMode?: boolean | null;
  /** Compact once the context passes this many tokens (autoCompactWindow). */
  compactAt?: number | null;
  /** Between runs; unset is off. */
  compact?: LoopCompactMode | null;
}

const MODEL = /^[\w.[\]:/@-]{1,80}$/;

/** The settings as given, or why not. Drops unset ones; null when none is set. */
export function checkLoopRunSettings(raw: unknown): { ok: true; value: LoopRunSettings | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'runSettings must be an object' };
  const r = raw as Record<string, unknown>;
  const out: LoopRunSettings = {};
  for (const key of Object.keys(r)) if (!['model', 'effort', 'fastMode', 'compactAt', 'compact'].includes(key)) return { ok: false, error: `runSettings has no ${key}` };
  if (r.model !== undefined && r.model !== null && r.model !== '') {
    if (typeof r.model !== 'string' || !MODEL.test(r.model.trim())) return { ok: false, error: 'model must be a model name or id, such as opus or claude-opus-5-5' };
    out.model = r.model.trim();
  }
  if (r.effort !== undefined && r.effort !== null) {
    if (!(LOOP_EFFORTS as readonly unknown[]).includes(r.effort)) return { ok: false, error: `effort must be one of ${LOOP_EFFORTS.join(', ')}` };
    out.effort = r.effort as LoopEffort;
  }
  if (r.fastMode !== undefined && r.fastMode !== null) {
    if (typeof r.fastMode !== 'boolean') return { ok: false, error: 'fastMode must be true or false' };
    out.fastMode = r.fastMode;
  }
  if (r.compactAt !== undefined && r.compactAt !== null) {
    if (typeof r.compactAt !== 'number' || !Number.isInteger(r.compactAt) || r.compactAt < 100_000 || r.compactAt > 1_000_000) {
      return { ok: false, error: 'compactAt must be a whole number of tokens from 100000 to 1000000' };
    }
    out.compactAt = r.compactAt;
  }
  if (r.compact !== undefined && r.compact !== null) {
    if (!(LOOP_COMPACT_MODES as readonly unknown[]).includes(r.compact)) return { ok: false, error: `compact must be one of ${LOOP_COMPACT_MODES.join(', ')}` };
    out.compact = r.compact as LoopCompactMode;
  }
  return { ok: true, value: Object.keys(out).length ? out : null };
}

/**
 * A loop that alternates two efforts, a day at each, on its normal queue, so Metrics compares them on
 * the same kind of work. The heartbeat restarts its session between runs when the day changes.
 */
export interface LoopEffortTest {
  /** The first runs on the first day. */
  efforts: [LoopEffort, LoopEffort];
  startedAt: string;
  by: string;
  /** Its own effort from before, which it goes back to when the test ends. Null: the default. */
  before: LoopEffort | null;
}

/** How long each effort runs before the other's turn. */
export const EFFORT_TEST_TURN_MS = 24 * 3_600_000;

/** Whose turn it is, which day of the test it is (from 1), and when the other's turn comes. */
export function effortTestNow(test: Pick<LoopEffortTest, 'efforts' | 'startedAt'>, now: number): { effort: LoopEffort; day: number; until: string } {
  const start = Date.parse(test.startedAt);
  const turn = Math.max(0, Math.floor((now - start) / EFFORT_TEST_TURN_MS));
  return { effort: test.efforts[turn % 2]!, day: turn + 1, until: new Date(start + (turn + 1) * EFFORT_TEST_TURN_MS).toISOString() };
}

/** Two different efforts, null to end the test, or why not. */
export function checkEffortPair(raw: unknown): { ok: true; value: [LoopEffort, LoopEffort] | null } | { ok: false; error: string } {
  if (raw === null) return { ok: true, value: null };
  const known = (e: unknown): e is LoopEffort => (LOOP_EFFORTS as readonly unknown[]).includes(e);
  if (!Array.isArray(raw) || raw.length !== 2 || !known(raw[0]) || !known(raw[1]) || raw[0] === raw[1]) {
    return { ok: false, error: `effortTest must be two different efforts of ${LOOP_EFFORTS.join(', ')}, or null` };
  }
  return { ok: true, value: [raw[0], raw[1]] };
}

/** The settings file's content (for --settings), null when it has nothing to say. */
export function loopSettingsFile(s: LoopRunSettings | null | undefined): Record<string, unknown> | null {
  if (!s) return null;
  const out: Record<string, unknown> = {};
  if (typeof s.fastMode === 'boolean') out.fastMode = s.fastMode;
  const at = compactAtOf(s);
  if (at) out.autoCompactWindow = at;
  return Object.keys(out).length ? out : null;
}

/** The command-line flags that start a session with these settings. `settingsFile` is where loopSettingsFile was written. */
export function loopLaunchArgs(s: LoopRunSettings | null | undefined, settingsFile: string | null): string[] {
  if (!s) return [];
  const args: string[] = [];
  if (s.model && MODEL.test(s.model)) args.push('--model', s.model);
  if (s.effort && (LOOP_EFFORTS as readonly string[]).includes(s.effort)) args.push('--effort', s.effort);
  if (settingsFile && loopSettingsFile(s)) args.push('--settings', `"${settingsFile.replace(/["%^&|<>\r\n]/g, '')}"`);
  return args;
}

/** "Opus 5.5 · high · fast · compacts at 300K", or null when none is set. */
export function describeLoopRunSettings(s: LoopRunSettings | null | undefined): string | null {
  if (!s) return null;
  const parts: string[] = [];
  if (s.model) parts.push(LOOP_MODELS.find((m) => m.value === s.model)?.label ?? s.model);
  if (s.effort) parts.push(`${s.effort} effort`);
  if (s.fastMode === true) parts.push('fast');
  if (s.fastMode === false) parts.push('not fast');
  if (s.compactAt) parts.push(`compacts at ${Math.round(s.compactAt / 1000)}K`);
  if (s.compact) parts.push(s.compact === 'fresh' ? 'fresh session each run' : `${s.compact} compacting`);
  return parts.length ? parts.join(' · ') : null;
}

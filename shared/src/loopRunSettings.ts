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

/** Each one unset (null or missing) leaves it to the project's settings and the account default. */
export interface LoopRunSettings {
  model?: string | null;
  effort?: LoopEffort | null;
  fastMode?: boolean | null;
  /** Compact once the context passes this many tokens (autoCompactWindow). */
  compactAt?: number | null;
}

const MODEL = /^[\w.[\]:/@-]{1,80}$/;

/** The settings as given, or why not. Drops unset ones; null when none is set. */
export function checkLoopRunSettings(raw: unknown): { ok: true; value: LoopRunSettings | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'runSettings must be an object' };
  const r = raw as Record<string, unknown>;
  const out: LoopRunSettings = {};
  for (const key of Object.keys(r)) if (!['model', 'effort', 'fastMode', 'compactAt'].includes(key)) return { ok: false, error: `runSettings has no ${key}` };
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
  return { ok: true, value: Object.keys(out).length ? out : null };
}

/** The settings file's content (for --settings), null when it has nothing to say. */
export function loopSettingsFile(s: LoopRunSettings | null | undefined): Record<string, unknown> | null {
  if (!s) return null;
  const out: Record<string, unknown> = {};
  if (typeof s.fastMode === 'boolean') out.fastMode = s.fastMode;
  if (s.compactAt) out.autoCompactWindow = s.compactAt;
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
  return parts.length ? parts.join(' · ') : null;
}

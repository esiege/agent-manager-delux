// Jev (TypeSafe AI): a decision model that answers typed questions, with how sure it is, in place of
// a bigger model writing the answer out. Reporting's Jev tab has a switch for each function it can
// take over, and shows what it took over. It needs a key saved on a PC as the user variable JEV_KEY:
// the manager only hears whether a PC has one. Without one, nothing changes: every function runs as
// it did before. The estimator (reporter/src/estimate.ts) is what asks Jev.

export const JEV_KEY = 'TYPESAFE_API_KEY';
export const JEV_KEYS_PAGE = 'https://console.typesafe.ai/keys';

export const JEV_FUNCTIONS = ['points', 'levels'] as const;
export type JevFunction = (typeof JEV_FUNCTIONS)[number];

export const JEV_FUNCTION_ABOUT: Record<JevFunction, { label: string; about: string; before: string }> = {
  points: { label: 'Effort points', about: 'How much work a task is, for tasks that came in with no points.', before: 'Claude (Sonnet)' },
  levels: { label: 'Task levels', about: 'How strong a model those tasks need: Light, Standard or Heavy. A loop with levels on runs each task on that model.', before: 'Fixed rules' },
};

/** An answer it is less sure of than this (0 to 1) isn't used: the function's usual way decides. */
export const JEV_MIN_CONFIDENCE = 0.5;
/** Characters of a description it gets. Claude's guesses get less (TASK_ESTIMATE.excerpt). */
export const JEV_EXCERPT = 2000;
export const JEV_RUN_RETENTION_DAYS = 365;
export const JEV_MAX_DAYS = 365;
/** What a decision takes Claude is averaged over this many days. */
export const JEV_BASELINE_DAYS = 90;
export const JEV_LIMITS = { runs: 50, listed: 5000 } as const;

/** Which functions Jev has. */
export type JevSwitches = Record<JevFunction, boolean>;

export interface JevSettings extends JevSwitches {
  updatedAt: string | null;
  updatedBy: string | null;
}

export const JEV_OFF: JevSettings = { points: false, levels: false, updatedAt: null, updatedBy: null };

/** One go at a function's decisions: a batch of tasks, by Jev or by Claude. */
export interface JevRunInput {
  fn: JevFunction;
  by: 'jev' | 'claude';
  project: string;
  model: string;
  /** Tasks it was asked about, and those whose answer was used. */
  asked: number;
  decided: number;
  /** Input, output and cache writes, without cache reads. A Jev request with two questions is shared between them. */
  tokens: number;
  seconds: number;
  /** Jev's average confidence, 0 to 1; null for Claude. */
  confidence: number | null;
}

export interface JevRun extends JevRunInput {
  id: string;
  at: string;
  machine: string;
}

/** POST /api/v1/jev/runs, with a machine key. */
export interface JevRunsInput {
  machine: string;
  runs: JevRunInput[];
}

/** POST /api/v1/jev/settings, as the owner: one function's switch. */
export interface JevSettingsInput {
  fn: JevFunction;
  on: boolean;
}

/** GET /api/v1/jev?days=N, as the owner. */
export interface JevResponse {
  settings: JevSettings;
  /** The PCs with a key, as their last heartbeats said. */
  machines: string[];
  /** Newest first. */
  runs: JevRun[];
  /** Tokens Claude used for each decision over the last JEV_BASELINE_DAYS; null when none was measured. */
  claudeTokensPer: Record<JevFunction, number | null>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : null);
const words = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isFunction = (v: unknown): v is JevFunction => (JEV_FUNCTIONS as readonly unknown[]).includes(v);

/** A switch's change, or what's wrong with it. */
export function readJevSettingsInput(raw: unknown): JevSettingsInput | string {
  if (!isObject(raw) || !isFunction(raw.fn)) return `fn must be one of ${JEV_FUNCTIONS.join(', ')}`;
  if (typeof raw.on !== 'boolean') return 'on must be true or false';
  return { fn: raw.fn, on: raw.on };
}

/** The runs a PC sends, or what's wrong with them; a run that doesn't read is dropped. */
export function readJevRunsInput(raw: unknown): JevRunsInput | string {
  if (!isObject(raw)) return 'Send a JSON object';
  const machine = words(raw.machine, 100);
  if (!machine) return 'machine is required';
  if (!Array.isArray(raw.runs)) return 'runs must be a list';
  const runs: JevRunInput[] = [];
  for (const r of raw.runs.slice(0, JEV_LIMITS.runs)) {
    if (!isObject(r) || !isFunction(r.fn) || (r.by !== 'jev' && r.by !== 'claude')) continue;
    const [asked, decided, tokens, seconds] = [count(r.asked, 1e4), count(r.decided, 1e4), count(r.tokens, 1e9), count(r.seconds, 86_400)];
    const project = words(r.project, 200);
    if (!project || !asked || decided === null || decided > asked || tokens === null || seconds === null) continue;
    const sure = typeof r.confidence === 'number' && r.confidence >= 0 && r.confidence <= 1 ? Math.round(r.confidence * 100) / 100 : null;
    runs.push({ fn: r.fn, by: r.by, project, model: words(r.model, 80) || 'unknown', asked, decided, tokens, seconds, confidence: sure });
  }
  return { machine, runs };
}

/** Tokens for each decision Claude made, by function; null where none was measured. */
export function claudeTokensPer(runs: readonly JevRunInput[]): Record<JevFunction, number | null> {
  const of = (fn: JevFunction) => {
    const by = runs.filter((r) => r.fn === fn && r.by === 'claude');
    const decided = by.reduce((n, r) => n + r.decided, 0);
    return decided ? by.reduce((n, r) => n + r.tokens, 0) / decided : null;
  };
  return { points: of('points'), levels: of('levels') };
}

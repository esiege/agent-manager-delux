// What a loop's session runs with: its model, effort, fast mode and when it compacts. The owner
// picks them on the loop's card. They go on the command line (--model, --effort, --settings) when
// the manager starts or resumes the loop's session, so they're the loop's own, not its project's.

import { TASK_LEVELS, TASK_LEVEL_ENGINE, TASK_LEVEL_LABEL, levelAgent } from './taskLevel';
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
  /** Its sub-agents' own limit, below the session's (HELPER_AGENT); unset, they compact where the session does. */
  compactSubsAt?: number | null;
  /** Between runs; unset is off. */
  compact?: LoopCompactMode | null;
  /** How many sub-agents may run at once: Claude Code refuses to start more. */
  subsAtOnce?: number | null;
  /** How many tool calls one sub-agent may make: then a hook tells it to write its notes and finish. */
  subCalls?: number | null;
  /** Hand each task to a sub-agent of its level (taskLevel.ts), with that level's model and effort. */
  taskLevels?: boolean | null;
}

export const SUBS_AT_ONCE = [1, 2, 3, 4, 6, 8] as const;
export const SUB_CALLS = [50, 100, 150, 200, 300] as const;
const COUNT_LIMITS = { subsAtOnce: [1, 50], subCalls: [20, 2000] } as const;
const inLimits = (key: keyof typeof COUNT_LIMITS, v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= COUNT_LIMITS[key][0] && v <= COUNT_LIMITS[key][1];

/** Tool calls before its limit at which a sub-agent is first told, so it can finish within it. */
const SUB_CALLS_NOTICE = 10;

/** What a sub-agent is told at this tool call, or null for nothing. `told`: the call it was last told at, 0 for never. It's never cut off: its notes come first. */
export function subCallsNote(calls: number, limit: number, told: number): string | null {
  const from = 'Agent Manager Delux, by the limit the person set on this loop:';
  const notes = 'end with your notes (what is done, what is left, the files and facts the next one needs), and a fresh sub-agent carries on from them.';
  if (calls >= limit - SUB_CALLS_NOTICE && calls < limit && !told) return `${from} you have ${limit - calls} tool calls left of ${limit}. If the task needs more, start no new part of it: leave the files working, then ${notes}`;
  if (calls >= limit && (told < limit || calls - told >= SUB_CALLS_NOTICE)) return `${from} you have made ${calls} tool calls, and the limit is ${limit}. Finish now: leave the files working, then ${notes}`;
  return null;
}

/** How a loop with levels on runs its tasks, as each run is told; null when it's off. */
export function taskLevelsNotice(s: LoopRunSettings | null | undefined): string | null {
  if (!s?.taskLevels) return null;
  return (
    `Task levels (the person turned them on for this loop): each task has a level, which picks the model and effort it needs. It's in the queue above and in agentctl tasks show <key>. ` +
    `Hand the task to a sub-agent of that type (the Agent tool's subagent_type, no model given): ${TASK_LEVELS.map((l) => `${TASK_LEVEL_LABEL[l]} is ${levelAgent(l)}`).join(', ')}. ` +
    `Give it the key, what to do and how to check it; you check its result, commit and close the task. Do a 1-point task yourself: starting a sub-agent costs more than the task. ` +
    `If a sub-agent couldn't do it, try once more a level up. If this session doesn't have these types, use general-purpose with the level's model (${TASK_LEVELS.map((l) => `${TASK_LEVEL_LABEL[l]}: ${TASK_LEVEL_ENGINE[l].model}`).join(', ')}).`
  );
}

/** The loop's limits on its sub-agents, as each run is told them; null when it has none. */
export function subLimitsNotice(s: LoopRunSettings | null | undefined): string | null {
  const parts: string[] = [];
  if (inLimits('subsAtOnce', s?.subsAtOnce)) parts.push(`Run at most ${s.subsAtOnce} at once: wait for one to finish before you start another.`);
  if (inLimits('subCalls', s?.subCalls)) {
    parts.push(
      `Each may make about ${s.subCalls} tool calls. Give one only as much as fits, and tell it the limit. Near it, a note from Agent Manager Delux tells it to write its notes and finish (that note is real). ` +
        `Then start a fresh sub-agent with those notes for what's left; don't resume the long one.`,
    );
  }
  return parts.length ? `Sub-agents (the person set these limits for this loop): ${parts.join(' ')}` : null;
}

const MODEL = /^[\w.[\]:/@-]{1,80}$/;

const isLimit = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 100_000 && v <= 1_000_000;

/** The settings as given, or why not. Drops unset ones; null when none is set. */
export function checkLoopRunSettings(raw: unknown): { ok: true; value: LoopRunSettings | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'runSettings must be an object' };
  const r = raw as Record<string, unknown>;
  const out: LoopRunSettings = {};
  for (const key of Object.keys(r)) if (!['model', 'effort', 'fastMode', 'compactAt', 'compactSubsAt', 'compact', 'subsAtOnce', 'subCalls', 'taskLevels'].includes(key)) return { ok: false, error: `runSettings has no ${key}` };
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
  for (const key of ['compactAt', 'compactSubsAt'] as const) {
    const at = r[key];
    if (at === undefined || at === null) continue;
    if (!isLimit(at)) return { ok: false, error: `${key} must be a whole number of tokens from 100000 to 1000000` };
    out[key] = at;
  }
  if (r.compact !== undefined && r.compact !== null) {
    if (!(LOOP_COMPACT_MODES as readonly unknown[]).includes(r.compact)) return { ok: false, error: `compact must be one of ${LOOP_COMPACT_MODES.join(', ')}` };
    out.compact = r.compact as LoopCompactMode;
  }
  if (r.taskLevels !== undefined && r.taskLevels !== null) {
    if (typeof r.taskLevels !== 'boolean') return { ok: false, error: 'taskLevels must be true or false' };
    if (r.taskLevels) out.taskLevels = true;
  }
  for (const key of ['subsAtOnce', 'subCalls'] as const) {
    const v = r[key];
    if (v === undefined || v === null) continue;
    if (!inLimits(key, v)) return { ok: false, error: `${key} must be a whole number from ${COUNT_LIMITS[key][0]} to ${COUNT_LIMITS[key][1]}` };
    out[key] = v;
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

/**
 * The settings file's content (for --settings), null when it has nothing to say. `agentctl` is what
 * the hook that counts a sub-agent's tool calls runs: only a loop with that limit has the hook.
 */
export function loopSettingsFile(s: LoopRunSettings | null | undefined, agentctl = { node: 'node', script: 'agentctl.js' }): Record<string, unknown> | null {
  if (!s) return null;
  const out: Record<string, unknown> = {};
  if (typeof s.fastMode === 'boolean') out.fastMode = s.fastMode;
  const at = compactAtOf(s);
  if (at) out.autoCompactWindow = at;
  if (inLimits('subsAtOnce', s.subsAtOnce)) out.env = { CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: String(s.subsAtOnce) };
  if (inLimits('subCalls', s.subCalls)) {
    const counted = [{ hooks: [{ type: 'command', command: agentctl.node, args: [agentctl.script, 'sub-calls', String(s.subCalls)], timeout: 10 }] }];
    out.hooks = { PostToolUse: counted, PostToolUseFailure: counted };
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Claude Code takes a limit for sub-agents only as part of an agent's definition, so a loop with one
 * defines the general-purpose helper (nearly all the helpers loops use) itself, with every tool, as
 * the built-in has. Plain words only: it goes on a command line in a batch file.
 */
const HELPER_AGENT = {
  description: 'General-purpose agent for researching questions, searching code, and carrying out multi-step tasks, including changes to files.',
  prompt:
    'You are an agent working for Claude Code. Use the tools you have to do the task you are given. Do all of it: no extras, and nothing left half done. ' +
    'Search widely when you do not know where something is, and read the file when you do. Start broad, then narrow down, and try another way when the first finds nothing. ' +
    'Prefer editing a file that exists to making a new one, and write no documentation files unless asked. ' +
    'When you are done, answer with a short report of what you did and what you found, with the paths and facts the caller needs: it is all they see of your work.',
};

/** The --agents flag: the loop's helpers with their own limit, and one for each task level. Quoted for a batch file; null when it has neither. */
export function helperAgentsFlag(s: LoopRunSettings | null | undefined): string | null {
  const limit = isLimit(s?.compactSubsAt) ? { autoCompactWindow: s.compactSubsAt } : {};
  const agents: Record<string, unknown> = {};
  if (isLimit(s?.compactSubsAt)) agents['general-purpose'] = { ...HELPER_AGENT, ...limit };
  if (s?.taskLevels) {
    for (const level of TASK_LEVELS) {
      const { model, effort } = TASK_LEVEL_ENGINE[level];
      agents[levelAgent(level)] = { description: `Does a task whose level is ${TASK_LEVEL_LABEL[level]}, from start to finish.`, prompt: HELPER_AGENT.prompt, model, effort, ...limit };
    }
  }
  if (!Object.keys(agents).length) return null;
  const json = JSON.stringify(agents);
  return `"${json.replace(/[%^&|<>\r\n]/g, '').replace(/"/g, '\\"')}"`;
}

/** The command-line flags that start a session with these settings. `settingsFile` is where loopSettingsFile was written. */
export function loopLaunchArgs(s: LoopRunSettings | null | undefined, settingsFile: string | null): string[] {
  if (!s) return [];
  const args: string[] = [];
  if (s.model && MODEL.test(s.model)) args.push('--model', s.model);
  if (s.effort && (LOOP_EFFORTS as readonly string[]).includes(s.effort)) args.push('--effort', s.effort);
  if (settingsFile && loopSettingsFile(s)) args.push('--settings', `"${settingsFile.replace(/["%^&|<>\r\n]/g, '')}"`);
  const agents = helperAgentsFlag(s);
  if (agents) args.push('--agents', agents);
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
  if (s.compactSubsAt) parts.push(`sub-agents at ${Math.round(s.compactSubsAt / 1000)}K`);
  if (s.subsAtOnce) parts.push(`${s.subsAtOnce} sub-agent${s.subsAtOnce === 1 ? '' : 's'} at once`);
  if (s.subCalls) parts.push(`${s.subCalls} calls each`);
  if (s.taskLevels) parts.push('tasks by level');
  if (s.compact) parts.push(s.compact === 'fresh' ? 'fresh session each run' : `${s.compact} compacting`);
  return parts.length ? parts.join(' · ') : null;
}

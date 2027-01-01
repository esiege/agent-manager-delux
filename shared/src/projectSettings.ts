// Project settings: Claude Code session settings the owner sets per project in Agent Manager
// Delux. Each PC writes them into the project's .claude/settings.local.json (the local, uncommitted
// settings file), for every session it runs in that project. Only the settings below: none of them
// runs code, so hooks, permissions and free-form env are left out on purpose.

export const CLAUDE_SETTINGS_DOCS = 'https://code.claude.com/docs/en/settings';
export const CLAUDE_ENV_DOCS = 'https://code.claude.com/docs/en/settings#environment-variables';

export type ProjectSettingKind = 'boolean' | 'number' | 'choice' | 'text';
export type ProjectSettingGroup = 'context' | 'cost' | 'behaviour';

export interface ProjectSettingSpec {
  key: string;
  label: string;
  group: ProjectSettingGroup;
  kind: ProjectSettingKind;
  description: string;
  /** Claude Code's own value when the setting is left unset, as words. */
  defaultText: string;
  /** Written under "env" in the settings file instead of at its top level. */
  env?: boolean;
  min?: number;
  max?: number;
  step?: number;
  /** For a choice; for text, suggestions. */
  options?: string[];
  docs: string;
}

export const PROJECT_SETTING_GROUPS: { id: ProjectSettingGroup; label: string; description: string }[] = [
  { id: 'context', label: 'Context and compaction', description: 'How much a session carries from run to run. A loop that never resets reloads its whole conversation on every run.' },
  { id: 'cost', label: 'Model and tokens', description: 'What each request uses: the model, how hard it thinks, and how much goes into every request.' },
  { id: 'behaviour', label: 'Behaviour', description: 'Memory, usage limits and messages between sessions.' },
];

export const PROJECT_SETTINGS: ProjectSettingSpec[] = [
  {
    key: 'autoCompactWindow',
    label: 'Compact at (tokens)',
    group: 'context',
    kind: 'number',
    min: 100_000,
    max: 1_000_000,
    step: 10_000,
    description: "The size at which a session compacts its conversation into a summary and carries on. Lower keeps every run cheaper; too low and a run loses detail it needed. At least 100,000.",
    defaultText: "the model's own window",
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'autoCompactEnabled',
    label: 'Compact automatically',
    group: 'context',
    kind: 'boolean',
    description: 'Compact the conversation when it fills. Off, a session stops when its context is full.',
    defaultText: 'on',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'idleCompaction',
    label: 'Compact while idle',
    group: 'context',
    kind: 'boolean',
    description: "Compact a long conversation while the session waits, shortly before its prompt cache expires (about an hour). A loop that wakes more often than that is never idle long enough for it.",
    defaultText: 'on',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS',
    label: 'Compact while idle from (tokens)',
    group: 'context',
    kind: 'number',
    env: true,
    min: 100_000,
    max: 1_000_000,
    step: 10_000,
    description: 'How long a conversation must be before idle compaction touches it. At least 100,000. Takes effect for sessions started after it is set.',
    defaultText: '200,000',
    docs: CLAUDE_ENV_DOCS,
  },
  {
    key: 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE',
    label: 'Compact at (% of the window)',
    group: 'context',
    kind: 'number',
    env: true,
    min: 1,
    max: 100,
    step: 1,
    description: "The compaction point as a share of the model's window, instead of a token count. Takes effect for sessions started after it is set.",
    defaultText: 'automatic',
    docs: CLAUDE_ENV_DOCS,
  },
  {
    key: 'precomputeCompactionEnabled',
    label: 'Prepare the summary early',
    group: 'context',
    kind: 'boolean',
    description: "Write the compaction summary in the background before it's needed, so compacting doesn't hold up a run.",
    defaultText: 'on',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'model',
    label: 'Model',
    group: 'cost',
    kind: 'text',
    options: ['opus', 'sonnet', 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
    description: 'The model every session in the project uses. A smaller model for a loop with simple, repeated work is the biggest saving after context.',
    defaultText: 'your account default',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'effortLevel',
    label: 'Effort',
    group: 'cost',
    kind: 'choice',
    options: ['low', 'medium', 'high', 'xhigh'],
    description: 'How hard the model works on each request. Lower is faster and cheaper.',
    defaultText: "the model's default",
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'maxEffortLevel',
    label: 'Most effort allowed',
    group: 'cost',
    kind: 'choice',
    options: ['low', 'medium', 'high', 'xhigh', 'max'],
    description: 'A ceiling: anything that asks for more effort (an /effort pick, a model default) is held to this.',
    defaultText: 'no ceiling',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'alwaysThinkingEnabled',
    label: 'Thinking',
    group: 'cost',
    kind: 'boolean',
    description: 'Extended thinking on supported models. Off saves output tokens on simple work.',
    defaultText: 'on',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'fastMode',
    label: 'Fast mode',
    group: 'cost',
    kind: 'boolean',
    description:
      'Each token counts twice against your limits, for up to 2.5 times faster output. On a model without fast mode it switches the session to Opus, so a project set to a smaller model would use more again. Rarely worth it for a loop, which nobody watches as it runs.',
    defaultText: 'off',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'bashOutputMaxChars',
    label: 'Command output kept (characters)',
    group: 'cost',
    kind: 'number',
    min: 4000,
    max: 128_000,
    step: 1000,
    description: "How much of a command's output goes into the conversation; the rest is saved to a file. Loops that run builds carry less with a lower value.",
    defaultText: '30,000',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'skillListingBudgetFraction',
    label: 'Skill list budget (share of the window)',
    group: 'cost',
    kind: 'number',
    min: 0.001,
    max: 0.1,
    step: 0.001,
    description: 'How much of the context window the list of skills may take in every request. Past it, descriptions are shortened.',
    defaultText: '0.01 (1%)',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'skillListingMaxDescChars',
    label: "A skill's description (characters)",
    group: 'cost',
    kind: 'number',
    min: 100,
    max: 10_000,
    step: 100,
    description: "The longest a skill's description may be in that list.",
    defaultText: '1,536',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'includeGitInstructions',
    label: 'Built-in git instructions',
    group: 'cost',
    kind: 'boolean',
    description: "Claude Code's own commit and pull request instructions in the system prompt. Off when the project's instructions already cover them.",
    defaultText: 'on',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'subagentPromptCacheTtl',
    label: 'Sub-agent cache time',
    group: 'cost',
    kind: 'choice',
    options: ['5m', '1h'],
    description: 'How long the prompt cache lasts for sub-agents, workflows and background requests.',
    defaultText: 'automatic (5 minutes)',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'autoMemoryEnabled',
    label: 'Auto memory',
    group: 'behaviour',
    kind: 'boolean',
    description: "Claude's own memory files for the project: read at the start of a session, written as it learns.",
    defaultText: 'on',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'autoDreamEnabled',
    label: 'Tidy memory in the background',
    group: 'behaviour',
    kind: 'boolean',
    description: 'Consolidate the memory files in the background.',
    defaultText: 'automatic',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'autoContinueAtUsageLimit',
    label: 'Carry on after a usage limit',
    group: 'behaviour',
    kind: 'boolean',
    description: 'When a usage limit stops a session, wait for it to reset and carry on, instead of stopping the loop.',
    defaultText: 'on',
    docs: CLAUDE_SETTINGS_DOCS,
  },
  {
    key: 'crossSessionInbound',
    label: 'Messages from other sessions',
    group: 'behaviour',
    kind: 'choice',
    options: ['accept', 'hold', 'refuse'],
    description: "Messages your other sessions send this one: accept delivers them, hold parks them for you to look at first, refuse turns them away. Loops that message each other need accept.",
    defaultText: 'automatic',
    docs: CLAUDE_SETTINGS_DOCS,
  },
];

export const PROJECT_SETTING_BY_KEY: Record<string, ProjectSettingSpec> = Object.fromEntries(PROJECT_SETTINGS.map((s) => [s.key, s]));

export type ProjectSettingValue = boolean | number | string;
export type ProjectSettingValues = Record<string, ProjectSettingValue>;

/** Where a PC stands with a project's settings. */
export interface ProjectSettingsApplied {
  /** The settings' `updatedAt` the PC wrote. */
  rev: string;
  at: string;
  /** Folders written, or why it couldn't. */
  folders: number;
  error: string | null;
}

export interface ProjectSettingsRecord {
  project: string;
  values: ProjectSettingValues;
  updatedAt: string;
  updatedBy: string;
  /** By machine. */
  applied: Record<string, ProjectSettingsApplied>;
}

/** A project agents have reported from lately: offered on the Tasks and Loops tabs before it has tasks or loops. */
export interface KnownProject {
  project: string;
  /** The earliest first report of its sessions seen lately: when the manager first saw the project, near enough. */
  firstSeen: string;
  lastSeen: string;
  /** The PCs its sessions run on. */
  machines: string[];
}

/** GET /api/v1/projects, as the owner: the projects agents reported from in the last 30 days, the newest first. */
export interface KnownProjectsResponse {
  projects: KnownProject[];
  /** Names that are another project's now (projectNames.ts), for a browser that still has an old one picked. Missing from an older API. */
  renamed?: { from: string; to: string }[];
}

/** A project first seen this recently is new: the Overview tab says so. */
export const NEW_PROJECT_MS = 7 * 86_400_000;

/** GET /api/v1/projects/settings, as the owner: every project's settings, and the projects there are. */
export interface ProjectSettingsResponse {
  settings: ProjectSettingsRecord[];
  /** Projects the manager knows from agents and loops, with the PCs they run on. */
  projects: { project: string; machines: string[] }[];
}

/** POST /api/v1/projects/settings, as the owner. Values left out are unset. */
export interface ProjectSettingsInput {
  project: string;
  values: ProjectSettingValues;
}

/** In a heartbeat's answer: the settings for projects with sessions on that PC. */
export interface ProjectSettingsOrder {
  project: string;
  rev: string;
  values: ProjectSettingValues;
}

/** In a heartbeat: what the PC did with an order. */
export interface ProjectSettingsAck {
  project: string;
  rev: string;
  folders: number;
  error: string | null;
}

/** Checks values against the catalog: the clean values, or what's wrong. */
export function checkProjectSettingValues(raw: unknown): { ok: true; values: ProjectSettingValues } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'values must be an object' };
  const values: ProjectSettingValues = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const spec = PROJECT_SETTING_BY_KEY[key];
    if (!spec) return { ok: false, error: `${key} is not a setting the manager sets` };
    if (value === null || value === undefined || value === '') continue;
    switch (spec.kind) {
      case 'boolean':
        if (typeof value !== 'boolean') return { ok: false, error: `${spec.label} must be on or off` };
        break;
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, error: `${spec.label} must be a number` };
        if ((spec.min !== undefined && value < spec.min) || (spec.max !== undefined && value > spec.max)) {
          return { ok: false, error: `${spec.label} must be from ${spec.min} to ${spec.max}` };
        }
        break;
      case 'choice':
        if (typeof value !== 'string' || !spec.options!.includes(value)) return { ok: false, error: `${spec.label} must be one of ${spec.options!.join(', ')}` };
        break;
      case 'text':
        if (typeof value !== 'string' || value.length > 100 || !/^[\w.[\]:/@-]+$/.test(value)) return { ok: false, error: `${spec.label} must be a model name` };
        break;
    }
    values[key] = value;
  }
  return { ok: true, values };
}

/**
 * A settings file's content with the project's values put in: top-level keys and "env" entries.
 * Keys the manager wrote before and no longer sets (`previous`) are taken out; anything else the
 * file has is kept.
 */
export function mergeProjectSettings(file: Record<string, unknown>, values: ProjectSettingValues, previous: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...file };
  const env: Record<string, unknown> = out.env && typeof out.env === 'object' && !Array.isArray(out.env) ? { ...(out.env as Record<string, unknown>) } : {};
  for (const key of previous) {
    const spec = PROJECT_SETTING_BY_KEY[key];
    if (!spec || key in values) continue;
    if (spec.env) delete env[key];
    else delete out[key];
  }
  for (const [key, value] of Object.entries(values)) {
    const spec = PROJECT_SETTING_BY_KEY[key];
    if (!spec) continue;
    if (spec.env) env[key] = String(value);
    else out[key] = value;
  }
  if (Object.keys(env).length) out.env = env;
  else delete out.env;
  return out;
}

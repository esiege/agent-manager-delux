// Validation for what agents send. Errors are one line an agent can act on (R-05).
// Small mistakes that lose nothing important (too long, unknown fields) are warnings.

import { readSessionStart } from './startup';
import { TASK_LEVELS, type TaskLevel } from './taskLevel';
import type { ProjectSettingsAck } from './projectSettings';
import { readTestRuns } from './testRuns';
import { RELEASE_UPLOAD } from './releaseUpload';
import { readArtifacts } from './artifacts';
import { readConnectorUses } from './connectors';
import { readClaudeCodeState } from './claudeReleases';
import { lockPeriodDays, type LockGroup, type LockLabelInput } from './locks';
import { LOCK_REVIEW_KINDS, LOCK_REVIEW_LIMITS, LOCK_REVIEW_QUESTIONS, type LockReviewAnswer, type LockReviewAnswerInput, type LockReviewAskInput, type LockReviewLaunchInput, type LockReviewQuestionId, type LockReviewSuggestion, type LockReviewSuggestionInput } from './lockReview';
import { checkLoopIdleSettings } from './loopIdle';
import { checkEffortPair, checkLoopRunSettings } from './loopRunSettings';
import { MAIN_SUBSCRIPTION, SUBSCRIPTION_ID, checkUsageReport, type SubscriptionUsageReport } from './subscriptions';
import {
  LOOP_JOB_REASON_LENGTH,
  AGENTCTL_UPDATE_STATUSES,
  AGENT_KINDS,
  ALERT_CHANNELS,
  ALERT_EVENTS,
  LIMITS,
  LOOP_STATUSES,
  LOOP_STATUS_LOCKED,
  standardLoopStatus,
  LOOP_JOB_STATES,
  type LoopJobInput,
  type LoopRunEnd,
  type LoopJobState,
  LOOP_ID,
  LOOP_TITLE_LENGTH,
  LOOP_SUMMARY_LENGTH,
  LOOP_MAX_SECONDS,
  LOOP_MIN_SECONDS,
  LOOP_REVIEW_QUESTIONS,
  LOOP_REVIEW_EFFORTS,
  LOOP_REVIEW_KINDS,
  type LoopReviewLaunchInput,
  type LoopReviewSuggestion,
  type LoopReviewSuggestionInput,
  type LoopReviewAnswer,
  type LoopReviewAnswerInput,
  type LoopReviewAskInput,
  type LoopReviewItem,
  type LoopReviewQuestionId,
  PERF_ERROR_KINDS,
  RELEASE_TYPES,
  PERF_RUN_KINDS,
  PERF_SESSION_ID,
  REPORTED_STATES,
  WORK_TYPES,
  type AgentctlState,
  type SystemUsage,
  MEMORY_PARTS_MAX,
  MEMORY_USE_KINDS,
  MEMORY_USES_MAX,
  type MemoryPart,
  type MemoryUse,
  type MemoryUseKind,
  CPU_PARTS_MAX,
  CPU_USES_MAX,
  type CpuPart,
  type CpuUse,
  type AgentctlUpdateAttempt,
  type AgentKind,
  type AlertChannel,
  type AlertEvent,
  type AlertSubscriptionInput,
  type HeartbeatInput,
  type LoopCommentInput,
  type LoopEndInput,
  type LoopQueueInput,
  type LoopStatusInput,
  type LoopReplyInput,
  type LoopRunInput,
  type LoopSetInput,
  type LoopUpdateInput,
  type LoopCadenceAllInput,
  type LoopSetAllInput,
  type CrashInput,
  type PerfCrashInput,
  type PerfErrorEvent,
  type PerfHitch,
  type PerfSampleInput,
  type PerfSamplesInput,
  type PerfSessionInput,
  type PermissionAsk,
  type PermissionQuestion,
  type ReleaseInput,
  type ReleaseType,
  type ReleaseLink,
  type ReportedState,
  type ReportInput,
  type ManagerSourceUsage,
  type ManagerUsage,
  type TokenUsage,
  type WorkResultInput,
  type WorkType,
} from './contract';
import { COMMIT_SHA, TASK_KEY, TASK_LIMITS, TASK_POINTS, TASK_PRIORITIES, TASK_STATUSES, normalizeTaskKey, numberedTaskKey, taskPointsOf, taskPriorityOf, taskStatusOf, type TaskCommentInput, type TaskEstimateAskInput, type TaskEstimateDoneInput, type TaskImportInput, type TaskInput, type TaskPointsInput } from './tasks';
import {
  TASK_REVIEW_KINDS,
  TASK_REVIEW_LIMITS,
  TASK_REVIEW_QUESTIONS,
  type TaskProjectCommentInput,
  type TaskProjectReplyInput,
  type TaskReviewAnswer,
  type TaskReviewAnswerInput,
  type TaskReviewAskInput,
  type TaskReviewLaunchInput,
  type TaskReviewQuestionId,
  type TaskReviewSuggestion,
  type TaskReviewSuggestionInput,
} from './taskReview';
import { TASK_COMMIT_LIMITS, type TaskCommitFile, type TaskCommitInput, type TaskCommitsInput } from './taskCommits';
import { TOKEN_REVIEW_KINDS, TOKEN_REVIEW_LIMITS, TOKEN_REVIEW_QUESTIONS, type TokenReviewAnswer, type TokenReviewAnswerInput, type TokenReviewAskInput, type TokenReviewLaunchInput, type TokenReviewQuestionId, type TokenReviewSuggestion, type TokenReviewSuggestionInput } from './tokenReview';
import { CONTEXT_LABELS, TOKEN_BREAKDOWN_LIMITS, TOKEN_SOURCE, emptyBands, type TokenBreakdown } from './tokenBreakdown';
import { TEST_REVIEW_KINDS, TEST_REVIEW_LIMITS, TEST_REVIEW_QUESTIONS, type TestReviewAnswer, type TestReviewAnswerInput, type TestReviewAskInput, type TestReviewLaunchInput, type TestReviewQuestionId, type TestReviewSuggestion, type TestReviewSuggestionInput } from './testReview';

export type Result<T> = { ok: true; value: T; warnings: string[] } | { ok: false; error: string };

class Invalid extends Error {}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

class Reader {
  readonly warnings: string[] = [];
  private readonly seen = new Set<string>();

  constructor(
    private readonly obj: Record<string, unknown>,
    private readonly path = '',
  ) {}

  private label(key: string) {
    return this.path ? `${this.path}.${key}` : key;
  }

  /** A field's name as errors give it ("tasks[3].key"). */
  where(key: string) {
    return this.label(key);
  }

  get(key: string): unknown {
    this.seen.add(key);
    return this.obj[key];
  }

  requiredString(key: string, max: number): string {
    const v = this.get(key);
    if (typeof v !== 'string' || v.trim() === '') throw new Invalid(`${this.label(key)} is required and must be a non-empty string`);
    if (v.length > max) throw new Invalid(`${this.label(key)} is longer than ${max} characters`);
    return v.trim();
  }

  optionalString(key: string, max: number, opts: { truncate?: boolean } = {}): string | null | undefined {
    const v = this.get(key);
    if (v === undefined) return undefined;
    if (v === null) return null;
    if (typeof v !== 'string') throw new Invalid(`${this.label(key)} must be a string`);
    if (v.length > max) {
      if (!opts.truncate) throw new Invalid(`${this.label(key)} is longer than ${max} characters`);
      this.warnings.push(`${this.label(key)} was cut to ${max} characters`);
      return v.slice(0, max);
    }
    return v;
  }

  oneOf<T extends string>(key: string, allowed: readonly T[], required: boolean, hint?: string): T | undefined {
    const v = this.get(key);
    if (v === undefined && !required) return undefined;
    if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
      throw new Invalid(hint ?? `${this.label(key)} must be one of ${allowed.join(', ')}`);
    }
    return v as T;
  }

  optionalInt(key: string, min: number, max: number): number | undefined {
    const v = this.get(key);
    if (v === undefined) return undefined;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      throw new Invalid(`${this.label(key)} must be a whole number from ${min} to ${max}`);
    }
    return v;
  }

  /** Null counts as absent. */
  optionalNumber(key: string, min: number, max: number): number | undefined {
    const v = this.get(key);
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
      throw new Invalid(`${this.label(key)} must be a number from ${min} to ${max}`);
    }
    return v;
  }

  optionalBool(key: string): boolean | undefined {
    const v = this.get(key);
    // null means "not known", as for a report with no commit.
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'boolean') throw new Invalid(`${this.label(key)} must be true or false`);
    return v;
  }

  optionalObject(key: string): Record<string, unknown> | undefined {
    const v = this.get(key);
    if (v === undefined || v === null) return undefined;
    if (!isObject(v)) throw new Invalid(`${this.label(key)} must be a JSON object`);
    return v;
  }

  optionalTime(key: string): string | undefined {
    const v = this.get(key);
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) {
      throw new Invalid(`${this.label(key)} must be an ISO 8601 time, such as 2026-10-10T18:22:05Z`);
    }
    return new Date(v).toISOString();
  }

  optionalLink(key: string): string | null | undefined {
    const v = this.optionalString(key, LIMITS.linkLength);
    if (v == null) return v;
    if (!/^https?:\/\//i.test(v)) throw new Invalid(`${this.label(key)} must be an http or https URL`);
    return v;
  }

  array(key: string): unknown[] {
    const v = this.get(key);
    if (!Array.isArray(v)) throw new Invalid(`${this.label(key)} is required and must be an array`);
    return v;
  }

  /** Fields the reader never asked for. */
  unknownKeys(): string[] {
    return Object.keys(this.obj).filter((k) => !this.seen.has(k));
  }
}

function run<T>(body: unknown, what: string, fn: (r: Reader) => T): Result<T> {
  if (!isObject(body)) return { ok: false, error: `The body must be a JSON object (${what})` };
  const reader = new Reader(body);
  try {
    const value = fn(reader);
    return { ok: true, value, warnings: reader.warnings };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, error: e.message };
    throw e;
  }
}

/** A report's loopEnd: how the run ended, said in the agent's final message. */
function readLoopRunEnd(raw: Record<string, unknown>, warnings: string[]): LoopRunEnd {
  const r = new Reader(raw, 'loopEnd');
  const idle = r.optionalBool('idle') ?? false;
  const note = r.optionalString('note', LIMITS.loopNoteLength, { truncate: true })?.trim() || (idle ? 'Nothing to do' : '');
  if (!note) throw new Invalid('loopEnd.note is required: one line on what the run did');
  ignoreExtra(r);
  warnings.push(...r.warnings);
  return { note, idle };
}

function readResult(raw: Record<string, unknown>, warnings: string[]): WorkResultInput {
  const r = new Reader(raw, 'result');
  const title = r.requiredString('title', 10_000).slice(0, LIMITS.resultTitleLength);
  const summary = r.optionalString('summary', LIMITS.resultSummaryLength, { truncate: true });
  if (summary == null || summary.trim() === '') throw new Invalid('result.summary is required and must be a non-empty string');
  const value: WorkResultInput = { title, summary: summary.trim() };

  const checks = (raw as { checks?: unknown }).checks;
  if (checks !== undefined && checks !== null) {
    if (!Array.isArray(checks) || checks.some((c) => typeof c !== 'string')) throw new Invalid('result.checks must be an array of strings');
    const kept = (checks as string[]).map((c) => c.trim()).filter(Boolean);
    if (kept.length > LIMITS.resultChecks) warnings.push(`result.checks was cut to ${LIMITS.resultChecks} items`);
    value.checks = kept.slice(0, LIMITS.resultChecks).map((c) => c.slice(0, LIMITS.resultCheckLength));
  }
  const prompt = r.optionalString('prompt', LIMITS.promptLength, { truncate: true });
  const commit = r.optionalString('commit', 64);
  const commitUrl = r.optionalLink('commitUrl');
  const branch = r.optionalString('branch', LIMITS.nameLength, { truncate: true });
  const pushed = r.optionalBool('pushed');
  if (prompt !== undefined) value.prompt = prompt;
  if (commit !== undefined) value.commit = commit;
  if (commitUrl !== undefined) value.commitUrl = commitUrl;
  if (branch !== undefined) value.branch = branch;
  if (pushed !== undefined) value.pushed = pushed;
  const extra = r.unknownKeys().filter((k) => k !== 'checks');
  if (extra.length) warnings.push(`Unknown field(s) result.${extra.join(', result.')} were ignored`);
  warnings.push(...r.warnings);
  return value;
}

const TOKEN_FIELDS = ['input', 'output', 'cacheWrite', 'cacheWrite1h', 'cacheRead'] as const;

function readUsage(raw: unknown): TokenUsage[] {
  if (!Array.isArray(raw)) throw new Invalid('usage must be an array of {model, input, output, cacheWrite, cacheWrite1h, cacheRead}');
  if (raw.length > LIMITS.usageModels) throw new Invalid(`usage has more than ${LIMITS.usageModels} entries`);
  return raw.map((entry, i) => {
    if (!isObject(entry)) throw new Invalid(`usage[${i}] must be a JSON object`);
    const r = new Reader(entry, `usage[${i}]`);
    const value: TokenUsage = { model: r.requiredString('model', LIMITS.nameLength), input: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 };
    for (const field of TOKEN_FIELDS) value[field] = r.optionalInt(field, 0, 1_000_000_000_000) ?? 0;
    return value;
  });
}

const MANAGER_SOURCE = /^[a-z][a-z -]{0,39}$/;

function readManagerUsage(raw: unknown): ManagerUsage {
  if (!isObject(raw)) throw new Invalid('managerUsage must be a JSON object of {model, requests, sources}');
  const r = new Reader(raw, 'managerUsage');
  const model = r.optionalString('model', LIMITS.nameLength) ?? null;
  const requests = r.optionalInt('requests', 0, 1_000_000_000) ?? 0;
  const list = r.get('sources') ?? [];
  if (!Array.isArray(list)) throw new Invalid('managerUsage.sources must be an array');
  if (list.length > LIMITS.managerSources) throw new Invalid(`managerUsage.sources has more than ${LIMITS.managerSources} entries`);
  const sources = list.map((entry, i): ManagerSourceUsage => {
    if (!isObject(entry)) throw new Invalid(`managerUsage.sources[${i}] must be a JSON object`);
    const s = new Reader(entry, `managerUsage.sources[${i}]`);
    const source = s.requiredString('source', 40);
    if (!MANAGER_SOURCE.test(source)) throw new Invalid(`managerUsage.sources[${i}].source must be lowercase words, such as "loop run"`);
    const n = (field: string) => s.optionalInt(field, 0, 1_000_000_000_000) ?? 0;
    const extraRequests = n('extraRequests');
    const extra = extraRequests > 0 ? { extraRequests, extraTokens: n('extraTokens') } : {};
    return { source, calls: n('calls'), written: n('written'), added: n('added'), reread: n('reread'), ...extra };
  });
  return { model, requests, sources };
}

const PERMISSION_ID = /^[A-Za-z0-9_-]{8,64}$/;

function readPermission(raw: Record<string, unknown>): PermissionAsk {
  const r = new Reader(raw, 'permission');
  const id = r.requiredString('id', 64);
  if (!PERMISSION_ID.test(id)) throw new Invalid('permission.id must be 8 to 64 letters, digits, - or _');
  const value: PermissionAsk = {
    id,
    tool: r.requiredString('tool', LIMITS.permissionToolLength),
    summary: (r.optionalString('summary', LIMITS.activityLength, { truncate: true }) ?? '').trim(),
    at: r.optionalTime('at') ?? new Date().toISOString(),
  };
  const rawQuestions = r.get('questions');
  if (rawQuestions !== undefined && rawQuestions !== null) {
    if (!Array.isArray(rawQuestions) || rawQuestions.length > LIMITS.permissionQuestions) {
      throw new Invalid(`permission.questions must be an array of at most ${LIMITS.permissionQuestions} questions`);
    }
    const questions = rawQuestions.map((q, i): PermissionQuestion => {
      const what = `permission.questions[${i}]`;
      if (!isObject(q)) throw new Invalid(`${what} must be a JSON object`);
      const qr = new Reader(q, what);
      const options = qr.get('options');
      if (!Array.isArray(options) || options.length > LIMITS.permissionOptions) {
        throw new Invalid(`${what}.options must be an array of at most ${LIMITS.permissionOptions} options`);
      }
      const header = qr.optionalString('header', LIMITS.feedbackOptionLength, { truncate: true });
      return {
        question: qr.requiredString('question', LIMITS.feedbackPromptLength),
        ...(header ? { header } : {}),
        ...(qr.optionalBool('multiSelect') ? { multiSelect: true } : {}),
        options: options.map((o, j) => {
          if (!isObject(o)) throw new Invalid(`${what}.options[${j}] must be a JSON object`);
          const or = new Reader(o, `${what}.options[${j}]`);
          const description = or.optionalString('description', LIMITS.feedbackOptionDetailLength, { truncate: true });
          return { label: or.requiredString('label', LIMITS.feedbackOptionLength), ...(description ? { description } : {}) };
        }),
      };
    });
    if (questions.length) value.questions = questions;
  }
  return value;
}

const KIND_HINT = `kind must be one of ${AGENT_KINDS.join(', ')}`;

export function validateReport(body: unknown): Result<ReportInput> {
  return run(body, 'a report', (r) => {
    const agentId = r.requiredString('agentId', LIMITS.idLength);
    const kind = r.oneOf<AgentKind>('kind', AGENT_KINDS, true, KIND_HINT)!;
    const machine = r.requiredString('machine', LIMITS.nameLength);
    const name = r.optionalString('name', LIMITS.nameLength, { truncate: true }) ?? undefined;
    const project = r.optionalString('project', LIMITS.idLength, { truncate: true });
    const parentId = r.optionalString('parentId', LIMITS.idLength);
    if (parentId === agentId) throw new Invalid('parentId must not be the agent itself');
    const state = r.oneOf<ReportedState>(
      'state',
      REPORTED_STATES,
      false,
      `state must be one of ${REPORTED_STATES.join(', ')} (the manager works out "lost" itself)`,
    );
    const activity = r.optionalString('activity', LIMITS.activityLength, { truncate: true });
    const story = r.optionalString('story', LIMITS.storyLength, { truncate: true });
    const storySet = r.optionalBool('storySet');
    const task = r.optionalString('task', LIMITS.taskLength, { truncate: true });
    const prompt = r.optionalString('prompt', LIMITS.promptLength, { truncate: true });
    const turn = r.oneOf<'start' | 'end'>('turn', ['start', 'end'], false);
    const rawResult = r.optionalObject('result');
    const result = rawResult ? readResult(rawResult, r.warnings) : undefined;
    const workType = r.get('workType') === null ? null : r.oneOf<WorkType>('workType', WORK_TYPES, false);
    const loop = r.optionalString('loop', 32) ?? undefined;
    if (loop !== undefined && !LOOP_ID.test(loop)) throw new Invalid('loop must be a loop id, as POST /api/v1/loops/run returned it');
    const rawLoopEnd = r.optionalObject('loopEnd');
    const loopEnd = rawLoopEnd ? readLoopRunEnd(rawLoopEnd, r.warnings) : undefined;
    const rawUsage = r.get('usage');
    const usage = rawUsage === undefined || rawUsage === null ? undefined : readUsage(rawUsage);
    const rawManager = r.get('managerUsage');
    const managerUsage = rawManager === undefined || rawManager === null ? undefined : readManagerUsage(rawManager);
    const breakdown = readBreakdown(r.get('breakdown'));
    const rawEngine = r.get('engine');
    let engine: ReportInput['engine'];
    if (rawEngine && typeof rawEngine === 'object' && !Array.isArray(rawEngine)) {
      const e = rawEngine as Record<string, unknown>;
      if (typeof e.model === 'string' && /^[\w.[\]:/@-]{1,80}$/.test(e.model)) {
        engine = { model: e.model, effort: typeof e.effort === 'string' && /^[a-z]{2,10}$/.test(e.effort) ? e.effort : null };
      }
    }
    const rawTests = r.get('tests');
    const tests = rawTests === undefined || rawTests === null ? undefined : readTestRuns(rawTests, r.warnings, new Date().toISOString());
    const rawConnectors = r.get('connectors');
    const connectors = rawConnectors === undefined || rawConnectors === null ? undefined : readConnectorUses(rawConnectors, r.warnings);
    const rawArtifacts = r.get('artifacts');
    const artifacts = rawArtifacts === undefined || rawArtifacts === null ? undefined : readArtifacts(rawArtifacts, r.warnings, new Date().toISOString());
    const link = r.optionalLink('link');
    const rawPermission = r.optionalObject('permission');
    const permission = rawPermission ? readPermission(rawPermission) : undefined;
    const permissionOver = r.optionalString('permissionOver', 64);
    const details = { ...(r.optionalObject('details') ?? {}) };
    const lostAfterSeconds = r.optionalInt('lostAfterSeconds', 30, 7 * 24 * 3600);
    const instructionsVersion = r.optionalInt('instructionsVersion', 1, 10_000);
    const at = r.optionalTime('at');
    const test = r.optionalBool('test');

    const extra = r.unknownKeys();
    for (const k of extra) details[k] = (body as Record<string, unknown>)[k];
    if (extra.length) r.warnings.push(`Unknown field(s) ${extra.join(', ')} were kept in details`);

    const value: ReportInput = { agentId, kind, machine, details };
    if (name !== undefined) value.name = name;
    if (project !== undefined) value.project = project;
    if (parentId !== undefined) value.parentId = parentId;
    if (state !== undefined) value.state = state;
    if (activity !== undefined) value.activity = activity;
    if (story !== undefined) value.story = story;
    if (storySet && story) value.storySet = true;
    if (task !== undefined) value.task = task;
    if (prompt !== undefined) value.prompt = prompt;
    if (turn !== undefined) value.turn = turn;
    if (result !== undefined) value.result = result;
    if (workType !== undefined) value.workType = workType;
    if (loop !== undefined) value.loop = loop;
    if (loopEnd && loop !== undefined) value.loopEnd = loopEnd;
    if (usage?.length) value.usage = usage;
    if (managerUsage && (managerUsage.requests > 0 || managerUsage.sources.length > 0)) value.managerUsage = managerUsage;
    if (breakdown.length && value.usage) value.breakdown = breakdown;
    if (engine) value.engine = engine;
    // Never a reason to refuse a report: what isn't right is left out.
    const context = r.get('context');
    if (isTokens(context)) value.context = context;
    const start = readSessionStart(r.get('start'));
    if (start) value.start = start;
    const compactions = readCompactions(r.get('compactions'));
    if (compactions.length) value.compactions = compactions;
    if (tests?.length) value.tests = tests;
    if (connectors?.length) value.connectors = connectors;
    if (artifacts?.length) value.artifacts = artifacts;
    const work = readWork(r.get('work'));
    if (work) value.work = work;
    if (link !== undefined) value.link = link;
    if (permission !== undefined) value.permission = permission;
    if (permissionOver) value.permissionOver = permissionOver;
    if (lostAfterSeconds !== undefined) value.lostAfterSeconds = lostAfterSeconds;
    if (instructionsVersion !== undefined) value.instructionsVersion = instructionsVersion;
    if (at !== undefined) value.at = at;
    if (test !== undefined) value.test = test;
    return value;
  });
}

export function validateHeartbeat(body: unknown): Result<HeartbeatInput> {
  return run(body, 'a heartbeat', (r) => {
    const machine = r.requiredString('machine', LIMITS.nameLength);
    const kind = r.oneOf<AgentKind>('kind', AGENT_KINDS, true, KIND_HINT)!;
    const ids = r.array('agentIds');
    if (ids.length > LIMITS.heartbeatAgents) throw new Invalid(`agentIds has more than ${LIMITS.heartbeatAgents} entries`);
    const agentIds = ids.map((id, i) => {
      if (typeof id !== 'string' || id === '' || id.length > LIMITS.idLength) {
        throw new Invalid(`agentIds[${i}] must be a non-empty string of at most ${LIMITS.idLength} characters`);
      }
      return id;
    });
    const at = r.optionalTime('at');
    const agentctl = readAgentctlState(r.optionalObject('agentctl'));
    const test = r.optionalBool('test');
    const projectSettings = readProjectSettingsAcks(r.get('projectSettings'));
    const system = readSystemUsage(r.get('system'));
    if (r.get('system') !== undefined && !system) r.warnings.push('system was ignored: it did not read as CPU, memory, GPU and disk use');
    // Checked one by one where they're kept (recordSubscriptionUsage): a bad one is dropped, not the beat.
    const limits = r.get('subscriptions');
    const subscriptions = Array.isArray(limits) ? limits.map(checkUsageReport).filter((u): u is SubscriptionUsageReport => u !== null).slice(0, 50) : [];
    // Names only: one that doesn't look like an account's variable is dropped.
    const saved = r.get('tokens');
    const tokens = Array.isArray(saved) ? [...new Set(saved.filter((t): t is string => typeof t === 'string' && /^CLAUDE_SUB_[A-Z0-9_]{1,60}$/.test(t)))].slice(0, 20) : undefined;
    const signInRaw = r.get('signIn');
    const signIn = typeof signInRaw === 'string' && /^[a-f0-9]{16}$/.test(signInRaw) ? signInRaw : undefined;
    const claudeCode = readClaudeCodeState(r.get('claudeCode'));
    const jev = r.optionalBool('jev');
    const extra = r.unknownKeys();
    if (extra.length) r.warnings.push(`Unknown field(s) ${extra.join(', ')} were ignored`);
    const value: HeartbeatInput = { machine, kind, agentIds: [...new Set(agentIds)] };
    if (projectSettings.length) value.projectSettings = projectSettings;
    if (at !== undefined) value.at = at;
    if (agentctl) value.agentctl = agentctl;
    if (system) value.system = system;
    if (subscriptions.length) value.subscriptions = subscriptions;
    if (tokens) value.tokens = tokens;
    if (signIn) value.signIn = signIn;
    if (claudeCode) value.claudeCode = claudeCode;
    if (jev !== undefined) value.jev = jev;
    if (test !== undefined) value.test = test;
    return value;
  });
}

const num = (v: unknown, max = Number.MAX_SAFE_INTEGER): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
const pct = (v: unknown): number | null => {
  const n = num(v, 1000);
  return n === null ? null : Math.min(100, Math.round(n * 10) / 10);
};
const text = (v: unknown, max = 120): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** A heartbeat's CPU, memory, GPU and disk use; undefined when it doesn't read. Lenient: a bad GPU or disk is left out. */
export function readSystemUsage(raw: unknown): SystemUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const { at, cpu, memory, gpu, disks } = raw as Record<string, unknown>;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return undefined;
  if (!cpu || typeof cpu !== 'object' || !memory || typeof memory !== 'object') return undefined;
  const c = cpu as Record<string, unknown>;
  const m = memory as Record<string, unknown>;
  const cpuPercent = pct(c.percent);
  const usedBytes = num(m.usedBytes);
  const totalBytes = num(m.totalBytes);
  if (cpuPercent === null || usedBytes === null || totalBytes === null) return undefined;
  const out: SystemUsage = {
    at: new Date(at).toISOString(),
    cpu: { percent: cpuPercent, cores: Math.floor(num(c.cores, 4096) ?? 0), model: text(c.model) },
    memory: { usedBytes, totalBytes },
    disks: [],
  };
  if (c.span && typeof c.span === 'object' && !Array.isArray(c.span)) {
    const k = c.span as Record<string, unknown>;
    const seconds = num(k.seconds, 7 * 86_400);
    const percent = pct(k.percent);
    if (seconds && percent !== null) {
      out.cpu.span = { seconds: Math.round(seconds), percent };
      const cpuUses = readCpuUses(c.uses);
      if (cpuUses.length) out.cpu.uses = cpuUses;
    }
  }
  if (m.commit && typeof m.commit === 'object' && !Array.isArray(m.commit)) {
    const k = m.commit as Record<string, unknown>;
    const used = num(k.usedBytes);
    const limit = num(k.limitBytes);
    if (used !== null && limit) out.memory.commit = { usedBytes: Math.min(used, limit), limitBytes: limit };
  }
  const uses = readMemoryUses(m.uses);
  if (uses.length) out.memory.uses = uses;
  if (gpu && typeof gpu === 'object' && !Array.isArray(gpu)) {
    const g = gpu as Record<string, unknown>;
    const names = Array.isArray(g.names) ? g.names.slice(0, 8).map((n) => text(n)).filter(Boolean) : [];
    const one: NonNullable<SystemUsage['gpu']> = { percent: pct(g.percent), names };
    const used = num(g.memUsedBytes);
    const total = num(g.memTotalBytes);
    if (used !== null && total) {
      one.memUsedBytes = used;
      one.memTotalBytes = total;
    }
    out.gpu = one;
  }
  if (Array.isArray(disks)) {
    for (const d of disks.slice(0, 26)) {
      if (!d || typeof d !== 'object') continue;
      const { name, usedBytes: u, totalBytes: t } = d as Record<string, unknown>;
      const used = num(u);
      const total = num(t);
      if (!text(name, 60) || used === null || !total) continue;
      out.disks.push({ name: text(name, 60), usedBytes: Math.min(used, total), totalBytes: total });
    }
  }
  return out;
}

/** The bytes a process or group uses: in RAM, and committed when it was read. Null when RAM doesn't read. */
function readMemoryBytes(r: Record<string, unknown>): Pick<MemoryPart, 'processes' | 'ramBytes' | 'committedBytes'> | null {
  const ramBytes = num(r.ramBytes);
  if (ramBytes === null) return null;
  const out: Pick<MemoryPart, 'processes' | 'ramBytes' | 'committedBytes'> = { processes: Math.floor(num(r.processes, 1e6) ?? 0), ramBytes };
  const committed = num(r.committedBytes);
  if (committed !== null) out.committedBytes = committed;
  return out;
}

/** What uses a PC's memory; entries that don't read are left out. */
function readMemoryUses(raw: unknown): MemoryUse[] {
  if (!Array.isArray(raw)) return [];
  const out: MemoryUse[] = [];
  for (const u of raw.slice(0, MEMORY_USES_MAX)) {
    if (!u || typeof u !== 'object' || Array.isArray(u)) continue;
    const r = u as Record<string, unknown>;
    const kind = MEMORY_USE_KINDS.includes(r.kind as MemoryUseKind) ? (r.kind as MemoryUseKind) : null;
    const name = text(r.name, LIMITS.nameLength);
    const bytes = readMemoryBytes(r);
    if (!kind || !name || !bytes) continue;
    const one: MemoryUse = { kind, name, ...bytes };
    if (kind === 'session') {
      const agentId = text(r.agentId, LIMITS.idLength);
      const project = text(r.project, LIMITS.nameLength);
      if (agentId) one.agentId = agentId;
      if (project) one.project = project;
    }
    if (Array.isArray(r.parts)) {
      const parts: MemoryPart[] = [];
      for (const p of r.parts.slice(0, MEMORY_PARTS_MAX)) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
        const pName = text((p as Record<string, unknown>).name, LIMITS.nameLength);
        const pBytes = readMemoryBytes(p as Record<string, unknown>);
        if (pName && pBytes) parts.push({ name: pName, ...pBytes });
      }
      if (parts.length) one.parts = parts;
    }
    out.push(one);
  }
  return out;
}

/** A share of a PC's CPU, 0 to 100, to two places: a program on one of many cores uses little of it. */
const cpuShare = (v: unknown): number | null => {
  const n = num(v, 1000);
  return n === null ? null : Math.min(100, Math.round(n * 100) / 100);
};

/** What used a PC's CPU; entries that don't read are left out. */
function readCpuUses(raw: unknown): CpuUse[] {
  if (!Array.isArray(raw)) return [];
  const out: CpuUse[] = [];
  for (const u of raw.slice(0, CPU_USES_MAX)) {
    if (!u || typeof u !== 'object' || Array.isArray(u)) continue;
    const r = u as Record<string, unknown>;
    const kind = MEMORY_USE_KINDS.includes(r.kind as MemoryUseKind) ? (r.kind as MemoryUseKind) : null;
    const name = text(r.name, LIMITS.nameLength);
    const percent = cpuShare(r.percent);
    if (!kind || !name || percent === null) continue;
    const one: CpuUse = { kind, name, processes: Math.floor(num(r.processes, 1e6) ?? 0), percent };
    if (kind === 'session') {
      const agentId = text(r.agentId, LIMITS.idLength);
      const project = text(r.project, LIMITS.nameLength);
      if (agentId) one.agentId = agentId;
      if (project) one.project = project;
    }
    if (Array.isArray(r.parts)) {
      const parts: CpuPart[] = [];
      for (const p of r.parts.slice(0, CPU_PARTS_MAX)) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
        const q = p as Record<string, unknown>;
        const pName = text(q.name, LIMITS.nameLength);
        const pPercent = cpuShare(q.percent);
        if (pName && pPercent !== null) parts.push({ name: pName, processes: Math.floor(num(q.processes, 1e6) ?? 0), percent: pPercent });
      }
      if (parts.length) one.parts = parts;
    }
    out.push(one);
  }
  return out;
}

/** A heartbeat's project settings acks; ones that don't read are left out. */
function readProjectSettingsAcks(raw: unknown): ProjectSettingsAck[] {
  if (!Array.isArray(raw)) return [];
  const out: ProjectSettingsAck[] = [];
  for (const a of raw.slice(0, 50)) {
    if (!a || typeof a !== 'object') continue;
    const { project, rev, folders, error } = a as Record<string, unknown>;
    if (typeof project !== 'string' || !project || project.length > LIMITS.nameLength) continue;
    if (typeof rev !== 'string' || rev.length > 40) continue;
    out.push({ project, rev, folders: typeof folders === 'number' && folders >= 0 ? Math.floor(folders) : 0, error: typeof error === 'string' ? error.slice(0, 300) : null });
  }
  return out;
}

const SHA256 = /^[0-9a-f]{64}$/;

function readSha(r: Reader, key: string): string {
  const v = r.get(key);
  if (typeof v !== 'string' || !SHA256.test(v)) throw new Invalid(`agentctl.${key} must be a SHA-256 in lowercase hex`);
  return v;
}

function readAgentctlState(raw: Record<string, unknown> | undefined): AgentctlState | undefined {
  if (!raw) return undefined;
  const r = new Reader(raw, 'agentctl');
  const state: AgentctlState = { sha256: readSha(r, 'sha256'), autoUpdate: r.optionalBool('autoUpdate') ?? true };
  const messages = r.optionalBool('messages');
  if (messages !== undefined) state.messages = messages;
  const approvals = r.optionalBool('approvals');
  if (approvals !== undefined) state.approvals = approvals;
  const u = r.optionalObject('update');
  if (u) {
    const ur = new Reader(u, 'agentctl.update');
    const requestedAt = ur.optionalTime('requestedAt');
    const at = ur.optionalTime('at');
    if (!requestedAt || !at) throw new Invalid('agentctl.update needs requestedAt and at, both ISO 8601 times');
    const update: AgentctlUpdateAttempt = {
      requestedAt,
      sha256: readSha(ur, 'sha256'),
      status: ur.oneOf('status', AGENTCTL_UPDATE_STATUSES, true)!,
      at,
    };
    const error = ur.optionalString('error', 300, { truncate: true });
    if (error) update.error = error;
    const tries = ur.optionalInt('tries', 1, 1000);
    if (tries !== undefined) update.tries = tries;
    state.update = update;
  }
  return state;
}

// ---- Performance data, sent by games ----

const SESSION_ID_HINT = 'sessionId is required: 8 to 64 letters, digits, dots, dashes or underscores (a UUID works)';

function readSessionId(r: Reader): string {
  const v = r.get('sessionId');
  if (typeof v !== 'string' || !PERF_SESSION_ID.test(v)) throw new Invalid(SESSION_ID_HINT);
  return v;
}

const SESSION_TEXT = ['build', 'platform', 'cpu', 'gpu', 'os', 'resolution'] as const;

export function validatePerfSession(body: unknown): Result<PerfSessionInput> {
  return run(body, 'a performance session', (r) => {
    const value: PerfSessionInput = {
      sessionId: readSessionId(r),
      game: r.requiredString('game', LIMITS.nameLength),
      machine: r.requiredString('machine', LIMITS.nameLength),
    };
    for (const field of SESSION_TEXT) {
      const v = r.optionalString(field, LIMITS.nameLength, { truncate: true });
      if (v !== undefined) value[field] = v?.trim() || null;
    }
    const whole = (field: 'cpuCores' | 'ramMb' | 'vramMb' | 'refreshHz', max: number) => {
      const v = r.optionalNumber(field, 0, max);
      if (v !== undefined) value[field] = Math.round(v);
    };
    whole('cpuCores', 4096);
    whole('ramMb', 100_000_000);
    whole('vramMb', 100_000_000);
    whole('refreshHz', 10_000);
    const loadSeconds = r.optionalNumber('loadSeconds', 0, 86_400);
    if (loadSeconds !== undefined) value.loadSeconds = loadSeconds;
    const details = { ...(r.optionalObject('details') ?? {}) };
    const ended = r.optionalBool('ended');
    const crash = readPerfCrash(r.optionalObject('crash'), r.warnings);
    const kind = r.oneOf('kind', PERF_RUN_KINDS, false);
    const test = r.optionalBool('test');

    const extra = r.unknownKeys();
    for (const k of extra) details[k] = (body as Record<string, unknown>)[k];
    if (extra.length) r.warnings.push(`Unknown field(s) ${extra.join(', ')} were kept in details`);
    if (Object.keys(details).length) value.details = details;
    if (ended !== undefined) value.ended = ended;
    if (crash) value.crash = crash;
    if (kind) value.kind = kind;
    if (test !== undefined) value.test = test;
    return value;
  });
}

function readPerfCrash(raw: Record<string, unknown> | undefined, warnings: string[]): PerfCrashInput | undefined {
  if (!raw) return undefined;
  const r = new Reader(raw, 'crash');
  const crash: PerfCrashInput = { reason: r.requiredString('reason', LIMITS.perfCrashReasonLength) };
  const callstack = r.optionalString('callstack', LIMITS.perfCrashCallstackLength, { truncate: true });
  if (callstack?.trim()) crash.callstack = callstack.trim();
  const t = r.optionalNumber('t', 0, MAX_T);
  if (t !== undefined) crash.t = t;
  const scene = r.optionalString('scene', LIMITS.nameLength, { truncate: true });
  if (scene?.trim()) crash.scene = scene.trim();
  const extra = r.unknownKeys();
  if (extra.length) warnings.push(`Unknown field(s) ${extra.map((k) => `crash.${k}`).join(', ')} were ignored`);
  warnings.push(...r.warnings);
  return crash;
}

/** POST /api/v1/perf/crash. Long text is cut, not refused: a crash is worth keeping even if it's huge. */
export function validateCrash(body: unknown): Result<CrashInput> {
  return run(body, 'a crash', (r) => {
    const value: CrashInput = {
      game: r.requiredString('game', LIMITS.nameLength),
      machine: r.requiredString('machine', LIMITS.nameLength),
      reason: (r.optionalString('reason', LIMITS.perfCrashReasonLength, { truncate: true }) ?? '').trim(),
    };
    if (!value.reason) throw new Invalid('reason is required: one line saying what crashed');
    const build = r.optionalString('build', LIMITS.nameLength, { truncate: true });
    if (build !== undefined) value.build = build?.trim() || null;
    const platform = r.optionalString('platform', LIMITS.nameLength, { truncate: true });
    if (platform !== undefined) value.platform = platform?.trim() || null;
    const sessionId = r.get('sessionId');
    if (sessionId !== undefined && sessionId !== null) {
      if (typeof sessionId !== 'string' || !PERF_SESSION_ID.test(sessionId)) throw new Invalid(SESSION_ID_HINT.replace('sessionId is required', 'sessionId must be'));
      value.sessionId = sessionId;
    }
    const callstack = r.optionalString('callstack', LIMITS.perfCrashCallstackLength, { truncate: true });
    if (callstack?.trim()) value.callstack = callstack.trim();
    const log = r.get('log');
    if (log !== undefined && log !== null) {
      if (typeof log !== 'string') throw new Invalid('log must be a string');
      // Keep the end: the lines just before the crash.
      if (log.trim()) value.log = log.length > LIMITS.crashLogLength ? log.slice(-LIMITS.crashLogLength) : log;
    }
    const crumbs = r.get('breadcrumbs');
    if (crumbs !== undefined && crumbs !== null) {
      if (!Array.isArray(crumbs) || crumbs.some((c) => typeof c !== 'string')) throw new Invalid('breadcrumbs must be an array of strings');
      value.breadcrumbs = (crumbs as string[]).slice(-LIMITS.crashBreadcrumbs).map((c) => c.slice(0, LIMITS.crashBreadcrumbLength));
    }
    const at = r.optionalTime('at');
    if (at) value.at = at;
    const t = r.optionalNumber('t', 0, MAX_T);
    if (t !== undefined) value.t = t;
    const scene = r.optionalString('scene', LIMITS.nameLength, { truncate: true });
    if (scene?.trim()) value.scene = scene.trim();
    const details = r.optionalObject('details');
    if (details) value.details = details;
    const kind = r.oneOf('kind', PERF_RUN_KINDS, false);
    if (kind) value.kind = kind;
    const test = r.optionalBool('test');
    if (test !== undefined) value.test = test;
    const extra = r.unknownKeys();
    if (extra.length) r.warnings.push(`Unknown field(s) ${extra.join(', ')} were ignored`);
    return value;
  });
}

function readPerfError(raw: unknown, i: number, warnings: string[]): PerfErrorEvent {
  const path = `errorEvents[${i}]`;
  if (!isObject(raw)) throw new Invalid(`${path} must be a JSON object`);
  const r = new Reader(raw, path);
  const t = r.optionalNumber('t', 0, MAX_T);
  if (t === undefined) throw new Invalid(`${path}.t is required and must be a number`);
  const kind = r.oneOf('kind', PERF_ERROR_KINDS, false) ?? 'error';
  const message = r.optionalString('message', LIMITS.perfErrorMessageLength, { truncate: true })?.trim();
  if (!message) throw new Invalid(`${path}.message is required and must be a non-empty string`);
  const event: PerfErrorEvent = { t, kind, message };
  const scene = r.optionalString('scene', LIMITS.nameLength, { truncate: true });
  if (scene?.trim()) event.scene = scene.trim();
  const extra = r.unknownKeys();
  if (extra.length && i === 0) warnings.push(`Unknown field(s) ${extra.join(', ')} on errorEvents were ignored`);
  if (r.warnings.length && i === 0) warnings.push(...r.warnings);
  return event;
}

const SAMPLE_MS = ['frameMsP50', 'frameMsP95', 'frameMsP99', 'frameMsMax', 'cpuMs', 'gameMs', 'renderMs', 'gpuMs', 'pingMs'] as const;
/** Ten minutes: longer than any frame or ping worth charting. */
const MAX_MS = 600_000;
/** A session can run this long (30 days). */
const MAX_T = 30 * 86_400;

function readPerfSample(raw: unknown, i: number, warnings: string[]): PerfSampleInput {
  const path = `samples[${i}]`;
  if (!isObject(raw)) throw new Invalid(`${path} must be a JSON object`);
  const r = new Reader(raw, path);
  const required = (key: 't' | 'seconds' | 'frames', min: number, max: number) => {
    const v = r.optionalNumber(key, min, max);
    if (v === undefined) throw new Invalid(`${path}.${key} is required and must be a number`);
    return v;
  };
  const sample: PerfSampleInput = { t: required('t', 0, MAX_T), seconds: required('seconds', 0, 3600), frames: Math.round(required('frames', 0, 100_000_000)) };
  if (sample.seconds === 0) throw new Invalid(`${path}.seconds must be more than 0`);

  for (const field of SAMPLE_MS) {
    const v = r.optionalNumber(field, 0, MAX_MS);
    if (v !== undefined) sample[field] = v;
  }
  const hitches = r.optionalNumber('hitches', 0, 100_000_000);
  if (hitches !== undefined) sample.hitches = Math.round(hitches);
  for (const field of ['errors', 'ensures'] as const) {
    const v = r.optionalNumber(field, 0, 100_000_000);
    if (v !== undefined) sample[field] = Math.round(v);
  }
  for (const field of ['memoryMb', 'vramMb', 'drawCalls'] as const) {
    const v = r.optionalNumber(field, 0, 1_000_000_000);
    if (v !== undefined) sample[field] = v;
  }
  const scene = r.optionalString('scene', LIMITS.nameLength, { truncate: true });
  if (scene?.trim()) sample.scene = scene.trim();

  const metrics: Record<string, number> = {};
  const add = (name: string, v: unknown, from: string) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Invalid(`${from} must be a number`);
    if (name.length > LIMITS.perfMetricNameLength) throw new Invalid(`${from}: the name is longer than ${LIMITS.perfMetricNameLength} characters`);
    metrics[name] = v;
  };
  for (const [name, v] of Object.entries(r.optionalObject('metrics') ?? {})) add(name, v, `${path}.metrics.${name}`);
  // A number under a name we don't know is a custom metric; anything else is dropped.
  const dropped: string[] = [];
  for (const k of r.unknownKeys()) {
    if (typeof raw[k] === 'number' && Number.isFinite(raw[k])) add(k, raw[k], `${path}.${k}`);
    else dropped.push(k);
  }
  if (dropped.length && i === 0) warnings.push(`Unknown field(s) ${dropped.join(', ')} on samples were ignored (only numbers are kept, as metrics)`);
  const names = Object.keys(metrics);
  if (names.length > LIMITS.perfMetrics) throw new Invalid(`${path} has ${names.length} custom metrics; the limit is ${LIMITS.perfMetrics}`);
  if (names.length) sample.metrics = metrics;
  warnings.push(...r.warnings);
  return sample;
}

function readPerfHitch(raw: unknown, i: number, warnings: string[]): PerfHitch {
  const path = `hitchEvents[${i}]`;
  if (!isObject(raw)) throw new Invalid(`${path} must be a JSON object`);
  const r = new Reader(raw, path);
  const t = r.optionalNumber('t', 0, MAX_T);
  const frameMs = r.optionalNumber('frameMs', 0, MAX_MS);
  if (t === undefined || frameMs === undefined) throw new Invalid(`${path} needs t and frameMs, both numbers`);
  const hitch: PerfHitch = { t, frameMs };
  for (const field of ['gameMs', 'renderMs', 'gpuMs'] as const) {
    const v = r.optionalNumber(field, 0, MAX_MS);
    if (v !== undefined) hitch[field] = v;
  }
  const scene = r.optionalString('scene', LIMITS.nameLength, { truncate: true });
  if (scene?.trim()) hitch.scene = scene.trim();
  const extra = r.unknownKeys();
  if (extra.length && i === 0) warnings.push(`Unknown field(s) ${extra.join(', ')} on hitchEvents were ignored`);
  return hitch;
}

export function validatePerfSamples(body: unknown): Result<PerfSamplesInput> {
  return run(body, 'performance samples', (r) => {
    const sessionId = readSessionId(r);
    const rawHitches = r.get('hitchEvents');
    if (rawHitches !== undefined && rawHitches !== null && !Array.isArray(rawHitches)) throw new Invalid('hitchEvents must be an array');
    const hitchEvents = ((rawHitches as unknown[] | null | undefined) ?? []).map((h, i) => readPerfHitch(h, i, r.warnings));
    if (hitchEvents.length > LIMITS.perfHitchesPerCall) {
      throw new Invalid(`hitchEvents has ${hitchEvents.length} items; send at most ${LIMITS.perfHitchesPerCall} per call`);
    }
    const rawErrors = r.get('errorEvents');
    if (rawErrors !== undefined && rawErrors !== null && !Array.isArray(rawErrors)) throw new Invalid('errorEvents must be an array');
    const errorEvents = ((rawErrors as unknown[] | null | undefined) ?? []).map((e, i) => readPerfError(e, i, r.warnings));
    if (errorEvents.length > LIMITS.perfErrorsPerCall) {
      throw new Invalid(`errorEvents has ${errorEvents.length} items; send at most ${LIMITS.perfErrorsPerCall} per call`);
    }
    const events = hitchEvents.length + errorEvents.length;
    const raw = r.get('samples') === undefined && events ? [] : r.array('samples');
    if (raw.length === 0 && events === 0) throw new Invalid('samples must hold at least one sample');
    if (raw.length > LIMITS.perfSamplesPerCall) {
      throw new Invalid(`samples has ${raw.length} items; send at most ${LIMITS.perfSamplesPerCall} per call`);
    }
    const samples = raw.map((s, i) => readPerfSample(s, i, r.warnings));
    const test = r.optionalBool('test');
    const extra = r.unknownKeys();
    if (extra.length) r.warnings.push(`Unknown field(s) ${extra.join(', ')} were ignored`);
    const value: PerfSamplesInput = { sessionId, samples };
    if (hitchEvents.length) value.hitchEvents = hitchEvents;
    if (errorEvents.length) value.errorEvents = errorEvents;
    if (test !== undefined) value.test = test;
    return value;
  });
}

// ---- Alert subscriptions (Settings > Alerts), sent by the owner ----

const MAX_ALERT_PROJECTS = 50;

/** https, or http for a server on this PC (a local ntfy while testing). */
function readAlertTarget(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Invalid("target must be the topic's full URL, such as https://ntfy.sh/<topic>");
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Invalid('target must be an https URL (http only works for localhost)');
  }
  if (url.pathname.replace(/\/+$/, '') === '') throw new Invalid('target must include the topic, such as https://ntfy.sh/<topic>');
  return url.toString();
}

/** An email address, lower-cased. Only the shape is checked; a test email shows it arrives. */
function readEmailTarget(raw: string): string {
  const address = raw.trim().toLowerCase();
  if (!/^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/.test(address)) throw new Invalid('target must be an email address, such as you@example.com');
  return address;
}

function readStrings(raw: unknown, field: string): string[] {
  if (!Array.isArray(raw) || raw.some((v) => typeof v !== 'string')) throw new Invalid(`${field} must be an array of strings`);
  return [...new Set((raw as string[]).map((v) => v.trim()).filter(Boolean))];
}

export function validateAlertSubscription(body: unknown): Result<AlertSubscriptionInput> {
  return run(body, 'an alert subscription', (r) => {
    const id = r.optionalString('id', LIMITS.idLength);
    const name = r.requiredString('name', LIMITS.nameLength);
    const channel = r.oneOf<AlertChannel>('channel', ALERT_CHANNELS, false) ?? 'ntfy';
    const rawTarget = r.requiredString('target', LIMITS.linkLength);
    const target = channel === 'email' ? readEmailTarget(rawTarget) : readAlertTarget(rawTarget);

    const events = readStrings(r.array('events'), 'events');
    if (events.length === 0) throw new Invalid(`events must hold at least one of ${ALERT_EVENTS.join(', ')}`);
    const unknown = events.filter((e) => !(ALERT_EVENTS as readonly string[]).includes(e));
    if (unknown.length) throw new Invalid(`events must be some of ${ALERT_EVENTS.join(', ')}; ${unknown[0]} isn't one`);

    const rawProjects = (body as { projects?: unknown }).projects;
    const projects = rawProjects == null ? [] : readStrings(rawProjects, 'projects');
    if (projects.length > MAX_ALERT_PROJECTS) throw new Invalid(`projects has more than ${MAX_ALERT_PROJECTS} entries`);
    if (projects.some((p) => p.length > LIMITS.idLength)) throw new Invalid(`each project must be at most ${LIMITS.idLength} characters`);
    const enabled = r.optionalBool('enabled');

    const extra = r.unknownKeys().filter((k) => k !== 'projects');
    if (extra.length) r.warnings.push(`Unknown field(s) ${extra.join(', ')} were ignored`);
    const value: AlertSubscriptionInput = { name, channel, target, events: events as AlertEvent[], projects, enabled: enabled ?? true };
    if (id) value.id = id;
    return value;
  });
}

const HTTP_URL = /^https?:\/\/\S+$/i;

function readReleaseLink(raw: unknown, i: number): ReleaseLink {
  const what = `links[${i}]`;
  // A bare URL is fine too: its host is the label.
  const r = typeof raw === 'string' ? { url: raw } : raw;
  if (!isObject(r)) throw new Invalid(`${what} must be {"label": "<text>", "url": "<https URL>"} or a URL`);
  const url = typeof r.url === 'string' ? r.url.trim() : '';
  if (!HTTP_URL.test(url) || url.length > LIMITS.linkLength) throw new Invalid(`${what}.url must be an http or https URL of at most ${LIMITS.linkLength} characters`);
  let label = typeof r.label === 'string' ? r.label.trim() : '';
  if (!label) label = new URL(url).host;
  if (label.length > LIMITS.releaseLinkLabelLength) throw new Invalid(`${what}.label is longer than ${LIMITS.releaseLinkLabelLength} characters`);
  return { label, url };
}

/** A release an agent sends: a version, its link, and optionally a name, change notes, comments and more links. */
export function validateRelease(body: unknown): Result<ReleaseInput> {
  return run(body, 'a release', (r) => {
    const agentId = r.requiredString('agentId', LIMITS.idLength);
    const version = r.requiredString('version', LIMITS.releaseVersionLength);
    const value: ReleaseInput = { agentId, version };
    // Left out: keep what an earlier send gave (the handler needs a url the first time).
    const url = r.optionalString('url', LIMITS.linkLength)?.trim();
    if (url) {
      if (!HTTP_URL.test(url)) throw new Invalid('url must be an http or https URL: where the release is (its GitHub release, store page or download)');
      value.url = url;
    }
    // Left out: keep. null or "": clear.
    const text = (key: 'title' | 'notes' | 'comment', max: number) => {
      const v = r.optionalString(key, max);
      if (v !== undefined) value[key] = v?.trim() || null;
    };
    text('title', LIMITS.releaseTitleLength);
    text('notes', LIMITS.releaseNotesLength);
    text('comment', LIMITS.releaseCommentLength);
    const project = r.optionalString('project', LIMITS.idLength)?.trim();
    if (project) value.project = project;
    const product = r.optionalString('product', LIMITS.idLength)?.trim();
    if (product) value.product = product;
    const type = r.optionalString('type', 40)?.trim().toLowerCase();
    if (type) {
      if (!(RELEASE_TYPES as readonly string[]).includes(type)) throw new Invalid(`type must be one of ${RELEASE_TYPES.join(', ')}`);
      value.type = type as ReleaseType;
    }
    const releasedAt = r.optionalTime('releasedAt');
    if (releasedAt) value.releasedAt = releasedAt;
    const links = r.get('links');
    if (links === null) value.links = [];
    else if (links !== undefined) {
      if (!Array.isArray(links)) throw new Invalid('links must be a list of {"label", "url"}');
      if (links.length > LIMITS.releaseLinks) throw new Invalid(`links holds at most ${LIMITS.releaseLinks}`);
      value.links = links.map(readReleaseLink);
    }
    if (r.optionalBool('clearScreenshots')) value.clearScreenshots = true;
    const upload = r.get('upload') as { fileName?: unknown; bytes?: unknown } | null | undefined;
    if (upload !== undefined && upload !== null) {
      const fileName = typeof upload.fileName === 'string' ? upload.fileName.trim() : '';
      if (!fileName || fileName.length > RELEASE_UPLOAD.nameLength || /[\\/]/.test(fileName)) throw new Invalid(`upload.fileName must be a file's name of at most ${RELEASE_UPLOAD.nameLength} characters, without its folder`);
      if (!Number.isSafeInteger(upload.bytes) || (upload.bytes as number) <= 0) throw new Invalid("upload.bytes must be the file's size");
      value.upload = { fileName, bytes: upload.bytes as number };
    }
    const test = r.optionalBool('test');
    if (test !== undefined) value.test = test;
    const extra = r.unknownKeys();
    if (extra.length) r.warnings.push(`Unknown field(s) ${extra.join(', ')} were ignored`);
    return value;
  });
}

// ---- Loops ----

function cadence(r: Reader, key: string): number | undefined {
  const v = r.get(key);
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < LOOP_MIN_SECONDS || v > LOOP_MAX_SECONDS) {
    throw new Invalid(`${key} must be a whole number of seconds from ${LOOP_MIN_SECONDS} (a minute) to ${LOOP_MAX_SECONDS} (a week)`);
  }
  return v;
}

function loopId(r: Reader, key: string): string {
  const v = r.requiredString(key, 32);
  if (!LOOP_ID.test(v)) throw new Invalid(`${key} must be a loop id, as POST /api/v1/loops/run returned it`);
  return v;
}

function ignoreExtra(r: Reader) {
  const extra = r.unknownKeys();
  if (extra.length) r.warnings.push(`Unknown field(s) ${extra.join(', ')} were ignored`);
}

/** POST /api/v1/loops/run and /loops/set share a shape: who, which loop, and what to set on it. */
function loopFields(r: Reader): LoopSetInput {
  const value: LoopSetInput = { agentId: r.requiredString('agentId', LIMITS.idLength), name: r.requiredString('name', LIMITS.loopNameLength) };
  const project = r.optionalString('project', LIMITS.idLength)?.trim();
  if (project) value.project = project;
  const cadenceSeconds = cadence(r, 'cadenceSeconds');
  if (cadenceSeconds !== undefined) value.cadenceSeconds = cadenceSeconds;
  const instructions = r.optionalString('instructions', LIMITS.loopInstructionsLength)?.trim();
  if (instructions) value.instructions = instructions;
  return value;
}

export function validateLoopRun(body: unknown): Result<LoopRunInput> {
  return run(body, 'the start of a loop run', (r) => {
    const value: LoopRunInput = loopFields(r);
    // A status that isn't one of the list mustn't stop the run (and the loop) from starting.
    const status = statusField(r, 'status', true);
    if (status) value.status = status;
    const test = r.optionalBool('test');
    if (test !== undefined) value.test = test;
    if (r.optionalBool('wake')) value.wake = true;
    ignoreExtra(r);
    return value;
  });
}

export function validateLoopSet(body: unknown): Result<LoopSetInput> {
  return run(body, 'a change to a loop', (r) => {
    const value = loopFields(r);
    const summary = r.optionalString('summary', LOOP_SUMMARY_LENGTH)?.trim().replace(/\s+/g, ' ');
    if (summary) value.summary = summary;
    const lead = r.optionalBool('lead');
    if (lead !== undefined) value.lead = lead;
    if (value.cadenceSeconds === undefined && value.instructions === undefined && value.summary === undefined && lead === undefined) throw new Invalid('Give cadenceSeconds, instructions, summary or lead');
    if (r.optionalBool('asked')) {
      if (value.cadenceSeconds === undefined && value.summary === undefined && lead === undefined) throw new Invalid('asked goes with cadenceSeconds, summary or lead: the cadence, tagline or lead the person asked for');
      value.asked = true;
    }
    // The person picks the project's lead: an agent sets it only when they asked for it.
    if (lead !== undefined && !value.asked) throw new Invalid("lead goes with asked: the person picks the project's lead loop, on the Loops tab or by asking you");
    ignoreExtra(r);
    return value;
  });
}

export function validateLoopEnd(body: unknown): Result<LoopEndInput> {
  return run(body, 'the end of a loop run', (r) => {
    const value: LoopEndInput = { agentId: r.requiredString('agentId', LIMITS.idLength), loop: loopId(r, 'loop') };
    const note = r.optionalString('note', LIMITS.loopNoteLength, { truncate: true })?.trim();
    if (note) value.note = note;
    const idle = r.optionalBool('idle');
    if (idle !== undefined) value.idle = idle;
    const status = statusField(r);
    if (status) value.status = status;
    ignoreExtra(r);
    return value;
  });
}

/** The tasks queued for a loop: keys of its project's tasks ("T-12"; a bare number is T-<n>), at most LIMITS.loopQueue. */
export function validateLoopQueue(body: unknown): Result<LoopQueueInput> {
  return run(body, "a loop's queue", (r) => {
    const raw = r.array('keys');
    const keys: string[] = [];
    for (const k of raw) {
      const text = typeof k === 'number' ? String(k) : typeof k === 'string' ? k.trim() : '';
      const key = /^#?\d{1,6}$/.test(text) ? `T-${Number(text.replace('#', ''))}` : normalizeTaskKey(text);
      if (!TASK_KEY.test(key)) throw new Invalid(`keys must be task keys such as T-12: "${String(k).slice(0, 40)}" isn't one`);
      if (!keys.includes(key)) keys.push(key);
    }
    const over = r.optionalBool('over') === true;
    if (over && keys.length > LIMITS.loopQueueMost) throw new Invalid(`A loop's queue holds at most ${LIMITS.loopQueueMost} tasks, overloaded`);
    if (!over && keys.length > LIMITS.loopQueue) throw new Invalid(`A loop's queue holds at most ${LIMITS.loopQueue} tasks: give its next ${LIMITS.loopQueue}, in order`);
    const value: LoopQueueInput = { loop: loopId(r, 'loop'), keys, ...(over ? { over: true } : {}) };
    const agentId = r.optionalString('agentId', LIMITS.idLength);
    if (agentId) value.agentId = agentId;
    ignoreExtra(r);
    return value;
  });
}

export function validateLoopReply(body: unknown): Result<LoopReplyInput> {
  return run(body, 'a reply to a loop comment', (r) => {
    const value: LoopReplyInput = { loop: loopId(r, 'loop'), comment: r.requiredString('comment', 64), text: r.requiredString('text', LIMITS.loopCommentLength) };
    ignoreExtra(r);
    return value;
  });
}

/** As the owner. */
export function validateLoopUpdate(body: unknown): Result<LoopUpdateInput> {
  return run(body, 'a change to a loop', (r) => {
    const value: LoopUpdateInput = { id: loopId(r, 'id') };
    const instructions = r.optionalString('instructions', LIMITS.loopInstructionsLength);
    if (typeof instructions === 'string') value.instructions = instructions.trim();
    // wantedCadenceSeconds is its old name.
    const cadenceKey = r.get('cadenceSeconds') !== undefined ? 'cadenceSeconds' : 'wantedCadenceSeconds';
    if (r.get(cadenceKey) === null) value.cadenceSeconds = null;
    else {
      const set = cadence(r, cadenceKey);
      if (set !== undefined) value.cadenceSeconds = set;
    }
    const paused = r.optionalBool('paused');
    if (paused !== undefined) value.paused = paused;
    if (r.get('title') === null) value.title = null;
    else {
      const title = r.optionalString('title', LOOP_TITLE_LENGTH);
      if (typeof title === 'string') value.title = title.trim() || null;
    }
    if (r.get('summary') === null) value.summary = null;
    else {
      const summary = r.optionalString('summary', LOOP_SUMMARY_LENGTH);
      if (typeof summary === 'string') value.summary = summary.trim().replace(/\s+/g, ' ') || null;
    }
    if (r.get('runSettings') !== undefined) {
      const checked = checkLoopRunSettings(r.get('runSettings'));
      if (!checked.ok) throw new Invalid(checked.error);
      value.runSettings = checked.value;
    }
    if (r.get('effortTest') !== undefined) {
      const checked = checkEffortPair(r.get('effortTest'));
      if (!checked.ok) throw new Invalid(checked.error);
      value.effortTest = checked.value;
    }
    const auto = r.optionalBool('autoCadence');
    if (auto !== undefined) value.autoCadence = auto;
    const subscription = r.get('subscription');
    if (subscription !== undefined) {
      if (subscription !== null && (typeof subscription !== 'string' || !SUBSCRIPTION_ID.test(subscription))) throw new Invalid('subscription must be the id of one on the Subscriptions tab');
      value.subscription = subscription === MAIN_SUBSCRIPTION ? null : subscription;
    }
    const lead = r.optionalBool('lead');
    if (lead !== undefined) value.lead = lead;
    if (r.get('idleSettings') !== undefined) {
      const checked = checkLoopIdleSettings(r.get('idleSettings'));
      if (!checked.ok) throw new Invalid(checked.error);
      value.idleSettings = checked.value;
    }
    if (
      value.instructions === undefined &&
      value.cadenceSeconds === undefined &&
      paused === undefined &&
      value.title === undefined &&
      value.summary === undefined &&
      value.runSettings === undefined &&
      value.effortTest === undefined &&
      auto === undefined &&
      value.subscription === undefined &&
      lead === undefined &&
      value.idleSettings === undefined
    ) {
      throw new Invalid('Give instructions, cadenceSeconds, paused, title, summary, runSettings, effortTest, autoCadence, subscription, lead or idleSettings');
    }
    return value;
  });
}

/** As the owner: one cadence for every loop of a project. */
export function validateLoopCadenceAll(body: unknown): Result<LoopCadenceAllInput> {
  return run(body, 'a cadence for every loop of a project', (r) => {
    const project = r.requiredString('project', 200).trim();
    const seconds = cadence(r, 'cadenceSeconds');
    if (!project) throw new Invalid('project is required');
    if (seconds === undefined) throw new Invalid('cadenceSeconds is required');
    return { project, cadenceSeconds: seconds };
  });
}

/** As the owner: the same cadence, model, effort or pause for many loops at once. */
export function validateLoopSetAll(body: unknown): Result<LoopSetAllInput> {
  return run(body, 'a change to many loops', (r) => {
    const ids = r.array('ids');
    if (!ids.length) throw new Invalid('ids must name at least one loop');
    if (ids.length > 500) throw new Invalid('ids takes at most 500 loops');
    for (const id of ids) if (typeof id !== 'string' || !LOOP_ID.test(id)) throw new Invalid('ids must be loop ids, as POST /api/v1/loops/run returned them');
    const value: LoopSetAllInput = { ids: [...new Set(ids as string[])] };
    const seconds = cadence(r, 'cadenceSeconds');
    if (seconds !== undefined) value.cadenceSeconds = seconds;
    for (const key of ['model', 'effort'] as const) {
      const given = r.get(key);
      if (given === undefined) continue;
      if (given === null || given === '') {
        value[key] = null;
        continue;
      }
      const checked = checkLoopRunSettings({ [key]: given });
      if (!checked.ok) throw new Invalid(checked.error);
      if (key === 'model') value.model = checked.value!.model!;
      else value.effort = checked.value!.effort!;
    }
    const paused = r.optionalBool('paused');
    if (paused !== undefined) value.paused = paused;
    const idleStop = r.optionalBool('idleStop');
    if (idleStop !== undefined) value.idleStop = idleStop;
    if (r.optionalBool('restart')) value.restart = true;
    const all = r.get('restartAll');
    if (all !== undefined && all !== null) {
      if (all !== 'now' && all !== 'after-run') throw new Invalid('restartAll must be now or after-run');
      value.restartAll = all;
    }
    if (value.cadenceSeconds === undefined && value.model === undefined && value.effort === undefined && value.paused === undefined && value.idleStop === undefined && !value.restart && !value.restartAll) {
      throw new Invalid('Give at least one of cadenceSeconds, model, effort, paused, idleStop, restart or restartAll');
    }
    return value;
  });
}

export function validateLoopComment(body: unknown): Result<LoopCommentInput> {
  return run(body, 'a comment on a loop', (r) => ({ id: loopId(r, 'id'), text: r.requiredString('text', LIMITS.loopCommentLength) }));
}

/** As the owner: the standing questions to add to what the loop's numbers already ask. */
export function validateLoopReviewAsk(body: unknown): Result<LoopReviewAskInput> {
  return run(body, 'a loop review', (r) => {
    const known = LOOP_REVIEW_QUESTIONS.map((q) => q.id) as string[];
    const questions = r.get('questions') === undefined ? [] : r.array('questions');
    for (const q of questions) {
      if (typeof q !== 'string' || !known.includes(q)) throw new Invalid(`questions must be from: ${known.join(', ')}`);
    }
    const extra = r.optionalString('extra', LIMITS.loopCommentLength)?.trim();
    const value: LoopReviewAskInput = { id: loopId(r, 'id'), questions: [...new Set(questions as LoopReviewQuestionId[])] };
    if (extra) value.extra = extra;
    if (r.optionalBool('byLoopAgent')) value.byLoopAgent = true;
    const problem = r.get('problem');
    if (problem !== undefined && problem !== null) {
      const p = problem as Record<string, unknown>;
      if (typeof p !== 'object' || typeof p.key !== 'string' || typeof p.title !== 'string' || !p.key.trim() || p.key.length > 200 || !p.title.trim() || p.title.length > 120) {
        throw new Invalid('problem must be { key, title }: short strings');
      }
      value.problem = { key: p.key.trim(), title: p.title.trim() };
    }
    return value;
  });
}

// A review's answer is read leniently where nothing is lost that matters: a reviewer that wrote one
// point too many, or a word the form doesn't know, is cut and told, not sent back to start over.

function reviewRefs(raw: unknown, at: string, warnings: string[]): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Invalid(`${at}.refs must be a list of "path/file.ext:line" strings`);
  const refs = raw.filter((x): x is string => typeof x === 'string').map((s) => s.trim().replace(/\\/g, '/')).filter((s) => s && s.length <= LIMITS.loopReviewRefLength);
  if (refs.length > LIMITS.loopReviewRefs) warnings.push(`${at}.refs was cut to ${LIMITS.loopReviewRefs} references`);
  return refs.length ? refs.slice(0, LIMITS.loopReviewRefs) : undefined;
}

function reviewText(raw: unknown, at: string, warnings: string[]): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new Invalid(`${at} is required and must be text`);
  if (raw.length > LIMITS.loopReviewTextLength) {
    warnings.push(`${at} was cut to ${LIMITS.loopReviewTextLength} characters`);
    return raw.slice(0, LIMITS.loopReviewTextLength).trim();
  }
  return raw.trim();
}

function optionalReviewText(raw: unknown, at: string, warnings: string[]): string | undefined {
  return typeof raw === 'string' && raw.trim() ? reviewText(raw, at, warnings) : undefined;
}

function reviewList(raw: unknown, key: string, max: number, warnings: string[]): Record<string, unknown>[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Invalid(`answer.${key} must be a list`);
  if (raw.length > max) warnings.push(`answer.${key} was cut to its first ${max}: keep the ones that matter most first`);
  return raw.slice(0, max).map((item, i) => {
    const obj = typeof item === 'string' ? { text: item } : item;
    if (!isObject(obj)) throw new Invalid(`answer.${key}[${i}] must be an object with "text"`);
    return obj;
  });
}

const oneOfOr = <T extends string>(raw: unknown, allowed: readonly T[]): T | undefined =>
  typeof raw === 'string' && (allowed as readonly string[]).includes(raw.trim().toLowerCase()) ? (raw.trim().toLowerCase() as T) : undefined;

function reviewItems(raw: unknown, key: string, warnings: string[], issues = false): LoopReviewItem[] {
  return reviewList(raw, key, LIMITS.loopReviewItems, warnings).map((obj, i) => {
    const at = `answer.${key}[${i}]`;
    const out: LoopReviewItem = { text: reviewText(obj.text, `${at}.text`, warnings) };
    const refs = reviewRefs(obj.refs, at, warnings);
    if (refs) out.refs = refs;
    const severity = issues ? oneOfOr(obj.severity, ['high', 'medium', 'low'] as const) : undefined;
    if (severity) out.severity = severity;
    return out;
  });
}

function reviewSuggestions(raw: unknown, warnings: string[]): LoopReviewSuggestion[] {
  return reviewList(raw, 'suggestions', LIMITS.loopReviewSuggestions, warnings).map((obj, i) => {
    const at = `answer.suggestions[${i}]`;
    const out: LoopReviewSuggestion = { text: reviewText(obj.text, `${at}.text`, warnings) };
    const title = optionalReviewText(obj.title, `${at}.title`, warnings);
    if (title) out.title = title.slice(0, 80);
    const why = optionalReviewText(obj.why, `${at}.why`, warnings);
    if (why) out.why = why;
    const saves = optionalReviewText(obj.saves, `${at}.saves`, warnings);
    if (saves) out.saves = saves.slice(0, 200);
    const effort = oneOfOr(obj.effort, LOOP_REVIEW_EFFORTS);
    if (effort) out.effort = effort;
    const kind = oneOfOr(obj.kind, LOOP_REVIEW_KINDS);
    if (kind) out.kind = kind;
    const refs = reviewRefs(obj.refs, at, warnings);
    if (refs) out.refs = refs;
    const undoes = typeof obj.undoes === 'string' ? obj.undoes.trim().slice(0, 20) : '';
    if (undoes) out.undoes = undoes;
    return out;
  });
}

function reviewAnswer(raw: Record<string, unknown>, warnings: string[]): LoopReviewAnswer {
  const value: LoopReviewAnswer = {
    summary: reviewText(raw.summary, 'answer.summary', warnings),
    working: reviewItems(raw.working, 'working', warnings),
    notWorking: reviewItems(raw.notWorking, 'notWorking', warnings),
    issues: reviewItems(raw.issues, 'issues', warnings, true),
    suggestions: reviewSuggestions(raw.suggestions, warnings),
    answers: reviewList(raw.answers, 'answers', 30, warnings).map((a, i) => {
      const at = `answer.answers[${i}]`;
      const out: LoopReviewAnswer['answers'][number] = { question: reviewText(a.question, `${at}.question`, warnings), answer: reviewText(a.answer, `${at}.answer`, warnings) };
      const refs = reviewRefs(a.refs, at, warnings);
      if (refs) out.refs = refs;
      return out;
    }),
  };
  if (typeof raw.instructions === 'string' && raw.instructions.trim()) {
    if (raw.instructions.length > LIMITS.loopInstructionsLength) throw new Invalid(`answer.instructions is longer than ${LIMITS.loopInstructionsLength} characters`);
    value.instructions = raw.instructions.trim();
  }
  const c = raw.cadenceSeconds;
  if (typeof c === 'number' && Number.isInteger(c) && c >= LOOP_MIN_SECONDS && c <= LOOP_MAX_SECONDS) value.cadenceSeconds = c;
  else if (c !== undefined && c !== null) warnings.push(`answer.cadenceSeconds was left out: it must be a whole number of seconds from ${LOOP_MIN_SECONDS} to ${LOOP_MAX_SECONDS}`);
  return value;
}

/** With a machine key: the reviewer began on a review, answers it, or gave up. */
export function validateLoopReviewAnswer(body: unknown): Result<LoopReviewAnswerInput> {
  return run(body, 'the answer to a loop review', (r) => {
    const value: LoopReviewAnswerInput = { loop: loopId(r, 'loop'), review: r.requiredString('review', 64) };
    const answer = r.optionalObject('answer');
    if (answer) value.answer = reviewAnswer(answer, r.warnings);
    const failed = r.optionalString('failed', 2000, { truncate: true })?.trim();
    if (failed) value.failed = failed;
    Object.assign(value, reviewRunExtras(r));
    ignoreExtra(r);
    return value;
  });
}

/** Where the reviewed code is, what the review took, and how many references were left out. */
function reviewRunExtras(r: Reader): Pick<LoopReviewAnswerInput, 'source' | 'cost' | 'refsDropped'> {
  const value: Pick<LoopReviewAnswerInput, 'source' | 'cost' | 'refsDropped'> = {};
  const source = r.optionalObject('source');
  if (source && typeof source.sha === 'string' && /^[0-9a-f]{7,64}$/.test(source.sha)) {
    const base = typeof source.fileBase === 'string' && /^https:\/\/[^\s"<>]{1,400}\/$/.test(source.fileBase) ? source.fileBase : null;
    value.source = { sha: source.sha, fileBase: base };
  }
  const cost = r.optionalObject('cost');
  if (cost) {
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e7 ? v : null);
    value.cost = { usd: num(cost.usd), seconds: num(cost.seconds) };
  }
  const dropped = r.optionalInt('refsDropped', 0, 10000);
  if (dropped) value.refsDropped = dropped;
  return value;
}

/** With a machine key: whether a PC started the reviewer. */
export function validateLoopReviewLaunch(body: unknown): Result<LoopReviewLaunchInput> {
  return run(body, 'the start of a loop review', (r) => {
    const value: LoopReviewLaunchInput = {
      loop: loopId(r, 'loop'),
      review: r.requiredString('review', 64),
      machine: r.requiredString('machine', LIMITS.idLength),
      status: r.oneOf('status', ['started', 'failed'] as const, true)!,
    };
    const reason = r.optionalString('reason', 500, { truncate: true })?.trim();
    if (reason) value.reason = reason;
    return value;
  });
}

/** As the owner: what to do with one suggestion of a review. */
export function validateLoopReviewSuggestion(body: unknown): Result<LoopReviewSuggestionInput> {
  return run(body, 'a review suggestion', (r) => ({
    id: loopId(r, 'id'),
    review: r.requiredString('review', 64),
    index: r.optionalInt('index', 0, LIMITS.loopReviewSuggestions - 1) ?? 0,
    action: r.oneOf('action', ['do', 'skip', 'reset'] as const, true)!,
  }));
}

export function validateLoopStatus(body: unknown): Result<LoopStatusInput> {
  return run(body, "what a loop is doing now", (r) => {
    const value: LoopStatusInput = { loop: loopId(r, 'loop') };
    // "Locked: editor" names the lock too, as --lock editor would.
    const raw = r.optionalString('status', LIMITS.loopStatusLength, { truncate: true })?.trim() ?? '';
    value.status = statusField(r) ?? null;
    const lock = lockField(r) ?? (value.status === LOOP_STATUS_LOCKED ? lockName(raw.replace(/^[^:;(—–]*[:;(—–]\s*/, '').replace(/\)\s*$/, ''), raw) : undefined);
    if (lock && value.status === LOOP_STATUS_LOCKED) value.lock = lock;
    else if (lock) r.warnings.push(`lock "${lock}" was left out: only Locked waits for a lock`);
    ignoreExtra(r);
    return value;
  });
}

/** A lock's name as kept: trimmed, spaces folded, lower case, at most LIMITS.lockNameLength. */
export function lockName(raw: string | null | undefined, whole?: string): string | undefined {
  const name = (raw ?? '').trim().replace(/\s+/g, ' ').toLowerCase().slice(0, LIMITS.lockNameLength).trim();
  // Nothing after the status ("Locked") names no lock.
  if (!name || (whole !== undefined && name === whole.trim().toLowerCase())) return undefined;
  return name;
}

function lockField(r: Reader): string | undefined {
  return lockName(r.optionalString('lock', 200, { truncate: true }));
}

/** A group of jobs, or a lock: {"machine", "lock"}, or for an unnamed one {"machine", "project", "job"}. */
function lockGroupField(g: unknown, where: string): LockGroup {
  if (!isObject(g)) throw new Invalid(`${where} must be an object`);
  const gr = new Reader(g, where);
  const machine = gr.requiredString('machine', LIMITS.idLength);
  const lock = lockName(gr.optionalString('lock', 200, { truncate: true })) ?? null;
  const project = gr.optionalString('project', LIMITS.idLength)?.trim() || null;
  const job = gr.optionalString('job', LIMITS.loopStatusLength)?.trim() || null;
  if (!lock && !project) throw new Invalid(`${where} needs a lock, or the project (and kind of job) of an unnamed one`);
  return lock ? { machine, lock, project: null, job: null } : { machine, lock: null, project, job };
}

/** POST /api/v1/locks/label: the groups of jobs to name (one lock), the name ("" forgets theirs), and what it is. */
export function validateLockLabel(body: unknown): Result<LockLabelInput> {
  return run(body, 'a lock name', (r) => {
    const raw = r.get('groups');
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) throw new Invalid('groups must list 1 to 50 groups of jobs: {"machine", "lock"} or {"machine", "project", "job"}');
    const groups: LockGroup[] = raw.map((g, i) => lockGroupField(g, `groups[${i}]`));
    const name = (r.optionalString('name', LIMITS.lockNameLength) ?? '').trim().replace(/\s+/g, ' ');
    const about = r.optionalString('about', LIMITS.storyLength, { truncate: true })?.trim() || null;
    ignoreExtra(r);
    return { groups, name, about: name ? about : null };
  });
}

/** A loop status, cut to its category; a sentence is refused, or with `lenient` dropped with a warning. */
function statusField(r: Reader, field = 'status', lenient = false): string | undefined {
  const status = r.optionalString(field, LIMITS.loopStatusLength, { truncate: true })?.trim();
  if (!status) return undefined;
  const name = standardLoopStatus(status);
  if (!name && lenient) {
    r.warnings.push(
      `${field} "${status}" isn't one of the statuses, so the run started without one. Name one now with \`agentctl loop status\`: ${LOOP_STATUSES.join(', ')}. ` +
        'Put the details (what, which item, numbers) in the run\'s `Run:` line instead.',
    );
    return undefined;
  }
  if (!name) {
    throw new Invalid(
      `${field} "${status}" isn't one of the statuses. Use one of: ${LOOP_STATUSES.join(', ')}. ` +
        'Put the details (what, which item, numbers) in the run\'s `Run:` line instead.',
    );
  }
  if (name !== status) r.warnings.push(`${field} "${status}" was taken as "${name}": next time say ${name}, and put details in the run's \`Run:\` line`);
  return name;
}

/** A loop job's id: the loop's id, a dash, 8 hex characters. */
export const LOOP_JOB_ID = /^[0-9a-f]{32}-[0-9a-f]{8}$/;

export function validateLoopJob(body: unknown): Result<LoopJobInput> {
  return run(body, 'a loop job', (r) => {
    const state = r.requiredString('state', 16) as LoopJobState;
    if (!LOOP_JOB_STATES.includes(state)) throw new Invalid(`state must be one of ${LOOP_JOB_STATES.join(', ')}`);
    const value: LoopJobInput = { state };
    const job = r.optionalString('job', 64)?.trim();
    if (job) {
      if (!LOOP_JOB_ID.test(job)) throw new Invalid('job is the id you got when it was queued');
      value.job = job;
    } else {
      value.loop = loopId(r, 'loop');
      const name = statusField(r, 'name');
      if (!name) throw new Invalid('name is required to queue a job: what it does, as a short category ("Build", "Tests", "Tour")');
      value.name = name;
      const lock = lockField(r);
      if (lock) value.lock = lock;
      const task = r.optionalString('task', LIMITS.storyLength, { truncate: true })?.trim().replace(/\s+/g, ' ');
      if (task) value.task = task;
      if (state === 'done' || state === 'failed') throw new Invalid('queue a job as queued or running; say it ended with its id');
    }
    const reason = r.optionalString('reason', LOOP_JOB_REASON_LENGTH, { truncate: true })?.trim().replace(/\s+/g, ' ');
    if (reason) value.reason = reason;
    ignoreExtra(r);
    return value;
  });
}

// ---- Tasks ----

/** The fields of one task, sent alone (POST /tasks) or in an import (POST /tasks/import). */
function taskFields(r: Reader, value: TaskInput): TaskInput {
  const key = r.optionalString('key', TASK_LIMITS.keyLength)?.trim();
  if (key) {
    if (!TASK_KEY.test(key)) throw new Invalid(`${r.where('key')} must look like O-008 or KEY-123: letters, a dash, then a number`);
    value.key = normalizeTaskKey(key);
  }
  const title = r.optionalString('title', TASK_LIMITS.titleLength, { truncate: true })?.trim();
  if (title) value.title = title;
  const body = r.optionalString('body', TASK_LIMITS.bodyLength, { truncate: true });
  if (body !== undefined) value.body = body?.trim() || null;
  const status = r.get('status');
  if (status !== undefined && status !== null) {
    const parsed = typeof status === 'string' ? taskStatusOf(status) : null;
    if (!parsed) throw new Invalid(`${r.where('status')} must be one of ${TASK_STATUSES.join(', ')}`);
    value.status = parsed;
  }
  const type = r.get('type');
  if (type === null || type === '') value.type = null;
  else if (type !== undefined) {
    if (typeof type !== 'string' || !(WORK_TYPES as readonly string[]).includes(type)) throw new Invalid(`${r.where('type')} must be one of ${WORK_TYPES.join(', ')}`);
    value.type = type as WorkType;
  }
  const text = (field: 'group' | 'source' | 'note', max: number) => {
    const v = r.optionalString(field, max, { truncate: true });
    if (v !== undefined) value[field] = v?.trim() || null;
  };
  text('group', TASK_LIMITS.groupLength);
  text('source', TASK_LIMITS.sourceLength);
  text('note', TASK_LIMITS.noteLength);
  const loop = r.optionalString('loop', TASK_LIMITS.loopLength, { truncate: true });
  if (loop !== undefined) value.loop = loop?.trim() || null;
  const commit = r.optionalString('commit', 40);
  if (commit !== undefined) {
    const sha = commit?.trim() || null;
    if (sha && !COMMIT_SHA.test(sha)) throw new Invalid(`${r.where('commit')} must be a commit id: 7 to 40 hex digits`);
    value.commit = sha?.toLowerCase() ?? null;
  }
  const priority = r.get('priority');
  if (priority === null || priority === '') value.priority = null;
  else if (priority !== undefined) {
    const parsed = typeof priority === 'string' ? taskPriorityOf(priority) : null;
    if (!parsed) throw new Invalid(`${r.where('priority')} must be one of ${TASK_PRIORITIES.join(', ')}`);
    value.priority = parsed === 'normal' ? null : parsed;
  }
  const points = r.get('points');
  if (points === null || points === '') value.points = null;
  else if (points !== undefined) {
    const parsed = taskPointsOf(points);
    if (!parsed) throw new Invalid(`${r.where('points')} must be effort points: ${TASK_POINTS.join(', ')}`);
    value.points = parsed;
  }
  const level = r.get('level');
  if (level === null || level === '') value.level = null;
  else if (level !== undefined) {
    if (!(TASK_LEVELS as readonly unknown[]).includes(level)) throw new Invalid(`${r.where('level')} must be one of ${TASK_LEVELS.join(', ')}, or null for the suggested one`);
    value.level = level as TaskLevel;
  }
  const commitUrl = r.optionalString('commitUrl', TASK_LIMITS.commitUrlLength);
  if (commitUrl !== undefined) {
    const url = commitUrl?.trim() || null;
    if (url && !/^https?:\/\/\S+$/i.test(url)) throw new Invalid(`${r.where('commitUrl')} must be an http(s) link`);
    value.commitUrl = url;
  }
  for (const field of ['relate', 'unrelate', 'depend', 'undepend'] as const) {
    const raw = r.get(field);
    if (raw === undefined || raw === null) continue;
    const list = typeof raw === 'string' ? raw.split(/[\s,]+/).filter(Boolean) : raw;
    if (!Array.isArray(list) || list.length > TASK_LIMITS.related) throw new Invalid(`${r.where(field)} must be up to ${TASK_LIMITS.related} task keys`);
    const keys = list.map((k) => {
      const text = typeof k === 'number' ? numberedTaskKey(k) : typeof k === 'string' ? (/^#?\d{1,6}$/.test(k.trim()) ? numberedTaskKey(k.trim().replace('#', '')) : k.trim()) : '';
      if (!TASK_KEY.test(text)) throw new Invalid(`${r.where(field)} must hold task keys like T-12 or O-008 (not ${JSON.stringify(k)})`);
      return normalizeTaskKey(text);
    });
    if (keys.length) value[field] = [...new Set(keys)];
  }
  return value;
}

function taskProject(r: Reader, required: boolean): string | undefined {
  const project = required ? r.requiredString('project', LIMITS.idLength) : r.optionalString('project', LIMITS.idLength)?.trim();
  return project || undefined;
}

export function validateTask(body: unknown): Result<TaskInput> {
  return run(body, 'a task', (r) => {
    const value: TaskInput = {};
    const project = taskProject(r, false);
    if (project) value.project = project;
    const agentId = r.optionalString('agentId', LIMITS.idLength)?.trim();
    if (agentId) value.agentId = agentId;
    taskFields(r, value);
    if (r.optionalBool('create')) value.create = true;
    const test = r.optionalBool('test');
    if (test !== undefined) value.test = test;
    ignoreExtra(r);
    return value;
  });
}

export function validateTaskImport(body: unknown): Result<TaskImportInput> {
  return run(body, 'an import of tasks', (r) => {
    const project = taskProject(r, true)!;
    const list = r.array('tasks');
    if (list.length > TASK_LIMITS.importTasks) throw new Invalid(`tasks holds at most ${TASK_LIMITS.importTasks}; send the rest in another import`);
    const tasks = list.map((raw, i) => {
      if (!isObject(raw)) throw new Invalid(`tasks[${i}] must be a JSON object`);
      const item = new Reader(raw, `tasks[${i}]`);
      const value: TaskImportInput['tasks'][number] = taskFields(item, {});
      const createdAt = item.optionalTime('createdAt');
      if (createdAt) value.createdAt = createdAt;
      const doneAt = item.optionalTime('doneAt');
      if (doneAt) value.doneAt = doneAt;
      if (!value.key && !value.source) throw new Invalid(`tasks[${i}] needs a key or a source, so importing again changes it instead of adding another`);
      if (!value.title && !value.key) throw new Invalid(`tasks[${i}].title is required`);
      const extra = item.unknownKeys();
      if (extra.length) r.warnings.push(`Unknown field(s) ${extra.map((k) => `tasks[${i}].${k}`).join(', ')} were ignored`);
      r.warnings.push(...item.warnings);
      return value;
    });
    const value: TaskImportInput = { project, tasks };
    const agentId = r.optionalString('agentId', LIMITS.idLength)?.trim();
    if (agentId) value.agentId = agentId;
    const test = r.optionalBool('test');
    if (test !== undefined) value.test = test;
    ignoreExtra(r);
    return value;
  });
}

/** POST /api/v1/tasks/commits: commits that name tasks, as a PC read them from git. */
export function validateTaskCommits(body: unknown): Result<TaskCommitsInput> {
  return run(body, 'commits for tasks', (r) => {
    const project = taskProject(r, true)!;
    const list = r.array('commits');
    if (list.length > TASK_COMMIT_LIMITS.sent) throw new Invalid(`commits holds at most ${TASK_COMMIT_LIMITS.sent}; send the rest in another call`);
    const count = (item: Reader, key: string) => item.optionalInt(key, 0, 1e9) ?? 0;
    const commits = list.map((raw, i): TaskCommitInput => {
      if (!isObject(raw)) throw new Invalid(`commits[${i}] must be a JSON object`);
      const item = new Reader(raw, `commits[${i}]`);
      const sha = item.requiredString('sha', 64).toLowerCase();
      if (!COMMIT_SHA.test(sha) && !/^[0-9a-f]{64}$/.test(sha)) throw new Invalid(`${item.where('sha')} must be a commit id`);
      const at = item.optionalTime('at');
      if (!at) throw new Invalid(`${item.where('at')} is required`);
      const subject = item.optionalString('subject', TASK_COMMIT_LIMITS.subjectLength, { truncate: true }) ?? '';
      const url = item.optionalLink('url') ?? null;
      const keys = item
        .array('keys')
        .filter((k): k is string => typeof k === 'string' && TASK_KEY.test(k.trim()))
        .map(normalizeTaskKey)
        .slice(0, 10);
      const files = item
        .array('files')
        .slice(0, TASK_COMMIT_LIMITS.files)
        .flatMap((f): TaskCommitFile[] => {
          if (!isObject(f) || typeof f.path !== 'string' || !f.path.trim()) return [];
          const lines = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
          return [{ path: f.path.slice(0, TASK_COMMIT_LIMITS.pathLength), added: lines(f.added), removed: lines(f.removed) }];
        });
      const value: TaskCommitInput = {
        sha,
        at,
        subject,
        ...(url ? { url } : {}),
        keys,
        files,
        fileCount: Math.max(count(item, 'fileCount'), files.length),
        added: count(item, 'added'),
        removed: count(item, 'removed'),
        code: item.optionalBool('code') ?? true,
      };
      ignoreExtra(item);
      r.warnings.push(...item.warnings);
      return value;
    });
    ignoreExtra(r);
    return { project, commits };
  });
}

export function validateTaskPoints(body: unknown): Result<TaskPointsInput> {
  return run(body, 'effort points for tasks', (r) => {
    const project = taskProject(r, true)!;
    const raw = r.get('points');
    if (!isObject(raw)) throw new Invalid('points must be a JSON object: effort points by task key');
    const entries = Object.entries(raw);
    if (entries.length > TASK_LIMITS.importTasks) throw new Invalid(`points holds at most ${TASK_LIMITS.importTasks} tasks; send the rest in another call`);
    const points: Record<string, number> = {};
    for (const [key, v] of entries) {
      if (!TASK_KEY.test(key.trim())) {
        r.warnings.push(`points.${key} isn't a task key; it was ignored`);
        continue;
      }
      const parsed = taskPointsOf(v);
      if (!parsed) {
        r.warnings.push(`points.${key} must be one of ${TASK_POINTS.join(', ')}; it was ignored`);
        continue;
      }
      points[normalizeTaskKey(key)] = parsed;
    }
    const value: TaskPointsInput = { project, points };
    const levels = r.get('levels');
    if (isObject(levels)) {
      value.levels = {};
      for (const [key, v] of Object.entries(levels)) if (TASK_KEY.test(key.trim()) && (TASK_LEVELS as readonly unknown[]).includes(v)) value.levels[normalizeTaskKey(key)] = v as TaskLevel;
    }
    if (r.optionalBool('guessed')) value.guessed = true;
    const agentId = r.optionalString('agentId', LIMITS.idLength)?.trim();
    if (agentId) value.agentId = agentId;
    const test = r.optionalBool('test');
    if (test !== undefined) value.test = test;
    ignoreExtra(r);
    return value;
  });
}

export function validateTaskEstimateAsk(body: unknown): Result<TaskEstimateAskInput> {
  return run(body, 'an estimate of tasks', (r) => {
    const project = taskProject(r, true)!;
    ignoreExtra(r);
    return { project };
  });
}

export function validateTaskEstimateDone(body: unknown): Result<TaskEstimateDoneInput> {
  return run(body, 'how an estimate went', (r) => {
    const project = taskProject(r, true)!;
    const set = r.get('set');
    if (typeof set !== 'number' || !Number.isInteger(set) || set < 0) throw new Invalid(`${r.where('set')} must be how many tasks it gave points`);
    const value: TaskEstimateDoneInput = { project, set };
    const failed = r.optionalString('failed', 1000)?.trim();
    if (failed) value.failed = failed;
    ignoreExtra(r);
    return value;
  });
}

export function validateTaskComment(body: unknown): Result<TaskCommentInput> {
  return run(body, 'a comment on a task', (r) => {
    // A comment can be pictures alone.
    const media = (body as { media?: unknown } | null)?.media;
    const pictures = Array.isArray(media) && media.length > 0;
    const text = ((pictures ? r.optionalString('text', TASK_LIMITS.commentLength) : r.requiredString('text', TASK_LIMITS.commentLength)) ?? '').trim();
    if (!text && !pictures) throw new Invalid('text is required: the comment');
    const value: TaskCommentInput = { text };
    if (media !== undefined && media !== null) {
      if (!Array.isArray(media) || media.length > TASK_LIMITS.commentMedia || !media.every((m) => typeof m === 'string' && /^[0-9a-f-]{36}$/.test(m)))
        throw new Invalid(`media must be up to ${TASK_LIMITS.commentMedia} ids of the task's pictures`);
      if (media.length) value.media = [...new Set(media as string[])];
    }
    const id = r.optionalString('id', 32)?.trim();
    if (id) {
      if (!/^[0-9a-f]{32}$/.test(id)) throw new Invalid(`${r.where('id')} must be a task's id`);
      value.id = id;
    }
    const project = taskProject(r, false);
    if (project) value.project = project;
    const key = r.optionalString('key', TASK_LIMITS.keyLength)?.trim();
    if (key) {
      if (!TASK_KEY.test(key)) throw new Invalid(`${r.where('key')} must look like O-008 or KEY-123: letters, a dash, then a number`);
      value.key = normalizeTaskKey(key);
    }
    if (!value.id && !value.key) throw new Invalid('Give the task: id, or key (and project, unless the agent names it)');
    for (const field of ['to', 'agentId'] as const) {
      const v = r.optionalString(field, LIMITS.idLength)?.trim();
      if (v) value[field] = v;
    }
    ignoreExtra(r);
    return value;
  });
}

// ---- A project's comments and reviews (Tasks tab) ----

function taskReviewSuggestions(raw: unknown, warnings: string[]): TaskReviewSuggestion[] {
  return reviewList(raw, 'suggestions', LIMITS.loopReviewSuggestions, warnings).map((obj, i) => {
    const at = `answer.suggestions[${i}]`;
    const out: TaskReviewSuggestion = { text: reviewText(obj.text, `${at}.text`, warnings) };
    const why = optionalReviewText(obj.why, `${at}.why`, warnings);
    if (why) out.why = why;
    const saves = optionalReviewText(obj.saves, `${at}.saves`, warnings);
    if (saves) out.saves = saves.slice(0, 200);
    const effort = oneOfOr(obj.effort, LOOP_REVIEW_EFFORTS);
    if (effort) out.effort = effort;
    const kind = oneOfOr(obj.kind, TASK_REVIEW_KINDS);
    if (kind) out.kind = kind;
    if (Array.isArray(obj.tasks)) {
      const keys = obj.tasks.filter((k): k is string => typeof k === 'string' && k.trim().length > 0 && k.length <= TASK_LIMITS.keyLength).map((k) => k.trim());
      if (keys.length) out.tasks = [...new Set(keys)].slice(0, 20);
    }
    const refs = reviewRefs(obj.refs, at, warnings);
    if (refs) out.refs = refs;
    const undoes = typeof obj.undoes === 'string' ? obj.undoes.trim().slice(0, 20) : '';
    if (undoes) out.undoes = undoes;
    return out;
  });
}

function taskReviewAnswer(raw: Record<string, unknown>, warnings: string[]): TaskReviewAnswer {
  return {
    summary: reviewText(raw.summary, 'answer.summary', warnings),
    working: reviewItems(raw.working, 'working', warnings),
    notWorking: reviewItems(raw.notWorking, 'notWorking', warnings),
    issues: reviewItems(raw.issues, 'issues', warnings, true),
    suggestions: taskReviewSuggestions(raw.suggestions, warnings),
    answers: reviewList(raw.answers, 'answers', 30, warnings).map((a, i) => {
      const at = `answer.answers[${i}]`;
      const out: TaskReviewAnswer['answers'][number] = { question: reviewText(a.question, `${at}.question`, warnings), answer: reviewText(a.answer, `${at}.answer`, warnings) };
      const refs = reviewRefs(a.refs, at, warnings);
      if (refs) out.refs = refs;
      return out;
    }),
  };
}

export function validateTaskReviewAsk(body: unknown): Result<TaskReviewAskInput> {
  return run(body, 'a review of a project\'s tasks', (r) => {
    const known = TASK_REVIEW_QUESTIONS.map((q) => q.id) as string[];
    const questions = r.get('questions') === undefined ? [] : r.array('questions');
    for (const q of questions) {
      if (typeof q !== 'string' || !known.includes(q)) throw new Invalid(`questions must be from: ${known.join(', ')}`);
    }
    const value: TaskReviewAskInput = { project: taskProject(r, true)!, questions: [...new Set(questions as TaskReviewQuestionId[])] };
    const extra = r.optionalString('extra', TASK_REVIEW_LIMITS.commentLength)?.trim();
    if (extra) value.extra = extra;
    return value;
  });
}

/** With a machine key: the reviewer began on a project's review, answers it, or gave up. */
export function validateTaskReviewAnswer(body: unknown): Result<TaskReviewAnswerInput> {
  return run(body, 'the answer to a review of a project\'s tasks', (r) => {
    const value: TaskReviewAnswerInput = { project: taskProject(r, true)!, review: r.requiredString('review', 64) };
    const answer = r.optionalObject('answer');
    if (answer) value.answer = taskReviewAnswer(answer, r.warnings);
    const failed = r.optionalString('failed', 2000, { truncate: true })?.trim();
    if (failed) value.failed = failed;
    Object.assign(value, reviewRunExtras(r));
    ignoreExtra(r);
    return value;
  });
}

export function validateTaskReviewLaunch(body: unknown): Result<TaskReviewLaunchInput> {
  return run(body, 'the start of a review of a project\'s tasks', (r) => {
    const value: TaskReviewLaunchInput = {
      project: taskProject(r, true)!,
      review: r.requiredString('review', 64),
      machine: r.requiredString('machine', LIMITS.idLength),
      status: r.oneOf('status', ['started', 'failed'] as const, true)!,
    };
    const reason = r.optionalString('reason', 500, { truncate: true })?.trim();
    if (reason) value.reason = reason;
    return value;
  });
}

export function validateTaskReviewSuggestion(body: unknown): Result<TaskReviewSuggestionInput> {
  return run(body, 'a review suggestion', (r) => ({
    project: taskProject(r, true)!,
    review: r.requiredString('review', 64),
    index: r.optionalInt('index', 0, LIMITS.loopReviewSuggestions - 1) ?? 0,
    action: r.oneOf('action', ['do', 'skip', 'reset'] as const, true)!,
  }));
}

// ---- A project's lock reviews (Locks tab) ----

function lockReviewSuggestions(raw: unknown, warnings: string[]): LockReviewSuggestion[] {
  return reviewList(raw, 'suggestions', LIMITS.loopReviewSuggestions, warnings).map((obj, i) => {
    const at = `answer.suggestions[${i}]`;
    const out: LockReviewSuggestion = { text: reviewText(obj.text, `${at}.text`, warnings) };
    const why = optionalReviewText(obj.why, `${at}.why`, warnings);
    if (why) out.why = why;
    const saves = optionalReviewText(obj.saves, `${at}.saves`, warnings);
    if (saves) out.saves = saves.slice(0, 200);
    const effort = oneOfOr(obj.effort, LOOP_REVIEW_EFFORTS);
    if (effort) out.effort = effort;
    const kind = oneOfOr(obj.kind, LOCK_REVIEW_KINDS);
    if (kind) out.kind = kind;
    if (Array.isArray(obj.loops)) {
      const loops = obj.loops.filter((n): n is string => typeof n === 'string' && n.trim().length > 0 && n.length <= LIMITS.loopNameLength).map((n) => n.trim());
      if (loops.length) out.loops = [...new Set(loops)].slice(0, 10);
    }
    if (Array.isArray(obj.groups)) {
      const groups = obj.groups.filter((g): g is string => typeof g === 'string' && /^G\d{1,3}$/.test(g.trim())).map((g) => g.trim());
      if (groups.length) out.groups = [...new Set(groups)].slice(0, 20);
    }
    const name = typeof obj.name === 'string' ? obj.name.trim().replace(/\s+/g, ' ').slice(0, LIMITS.lockNameLength) : '';
    if (name) out.name = name;
    const about = typeof obj.about === 'string' ? obj.about.trim().slice(0, LIMITS.storyLength) : '';
    if (about) out.about = about;
    const refs = reviewRefs(obj.refs, at, warnings);
    if (refs) out.refs = refs;
    const undoes = typeof obj.undoes === 'string' ? obj.undoes.trim().slice(0, 20) : '';
    if (undoes) out.undoes = undoes;
    return out;
  });
}

function lockReviewAnswer(raw: Record<string, unknown>, warnings: string[]): LockReviewAnswer {
  return {
    summary: reviewText(raw.summary, 'answer.summary', warnings),
    working: reviewItems(raw.working, 'working', warnings),
    notWorking: reviewItems(raw.notWorking, 'notWorking', warnings),
    issues: reviewItems(raw.issues, 'issues', warnings, true),
    suggestions: lockReviewSuggestions(raw.suggestions, warnings),
    answers: reviewList(raw.answers, 'answers', 30, warnings).map((a, i) => {
      const at = `answer.answers[${i}]`;
      const out: LockReviewAnswer['answers'][number] = { question: reviewText(a.question, `${at}.question`, warnings), answer: reviewText(a.answer, `${at}.answer`, warnings) };
      const refs = reviewRefs(a.refs, at, warnings);
      if (refs) out.refs = refs;
      return out;
    }),
  };
}

export function validateLockReviewAsk(body: unknown): Result<LockReviewAskInput> {
  return run(body, 'a review of a lock', (r) => {
    const known = LOCK_REVIEW_QUESTIONS.map((q) => q.id) as string[];
    const questions = r.get('questions') === undefined ? [] : r.array('questions');
    for (const q of questions) {
      if (typeof q !== 'string' || !known.includes(q)) throw new Invalid(`questions must be from: ${known.join(', ')}`);
    }
    if (r.get('lock') === undefined) throw new Invalid('lock is required: the lock to review, {"machine", "lock"} or {"machine", "project", "job"}');
    const value: LockReviewAskInput = { project: taskProject(r, true)!, lock: lockGroupField(r.get('lock'), 'lock'), questions: [...new Set(questions as LockReviewQuestionId[])] };
    const extra = r.optionalString('extra', LOCK_REVIEW_LIMITS.extraLength)?.trim();
    if (extra) value.extra = extra;
    const days = r.optionalNumber('days', 0, 366);
    if (days !== undefined) {
      if (lockPeriodDays(days) === null) throw new Invalid('days must be from 5 minutes (0.0035) to 365');
      value.days = days;
    }
    ignoreExtra(r);
    return value;
  });
}

/** With a machine key: the reviewer answers a project's lock review, or gave up. */
export function validateLockReviewAnswer(body: unknown): Result<LockReviewAnswerInput> {
  return run(body, "the answer to a review of a project's locks", (r) => {
    const value: LockReviewAnswerInput = { project: taskProject(r, true)!, review: r.requiredString('review', 64) };
    const answer = r.optionalObject('answer');
    if (answer) value.answer = lockReviewAnswer(answer, r.warnings);
    const failed = r.optionalString('failed', 2000, { truncate: true })?.trim();
    if (failed) value.failed = failed;
    Object.assign(value, reviewRunExtras(r));
    ignoreExtra(r);
    return value;
  });
}

export function validateLockReviewLaunch(body: unknown): Result<LockReviewLaunchInput> {
  return run(body, "the start of a review of a project's locks", (r) => {
    const value: LockReviewLaunchInput = {
      project: taskProject(r, true)!,
      review: r.requiredString('review', 64),
      machine: r.requiredString('machine', LIMITS.idLength),
      status: r.oneOf('status', ['started', 'failed'] as const, true)!,
    };
    const reason = r.optionalString('reason', 500, { truncate: true })?.trim();
    if (reason) value.reason = reason;
    return value;
  });
}

export function validateLockReviewSuggestion(body: unknown): Result<LockReviewSuggestionInput> {
  return run(body, 'a lock review suggestion', (r) => ({
    project: taskProject(r, true)!,
    review: r.requiredString('review', 64),
    index: r.optionalInt('index', 0, LIMITS.loopReviewSuggestions - 1) ?? 0,
    action: r.oneOf('action', ['do', 'name', 'skip', 'reset'] as const, true)!,
  }));
}

function testReviewAnswer(raw: Record<string, unknown>, warnings: string[]): TestReviewAnswer {
  return {
    summary: reviewText(raw.summary, 'answer.summary', warnings),
    working: reviewItems(raw.working, 'working', warnings),
    notWorking: reviewItems(raw.notWorking, 'notWorking', warnings),
    issues: reviewItems(raw.issues, 'issues', warnings, true),
    suggestions: reviewList(raw.suggestions, 'suggestions', LIMITS.loopReviewSuggestions, warnings).map((obj, i) => {
      const at = `answer.suggestions[${i}]`;
      const out: TestReviewSuggestion = { text: reviewText(obj.text, `${at}.text`, warnings) };
      const why = optionalReviewText(obj.why, `${at}.why`, warnings);
      if (why) out.why = why;
      const saves = optionalReviewText(obj.saves, `${at}.saves`, warnings);
      if (saves) out.saves = saves.slice(0, 200);
      const effort = oneOfOr(obj.effort, LOOP_REVIEW_EFFORTS);
      if (effort) out.effort = effort;
      const kind = oneOfOr(obj.kind, TEST_REVIEW_KINDS);
      if (kind) out.kind = kind;
      if (Array.isArray(obj.loops)) {
        const loops = obj.loops.filter((n): n is string => typeof n === 'string' && n.trim().length > 0 && n.length <= LIMITS.loopNameLength).map((n) => n.trim());
        if (loops.length) out.loops = [...new Set(loops)].slice(0, 10);
      }
      const refs = reviewRefs(obj.refs, at, warnings);
      if (refs) out.refs = refs;
      const undoes = typeof obj.undoes === 'string' ? obj.undoes.trim().slice(0, 20) : '';
      if (undoes) out.undoes = undoes;
      return out;
    }),
    answers: reviewList(raw.answers, 'answers', 30, warnings).map((a, i) => {
      const at = `answer.answers[${i}]`;
      const out: TestReviewAnswer['answers'][number] = { question: reviewText(a.question, `${at}.question`, warnings), answer: reviewText(a.answer, `${at}.answer`, warnings) };
      const refs = reviewRefs(a.refs, at, warnings);
      if (refs) out.refs = refs;
      return out;
    }),
  };
}

export function validateTestReviewAsk(body: unknown): Result<TestReviewAskInput> {
  return run(body, "a review of a project's tests", (r) => {
    const known = TEST_REVIEW_QUESTIONS.map((q) => q.id) as string[];
    const questions = r.get('questions') === undefined ? [] : r.array('questions');
    for (const q of questions) {
      if (typeof q !== 'string' || !known.includes(q)) throw new Invalid(`questions must be from: ${known.join(', ')}`);
    }
    const value: TestReviewAskInput = { project: taskProject(r, true)!, questions: [...new Set(questions as TestReviewQuestionId[])] };
    const extra = r.optionalString('extra', TEST_REVIEW_LIMITS.extraLength)?.trim();
    if (extra) value.extra = extra;
    const days = r.optionalInt('days', 1, 90);
    if (days !== undefined) value.days = days;
    ignoreExtra(r);
    return value;
  });
}

/** With a machine key: the reviewer answers a project's test review, or gave up. */
export function validateTestReviewAnswer(body: unknown): Result<TestReviewAnswerInput> {
  return run(body, "the answer to a review of a project's tests", (r) => {
    const value: TestReviewAnswerInput = { project: taskProject(r, true)!, review: r.requiredString('review', 64) };
    const answer = r.optionalObject('answer');
    if (answer) value.answer = testReviewAnswer(answer, r.warnings);
    const failed = r.optionalString('failed', 2000, { truncate: true })?.trim();
    if (failed) value.failed = failed;
    Object.assign(value, reviewRunExtras(r));
    ignoreExtra(r);
    return value;
  });
}

export function validateTestReviewLaunch(body: unknown): Result<TestReviewLaunchInput> {
  return run(body, "the start of a review of a project's tests", (r) => {
    const value: TestReviewLaunchInput = {
      project: taskProject(r, true)!,
      review: r.requiredString('review', 64),
      machine: r.requiredString('machine', LIMITS.idLength),
      status: r.oneOf('status', ['started', 'failed'] as const, true)!,
    };
    const reason = r.optionalString('reason', 500, { truncate: true })?.trim();
    if (reason) value.reason = reason;
    return value;
  });
}

export function validateTestReviewSuggestion(body: unknown): Result<TestReviewSuggestionInput> {
  return run(body, 'a test review suggestion', (r) => ({
    project: taskProject(r, true)!,
    review: r.requiredString('review', 64),
    index: r.optionalInt('index', 0, LIMITS.loopReviewSuggestions - 1) ?? 0,
    action: r.oneOf('action', ['do', 'skip', 'reset'] as const, true)!,
  }));
}

function tokenReviewAnswer(raw: Record<string, unknown>, warnings: string[]): TokenReviewAnswer {
  return {
    summary: reviewText(raw.summary, 'answer.summary', warnings),
    working: reviewItems(raw.working, 'working', warnings),
    notWorking: reviewItems(raw.notWorking, 'notWorking', warnings),
    issues: reviewItems(raw.issues, 'issues', warnings, true),
    suggestions: reviewList(raw.suggestions, 'suggestions', LIMITS.loopReviewSuggestions, warnings).map((obj, i) => {
      const at = `answer.suggestions[${i}]`;
      const out: TokenReviewSuggestion = { text: reviewText(obj.text, `${at}.text`, warnings) };
      const why = optionalReviewText(obj.why, `${at}.why`, warnings);
      if (why) out.why = why;
      const saves = optionalReviewText(obj.saves, `${at}.saves`, warnings);
      if (saves) out.saves = saves.slice(0, 200);
      const effort = oneOfOr(obj.effort, LOOP_REVIEW_EFFORTS);
      if (effort) out.effort = effort;
      const kind = oneOfOr(obj.kind, TOKEN_REVIEW_KINDS);
      if (kind) out.kind = kind;
      if (Array.isArray(obj.loops)) {
        const loops = obj.loops.filter((n): n is string => typeof n === 'string' && n.trim().length > 0 && n.length <= LIMITS.loopNameLength).map((n) => n.trim());
        if (loops.length) out.loops = [...new Set(loops)].slice(0, 10);
      }
      const refs = reviewRefs(obj.refs, at, warnings);
      if (refs) out.refs = refs;
      const undoes = typeof obj.undoes === 'string' ? obj.undoes.trim().slice(0, 20) : '';
      if (undoes) out.undoes = undoes;
      return out;
    }),
    answers: reviewList(raw.answers, 'answers', 30, warnings).map((a, i) => {
      const at = `answer.answers[${i}]`;
      const out: TokenReviewAnswer['answers'][number] = { question: reviewText(a.question, `${at}.question`, warnings), answer: reviewText(a.answer, `${at}.answer`, warnings) };
      const refs = reviewRefs(a.refs, at, warnings);
      if (refs) out.refs = refs;
      return out;
    }),
  };
}

export function validateTokenReviewAsk(body: unknown): Result<TokenReviewAskInput> {
  return run(body, "a review of a project's token usage", (r) => {
    const known = TOKEN_REVIEW_QUESTIONS.map((q) => q.id) as string[];
    const questions = r.get('questions') === undefined ? [] : r.array('questions');
    for (const q of questions) {
      if (typeof q !== 'string' || !known.includes(q)) throw new Invalid(`questions must be from: ${known.join(', ')}`);
    }
    const value: TokenReviewAskInput = { project: taskProject(r, true)!, questions: [...new Set(questions as TokenReviewQuestionId[])] };
    const extra = r.optionalString('extra', TOKEN_REVIEW_LIMITS.extraLength)?.trim();
    if (extra) value.extra = extra;
    const days = r.optionalInt('days', 1, 90);
    if (days !== undefined) value.days = days;
    ignoreExtra(r);
    return value;
  });
}

/** With a machine key: the reviewer answers a project's token review, or gave up. */
export function validateTokenReviewAnswer(body: unknown): Result<TokenReviewAnswerInput> {
  return run(body, "the answer to a review of a project's token usage", (r) => {
    const value: TokenReviewAnswerInput = { project: taskProject(r, true)!, review: r.requiredString('review', 64) };
    const answer = r.optionalObject('answer');
    if (answer) value.answer = tokenReviewAnswer(answer, r.warnings);
    const failed = r.optionalString('failed', 2000, { truncate: true })?.trim();
    if (failed) value.failed = failed;
    Object.assign(value, reviewRunExtras(r));
    ignoreExtra(r);
    return value;
  });
}

export function validateTokenReviewLaunch(body: unknown): Result<TokenReviewLaunchInput> {
  return run(body, "the start of a review of a project's token usage", (r) => {
    const value: TokenReviewLaunchInput = {
      project: taskProject(r, true)!,
      review: r.requiredString('review', 64),
      machine: r.requiredString('machine', LIMITS.idLength),
      status: r.oneOf('status', ['started', 'failed'] as const, true)!,
    };
    const reason = r.optionalString('reason', 500, { truncate: true })?.trim();
    if (reason) value.reason = reason;
    return value;
  });
}

export function validateTokenReviewSuggestion(body: unknown): Result<TokenReviewSuggestionInput> {
  return run(body, 'a token review suggestion', (r) => ({
    project: taskProject(r, true)!,
    review: r.requiredString('review', 64),
    index: r.optionalInt('index', 0, LIMITS.loopReviewSuggestions - 1) ?? 0,
    action: r.oneOf('action', ['do', 'skip', 'reset'] as const, true)!,
  }));
}

export function validateTaskProjectComment(body: unknown): Result<TaskProjectCommentInput> {
  return run(body, 'a comment on a project', (r) => {
    const text = r.requiredString('text', TASK_REVIEW_LIMITS.commentLength).trim();
    if (!text) throw new Invalid('text is required: the comment');
    return { project: taskProject(r, true)!, text };
  });
}

export function validateTaskProjectReply(body: unknown): Result<TaskProjectReplyInput> {
  return run(body, 'an answer to a comment on a project', (r) => {
    const comment = r.requiredString('comment', 16).trim().toLowerCase();
    if (!/^[0-9a-f]{8}$/.test(comment)) throw new Invalid(`${r.where('comment')} must be the comment's id: 8 letters and digits, as its message gives it`);
    const text = r.requiredString('text', TASK_REVIEW_LIMITS.commentLength).trim();
    if (!text) throw new Invalid('text is required: the answer');
    const value: TaskProjectReplyInput = { comment, text };
    const project = taskProject(r, false);
    if (project) value.project = project;
    const agentId = r.optionalString('agentId', LIMITS.idLength)?.trim();
    if (agentId) value.agentId = agentId;
    ignoreExtra(r);
    return value;
  });
}

/** What a report's tokens were, per model. It never fails a report: what isn't one is dropped. */
function readBreakdown(raw: unknown): TokenBreakdown[] {
  if (!Array.isArray(raw)) return [];
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(1_000_000_000_000, Math.round(v)) : 0);
  const out: TokenBreakdown[] = [];
  for (const b of raw.slice(0, LIMITS.usageModels)) {
    if (!isObject(b) || typeof b.model !== 'string' || !b.model || b.model.length > LIMITS.nameLength) continue;
    const bands = emptyBands();
    if (Array.isArray(b.bands)) {
      b.bands.slice(0, CONTEXT_LABELS.length).forEach((x: unknown, i: number) => {
        if (isObject(x)) bands[i] = { requests: n(x.requests), tokens: n(x.tokens), cacheReads: n(x.cacheReads) };
      });
    }
    const sources = (Array.isArray(b.sources) ? b.sources : []).slice(0, TOKEN_BREAKDOWN_LIMITS.sources).flatMap((s: unknown) =>
      isObject(s) && typeof s.source === 'string' && TOKEN_SOURCE.test(s.source)
        ? [{ source: s.source, calls: n(s.calls), written: n(s.written), added: n(s.added), reread: n(s.reread), largest: n(s.largest) }]
        : [],
    );
    if (sources.length) out.push({ model: b.model, effort: typeof b.effort === 'string' && /^[a-z]{2,10}$/.test(b.effort) ? b.effort : null, requests: n(b.requests), bands, sources });
  }
  return out;
}

/** A report's steps, tool calls and tool errors; anything else is dropped. */
function readWork(raw: unknown): import('./connectors').RequestWork | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(100_000, Math.round(v)) : 0);
  const work = { steps: n(r.steps), toolCalls: n(r.toolCalls), toolErrors: n(r.toolErrors) };
  return work.steps || work.toolCalls ? work : null;
}

const isTokens = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 10_000_000;

function readCompactions(raw: unknown): NonNullable<ReportInput['compactions']> {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-20).flatMap((c: { at?: unknown; from?: unknown; to?: unknown } | null) =>
    c && typeof c.at === 'string' && !Number.isNaN(Date.parse(c.at)) && isTokens(c.from) ? [{ at: new Date(c.at).toISOString(), from: c.from, to: isTokens(c.to) ? c.to : null }] : [],
  );
}

// The Tests tab (shared/src/testRuns.ts): the test runs agents make. Most come with the reports
// agentctl sends (ingest.ts); POST /api/v1/tests takes one a script ran (`agentctl tests add`).

import { createHash } from 'node:crypto';
import {
  jobForRun,
  LOOP_JOB_MAX_SECONDS,
  maskSecrets,
  mergeLockJobs,
  readTestRuns,
  TEST_CASE_LIMITS,
  TEST_LOG_BYTES,
  TEST_RUN_RETENTION_DAYS,
  testCaseId,
  type TestCase,
  type TestCaseResponse,
  type TestCasesResponse,
  type TestDescribeResponse,
  type TestLogResponse,
  type TestRun,
  type TestRunsResponse,
  withHeldLock,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, query, readJson, type Ctx, type Handler, type Req } from '../http';
import { chatCloud, cloudKey } from './chat';

const MAX_RUNS = 2000;
const MAX_BODY = 64 * 1024;

/** GET /api/v1/tests?days=14: the runs of the last days, newest first. */
export const listTestRuns: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const raw = Number(query(req).get('days') ?? 14);
  const days = Number.isFinite(raw) ? Math.min(TEST_RUN_RETENTION_DAYS, Math.max(1, Math.round(raw))) : 14;
  const now = ctx.now();
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const res: TestRunsResponse = { now: now.toISOString(), runs: await ctx.store.listTestRuns(since, MAX_RUNS) };
  return ok(res);
};

function text(b: Record<string, unknown>, name: string, max: number): string | null {
  const v = b[name];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new HttpError(400, `${name} must be text`);
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

/**
 * Each run with the lock it held: the queue job it ran in (see jobForRun), and the job's time
 * where the run gave none. Runs stay as they are if the jobs can't be read.
 */
export async function withHeldLocks(ctx: Ctx, runs: TestRun[]): Promise<TestRun[]> {
  if (!runs.length) return runs;
  try {
    const earliest = Math.min(...runs.map((r) => Date.parse(r.at)));
    const since = new Date(earliest - (LOOP_JOB_MAX_SECONDS + 3600) * 1000).toISOString();
    const [loops, history] = await Promise.all([ctx.store.listLoops(500), ctx.store.listLockJobs(since)]);
    const jobs = mergeLockJobs(loops, history);
    return runs.map((run) => withHeldLock(run, jobForRun(jobs, run)));
  } catch {
    return runs;
  }
}

/**
 * POST /api/v1/tests {machine, project?, branch?, story?, agentId?, agentName?, tests: [run]}: test
 * runs a script or a tool outside Claude Code made. A run sent again with the same id replaces it.
 */
export const addTestRuns: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const body = readJson(req, MAX_BODY);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'Send a JSON object');
  const b = body as Record<string, unknown>;
  const warnings: string[] = [];
  const now = ctx.now().toISOString();
  const runs = readTestRuns(b.tests, warnings, now);
  if (!runs.length) throw new HttpError(400, warnings[0] ?? 'tests must hold at least one run');
  const machine = text(b, 'machine', 120) ?? key.name;
  const agentId = text(b, 'agentId', 200) ?? `script/${machine}`;
  const stored: TestRun[] = runs.map((run) => ({
    ...run,
    command: maskSecrets(run.command),
    excerpt: run.excerpt === null ? null : maskSecrets(run.excerpt),
    agentId,
    agentName: text(b, 'agentName', 120) ?? 'script',
    sessionId: agentId,
    machine,
    project: text(b, 'project', 200),
    branch: text(b, 'branch', 200),
    story: text(b, 'story', 300),
    loop: text(b, 'loop', 200),
    receivedAt: now,
  }));
  await ctx.store.putTestRuns(await withHeldLocks(ctx, stored));
  return ok({ ok: true, stored: stored.length, warnings });
};

// ---- Logs ----

function obj(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'Send a JSON object');
  return body as Record<string, unknown>;
}

/** POST /api/v1/tests/log {id, log}: a run's output (its end, when long). */
export const addTestLog: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const b = obj(readJson(req, TEST_LOG_BYTES * 3));
  const id = text(b, 'id', 120);
  if (!id) throw new HttpError(400, "id is required: the run's id");
  if (typeof b.log !== 'string') throw new HttpError(400, "log must be the run's output");
  const log = b.log.length > TEST_LOG_BYTES ? `…${b.log.slice(b.log.length - TEST_LOG_BYTES + 1)}` : b.log;
  await ctx.store.putTestLog(id, maskSecrets(log));
  return ok({ ok: true });
};

/** GET /api/v1/tests/log?id=: a run's output. */
export const testLog: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const id = query(req).get('id') ?? '';
  const log = id ? await ctx.store.getTestLog(id) : null;
  if (log === null) throw new HttpError(404, 'No output was kept for this run');
  return ok({ id, log } satisfies TestLogResponse);
};

// ---- The catalog ----

const hash = (source: string) => createHash('sha256').update(source).digest('hex').slice(0, 16);
const cleanFile = (v: unknown) => (typeof v === 'string' ? v.replace(/\\/g, '/').replace(/^\.\//, '').trim().slice(0, TEST_CASE_LIMITS.fileLength) : '');

/**
 * POST /api/v1/tests/catalog {project, files: [{file, language, tests: [{name, line, source}]}], allFiles?}:
 * a scan's test files, each replacing what the catalog had for it. Descriptions stay with their
 * tests; one whose source changed since is marked stale. With allFiles, files not in it are dropped.
 */
export const addTestCatalog: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const b = obj(readJson(req, 2 * 1024 * 1024));
  const project = text(b, 'project', 200);
  if (!project) throw new HttpError(400, 'project is required');
  if (!Array.isArray(b.files)) throw new HttpError(400, 'files must be a list of test files');
  if (b.files.length > TEST_CASE_LIMITS.filesPerCall) throw new HttpError(400, `Send at most ${TEST_CASE_LIMITS.filesPerCall} files a call`);
  const now = ctx.now().toISOString();
  const existing = await ctx.store.listTestCases(project);
  const byId = new Map(existing.map((c) => [c.id, c]));
  const put: TestCase[] = [];
  const keep = new Set<string>();
  const sent = new Set<string>();
  for (const raw of b.files) {
    const f = obj(raw);
    const file = cleanFile(f.file);
    if (!file || !Array.isArray(f.tests)) continue;
    sent.add(file);
    const language = typeof f.language === 'string' ? f.language.slice(0, 20) : '';
    for (const t of f.tests.slice(0, TEST_CASE_LIMITS.testsPerFile)) {
      const tc = obj(t);
      const name = typeof tc.name === 'string' ? tc.name.trim().slice(0, TEST_CASE_LIMITS.nameLength) : '';
      if (!name) continue;
      const source = maskSecrets(typeof tc.source === 'string' ? tc.source.slice(0, TEST_CASE_LIMITS.sourceLength) : '');
      const line = typeof tc.line === 'number' && Number.isInteger(tc.line) && tc.line > 0 ? tc.line : 1;
      const id = testCaseId(project, file, name);
      if (keep.has(id)) continue;
      keep.add(id);
      const before = byId.get(id);
      const sourceHash = hash(source);
      if (before && before.sourceHash === sourceHash && before.line === line && before.language === language) continue;
      put.push({
        id,
        project,
        file,
        language,
        name,
        line,
        source,
        description: before?.description ?? null,
        describedBy: before?.describedBy ?? null,
        describedAt: before?.describedAt ?? null,
        descriptionStale: Boolean(before?.description) && Boolean(before?.descriptionStale || before?.sourceHash !== sourceHash),
        sourceHash,
        updatedAt: now,
      });
    }
  }
  const all = Array.isArray(b.allFiles) ? new Set(b.allFiles.map(cleanFile).filter(Boolean)) : null;
  const gone = existing.filter((c) => (sent.has(c.file) && !keep.has(c.id)) || (all !== null && !all.has(c.file) && !sent.has(c.file))).map((c) => c.id);
  if (put.length) await ctx.store.putTestCases(put);
  if (gone.length) await ctx.store.deleteTestCases(gone);
  return ok({ ok: true, changed: put.length, removed: gone.length });
};

/** GET /api/v1/tests/cases?project=: the catalog, without sources. */
export const listTestCases: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const project = query(req).get('project')?.trim() || null;
  const cases = (await ctx.store.listTestCases(project)).sort((a, b) => a.project.localeCompare(b.project) || a.file.localeCompare(b.file) || a.line - b.line);
  return ok({ now: ctx.now().toISOString(), cases, canDescribe: Boolean(await cloudKey(ctx)) } satisfies TestCasesResponse);
};

/** GET /api/v1/tests/case?id=: one test, with its source. */
export const testCase: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const found = await ctx.store.getTestCase(query(req).get('id') ?? '');
  if (!found) throw new HttpError(404, 'No such test in the catalog');
  return ok({ case: found } satisfies TestCaseResponse);
};

async function writer(req: Req, ctx: Ctx): Promise<string> {
  if (req.headers.get('x-agent-manager-key')) return (await requireKey(req, ctx)).name;
  return requireOwnerWrite(req, ctx).login;
}

/** POST /api/v1/tests/descriptions {descriptions: [{id, description}], by?}: descriptions an agent (or you) wrote. */
export const setTestDescriptions: Handler = async (req, ctx) => {
  const who = await writer(req, ctx);
  const b = obj(readJson(req, 256 * 1024));
  if (!Array.isArray(b.descriptions)) throw new HttpError(400, 'descriptions must be a list of {id, description}');
  const by = text(b, 'by', 120) ?? who;
  const now = ctx.now().toISOString();
  const put: TestCase[] = [];
  for (const raw of b.descriptions.slice(0, 500)) {
    const d = obj(raw);
    const found = typeof d.id === 'string' ? await ctx.store.getTestCase(d.id) : null;
    if (!found) continue;
    const description = typeof d.description === 'string' ? d.description.trim().slice(0, TEST_CASE_LIMITS.descriptionLength) : '';
    put.push({ ...found, description: description || null, describedBy: description ? by : null, describedAt: description ? now : null, descriptionStale: false });
  }
  if (put.length) await ctx.store.putTestCases(put);
  return ok({ ok: true, described: put.length });
};

/** The prompt that asks Claude to describe tests: each one, in a sentence or two. */
export function describePrompt(cases: TestCase[]): string {
  const parts = cases.map((c) => `### ${c.id}\nFile: ${c.file} (line ${c.line})\nTest: ${c.name}\n\`\`\`\n${c.source ?? ''}\n\`\`\``);
  return [
    'Below are automated tests from a software project. For each one, write a short description for someone',
    "skimming the project's test list: what behavior it checks, in one or two plain sentences (at most 40 words).",
    'Say what is checked, not how the code is written. No markdown.',
    'Answer with only a JSON object mapping each test id (the text after ###) to its description.',
    '',
    ...parts,
  ].join('\n');
}

/** Reads Claude's answer: a JSON object of id to description, possibly in a code fence. */
export function readDescriptions(answer: string): Record<string, string> {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return {};
  try {
    const parsed: unknown = JSON.parse(answer.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].trim() !== ''));
  } catch {
    return {};
  }
}

/** POST /api/v1/tests/describe {ids, force?}: Claude describes these tests (those without a current description), on the Chat tab's key. */
export const describeTests: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const b = obj(readJson(req, 64 * 1024));
  if (!Array.isArray(b.ids)) throw new HttpError(400, 'ids must be a list of test ids');
  const key = await cloudKey(ctx);
  if (!key) throw new HttpError(409, 'Set a Claude API key on the Chat tab to have tests described here');
  const force = b.force === true;
  const cases: TestCase[] = [];
  for (const id of b.ids.slice(0, TEST_CASE_LIMITS.describeBatch)) {
    const found = typeof id === 'string' ? await ctx.store.getTestCase(id) : null;
    if (found && (force || !found.description || found.descriptionStale)) cases.push(found);
  }
  if (!cases.length) return ok({ described: [], failed: null } satisfies TestDescribeResponse);
  const reply = await chatCloud.ask(key.key, describePrompt(cases));
  if (!reply.text) return ok({ described: [], failed: reply.failed } satisfies TestDescribeResponse);
  const found = readDescriptions(reply.text);
  const now = ctx.now().toISOString();
  const described = cases
    .filter((c) => found[c.id])
    .map((c) => ({ ...c, description: found[c.id]!.trim().slice(0, TEST_CASE_LIMITS.descriptionLength), describedBy: 'Claude', describedAt: now, descriptionStale: false }));
  if (described.length) await ctx.store.putTestCases(described);
  return ok({
    described: described.map(({ source: _source, ...rest }) => rest),
    failed: described.length ? null : 'Claude answered, but not with descriptions this could read',
  } satisfies TestDescribeResponse);
};

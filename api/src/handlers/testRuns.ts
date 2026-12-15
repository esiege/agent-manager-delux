// The Tests tab (shared/src/testRuns.ts): the test runs agents make. Most come with the reports
// agentctl sends (ingest.ts); POST /api/v1/tests takes one a script ran (`agentctl tests add`).

import { maskSecrets, readTestRuns, TEST_RUN_RETENTION_DAYS, type TestRun, type TestRunsResponse } from '@agent-manager-delux/shared';
import { requireKey, requireOwnerOrKey } from '../auth';
import { HttpError, ok, query, readJson, type Handler } from '../http';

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
  await ctx.store.putTestRuns(stored);
  return ok({ ok: true, stored: stored.length, warnings });
};

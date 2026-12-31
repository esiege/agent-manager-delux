// Guessing effort points (agentctl tasks estimate): the tasks of a project that have none get a
// guess from their title and the start of their description, in batches, from Claude Code run with
// no window on this PC. The guesses go back marked as guesses, so points someone sets later win.
// The heartbeat starts it for the projects the manager names (tasks that came in without points),
// with messages on; anyone can run it by hand too.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  JEV_LIMITS,
  TASK_ESTIMATE,
  TASK_POINTS,
  TASK_POINTS_ABOUT,
  taskPointsOf,
  type JevRunInput,
  type TaskEstimateDoneInput,
  type TaskEstimateOrder,
  type TaskPointsResponse,
  type UnestimatedTasksResponse,
} from '@agent-manager-delux/shared';
import type { Config } from './config';
import { logLine } from './files';
import { askJev, jevKey, type JevAnswers } from './jev';
import { home, paths } from './paths';
import { extractJson, runClaude } from './review';
import { get, post } from './send';

/** At most this many batches in one run: a project with more gets the rest next time. */
const MAX_BATCHES = 40;
/** A batch's guesses take a minute or two; past this, it's stuck. */
const BATCH_TIMEOUT_MS = 10 * 60_000;
/** The model the guesses come from: they're short, and many. */
export const ESTIMATE_MODEL = 'sonnet';

/** The prompt for one batch: the scale, examples sized by someone, and the tasks. */
export function estimatePrompt(job: UnestimatedTasksResponse): string {
  const scale = TASK_POINTS.map((p) => `${p}: ${TASK_POINTS_ABOUT[p]}`).join('\n');
  const line = (t: { key: string; title: string; type: string | null }) => `${t.key} | ${t.type ?? '-'} | ${t.title}`;
  const examples = job.examples.length ? `\nTasks of this project already sized by its people (key | kind | title = points):\n${job.examples.map((e) => `${line(e)} = ${e.points}`).join('\n')}\n` : '';
  const tasks = job.tasks.map((t) => `${line(t)}${t.group ? ` | ${t.group}` : ''}${t.excerpt ? `\n  ${t.excerpt.length > TASK_ESTIMATE.excerpt + 1 ? `${t.excerpt.slice(0, TASK_ESTIMATE.excerpt)}…` : t.excerpt}` : ''}`).join('\n');
  return [
    `Estimate the effort of each task of the project "${job.project}" in effort points, for an AI coding agent doing it.`,
    `Scale (Fibonacci; pick the nearest):\n${scale}`,
    examples,
    'Size by how much work and risk the task is, not how important. Most tasks are 1 to 5. Unsure: pick the bigger one.',
    'Do not read files or use tools: judge from what is here. Answer with one JSON object and nothing else, every key below once:',
    '{"T-1": 3, "T-2": 1}',
    `\nTasks (key | kind | title | group, then the start of the description):\n${tasks}`,
  ].join('\n');
}

/** The guesses in a reply, by key: only keys asked about, and only points on the scale. */
export function parseEstimates(text: string, asked: readonly string[]): Record<string, number> {
  const json = extractJson(text) ?? {};
  const known = new Map(asked.map((k) => [k.toUpperCase(), k]));
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(json)) {
    const key = known.get(k.trim().toUpperCase());
    const points = taskPointsOf(v);
    if (key && points) out[key] = points;
  }
  return out;
}

type Ask = (prompt: string) => Promise<{ text: string; tokens?: number; failed: string | null }>;

/** In place of Claude Code's own, which is long and about tools the guesses don't use. */
const SYSTEM_PROMPT = 'You size software tasks in effort points. You answer with one JSON object and nothing else.';

const askClaude: Ask = async (prompt) => {
  // Not in a project's folder: the guesses need no files, and its CLAUDE.md would only cost tokens.
  const cwd = existsSync(home()) ? home() : homedir();
  const r = await runClaude(prompt, cwd, undefined, BATCH_TIMEOUT_MS, undefined, { model: ESTIMATE_MODEL, tools: 'none', systemPrompt: SYSTEM_PROMPT });
  return { text: r.text, ...(r.tokens !== undefined ? { tokens: r.tokens } : {}), failed: r.failed };
};

export interface EstimateResult {
  project: string;
  set: number;
  remaining: number;
  failed: string | null;
}

/**
 * Guesses the points of a project's tasks that have none, a batch at a time, and says how it went
 * (`report`, for a run the heartbeat started). `log` hears each batch.
 */
export async function runEstimate(
  config: Config,
  project: string,
  opts: { limit?: number; dry?: boolean; report?: boolean; log?: (line: string) => void; ask?: Ask; jev?: { key: string | null; ask: typeof askJev } } = {},
): Promise<EstimateResult> {
  const ask = opts.ask ?? askClaude;
  const log = opts.log ?? (() => undefined);
  const result: EstimateResult = { project, set: 0, remaining: 0, failed: null };
  let budget = opts.limit ?? Infinity;
  // What decided, Jev or Claude, and the tokens it took: Reporting's Jev tab compares them.
  const runs: JevRunInput[] = [];
  try {
    for (let batch = 0; batch < MAX_BATCHES && budget > 0; batch++) {
      const size = Math.min(TASK_ESTIMATE.batch, budget);
      const job = await get<UnestimatedTasksResponse>(config, `/tasks/unestimated?${new URLSearchParams({ project, limit: String(size) })}`);
      result.project = job.project;
      result.remaining = job.remaining;
      if (!job.tasks.length) break;
      const keys = job.tasks.map((t) => t.key);
      // With functions switched to Jev and a key here, it goes first; Claude gets what it left.
      const key = job.jev ? (opts.jev ? opts.jev.key : jevKey()) : null;
      const jev: JevAnswers | null = key && job.jev ? await (opts.jev?.ask ?? askJev)(key, job.project, job.tasks, job.jev) : null;
      if (jev) runs.push(...jev.runs);
      const points: Record<string, number> = { ...jev?.points };
      const rest = job.tasks.filter((t) => !points[t.key]);
      if (rest.length) {
        const began = Date.now();
        const reply = await ask(estimatePrompt({ ...job, tasks: rest }));
        const claude = reply.failed ? {} : parseEstimates(reply.text, rest.map((t) => t.key));
        // Jev's answers are kept when Claude can't be asked: the rest wait for the next run.
        if (reply.failed && !Object.keys(points).length) throw new Error(reply.failed);
        if (reply.failed) result.failed = reply.failed;
        Object.assign(points, claude);
        if (reply.tokens !== undefined && !reply.failed) {
          runs.push({ fn: 'points', by: 'claude', project: job.project, model: ESTIMATE_MODEL, asked: rest.length, decided: Object.keys(claude).length, tokens: reply.tokens, seconds: Math.round((Date.now() - began) / 1000), confidence: null });
        }
      }
      const got = Object.keys(points).length;
      if (!got) throw new Error(`Claude Code's reply had no points for the ${keys.length} tasks asked about`);
      if (opts.dry) {
        log(Object.entries(points).map(([k, p]) => `${k} ${p}`).join(', '));
        result.set += got;
        break;
      }
      const res = await post<TaskPointsResponse>(config, '/tasks/points', { project: job.project, points, guessed: true, ...(jev && Object.keys(jev.levels).length ? { levels: jev.levels } : {}) }, 60_000);
      result.set += res.set.length;
      result.remaining = res.remaining;
      budget -= keys.length;
      log(`${res.set.length} of ${keys.length} given points; ${res.remaining} left`);
      // Nothing it could set (all skipped): the same tasks would come back.
      if (!res.set.length || result.failed) break;
    }
  } catch (e) {
    result.failed = (e as Error).message;
  }
  if (runs.length && !opts.dry) {
    await post(config, '/jev/runs', { machine: config.machine, runs: runs.slice(0, JEV_LIMITS.runs) }).catch((e: Error) => logLine(`estimate: could not send what decided: ${e.message}`));
  }
  if (opts.report && !opts.dry) {
    await post(config, '/tasks/estimate-done', { project: result.project, set: result.set, ...(result.failed ? { failed: result.failed.slice(0, 1000) } : {}) } satisfies TaskEstimateDoneInput).catch(
      (e: Error) => logLine(`estimate: could not report on ${project}: ${e.message}`),
    );
  }
  return result;
}

type Start = (args: string[]) => Promise<void>;

/** Acts on the heartbeat's estimate orders: starts agentctl tasks estimate for each, with no window. */
export async function estimateTaskProjects(config: Config, orders: TaskEstimateOrder[] | undefined, start: Start = startEstimator): Promise<void> {
  for (const order of orders ?? []) {
    if (!config.messages) {
      await post(config, '/tasks/estimate-done', {
        project: order.project,
        set: 0,
        failed: `Messages are off on ${config.machine}: run agentctl install --allow-messages there to let it guess effort points with Claude Code`,
      } satisfies TaskEstimateDoneInput).catch(() => undefined);
      continue;
    }
    try {
      await start(['tasks', 'estimate', '--game', order.project, '--order']);
      logLine(`estimate: started for ${order.project}`);
    } catch (e) {
      logLine(`estimate: couldn't start for ${order.project}: ${(e as Error).message}`);
    }
  }
}

function startEstimator(args: string[]): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [process.argv[1] ?? paths.script(), ...args], { cwd: homedir(), detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', fail);
    child.once('spawn', () => {
      child.unref();
      done();
    });
  });
}

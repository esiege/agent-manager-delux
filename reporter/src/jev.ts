// Asks Jev (shared/src/jev.ts) about tasks: their effort points and level, each a choice with how
// sure it is. Only with a key saved on this PC and a function switched on. An answer it isn't sure
// of, or a request that fails, leaves the task to the function's usual way.

import {
  JEV_KEY,
  JEV_MIN_CONFIDENCE,
  TASK_LEVELS,
  TASK_POINTS,
  TASK_POINTS_ABOUT,
  type JevFunction,
  type JevRunInput,
  type JevSwitches,
  type TaskLevel,
  type TaskToEstimate,
} from '@agent-manager-delux/shared';
import { logLine } from './files';
import { readUserVariable } from './userVariable';

const JEV_URL = 'https://api.typesafe.ai/v1/systemone';
const TIMEOUT_MS = 30_000;
/** Requests under way at once. */
const AT_ONCE = 4;
/** After this many failures in a batch, the rest go the usual way without asking. */
const MAX_FAILURES = 3;

export const jevKey = (): string | null => readUserVariable(JEV_KEY);

const LEVEL_ABOUT: Record<TaskLevel, string> = {
  light: 'Small and clear: the change is already known, touches few places, and a mistake is easy to see and undo',
  standard: 'Ordinary work: the goal is clear, but it takes some reading and a few decisions',
  heavy: 'Hard: the cause or the design is still open, many parts are touched, or a subtle mistake would be costly',
};

const QUESTIONS: Record<JevFunction, { type: 'choice'; instructions: string; criteria: Record<string, string> }> = {
  points: {
    type: 'choice',
    instructions: 'How much work and risk is this task for an AI coding agent? Not how important it is.',
    criteria: Object.fromEntries(TASK_POINTS.map((p) => [String(p), TASK_POINTS_ABOUT[p]])),
  },
  levels: { type: 'choice', instructions: 'How strong an AI model does this task need to be done right the first time?', criteria: LEVEL_ABOUT },
};

const stateOf = (t: TaskToEstimate) =>
  [`Title: ${t.title}`, t.type ? `Kind of work: ${t.type}` : '', t.group ? `Part of: ${t.group}` : '', t.excerpt ? `Description: ${t.excerpt}` : ''].filter(Boolean).join('\n');

export interface JevAnswers {
  points: Record<string, number>;
  levels: Record<string, TaskLevel>;
  runs: JevRunInput[];
}

/** Asks about each task, one request a task, and keeps the answers it's sure enough of. Never throws. */
export async function askJev(key: string, project: string, tasks: readonly TaskToEstimate[], on: JevSwitches, fetcher: typeof fetch = fetch): Promise<JevAnswers> {
  const fns = (['points', 'levels'] as const).filter((f) => on[f]);
  const out: JevAnswers = { points: {}, levels: {}, runs: [] };
  if (!fns.length || !tasks.length) return out;
  const questions = Object.fromEntries(fns.map((f) => [f, QUESTIONS[f]]));
  const began = Date.now();
  const sure: Record<JevFunction, number[]> = { points: [], levels: [] };
  let model = 'jev';
  let tokens = 0;
  let failures = 0;
  let next = 0;

  const one = async (t: TaskToEstimate) => {
    const res = await fetcher(JEV_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'jev-latest', state: stateOf(t), questions }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      // A key it doesn't take won't work for the next task either.
      if (res.status === 401 || res.status === 402 || res.status === 403) failures = MAX_FAILURES;
      throw new Error(`Jev answered ${res.status}`);
    }
    const body = (await res.json()) as {
      model?: unknown;
      answers?: Record<string, { choice?: unknown; confidence?: unknown } | undefined>;
      usage?: { input_tokens?: unknown; output_tokens?: unknown };
    };
    if (typeof body.model === 'string') model = body.model;
    tokens += (Number(body.usage?.input_tokens) || 0) + (Number(body.usage?.output_tokens) || 0);
    for (const f of fns) {
      const a = body.answers?.[f];
      const confidence = typeof a?.confidence === 'number' ? a.confidence : 0;
      sure[f].push(confidence);
      if (confidence < JEV_MIN_CONFIDENCE) continue;
      if (f === 'points') {
        const p = TASK_POINTS.find((x) => String(x) === a?.choice);
        if (p) out.points[t.key] = p;
      } else {
        const l = TASK_LEVELS.find((x) => x === a?.choice);
        if (l) out.levels[t.key] = l;
      }
    }
  };

  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (next < tasks.length && failures < MAX_FAILURES) {
        const t = tasks[next++]!;
        try {
          await one(t);
        } catch (e) {
          failures++;
          logLine(`jev: ${t.key}: ${(e as Error).message}`);
        }
      }
    }),
  );
  const seconds = Math.round((Date.now() - began) / 1000);
  for (const f of fns) {
    const c = sure[f];
    out.runs.push({
      fn: f,
      by: 'jev',
      project,
      model,
      asked: tasks.length,
      decided: Object.keys(out[f]).length,
      tokens: Math.round(tokens / fns.length),
      seconds,
      confidence: c.length ? c.reduce((a, b) => a + b, 0) / c.length : null,
    });
  }
  return out;
}

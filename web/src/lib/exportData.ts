// What an export for review is made from: the reporting data for its range, the loops and the tasks.
// Kept outside the dialog, so closing it doesn't stop a load, and a download asked for in the
// meantime uses the load already under way.

import type { LoopView, ReportingResponse, TaskSummary } from '@agent-manager-delux/shared';
import { api } from './api';

export interface ExportData {
  /** How many days back from now the data covers. */
  days: number;
  data: ReportingResponse;
  /** Null when they couldn't be loaded: their sections say so. */
  loops: LoopView[] | null;
  tasks: TaskSummary[] | null;
}

/** How long a load is good for: long enough to try a few options, short enough to stay current. */
export const EXPORT_DATA_MS = 2 * 60_000;

/** The things loaded: the reporting data, the loops and the tasks. */
export const EXPORT_PARTS = 3;

export interface ExportLoad {
  days: number;
  at: number;
  /** How many of the parts are in. */
  done: number;
  promise: Promise<ExportData>;
  listeners: Set<() => void>;
}

let current: ExportLoad | null = null;

/** The load that covers `days`: the one under way or just done when it reaches far enough back, else a new one. */
export function loadExportData(days: number, now = Date.now()): ExportLoad {
  if (current && current.days >= days && now - current.at < EXPORT_DATA_MS) return current;
  const listeners = new Set<() => void>();
  const part = <T>(p: Promise<T>): Promise<T> =>
    p.finally(() => {
      load.done++;
      listeners.forEach((l) => l());
    });
  const load: ExportLoad = { days, at: now, done: 0, listeners, promise: Promise.resolve() as unknown as Promise<ExportData> };
  load.promise = Promise.all([
    part(api.reporting(days)),
    part(api.loops()).then(
      (r) => r.loops,
      () => null,
    ),
    part(api.tasks()).then(
      (r) => r.tasks,
      () => null,
    ),
  ]).then(([data, loops, tasks]) => ({ days, data, loops, tasks }));
  // A failed load isn't kept: the next try asks again. (Whoever waits on it still gets the error.)
  load.promise.catch(() => {
    if (current === load) current = null;
  });
  current = load;
  return load;
}

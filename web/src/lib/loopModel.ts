// What model a loop's session runs on, against the one saved for it on its card. The saved one goes
// on the command line when the manager starts, resumes or restarts the session; /model in the
// session switches it in place, and then a restart switches it back.

import { LOOP_MODELS, type LoopView } from '@agent-manager-delux/shared';
import { modelLabel } from './labels';

/** Whether a model a run used is the one set: an alias such as opus matches its full ids. */
export const sameModel = (setting: string, used: string) => {
  const s = setting.replace(/\[.*\]$/, '');
  return used === s || used.includes(`-${s}`) || used.startsWith(`${s}-`);
};

/** A saved model as the card's picker names it: "Opus (latest)", "Sonnet 5.5". */
export const settingLabel = (model: string) => LOOP_MODELS.find((m) => m.value === model)?.label ?? modelLabel(model);

/** The model and effort of the latest run that kept them, or null when no run did. */
export function lastEngines(loop: Pick<LoopView, 'runs'>) {
  return loop.runs.find((r) => r.engines?.length)?.engines ?? null;
}

export interface ModelSwitch {
  /** The model its latest run ran on. */
  running: string;
  /** The model saved for it. */
  saved: string;
}

/**
 * The model its session was switched to in place, away from the one saved for it: since the
 * settings were saved its runs used the saved model, and the latest one doesn't. A restart or a
 * resume by the manager would put it back on the saved model. Null when it runs on the saved model,
 * when none is saved, or when the saved one just hasn't reached its session yet (runSettingsPending).
 */
export function switchedModel(loop: Pick<LoopView, 'runs' | 'runSettings' | 'runSettingsAt'>): ModelSwitch | null {
  const saved = loop.runSettings?.model;
  if (!saved) return null;
  const latest = loop.runs.find((r) => r.engines?.length);
  const running = latest?.engines?.[latest.engines.length - 1]?.model;
  if (!latest || !running || sameModel(saved, running)) return null;
  const since = loop.runSettingsAt ?? '';
  const ranOnSaved = loop.runs.some((r) => r.startedAt >= since && (r.engines ?? []).some((e) => sameModel(saved, e.model)));
  return ranOnSaved ? { running: running.replace(/\[.*\]$/, ''), saved } : null;
}

// How strong a model a task needs: its level. The manager suggests one from the task's points, its
// kind and whether it came back after being done; the person can pick another, which always wins. A
// loop with levels on runs each task in a sub-agent of its level (loopRunSettings.ts).

import type { Task, TaskStatus, TaskSummary } from './tasks';

export const TASK_LEVELS = ['light', 'standard', 'heavy'] as const;
export type TaskLevel = (typeof TASK_LEVELS)[number];
export const TASK_LEVEL_LABEL: Record<TaskLevel, string> = { light: 'Light', standard: 'Standard', heavy: 'Heavy' };
/** What a level's sub-agent runs on. */
export const TASK_LEVEL_ENGINE: Record<TaskLevel, { model: string; effort: string; label: string }> = {
  light: { model: 'sonnet', effort: 'medium', label: 'Sonnet, medium effort' },
  standard: { model: 'opus', effort: 'medium', label: 'Opus, medium effort' },
  heavy: { model: 'opus', effort: 'high', label: 'Opus, high effort' },
};
/** The sub-agent type of a level, as the Agent tool names it. */
export const levelAgent = (level: TaskLevel) => `task-${level}`;

type LevelInput = Pick<TaskSummary, 'points' | 'type' | 'level' | 'jevLevel' | 'reopens'>;

const WRITING = new Set(['docs', 'writing', 'community', 'testing', 'planning']);
const DESIGN = new Set(['game-design', 'level-design', 'art']);

/** The level the manager would give it, and why, in a few words. */
export function suggestedLevel(t: Omit<LevelInput, 'level'>): { level: TaskLevel; why: string } {
  const p = t.points ?? null;
  const pts = `${p} point${p === 1 ? '' : 's'}`;
  let [level, why]: [TaskLevel, string] =
    p === null
      ? ['standard', 'it has no points yet']
      : p === 1
        ? ['light', 'it is tiny (1 point)']
        : p >= 8
          ? ['heavy', `it is very large (${pts})`]
          : p >= 5 && t.type === 'bugfix'
            ? ['heavy', `it is a hard bug (${pts})`]
            : p >= 5 && DESIGN.has(t.type ?? '')
              ? ['heavy', `it is a large design task (${pts})`]
              : p === 2 && (t.type === null || t.type !== 'bugfix')
                ? ['light', 'it is small and clear (2 points)']
                : p === 3 && WRITING.has(t.type ?? '')
                  ? ['light', `it is ${t.type} work (${pts})`]
                  : ['standard', `it is ${pts}`];
  if (t.jevLevel) [level, why] = [t.jevLevel, 'Jev judged it so from its title and description'];
  const back = t.reopens ?? 0;
  if (back > 0) {
    level = TASK_LEVELS[Math.min(TASK_LEVELS.length - 1, TASK_LEVELS.indexOf(level) + back)]!;
    why += `, and it came back after being done${back > 1 ? ` ${back} times` : ''}`;
  }
  return { level, why };
}

/** The level it runs at: the person's, else the suggested one. */
export function taskLevel(t: LevelInput): { level: TaskLevel; why: string; picked: boolean } {
  return t.level ? { level: t.level, why: 'the person picked it', picked: true } : { ...suggestedLevel(t), picked: false };
}

/** Times it was done and then opened again, as its history says. */
export const reopensIn = (history: readonly { status: TaskStatus }[]): number =>
  history.filter((s, i) => i > 0 && history[i - 1]!.status === 'done' && s.status !== 'done' && s.status !== 'dropped').length;

/** "Level: Heavy (Opus, high effort): it is a hard bug (5 points)". */
export function levelLine(t: Pick<Task, 'points' | 'type' | 'level' | 'jevLevel' | 'reopens'>): string {
  const l = taskLevel(t);
  return `Level: ${TASK_LEVEL_LABEL[l.level]} (${TASK_LEVEL_ENGINE[l.level].label}): ${l.why}`;
}

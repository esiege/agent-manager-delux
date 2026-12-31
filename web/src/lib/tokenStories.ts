// The Token usage subtab's By story and Per effort point views: the same tokens (tokenItems), put
// next to the tasks they were for. A story is its task's when it starts with the task's key
// ("T-12: ..."). Tokens leave cache reads out, as everywhere.

import { doneDateUnknown, sumTokens, taskKeyOf, type TaskSummary, type TokenItem, type TokenSums } from '@agent-manager-delux/shared';
import { bucketKey, bucketStart, nextBucket, type TaskBucket } from './taskMetrics';

const fold = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
const taskId = (project: string, key: string) => `${fold(project)}\n${key}`;

export interface StoryTokens extends TokenSums {
  id: string;
  label: string;
  project: string;
  /** The task it's about, when the board has it. */
  task: TaskSummary | null;
  /** The tokens that no story was named for. */
  none: boolean;
  sessions: number;
  /** Tokens a point; null with no points. */
  perPoint: number | null;
  /** Work on it began before the period, so some of its tokens aren't here. */
  partial: boolean;
  items: TokenItem[];
}

/** Every token under its story, the most first. Two wordings of one task's story are one row. */
export function storyTokens(items: readonly TokenItem[], tasks: readonly TaskSummary[], since: number): StoryTokens[] {
  const byKey = new Map(tasks.map((t) => [taskId(t.project, t.key), t]));
  const groups = new Map<string, { label: string; project: string; task: TaskSummary | null; none: boolean; items: TokenItem[] }>();
  for (const i of items) {
    const key = taskKeyOf(i.story);
    const id = key ? taskId(i.project, key) : `${fold(i.project)}\n:${fold(i.story)}`;
    const g = groups.get(id);
    if (g) {
      g.items.push(i);
      continue;
    }
    const task = key ? (byKey.get(id) ?? null) : null;
    groups.set(id, {
      label: task ? `${task.key}: ${task.title}` : (i.story ?? 'No story named'),
      project: i.project,
      task,
      none: !i.story?.trim(),
      items: [i],
    });
  }
  return [...groups]
    .map(([id, g]): StoryTokens => {
      const sums = sumTokens(g.items);
      return {
        id,
        ...g,
        ...sums,
        sessions: new Set(g.items.map((i) => i.session)).size,
        perPoint: g.task?.points ? sums.tokens / g.task.points : null,
        partial: Boolean(g.task?.startedAt && Date.parse(g.task.startedAt) < since),
      };
    })
    .sort((a, b) => b.tokens - a.tokens);
}

export interface PointTokens {
  /** All the project's tokens in the period, whatever they were for. */
  tokens: number;
  /** Points and tasks finished in the period. */
  points: number;
  done: number;
  /** Of `done`, those with no points: their tokens count, and no points do. */
  noPoints: number;
  /** All the tokens over the points finished; null with none. */
  perPoint: number | null;
  /** Only the finished tasks' own tokens, over the points of those that have any. */
  ownPerPoint: number | null;
  /** How many finished tasks have tokens of their own. */
  measured: number;
}

export interface ProjectPoints extends PointTokens {
  project: string;
}

export interface SizeTokens {
  points: number;
  tasks: number;
  tokens: number;
}

export interface PointsReport {
  total: PointTokens;
  /** Most tokens first. */
  projects: ProjectPoints[];
  /** The finished tasks with tokens, by their points. */
  sizes: SizeTokens[];
  /** Each day or week: tokens, points finished, and the one over the other (null with no points). */
  trend: { key: string; tokens: number; points: number; perPoint: number | null }[];
}

export function pointsReport(
  stories: readonly StoryTokens[],
  tasks: readonly TaskSummary[],
  range: { since: number; now: number; project: string | null; bucket: TaskBucket },
): PointsReport {
  const { since, now, project, bucket } = range;
  const own = new Map(stories.filter((s) => s.task).map((s) => [taskId(s.task!.project, s.task!.key), s.tokens]));
  const finished = tasks.filter((t) => {
    if (t.status !== 'done' || !t.doneAt || doneDateUnknown(t)) return false;
    const at = Date.parse(t.doneAt);
    return at > since && at <= now && (project === null || fold(t.project) === fold(project));
  });
  const measure = (tokens: number, done: readonly TaskSummary[]): PointTokens => {
    const points = done.reduce((n, t) => n + (t.points ?? 0), 0);
    const seen = done.filter((t) => t.points && own.get(taskId(t.project, t.key)));
    const seenPoints = seen.reduce((n, t) => n + t.points!, 0);
    return {
      tokens,
      points,
      done: done.length,
      noPoints: done.filter((t) => !t.points).length,
      perPoint: points ? tokens / points : null,
      ownPerPoint: seenPoints ? seen.reduce((n, t) => n + own.get(taskId(t.project, t.key))!, 0) / seenPoints : null,
      measured: seen.length,
    };
  };

  const names = new Map<string, { project: string; tokens: number; done: TaskSummary[] }>();
  const row = (name: string) => {
    let r = names.get(fold(name));
    if (!r) names.set(fold(name), (r = { project: name, tokens: 0, done: [] }));
    return r;
  };
  for (const s of stories) row(s.project).tokens += s.tokens;
  for (const t of finished) row(t.project).done.push(t);

  const sizes = new Map<number, SizeTokens>();
  for (const t of finished) {
    const tokens = own.get(taskId(t.project, t.key));
    if (!t.points || !tokens) continue;
    const s = sizes.get(t.points) ?? { points: t.points, tasks: 0, tokens: 0 };
    s.tasks++;
    s.tokens += tokens;
    sizes.set(t.points, s);
  }

  const slots = new Map<string, { tokens: number; points: number }>();
  for (let at = bucketStart(since + 1, bucket); at <= now; at = nextBucket(at, bucket)) slots.set(bucketKey(at, bucket), { tokens: 0, points: 0 });
  const slot = (at: number) => slots.get(bucketKey(bucketStart(at, bucket), bucket));
  for (const s of stories) {
    for (const i of s.items) {
      const x = slot(i.at);
      if (x) x.tokens += i.usage.input + i.usage.output + i.usage.cacheWrite;
    }
  }
  for (const t of finished) {
    const x = slot(Date.parse(t.doneAt!));
    if (x) x.points += t.points ?? 0;
  }

  return {
    total: measure(
      stories.reduce((n, s) => n + s.tokens, 0),
      finished,
    ),
    projects: [...names.values()].map((r) => ({ project: r.project, ...measure(r.tokens, r.done) })).sort((a, b) => b.tokens - a.tokens),
    sizes: [...sizes.values()].sort((a, b) => a.points - b.points),
    trend: [...slots].map(([key, x]) => ({ key, ...x, perPoint: x.points ? x.tokens / x.points : null })),
  };
}

import type { TaskSummary, TokenItem } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { pointsReport, storyTokens } from '../src/lib/tokenStories';

const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).getTime();
const item = (project: string, story: string | null, tokens: number, when = at(5)): TokenItem =>
  ({
    at: when,
    session: `s-${project}`,
    project,
    story,
    first: true,
    usage: { model: 'm', input: 0, output: tokens, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 999 },
  }) as TokenItem;
const task = (project: string, key: string, points: number | null, extra: Partial<TaskSummary> = {}): TaskSummary =>
  ({
    project,
    key,
    title: `Title of ${key}`,
    points,
    status: 'done',
    createdAt: new Date(at(1)).toISOString(),
    startedAt: new Date(at(4)).toISOString(),
    doneAt: new Date(at(5)).toISOString(),
    ...extra,
  }) as TaskSummary;

const items = [
  item('Game', 'T-1: Level', 300),
  item('Game', 'T-1: Level three, reworded', 100),
  item('Game', null, 600),
  item('Game', 'Polish the menu', 200, at(6)),
  item('Site', 'T-1: Other project, same key', 50),
];
const tasks = [task('game', 'T-1', 2), task('Game', 'T-2', 3), task('Game', 'T-3', null), task('Game', 'T-4', 8, { status: 'doing', doneAt: null })];
const range = { since: at(3), now: at(7), project: null, bucket: 'day' as const };

describe('storyTokens', () => {
  const rows = storyTokens(items, tasks, at(3));
  it('puts every token in one story, one row a task however it is worded', () => {
    expect(rows.reduce((n, r) => n + r.tokens, 0)).toBe(1250);
    expect(rows.map((r) => [r.label, r.project, r.tokens])).toEqual([
      ['No story named', 'Game', 600],
      ['T-1: Title of T-1', 'Game', 400],
      ['Polish the menu', 'Game', 200],
      ['T-1: Other project, same key', 'Site', 50],
    ]);
  });
  it('gives tokens a point, and says when some of the work was before the period', () => {
    expect(rows[1]).toMatchObject({ perPoint: 200, partial: false, cacheReads: 1998 });
    expect(rows[3]!.perPoint).toBeNull();
    expect(storyTokens(items, tasks, at(5))[1]!.partial).toBe(true);
  });
});

describe('pointsReport', () => {
  const report = pointsReport(storyTokens(items, tasks, at(3)), tasks, range);
  it("counts all of a project's tokens over the points it finished", () => {
    expect(report.projects[0]).toEqual({ project: 'Game', tokens: 1200, points: 5, done: 3, noPoints: 1, perPoint: 240, ownPerPoint: 200, measured: 1 });
    expect(report.projects[1]).toMatchObject({ project: 'Site', points: 0, perPoint: null });
    expect(report.total).toMatchObject({ tokens: 1250, points: 5, perPoint: 250 });
  });
  it('shows each day, with nothing a point on a day none finished', () => {
    expect(report.trend.map((t) => [t.key, t.tokens, t.perPoint])).toEqual([
      ['2026-12-03', 0, null],
      ['2026-12-04', 0, null],
      ['2026-12-05', 1050, 210],
      ['2026-12-06', 200, null],
      ['2026-12-07', 0, null],
    ]);
  });
  it('groups finished tasks by size, and leaves out other projects and tasks not finished in the period', () => {
    expect(report.sizes).toEqual([{ points: 2, tasks: 1, tokens: 400 }]);
    expect(pointsReport([], tasks, { ...range, project: 'Site' }).total.done).toBe(0);
    expect(pointsReport([], tasks, { ...range, since: at(6) }).total.points).toBe(0);
  });
});

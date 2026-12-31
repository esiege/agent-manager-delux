import { describe, expect, it } from 'vitest';
import { loopLaunchArgs, checkLoopRunSettings, taskLevelsNotice } from '../src/loopRunSettings';
import { levelLine, reopensIn, suggestedLevel, taskLevel } from '../src/taskLevel';

const level = (points: number | null, type: string | null = 'feature', reopens = 0) => suggestedLevel({ points, type, reopens } as never).level;

describe('task levels', () => {
  it('come from the points and the kind of work', () => {
    expect([level(1), level(1, 'bugfix'), level(2), level(3, 'docs')]).toEqual(['light', 'light', 'light', 'light']);
    expect([level(null), level(2, 'bugfix'), level(3), level(5)]).toEqual(['standard', 'standard', 'standard', 'standard']);
    expect([level(5, 'bugfix'), level(5, 'game-design'), level(8), level(13, 'docs')]).toEqual(['heavy', 'heavy', 'heavy', 'heavy']);
  });

  it('go up one each time the task came back', () => {
    expect([level(1, 'feature', 1), level(1, 'feature', 2), level(5, 'feature', 1), level(8, 'feature', 3)]).toEqual(['standard', 'heavy', 'heavy', 'heavy']);
    const h = (...s: string[]) => reopensIn(s.map((status) => ({ status })) as never);
    expect([h('new', 'doing', 'done'), h('done', 'doing', 'done', 'new'), h('done', 'dropped')]).toEqual([0, 2, 0]);
  });

  it("never overrule the person's pick", () => {
    expect(taskLevel({ points: 8, type: 'feature', level: 'light', reopens: 2 })).toMatchObject({ level: 'light', picked: true });
    expect(levelLine({ points: 5, type: 'bugfix' })).toBe('Level: Heavy (Opus, high effort): it is a hard bug (5 points)');
  });

  it('give a loop one sub-agent type each, short enough for a command line', () => {
    expect(checkLoopRunSettings({ taskLevels: 'yes' }).ok).toBe(false);
    expect(checkLoopRunSettings({ taskLevels: false })).toEqual({ ok: true, value: null });
    const args = loopLaunchArgs({ taskLevels: true, compactSubsAt: 200_000 }, null);
    const agents = JSON.parse(args[1]!.slice(1, -1).replace(/\\"/g, '"'));
    expect(Object.keys(agents)).toEqual(['general-purpose', 'task-light', 'task-standard', 'task-heavy']);
    expect(agents['task-light']).toMatchObject({ model: 'sonnet', effort: 'medium', autoCompactWindow: 200_000 });
    expect(agents['task-heavy']).toMatchObject({ model: 'opus', effort: 'high' });
    // cmd takes 8191 characters a line.
    expect(args.join(' ').length).toBeLessThan(6500);
    expect(taskLevelsNotice({ taskLevels: true })).toContain('task-heavy');
    expect(taskLevelsNotice({ model: 'opus' })).toBeNull();
  });
});

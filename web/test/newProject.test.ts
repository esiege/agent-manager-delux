import type { KnownProject } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { isManagerProject, knownPcs, nameProblem, newProjectPrompt, ownProjects } from '../src/lib/newProject';

const known = (project: string, lastSeen: string, machines = ['pc']): KnownProject => ({ project, firstSeen: '2026-12-01T00:00:00Z', lastSeen, machines });
const LIST = [known('IdleFlower', '2026-12-20T00:00:00Z', ['studio']), known('agent-manager', '2026-12-27T00:00:00Z', ['laptop', 'studio'])];

describe('new project', () => {
  it("doesn't count the manager's own project as one to copy, under any of its names", () => {
    for (const n of ['agent-manager', 'Agent Manager Delux', 'agent-manager-delux']) expect(isManagerProject(n)).toBe(true);
    expect(isManagerProject('Task Manager')).toBe(false);
    expect(ownProjects(LIST).map((p) => p.project)).toEqual(['IdleFlower']);
  });

  it('offers every PC that reports, even one that only has the manager, latest first', () => {
    expect(knownPcs(LIST)).toEqual(['laptop', 'studio']);
  });

  it('turns away names that are no folder, or taken', () => {
    expect(nameProblem('MoonGarden', LIST)).toBeNull();
    expect(nameProblem('Moon Garden', LIST)).toMatch(/no spaces/);
    expect(nameProblem('../x', LIST)).toMatch(/Letters/);
    expect(nameProblem('idleflower', LIST)).toMatch(/already/);
  });

  it('asks only for the parts picked, and leaves the old project alone', () => {
    const text = newProjectPrompt({
      name: 'Moon',
      goal: 'A moon garden',
      machine: 'studio',
      folder: '',
      copy: { project: 'IdleFlower', parts: ['style'], notes: 'the lanterns' },
      loop: null,
    });
    expect(text).toContain('from my project IdleFlower');
    expect(text).toContain('style guide');
    expect(text).toContain('the lanterns');
    expect(text).toContain('change nothing in it');
    expect(text).not.toContain('mechanics');
  });

  it('starts from nothing with no copy step, in the folder given, and hands over the loop', () => {
    const text = newProjectPrompt({
      name: 'Moon',
      goal: 'A moon garden',
      machine: 'studio',
      folder: 'D:\\games\\Moon',
      copy: null,
      loop: { name: 'Task loop', prompt: '/loop 20m Run it' },
    });
    expect(text).not.toContain('Take these over');
    expect(text).toContain('Make the folder D:\\games\\Moon');
    expect(text).toContain('/loop 20m Run it');
  });
});

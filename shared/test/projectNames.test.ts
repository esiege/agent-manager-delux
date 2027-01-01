import { describe, expect, it } from 'vitest';
import { alikeProjects, projectNameLookup, renameProjects, renamedSession, withProjectRule, type ProjectNameUse } from '../src';

const lookup = projectNameLookup([{ from: 'Old', to: 'New' }, { from: 'tmp', to: null }]);
const rule = (from: string, to: string | null) => ({ from, to, at: '', by: '' });

describe('project names', () => {
  it('renames projects wherever a record names them, and leaves words alone', () => {
    const value = { title: 'Old', project: 'old', list: [{ game: 'Old', key: 'T-1' }, { project: 'Old', key: 'T-1' }], projects: ['Old', 'New', 'x'], agentName: 'Old-3f2a', by: 'Old-loop', note: null };
    expect(renameProjects(value, lookup, (k) => `${k}0`)).toEqual({ title: 'Old', project: 'New', list: [{ game: 'New', key: 'T-1' }, { project: 'New', key: 'T-10' }], projects: ['New', 'x'], agentName: 'New-3f2a', by: 'Old-loop', note: null });
    const same = { project: 'tmp', projects: ['tmp'] };
    expect(renameProjects(same, lookup)).toBe(same);
    expect(renamedSession('old-3f2a', lookup)).toBe('New-3f2a');
  });

  it('points earlier renames on to the newest name', () => {
    const rules = withProjectRule([rule('A', 'B'), rule('C', 'x')], rule('b', 'C'));
    expect(rules.map((r) => [r.from, r.to])).toEqual([['A', 'C'], ['b', 'C']]);
  });

  it('finds names that look like one project', () => {
    const use = (name: string, total: number): ProjectNameUse => ({ name, total, counts: {}, lastAt: null, machines: [] });
    const groups = alikeProjects([use('agent-manager', 2), use('Agent Manager Delux', 9), use('UE-Game', 1), use('game', 3), use('Other', 1)]);
    expect(groups.map((g) => g.map((n) => n.name))).toEqual([['Agent Manager Delux', 'agent-manager'], ['game', 'UE-Game']]);
  });
});

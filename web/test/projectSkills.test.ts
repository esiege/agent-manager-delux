import { describe, expect, it } from 'vitest';
import type { ConnectorsResponse } from '@agent-manager-delux/shared';
import { summarizeProjects } from '../src/components/ProjectSkills';

const item = (name: string) => ({ kind: 'skill' as const, name, scope: 'project' as const, description: null, version: null, plugin: null, transport: null, enabled: null, uses: null, lastUsedAt: null });
const use = (project: string, key: string, name: string, calls: number, session: string) => ({ id: `${project}${key}${session}`, day: '2026-12-16', kind: 'skill' as const, name, key, project, machine: 'pc', calls, sessions: [session], agents: [], loops: [], lastAt: '2026-12-16T10:00:00Z' });

describe('the Projects view', () => {
  it("counts each project's own skills apart from the rest, and lists repos without any", () => {
    const data: ConnectorsResponse = {
      now: '2026-12-16T12:00:00Z',
      inventories: [
        { id: '1', machine: 'pc', project: 'Game', scannedAt: '', items: [item('build')] },
        { id: '2', machine: 'pc', project: 'Site', scannedAt: '', items: [] },
        { id: '3', machine: 'pc', project: null, scannedAt: '', items: [item('loop')] },
      ],
      usage: [use('Game', 'skill:build', 'build', 3, 's1'), use('Game', 'skill:loop', 'loop', 2, 's2'), use('Game', 'skill:build', 'build', 1, 's2')],
      notes: [],
    };
    const [game, site] = summarizeProjects(data);
    expect(game).toMatchObject({ project: 'Game', ownCalls: 4, allCalls: 6 });
    expect(game!.own.map((i) => i.name)).toEqual(['build']);
    expect(game!.used[0]).toMatchObject({ name: 'build', calls: 4 });
    expect(game!.used[0]!.sessions.size).toBe(2);
    expect(site).toMatchObject({ project: 'Site', own: [], allCalls: 0 });
  });
});

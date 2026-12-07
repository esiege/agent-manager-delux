import type { SystemUsage } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { coresLabel, cpuView, percentLabel } from '../src/lib/cpu';

const base = (cpu: Partial<SystemUsage['cpu']>, windows = true): SystemUsage => ({
  at: '2026-12-07T12:00:00Z',
  cpu: { percent: 30, cores: 16, model: 'Some CPU', ...cpu },
  memory: { usedBytes: 1, totalBytes: 2, ...(windows ? { commit: { usedBytes: 1, limitBytes: 3 } } : {}) },
  disks: [],
});

describe('cpuView', () => {
  it('puts the sessions in one row, ranks the programs, and adds what no program accounts for and idle', () => {
    const view = cpuView(
      base({
        span: { seconds: 61, percent: 40 },
        uses: [
          { kind: 'session', name: 'game-1', agentId: 'a1', project: 'game', processes: 2, percent: 2 },
          { kind: 'session', name: 'game-2', agentId: 'a2', project: 'game', processes: 5, percent: 9 },
          { kind: 'app', name: 'Code', processes: 40, percent: 12 },
          { kind: 'app', name: 'System', processes: 1, percent: 3 },
          { kind: 'rest', name: 'Everything else', processes: 200, percent: 6 },
        ],
      }),
    )!;
    expect(view.rows.map((r) => [r.label, r.group, r.percent])).toEqual([
      ['VS Code', 'programs', 12],
      ['Claude Code sessions', 'claude', 11],
      ['Windows kernel', 'programs', 3],
      ['Everything else', 'programs', 6],
      ['Drivers and short-lived programs', 'system', 8],
    ]);
    expect(view.rows[1]!.sessions!.map((s) => s.name)).toEqual(['game-2', 'game-1']);
    expect(view.groups).toEqual({ claude: 11, programs: 21, system: 8 });
    expect(view.idle).toBe(60);
  });

  it("is null when the PC's agentctl doesn't send the breakdown yet", () => {
    expect(cpuView(base({}))).toBeNull();
    expect(cpuView(base({ span: { seconds: 60, percent: 10 } }))).toBeNull();
  });

  it('leaves out the unaccounted row when the programs add up to more than the busy time', () => {
    const view = cpuView(base({ span: { seconds: 60, percent: 5 }, uses: [{ kind: 'app', name: 'node', processes: 1, percent: 5.5 }] }, false))!;
    expect(view.rows.map((r) => r.key)).toEqual(['app:node']);
    expect(view.idle).toBe(94.5);
  });
});

describe('labels', () => {
  it('reads shares and cores as people do', () => {
    expect([percentLabel(0), percentLabel(0.04), percentLabel(4.56), percentLabel(23.4)]).toEqual(['0%', '<0.1%', '4.6%', '23%']);
    expect([coresLabel(6.25, 16), coresLabel(0.5, 16), coresLabel(50, 32), coresLabel(0.01, 16)]).toEqual(['1.0 core', '0.08 cores', '16 cores', '<0.01 cores']);
  });
});

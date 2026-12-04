import type { SystemUsage } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { memoryView, programLabel } from '../src/lib/memory';

const GB = 1024 ** 3;
const base = (memory: SystemUsage['memory']): SystemUsage => ({ at: '2026-12-04T12:00:00Z', cpu: { percent: 5, cores: 8, model: '' }, memory, disks: [] });

describe('memoryView', () => {
  it('puts the sessions in one row, ranks the programs, and adds Windows and free RAM', () => {
    const view = memoryView(
      base({
        usedBytes: 15 * GB,
        totalBytes: 16 * GB,
        commit: { usedBytes: 35 * GB, limitBytes: 54 * GB },
        uses: [
          { kind: 'session', name: 'game-1', agentId: 'a1', project: 'game', processes: 2, ramBytes: 0.2 * GB, committedBytes: 0.5 * GB },
          { kind: 'session', name: 'game-2', agentId: 'a2', project: 'game', processes: 3, ramBytes: 0.3 * GB, committedBytes: 0.6 * GB },
          { kind: 'app', name: 'Code', processes: 41, ramBytes: 2 * GB, committedBytes: 6.5 * GB },
          { kind: 'app', name: 'Memory Compression', processes: 1, ramBytes: 2.5 * GB, committedBytes: 0 },
          { kind: 'rest', name: 'Everything else', processes: 200, ramBytes: 5 * GB, committedBytes: 10 * GB },
        ],
      }),
    )!;
    expect(view.rows.map((r) => [r.label, r.group])).toEqual([
      ['VS Code', 'programs'],
      ['Compressed memory', 'programs'],
      ['Claude Code sessions', 'claude'],
      ['Everything else', 'programs'],
      ['Windows and drivers', 'system'],
    ]);
    const claude = view.rows[2]!;
    expect(claude).toMatchObject({ processes: 5, ramBytes: 0.5 * GB, committedBytes: 1.1 * GB });
    expect(claude.sessions).toHaveLength(2);
    expect(view.rows[4]).toMatchObject({ ramBytes: 5 * GB, committedBytes: 35 * GB - 17.6 * GB });
    expect(view.ram).toEqual({ claude: 0.5 * GB, programs: 9.5 * GB, system: 5 * GB });
    expect(view.freeBytes).toBe(GB);
    expect(view.sessions).toBe(2);
  });

  it('is null for an agentctl that sends no breakdown, and has no committed column without one', () => {
    expect(memoryView(base({ usedBytes: 1, totalBytes: 2 }))).toBeNull();
    const view = memoryView(base({ usedBytes: 4 * GB, totalBytes: 8 * GB, uses: [{ kind: 'app', name: 'node', processes: 3, ramBytes: 5 * GB }] }))!;
    expect(view.rows.map((r) => [r.label, r.committedBytes])).toEqual([['Node.js', null]]);
    expect(view.ram.system).toBe(0);
  });

  it('names programs as people know them', () => {
    expect(programLabel('msedgewebview2')).toBe('Edge WebView (used by apps)');
    expect(programLabel('TwistedVanworld')).toBe('TwistedVanworld');
  });
});

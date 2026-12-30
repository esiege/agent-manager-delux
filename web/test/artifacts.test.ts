import { describe, expect, it } from 'vitest';
import type { ArtifactRow } from '@agent-manager-delux/shared';
import { filterArtifacts, NO_PROJECT, projectCounts } from '../src/lib/artifacts';

const row = (id: string, extra: Partial<ArtifactRow> = {}): ArtifactRow => ({
  id, url: `https://claude.ai/artifact/${id}`, keys: [id], title: id, description: null, project: 'Game', machine: 'pc', agentId: null, agentName: null, loop: null,
  publishes: ['1'], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', mentions: [], ...extra,
});

describe('the Artifacts tab', () => {
  const all = [row('guide1', { title: 'Field Guide', loop: 'Task loop' }), row('gone11', { deletedAt: 'x' }), row('hid111', { hiddenAt: 'x' }), row('loose1', { project: null })];
  const ids = (f: Partial<Parameters<typeof filterArtifacts>[1]>) => filterArtifacts(all, { project: null, search: '', showHidden: false, ...f }).map((a) => a.id);

  it('leaves out hidden and deleted ones unless asked, and filters by project and words', () => {
    expect(ids({})).toEqual(['guide1', 'loose1']);
    expect(ids({ showHidden: true })).toHaveLength(4);
    expect(ids({ project: NO_PROJECT })).toEqual(['loose1']);
    expect(ids({ search: 'task FIELD' })).toEqual(['guide1']);
  });

  it('counts what each project lists', () => {
    expect(projectCounts(all, false)).toEqual([{ project: NO_PROJECT, count: 1 }, { project: 'Game', count: 1 }]);
  });
});

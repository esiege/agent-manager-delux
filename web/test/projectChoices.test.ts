import type { KnownProject } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { projectChoices } from '../src/hooks/useKnownProjects';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const known = (project: string, firstSeen: string): KnownProject => ({ project, firstSeen, lastSeen: firstSeen, machines: ['pc'] });

describe('project dropdown choices', () => {
  it('puts projects first seen this week on top, each project once', () => {
    const seen = [known('IdleFlower', '2026-12-24T07:00:00Z'), known('Game', '2026-12-01T00:00:00Z')];
    expect(projectChoices(['App', 'Game', 'idleflower'], seen, NOW)).toEqual([
      { group: 'New this week', items: ['idleflower'] },
      { group: 'Other projects', items: ['App', 'Game'] },
    ]);
  });

  it('is a plain list when none, or every one, is new', () => {
    expect(projectChoices(['App', 'Game'], [known('Game', '2026-12-01T00:00:00Z')], NOW)).toEqual(['App', 'Game']);
    expect(projectChoices(['Game'], [known('Game', '2026-12-24T00:00:00Z')], NOW)).toEqual(['Game']);
  });
});

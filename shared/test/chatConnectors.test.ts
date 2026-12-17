import { describe, expect, it } from 'vitest';
import { chatChanges, chatChangesIn, type ChatState } from '../src';

const state: ChatState = { project: 'Game', agents: [], loops: [], tasks: [], feedback: [] };

describe('a chat proposing connectors', () => {
  it('reads a connector block as a change for the project, or for every session', () => {
    const answer = [
      'Here is one.',
      '[[change:connector]]',
      '{"kind": "skill", "name": "run-tests", "description": "Use when running the tests", "body": "npm test"}',
      '[[/change]]',
      '[[change:connector]]',
      '{"kind": "mcp", "name": "figma", "url": "https://mcp.figma.com/mcp", "forProject": false}',
      '[[/change]]',
      '[[change:connector]]',
      '{"kind": "plugin", "name": "bad name!"}',
      '[[/change]]',
    ].join('\n');
    const { text, changes: found } = chatChangesIn(answer);
    expect(text).toBe('Here is one.');
    const { changes, problems } = chatChanges(found, state, { connectors: true }, () => 'id');
    expect(changes).toEqual([
      expect.objectContaining({ kind: 'connector', project: 'Game', spec: expect.objectContaining({ kind: 'skill', name: 'run-tests' }) }),
      expect.objectContaining({ kind: 'connector', project: null, spec: { kind: 'mcp', name: 'figma', transport: 'http', url: 'https://mcp.figma.com/mcp' } }),
    ]);
    expect(problems).toHaveLength(1);
    // Off: nothing.
    expect(chatChanges(found, state, {}, () => 'id').changes).toEqual([]);
  });
});

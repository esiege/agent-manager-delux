import { describe, expect, it } from 'vitest';
import { isCorrection } from '../src/connectors';

describe('isCorrection', () => {
  it('spots a prompt that pushes back on the last request', () => {
    for (const p of ['no, the other file', 'Nope', "That's wrong", "it didn't work", 'still broken after that', 'you broke the menu', 'Revert that', 'why did you delete it?', 'I said blue', 'try again'])
      expect(isCorrection(p), p).toBe(true);
  });

  it('leaves a new ask alone', () => {
    for (const p of ['now add a door', 'Notes: the boss needs a second phase', 'deploy', 'make the knowledge base searchable', null, ''])
      expect(isCorrection(p), String(p)).toBe(false);
  });
});

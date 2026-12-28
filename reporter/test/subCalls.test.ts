import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { subCallsOutput } from '../src/subCalls';

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'sub-calls-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const call = (agent: string | undefined, limit = 30) => subCallsOutput(JSON.stringify({ session_id: 's', hook_event_name: 'PostToolUse', ...(agent ? { agent_id: agent } : {}) }), limit, dir);

it('tells a sub-agent near its limit, at it, and every ten calls past it', () => {
  const told: [number, string][] = [];
  for (let n = 1; n <= 45; n++) {
    const out = call('a');
    if (out) told.push([n, JSON.parse(out).hookSpecificOutput.additionalContext]);
  }
  expect(told.map(([n]) => n)).toEqual([20, 30, 40]);
  expect(told[0]![1]).toContain('10 tool calls left of 30');
  expect(told[1]![1]).toContain('Finish now');
});

it('counts each sub-agent apart, and never the main session', () => {
  for (let n = 0; n < 19; n++) call('a');
  expect(call('b')).toBeNull();
  for (let n = 0; n < 50; n++) expect(call(undefined)).toBeNull();
  expect(call('a')).not.toBeNull();
});

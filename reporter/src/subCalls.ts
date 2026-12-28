// agentctl sub-calls <limit>: the hook that counts a sub-agent's tool calls, in the settings file of
// a loop with a limit on them (loopRunSettings.ts). Near the limit and past it, the sub-agent reads a
// note telling it to write its notes and finish. It holds up every tool call of the loop's session,
// so it's quick, and it never fails a call.

import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { subCallsNote } from '@agent-manager-delux/shared';

const KEEP_MS = 3 * 86_400_000;

function told(file: string): number {
  try {
    return Number(readFileSync(file, 'utf8')) || 0;
  } catch {
    return 0;
  }
}

function sweep(dir: string, now: number): void {
  for (const n of readdirSync(dir)) {
    try {
      if (now - statSync(join(dir, n)).mtimeMs > KEEP_MS) rmSync(join(dir, n));
    } catch {
      // Another hook took it.
    }
  }
}

/** Counts this call and gives what the hook prints, or null. The main session's own calls don't count. */
export function subCallsOutput(raw: string, limit: number, dir: string, now = Date.now()): string | null {
  const input = JSON.parse(raw) as { agent_id?: unknown; session_id?: unknown; hook_event_name?: unknown };
  if (typeof input.agent_id !== 'string' || !Number.isInteger(limit) || limit <= 0) return null;
  const name = `${String(input.session_id ?? '')}-${input.agent_id}`.replace(/[^\w-]/g, '').slice(0, 150);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  // A byte a call: calls that end together can't lose one.
  appendFileSync(file, '.');
  const calls = statSync(file).size;
  if (calls === 1) sweep(dir, now);
  const note = subCallsNote(calls, limit, told(`${file}.told`));
  if (!note) return null;
  writeFileSync(`${file}.told`, String(calls));
  return JSON.stringify({ hookSpecificOutput: { hookEventName: typeof input.hook_event_name === 'string' ? input.hook_event_name : 'PostToolUse', additionalContext: note } });
}

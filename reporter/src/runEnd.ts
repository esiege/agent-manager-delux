// A loop's run ends with its request: the agent's final message says what the run did in a line of
// its own, "Run: <what it did>", or "Idle: <why>" when there was nothing to do. The Stop hook sends
// that line as the run's end, so the agent doesn't spend a whole request on `agentctl loop end`.

import { LIMITS, type LoopRunEnd } from '@agent-manager-delux/shared';

/**
 * "Run: ..." or "Idle: ...", capitalised, at the start of a line, bold or not. Never a list item:
 * a "How to check" list can hold a "- Run: npm test".
 */
const END_LINE = /^(?:\*\*|__)?(Run|Idle)(?:\*\*|__)?:(?:\*\*|__)?\s*(.*)$/;

/** The run's end in a final message: its last "Run:" or "Idle:" line outside code blocks; null when it has none. */
export function runEndFrom(message: string | undefined): LoopRunEnd | null {
  if (!message) return null;
  let found: LoopRunEnd | null = null;
  let fenced = false;
  for (const raw of message.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    const m = fenced ? null : END_LINE.exec(line);
    if (!m) continue;
    const idle = m[1] === 'Idle';
    const note = m[2]!.replace(/(?:\*\*|__)\s*$/, '').trim();
    if (!note && !idle) continue;
    found = { note: (note || 'Nothing to do').slice(0, LIMITS.loopNoteLength), idle };
  }
  return found;
}

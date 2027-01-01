// What a session does with a message the person sent it, for the page to show while it works
// (shared/src/live.ts). The heartbeat posts the message into the session, then follows the
// session's transcript from there. A working session's tools can hold anything, so only what each
// was for is sent ("Editing app.ts"): never a command, what a file holds or what came back.
// The transcript's format is Claude Code's own and changes: anything unexpected is passed over.

import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { CHAT_STEP_LIMITS, LIVE_MS, type AgentMessage, type ChatStep, type LiveInput } from '@agent-manager-delux/shared';
import type { Config } from './config';
import { logLine } from './files';
import { toolDoing } from './review';
import { post } from './send';
import { readContext } from './sessions';

const LOOK_MS = 1000;
/** A turn that ended stays followed this long: a hook can send the session on. */
const SETTLE_MS = 5000;
const READ_BYTES = 8 * 1024 * 1024;

const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const baseName = (v: unknown) => str(v).split(/[\\/]/).filter(Boolean).at(-1) ?? '';

/** A working session's tool call in a few words, without what it was given. */
export function sessionDoing(name: unknown, input: Record<string, unknown>): string {
  const tool = str(name);
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return cut(str(input.description), 100) || 'Running a command';
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
      return `${tool === 'Write' ? 'Writing' : 'Editing'} ${cut(baseName(input.file_path ?? input.notebook_path), 60) || 'a file'}`;
    case 'Agent':
    case 'Task':
      return str(input.description) ? `Sub-agent: ${cut(str(input.description), 80)}` : 'Running a sub-agent';
    case 'Read':
      return toolDoing(name, input);
    case 'Grep':
    case 'Glob':
      return 'Searching the files';
    default:
      return tool ? `Using ${cut(tool.split('__').at(-1)!, 60)}` : 'Working';
  }
}

export interface LiveState {
  /** The session has read the message. */
  read: boolean;
  /** Its turn is over. */
  ended: boolean;
  text: string;
  doing: string | null;
  steps: ChatStep[];
}

/** Reads a transcript's lines from a message on: what the session thought, did and wrote since. */
export function liveReader(message: string): { add(line: string): void; state: LiveState } {
  // As it stands inside the line: Claude Code may put words before it.
  const needle = JSON.stringify(message).slice(1, -1);
  const state: LiveState = { read: false, ended: false, text: '', doing: null, steps: [] };
  const calls = new Map<string, ChatStep>();
  let next = 0;
  const step = (s: Omit<ChatStep, 'n'>): ChatStep => {
    const made = { n: next++, ...s };
    state.steps.push(made);
    if (state.steps.length > CHAT_STEP_LIMITS.steps) state.steps.shift();
    return made;
  };
  /** What it wrote before going on is a step; the last is the answer so far. */
  const wroteBefore = () => {
    if (state.text) step({ kind: 'note', title: 'Wrote', detail: cut(state.text, CHAT_STEP_LIMITS.detail) });
    state.text = '';
  };
  type Block = { type?: string; text?: unknown; thinking?: unknown; id?: unknown; name?: unknown; input?: Record<string, unknown>; tool_use_id?: unknown };
  return {
    state,
    add(raw) {
      if (!state.read) {
        // Queued isn't read: it's there when the session's own line has it.
        if (raw.includes(needle) && !raw.includes('"queue-operation"') && !raw.includes('"tool_result"')) {
          state.read = true;
          state.doing = 'Thinking';
        }
        return;
      }
      if (!raw.includes('"assistant"') && !raw.includes('"user"')) return;
      let line: { type?: string; isSidechain?: boolean; message?: { content?: Block[] | string; stop_reason?: unknown } };
      try {
        line = JSON.parse(raw) as typeof line;
      } catch {
        return;
      }
      if (line.isSidechain) return;
      const content = Array.isArray(line.message?.content) ? line.message.content : [];
      if (line.type === 'user') {
        for (const b of content) {
          if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
            const call = calls.get(b.tool_use_id);
            if (call) call.result = '';
            state.doing = 'Thinking';
          } else if (b.type === 'text' && str(b.text).startsWith('[Request interrupted')) state.ended = true;
        }
        return;
      }
      if (line.type !== 'assistant') return;
      for (const b of content) {
        if (b.type === 'thinking') {
          wroteBefore();
          step({ kind: 'thinking', title: 'Thinking', detail: cut(str(b.thinking), CHAT_STEP_LIMITS.detail) });
        } else if (b.type === 'text' && str(b.text)) {
          wroteBefore();
          state.text = str(b.text);
          state.doing = null;
        } else if (b.type === 'tool_use') {
          wroteBefore();
          const doing = sessionDoing(b.name, b.input ?? {});
          const made = step({ kind: 'tool', title: doing, detail: '', result: null, brief: true });
          if (typeof b.id === 'string') calls.set(b.id, made);
          state.doing = doing;
        }
      }
      state.ended = line.message?.stop_reason === 'end_turn';
    },
  };
}

/** Where a session's transcript is now, and how long: a message posted after this is found past it. */
export function transcriptAt(sessionId: string): { file: string; offset: number } | null {
  const file = readContext(sessionId).usagePath;
  if (!file) return null;
  try {
    return { file, offset: statSync(file).size };
  } catch {
    return null;
  }
}

/** Follows a delivered message's session and tells the manager what it does, until the manager no longer asks. Never throws. */
export async function followLive(
  config: Config,
  m: Pick<AgentMessage, 'id'>,
  message: string,
  from: { file: string; offset: number },
  send: (body: LiveInput) => Promise<{ ok?: boolean }> = (body) => post(config, '/messages/live', body, 10_000),
  times: { lookMs: number; settleMs: number; forMs: number } = { lookMs: LOOK_MS, settleMs: SETTLE_MS, forMs: LIVE_MS },
): Promise<void> {
  const reader = liveReader(message);
  const { state } = reader;
  const until = Date.now() + times.forMs;
  const decoder = new StringDecoder('utf8');
  let offset = from.offset;
  let rest = '';
  let sent = '';
  let endedAt: number | null = null;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, times.lookMs));
    try {
      const bytes = readFrom(from.file, offset);
      if (bytes.length) {
        offset += bytes.length;
        const lines = (rest + decoder.write(bytes)).split('\n');
        rest = lines.pop() ?? '';
        lines.forEach((l) => l && reader.add(l));
        endedAt = null;
      }
    } catch {
      return; // The transcript is gone.
    }
    if (!state.read) continue;
    if (state.ended) endedAt ??= Date.now();
    const done = endedAt !== null && Date.now() - endedAt >= times.settleMs;
    const body: LiveInput = { id: m.id, machine: config.machine, text: state.text, doing: state.ended ? null : state.doing, steps: state.steps, ...(done ? { done: true } : {}) };
    const now = JSON.stringify(body);
    if (now === sent) continue;
    try {
      const res = await send(body);
      sent = now;
      if (res.ok === false || done) return;
    } catch (e) {
      logLine(`live: ${(e as Error).message}`);
      // An older manager doesn't know it, or the message is gone.
      if ((e as { status?: number }).status === 404) return;
    }
  }
}

function readFrom(file: string, offset: number): Buffer {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(READ_BYTES, Math.max(0, fstatSync(fd).size - offset)));
    return buf.subarray(0, readSync(fd, buf, 0, buf.length, offset));
  } finally {
    closeSync(fd);
  }
}

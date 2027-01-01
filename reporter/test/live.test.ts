import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LiveInput } from '@agent-manager-delux/shared';
import type { Config } from '../src/config';
import { followLive, liveReader, sessionDoing } from '../src/live';

const MESSAGE = 'A comment from "esiege" on T-1:\n\nMake it blue?\n\n(Sent from Agent Manager Delux by esiege)';
const user = (content: unknown, more = {}) => JSON.stringify({ type: 'user', message: { role: 'user', content }, ...more });
const said = (block: object, stop: string | null = 'tool_use', more = {}) => JSON.stringify({ type: 'assistant', message: { content: [block], stop_reason: stop }, ...more });
const delivered = user(`Another Claude session sent a message:\n${MESSAGE}`, { isMeta: true });
const queued = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: MESSAGE });

describe('liveReader', () => {
  it('starts where the session reads the message, not where it was queued or quoted', () => {
    const r = liveReader(MESSAGE);
    [queued, said({ type: 'text', text: 'Other work' }), user([{ type: 'tool_result', tool_use_id: 'x', content: MESSAGE }])].forEach(r.add);
    expect(r.state).toMatchObject({ read: false, steps: [], text: '' });
    r.add(delivered);
    expect(r.state).toMatchObject({ read: true, doing: 'Thinking' });
  });

  it('gives its thinking, what each tool was for, and what it wrote', () => {
    const r = liveReader(MESSAGE);
    [
      delivered,
      said({ type: 'thinking', thinking: 'The button is red.' }),
      said({ type: 'text', text: 'Looking at it.' }),
      said({ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'curl -H "key: hunter2"', description: 'Check the page' } }),
      user([{ type: 'tool_result', tool_use_id: 't1', content: 'private output' }]),
      said({ type: 'text', text: 'A sub-agent said this' }, 'end_turn', { isSidechain: true }),
      'not json with "assistant"',
      said({ type: 'text', text: 'It is blue now.' }, 'end_turn'),
    ].forEach(r.add);
    expect(r.state.steps).toEqual([
      { n: 0, kind: 'thinking', title: 'Thinking', detail: 'The button is red.' },
      { n: 1, kind: 'note', title: 'Wrote', detail: 'Looking at it.' },
      { n: 2, kind: 'tool', title: 'Check the page', detail: '', result: '', brief: true },
    ]);
    expect(r.state).toMatchObject({ text: 'It is blue now.', ended: true });
    expect(JSON.stringify(r.state)).not.toMatch(/hunter2|private output/);
  });

  it('ends when the person interrupts', () => {
    const r = liveReader(MESSAGE);
    [delivered, user([{ type: 'text', text: '[Request interrupted by user]' }])].forEach(r.add);
    expect(r.state.ended).toBe(true);
  });

  it('names a tool without what it was given', () => {
    expect(sessionDoing('PowerShell', { command: 'secret' })).toBe('Running a command');
    expect(sessionDoing('Edit', { file_path: 'C:\\x\\app.ts', new_string: 'secret' })).toBe('Editing app.ts');
    expect(sessionDoing('mcp__chrome__navigate', { url: 'secret' })).toBe('Using navigate');
    expect(sessionDoing('Grep', { pattern: 'secret' })).toBe('Searching the files');
  });
});

describe('followLive', () => {
  const dir = mkdtempSync(join(tmpdir(), 'am-live-'));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const config = { machine: 'pc' } as Config;
  const times = { lookMs: 5, settleMs: 30, forMs: 5000 };

  it('sends what comes after the message, then that the turn is over', async () => {
    const file = join(dir, 't.jsonl');
    writeFileSync(file, `${said({ type: 'text', text: 'Old' })}\n`);
    const sent: LiveInput[] = [];
    const following = followLive(config, { id: 'm1' }, MESSAGE, { file, offset: statSync(file).size }, async (b) => (sent.push(b), { ok: true }), times);
    const last = said({ type: 'text', text: 'Blåbær.' }, 'end_turn');
    appendFileSync(file, `${delivered}\n${last.slice(0, 20)}`);
    await new Promise((r) => setTimeout(r, 40));
    appendFileSync(file, `${last.slice(20)}\n`);
    await following;
    expect(sent[0]).toMatchObject({ id: 'm1', machine: 'pc', text: '' });
    expect(sent.at(-1)).toMatchObject({ text: 'Blåbær.', done: true });
    expect(sent.filter((b) => b.done)).toHaveLength(1);
  });

  it('stops once the manager no longer asks', async () => {
    const again = mkdtempSync(join(tmpdir(), 'am-live-'));
    const file = join(again, 't.jsonl');
    writeFileSync(file, `${delivered}\n`);
    let calls = 0;
    await followLive(config, { id: 'm1' }, MESSAGE, { file, offset: 0 }, async () => (calls++, { ok: false }), times);
    expect(calls).toBe(1);
    rmSync(again, { recursive: true, force: true });
  });
});

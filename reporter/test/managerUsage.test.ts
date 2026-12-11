import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentctlCalls, instructionsTokens, managerSection, tokensOf } from '../src/managerUsage';
import { scanUsage } from '../src/transcript';

const AGENTCTL = 'node "$HOME/.agent-manager/agentctl.js"';

describe('agentctl calls in a shell command', () => {
  it('names each call, with the second word where it says what it does', () => {
    expect(agentctlCalls(`${AGENTCTL} story "T-1: thing" --type feature`).calls.map((c) => c.source)).toEqual(['story']);
    expect(agentctlCalls(`${AGENTCTL} loop run "Boss loop" --every 20m`).calls[0]!.source).toBe('loop run');
    expect(agentctlCalls(`${AGENTCTL} loop job queue Build --lock build`).calls[0]!.source).toBe('loop job');
    expect(agentctlCalls(`${AGENTCTL} feedback ask "Title" --body "x"`).calls[0]!.source).toBe('feedback ask');
    expect(agentctlCalls(`${AGENTCTL} feedback 3ec2c162-a76b-434a-a73c-8322e5b1a3a5`).calls[0]!.source).toBe('feedback read');
    expect(agentctlCalls(`${AGENTCTL} feedback ad9ae1d9-8de9-4ceb-9b69-f0b525beaa95`).calls[0]!.source).toBe('feedback read');
    expect(agentctlCalls(`${AGENTCTL} release "1.2.3" --url x`).calls[0]!.source).toBe('release');
    expect(agentctlCalls(`${AGENTCTL} release plan`).calls[0]!.source).toBe('release plan');
    expect(agentctlCalls('agentctl done "- did it"').calls[0]!.source).toBe('done');
    expect(agentctlCalls(`& node "$env:USERPROFILE/.agent-manager/agentctl.js" status "Building"`).calls[0]!.source).toBe('status');
  });

  it("finds several, and says when the output is agentctl's alone", () => {
    const two = agentctlCalls(`cd /c/repo && ${AGENTCTL} story "x; y" --type bugfix; ${AGENTCTL} feedback status abc planning 2>&1 | tail -3`);
    expect(two.calls.map((c) => c.source)).toEqual(['story', 'feedback status']);
    expect(two.only).toBe(true);
    // A semicolon inside quotes doesn't split the command.
    expect(two.calls[0]!.chars).toBe(`${AGENTCTL} story "x; y" --type bugfix`.length);
    const mixed = agentctlCalls(`npm test && ${AGENTCTL} done "- tests pass"`);
    expect(mixed.calls).toHaveLength(1);
    expect(mixed.only).toBe(false);
  });

  it('ignores mentions that are not calls', () => {
    expect(agentctlCalls('cat reporter/src/agentctl.ts').calls).toEqual([]);
    expect(agentctlCalls('grep -n "agentctl story" README.md').calls).toEqual([]);
    expect(agentctlCalls('git commit -m "agentctl done now counts"').calls).toEqual([]);
  });
});

describe('the CLAUDE.md section', () => {
  const md = '# Mine\n\nHello\n\n## Agent Manager Delux\n- When you start...\n- When you finish...\n\n## Other\nNot it\n';

  it('is cut from its heading to the next', () => {
    expect(managerSection(md)).toBe('## Agent Manager Delux\n- When you start...\n- When you finish...');
    expect(managerSection('## Agent Manager\nold name')).toBe('## Agent Manager\nold name');
    expect(managerSection('# Nothing here')).toBe('');
  });

  it("adds up the user's and the project's", () => {
    const home = mkdtempSync(join(tmpdir(), 'am-home-'));
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'CLAUDE.md'), md);
    const project = join(home, 'repo');
    mkdirSync(join(project, 'sub'), { recursive: true });
    writeFileSync(join(project, 'CLAUDE.md'), md);
    const one = tokensOf(managerSection(md).length);
    expect(instructionsTokens(join(project, 'sub'), home)).toBe(one * 2);
    expect(instructionsTokens(undefined, join(home, 'nobody'))).toBe(0);
  });
});

/** Transcript lines, as Claude Code writes them: one per content block, each with its message's usage. */
const usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 1000 };
const assistant = (id: string, content: unknown[]) => JSON.stringify({ type: 'assistant', message: { id, model: 'claude-opus-5-5', usage, content } });
const bash = (id: string, toolId: string, command: string) => assistant(id, [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command } }]);
const result = (toolId: string, text: string) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: toolId, content: text }] } });
const prompt = (text: string) => JSON.stringify({ type: 'user', message: { content: text } });
const lines = (...l: string[]) => `${l.join('\n')}\n`;

describe('manager usage in a transcript', () => {
  const story = `${AGENTCTL} story "T-1: a thing" --type feature`;
  const printed = 'Story set for pc-1 (feature): https://manager.test/agents/detail?id=x';

  it('counts the section per request, and each call: written, printed, and read again', () => {
    const text = lines(
      prompt('do the thing'),
      assistant('m1', [{ type: 'text', text: 'On it.' }]),
      bash('m1', 't1', story),
      result('t1', printed),
      assistant('m2', [{ type: 'text', text: 'Done.' }]),
      assistant('m3', [{ type: 'text', text: 'Still done.' }]),
    );
    const scan = scanUsage(text, false, { sectionTokens: 500, carry: {} });
    const m = scan.manager!.usage!;
    expect(m.model).toBe('claude-opus-5-5');
    expect(m.requests).toBe(3);
    const written = tokensOf(story.length);
    const added = tokensOf(printed.length);
    expect(m.sources).toContainEqual({ source: 'instructions', calls: 0, written: 0, added: 0, reread: 1500 });
    // m2 and m3 each read the command line and its output again. m1 ran nothing but agentctl, so
    // m2 was made only to carry on after it: what it read beyond the manager's text is extra too.
    expect(m.sources).toContainEqual({ source: 'story', calls: 1, written, added, reread: 2 * (written + added), extraRequests: 1, extraTokens: 1010 - 500 - (written + added) });
    expect(scan.manager!.carry).toEqual({ story: written + added });
    expect(scan.manager!.step).toEqual({ id: 'm3', sources: [], other: false });
  });

  it('carries on into the next read, until the session is compacted', () => {
    const next = lines(assistant('m4', [{ type: 'text', text: 'Hi' }]), JSON.stringify({ type: 'system', subtype: 'compact_boundary' }), assistant('m5', [{ type: 'text', text: 'Hi' }]));
    const m = scanUsage(next, false, { sectionTokens: 0, carry: { story: 40 } }).manager!;
    expect(m.usage!.sources).toEqual([{ source: 'story', calls: 0, written: 0, added: 0, reread: 40 }]);
    expect(m.carry).toEqual({});
  });

  it("doesn't count output that isn't agentctl's alone, or sub-agents' lines", () => {
    const text = lines(
      bash('m1', 't1', `npm test && ${AGENTCTL} done "- tests pass"`),
      result('t1', 'x'.repeat(4000)),
      JSON.stringify({ type: 'assistant', isSidechain: true, message: { id: 's1', model: 'claude-opus-5-5', usage, content: [{ type: 'tool_use', id: 's', name: 'Bash', input: { command: story } }] } }),
    );
    const m = scanUsage(text, false, { sectionTokens: 0, carry: {} }).manager!.usage!;
    expect(m.requests).toBe(1);
    expect(m.sources).toEqual([{ source: 'done', calls: 1, written: tokensOf(`${AGENTCTL} done "- tests pass"`.length), added: 0, reread: 0 }]);
  });

  it('finds what loop run printed in a command that ran other things too', () => {
    const printed = `Loop "Boss loop", run 12: https://manager.test/loops?id=x\n\nInstructions (revision 3):\n----\n${'Do the boss pass. '.repeat(200)}\n----\n\nWhen the run is done:\n  agentctl loop end "<one line: what this run did>"      (add --idle if there was nothing to do)`;
    const json = `{"id":"${'a'.repeat(32)}","runId":"r1","instructions":"${'x'.repeat(800)}","warnings":[]}`;
    const text = lines(
      bash('m1', 't1', `${AGENTCTL} loop run "Boss loop" --every 20m; cat .boss/firing.json`),
      result('t1', `${printed}\n{"firing": true, "${'y'.repeat(3000)}": 1}`),
      bash('m2', 't2', `${AGENTCTL} loop run "Boss loop" --json && git status`),
      result('t2', `${json}\nOn branch main`),
    );
    const m = scanUsage(text, false, { sectionTokens: 0, carry: {} }).manager!.usage!;
    expect(m.sources.find((s) => s.source === 'loop run')).toMatchObject({ calls: 2, added: tokensOf(printed.length) + tokensOf(json.length) });
  });

  it('finds what loop run prints now, ending with the Run: line it asks for', () => {
    const printed = `Loop "Boss loop", run 13: https://manager.test/loops?id=x\n\nInstructions (revision 3):\n----\n${'Do the boss pass. '.repeat(50)}\n----\n\nWhen the run is done, end your final message with a line of its own (it ends the run: no loop end call needed):\n  Run: <one line: what this run did>      (or Idle: <why>, if there was nothing to do)`;
    const text = lines(bash('m1', 't1', `${AGENTCTL} loop run "Boss loop" --every 20m; git status`), result('t1', `${printed}\nOn branch main`));
    const m = scanUsage(text, false, { sectionTokens: 0, carry: {} }).manager!.usage!;
    expect(m.sources.find((s) => s.source === 'loop run')).toMatchObject({ calls: 1, added: tokensOf(printed.length) });
  });

  it("counts a request as extra only when the one before it ran nothing but agentctl, even across reads", () => {
    const read = (u: number) => ({ input_tokens: 0, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: u });
    const at = (id: string, u: number, content: unknown[]) => JSON.stringify({ type: 'assistant', message: { id, model: 'claude-opus-5-5', usage: read(u), content } });
    const tool = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
    const first = lines(
      prompt('go'),
      // agentctl alongside another tool: the next request was coming anyway.
      at('m1', 50_000, [tool('t1', 'Bash', { command: story }), tool('t2', 'Read', { file_path: 'a.ts' })]),
      result('t1', printed),
      at('m2', 60_000, [tool('t3', 'Bash', { command: `npm test && ${AGENTCTL} done "- x"` })]),
      result('t3', 'ok'),
      // Two calls on their own, in parallel: one extra request, under the last.
      at('m3', 70_000, [tool('t4', 'Bash', { command: `${AGENTCTL} loop status "Tests"` })]),
      at('m3', 70_000, [tool('t5', 'PowerShell', { command: `${AGENTCTL} done "- y"` })]),
      result('t4', 'ok'),
      result('t5', 'Reported'),
    );
    const one = scanUsage(first, false, { sectionTokens: 0, carry: {} }).manager!;
    expect(one.usage!.sources.some((s) => s.extraRequests)).toBe(false);
    expect(one.step).toEqual({ id: 'm3', sources: ['loop status', 'done'], other: false });
    // The next read starts with the rest of m3's lines, the same request, then the one it called for.
    const second = lines(at('m3', 70_000, [{ type: 'text', text: 'Reporting.' }]), at('m4', 80_000, [{ type: 'text', text: 'All done.' }]));
    const two = scanUsage(second, false, { sectionTokens: 0, carry: one.carry, step: one.step }).manager!;
    const carried = Object.values(one.carry).reduce((a, b) => a + b, 0);
    expect(two.usage!.requests).toBe(1);
    expect(two.usage!.sources.find((s) => s.source === 'done')).toMatchObject({ extraRequests: 1, extraTokens: 80_000 - carried });
    expect(two.usage!.sources.find((s) => s.source === 'loop status')?.extraRequests).toBeUndefined();
    // After a compaction, the next request is its own.
    const three = scanUsage(lines(JSON.stringify({ type: 'system', subtype: 'compact_boundary' }), at('m5', 9_000, [])), false, { sectionTokens: 0, carry: {}, step: { id: 'm4', sources: ['done'], other: false } }).manager!;
    expect(three.usage!.sources.some((s) => s.extraRequests)).toBe(false);
  });

  it('is left out unless asked for, and for sub-agents', () => {
    const text = lines(bash('m1', 't1', story));
    expect(scanUsage(text).manager).toBeUndefined();
    expect(scanUsage(text, true, { sectionTokens: 10, carry: {} }).manager).toBeUndefined();
    expect(scanUsage(lines(prompt('hi')), false, { sectionTokens: 10, carry: {} }).manager).toEqual({ usage: null, carry: {}, step: null });
  });
});

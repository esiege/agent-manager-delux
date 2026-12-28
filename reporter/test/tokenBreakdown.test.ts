import { addBreakdowns, sourceTokens, tokensFrom, totalTokens } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import { programOf, scanBreakdown, split, startState, toolSource, type BreakdownState } from '../src/tokenBreakdown';
import { tokenEvidence } from '../src/review';
import { scanUsage } from '../src/transcript';

const T0 = Date.parse('2026-12-28T10:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const MODEL = 'claude-opus-5-6';
const said = (id: string, min: number, u: { fresh: number; reads: number; out: number; thinking?: number; hour?: boolean; model?: string }, content: unknown[]) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at(min),
    effort: 'medium',
    message: {
      id,
      model: u.model ?? MODEL,
      content,
      usage: {
        input_tokens: 0,
        cache_creation_input_tokens: u.fresh,
        cache_read_input_tokens: u.reads,
        output_tokens: u.out,
        ...(u.hour ? { cache_creation: { ephemeral_1h_input_tokens: u.fresh } } : {}),
        output_tokens_details: { thinking_tokens: u.thinking ?? 0 },
      },
    },
  });
const prompt = (text: string, min: number) => JSON.stringify({ type: 'user', timestamp: at(min), message: { content: text } });
const result = (id: string, text: string, min: number) => JSON.stringify({ type: 'user', timestamp: at(min), message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
const use = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input });
const fresh = (): BreakdownState => ({ last: null, fresh: true, held: {}, waiting: [] });
const run = (lines: string[], state = fresh()) => {
  const r = scanBreakdown(lines, false, state);
  const parts = addBreakdowns([{ at: at(0), breakdown: r.breakdown }]);
  return { ...r, parts, of: (source: string) => parts.sources.find((s) => s.source === source) };
};

describe('what a session’s tokens were', () => {
  const lines = [
    prompt('x'.repeat(300), 0),
    // Two lines of one message: it counts once.
    said('m1', 0, { fresh: 20_000, reads: 10_000, out: 500, thinking: 200 }, [{ type: 'text', text: 'Reading it.' }]),
    said('m1', 0, { fresh: 20_000, reads: 10_000, out: 500, thinking: 200 }, [use('t1', 'Read', { file_path: 'C:/secret-folder/Boss.CPP' })]),
    result('t1', 'y'.repeat(9000), 1),
    said('m2', 1, { fresh: 4000, reads: 30_000, out: 100 }, [use('t2', 'Bash', { command: 'cd /x && TOKEN=hush git log --oneline' })]),
    result('t2', 'z'.repeat(900), 21),
    // Twenty minutes later the 5-minute cache is gone: all of it is written again.
    said('m3', 21, { fresh: 34_500, reads: 0, out: 50 }, [{ type: 'text', text: 'Done.' }]),
  ];

  it('adds up to the usage, and puts each part down to its cause', () => {
    const { parts, of, breakdown } = run(lines);
    const usage = scanUsage(lines.join('\n')).usage[0]!;
    expect(parts.tokens).toBe(totalTokens(usage));
    expect(parts.cacheReads).toBe(usage.cacheRead);
    expect(parts.bands.map((b) => b.requests)).toEqual([3, 0, 0, 0, 0]);
    expect(breakdown[0]).toMatchObject({ model: MODEL, effort: 'medium', requests: 3 });
    expect(of('thinking')!.written).toBe(200);
    // The first request: the prompt's own length, the rest is the start.
    expect(of('prompt:typed')!.added).toBe(100);
    expect(of('start:base')).toMatchObject({ added: 19_900, calls: 1 });
    // The file read is most of what joined the second request, and is read again... by none after it.
    expect(of('tool:Read:.cpp')).toMatchObject({ calls: 1 });
    expect(of('tool:Read:.cpp')!.largest).toBeGreaterThan(3000);
    expect(of('rebuild:expired')).toEqual({ source: 'rebuild:expired', calls: 1, written: 0, added: 34_000, reread: 0, largest: 34_000 });
    expect(of('tool:Bash:git log')!.calls).toBe(1);
  });

  it('names a tool, a program and a kind of file, and nothing more', () => {
    expect(JSON.stringify(run(lines).breakdown)).not.toMatch(/secret|hush|oneline|Boss/i);
    expect(programOf('S="C:/x/scratchpad"; cd "$S" && node build.mjs')).toBe('node');
    expect(programOf('node "$HOME/.agent-manager/agentctl.js" story "x"; npm test')).toBe('agentctl');
    expect(programOf('& "C:\\Tools\\UnrealEditor-Cmd.exe" Game.uproject')).toBe('unrealeditor-cmd');
    expect(programOf('"$TOOL" --key abc')).toBe('script');
    expect(programOf('"Password hunter2"; Get-Date')).toBe('script');
    expect(programOf('for f in *; do cat $f; done')).toBe('script');
    expect(programOf('$env:KEY = "abc"; Get-Content x')).toBe('get-content');
    expect(toolSource('mcp__claude-in-chrome__navigate', {})).toBe('tool:claude-in-chrome (MCP):navigate');
    expect(toolSource('Skill', { skill: 'engineering:debug' })).toBe('tool:Skill:engineering debug');
  });

  it('tells the causes of a rebuild apart', () => {
    const next = (u: Parameters<typeof said>[2], min: number) => run([...lines.slice(0, 3), result('t1', 'ok', min), said('n', min, u, [])]).parts.sources;
    expect(tokensFrom(next({ fresh: 30_100, reads: 0, out: 1, model: 'claude-sonnet-5-6' }, 1), 'rebuild:model')).toBe(30_000);
    expect(tokensFrom(next({ fresh: 20_100, reads: 10_000, out: 1 }, 1), 'rebuild:changed')).toBe(20_000);
    expect(tokensFrom(next({ fresh: 600, reads: 29_900, out: 1 }, 1), 'rebuild')).toBe(0);
    // A cache kept for an hour outlives twenty minutes.
    const hour = run([prompt('hi', 0), said('a', 0, { fresh: 30_000, reads: 0, out: 5, hour: true }, []), prompt('go', 20), said('b', 20, { fresh: 30_010, reads: 0, out: 5 }, [])]);
    expect(hour.of('rebuild:changed')!.added).toBe(30_000);
    const compact = run([...lines, JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: at(22) }), said('c', 22, { fresh: 9000, reads: 5000, out: 10 }, [])]);
    expect(compact.of('rebuild:compacted')).toMatchObject({ added: 9000, calls: 1 });
  });

  it('carries on from one read to the next', () => {
    const whole = run(lines);
    const a = run(lines.slice(0, 4));
    const b = run(lines.slice(4), JSON.parse(JSON.stringify(a.state)) as BreakdownState);
    expect(a.parts.tokens + b.parts.tokens).toBe(whole.parts.tokens);
    expect(b.of('rebuild:expired')!.added).toBe(34_000);
    expect(sourceTokens(b.of('tool:Read:.cpp')!)).toBeGreaterThan(3000);
  });

  it('does not take a session picked up again, or first counted midway, for a new one', () => {
    const state = startState(lines.join('\n'));
    expect(state.fresh).toBeUndefined();
    expect(run([prompt('go on', 60), said('r', 60, { fresh: 40_000, reads: 0, out: 5 }, [])], state).of('rebuild:resumed')!.added).toBeGreaterThan(39_000);
    const midway = run([prompt('go on', 1), said('r', 1, { fresh: 300, reads: 40_000, out: 5 }, [])], startState(lines.join('\n')));
    expect(tokensFrom(midway.parts.sources, 'rebuild')).toBe(0);
    expect(midway.of('other:earlier')!.reread).toBe(40_000);
  });

  it('splits whole numbers with none lost', () => {
    expect(split(10, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(10);
    expect(split(5, [0, 0])).toEqual([0, 0]);
  });
});

it('gives a token reviewer the files read most and the longest outputs', () => {
  const text = [
    said('m1', 0, { fresh: 1, reads: 0, out: 1 }, [use('t1', 'Read', { file_path: 'C:\\game\\docs\\plan.md' })]),
    result('t1', 'y'.repeat(9000), 1),
    said('m2', 0, { fresh: 1, reads: 0, out: 1 }, [use('t2', 'Bash', { command: './build.sh' })]),
    result('t2', 'z'.repeat(30_000), 1),
  ].join('\n');
  const out = tokenEvidence([text, text], 'C:\\game');
  expect(out).toContain('- docs/plan.md: 2 times in 2 sessions, about 6.0K tokens in all, the longest 3.0K tokens');
  expect(out).toContain('- Bash: ./build.sh: 2 times');
  expect(tokenEvidence([], 'C:\\game')).toBe('');
});

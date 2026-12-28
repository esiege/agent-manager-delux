import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskToEstimate, UnestimatedTasksResponse } from '@agent-manager-delux/shared';
import { runEstimate } from '../src/estimate';
import { askJev } from '../src/jev';

const task = (key: string): TaskToEstimate => ({ key, title: `Title of ${key}`, type: 'bugfix', group: null, status: 'new', excerpt: 'Doors stick.' });
const answer = (points: string, sure: number, level = 'heavy') =>
  new Response(
    JSON.stringify({
      model: 'jev-1.14.0',
      answers: { points: { type: 'choice', choice: points, confidence: sure }, levels: { type: 'choice', choice: level, confidence: 0.9 } },
      usage: { input_tokens: 380, output_tokens: 20 },
    }),
    { status: 200 },
  );

describe('asking Jev', () => {
  it('asks once a task, keeps answers it is sure of, and shares the tokens between the functions', async () => {
    const sent: { model: string; state: string; questions: Record<string, unknown> }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.typesafe.ai/v1/systemone');
      expect((init.headers as Record<string, string>).authorization).toBe('Bearer k');
      const body = JSON.parse(String(init.body)) as (typeof sent)[number];
      sent.push(body);
      return body.state.includes('T-1') ? answer('3', 0.8) : answer('5', 0.2);
    }) as unknown as typeof fetch;
    const r = await askJev('k', 'Game', [task('T-1'), task('T-2')], { points: true, levels: true }, fetcher);
    expect(sent).toHaveLength(2);
    expect(Object.keys(sent[0]!.questions)).toEqual(['points', 'levels']);
    expect(r.points).toEqual({ 'T-1': 3 });
    expect(r.levels).toEqual({ 'T-1': 'heavy', 'T-2': 'heavy' });
    expect(r.runs[0]).toMatchObject({ fn: 'points', by: 'jev', model: 'jev-1.14.0', asked: 2, decided: 1, tokens: 400 });
    expect(r.runs[0]!.confidence).toBeCloseTo(0.5);
    expect(r.runs[1]).toMatchObject({ fn: 'levels', decided: 2, tokens: 400 });
  });

  it("stops asking once its key isn't taken, and leaves every task", async () => {
    let asked = 0;
    const fetcher = (async () => (asked++, new Response('{}', { status: 401 }))) as unknown as typeof fetch;
    const r = await askJev(
      'bad',
      'Game',
      Array.from({ length: 30 }, (_, i) => task(`T-${i}`)),
      { points: true, levels: false },
      fetcher,
    );
    expect(asked).toBeLessThanOrEqual(4);
    expect(r).toMatchObject({ points: {}, runs: [{ asked: 30, decided: 0, confidence: null }] });
  });
});

describe('the estimator with Jev', () => {
  afterEach(() => vi.unstubAllGlobals());
  const config = { url: 'https://manager.test', key: 'k', machine: 'pc', messages: true };
  function manager(jev?: UnestimatedTasksResponse['jev']) {
    const posted: Record<string, { points?: unknown; levels?: unknown; runs?: { by: string; asked: number; tokens: number }[] }> = {};
    const jobs: UnestimatedTasksResponse[] = [{ project: 'Game', tasks: [task('T-1'), task('T-2')], remaining: 2, examples: [], ...(jev ? { jev } : {}) }];
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
      if (!init?.method || init.method === 'GET')
        return new Response(JSON.stringify(jobs.shift() ?? { project: 'Game', tasks: [], remaining: 0, examples: [] }), { status: 200 });
      const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
      posted[url.replace('https://manager.test/api/v1', '')] = body;
      return new Response(JSON.stringify({ ok: true, set: Object.keys((body.points as object) ?? {}), skipped: [], remaining: 0 }), { status: 200 });
    });
    return posted;
  }
  const on = { points: true, levels: true };
  const jevRun = {
    fn: 'points' as const,
    by: 'jev' as const,
    project: 'Game',
    model: 'jev-1.14.0',
    asked: 2,
    decided: 1,
    tokens: 800,
    seconds: 1,
    confidence: 0.6,
  };

  it('gives Claude only the tasks Jev left, and sends what each decided', async () => {
    const posted = manager(on);
    const prompts: string[] = [];
    await runEstimate(config, 'Game', {
      ask: async (p) => (prompts.push(p), { text: '{"T-2": 5}', tokens: 700, failed: null }),
      jev: { key: 'k', ask: async () => ({ points: { 'T-1': 3 }, levels: { 'T-1': 'light' }, runs: [jevRun] }) },
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain('Title of T-1');
    expect(posted['/tasks/points']).toMatchObject({ points: { 'T-1': 3, 'T-2': 5 }, levels: { 'T-1': 'light' } });
    expect(posted['/jev/runs']!.runs).toMatchObject([
      { by: 'jev', tokens: 800 },
      { by: 'claude', asked: 1, tokens: 700 },
    ]);
  });

  it('never asks Jev with no key on the PC, or with every switch off: Claude decides, and is measured', async () => {
    for (const [settings, key] of [
      [on, null],
      [undefined, 'k'],
    ] as const) {
      const posted = manager(settings);
      const asked = vi.fn();
      await runEstimate(config, 'Game', { ask: async () => ({ text: '{"T-1": 2, "T-2": 5}', tokens: 900, failed: null }), jev: { key, ask: asked } });
      expect(asked).not.toHaveBeenCalled();
      expect(posted['/tasks/points']).toMatchObject({ points: { 'T-1': 2, 'T-2': 5 } });
      expect(posted['/jev/runs']!.runs).toMatchObject([{ by: 'claude', asked: 2, tokens: 900 }]);
    }
  });
});

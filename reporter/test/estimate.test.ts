import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UnestimatedTasksResponse } from '@agent-manager-delux/shared';
import { estimatePrompt, estimateTaskProjects, parseEstimates, runEstimate } from '../src/estimate';
import { pointsFromDoc } from '../src/tasks';

const job = (keys: string[], remaining = keys.length): UnestimatedTasksResponse => ({
  project: 'Vanworld',
  tasks: keys.map((key) => ({ key, title: `Title of ${key}`, type: 'feature', group: null, status: 'new', excerpt: key === 'T-1' ? 'Snow on every roof.' : null })),
  remaining,
  examples: [{ key: 'T-9', title: 'Sized one', type: 'bugfix', points: 8 }],
});

describe('effort points from a task file', () => {
  it('reads an "Effort:" line and its other names, on the scale', () => {
    expect(pointsFromDoc('# Ice\n\nEffort: 3\n')).toBe(3);
    expect(pointsFromDoc('# Ice\n**Story points:** 4\n')).toBe(5);
    expect(pointsFromDoc('- Estimate: M\n')).toBe(3);
    expect(pointsFromDoc('- Points: 21 (huge)\n')).toBe(21);
    expect(pointsFromDoc('- Points: 34\n')).toBe(21);
    expect(pointsFromDoc('The effort here: lots.')).toBeNull();
  });
});

describe('guessing effort points', () => {
  afterEach(() => vi.unstubAllGlobals());
  const config = { url: 'https://manager.test', key: 'k', machine: 'pc', messages: true };

  /** The manager, as fetch sees it: the jobs in turn, and what is posted. */
  function manager(jobs: UnestimatedTasksResponse[]) {
    const posted: { path: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
      const path = url.replace('https://manager.test/api/v1', '');
      if (!init?.method || init.method === 'GET') return new Response(JSON.stringify(jobs.shift() ?? job([], 0)), { status: 200 });
      const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
      posted.push({ path, body });
      const set = Object.keys((body.points as Record<string, number>) ?? {});
      return new Response(JSON.stringify({ ok: true, test: false, project: 'Vanworld', set, skipped: [], remaining: jobs[0]?.remaining ?? 0 }), { status: 200 });
    });
    return posted;
  }

  it('asks with the scale, the examples and each task, and keeps only keys asked and points on the scale', () => {
    const prompt = estimatePrompt(job(['T-1', 'T-2']));
    expect(prompt).toContain('21: Massive: 100 hours or so');
    expect(prompt).toContain('T-9 | bugfix | Sized one = 8');
    expect(prompt).toContain('T-1 | feature | Title of T-1\n  Snow on every roof.');
    expect(parseEstimates('```json\n{"T-1": 3, "t-2": 4, "T-7": 2, "T-3": "big"}\n```', ['T-1', 'T-2', 'T-3'])).toEqual({ 'T-1': 3, 'T-2': 5 });
  });

  it('goes batch by batch, sends the guesses as guesses, and says how it went when the heartbeat started it', async () => {
    const posted = manager([job(['T-1', 'T-2'], 3), job(['T-3'], 1)]);
    const replies = ['{"T-1": 2, "T-2": 8}', '{"T-3": 1}'];
    const res = await runEstimate(config, 'Vanworld', { report: true, ask: async () => ({ text: replies.shift()!, failed: null }) });
    expect(res).toMatchObject({ set: 3, failed: null });
    expect(posted.map((p) => p.path)).toEqual(['/tasks/points', '/tasks/points', '/tasks/estimate-done']);
    expect(posted[0]!.body).toMatchObject({ project: 'Vanworld', points: { 'T-1': 2, 'T-2': 8 }, guessed: true });
    expect(posted[2]!.body).toEqual({ project: 'Vanworld', set: 3 });
  });

  it('stops on a reply with no points, and says why', async () => {
    const posted = manager([job(['T-1'])]);
    const res = await runEstimate(config, 'Vanworld', { report: true, ask: async () => ({ text: 'I cannot tell.', failed: null }) });
    expect(res.failed).toMatch(/no points/);
    expect(posted).toEqual([{ path: '/tasks/estimate-done', body: { project: 'Vanworld', set: 0, failed: res.failed } }]);
  });

  it("starts one for each of the heartbeat's orders, or says messages are off", async () => {
    const started: string[][] = [];
    await estimateTaskProjects(config, [{ project: 'Vanworld' }], async (args) => void started.push(args));
    expect(started).toEqual([['tasks', 'estimate', '--game', 'Vanworld', '--order']]);
    const posted = manager([]);
    await estimateTaskProjects({ ...config, messages: false }, [{ project: 'Vanworld' }], async () => undefined);
    expect(posted[0]).toMatchObject({ path: '/tasks/estimate-done', body: { project: 'Vanworld', set: 0 } });
  });
});

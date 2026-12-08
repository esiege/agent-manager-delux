import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  mergeUsage,
  loopAsks,
  reportTitle,
  effectiveState,
  INSTRUCTIONS_UPDATED,
  INSTRUCTIONS_VERSION,
  maskDeep,
  maskSecrets,
  readSystemUsage,
  validateHeartbeat,
  validateLoopRun,
  validateReport,
  cadenceFlag,
  formatCadence,
  parseCadence,
  workType,
} from '../src';

describe('validateReport', () => {
  const base = { agentId: 'pc/claude/1', kind: 'claude-code', machine: 'pc' };

  it('accepts the smallest report', () => {
    const r = validateReport(base);
    expect(r).toEqual({ ok: true, value: { ...base, details: {} }, warnings: [] });
  });

  it('keeps unknown fields in details, with a warning', () => {
    const r = validateReport({ ...base, model: 'opus', details: { branch: 'main' } });
    expect(r.ok && r.value.details).toEqual({ branch: 'main', model: 'opus' });
    expect(r.ok && r.warnings).toEqual(['Unknown field(s) model were kept in details']);
  });

  it.each([
    [{ ...base, agentId: '' }, 'agentId is required and must be a non-empty string'],
    [{ ...base, kind: 'robot' }, 'kind must be one of claude-code, openclaw, service, other'],
    [{ ...base, state: 'lost' }, 'state must be one of working, waiting, idle, stopped, failed (the manager works out "lost" itself)'],
    [{ ...base, link: 'ftp://x' }, 'link must be an http or https URL'],
    [{ ...base, at: 'yesterday' }, 'at must be an ISO 8601 time, such as 2026-10-10T18:22:05Z'],
    [{ ...base, parentId: 'pc/claude/1' }, 'parentId must not be the agent itself'],
    [[], 'The body must be a JSON object (a report)'],
  ])('refuses %j with a reason', (body, error) => {
    expect(validateReport(body)).toEqual({ ok: false, error });
  });

  it('cuts an over-long activity and says so', () => {
    const r = validateReport({ ...base, activity: 'x'.repeat(600) });
    expect(r.ok && r.value.activity?.length).toBe(500);
    expect(r.ok && r.warnings).toEqual(['activity was cut to 500 characters']);
  });
});

describe('validateHeartbeat', () => {
  it('dedupes ids', () => {
    const r = validateHeartbeat({ machine: 'pc', kind: 'claude-code', agentIds: ['a', 'a', 'b'] });
    expect(r.ok && r.value.agentIds).toEqual(['a', 'b']);
  });
  it('needs agentIds', () => {
    expect(validateHeartbeat({ machine: 'pc', kind: 'claude-code' })).toEqual({
      ok: false,
      error: 'agentIds is required and must be an array',
    });
  });
});

describe('readSystemUsage', () => {
  const reading = (cpu: Record<string, unknown>) => ({ at: '2026-12-07T12:00:00Z', cpu: { percent: 20, cores: 8, model: 'x', ...cpu }, memory: { usedBytes: 1, totalBytes: 2 }, disks: [] });
  it("keeps what used the CPU, to two places, and leaves out what doesn't read", () => {
    const r = readSystemUsage(
      reading({
        span: { seconds: 60.4, percent: 33.33 },
        uses: [
          { kind: 'session', name: 's', agentId: 'pc/claude/s', project: 'p', processes: 3, percent: 12.345, parts: [{ name: 'node', processes: 1, percent: 10 }, { name: 'bad' }] },
          { kind: 'app', name: 'Code', processes: 2, percent: 0.004 },
          { kind: 'nope', name: 'x', processes: 1, percent: 1 },
          { kind: 'app', name: 'y', processes: 1, percent: -1 },
        ],
      }),
    );
    expect(r?.cpu).toEqual({
      percent: 20,
      cores: 8,
      model: 'x',
      span: { seconds: 60, percent: 33.3 },
      uses: [
        { kind: 'session', name: 's', agentId: 'pc/claude/s', project: 'p', processes: 3, percent: 12.35, parts: [{ name: 'node', processes: 1, percent: 10 }] },
        { kind: 'app', name: 'Code', processes: 2, percent: 0 },
      ],
    });
  });
  it('drops the uses without a span to say what they cover', () => {
    expect(readSystemUsage(reading({ uses: [{ kind: 'app', name: 'Code', processes: 2, percent: 5 }] }))?.cpu).toEqual({ percent: 20, cores: 8, model: 'x' });
  });
});

describe('effectiveState', () => {
  const now = Date.parse('2026-10-10T12:00:00Z');
  const agent = (state: 'working' | 'stopped', secondsAgo: number) => ({
    state,
    lastSeen: new Date(now - secondsAgo * 1000).toISOString(),
    lostAfterSeconds: 180,
  });
  it('is the reported state while fresh', () => expect(effectiveState(agent('working', 179), now)).toBe('working'));
  it('is lost after silence', () => expect(effectiveState(agent('working', 181), now)).toBe('lost'));
  it('keeps stopped agents stopped', () => expect(effectiveState(agent('stopped', 9999), now)).toBe('stopped'));
});

describe('maskSecrets', () => {
  it.each([
    ['key am_abcdefghij_0123456789abcdefghijABCDEFGHIJ0123456789abc leaked', 'key [masked] leaked'],
    ['Authorization: Bearer abc.def.ghi123', 'Authorization: Bearer [masked]'],
    ['password=hunter22 user=bob', 'password=[masked] user=bob'],
    ['sk-ant-api03-AAAAAAAAAAAAAAAAAAAA', '[masked]'],
    ['nothing secret here', 'nothing secret here'],
  ])('masks %s', (input, out) => expect(maskSecrets(input)).toBe(out));

  it('masks nested strings', () => {
    expect(maskDeep({ a: ['token: abcdef123'], n: 1 })).toEqual({ a: ['token: [masked]'], n: 1 });
  });
});

describe('instructions pages', () => {
  // The update page tells agents which version and date are current; it must match agentctl's.
  it('show the same version and date as the code', () => {
    const page = (name: string) => readFileSync(new URL(`../../web/public/${name}`, import.meta.url), 'utf8');
    for (const name of ['instructions.md', 'update.md']) {
      expect(page(name)).toContain(`Instructions version: **${INSTRUCTIONS_VERSION}**`);
      expect(page(name)).toContain(`Updated: **${INSTRUCTIONS_UPDATED}**`);
    }
    expect(page('update.md')).toContain(`instructions version ${INSTRUCTIONS_VERSION} (${INSTRUCTIONS_UPDATED})`);
    // Every step that names the version agentctl should print names this one.
    for (const m of page('update.md').matchAll(/instructions version (\d+)/g)) expect(Number(m[1])).toBe(INSTRUCTIONS_VERSION);
  });
});

describe('reportTitle', () => {
  it("takes the summary's first line for a title that's only the loop's or session's name", () => {
    const summary = '- **T-2002**: planets round 3 queued\n- T-2000: the fix drafted';
    expect(reportTitle('Task loop', summary, ['task loop', null])).toBe('T-2002: planets round 3 queued');
    expect(reportTitle('T-1814: a Vegas footbridge', summary, ['Task loop'])).toBe('T-1814: a Vegas footbridge');
    expect(reportTitle('Task loop', '', ['Task loop'])).toBe('Task loop');
  });
});

describe('loopAsks', () => {
  it("takes the loop's open requests: tagged with it, or untagged from its sessions and their sub-agents", () => {
    const loop = { id: 'L', agentId: 'pc/claude/s2', runs: [{ agentId: 'pc/claude/s2' }, { agentId: 'pc/claude/s1' }] };
    const f = (id: string, agentId: string, loopTag: { id: string } | null | undefined, status = 'open') => ({ id, agentId, status, createdAt: `2026-12-0${id.length}T00:00:00Z`, ...(loopTag === undefined ? {} : { loop: loopTag }) });
    const list = [
      f('tagged', 'pc/claude/other', { id: 'L' }),
      f('other', 'pc/claude/s2', { id: 'M' }),
      f('none', 'pc/claude/s2', null),
      f('old', 'pc/claude/s1/sub', undefined),
      f('answered', 'pc/claude/s2', { id: 'L' }, 'sent'),
      f('stranger', 'pc/claude/s9', undefined),
    ];
    expect(loopAsks(loop, list).map((x) => x.id)).toEqual(['old', 'tagged']);
  });
});

describe('workType', () => {
  const sort = (texts: string[], kind: 'claude-code' | 'openclaw' | 'service' = 'claude-code') => workType({ declared: null, kind, texts });

  it('takes what the agent said over the words', () => {
    expect(workType({ declared: 'level-design', kind: 'claude-code', texts: ['Fix the tests'] })).toEqual({ type: 'level-design', source: 'agent' });
  });

  it('sorts by the words of the story, prompt and finished work', () => {
    expect(sort(['Level design pass on the arena']).type).toBe('level-design');
    expect(sort(['Add vitest tests for the parser']).type).toBe('testing');
    expect(sort(['Fix the crash when saving']).type).toBe('bugfix');
    expect(sort(['Deploy to Azure with bicep']).type).toBe('infra');
    expect(sort(['Write the patch notes for 1.4']).type).toBe('community');
  });

  it("doesn't take a product's features for non-technical work", () => {
    expect(sort(['Quest chain: SuggestQuests', 'Novel outline beats: SuggestNovelOutlineBeat'])).toEqual({ type: 'feature', source: 'kind' });
  });

  it('falls back to the kind of agent', () => {
    expect(sort([], 'openclaw').type).toBe('community');
    expect(sort([], 'service').type).toBe('other');
  });
});

describe('mergeUsage', () => {
  const u = (model: string, output: number) => ({ model, input: 1, output, cacheWrite: 2, cacheWrite1h: 1, cacheRead: 3 });
  it('adds per model, biggest first, without changing its inputs', () => {
    const totals = [u('a', 1)];
    expect(mergeUsage(totals, [u('a', 1), u('b', 100)])).toEqual([u('b', 100), { model: 'a', input: 2, output: 2, cacheWrite: 4, cacheWrite1h: 2, cacheRead: 6 }]);
    expect(totals).toEqual([u('a', 1)]);
  });
});

describe('loops', () => {
  it('reads and writes cadences', () => {
    expect(['5m', '1h', '1h30m', '2d', '300', ' 90 M '].map(parseCadence)).toEqual([300, 3600, 5400, 172_800, 300, 5400]);
    // Not a cadence, under a minute, or over a week.
    expect(['soon', '', '30s', '8d', '1.5h'].map(parseCadence)).toEqual([null, null, null, null, null]);
    expect([300, 3600, 5400, 7200, 86_400].map(formatCadence)).toEqual(['5 min', '1 hour', '1 h 30 min', '2 hours', '1 day']);
    expect([300, 5400, 7200, 86_400].map(cadenceFlag)).toEqual(['5m', '90m', '2h', '1d']);
  });

  it('checks the start of a run, and a loop id on a report', () => {
    const run = validateLoopRun({ agentId: 'pc/claude/1', name: ' Balance pass ', cadenceSeconds: 3600, instructions: ' Play a round. ' });
    expect(run.ok && run.value).toEqual({ agentId: 'pc/claude/1', name: 'Balance pass', cadenceSeconds: 3600, instructions: 'Play a round.' });
    expect(validateLoopRun({ agentId: 'pc/claude/1', name: 'x', cadenceSeconds: 30 })).toMatchObject({ ok: false });
    const base = { agentId: 'pc/claude/1', kind: 'claude-code', machine: 'pc' };
    expect(validateReport({ ...base, loop: 'a'.repeat(32) })).toMatchObject({ ok: true, value: { loop: 'a'.repeat(32) } });
    expect(validateReport({ ...base, loop: 'Balance pass' })).toMatchObject({ ok: false });
  });
});

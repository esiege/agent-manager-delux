import { describe, expect, it } from 'vitest';
import { estimateIncoming, loopNextRun, releaseWorkMinutes, type LoopTiming } from '../src/incomingRelease';

const now = new Date('2026-12-09T12:00:00Z');
const request = { at: '2026-12-09T11:50:00Z', by: 'owner', task: 'T-4' };
const loop = (patch: Partial<LoopTiming> = {}): LoopTiming => ({
  name: 'build',
  title: null,
  paused: false,
  cadenceSeconds: 1800,
  lastRunAt: '2026-12-09T11:40:00Z',
  runs: [{ startedAt: '2026-12-09T11:40:00Z', endedAt: '2026-12-09T11:45:00Z' }],
  ...patch,
});
const task = (patch = {}) => ({ key: 'T-4', status: 'new' as const, agentName: null, loop: null, startedAt: null, note: null, ...patch });

describe('loopNextRun', () => {
  it('is its last run plus its cadence, now while it runs, and nothing when paused or stopped', () => {
    expect(loopNextRun(loop(), now)?.at.toISOString()).toBe('2026-12-09T12:15:00.000Z');
    expect(loopNextRun(loop({ runs: [{ startedAt: '2026-12-09T11:58:00Z', endedAt: null }] }), now)).toEqual({ at: now, running: true });
    expect(loopNextRun(loop({ runs: [{ startedAt: '2026-12-09T10:00:00Z', endedAt: '2026-12-09T10:05:00Z' }] }), now)?.at).toEqual(now);
    expect(loopNextRun(loop({ paused: true }), now)).toBeNull();
    expect(loopNextRun(loop({ cadenceSeconds: null }), now)).toBeNull();
    expect(loopNextRun(loop({ runs: [{ startedAt: '2026-12-05T10:00:00Z', endedAt: '2026-12-05T10:05:00Z' }] }), now)).toBeNull();
  });
});

describe('releaseWorkMinutes', () => {
  it('is the median of requested releases that went out, or null before any', () => {
    expect(releaseWorkMinutes([])).toBeNull();
    expect(releaseWorkMinutes([{ startedAt: null, doneAt: '2026-12-09T10:00:00Z' }])).toBeNull();
    const span = (m: number) => ({ startedAt: '2026-12-09T10:00:00Z', doneAt: new Date(Date.parse('2026-12-09T10:00:00Z') + m * 60_000).toISOString() });
    expect(releaseWorkMinutes([span(20), span(40), span(90)])).toBe(40);
    expect(releaseWorkMinutes([span(20), span(40)])).toBe(30);
  });
});

describe('estimateIncoming', () => {
  it('waits for the lead loop, the loop its task names, or the next to run, then adds the work', () => {
    const lead = loop({ name: 'lead', lead: true, runs: [{ startedAt: '2026-12-09T11:30:00Z', endedAt: '2026-12-09T11:35:00Z' }] });
    const build = loop();
    const asked = estimateIncoming({ request, task: task(), loops: [build, lead], workMinutes: null, now });
    expect(asked).toMatchObject({ stage: 'waiting', pickup: { loop: 'lead', at: '2026-12-09T12:05:00.000Z', running: false, lead: true }, eta: '2026-12-09T12:35:00.000Z', workMeasured: false, workMinutes: 30 });
    expect(asked.basis).toMatch(/lead, the lead loop, which was asked, takes it at its next run; then about 30 minutes is a guess/);
    const owned = estimateIncoming({ request, task: task({ loop: 'Build loop' }), loops: [build, lead], workMinutes: 45, now });
    expect(owned).toMatchObject({ pickup: { loop: 'build' }, eta: '2026-12-09T13:00:00.000Z', workMeasured: true });
    const running = loop({ name: 'tests', runs: [{ startedAt: '2026-12-09T11:59:00Z', endedAt: null }] });
    expect(estimateIncoming({ request, task: task(), loops: [build, running], workMinutes: 10, now })).toMatchObject({ pickup: { loop: 'tests', running: true }, eta: '2026-12-09T12:10:00.000Z' });
  });

  it('times one in progress from when it started, and gives none while blocked or with no loop running', () => {
    expect(estimateIncoming({ request, task: task({ status: 'doing', startedAt: '2026-12-09T11:55:00Z', agentName: 'Beaverlogger' }), loops: [], workMinutes: 20, now })).toMatchObject({
      stage: 'releasing',
      eta: '2026-12-09T12:15:00.000Z',
      basis: 'Beaverlogger started it; about 20 minutes is what requested releases have taken (the median).',
    });
    expect(estimateIncoming({ request, task: task({ status: 'blocked', note: 'the build is red' }), loops: [loop()], workMinutes: null, now })).toMatchObject({ stage: 'blocked', eta: null, basis: 'T-4 is blocked: the build is red. No estimate until that\'s cleared.' });
    expect(estimateIncoming({ request, task: task(), loops: [loop({ paused: true })], workMinutes: null, now })).toMatchObject({ stage: 'waiting', eta: null, pickup: null });
  });
});

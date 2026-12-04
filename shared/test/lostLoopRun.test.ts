import { describe, expect, it } from 'vitest';
import { LOOP_RUN_LOST_AFTER_MS, lostLoopRun, type LoopRun, type LoopView } from '../src';

const at = (hhmm: string) => `2026-12-04T${hhmm}:00.000Z`;
const ms = (hhmm: string) => Date.parse(at(hhmm));

function open(extra: Partial<LoopRun> = {}): LoopRun {
  return { id: 'r1', agentId: 'pc/claude/s1', startedAt: at('00:38'), endedAt: null, note: null, idle: false, usage: [], results: 0, ...extra };
}

function loop(run: LoopRun, extra: Partial<LoopView> = {}): LoopView {
  return { agentId: 'pc/claude/s1', runs: [run], status: { name: 'Code', since: at('00:38') }, agentIdleAt: null, agentTurnStartedAt: at('00:38'), ...extra } as unknown as LoopView;
}

describe('lostLoopRun', () => {
  it('is a run still open after the request it began in ended, with the last it heard from it', () => {
    const lost = lostLoopRun(loop(open(), { agentIdleAt: at('00:52') }), ms('06:10'));
    expect(lost).toMatchObject({ run: { id: 'r1' }, lastWord: at('00:38') });
    // A newer request starting says the same, with no idle in between (a request cut off by the next prompt).
    expect(lostLoopRun(loop(open(), { agentTurnStartedAt: at('01:30') }), ms('06:10'))).not.toBeNull();
  });

  it('is not a run its session is still in', () => {
    // The same request goes on: no idle and no newer request since the run started.
    expect(lostLoopRun(loop(open(), { agentIdleAt: at('00:20') }), ms('06:10'))).toBeNull();
    // Carried on after its agent came back: the idle before that was the wait.
    expect(lostLoopRun(loop(open({ resumedAt: at('01:05') }), { agentIdleAt: at('00:52'), agentTurnStartedAt: at('01:04') }), ms('01:30'))).toBeNull();
    // Ended, or the agent's timing unknown, or another agent's run.
    expect(lostLoopRun(loop(open({ endedAt: at('00:52') }), { agentIdleAt: at('00:52') }), ms('06:10'))).toBeNull();
    expect(lostLoopRun(loop(open(), { agentIdleAt: undefined, agentTurnStartedAt: undefined }), ms('06:10'))).toBeNull();
    expect(lostLoopRun(loop(open({ agentId: 'pc/claude/s2' }), { agentIdleAt: at('00:52') }), ms('06:10'))).toBeNull();
  });

  it('waits a little after a request ends right after the run last said something: the report that ends it may be on its way', () => {
    const run = open({ segments: [{ name: 'Code', from: at('00:38'), to: at('00:51') }] });
    const l = loop(run, { status: { name: 'Tests', since: at('00:51') }, agentIdleAt: at('00:52') });
    expect(lostLoopRun(l, ms('00:52') + 30_000)).toBeNull();
    expect(lostLoopRun(l, ms('00:52') + LOOP_RUN_LOST_AFTER_MS)).toMatchObject({ lastWord: at('00:51') });
    // Long after the run last said anything, a request ending is enough at once.
    expect(lostLoopRun(loop(open(), { agentIdleAt: at('02:00') }), ms('02:00') + 1000)).not.toBeNull();
  });

  it("doesn't take a request that ended within a minute of the run's start as its end: the clocks can differ", () => {
    expect(lostLoopRun(loop(open(), { agentIdleAt: '2026-12-04T00:38:45.000Z' }), ms('06:10'))).toBeNull();
  });
});

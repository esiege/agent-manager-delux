import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type HeartbeatResponse, type LoopRunResponse, type LoopsResponse, type TestReview, type TestReviewJob, type TestReviewsResponse, type WriteResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { listLoops, replyLoopComment, startLoopRun, updateLoop } from '../src/handlers/loops';
import { addTestRuns } from '../src/handlers/testRuns';
import { actOnTestReviewSuggestion, answerTestReview, askTestReview, cancelTestReview, testReviewJob, testReviewLaunchAck, testReviews } from '../src/handlers/testReviews';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const SESSION = 'pc/claude/s1';
let clock: Date;
let ctx: Ctx;
let key: string;

function call(handler: Handler, method: string, path: string, opts: { body?: unknown; key?: string; owner?: boolean } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    if (method === 'POST') headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method, url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  return guarded(handler, () => {})(req, ctx);
}
const tick = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));
const owner = (handler: Handler, path: string, body: unknown) => call(handler, 'POST', path, { owner: true, body });
const testRun = (id: string, outcome: 'passed' | 'failed', failures: string[] = []) =>
  call(addTestRuns, 'POST', '/api/v1/tests', {
    key,
    body: { machine: 'pc', project: 'Twisted Vanworld', tests: [{ id, command: 'run_scenarios -Filter Hud', outcome, passed: 4, failed: failures.length, failures, at: clock.toISOString() }] },
  });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-15T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } })).body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaverlogger', project: 'Twisted Vanworld', state: 'working', turn: 'start' } });
});

describe('test reviews', () => {
  it('reviews a project\'s tests: findings, an order for its PC, the answer, and suggestions asked of the lead loop', async () => {
    // A test that fails, passes, then fails again: on and off.
    await testRun('r1', 'failed', ['Hud.NoTextOverlaps']);
    tick(30);
    await testRun('r2', 'passed');
    tick(30);
    await testRun('r3', 'failed', ['Hud.NoTextOverlaps']);
    const lead = ((await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Task loop', status: 'Code' } })).body as LoopRunResponse).stored;
    await owner(updateLoop, '/api/v1/loops/update', { id: lead.id, lead: true });

    expect((await owner(askTestReview, '/api/v1/tests/review', { project: 'Twisted Vanworld', questions: ['nope'] })).status).toBe(400);
    const asked = await owner(askTestReview, '/api/v1/tests/review', { project: 'twisted vanworld', questions: ['failing'], extra: 'Are the HUD scenarios worth keeping?', days: 1 });
    expect(asked.status).toBe(201);
    const { review } = asked.body as { review: TestReview };
    expect(review).toMatchObject({ project: 'Twisted Vanworld', days: 1, machine: 'pc', agentId: SESSION, metrics: { runs: 3, failedRuns: 2, flaky: 1, untimed: 3 } });
    // Failing now, on and off, two of three runs failed, no times, and no catalog.
    expect(review.findings.map((f) => f.id)).toEqual(['failing-now', 'flaky', 'untimed', 'no-catalog']);
    expect(review.facts).toContain('Hud.NoTextOverlaps: 2, on and off');
    expect(review.questions.at(-1)).toBe('Are the HUD scenarios worth keeping?');
    // One at a time.
    expect((await owner(askTestReview, '/api/v1/tests/review', { project: 'Twisted Vanworld', questions: [] })).status).toBe(409);

    const beat = async () =>
      ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: true } } })).body as HeartbeatResponse)
        .testReviews;
    expect(await beat()).toEqual([{ project: 'Twisted Vanworld', review: review.id, agentId: SESSION }]);
    expect(await beat()).toBeUndefined();
    await call(testReviewLaunchAck, 'POST', '/api/v1/tests/review-launch', { key, body: { project: 'Twisted Vanworld', review: review.id, machine: 'pc', status: 'started' } });
    const work = (await call(testReviewJob, 'GET', `/api/v1/tests/review-job?project=Twisted%20Vanworld&review=${review.id}`, { key })).body as TestReviewJob;
    expect(work.prompt).toContain('You are reviewing the tests of Twisted Vanworld');
    expect(work.prompt).toContain('Are the HUD scenarios worth keeping?');

    const answer = (body: Record<string, unknown>) => call(answerTestReview, 'POST', '/api/v1/tests/review-answer', { key, body: { project: 'Twisted Vanworld', review: review.id, ...body } });
    expect((await answer({ answer: { working: [] } })).status).toBe(400);
    const res = await answer({
      answer: {
        summary: 'The HUD test waits for a frame that sometimes comes late.',
        issues: [{ text: 'NoTextOverlaps reads the HUD one frame early', severity: 'high', refs: ['Source/Tests/HudTests.cpp:40'] }],
        suggestions: [{ text: 'Wait for the HUD to settle before checking overlaps', kind: 'test', loops: ['Task loop'], effort: 'small', saves: 'a steady HUD test' }],
        answers: [{ question: 'Are the HUD scenarios worth keeping?', answer: 'Yes.' }],
      },
      cost: { usd: null, seconds: 240 },
    });
    expect(res.status).toBe(200);
    expect((res.body as WriteResponse<TestReview>).stored.answeredAt).toBe(clock.toISOString());

    const act = (index: number, action: string) => owner(actOnTestReviewSuggestion, '/api/v1/tests/review-suggestion', { project: 'Twisted Vanworld', review: review.id, index, action });
    expect((await act(0, 'name')).status).toBe(400);
    const done = (await act(0, 'do')).body as TestReviewsResponse & { delivery: string };
    expect(done.delivery).toMatch(/^Asked Task loop, the project's lead loop/);
    const s = done.reviews[0]!.answer!.suggestions[0]!;
    expect(s).toMatchObject({ state: 'asked', askedLoop: lead.id, reply: null });
    const loopsNow = ((await call(listLoops, 'GET', '/api/v1/loops', { owner: true })).body as LoopsResponse).loops;
    const comment = loopsNow.find((l) => l.id === lead.id)!.comments.find((c) => c.id === s.commentId)!;
    expect(comment.text).toContain("From the review of Twisted Vanworld's tests");
    await call(replyLoopComment, 'POST', '/api/v1/loops/reply', { key, body: { loop: lead.id, comment: comment.id, text: 'The HUD test waits two frames now.' } });
    const listed = (await call(testReviews, 'GET', '/api/v1/tests/reviews?project=Twisted%20Vanworld', { owner: true })).body as TestReviewsResponse;
    expect(listed.reviews[0]!.answer!.suggestions[0]).toMatchObject({ reply: 'The HUD test waits two frames now.', repliedBy: 'Task loop' });

    const removed = (await owner(cancelTestReview, '/api/v1/tests/review-cancel', { project: 'Twisted Vanworld', review: review.id })).body as TestReviewsResponse;
    expect(removed.reviews).toEqual([]);
  });

  it('fails a review no PC starts in time', async () => {
    const { review } = (await owner(askTestReview, '/api/v1/tests/review', { project: 'Twisted Vanworld', questions: [] })).body as { review: TestReview };
    expect(review.findings.map((f) => f.id)).toEqual(['no-runs']);
    tick(11);
    await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: true } } });
    const listed = (await call(testReviews, 'GET', '/api/v1/tests/reviews?project=Twisted%20Vanworld', { owner: true })).body as TestReviewsResponse;
    expect(listed.reviews[0]!.failed).toMatch(/didn't start a reviewer/);
  });
});

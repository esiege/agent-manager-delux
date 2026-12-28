import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, type CreateKeyResponse, type HeartbeatResponse, type LoopRunResponse, type LoopsResponse, type AcceptedSuggestionsResponse, type TokenReview, type TokenReviewJob, type TokenReviewsResponse, type ReportingResponse, type TokenPartsResponse, type WriteResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { listLoops, replyLoopComment, startLoopRun, updateLoop } from '../src/handlers/loops';
import { reporting, reportingTokens } from '../src/handlers/reporting';
import { acceptedSuggestions, actOnTokenReviewSuggestion, answerTokenReview, askTokenReview, cancelTokenReview, tokenReviewJob, tokenReviewLaunchAck, tokenReviews } from '../src/handlers/tokenReviews';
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
/** A report of the session's: tokens, with what they were. */
const spend = (output: number, cacheWrite: number, rebuilt: number) =>
  call(report, 'POST', '/api/v1/report', {
    key,
    body: {
      agentId: SESSION, kind: 'claude-code', machine: 'pc', at: clock.toISOString(),
      usage: [{ model: 'claude-opus-5-6', input: 0, output, cacheWrite, cacheWrite1h: 0, cacheRead: 1000 }],
      breakdown: [{ model: 'claude-opus-5-6', effort: 'high', requests: 3, bands: [{ requests: 3, tokens: output + cacheWrite, cacheReads: 1000 }], sources: [
        { source: 'reply', calls: 0, written: output, added: 0, reread: 1000, largest: 0 },
        { source: 'tool:Bash:node', calls: 2, written: 0, added: cacheWrite - rebuilt, reread: 0, largest: 50 },
        { source: 'rebuild:expired', calls: 1, written: 0, added: rebuilt, reread: 0, largest: rebuilt },
      ] }],
    },
  });

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-15T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } })).body as CreateKeyResponse).secret;
  await call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', name: 'Beaverlogger', project: 'Twisted Vanworld', state: 'working', turn: 'start' } });
});

describe('token reviews', () => {
  it('reviews a project\'s tokens: findings, an order for its PC, the answer, and suggestions asked of the lead loop', async () => {
    await spend(200, 800, 600);
    tick(30);
    await spend(100, 900, 500);
    tick(1);
    const lead = ((await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Task loop', status: 'Code' } })).body as LoopRunResponse).stored;
    await owner(updateLoop, '/api/v1/loops/update', { id: lead.id, lead: true });

    expect((await owner(askTokenReview, '/api/v1/tokens/review', { project: 'Twisted Vanworld', questions: ['nope'] })).status).toBe(400);
    const asked = await owner(askTokenReview, '/api/v1/tokens/review', { project: 'twisted vanworld', questions: ['outputs'], extra: 'Are the HUD scenarios worth keeping?', days: 1 });
    expect(asked.status).toBe(201);
    const { review } = asked.body as { review: TokenReview };
    expect(review).toMatchObject({ project: 'Twisted Vanworld', days: 1, machine: 'pc', agentId: SESSION, metrics: { tokens: 2000, output: 300, cacheReads: 2000, reports: 2, results: 0, rebuildShare: 0.55, context: 616.6666666666666 } });
    expect(review.findings.map((f) => f.id)).toEqual(expect.arrayContaining(['rebuilds', 'tools']));
    expect(review.facts).toContain('The cache had expired: 55%');
    expect(review.questions.at(-1)).toBe('Are the HUD scenarios worth keeping?');
    // One at a time.
    expect((await owner(askTokenReview, '/api/v1/tokens/review', { project: 'Twisted Vanworld', questions: [] })).status).toBe(409);

    const beat = async () =>
      ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: true } } })).body as HeartbeatResponse)
        .tokenReviews;
    expect(await beat()).toEqual([{ project: 'Twisted Vanworld', review: review.id, agentId: SESSION }]);
    expect(await beat()).toBeUndefined();
    await call(tokenReviewLaunchAck, 'POST', '/api/v1/tokens/review-launch', { key, body: { project: 'Twisted Vanworld', review: review.id, machine: 'pc', status: 'started' } });
    const work = (await call(tokenReviewJob, 'GET', `/api/v1/tokens/review-job?project=Twisted%20Vanworld&review=${review.id}`, { key })).body as TokenReviewJob;
    expect(work.prompt).toContain('You are reviewing how the AI agents working on Twisted Vanworld use tokens');
    expect(work.prompt).toContain('Are the HUD scenarios worth keeping?');

    const answer = (body: Record<string, unknown>) => call(answerTokenReview, 'POST', '/api/v1/tokens/review-answer', { key, body: { project: 'Twisted Vanworld', review: review.id, ...body } });
    expect((await answer({ answer: { working: [] } })).status).toBe(400);
    const res = await answer({
      answer: {
        summary: 'The HUD test waits for a frame that sometimes comes late.',
        issues: [{ text: 'NoTextOverlaps reads the HUD one frame early', severity: 'high', refs: ['Source/Tests/HudTests.cpp:40'] }],
        suggestions: [{ text: 'Wait for the HUD to settle before checking overlaps', kind: 'script', loops: ['Task loop'], effort: 'small', saves: 'a steady HUD test' }],
        answers: [{ question: 'Are the HUD scenarios worth keeping?', answer: 'Yes.' }],
      },
      cost: { usd: null, seconds: 240 },
    });
    expect(res.status).toBe(200);
    expect((res.body as WriteResponse<TokenReview>).stored.answeredAt).toBe(clock.toISOString());

    const act = (index: number, action: string) => owner(actOnTokenReviewSuggestion, '/api/v1/tokens/review-suggestion', { project: 'Twisted Vanworld', review: review.id, index, action });
    expect((await act(0, 'name')).status).toBe(400);
    const done = (await act(0, 'do')).body as TokenReviewsResponse & { delivery: string };
    expect(done.delivery).toMatch(/^Asked Task loop, the project's lead loop/);
    const s = done.reviews[0]!.answer!.suggestions[0]!;
    expect(s).toMatchObject({ state: 'asked', askedLoop: lead.id, reply: null });
    const loopsNow = ((await call(listLoops, 'GET', '/api/v1/loops', { owner: true })).body as LoopsResponse).loops;
    const comment = loopsNow.find((l) => l.id === lead.id)!.comments.find((c) => c.id === s.commentId)!;
    expect(comment.text).toContain("From the review of Twisted Vanworld's token usage");
    await call(replyLoopComment, 'POST', '/api/v1/loops/reply', { key, body: { loop: lead.id, comment: comment.id, text: 'The HUD test waits two frames now.' } });
    const listed = (await call(tokenReviews, 'GET', '/api/v1/tokens/reviews?project=Twisted%20Vanworld', { owner: true })).body as TokenReviewsResponse;
    expect(listed.reviews[0]!.answer!.suggestions[0]).toMatchObject({ reply: 'The HUD test waits two frames now.', repliedBy: 'Task loop' });

    // Done now: what came after is measured against before.
    tick(26 * 60);
    await spend(100, 400, 0);
    const later = (await call(tokenReviews, 'GET', '/api/v1/tokens/reviews?project=Twisted%20Vanworld&days=7', { owner: true })).body as TokenReviewsResponse;
    const effect = later.reviews[0]!.answer!.suggestions[0]!.effect!;
    expect(effect.enough).toBe(true);
    expect(effect.rows.find((r) => r.label === 'Tokens a request')).toMatchObject({ before: 1000, after: 500 });
    expect(effect.rows.find((r) => r.label === 'Rebuilding the cache')).toMatchObject({ before: 0.55, after: 0 });
    expect(later.findings!.map((f) => f.id)).toContain('rebuilds');

    // Accepting it saved the numbers before it; once a week has passed since it was done, those after are saved too.
    const accepted = async () => ((await call(acceptedSuggestions, 'GET', '/api/v1/tokens/accepted', { owner: true })).body as AcceptedSuggestionsResponse).suggestions;
    expect(await accepted()).toMatchObject([{ project: 'Twisted Vanworld', final: false, before: { tokens: 2000, days: 1, points: 0 }, effect: { enough: true } }]);
    // A newer review doesn't cut it short.
    await owner(askTokenReview, '/api/v1/tokens/review', { project: 'Twisted Vanworld', questions: [] });
    tick(7 * 24 * 60);
    const final = (await accepted())[0]!;
    expect(final.final).toBe(true);
    expect(final.effect!.rows.find((r) => r.label === 'Tokens a request')).toMatchObject({ before: 1000, after: 500 });
    await spend(9000, 9000, 0);
    tick(200 * 24 * 60);
    expect((await accepted())[0]!.effect).toEqual(final.effect);
    expect((await call(acceptedSuggestions, 'GET', '/api/v1/tokens/accepted', { key })).status).toBeGreaterThanOrEqual(401);

    const removed = (await owner(cancelTokenReview, '/api/v1/tokens/review-cancel', { project: 'Twisted Vanworld', review: review.id })).body as TokenReviewsResponse;
    expect(removed.reviews.map((r) => r.id)).not.toContain(review.id);
  });

  it('fails a review no PC starts in time', async () => {
    const { review } = (await owner(askTokenReview, '/api/v1/tokens/review', { project: 'Twisted Vanworld', questions: [] })).body as { review: TokenReview };
    expect(review.findings.map((f) => f.id)).toEqual([]);
    tick(11);
    await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: true } } });
    const listed = (await call(tokenReviews, 'GET', '/api/v1/tokens/reviews?project=Twisted%20Vanworld', { owner: true })).body as TokenReviewsResponse;
    expect(listed.reviews[0]!.failed).toMatch(/didn't start a reviewer/);
  });

  it('adds up what the tokens were for the Reporting tab, by project, model and period', async () => {
    await spend(200, 800, 600);
    tick(120);
    await spend(100, 900, 500);
    // The same report sent twice counts once.
    await spend(100, 900, 500);
    const parts = async (q: string) => ((await call(reportingTokens, 'GET', `/api/v1/reporting/tokens?${q}`, { owner: true })).body as TokenPartsResponse).parts;
    const all = await parts('days=1');
    expect(all).toMatchObject({ tokens: 2000, cacheReads: 2000, requests: 6 });
    expect(all.sources[0]).toMatchObject({ source: 'rebuild:expired', added: 1100, calls: 2 });
    expect(all.trend).toHaveLength(2);
    expect((await parts('days=1&minutes=60')).tokens).toBe(1000);
    expect((await parts('days=1&project=Other')).tokens).toBe(0);
    expect((await parts('days=1&model=claude-haiku-5-5')).tokens).toBe(0);
    expect((await call(reportingTokens, 'GET', '/api/v1/reporting/tokens?days=1&minutes=9999', { owner: true })).status).toBe(400);
    expect((await call(reportingTokens, 'GET', '/api/v1/reporting/tokens?days=1')).status).toBe(401);
    const raw = (await call(reporting, 'GET', '/api/v1/reporting?days=1', { owner: true })).body as ReportingResponse;
    expect(raw.usage[0]).toMatchObject({ effort: 'high' });
    expect(raw.usage[0]).not.toHaveProperty('breakdown');
  });
});

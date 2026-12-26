import { beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  summarizeLocks,
  type CreateKeyResponse,
  type HeartbeatResponse,
  type Loop,
  type Task,
  type LoopCommentResponse,
  type LoopRunDetailResponse,
  type LoopCadenceAllResponse,
  type LoopSetAllResponse,
  type LoopComment,
  type LoopJob,
  type LoopReview,
  type LoopReviewJob,
  type LoopRunResponse,
  type LoopsResponse,
  type LocksResponse,
  type LockReview,
  type LockReviewJob,
  type LockReviewsResponse,
  type LoopView,
  type WriteResponse,
  autoCadenceSeconds,
  loopPurpose,
  loopSummary,
  lostLoopRun,
} from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { heartbeat, report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { actOnReviewSuggestion, approveAllSuggestions, titleSuggestions, untitledSuggestions, agentCommentOnLoop, answerLoopReview, askLoopReview, askWhy, cancelLoopReview, commentOnLoop, loopReviewJob, loopReviews, reviewLaunchAck, deleteLoop, endLoopRun, listLoops, loopJob, loopRunDetail, replyLoopComment, resumeLoop, resumeLoopAck, setAllLoops, setLoopStatus, setLoop, setProjectCadence, startLoopRun, updateLoop } from '../src/handlers/loops';
import { actOnLockReviewSuggestion, answerLockReview, askLockReview, cancelLockReview, lockReviewJob, lockReviewLaunchAck, lockReviews } from '../src/handlers/lockReviews';
import { labelLocks, listLocks } from '../src/handlers/locks';
import { inbox } from '../src/handlers/messages';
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
const tokens = (output: number) => [{ model: 'claude-opus-5-5', input: 0, output, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 }];
const send = (body: Record<string, unknown>) => call(report, 'POST', '/api/v1/report', { key, body: { agentId: SESSION, kind: 'claude-code', machine: 'pc', ...body } });
const run = async (body: Record<string, unknown> = {}) =>
  (await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'Balance pass', ...body } })).body as LoopRunResponse;
const owner = (handler: Handler, path: string, body: unknown) => call(handler, 'POST', path, { owner: true, body });
const loops = async () => ((await call(listLoops, 'GET', '/api/v1/loops', { owner: true })).body as LoopsResponse).loops;

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-11-30T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, 'POST', '/api/v1/keys', { owner: true, body: { name: 'pc-studio' } })).body as CreateKeyResponse).secret;
  await send({ name: 'Beaverlogger', project: 'Twisted Vanworld', state: 'working', turn: 'start' });
});

describe('lead loops', () => {
  it('keeps one lead per project, picked by the owner', async () => {
    const first = (await run()).stored;
    const second = (await run({ name: 'Boss pass' })).stored;
    await owner(updateLoop, '/api/v1/loops/update', { id: first.id, lead: true });
    expect((await loops()).find((l) => l.id === first.id)?.lead).toBe(true);
    // Another lead for the project: the one there was stops being it.
    await owner(updateLoop, '/api/v1/loops/update', { id: second.id, lead: true });
    const now = await loops();
    expect(now.find((l) => l.id === first.id)?.lead).toBe(false);
    expect(now.find((l) => l.id === second.id)?.lead).toBe(true);
    await owner(updateLoop, '/api/v1/loops/update', { id: second.id, lead: false });
    expect((await loops()).some((l) => l.lead)).toBe(false);
  });

  it('tells the lead its job at each run', async () => {
    const { stored } = await run();
    expect((await run()).warnings.some((w) => w.includes('lead loop'))).toBe(false);
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, lead: true });
    tick(20);
    const next = await run();
    expect(next.warnings.find((w) => w.includes('lead loop'))).toContain('agentctl loop list --game "Twisted Vanworld"');
  });

  it('lets an agent set the lead only when the person asked', async () => {
    await run();
    const set = (body: Record<string, unknown>) => call(setLoop, 'POST', '/api/v1/loops/set', { key, body: { agentId: SESSION, name: 'Balance pass', ...body } });
    expect((await set({ lead: true })).status).toBe(400);
    const asked = await set({ lead: true, asked: true });
    expect(asked.status).toBe(200);
    expect((asked.body as WriteResponse<Loop>).stored.lead).toBe(true);
  });
});

describe('loop end on its own', () => {
  // A request's count with a loop end call: on its own, its extra request read the conversation again.
  const ending = (extraTokens: number) => ({
    model: 'claude-opus-5-5',
    requests: 3,
    sources: [{ source: 'loop end', calls: 1, written: 15, added: 10, reread: 50, ...(extraTokens ? { extraRequests: 1, extraTokens } : {}) }],
  });
  const endRun = async (loop: string, extraTokens: number) => {
    tick(5);
    await send({ loop, state: 'idle', turn: 'end', usage: tokens(1000), managerUsage: ending(extraTokens) });
    tick(20);
  };
  const note = (r: LoopRunResponse) => r.warnings.find((w) => w.includes('loop end'));

  it('tells the next run to end with its Run: line instead, and where the call comes from', async () => {
    const { stored } = await run();
    expect(note(await run())).toBeUndefined();
    await endRun(stored.id, 120_000);
    const next = await run();
    expect(note(next)).toContain('1 of the loop\'s last 1 runs called agentctl loop end on its own');
    expect(note(next)).toContain('about 120K tokens of cache reads a run');
    expect(note(next)).toContain('"Run: <what it did>"');
    expect(note(next)).toContain("The loop's instructions don't say to call it");
    // Its instructions say to: it's told to take the step out of them.
    await call(setLoop, 'POST', '/api/v1/loops/set', { key, body: { agentId: SESSION, name: 'Balance pass', instructions: 'Last thing: `agentctl loop end "<line>"`.' } });
    await endRun(stored.id, 80_000);
    const again = note(await run());
    expect(again).toContain('2 of the loop\'s last 2 runs');
    expect(again).toContain('about 100K tokens');
    expect(again).toContain('agentctl loop set "Balance pass" --instructions-file <file>');
  });

  it("says nothing when loop end shared a command with other work, or the loop stopped calling it", async () => {
    const { stored } = await run();
    // In a command with other work: no extra request, only its line read again.
    await endRun(stored.id, 0);
    expect(note(await run())).toBeUndefined();
    await endRun(stored.id, 60_000);
    expect(note(await run())).toBeDefined();
    // Ten runs since that end with their Run: line.
    for (let i = 0; i < 10; i++) {
      await endRun(stored.id, 0);
      await run();
    }
    await endRun(stored.id, 0);
    expect(note(await run())).toBeUndefined();
  });
});

describe('urgent tasks at a run', () => {
  const putTask = (key: string, priority: string | null, status: string, loop: string | null) =>
    ctx.store.putTask({
      id: `id-${key}`,
      project: 'Twisted Vanworld',
      key,
      title: `Task ${key}`,
      body: null,
      bodyChars: 0,
      status,
      type: null,
      group: null,
      source: null,
      note: null,
      agentId: null,
      agentName: null,
      createdAt: clock.toISOString(),
      updatedAt: clock.toISOString(),
      startedAt: null,
      doneAt: null,
      history: [],
      keyName: null,
      ...(loop ? { loop } : {}),
      ...(priority ? { priority } : {}),
    } as Task);

  it("tells a loop its own High and Extra high tasks to take first, and no loop when there are none", async () => {
    expect((await run()).urgentTasks).toBeUndefined();
    await putTask('T-1', 'high', 'new', 'Balance pass');
    await putTask('T-2', 'extra-high', 'doing', 'balance pass loop');
    await putTask('T-3', null, 'new', 'Balance pass');
    await putTask('T-4', 'high', 'new', 'Boss pass');
    tick(20);
    const res = await run();
    expect(res.urgentTasks?.mine.map((t) => t.key)).toEqual(['T-2', 'T-1']);
    expect(res.warnings.find((w) => w.startsWith('PRIORITY'))).toContain('T-2  Extra high, in progress: Task T-2');
    // T-4 is another loop's, once that loop exists.
    await run({ name: 'Boss pass' });
    tick(20);
    expect((await run()).urgentTasks?.unowned).toEqual([]);
  });

  it("gives the unowned ones to the project's lead, or to every loop when it has none", async () => {
    await putTask('T-7', 'high', 'new', null);
    const first = await run();
    expect(first.urgentTasks?.unowned.map((t) => t.key)).toEqual(['T-7']);
    expect(first.warnings.join(' ')).toContain('agentctl tasks start <key>');
    const lead = (await run({ name: 'Lead' })).stored;
    await owner(updateLoop, '/api/v1/loops/update', { id: lead.id, lead: true });
    tick(20);
    expect((await run()).urgentTasks).toBeUndefined();
    tick(20);
    expect((await run({ name: 'Lead' })).warnings.join(' ')).toContain('give each one an owner');
  });
});

describe('loops', () => {
  it('makes the loop at its first run, with the instructions and cadence the agent gave', async () => {
    const res = await run({ cadenceSeconds: 3600, instructions: 'Play a round, note what feels off.' });
    expect(res.stored).toMatchObject({
      name: 'Balance pass',
      project: 'Twisted Vanworld',
      agentId: SESSION,
      agentName: 'Beaverlogger',
      cadenceSeconds: 3600,
      instructions: 'Play a round, note what feels off.',
      instructionsRev: 1,
      instructionsBy: 'agent',
      runCount: 1,
      lastRunAt: '2026-11-30T12:00:00.000Z',
    });
    expect(res.loopUrl).toBe(`https://manager.test/loops?id=${res.stored.id}`);
    expect(res.instructionsChanged).toBe(false);
    const [listed] = await loops();
    expect(listed).toMatchObject({ id: res.stored.id, agentState: 'working' });
  });

  it('counts the tokens and finished work of reports tagged with the loop, and ends the run with the request', async () => {
    const { stored } = await run({ cadenceSeconds: 3600 });
    tick(5);
    await send({ loop: stored.id, parentId: SESSION, agentId: `${SESSION}/sub`, usage: tokens(100), state: 'stopped' });
    await send({ loop: stored.id, result: { title: 'Nerfed the Hornbuss', summary: 'Less honk.', commitUrl: 'https://github.com/example/vanworld/commit/abc' } });
    await call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Nerfed the Hornbuss', status: 'Build' } });
    tick(1);
    await send({ loop: stored.id, state: 'idle', turn: 'end', usage: tokens(900), engine: { model: 'claude-opus-5-5', effort: 'max' } });

    const [loop] = await loops();
    // The model and effort its replies ran at.
    expect(loop!.runs[0]!.engines).toEqual([{ model: 'claude-opus-5-5', effort: 'max' }]);
    expect(loop!.usageTotals[0]).toMatchObject({ output: 1000 });
    expect(loop!.resultCount).toBe(1);
    expect(loop!.results[0]).toMatchObject({ title: 'Nerfed the Hornbuss', commitUrl: 'https://github.com/example/vanworld/commit/abc' });
    // Ended when the agent said so; the tokens that came after still count for the run.
    expect(loop!.runs[0]).toMatchObject({ endedAt: '2026-11-30T12:05:00.000Z', note: 'Nerfed the Hornbuss', idle: false, results: 1 });
    expect(loop!.runs[0]!.usage[0]).toMatchObject({ output: 1000 });
    // And by day, for weighing them against the tasks the loop closed.
    expect(loop!.days?.['2026-11-30']?.tokens).toBe(1000);
  });

  it('ends a run as loop end does when the request ends with its Run: or Idle: line', async () => {
    const { stored } = await run();
    tick(3);
    await send({ loop: stored.id, state: 'idle', turn: 'end', loopEnd: { note: 'Nerfed the Hornbuss', idle: false } });
    let [loop] = await loops();
    // Said by the agent: settled, not left open for its next request to carry on.
    expect(loop!.runs[0]).toMatchObject({ endedAt: '2026-11-30T12:03:00.000Z', note: 'Nerfed the Hornbuss', idle: false });
    expect(loop!.runs[0]!.endedByTurn).toBeUndefined();
    tick(57);
    await run();
    tick(1);
    await send({ loop: stored.id, state: 'idle', turn: 'end', loopEnd: { note: '', idle: true } });
    [loop] = await loops();
    expect(loop).toMatchObject({ runCount: 2, idleCount: 1 });
    expect(loop!.runs[0]).toMatchObject({ note: 'Nothing to do', idle: true });
    // Without a loop it says nothing.
    const plain = await send({ state: 'idle', turn: 'end', loopEnd: { note: 'x', idle: false } });
    expect(plain.status).toBe(200);
  });

  it('ends a run the agent never ended when the request does, and counts idle runs', async () => {
    const { stored } = await run();
    tick(2);
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    expect((await loops())[0]!.runs[0]!.endedAt).toBe('2026-11-30T12:02:00.000Z');
    tick(58);
    await run();
    await call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Nothing to do', idle: true } });
    const [loop] = await loops();
    expect(loop).toMatchObject({ runCount: 2, idleCount: 1 });
    expect(loop!.runs.map((r) => r.idle)).toEqual([true, false]);
  });

  it("hands the owner's edits to the agent at its next run", async () => {
    const { stored } = await run({ cadenceSeconds: 3600, instructions: 'Old.' });
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, instructions: 'New: check the lake level too.', cadenceSeconds: 1800, paused: true });
    tick(60);
    const next = await run({ instructions: 'An older copy the agent still has.' });
    expect(next.instructionsChanged).toBe(true);
    expect(next.stored).toMatchObject({
      instructions: 'New: check the lake level too.',
      instructionsRev: 2,
      instructionsBy: 'owner',
      instructionsSeenRev: 2,
      // The owner's cadence is the one in force at once.
      cadenceSeconds: 1800,
      cadenceBy: 'owner',
      wantedCadenceSeconds: null,
      paused: true,
    });
    // The agent rescheduled and says so.
    const set = await call(setLoop, 'POST', '/api/v1/loops/set', { key, body: { agentId: SESSION, name: 'balance PASS', cadenceSeconds: 1800 } });
    expect((set.body as WriteResponse<Loop>).stored).toMatchObject({ cadenceSeconds: 1800, cadenceBy: 'owner' });
    expect((await run()).instructionsChanged).toBe(false);
  });

  it('reviews a loop: a reviewer is ordered on its PC, its answer is kept out of the list, and its suggestions are done or skipped', async () => {
    const end = (id: string, extra: Record<string, unknown> = {}) => call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: id, note: 'Tuned the Hornbuss', status: 'Build', ...extra } });
    const beat = async () => ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [] } })).body as HeartbeatResponse).reviews;
    const answer = (body: unknown) => call(answerLoopReview, 'POST', '/api/v1/loops/review-answer', { key, body });
    const { stored } = await run({ cadenceSeconds: 1800 });
    tick(4);
    await end(stored.id);
    // Seven runs with nothing to do: the numbers say so before anyone is asked.
    for (let i = 0; i < 7; i++) {
      tick(30);
      await run();
      tick(1);
      await end(stored.id, { idle: true, note: 'Nothing to do' });
    }
    expect((await owner(askLoopReview, '/api/v1/loops/review', { id: stored.id, questions: ['nope'] })).status).toBe(400);
    const asked = await owner(askLoopReview, '/api/v1/loops/review', { id: stored.id, questions: ['time'], extra: 'Why so slow?' });
    expect(asked.status).toBe(201);
    const { review } = asked.body as { review: LoopReview };
    expect(review).toMatchObject({ reviewer: 'session', launch: { sentAt: null, status: null } });
    expect(review.findings.map((f) => f.id)).toContain('idle');
    // The findings' questions come first, then the standing one picked, then the owner's own.
    expect(review.questions[0]).toContain('did nothing while no job of its own was running. A loop should never sit idle');
    expect(review.questions.at(-1)).toBe('Why so slow?');
    expect(review.metrics).toMatchObject({ runs: 8, workRuns: 1, idleShare: 7 / 8, runSeconds: 240 });
    // The idle runs' checks are Orient.
    expect(review.facts).toMatch(/Time by status: Orient 64% \(7m\), Build 36% \(4m\)/);
    // One at a time.
    expect((await owner(askLoopReview, '/api/v1/loops/review', { id: stored.id, questions: [] })).status).toBe(409);

    // Its PC's heartbeat gets the order, once; it says the reviewer started, and the reviewer gets its job.
    expect(await beat()).toEqual([{ loop: stored.id, review: review.id, agentId: SESSION, name: 'Balance pass', project: 'Twisted Vanworld' }]);
    expect(await beat()).toBeUndefined();
    const launch = (body: Record<string, unknown>) => call(reviewLaunchAck, 'POST', '/api/v1/loops/review-launch', { key, body: { loop: stored.id, review: review.id, machine: 'pc', ...body } });
    expect((await launch({ status: 'started' })).status).toBe(200);
    const job = (await call(loopReviewJob, 'GET', `/api/v1/loops/review-job?loop=${stored.id}&review=${review.id}`, { key })).body as LoopReviewJob;
    expect(job.prompt).toContain('Your whole reply must be one JSON object');
    expect(job.prompt).toContain('7 of the last 8 runs did nothing, the last 7 in a row');
    expect(job.prompt).toContain('- Idle runs, whatever the questions: a loop should never sit idle');
    expect(job.loop.runs).toHaveLength(8);

    expect((await answer({ loop: stored.id, review: review.id, answer: { working: [] } })).status).toBe(400);
    expect((await answer({ loop: stored.id, review: 'missing', answer: { summary: 'x' } })).status).toBe(404);
    const done = await answer({
      loop: stored.id,
      review: review.id,
      answer: {
        summary: 'It checks too much before finding nothing.',
        working: ['The lock'],
        issues: [{ text: 'Full rebuild before the check', severity: 'High', refs: ['tools\\build.ps1:12-30'] }],
        suggestions: [
          { text: 'Check the queue first', why: 'Seven idle runs built first', saves: 'about 1 min a run', effort: 'small', kind: 'code', refs: ['tools/check.ps1:3'] },
          { text: 'Run hourly', effort: 'tiny', kind: 'cadence' },
          ...Array.from({ length: 8 }, (_, i) => ({ text: `More ${i}` })),
        ],
        answers: [{ question: 'Why so slow?', answer: 'The rebuild.' }],
        cadenceSeconds: 3600,
      },
      source: { sha: 'abc1234', fileBase: 'https://github.com/o/r/blob/abc1234/' },
      cost: { usd: 1.25, seconds: 200 },
      refsDropped: 2,
    });
    expect(done.status).toBe(200);
    expect((done.body as WriteResponse<LoopReview>).warnings.join(' ')).toContain('suggestions was cut');

    // The list every tab polls has the review without its body; the reviews call has it whole.
    expect((await loops())[0]!.reviews![0]).toMatchObject({ id: review.id, answer: null, facts: '' });
    const full = async () => ((await call(loopReviews, 'GET', `/api/v1/loops/reviews?id=${stored.id}`, { owner: true })).body as { reviews: LoopReview[] }).reviews[0]!;
    const kept = await full();
    expect(kept).toMatchObject({ refsDropped: 2, cost: { usd: 1.25 }, source: { sha: 'abc1234' }, answer: { summary: 'It checks too much before finding nothing.', cadenceSeconds: 3600 } });
    expect(kept.answer!.issues[0]).toMatchObject({ severity: 'high', refs: ['tools/build.ps1:12-30'] });
    expect(kept.answer!.suggestions).toHaveLength(7);
    expect(kept.answer!.suggestions[0]).toMatchObject({ saves: 'about 1 min a run', effort: 'small', kind: 'code' });
    // A word the form doesn't know is left out, not refused.
    expect(kept.answer!.suggestions[1]).toEqual({ text: 'Run hourly', kind: 'cadence' });

    // Do it: the loop's agent is asked with a comment. Skip, and take that back.
    const act = (index: number, action: string) => owner(actOnReviewSuggestion, '/api/v1/loops/review-suggestion', { id: stored.id, review: review.id, index, action });
    expect((await act(0, 'do')).status).toBe(200);
    expect((await act(0, 'do')).status).toBe(409);
    const [listed] = await loops();
    const comment = listed!.comments.at(-1)!;
    expect(comment.text).toContain('Check the queue first');
    expect(comment.text).toContain('tools/check.ps1:3');
    expect((await full()).answer!.suggestions[0]).toMatchObject({ state: 'asked', commentId: comment.id });
    // The comment names its review (the Loops tab folds a review's comments into one line), and the list counts what's left to decide.
    expect(comment.review).toBe(review.id);
    expect(listed!.reviews![0]!.undecided).toBe(6);
    await act(1, 'skip');
    expect((await full()).answer!.suggestions[1]).toMatchObject({ state: 'skipped' });
    expect((await loops())[0]!.reviews![0]!.undecided).toBe(5);
    await act(1, 'reset');
    expect((await full()).answer!.suggestions[1]!.state).toBeUndefined();
    expect((await act(9, 'do')).status).toBe(400);

    // Short titles for waiting ones without: the decided one (0) is neither listed nor changed.
    const untitled = async () => ((await call(untitledSuggestions, 'GET', '/api/v1/loops/suggestion-titles', { key })).body as { suggestions: { index: number }[] }).suggestions.map((s) => s.index);
    const setTitles = (titles: unknown) => call(titleSuggestions, 'POST', '/api/v1/loops/suggestion-titles', { key, body: { titles } });
    expect(await untitled()).toEqual([1, 2, 3, 4, 5, 6]);
    const at = { loop: stored.id, review: review.id };
    expect((await setTitles([{ ...at, index: 0, title: 'No' }, { ...at, index: 2, title: ' Poll less often ' }])).body).toEqual({ set: 1 });
    expect((await full()).answer!.suggestions[2]!.title).toBe('Poll less often');
    expect((await full()).answer!.suggestions[0]!.title).toBeUndefined();
    expect(await untitled()).toEqual([1, 3, 4, 5, 6]);
    expect((await setTitles([{ ...at, index: 1, title: 'x'.repeat(81) }])).status).toBe(400);
    expect((await call(untitledSuggestions, 'GET', '/api/v1/loops/suggestion-titles', {})).status).toBe(401);

    // Approve all: what's neither asked for nor skipped is asked for, each as its own comment, once.
    await act(1, 'skip');
    const approve = (ids: unknown) => owner(approveAllSuggestions, '/api/v1/loops/approve-suggestions', { ids });
    expect((await approve([stored.id])).body).toEqual({ approved: 5, loops: 1 });
    const after = (await full()).answer!.suggestions;
    expect(after.map((s) => s.state)).toEqual(['asked', 'skipped', 'asked', 'asked', 'asked', 'asked', 'asked']);
    const [all] = await loops();
    expect(all!.reviews![0]!.undecided).toBe(0);
    for (const s of after) if (s.commentId) expect(all!.comments.find((c) => c.id === s.commentId)).toMatchObject({ review: review.id, text: expect.stringContaining(s.text) });
    expect((await approve([stored.id])).body).toEqual({ approved: 0, loops: 0 });
    expect((await approve([])).status).toBe(400);
    expect((await approve(['nope'])).status).toBe(400);
  });

  it('starts three reviewers at a time on a PC: the rest wait their turn, however long, and then have the whole wait to start', async () => {
    const beat = async () => ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [] } })).body as HeartbeatResponse).reviews ?? [];
    for (const name of ['One', 'Two', 'Three', 'Four']) {
      const { stored } = await run({ name, cadenceSeconds: 1800 });
      expect((await owner(askLoopReview, '/api/v1/loops/review', { id: stored.id, questions: [] })).status).toBe(201);
    }
    const first = await beat();
    expect(first).toHaveLength(3);
    for (const o of first) await call(reviewLaunchAck, 'POST', '/api/v1/loops/review-launch', { key, body: { loop: o.loop, review: o.review, machine: 'pc', status: 'started' } });
    const held = async () => (await loops()).find((l) => !first.some((o) => o.loop === l.id))!.reviews![0]!;
    expect((await held()).launch).toMatchObject({ sentAt: null, heldAt: clock.toISOString() });
    // Longer than a PC gets to start one: still held, not handed to the loop's own agent.
    tick(20);
    expect(await beat()).toEqual([]);
    expect(await held()).toMatchObject({ reviewer: 'session', launch: { sentAt: null, status: null } });
    // One ends: its place goes to the one waiting, which is sent again if the PC doesn't say it started.
    await call(answerLoopReview, 'POST', '/api/v1/loops/review-answer', { key, body: { loop: first[0]!.loop, review: first[0]!.review, answer: { summary: 'Fine.' } } });
    const id = (await held()).id;
    expect((await beat()).map((o) => o.review)).toEqual([id]);
    tick(4);
    expect((await beat()).map((o) => o.review)).toEqual([id]);
    // Never started since its turn came: the loop's own agent gets it.
    tick(7);
    expect(await beat()).toEqual([]);
    expect(await held()).toMatchObject({ reviewer: 'loop', launch: { status: 'failed' } });
  });

  it("falls to the loop's own agent when its PC can't start a reviewer, and lets a review be called off", async () => {
    const { stored } = await run({ cadenceSeconds: 1800 });
    const asked = (await owner(askLoopReview, '/api/v1/loops/review', { id: stored.id, questions: ['time'] })).body as { review: LoopReview };
    const launch = await call(reviewLaunchAck, 'POST', '/api/v1/loops/review-launch', {
      key,
      body: { loop: stored.id, review: asked.review.id, machine: 'pc', status: 'failed', reason: 'Messages are off on pc' },
    });
    expect(launch.status).toBe(200);
    expect((await loops())[0]!.reviews![0]).toMatchObject({ reviewer: 'loop', launch: { status: 'failed', reason: 'Messages are off on pc' } });
    // The next run of the loop hands it over, once, with how to answer.
    tick(30);
    const next = await run();
    expect(next.reviews?.map((r) => r.id)).toEqual([asked.review.id]);
    expect(next.reviews![0]!.prompt).toContain(`agentctl loop review "Balance pass" ${asked.review.id} --file`);
    tick(1);
    expect((await run()).reviews).toBeUndefined();
    expect((await owner(cancelLoopReview, '/api/v1/loops/review-cancel', { id: stored.id, review: asked.review.id })).status).toBe(200);
    expect((await loops())[0]!.reviews).toEqual([]);
    // Asked of the loop's own agent from the start, and a reviewer that gives up says why.
    const own = (await owner(askLoopReview, '/api/v1/loops/review', { id: stored.id, questions: [], byLoopAgent: true })).body as { review: LoopReview };
    expect(own.review).toMatchObject({ reviewer: 'loop', launch: null });
    await call(answerLoopReview, 'POST', '/api/v1/loops/review-answer', { key, body: { loop: stored.id, review: own.review.id, failed: 'Claude Code was not found' } });
    expect((await loops())[0]!.reviews![0]).toMatchObject({ failed: 'Claude Code was not found', answeredAt: null });
    // A failed one doesn't block the next.
    expect((await owner(askLoopReview, '/api/v1/loops/review', { id: stored.id, questions: [] })).status).toBe(201);
  });

  it("makes the owner's cadence the one in force, and follows its agent: seen, then late each run until one comes on time", async () => {
    const end = (id: string) => call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: id, note: 'Done', status: 'Build' } });
    const confirm = (cadenceSeconds = 300) => call(setLoop, 'POST', '/api/v1/loops/set', { key, body: { agentId: SESSION, name: 'Balance pass', cadenceSeconds } });
    const steps = async () => (await loops())[0]!.cadenceChange?.steps.map((s) => s.step);
    const { stored } = await run({ cadenceSeconds: 1800 });
    expect(stored).toMatchObject({ cadenceSeconds: 1800, cadenceBy: 'agent' });
    await end(stored.id);
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, cadenceSeconds: 300 });
    expect((await loops())[0]).toMatchObject({ cadenceSeconds: 300, cadenceBy: 'owner', cadenceChange: { seconds: 300, fromSeconds: 1800, by: 'owner' } });
    // Its run still gives its old --every: that's ignored, and it's told so.
    tick(30);
    const seen = await run({ cadenceSeconds: 1800 });
    expect(seen.cadenceLate).toBeUndefined();
    expect(seen.stored.cadenceSeconds).toBe(300);
    expect(seen.warnings.join(' ')).toContain('--every 30m is ignored');
    expect(await steps()).toEqual(['asked', 'seen']);
    // Nor can loop set change the owner's cadence.
    const refused = (await confirm(900)).body as WriteResponse<Loop>;
    expect(refused.stored.cadenceSeconds).toBe(300);
    expect(refused.warnings.join(' ')).toContain("an agent's --every can't change it");
    await end(stored.id);
    // The session still wakes every 30m: late from the run that saw it, confirmed or not, and counted.
    tick(30);
    expect((await run()).cadenceLate).toMatchObject({ seconds: 300, runs: 1 });
    expect(await steps()).toEqual(['asked', 'seen', 'late']);
    await end(stored.id);
    tick(30);
    expect((await run()).cadenceLate).toMatchObject({ runs: 2 });
    expect((await loops())[0]!.cadenceChange!.steps.at(-1)).toMatchObject({ step: 'late', runs: 2, note: expect.stringContaining('2 runs in a row') });
    // It reschedules and confirms; the next run on time shows it took.
    await confirm();
    await end(stored.id);
    tick(5);
    expect((await run({ cadenceSeconds: 300 })).cadenceLate).toBeUndefined();
    expect(await steps()).toEqual(['asked', 'seen', 'late', 'rescheduled', 'onTime']);
    // Set again, it starts over; set back before its agent saw it, the change is dropped.
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, cadenceSeconds: 600 });
    expect(await steps()).toEqual(['asked']);
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, cadenceSeconds: 300 });
    expect((await loops())[0]).toMatchObject({ cadenceSeconds: 300, cadenceChange: null });
    // Handed back, its agent's --every is the cadence again.
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, cadenceSeconds: null });
    tick(5);
    expect((await run({ cadenceSeconds: 900 })).stored).toMatchObject({ cadenceSeconds: 900, cadenceBy: 'agent' });
  });

  it('takes a paused loop running on time as its cadence taken, and holds no late run against it', async () => {
    const end = (id: string) => call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: id, note: 'Paused', idle: true } });
    const confirm = () => call(setLoop, 'POST', '/api/v1/loops/set', { key, body: { agentId: SESSION, name: 'Balance pass', cadenceSeconds: 3600 } });
    const steps = async () => (await loops())[0]!.cadenceChange?.steps.map((s) => s.step);
    const { stored } = await run({ cadenceSeconds: 1200 });
    await end(stored.id);
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, cadenceSeconds: 3600, paused: true });
    await confirm();
    expect(await steps()).toEqual(['asked', 'rescheduled']);
    // Paused, its agent stopped its schedule: a run hours later isn't marked late.
    tick(300);
    expect((await run({ cadenceSeconds: 3600 })).cadenceLate).toBeUndefined();
    expect(await steps()).toEqual(['asked', 'rescheduled']);
    await end(stored.id);
    // Its next run, still paused, on time: it took.
    tick(55);
    await run({ cadenceSeconds: 3600 });
    expect(await steps()).toEqual(['asked', 'rescheduled', 'onTime']);
  });

  it('takes a cadence asked for before it was the one in force as set, and one confirmed then as the owner\'s', async () => {
    const { stored } = await run({ cadenceSeconds: 3600 });
    await call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Done', status: 'Build' } });
    const ended = (await ctx.store.getLoop(stored.id))!;
    const at = clock.toISOString();
    await ctx.store.putLoop({ ...ended, wantedCadenceSeconds: 1800, cadenceChange: { seconds: 1800, fromSeconds: 3600, by: 'owner', steps: [{ step: 'asked', at }, { step: 'seen', at }] } });
    expect((await loops())[0]).toMatchObject({ cadenceSeconds: 1800, cadenceBy: 'owner', wantedCadenceSeconds: null });
    tick(60);
    const next = await run({ cadenceSeconds: 3600 });
    expect(next.stored).toMatchObject({ cadenceSeconds: 1800, cadenceBy: 'owner', wantedCadenceSeconds: null });
    expect(next.warnings.join(' ')).toContain('--every 1h is ignored');
    expect(next.cadenceLate).toMatchObject({ seconds: 1800 });

    const { cadenceBy: _, ...old } = next.stored;
    await ctx.store.putLoop({ ...old, cadenceSeconds: 600, cadenceChange: { seconds: 600, fromSeconds: 1800, by: 'owner', steps: [{ step: 'asked', at }, { step: 'rescheduled', at }] } });
    expect((await loops())[0]).toMatchObject({ cadenceSeconds: 600, cadenceBy: 'owner' });
  });

  it('sets one cadence for every loop of a project, and tells their agents', async () => {
    await run({ cadenceSeconds: 3600 });
    await run({ name: 'Level pass', cadenceSeconds: 120 });
    const res = await owner(setProjectCadence, '/api/v1/loops/cadence', { project: 'twisted vanworld', cadenceSeconds: 1200 });
    expect(res.status).toBe(200);
    const body = res.body as LoopCadenceAllResponse;
    expect(body.changed).toBe(2);
    expect(body.loops.map((l) => [l.name, l.cadenceSeconds, l.cadenceBy]).sort()).toEqual([
      ['Balance pass', 1200, 'owner'],
      ['Level pass', 1200, 'owner'],
    ]);
    const waiting = (await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body as { messages: { text: string }[] };
    expect(waiting.messages.map((m) => m.text).join('\n')).toContain('agentctl loop set "Level pass" --every 20m');
    tick(20);
    expect((await run({ cadenceSeconds: 3600 })).warnings.join(' ')).toContain('every 20 min');
    // Set again, the ones already there don't change.
    expect(((await owner(setProjectCadence, '/api/v1/loops/cadence', { project: 'Twisted Vanworld', cadenceSeconds: 1200 })).body as LoopCadenceAllResponse).changed).toBe(0);
    expect((await owner(setProjectCadence, '/api/v1/loops/cadence', { project: 'Nowhere', cadenceSeconds: 1200 })).status).toBe(404);
    expect((await owner(setProjectCadence, '/api/v1/loops/cadence', { project: 'Twisted Vanworld', cadenceSeconds: 5 })).status).toBe(400);
  });

  it('sets the same cadence, model, effort or pause on many loops at once, and restarts open sessions for new settings when asked', async () => {
    const a = (await run({ cadenceSeconds: 3600 })).stored;
    await owner(updateLoop, '/api/v1/loops/update', { id: a.id, runSettings: { model: 'opus', compactAt: 200_000 } });
    const b = (await run({ name: 'Level pass', cadenceSeconds: 120 })).stored;
    const setAll = async (body: Record<string, unknown>) => owner(setAllLoops, '/api/v1/loops/set-all', { ids: [a.id, b.id], ...body });
    const res = await setAll({ cadenceSeconds: 1200, model: 'claude-sonnet-5-5', effort: 'medium', paused: true, restart: true });
    expect(res.status).toBe(200);
    const body = res.body as LoopSetAllResponse;
    expect(body).toMatchObject({ changed: 2, restarting: 2 });
    expect(body.loops.map((l) => [l.name, l.cadenceSeconds, l.cadenceBy, l.runSettings, l.paused, l.resume?.restart]).sort()).toEqual([
      ['Balance pass', 1200, 'owner', { model: 'claude-sonnet-5-5', effort: 'medium', compactAt: 200_000 }, true, true],
      ['Level pass', 1200, 'owner', { model: 'claude-sonnet-5-5', effort: 'medium' }, true, true],
    ]);
    // Back to the defaults, and resumed; what's left as is stays.
    const back = (await setAll({ model: null, effort: '', paused: false })).body as LoopSetAllResponse;
    expect(back.loops.map((l) => [l.name, l.cadenceSeconds, l.runSettings ?? null, l.paused]).sort()).toEqual([
      ['Balance pass', 1200, { compactAt: 200_000 }, false],
      ['Level pass', 1200, null, false],
    ]);
    // The same again changes nothing.
    expect(((await setAll({ paused: false })).body as LoopSetAllResponse).changed).toBe(0);
    // Saved with no restart on its way, the settings wait: a restart alone orders one, once.
    for (const l of [a, b]) expect((await owner(resumeLoop, '/api/v1/loops/resume', { id: l.id, cancel: true })).status).toBe(200);
    expect((await setAll({ restart: true })).body).toMatchObject({ changed: 2, restarting: 2 });
    expect((await setAll({ restart: true })).body).toMatchObject({ changed: 0, restarting: 0 });
    expect((await setAll({})).status).toBe(400);
    expect((await setAll({ effort: 'huge' })).status).toBe(400);
    expect((await owner(setAllLoops, '/api/v1/loops/set-all', { ids: ['f'.repeat(32)], paused: true })).status).toBe(404);
  });

  it('restarts them all in new sessions, now or after their runs, leaving paused ones', async () => {
    const a = (await run({ cadenceSeconds: 3600 })).stored;
    const b = (await run({ name: 'Level pass', cadenceSeconds: 120 })).stored;
    const setAll = async (body: Record<string, unknown>) => owner(setAllLoops, '/api/v1/loops/set-all', { ids: [a.id, b.id], ...body });
    const resumes = async () => [(await ctx.store.getLoop(a.id))!.resume, (await ctx.store.getLoop(b.id))!.resume];
    await owner(updateLoop, '/api/v1/loops/update', { id: b.id, paused: true });
    expect((await setAll({ restartAll: 'after-run' })).body).toMatchObject({ changed: 1, renewing: 1, restarting: 0 });
    const [first, left] = await resumes();
    expect(first).toMatchObject({ fresh: true, restart: true, status: null });
    expect(first!.force).toBeUndefined();
    expect(left ?? null).toBeNull();
    // On its way: not asked twice, but now is sooner than after its run.
    expect((await setAll({ restartAll: 'after-run' })).body).toMatchObject({ changed: 0, renewing: 0 });
    expect((await setAll({ restartAll: 'now' })).body).toMatchObject({ changed: 1, renewing: 1 });
    expect((await resumes())[0]).toMatchObject({ fresh: true, force: true });
    // With Resume all, the paused one too, with one order each.
    expect((await setAll({ restartAll: 'now', paused: false })).body).toMatchObject({ renewing: 1, reopening: 0 });
    expect((await ctx.store.getLoop(b.id))!).toMatchObject({ paused: false, resume: { fresh: true, force: true } });
    expect((await setAll({ restartAll: 'soon' })).status).toBe(400);
  });

  it('reopens ended sessions on Resume all, as each card\'s Resume does, once', async () => {
    const a = (await run({ cadenceSeconds: 3600 })).stored;
    await send({ state: 'stopped' });
    const setAll = async () => (await owner(setAllLoops, '/api/v1/loops/set-all', { ids: [a.id], paused: false })).body as LoopSetAllResponse;
    const first = await setAll();
    expect(first).toMatchObject({ changed: 1, restarting: 0, reopening: 1 });
    expect(first.loops[0]!.resume).toMatchObject({ machine: 'pc', status: null, by: OWNER });
    expect(first.loops[0]!.resume?.restart).toBeUndefined();
    // On its way already: not ordered again.
    expect(await setAll()).toMatchObject({ changed: 0, reopening: 0 });
  });

  it("takes a cadence the person asked an agent for (asked) as theirs, from the loop's own session or another", async () => {
    const set = (body: Record<string, unknown>, agentId = SESSION) => call(setLoop, 'POST', '/api/v1/loops/set', { key, body: { agentId, name: 'Balance pass', ...body } });
    const messages = async () => ((await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body as { messages: { text: string }[] }).messages.map((m) => m.text);
    const { stored } = await run({ cadenceSeconds: 1800 });
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, cadenceSeconds: 3600 });
    await messages();
    // Without asked, an agent can't change the person's cadence: it's told what to do when they asked for it.
    const refused = (await set({ cadenceSeconds: 900 })).body as WriteResponse<Loop>;
    expect(refused.stored.cadenceSeconds).toBe(3600);
    expect(refused.warnings.join(' ')).toContain('If the person asked you for every 15 min, in their own words');
    expect(refused.warnings.join(' ')).toContain('run the same loop set with --asked');
    // Asked in the loop's own session: the person's now, and that session has it.
    const own = (await set({ cadenceSeconds: 900, asked: true })).body as WriteResponse<Loop>;
    expect(own.warnings).toEqual([]);
    expect(own.stored).toMatchObject({ cadenceSeconds: 900, cadenceBy: 'owner', autoCadence: false, cadenceChange: { seconds: 900, fromSeconds: 3600, by: 'owner' } });
    expect(own.stored.cadenceChange!.steps).toEqual([
      { step: 'asked', at: '2026-11-30T12:00:00.000Z', note: "Asked for in Beaverlogger's session" },
      { step: 'rescheduled', at: '2026-11-30T12:00:00.000Z' },
    ]);
    // Its run's own --every can't change it back.
    tick(15);
    const next = await run({ cadenceSeconds: 1800 });
    expect(next.stored.cadenceSeconds).toBe(900);
    expect(next.warnings.join(' ')).toContain('the person set it, so --every 30m is ignored');
    // Asked in another session: the loop's own session is sent it now.
    await send({ state: 'working' });
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: 'pc/claude/s2', kind: 'claude-code', machine: 'pc', name: 'Otter', project: 'Twisted Vanworld', state: 'working' } });
    const other = (await set({ cadenceSeconds: 1200, asked: true }, 'pc/claude/s2')).body as WriteResponse<Loop>;
    expect(other.stored).toMatchObject({ cadenceSeconds: 1200, cadenceBy: 'owner', agentId: SESSION });
    expect(other.stored.cadenceChange!.steps).toEqual([{ step: 'asked', at: '2026-11-30T12:15:00.000Z', note: "Asked for in Otter's session. Sent to the session now" }]);
    expect((await messages()).join(' ')).toContain('The person asked Otter, in another session, to set your loop "Balance pass" to run every 20 min (it was every 15 min)');
    // asked goes with a cadence.
    expect((await set({ instructions: 'Balance one unit a run.', asked: true })).status).toBe(400);
  });

  it("takes an agent's tagline as proposed until the person keeps it, and one the person gave it (asked) as theirs", async () => {
    const set = (body: Record<string, unknown>) => call(setLoop, 'POST', '/api/v1/loops/set', { key, body: { agentId: SESSION, name: 'Balance pass', ...body } });
    const { stored } = await run({ cadenceSeconds: 1800, instructions: 'Each run: read balance.json, run sim.py.' });
    // The agent's own line is a proposal: the card shows it, its run isn't told it's the person's.
    const proposed = (await set({ summary: '  Balances one  unit a run. Shows you the numbers.  ' })).body as WriteResponse<Loop>;
    expect(proposed.stored.summary ?? null).toBeNull();
    expect(proposed.stored.proposedSummary).toBe('Balances one unit a run. Shows you the numbers.');
    expect(loopSummary(proposed.stored)).toBe('Balances one unit a run. Shows you the numbers.');
    expect(loopPurpose(proposed.stored)).toBeNull();
    // The person keeps it (or writes their own): theirs, and the proposal is gone.
    const kept = (await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, summary: 'Balances one unit a run.' })).body as { loop: Loop };
    expect(kept.loop).toMatchObject({ summary: 'Balances one unit a run.', proposedSummary: null });
    // An agent's line can't replace the person's: it's told what to do when they gave it.
    const refused = (await set({ summary: 'Runs sim.py.' })).body as WriteResponse<Loop>;
    expect(refused.stored).toMatchObject({ summary: 'Balances one unit a run.', proposedSummary: null });
    expect(refused.warnings.join(' ')).toContain('run the same loop set with --asked');
    // One the person gave the agent is theirs.
    const asked = (await set({ summary: 'Balances the units, one a run.', asked: true })).body as WriteResponse<Loop>;
    expect(asked.warnings).toEqual([]);
    expect(asked.stored).toMatchObject({ summary: 'Balances the units, one a run.', proposedSummary: null, cadenceSeconds: 1800 });
    // Too long is refused, not cut.
    expect((await set({ summary: 'word '.repeat(50) })).status).toBe(400);
  });

  it('sends a comment to the session now and hands it over at the next run, and takes a reply', async () => {
    const { stored } = await run();
    const res = await owner(commentOnLoop, '/api/v1/loops/comment', { id: stored.id, text: 'How did the last three runs go?' });
    expect(res.status).toBe(201);
    const { comment, delivery } = res.body as LoopCommentResponse;
    expect(comment).toMatchObject({ from: OWNER, sentNow: true, deliveredAt: null });
    expect(delivery).toContain('Sent to the session');
    const waiting = (await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body as { messages: { text: string }[] };
    expect(waiting.messages[0]!.text).toContain('How did the last three runs go?');
    expect(waiting.messages[0]!.text).toContain(`agentctl loop reply "Balance pass" ${comment.id}`);

    tick(30);
    const next = await run();
    expect(next.comments.map((c) => c.id)).toEqual([comment.id]);
    expect((await run()).comments).toEqual([]);

    await call(replyLoopComment, 'POST', '/api/v1/loops/reply', { key, body: { loop: stored.id, comment: comment.id, text: 'Two fixes, one idle.' } });
    expect((await loops())[0]!.comments[0]).toMatchObject({ reply: 'Two fixes, one idle.', deliveredAt: '2026-11-30T12:30:00.000Z' });
  });

  it('asks why of the loop agent, and of a fresh session when its session is gone, tagged with the problem', async () => {
    const { stored } = await run();
    const problem = { key: 'Stalled|r1', title: 'Stalled' };
    const res = await owner(askWhy, '/api/v1/loops/ask-why', { id: stored.id, problem, question: 'Why did it stop?' });
    expect(res.status).toBe(201);
    expect((res.body as { via: string }).via).toBe('agent');
    const asked = (await loops())[0]!.comments.at(-1)!;
    expect(asked).toMatchObject({ text: 'Why did it stop?', sentNow: true, problem });
    await call(replyLoopComment, 'POST', '/api/v1/loops/reply', { key, body: { loop: stored.id, comment: asked.id, text: 'Its wake-up was cancelled.' } });
    expect((await loops())[0]!.comments.at(-1)).toMatchObject({ reply: 'Its wake-up was cancelled.', problem });
    // A correction is added under the answer, not in its place.
    await call(replyLoopComment, 'POST', '/api/v1/loops/reply', { key, body: { loop: stored.id, comment: asked.id, text: 'Correction: 5 h, not 13 h.' } });
    expect((await loops())[0]!.comments.at(-1)!.reply).toBe('Its wake-up was cancelled.\n\nCorrection: 5 h, not 13 h.');

    await send({ state: 'stopped' });
    const again = await owner(askWhy, '/api/v1/loops/ask-why', { id: stored.id, problem: { key: 'Stalled|r2', title: 'Stalled' }, question: 'And now?' });
    expect((again.body as { via: string }).via).toBe('session');
    expect((await loops())[0]!.reviews![0]).toMatchObject({ reviewer: 'session', problem: { key: 'Stalled|r2' } });
    expect((await owner(askWhy, '/api/v1/loops/ask-why', { id: stored.id, question: 'x' })).status).toBe(400);
  });

  it('sends a cadence the owner set to the session now, and warns a run that still gives the old one', async () => {
    const { stored } = await run({ cadenceSeconds: 1800 });
    // Its old name is still taken.
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, wantedCadenceSeconds: 3600 });
    expect((await loops())[0]!.cadenceChange!.steps).toEqual([{ step: 'asked', at: '2026-11-30T12:00:00.000Z', note: 'Sent to the session now' }]);
    const waiting = (await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body as { messages: { text: string }[] };
    expect(waiting.messages[0]!.text).toContain('(it was every 30 min)');
    expect(waiting.messages[0]!.text).toContain('agentctl loop set "Balance pass" --every 1h');
    tick(30);
    const old = await run({ cadenceSeconds: 1800 });
    expect(old.warnings.join(' ')).toContain('This run says --every 30m');
    expect(old.stored.cadenceSeconds).toBe(3600);
    expect((await loops())[0]!.cadenceChange!.steps[1]).toMatchObject({ step: 'seen', note: 'Its run still said --every 30m' });
    expect((await run({ cadenceSeconds: 3600 })).warnings).toEqual([]);
    expect((await loops())[0]!.cadenceChange!.steps.map((s) => s.step)).toEqual(['asked', 'seen', 'rescheduled']);

    await send({ state: 'stopped' });
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, cadenceSeconds: 1800 });
    expect((await loops())[0]!.cadenceChange!.steps[0]!.note).toContain('next run');
  });

  it("keeps a comment for the next run when the session can't take messages", async () => {
    const { stored } = await run();
    await send({ state: 'stopped' });
    const { comment, delivery } = (await owner(commentOnLoop, '/api/v1/loops/comment', { id: stored.id, text: 'Skip the lake.' })).body as LoopCommentResponse;
    expect(comment.sentNow).toBe(false);
    expect(delivery).toContain("next run");
  });

  it('adds up the time a loop spends in each status it names, until the run ends', async () => {
    const { stored } = await run();
    const doing = (status: string | null) => call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop: stored.id, status } });
    await doing('Locked');
    expect((await loops())[0]!.status).toEqual({ name: 'Locked', since: '2026-11-30T12:00:00.000Z' });
    tick(10);
    await doing('Build');
    tick(2);
    await doing('Build'); // said again: still the same stretch
    tick(2);
    await doing('Tests');
    tick(6);
    await doing(null);
    tick(1);
    await doing('Build');
    tick(1);
    await send({ loop: stored.id, state: 'idle', turn: 'end' });

    const [loop] = await loops();
    expect(loop!.status).toBeNull();
    expect(loop!.days!['2026-11-30']).toEqual({
      runs: 1,
      idleRuns: 0,
      runSeconds: 22 * 60,
      statusSeconds: { Locked: 600, Build: 300, Tests: 360 },
      statusCounts: { Locked: 1, Build: 2, Tests: 1 },
    });
    // The run keeps its own share too.
    expect(loop!.runs[0]!.statusSeconds).toEqual({ Locked: 600, Build: 300, Tests: 360 });

    // A status the loop never ended stops when its next run starts, in the run it was said in.
    tick(10);
    await run();
    await doing('Tests');
    tick(30);
    await run();
    const after = (await loops())[0]!;
    expect(after.days!['2026-11-30']).toMatchObject({ runs: 3, statusSeconds: { Tests: 360 + 1800 } });
    expect(after.runs.map((r) => r.statusSeconds)).toEqual([undefined, { Tests: 1800 }, { Locked: 600, Build: 300, Tests: 360 }]);
    // Each stretch is kept in order, for the Runs tab.
    expect(after.runs[2]!.segments!.map((s) => [s.name, s.from.slice(11, 16), s.to.slice(11, 16)])).toEqual([
      ['Locked', '12:00', '12:10'],
      ['Build', '12:10', '12:14'],
      ['Tests', '12:14', '12:20'],
      ['Build', '12:21', '12:22'],
    ]);
  });

  it('takes a status as a short category: cuts the details off one, and refuses a sentence', async () => {
    const { stored } = await run();
    const doing = (status: string) => call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop: stored.id, status } });
    const cut = await doing('Build: finger-post letters fix (1438)');
    expect(cut.status).toBe(200);
    expect((cut.body as WriteResponse<Loop>).warnings.join(' ')).toContain('"Build"');
    expect((await loops())[0]!.status?.name).toBe('Build');
    const refused = await doing('G5 removal and glint fix queued behind the lock');
    expect(refused.status).toBe(400);
    expect((refused.body as { error: string }).error).toContain('`Run:` line');
    expect((await loops())[0]!.status?.name).toBe('Build');
  });

  it('keeps the instructions each change replaced, newest first', async () => {
    const { stored } = await run({ instructions: 'First' });
    tick(1);
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, instructions: 'Second' });
    tick(1);
    await call(setLoop, 'POST', '/api/v1/loops/set', { key, body: { agentId: SESSION, name: 'Balance pass', instructions: 'Third' } });
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, instructions: 'Third' }); // the same: no new revision
    const [loop] = await loops();
    expect(loop!.instructions).toBe('Third');
    expect(loop!.instructionsHistory!.map((v) => [v.rev, v.text, v.by])).toEqual([
      [2, 'Second', 'owner'],
      [1, 'First', 'agent'],
    ]);
  });

  it("answers with what the agent did during one run, and only that run", async () => {
    await send({ activity: 'Before the run' });
    await send({ state: 'idle', turn: 'end' });
    tick(1);
    // The run counts from the start of its request.
    await send({ state: 'working', turn: 'start', activity: 'Starting the run' });
    const { stored, runId } = await run({ status: 'Build' });
    await send({ activity: 'Editing Ring.tsx', loop: stored.id });
    tick(2);
    await send({ activity: 'Running tests', result: { title: 'Ring by status', summary: 'Split by status.', commitUrl: 'https://example.test/c/1' }, loop: stored.id });
    tick(1);
    await call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Done' } });
    tick(1);
    await send({ activity: 'After the run' });

    const res = await call(loopRunDetail, 'GET', `/api/v1/loops/run?loop=${stored.id}&run=${runId}`, { owner: true });
    expect(res.status).toBe(200);
    const body = res.body as LoopRunDetailResponse;
    expect(body.run.note).toBe('Done');
    expect(body.events.map((e) => e.activity)).toEqual(expect.arrayContaining(['Editing Ring.tsx', 'Running tests']));
    expect(body.events.map((e) => e.activity)).not.toContain('Before the run');
    expect(body.events.map((e) => e.activity)).not.toContain('After the run');
    expect(body.events.find((e) => e.result)?.result?.title).toBe('Ring by status');
    // Oldest first.
    expect(body.events[0]!.at <= body.events[body.events.length - 1]!.at).toBe(true);

    expect((await call(loopRunDetail, 'GET', `/api/v1/loops/run?loop=${stored.id}&run=nope`, { owner: true })).status).toBe(404);
    expect((await call(loopRunDetail, 'GET', `/api/v1/loops/run?loop=${stored.id}&run=${runId}`)).status).toBe(401);
  });

  it("starts the run (and makes the loop) even when its status isn't one of the list, with a warning", async () => {
    const res = await run({ status: 'Tasks pass for 1612' });
    expect(res.stored.name).toBe('Balance pass');
    expect(res.warnings.join(' ')).toContain("isn't one of the statuses");
    expect((await loops())[0]!.runs).toHaveLength(1);
    expect((await loops())[0]!.status?.name).toBe('Orient');
  });

  it('requires a status: a run that named none ends only once it says which its time was', async () => {
    const end = (body: Record<string, unknown>) => call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, note: 'Done', ...body } });
    const { stored } = await run();
    tick(10);
    const refused = await end({ loop: stored.id });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain('--status');
    expect((await loops())[0]!.runs[0]!.endedAt).toBeNull();
    // A sentence is refused there too.
    expect((await end({ loop: stored.id, status: 'Fixed the ring and ran all the tests' })).status).toBe(400);

    expect((await end({ loop: stored.id, status: 'Build' })).status).toBe(200);
    const r = (await loops())[0]!.runs[0]!;
    expect(r).toMatchObject({ endedAt: '2026-11-30T12:10:00.000Z', statusSeconds: { Build: 600 } });
    expect(r.segments).toEqual([{ name: 'Build', from: '2026-11-30T12:00:00.000Z', to: '2026-11-30T12:10:00.000Z' }]);

    // An idle run needs none.
    await run();
    expect((await end({ loop: stored.id, idle: true })).status).toBe(200);
  });

  it('carries a run on when its agent comes back in the same cycle, the wait counted as Waiting', async () => {
    const { stored, runId } = await run({ cadenceSeconds: 3600, status: 'Build' });
    tick(4);
    // The request ends while a build runs elsewhere.
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    tick(20);
    await send({ state: 'working', turn: 'start' });
    const back = await run({ status: 'Tests' });
    expect(back.runId).toBe(runId);
    expect(back.stored.runCount).toBe(1);
    tick(2);
    await call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Built and tested' } });
    const [loop] = await loops();
    expect(loop!.runs).toHaveLength(1);
    expect(loop!.runs[0]).toMatchObject({ startedAt: '2026-11-30T12:00:00.000Z', endedAt: '2026-11-30T12:26:00.000Z', note: 'Built and tested' });
    expect(loop!.runs[0]!.statusSeconds).toEqual({ Build: 240, Waiting: 1200, Tests: 120 });
    expect(loop!.days!['2026-11-30']).toMatchObject({ runs: 1, runSeconds: 26 * 60 });

    // A run the agent ended itself, or one past the cycle, isn't carried on.
    tick(10);
    expect((await run()).stored.runCount).toBe(2);
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    tick(50);
    expect((await run()).stored.runCount).toBe(3);
  });

  it('counts the statuses a helper agent names while the session is away, not Waiting', async () => {
    const doing = (status: string) => call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop: stored.id, status } });
    const { stored, runId } = await run({ cadenceSeconds: 3600, status: 'Plan' });
    tick(2);
    // The session hands the work to a helper and its turn ends; the helper names what it does.
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    tick(3);
    await doing('Code');
    tick(10);
    await doing('Build');
    tick(5);
    await send({ state: 'working', turn: 'start' });
    expect((await run()).runId).toBe(runId);
    tick(1);
    await call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Done by the helper' } });
    const [loop] = await loops();
    // Away 12:02–12:20: only 12:02–12:05, before the helper named anything, is Waiting.
    expect(loop!.runs[0]!.statusSeconds).toEqual({ Plan: 120, Waiting: 180, Code: 600, Build: 360 });
  });

  it("counts a queued job's time on the run that queued it: queued as Locked, running as its name", async () => {
    const job = (body: Record<string, unknown>) => call(loopJob, 'POST', '/api/v1/loops/job', { key, body });
    const { stored, runId } = await run({ cadenceSeconds: 3600, status: 'Code' });
    tick(2);
    const queued = await job({ loop: stored.id, name: 'Build: the lip fix', state: 'queued' });
    expect(queued.status).toBe(201);
    const id = (queued.body as { stored: LoopJob }).stored.id;
    expect(id).toMatch(new RegExp(`^${stored.id}-[0-9a-f]{8}$`));
    expect((queued.body as { stored: LoopJob }).stored).toMatchObject({ runId, name: 'Build', state: 'queued' });
    tick(1);
    await call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Queued the build' } });
    tick(10);
    expect((await job({ job: id, state: 'running' })).status).toBe(200);
    tick(5);
    await job({ job: id, state: 'done' });
    // Saying it again changes nothing.
    tick(1);
    await job({ job: id, state: 'failed' });

    const [loop] = await loops();
    expect(loop!.jobs![0]).toMatchObject({ state: 'done', startedAt: '2026-11-30T12:13:00.000Z', endedAt: '2026-11-30T12:18:00.000Z' });
    expect(loop!.runs[0]!.jobSeconds).toEqual({ Locked: 600, Build: 300 });
    expect(loop!.days!['2026-11-30']).toMatchObject({ runSeconds: 180 + 900, statusSeconds: { Code: 180, Locked: 600, Build: 300 } });

    expect((await job({ job: `${stored.id}-00000000`, state: 'done' })).status).toBe(404);
    expect((await job({ loop: stored.id, state: 'queued' })).status).toBe(400);
    expect((await job({ loop: stored.id, name: 'Build', state: 'done' })).status).toBe(400);
  });

  it('keeps jobs for the Locks tab past those the loop holds, with the lock they wait for and what held them', async () => {
    const job = (body: Record<string, unknown>) => call(loopJob, 'POST', '/api/v1/loops/job', { key, body });
    const { stored } = await run({ cadenceSeconds: 3600, status: 'Code' });
    const other = (await run({ name: 'Boss pass', status: 'Code' })).stored;
    // The boss loop builds 12:00–12:20 on the editor; the balance loop's build waits for it from 12:05.
    const holder = ((await job({ loop: other.id, name: 'Build', state: 'running', lock: 'Editor' })).body as { stored: LoopJob }).stored;
    expect(holder.lock).toBe('editor');
    tick(5);
    const waiter = ((await job({ loop: stored.id, name: 'Build', state: 'queued', lock: 'editor' })).body as { stored: LoopJob }).stored.id;
    tick(15);
    await job({ job: holder.id, state: 'done' });
    await job({ job: waiter, state: 'running' });
    tick(5);
    await job({ job: waiter, state: 'done' });
    // The loop's own list keeps the latest LIMITS.loopJobsKept; the history keeps them all.
    for (let i = 0; i < 70; i++) {
      tick(1);
      expect((await job({ loop: stored.id, name: 'Tests', state: 'running' })).body).toMatchObject({ ok: true });
    }
    expect((await loops()).find((l) => l.id === stored.id)!.jobs!.some((j) => j.id === waiter)).toBe(false);

    const res = await call(listLocks, 'GET', '/api/v1/locks?days=1', { owner: true });
    expect(res.status).toBe(200);
    const body = res.body as LocksResponse;
    const wait = body.waits.find((w) => w.id === waiter)!;
    expect(wait).toMatchObject({ loop: 'Balance pass', job: 'Build', lock: 'editor', seconds: 900, unheld: 0 });
    expect(wait.holders).toEqual([expect.objectContaining({ loop: 'Boss pass', job: 'Build', seconds: 900 })]);
    expect(body.days).toBe(1);
    // Any period from 5 minutes to a year, as on the Tasks tab; anything else is 7 days.
    expect((await call(listLocks, 'GET', '/api/v1/locks?days=12', { owner: true })).body).toMatchObject({ days: 12 });
    for (const asked of ['0', '0.001', '400', 'soon']) expect((await call(listLocks, 'GET', `/api/v1/locks?days=${asked}`, { owner: true })).body).toMatchObject({ days: 7 });
    // The wait ended at 12:20; it's 13:35 now: not in the last hour, all of it in the last 2.
    const hour = (await call(listLocks, 'GET', `/api/v1/locks?days=${1 / 24}`, { owner: true })).body as LocksResponse;
    expect(hour.waits.some((w) => w.id === waiter)).toBe(false);
    expect(Date.parse(hour.now) - Date.parse(hour.since)).toBe(3_600_000);
    const twoHours = (await call(listLocks, 'GET', `/api/v1/locks?days=${2 / 24}`, { owner: true })).body as LocksResponse;
    expect(twoHours.waits.find((w) => w.id === waiter)).toMatchObject({ seconds: 900, inPeriod: 900 });
  });

  it("names the lock a loop says it's Locked on", async () => {
    const { stored } = await run({ cadenceSeconds: 3600, status: 'Code' });
    tick(1);
    await call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop: stored.id, status: 'Locked: the device' } });
    tick(4);
    await call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop: stored.id, status: 'Code' } });
    const [loop] = await loops();
    expect(loop!.runs[0]!.segments!.find((s) => s.name === 'Locked')).toMatchObject({ lock: 'the device' });
    const body = (await call(listLocks, 'GET', '/api/v1/locks?days=1', { owner: true })).body as LocksResponse;
    expect(body.waits).toEqual([expect.objectContaining({ kind: 'status', lock: 'the device', seconds: 240 })]);
  });

  it('keeps the task a job is for, and the names the person gives groups of jobs', async () => {
    const job = (body: Record<string, unknown>) => call(loopJob, 'POST', '/api/v1/loops/job', { key, body });
    await send({ state: 'working', story: 'T-12: the boss arena' });
    const { stored } = await run({ cadenceSeconds: 3600, status: 'Code' });
    const other = (await run({ name: 'Boss pass', status: 'Code' })).stored;
    // Boss pass tests 12:00–12:20 (for the task its queue names); Balance pass's build waits from 12:05.
    const holder = ((await job({ loop: other.id, name: 'Tests', state: 'running', task: 'T-40', reason: '  runs the   boss tests ' })).body as { stored: LoopJob }).stored;
    expect(holder).toMatchObject({ task: 'T-40', taskFrom: 'queue', reason: 'runs the boss tests' });
    tick(5);
    const waiter = ((await job({ loop: stored.id, name: 'Build', state: 'queued' })).body as { stored: LoopJob }).stored;
    expect(waiter).toMatchObject({ task: 'T-12: the boss arena', taskFrom: 'story' });
    expect(waiter.reason).toBeUndefined();
    tick(15);
    // Running now, with what it does there; the waiter says what it does when it starts.
    expect(((await call(listLocks, 'GET', '/api/v1/locks?days=1', { owner: true })).body as LocksResponse).running).toEqual([expect.objectContaining({ job: 'Tests', reason: 'runs the boss tests' })]);
    await job({ job: holder.id, state: 'done' });
    expect(((await job({ job: waiter.id, state: 'running', reason: 'builds the arena' })).body as { stored: LoopJob }).stored.reason).toBe('builds the arena');
    tick(5);
    await job({ job: waiter.id, state: 'done' });
    // Unnamed, Build and Tests are two locks: nothing held the build.
    let body = (await call(listLocks, 'GET', '/api/v1/locks?days=1', { owner: true })).body as LocksResponse;
    expect(body.waits.find((w) => w.id === waiter.id)).toMatchObject({ lock: null, holders: [], task: { key: 'T-12', title: 'the boss arena', from: 'story' } });
    // Named one process, they're one lock: the tests held the build.
    const groups = [
      { machine: 'pc', project: null, job: 'Build' },
      { machine: 'pc', project: null, job: 'Tests' },
    ];
    expect((await call(labelLocks, 'POST', '/api/v1/locks/label', { key, body: { groups, name: 'Unreal build' } })).status).toBe(401);
    const res = await owner(labelLocks, '/api/v1/locks/label', { groups, name: 'Unreal  Engine build', about: 'Builds the game' });
    expect(res.status).toBe(400);
    const named = await owner(labelLocks, '/api/v1/locks/label', { groups: groups.map((g) => ({ ...g, project: 'Twisted Vanworld' })), name: 'Unreal  Engine build', about: 'Builds the game' });
    expect(named.status).toBe(200);
    body = (await call(listLocks, 'GET', '/api/v1/locks?days=1', { owner: true })).body as LocksResponse;
    expect(body.labels).toHaveLength(2);
    const wait = body.waits.find((w) => w.id === waiter.id)!;
    expect(wait).toMatchObject({ lock: 'unreal engine build', group: { machine: 'pc', lock: null, project: 'Twisted Vanworld', job: 'Build' } });
    expect(wait).toMatchObject({ reason: 'builds the arena' });
    expect(wait.holders).toEqual([expect.objectContaining({ loop: 'Boss pass', job: 'Tests', seconds: 900, task: { key: 'T-40', title: '', from: 'queue' }, reason: 'runs the boss tests' })]);
    const lock = summarizeLocks(body, null).locks[0]!;
    expect(lock).toMatchObject({ name: 'Unreal Engine build', about: 'Builds the game', tasks: [expect.objectContaining({ key: 'T-40', seconds: 900, loops: ['Boss pass'] })] });
    // An empty name forgets them.
    await owner(labelLocks, '/api/v1/locks/label', { groups: groups.map((g) => ({ ...g, project: 'Twisted Vanworld' })), name: '' });
    body = (await call(listLocks, 'GET', '/api/v1/locks?days=1', { owner: true })).body as LocksResponse;
    expect(body.labels).toEqual([]);
  });

  it('reviews one lock: findings, an order for its PC, groups a suggestion names as one lock, and the lead loop asked for the rest', async () => {
    const BUILD = { machine: 'pc', project: 'Twisted Vanworld', job: 'Build' };
    const job = (body: Record<string, unknown>) => call(loopJob, 'POST', '/api/v1/loops/job', { key, body });
    const beat = async () =>
      ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION], agentctl: { sha256: 'a'.repeat(64), autoUpdate: true, messages: true } } })).body as HeartbeatResponse)
        .lockReviews;
    // Which lock is required; nothing waited for it yet: nothing to review.
    expect((await owner(askLockReview, '/api/v1/locks/review', { project: 'Twisted Vanworld', questions: [] })).status).toBe(400);
    expect((await owner(askLockReview, '/api/v1/locks/review', { project: 'Twisted Vanworld', lock: BUILD, questions: [] })).status).toBe(409);
    const { stored } = await run({ cadenceSeconds: 3600, status: 'Code' });
    const lead = (await run({ name: 'Boss pass', status: 'Code' })).stored;
    await owner(updateLoop, '/api/v1/loops/update', { id: lead.id, lead: true });
    // The editor's tests run 12:00–12:30 and never wait; the build queued at 12:05 waits for nothing that reports.
    const imp = ((await job({ loop: lead.id, name: 'Tests', state: 'running' })).body as { stored: LoopJob }).stored;
    tick(5);
    const build = ((await job({ loop: stored.id, name: 'Build', state: 'queued' })).body as { stored: LoopJob }).stored;
    tick(25);
    await job({ job: imp.id, state: 'done' });
    await job({ job: build.id, state: 'running' });
    tick(5);
    await job({ job: build.id, state: 'done' });

    expect((await owner(askLockReview, '/api/v1/locks/review', { project: 'Twisted Vanworld', lock: BUILD, questions: ['nope'] })).status).toBe(400);
    const asked = await owner(askLockReview, '/api/v1/locks/review', { project: 'twisted vanworld', lock: BUILD, questions: ['processes'], extra: 'Do the tests need the build lock?', days: 1 });
    expect(asked.status).toBe(201);
    const { review } = asked.body as { review: LockReview };
    expect(review).toMatchObject({ project: 'Twisted Vanworld', lock: BUILD, lockName: 'Twisted Vanworld · Build', lockGroups: [{ ...BUILD, lock: null }], days: 1, machine: 'pc', agentId: SESSION, metrics: { waits: 1, seconds: 1500, unheld: 1500, locks: 1, named: 0 } });
    expect(review.findings.map((f) => f.id)).toEqual(['unnamed']);
    // The tests never waited, and are still a group a name can join to the build's.
    expect(review.groups).toEqual([
      expect.objectContaining({ id: 'G1', job: 'Build', name: null, waits: 1, seconds: 1500 }),
      expect.objectContaining({ id: 'G2', job: 'Tests', name: null, waits: 0 }),
    ]);
    expect(review.facts).toContain('G2: the Tests jobs of Twisted Vanworld on pc, not named · never waited');
    expect(review.questions.at(-1)).toBe('Do the tests need the build lock?');
    // One review of a lock at a time; the tests never waited, so they're no lock to review.
    expect((await owner(askLockReview, '/api/v1/locks/review', { project: 'Twisted Vanworld', lock: BUILD, questions: [] })).status).toBe(409);
    expect((await owner(askLockReview, '/api/v1/locks/review', { project: 'Twisted Vanworld', lock: { ...BUILD, job: 'Tests' }, questions: [] })).status).toBe(409);

    // The PC's heartbeat gets the order once; the reviewer starts, gets its job and answers.
    expect(await beat()).toEqual([{ project: 'Twisted Vanworld', review: review.id, agentId: SESSION }]);
    expect(await beat()).toBeUndefined();
    await call(lockReviewLaunchAck, 'POST', '/api/v1/locks/review-launch', { key, body: { project: 'Twisted Vanworld', review: review.id, machine: 'pc', status: 'started' } });
    const work = (await call(lockReviewJob, 'GET', `/api/v1/locks/review-job?project=Twisted%20Vanworld&review=${review.id}`, { key })).body as LockReviewJob;
    expect(work.prompt).toContain('You are reviewing one lock of Twisted Vanworld, "Twisted Vanworld · Build"');
    expect(work.review.facts).toMatch(/^Lock: Twisted Vanworld · Build, as the Locks tab calls it\./);
    expect(work.prompt).toContain('Do the tests need the build lock?');
    const answer = (body: Record<string, unknown>) => call(answerLockReview, 'POST', '/api/v1/locks/review-answer', { key, body: { project: 'Twisted Vanworld', review: review.id, ...body } });
    expect((await answer({ answer: { working: [] } })).status).toBe(400);
    const res = await answer({
      answer: {
        summary: 'The build waits on the editor, which no one counts as the same lock.',
        issues: [{ text: 'vw_lock.ps1 takes one lock for both', severity: 'high', refs: ['Scripts/vw_lock.ps1:12'] }],
        suggestions: [
          { text: 'Name the build and the tests one lock', kind: 'name', groups: ['G1', 'G2', 'G9'], name: 'Unreal build', about: 'One Unreal process at a time', effort: 'small' },
          { text: 'Run the tests from a snapshot', kind: 'script', loops: ['Boss pass'], saves: 'about 25 min a day' },
        ],
        answers: [{ question: 'Do the tests need the build lock?', answer: 'Yes.' }],
      },
      cost: { usd: 0.2, seconds: 300 },
    });
    expect(res.status).toBe(200);
    // A group the review didn't give is dropped.
    expect((res.body as WriteResponse<LockReview>).stored.answer!.suggestions[0]!.groups).toEqual(['G1', 'G2']);

    const act = (index: number, action: string) => owner(actOnLockReviewSuggestion, '/api/v1/locks/review-suggestion', { project: 'Twisted Vanworld', review: review.id, index, action });
    // Name them: the build and the tests count as one lock, past waits too; the tests held the build up.
    const named = (await act(0, 'name')).body as LockReviewsResponse & { delivery: string };
    expect(named.delivery).toContain('"Unreal build"');
    expect(named.reviews[0]!.answer!.suggestions[0]).toMatchObject({ state: 'named' });
    const locks = (await call(listLocks, 'GET', '/api/v1/locks?days=1', { owner: true })).body as LocksResponse;
    expect(locks.waits[0]).toMatchObject({ lock: 'unreal build', holders: [expect.objectContaining({ loop: 'Boss pass', job: 'Tests', seconds: 1500 })] });
    expect((await act(1, 'name')).status).toBe(409);

    // Do it: a comment on the lead loop; its answer shows on the suggestion.
    const done = (await act(1, 'do')).body as LockReviewsResponse & { delivery: string };
    expect(done.delivery).toMatch(/^Asked Boss pass, the project's lead loop/);
    const s = done.reviews[0]!.answer!.suggestions[1]!;
    expect(s).toMatchObject({ state: 'asked', askedLoop: lead.id, reply: null });
    const comment = (await loops()).find((l) => l.id === lead.id)!.comments.find((c) => c.id === s.commentId)!;
    expect(comment.text).toContain('Run the tests from a snapshot');
    expect(comment.text).toContain('Loops: Boss pass');
    expect((await act(1, 'do')).status).toBe(409);
    await call(replyLoopComment, 'POST', '/api/v1/loops/reply', { key, body: { loop: lead.id, comment: comment.id, text: 'The tests now read the snapshot.' } });
    const after = (await call(lockReviews, 'GET', '/api/v1/locks/reviews?project=twisted%20vanworld', { owner: true })).body as LockReviewsResponse;
    expect(after.reviews[0]!.answer!.suggestions[1]).toMatchObject({ reply: 'The tests now read the snapshot.', repliedBy: 'Boss pass' });

    // Skip, undo, and take the review off.
    await act(0, 'reset');
    await act(0, 'skip');
    expect(((await act(0, 'reset')).body as LockReviewsResponse).reviews[0]!.answer!.suggestions[0]!.state).toBeUndefined();
    expect((await call(lockReviews, 'GET', '/api/v1/locks/reviews?project=Twisted%20Vanworld', { key })).status).toBe(401);
    expect((await owner(cancelLockReview, '/api/v1/locks/review-cancel', { project: 'Twisted Vanworld', review: review.id })).status).toBe(200);
    expect(((await call(lockReviews, 'GET', '/api/v1/locks/reviews?project=Twisted%20Vanworld', { owner: true })).body as LockReviewsResponse).reviews).toEqual([]);
  });

  it("shows a job instead of Waiting while the agent is away from its run", async () => {
    const job = (body: Record<string, unknown>) => call(loopJob, 'POST', '/api/v1/loops/job', { key, body });
    const { stored } = await run({ cadenceSeconds: 3600, status: 'Code' });
    tick(1);
    const id = ((await job({ loop: stored.id, name: 'Build', state: 'queued' })).body as { stored: LoopJob }).stored.id;
    tick(1);
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    tick(3);
    await job({ job: id, state: 'running' });
    tick(5);
    await job({ job: id, state: 'done' });
    tick(2);
    await send({ state: 'working', turn: 'start' });
    await run();
    tick(1);
    await call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Built' } });
    const [loop] = await loops();
    const r = loop!.runs[0]!;
    expect(loop!.runs).toHaveLength(1);
    // Away 12:02–12:12: queued till 12:05, building till 12:10, and only the rest Waiting. Back, it
    // named nothing: it carries on in the status it was in.
    expect(r.statusSeconds).toEqual({ Code: 180, Waiting: 120 });
    expect(r.jobSeconds).toEqual({ Locked: 180, Build: 300 });
    expect(loop!.days!['2026-11-30']).toMatchObject({ runSeconds: 13 * 60, statusSeconds: { Code: 180, Waiting: 120, Locked: 180, Build: 300 } });
  });

  it('starts a run in Orient until it names a status, which replaces it from the start', async () => {
    const { stored } = await run();
    expect(stored.status).toEqual({ name: 'Orient', since: '2026-11-30T12:00:00.000Z', auto: true });
    tick(3);
    await call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop: stored.id, status: 'Code' } });
    tick(2);
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    expect((await loops())[0]!.runs[0]!.statusSeconds).toEqual({ Code: 300 });

    // A run that names none and ends with its request has no status: Orient would pass its work off as startup.
    tick(40);
    await run();
    tick(4);
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    expect((await loops())[0]!.runs[0]!.statusSeconds ?? {}).toEqual({});

    // loop end still asks for a status; one with nothing to do spent its time checking: Orient.
    tick(40);
    await run();
    tick(1);
    expect((await call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Done' } })).status).toBe(409);
    await call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Nothing to do', idle: true } });
    const [loop] = await loops();
    expect(loop!.runs[0]!.statusSeconds).toEqual({ Orient: 60 });
    expect(loop!.days!['2026-11-30']!.statusSeconds).toEqual({ Code: 300, Orient: 60 });
  });

  it('gives the time a request ended in unnamed to the status the run names when it comes back', async () => {
    const end = (body: Record<string, unknown>) => call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Done', ...body } });
    const { stored, runId } = await run({ cadenceSeconds: 3600 });
    tick(5);
    // It worked without naming a status, then ended its request to wait for a build.
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    tick(10);
    await send({ state: 'working', turn: 'start' });
    expect((await run()).runId).toBe(runId);
    tick(1);
    // Its wait is not a status it said: loop end still asks for one.
    expect((await end({})).status).toBe(409);
    await call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop: stored.id, status: 'Code' } });
    tick(2);
    expect((await end({})).status).toBe(200);
    const [loop] = await loops();
    expect(loop!.runs[0]!.statusSeconds).toEqual({ Code: 480, Waiting: 600 });
    expect(loop!.days!['2026-11-30']!.statusSeconds).toEqual({ Code: 480, Waiting: 600 });
  });

  it("ends a run its session dropped at the agent's last report, not when the next run starts", async () => {
    const { stored } = await run({ cadenceSeconds: 1800, status: 'Code' });
    tick(5);
    await send({ state: 'working', activity: 'Editing Ring.tsx' });
    // The session dies: no request end, no loop end. Hours later a new request runs the loop.
    tick(300);
    await send({ state: 'working', turn: 'start' });
    tick(1);
    await run({ status: 'Build' });
    const [loop] = await loops();
    expect(loop!.runs[1]).toMatchObject({ endedAt: '2026-11-30T12:05:00.000Z', statusSeconds: { Code: 300 } });
    expect(loop!.days!['2026-11-30']!.runSeconds).toBe(300);
  });

  it('shows when its agent last went idle and began a request, so the tab can tell a run its session lost', async () => {
    const { stored } = await run({ cadenceSeconds: 1200, status: 'Code' });
    expect((await loops())[0]).toMatchObject({ agentIdleAt: null, agentTurnStartedAt: '2026-11-30T12:00:00.000Z' });
    tick(14);
    // Its request ends, but its session never noted the run: the report doesn't name the loop.
    await send({ state: 'idle', turn: 'end' });
    tick(1);
    // Still idle: that's not going idle again.
    await send({ state: 'idle', activity: 'Waiting for your next prompt' });
    const [loop] = await loops();
    expect(loop).toMatchObject({ agentIdleAt: '2026-11-30T12:14:00.000Z' });
    expect(loop!.runs[0]!.endedAt).toBeNull();
    expect(lostLoopRun(loop!, clock.getTime())).toMatchObject({ run: { id: loop!.runs[0]!.id }, lastWord: '2026-11-30T12:00:00.000Z' });

    // A run its session ends with the request isn't lost.
    tick(30);
    await send({ state: 'working', turn: 'start' });
    const next = await run({ status: 'Build' });
    tick(3);
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    const [after] = await loops();
    expect(after!.runs[0]!.id).toBe(next.runId);
    expect(after!.runs[0]!.endedAt).toBe('2026-11-30T12:48:00.000Z');
    expect(lostLoopRun(after!, clock.getTime())).toBeNull();
  });

  it('ends the status of a run its session lost where its request ended, and tells the agent', async () => {
    const { stored } = await run({ cadenceSeconds: 1200, status: 'Code' });
    tick(14);
    // The session never noted the run: its reports don't name the loop. It goes on with the loop's
    // work in other requests for an hour and a half.
    await send({ state: 'idle', turn: 'end' });
    tick(20);
    await send({ state: 'working', turn: 'start' });
    tick(5);
    await send({ state: 'working', activity: 'Landing 1664' });
    tick(60);
    await send({ state: 'idle', turn: 'end' });
    tick(30);
    await send({ state: 'working', turn: 'start' });
    tick(1);
    const next = await run({ status: 'Cleanup' });
    expect(next.warnings.join(' ')).toContain('The run before this one (from 2026-11-30 12:00 UTC) never ended');
    expect(next.warnings.join(' ')).toContain('Its request ended at 2026-11-30 12:14 UTC');
    const [loop] = await loops();
    // Code only until its request ended; the rest of the run (to its agent's last report) has no status.
    expect(loop!.runs[1]).toMatchObject({
      lostAt: '2026-11-30T12:14:00.000Z',
      endedAt: '2026-11-30T13:39:00.000Z',
      statusSeconds: { Code: 840 },
      segments: [{ name: 'Code', from: '2026-11-30T12:00:00.000Z', to: '2026-11-30T12:14:00.000Z' }],
    });
    expect(loop!.days!['2026-11-30']).toMatchObject({ runSeconds: 5940, statusSeconds: { Code: 840 } });
    expect(stored.id).toBe(loop!.id);
  });

  it('counts a run from the first report since the agent was idle, when its request came without a start', async () => {
    tick(1);
    await send({ state: 'idle', turn: 'end' });
    tick(9);
    // A scheduled wake-up: no turn start, just work.
    await send({ state: 'working', activity: 'Checking the queue' });
    tick(4);
    await send({ state: 'working', activity: 'Logging an idea' });
    tick(1);
    const { stored } = await run({ cadenceSeconds: 1800, status: 'Planning' });
    expect(stored.runs[0]!.startedAt).toBe('2026-11-30T12:10:00.000Z');
  });

  it("takes an agent's comment on a loop, marked as from that agent, and hands it over at the next run", async () => {
    const { stored } = await run({ cadenceSeconds: 1800 });
    const res = await call(agentCommentOnLoop, 'POST', '/api/v1/loops/agent-comment', { key, body: { agentId: SESSION, loop: stored.id, text: 'Wire job reporting into the lock script.' } });
    expect(res.status).toBe(201);
    expect((res.body as { stored: LoopComment }).stored).toMatchObject({ from: 'Beaverlogger', byAgent: true, deliveredAt: null });
    tick(31);
    const next = await run();
    expect(next.comments.map((c) => [c.text, c.byAgent])).toEqual([['Wire job reporting into the lock script.', true]]);
    expect((await call(agentCommentOnLoop, 'POST', '/api/v1/loops/agent-comment', { body: { agentId: SESSION, loop: stored.id, text: 'x' } })).status).toBe(401);
    expect((await call(agentCommentOnLoop, 'POST', '/api/v1/loops/agent-comment', { key, body: { agentId: SESSION, loop: stored.id, text: ' ' } })).status).toBe(400);
  });

  it("posts a loop's answer to an agent's comment back into that agent's session", async () => {
    const messages = async () => ((await call(inbox, 'POST', '/api/v1/inbox', { key, body: { machine: 'pc' } })).body as { messages: { text: string; agentId: string }[] }).messages;
    const { stored } = await run({ cadenceSeconds: 1800 });
    const asker = 'pc/claude/s2';
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: asker, kind: 'claude-code', machine: 'pc', name: 'Otter', project: 'Agent Manager', state: 'working' } });
    const comment = ((await call(agentCommentOnLoop, 'POST', '/api/v1/loops/agent-comment', { key, body: { agentId: asker, loop: stored.id, text: 'Which process do the Build jobs wait for?' } })).body as { stored: LoopComment }).stored;
    expect(comment).toMatchObject({ from: 'Otter', byAgent: true, fromAgentId: asker });
    tick(1);
    const res = await call(replyLoopComment, 'POST', '/api/v1/loops/reply', { key, body: { loop: stored.id, comment: comment.id, text: 'The Unreal Engine build.' } });
    expect((res.body as WriteResponse<Loop>).warnings).toEqual([]);
    const back = (await messages()).filter((m) => m.agentId === asker);
    expect(back.map((m) => m.text)).toEqual([
      `The loop "Balance pass" (Twisted Vanworld) answered your comment ${comment.id} (Agent Manager Delux, Loops tab).

You asked: Which process do the Build jobs wait for?

Its answer:
The Unreal Engine build.`,
    ]);
    expect((await loops())[0]!.comments.find((c) => c.id === comment.id)).toMatchObject({ reply: 'The Unreal Engine build.', replySentAt: '2026-11-30T12:01:00.000Z' });
    // A session that's gone gets nothing; the answer waits on the Loops tab, and the loop is told so.
    await call(report, 'POST', '/api/v1/report', { key, body: { agentId: asker, kind: 'claude-code', machine: 'pc', state: 'stopped' } });
    const later = await call(replyLoopComment, 'POST', '/api/v1/loops/reply', { key, body: { loop: stored.id, comment: comment.id, text: 'And the Tests jobs too.' } });
    expect((later.body as WriteResponse<Loop>).warnings).toEqual(["Otter's session doesn't take messages now, so your answer waits on the Loops tab."]);
    expect((await messages()).filter((m) => m.agentId === asker)).toHaveLength(1);
  });

  it('counts a run from the start of the request it was started in', async () => {
    tick(30);
    await send({ state: 'working', turn: 'start' });
    tick(5);
    const { stored } = await run({ cadenceSeconds: 1800, status: 'Code' });
    expect(stored.runs[0]!.startedAt).toBe('2026-11-30T12:30:00.000Z');
    tick(1);
    await call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: stored.id, note: 'Done', status: 'Orient' } });
    const r = (await loops())[0]!.runs[0]!;
    // The status it started in covers the run from the request's start.
    expect(r.statusSeconds).toEqual({ Code: 360 });
    expect((await loops())[0]!.days!['2026-11-30']!.runSeconds).toBe(360);
  });

  it('fills only the gaps the statuses left, and warns when most of a run had none', async () => {
    const end = (body: Record<string, unknown>) => call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, note: 'Done', ...body } });
    const { stored } = await run();
    tick(2);
    await call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop: stored.id, status: 'Tests' } });
    tick(3);
    await call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop: stored.id, status: null } });
    tick(5);
    expect((await end({ loop: stored.id, status: 'Build' })).status).toBe(200);
    const r = (await loops())[0]!.runs[0]!;
    // The first status named covers the run from its start: the agent was at it before it said so.
    expect(r.statusSeconds).toEqual({ Tests: 300, Build: 300 });
    expect(r.segments!.map((s) => [s.name, s.from.slice(11, 16), s.to.slice(11, 16)])).toEqual([
      ['Tests', '12:00', '12:05'],
      ['Build', '12:05', '12:10'],
    ]);

    // Started in a status, the run can end without one, with a warning when most of it went unnamed.
    tick(1);
    const second = await run({ status: 'Code' });
    expect(second.stored.status).toMatchObject({ name: 'Code' });
    tick(1);
    await call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop: stored.id, status: null } });
    tick(9);
    const ended = await end({ loop: stored.id });
    expect(ended.status).toBe(200);
    expect((ended.body as { warnings: string[] }).warnings.join(' ')).toContain('9 of this run');
  });

  it('takes a name from the owner, and on auto asks for the cadence its runs take, outliers left out', async () => {
    const end = (id: string) => call(endLoopRun, 'POST', '/api/v1/loops/end', { key, body: { agentId: SESSION, loop: id, note: 'Done', status: 'Code' } });
    let id = '';
    // Runs of 2, 3, 3 and 60 minutes, at a 30 minute cadence: the hour is an outlier.
    for (const minutes of [2, 3, 3, 60]) {
      tick(40);
      const { stored } = await run({ cadenceSeconds: 1800 });
      id = stored.id;
      tick(minutes);
      await end(id);
    }
    expect(autoCadenceSeconds((await loops())[0]!.runs)).toBe(180);
    const renamed = ((await owner(updateLoop, '/api/v1/loops/update', { id, title: 'Balance', autoCadence: true })).body as { loop: LoopView }).loop;
    expect(renamed).toMatchObject({ title: 'Balance', name: 'Balance pass', autoCadence: true, cadenceSeconds: 180, cadenceBy: 'auto', wantedCadenceSeconds: null });
    // The agent still runs it by its own name.
    expect((await run()).stored.id).toBe(id);
    // Picking a cadence ends auto; an empty name goes back to its own.
    const picked = ((await owner(updateLoop, '/api/v1/loops/update', { id, cadenceSeconds: 900, title: '' })).body as { loop: LoopView }).loop;
    expect(picked).toMatchObject({ title: null, autoCadence: false, cadenceSeconds: 900, cadenceBy: 'owner' });
  });

  it('takes only the standard statuses, and their other words', async () => {
    const { stored } = await run();
    const status = (s: string) => call(setLoopStatus, 'POST', '/api/v1/loops/status', { key, body: { loop: stored.id, status: s } });
    expect((await status('1543')).status).toBe(400);
    expect((await status('1403 round d')).status).toBe(400);
    const taken = await status('testing');
    expect((taken.body as WriteResponse<Loop>).stored.status).toMatchObject({ name: 'Tests' });
    expect((taken.body as WriteResponse<Loop>).warnings.join(' ')).toContain('taken as "Tests"');
    expect(((await status('Build: sky glow')).body as WriteResponse<Loop>).stored.status).toMatchObject({ name: 'Build' });
  });

  it('resumes a loop whose session is gone through its PC\'s heartbeat', async () => {
    const { stored } = await run();
    // Still open: nothing to resume.
    expect((await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id })).status).toBe(409);
    await send({ state: 'stopped' });
    // Its own model, saved: not applied until the session is resumed with it.
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, runSettings: { model: 'sonnet' } });
    expect((await loops())[0]).toMatchObject({ runSettings: { model: 'sonnet' }, runSettingsAt: expect.any(String) });
    expect((await loops())[0]!.runSettingsAppliedAt ?? null).toBeNull();
    expect((await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id })).status).toBe(200);
    const beat = async () =>
      ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [] } })).body as HeartbeatResponse).resume;
    expect(await beat()).toEqual([{ loop: stored.id, agentId: SESSION, name: 'Balance pass', cadenceSeconds: null, runSettings: { model: 'sonnet' }, subscription: 'main' }]);
    // Sent once; not again on the next beat.
    expect(await beat()).toBeUndefined();
    expect((await call(resumeLoopAck, 'POST', '/api/v1/loops/resume-ack', { key, body: { loop: stored.id, machine: 'pc', status: 'opened' } })).status).toBe(200);
    expect((await loops())[0]!.resume).toMatchObject({ status: 'opened' });
    expect((await loops())[0]!.runSettingsAppliedAt).toEqual(expect.any(String));
    // Its next run clears it.
    await run();
    expect((await loops())[0]!.resume).toBeNull();
  });

  it('resumes a loop whose session crashed or went silent, ending what is left of it first', async () => {
    const { stored } = await run();
    const resume = () => owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id });
    // Failed: the loop isn't running, though its window may still be open.
    await send({ state: 'failed' });
    expect(((await resume()).body as { loop: LoopView }).loop.resume).toMatchObject({ restart: true, status: null });
    // Silent past its time, with no word that it closed (a PC restarted under it).
    await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id, cancel: true });
    await send({ state: 'working' });
    expect((await resume()).status).toBe(409);
    tick(24 * 60);
    expect((await loops())[0]!.agentState).toBe('lost');
    expect((await resume()).status).toBe(200);
  });

  it('alternates two efforts by day, restarting its session between runs at each turn', async () => {
    const { stored } = await run();
    const update = (body: Record<string, unknown>) => owner(updateLoop, '/api/v1/loops/update', { id: stored.id, ...body });
    const beat = async () =>
      ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION] } })).body as HeartbeatResponse).resume;
    const opened = () => call(resumeLoopAck, 'POST', '/api/v1/loops/resume-ack', { key, body: { loop: stored.id, machine: 'pc', status: 'opened' } });
    const now = async () => (await loops())[0]!;

    await update({ runSettings: { model: 'opus', effort: 'high' } });
    for (const bad of [['medium'], ['max', 'max'], ['medium', 'huge'], 'max']) expect((await update({ effortTest: bad })).status).toBe(400);
    expect((await update({ effortTest: ['medium', 'max'] })).status).toBe(200);
    expect(await now()).toMatchObject({ runSettings: { model: 'opus', effort: 'medium' }, effortTest: { efforts: ['medium', 'max'], before: 'high' } });

    // Mid-run it waits; between runs the restart goes out, once.
    expect(await beat()).toBeUndefined();
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    expect(await beat()).toEqual([expect.objectContaining({ restart: true, runSettings: { model: 'opus', effort: 'medium' } })]);
    await opened();
    expect(await beat()).toBeUndefined();
    tick(23 * 60);
    await send({ state: 'idle' });
    expect(await beat()).toBeUndefined();

    // The next day it's the other's turn. Changing the model keeps the test going.
    tick(61);
    await send({ state: 'idle' });
    expect(await beat()).toEqual([expect.objectContaining({ restart: true, runSettings: { model: 'opus', effort: 'max' } })]);
    await opened();
    await update({ runSettings: { model: 'sonnet', effort: 'max' } });
    expect((await now()).effortTest).toMatchObject({ efforts: ['medium', 'max'] });

    // Paused, nothing turns.
    await update({ paused: true });
    tick(24 * 60);
    await send({ state: 'idle' });
    expect(await beat()).toBeUndefined();
    expect((await now()).runSettings).toMatchObject({ effort: 'max' });
    await update({ paused: false });

    // Ending it puts back the effort from before; so does nothing else but the owner's own pick, which ends it.
    await update({ effortTest: null });
    expect(await now()).toMatchObject({ runSettings: { model: 'sonnet', effort: 'high' }, effortTest: null });
    await update({ effortTest: ['low', 'high'] });
    await update({ runSettings: { effort: 'xhigh' } });
    expect(await now()).toMatchObject({ runSettings: { effort: 'xhigh' }, effortTest: null });
  });

  it('restarts a loop whose session is open, between runs, so it takes its settings', async () => {
    const { stored } = await run();
    await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, runSettings: { model: 'claude-opus-5-5', effort: 'max' } });
    const restart = await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id, restart: true });
    expect(restart.status).toBe(200);
    expect((restart.body as { loop: LoopView }).loop.resume).toMatchObject({ restart: true, status: null });
    const beat = async () =>
      ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION] } })).body as HeartbeatResponse).resume;
    // Mid-run: it waits.
    expect(await beat()).toBeUndefined();
    // The run's request ends: now it goes out, marked a restart.
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    expect(await beat()).toEqual([{ loop: stored.id, agentId: SESSION, name: 'Balance pass', cadenceSeconds: null, runSettings: { model: 'claude-opus-5-5', effort: 'max' }, restart: true, subscription: 'main' }]);
    // Not answered (the PC found it busy): a run starting meanwhile keeps the order, and it goes out again later.
    tick(4);
    await send({ state: 'working', turn: 'start' });
    await run();
    expect((await loops())[0]!.resume).toMatchObject({ restart: true, status: null });
    expect(await beat()).toBeUndefined();
    await send({ state: 'idle', turn: 'end' });
    expect((await beat())?.[0]).toMatchObject({ restart: true });
    expect((await call(resumeLoopAck, 'POST', '/api/v1/loops/resume-ack', { key, body: { loop: stored.id, machine: 'pc', status: 'opened' } })).status).toBe(200);
    expect((await loops())[0]).toMatchObject({ resume: { status: 'opened' }, runSettingsAppliedAt: expect.any(String) });
    // Its next run clears it.
    await run();
    expect((await loops())[0]!.resume).toBeNull();
    // A restart order that never gets its quiet moment is given up, saying why.
    await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id, restart: true });
    await send({ state: 'working', turn: 'start' });
    tick(91);
    expect(await beat()).toBeUndefined();
    expect((await loops())[0]!.resume).toMatchObject({ status: 'failed', reason: expect.stringContaining('may have stayed busy') });
  });

  it('says what a session stopped on a prompt waits on, asks a fresh session why, and restarts it after half an hour', async () => {
    const { stored } = await run();
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    tick(5);
    await send({ state: 'working', turn: 'start' });
    await send({ state: 'waiting', activity: 'Claude needs your permission to use Bash' });
    expect((await loops())[0]).toMatchObject({ agentState: 'waiting', agentWaitingOn: 'Claude needs your permission to use Bash' });
    // A question posted into it would wait behind the prompt: a fresh read-only session looks instead.
    const asked = await owner(askWhy, '/api/v1/loops/ask-why', { id: stored.id, problem: { key: 'Waiting on you|r1', title: 'Waiting on you' }, question: 'Why?' });
    expect(asked.body).toMatchObject({ via: 'session', delivery: expect.stringContaining('stopped on a prompt') });
    // A restart holds while the prompt is new, and goes once nobody has answered it for half an hour.
    await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id, restart: true });
    const beat = async () =>
      ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION] } })).body as HeartbeatResponse).resume;
    expect(await beat()).toBeUndefined();
    tick(31);
    expect((await beat())?.[0]).toMatchObject({ loop: stored.id, restart: true });
  });

  it('keeps what a restart waits for, as its PC says, and restarts now when the owner says so', async () => {
    const { stored } = await run();
    await send({ loop: stored.id, state: 'idle', turn: 'end' });
    await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id, restart: true });
    const beat = async () =>
      ((await call(heartbeat, 'POST', '/api/v1/heartbeat', { key, body: { machine: 'pc', kind: 'claude-code', agentIds: [SESSION] } })).body as HeartbeatResponse).resume;
    expect((await beat())?.[0]).toMatchObject({ restart: true });
    expect((await beat())?.[0]?.force).toBeUndefined();
    // The PC finds it busy and says why: still to do, with the reason.
    const waiting = { loop: stored.id, machine: 'pc', status: 'waiting', reason: 'a helper agent is working (Explore, since 14:02 UTC)' };
    expect((await call(resumeLoopAck, 'POST', '/api/v1/loops/resume-ack', { key, body: waiting })).status).toBe(200);
    expect((await loops())[0]!.resume).toMatchObject({ status: null, waiting: { reason: waiting.reason, at: expect.any(String) } });
    // Restart now: the order goes out forced, past the PC's wait for a quiet moment, even mid-request.
    await send({ state: 'working', turn: 'start' });
    expect((await owner(resumeLoop, '/api/v1/loops/resume', { id: stored.id, restart: true, force: true })).status).toBe(200);
    expect((await beat())?.[0]).toMatchObject({ loop: stored.id, restart: true, force: true });
    expect((await call(resumeLoopAck, 'POST', '/api/v1/loops/resume-ack', { key, body: { loop: stored.id, machine: 'pc', status: 'opened' } })).status).toBe(200);
    expect((await loops())[0]!.resume).toMatchObject({ status: 'opened', waiting: null });
    // A late "waiting" doesn't undo it.
    await call(resumeLoopAck, 'POST', '/api/v1/loops/resume-ack', { key, body: waiting });
    expect((await loops())[0]!.resume).toMatchObject({ status: 'opened', waiting: null });
  });

  it('refuses bad input and unknown loops, and deletes a loop', async () => {
    expect((await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: SESSION, name: 'x', cadenceSeconds: 5 } })).status).toBe(400);
    expect((await call(startLoopRun, 'POST', '/api/v1/loops/run', { key, body: { agentId: 'nobody', name: 'x' } })).status).toBe(404);
    expect((await call(startLoopRun, 'POST', '/api/v1/loops/run', { body: { agentId: SESSION, name: 'x' } })).status).toBe(401);
    expect((await call(setLoop, 'POST', '/api/v1/loops/set', { key, body: { agentId: SESSION, name: 'Never run', cadenceSeconds: 600 } })).status).toBe(404);
    expect((await owner(updateLoop, '/api/v1/loops/update', { id: 'f'.repeat(32), paused: true })).status).toBe(404);
    // A report tagged with a loop that's gone still counts as a report.
    expect((await send({ loop: 'f'.repeat(32), usage: tokens(1) })).status).toBe(200);

    const { stored } = await run();
    const view = ((await owner(updateLoop, '/api/v1/loops/update', { id: stored.id, paused: true })).body as { loop: LoopView }).loop;
    expect(view.paused).toBe(true);
    await owner(deleteLoop, '/api/v1/loops/delete', { id: stored.id });
    expect(await loops()).toEqual([]);
  });
});

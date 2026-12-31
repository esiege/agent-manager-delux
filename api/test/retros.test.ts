import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_WRITE_HEADER, applyRetroChange, type CalendarResponse, type CreateKeyResponse, type LoopRunResponse, type Retro, type RetroResponse, type RetroThemesResponse, type RetrosResponse } from '@agent-manager-delux/shared';
import { resetAuthState } from '../src/auth';
import { createCalendarEvent, endCalendarEvent, listCalendar } from '../src/handlers/calendar';
import { report } from '../src/handlers/ingest';
import { createKey } from '../src/handlers/keys';
import { setLoop, startLoopRun } from '../src/handlers/loops';
import { addRetroItem, decideRetro, decideRetroTheme, listRetros, putRetro, putRetroThemes, reviewRetro } from '../src/handlers/retros';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';

const OWNER = 'owner@example.com';
const LEAD = 'pc/claude/lead';
const BOSS = 'pc/claude/boss';
const DAY = '2026-12-22';
const RULES = '# Boss\n1. Build first.\n2. Read the whole log.\n3. Report.';
let clock: Date;
let ctx: Ctx;
let key: string;
let boss: string;

function call(handler: Handler, path: string, opts: { body?: unknown; key?: string; owner?: boolean; method?: string } = {}) {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (opts.key) headers.set('x-agent-manager-key', opts.key);
  if (opts.owner) {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  }
  const req: Req = { method: opts.method ?? 'POST', url: `https://manager.test${path}`, headers, body: opts.body === undefined ? '' : JSON.stringify(opts.body) };
  return guarded(handler, () => {})(req, ctx);
}

const summary = { workedOn: 'T-1', successes: 'T-1 done', failures: 'none' };
const improve = { kind: 'improve', text: 'Read less', evidence: 'T-1 took an hour of reading', measure: 'Minutes a run', title: 'Read less' };
const add = { kind: 'add', text: 'Say thanks', evidence: 'Asked for' };
const keep = { kind: 'keep', text: 'Build first' };
const write = (items: unknown[], more: Record<string, unknown> = {}) => call(putRetro, '/api/v1/retros', { key, body: { loop: boss, day: DAY, agentId: BOSS, summary, items, ...more } });
const written = async (items: unknown[]) => ((await write(items)).body as RetroResponse).retro;
/** With the exact wording items had before 2026-12-26: those still waiting can be approved. */
const wordings = [{ before: '2. Read the whole log.', after: '2. Read the end of the log.' }, { before: null, after: '4. Say thanks.' }];
const worded = async () => {
  const sent = await written([improve, add]);
  const retro = { ...sent, items: sent.items.map((i, n) => ({ ...i, change: wordings[n]! })) };
  await ctx.store.putRetro(retro);
  return retro;
};
const decide = (retro: Retro, n: number, action: string, note?: string) => call(decideRetro, '/api/v1/retros/decide', { owner: true, body: { retro: retro.id, item: retro.items[n]!.id, action, note } });
const loop = async () => (await ctx.store.getLoop(boss))!;

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-22T20:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  key = ((await call(createKey, '/api/v1/keys', { owner: true, body: { name: 'pc' } })).body as CreateKeyResponse).secret;
  for (const [agentId, name] of [[BOSS, 'Boss loop'], [LEAD, 'Lead loop']] as const) {
    await call(report, '/api/v1/report', { key, body: { agentId, kind: 'claude-code', machine: 'pc', name: agentId.split('/')[2], project: 'TVW', state: 'working', turn: 'start' } });
    const run = (await call(startLoopRun, '/api/v1/loops/run', { key, body: { agentId, name } })).body as LoopRunResponse;
    if (agentId === BOSS) boss = run.stored.id;
  }
  await call(setLoop, '/api/v1/loops/set', { key, body: { agentId: BOSS, name: 'Boss loop', instructions: RULES } });
});

describe('retros', () => {
  it('changes the instructions on each approval, one after another', async () => {
    const retro = await worded();
    const res = await decide(retro, 0, 'approve');
    expect(res.status).toBe(200);
    expect((await loop()).instructions).toBe(RULES.replace('the whole log', 'the end of the log'));
    expect((res.body as RetroResponse).retro.items[0]!.appliedRev).toBe((await loop()).instructionsRev);
    await decide(retro, 1, 'approve');
    expect((await loop()).instructions).toContain('3. Report.\n\n4. Say thanks.');
    expect((await loop()).instructionsBy).toBe('owner');
    expect((await loop()).comments).toHaveLength(0);
    expect((await decide(retro, 0, 'approve')).status).toBe(409);
  });

  it('leaves the instructions alone on a no, or when they changed since', async () => {
    const retro = await worded();
    await decide(retro, 1, 'reject', 'not now');
    expect((await loop()).instructions).toBe(RULES);
    await call(setLoop, '/api/v1/loops/set', { key, body: { agentId: BOSS, name: 'Boss loop', instructions: '# All new' } });
    expect((await decide(retro, 0, 'approve')).status).toBe(409);
    expect((await loop()).instructions).toBe('# All new');
    const [now] = ((await call(listRetros, '/api/v1/retros?project=tvw', { key, method: 'GET' })).body as RetrosResponse).retros;
    expect(now!.items.map((i) => [i.status, i.note])).toEqual([['proposed', null], ['rejected', 'not now']]);
  });

  it('hands an approved item without wording to the loop as a comment', async () => {
    const retro = await written([{ kind: 'drop', text: 'The skill repeats step 1', evidence: 'Ran twice' }]);
    await decide(retro, 0, 'approve', 'soon please');
    expect((await loop()).instructions).toBe(RULES);
    expect((await loop()).comments[0]!.text).toMatch(/The skill repeats step 1[\s\S]*soon please/);
  });

  it('keeps ids of items sent again, gives reworded ones new ids, and keeps decided ones', async () => {
    const first = await written([improve, add]);
    await decide(first, 1, 'reject');
    const again = await written([improve, { ...add, text: 'Say thanks twice' }]);
    expect(again.items.map((i) => i.id)).toContain(first.items[0]!.id);
    expect(again.items.map((i) => i.status).sort()).toEqual(['proposed', 'proposed', 'rejected']);
    const reworded = await written([{ ...improve, text: 'Never read' }]);
    expect(reworded.items.some((i) => i.id === first.items[0]!.id)).toBe(false);
    expect((await decide(first, 0, 'approve')).status).toBe(404);
  });

  it('takes the lead’s review, not the loop’s own', async () => {
    const retro = await written([improve]);
    const review = (agentId: string) =>
      call(reviewRetro, '/api/v1/retros/review', { key, body: { loop: boss, day: DAY, agentId, corrections: ['T-2 was reopened'], verdicts: [{ item: retro.items[0]!.id, verdict: 'yes', reason: 'The log shows it' }], items: [add] } });
    expect((await review(BOSS)).status).toBe(409);
    const after = ((await review(LEAD)).body as RetroResponse).retro;
    expect(after.corrections[0]).toMatchObject({ text: 'T-2 was reopened', by: 'lead' });
    expect(after.items[0]!.review).toMatchObject({ verdict: 'yes', by: 'lead' });
    expect(after.items[1]).toMatchObject({ from: 'reviewer', status: 'proposed' });
    // The loop sending its own again leaves the lead's item and review.
    const again = await written([improve]);
    expect(again.items).toHaveLength(2);
    expect(again.items.find((i) => i.from === 'loop')!.review).not.toBeNull();
  });

  it('tells the loop the person’s own item', async () => {
    const res = await call(addRetroItem, '/api/v1/retros/item', { owner: true, body: { loop: boss, day: DAY, kind: 'keep', text: 'The jokes' } });
    expect(res.status).toBe(201);
    expect((await loop()).comments[0]!.text).toContain('The jokes');
    expect((await call(addRetroItem, '/api/v1/retros/item', { owner: true, body: { loop: boss, day: DAY, kind: 'nope', text: 'x' } })).status).toBe(400);
  });

  it('turns away what it should', async () => {
    expect((await write([{ ...improve, change: { before: 'x', after: 'y' } }])).status).toBe(400);
    expect((await write([improve, add, keep])).status).toBe(400);
    expect((await write([{ ...improve, title: 'x'.repeat(81) }])).status).toBe(400);
    expect((await written([keep])).items[0]!.status).toBe('noted');
    expect((await write([{ ...improve, evidence: '' }])).status).toBe(400);
    expect((await write([], { day: '2026-02-31' })).status).toBe(400);
    expect((await write([], { summary: { workedOn: 'x' } })).status).toBe(400);
    const retro = await written([improve]);
    const body = { retro: retro.id, item: retro.items[0]!.id, action: 'approve' };
    expect((await call(decideRetro, '/api/v1/retros/decide', { key, body })).status).toBe(401);
    expect((await call(putRetro, '/api/v1/retros', { owner: true, body: {} })).status).toBe(401);
  });

  it('reads the change exactly', () => {
    expect(applyRetroChange('a\r\nb', { before: 'a\nb', after: 'c' })).toEqual({ text: 'c' });
    expect(applyRetroChange('a a', { before: 'a', after: 'c' })).toHaveProperty('error');
    expect(applyRetroChange('c', { before: 'a', after: 'c' })).toEqual({ text: 'c' });
    expect(applyRetroChange('a $& b', { before: 'a', after: '$&' })).toEqual({ text: '$& $& b' });
  });
});

describe('the themes', () => {
  let lead: string;
  const theme = (more: object = {}) => ({ title: 'Reading takes too long', text: 'Both loops lost an hour to it.', proposal: 'Read only the end', loops: ['Boss loop', 'lead loop'], items: [], ...more });
  const send = (themes: unknown[], more: Record<string, unknown> = {}) => call(putRetroThemes, '/api/v1/retros/themes', { key, body: { loop: lead, agentId: LEAD, themes, ...more } });
  const run = async () => ((await call(startLoopRun, '/api/v1/loops/run', { key, body: { agentId: LEAD, name: 'Lead loop' } })).body as LoopRunResponse).warnings.join(' ');
  const leadComments = async () => (await ctx.store.getLoop(lead))!.comments;
  let retro: Retro;
  beforeEach(async () => {
    const found = (await ctx.store.listLoops(10)).find((l) => l.name === 'Lead loop')!;
    lead = found.id;
    await ctx.store.putLoop({ ...found, lead: true });
    retro = await written([improve, add]);
  });
  const other = () => call(putRetro, '/api/v1/retros', { key, body: { loop: lead, day: DAY, agentId: LEAD, summary, items: [] } });

  it('are asked of the lead once every retro is in, and until it has sent them', async () => {
    expect(await run()).not.toContain('RETRO THEMES');
    await other();
    expect(await run()).toContain('RETRO THEMES');
    expect((await send([theme()])).status).toBe(200);
    expect(await run()).not.toContain('RETRO THEMES');
  });

  it('settle the items they cover with one answer, which the lead is told', async () => {
    await other();
    const { themes } = (await send([theme({ items: [retro.items[0]!.id] }), theme({ title: 'Good jokes', proposal: undefined })])).body as RetroThemesResponse;
    expect(themes.themes.map((t) => t.status)).toEqual(['proposed', 'noted']);
    expect(themes.themes[0]!.loops).toEqual(['Boss loop', 'Lead loop']);
    expect((await decide(retro, 0, 'approve')).status).toBe(409);
    const answer = (n: number) => call(decideRetroTheme, '/api/v1/retros/themes/decide', { owner: true, body: { themes: themes.id, theme: themes.themes[n]!.id, action: 'approve', note: 'please' } });
    expect((await answer(0)).status).toBe(200);
    expect((await leadComments())[0]!.text).toMatch(/Read only the end[\s\S]*Boss loop: Read less[\s\S]*please/);
    expect((await answer(0)).status).toBe(409);
    expect((await answer(1)).status).toBe(409);
    // The one no theme covers is still the person's to decide by itself.
    expect((await decide(retro, 1, 'reject')).status).toBe(200);
    // Sent again: the decided one stays, the rest are replaced.
    const again = ((await send([theme({ title: 'New' })])).body as RetroThemesResponse).themes;
    expect(again.themes.map((t) => [t.title, t.status])).toEqual([['Reading takes too long', 'approved'], ['New', 'proposed']]);
    const listed = (await call(listRetros, '/api/v1/retros?project=tvw', { key, method: 'GET' })).body as RetrosResponse;
    expect(listed.themes).toHaveLength(1);
  });

  it('turn away what they should', async () => {
    await other();
    const status = async (t: object, more = {}) => (await send([theme(t)], more)).status;
    expect(await status({ items: ['nope'] })).toBe(400);
    expect(await status({ items: [retro.items[0]!.id], proposal: undefined })).toBe(400);
    expect(await status({ loops: ['Nobody'] })).toBe(400);
    expect(await status({ loops: [] })).toBe(400);
    expect(await status({}, { loop: boss, agentId: BOSS })).toBe(409);
    expect(await status({}, { agentId: BOSS })).toBe(409);
    expect(await status({}, { day: '2026-12-01' })).toBe(404);
    expect((await send([])).status).toBe(400);
    expect((await send(Array(6).fill(theme()))).status).toBe(400);
    expect((await call(decideRetroTheme, '/api/v1/retros/themes/decide', { key, body: {} })).status).toBe(401);
  });
});

describe('the retro event', () => {
  const events = async () => ((await call(listCalendar, '/api/v1/calendar', { owner: true, method: 'GET' })).body as CalendarResponse).events;
  it('comes twice a day, each with its own retro and the time it covers', async () => {
    await call(createCalendarEvent, '/api/v1/calendar', { owner: true, body: { kind: 'retro', project: 'TVW', everyHours: 12 } });
    const first = await written([improve]);
    expect(first.from).toBeNull();
    clock = new Date('2026-12-23T08:30:00Z');
    await events();
    const second = await written([add]);
    expect(second.id).not.toBe(first.id);
    expect([second.from, second.to]).toEqual([first.to, '2026-12-23T08:30:00.000Z']);
    // The first's proposal still waits, and the lead's review goes to the latest.
    const all = ((await call(listRetros, '/api/v1/retros', { key, method: 'GET' })).body as RetrosResponse).retros;
    expect(all).toHaveLength(2);
    const reviewed = await call(reviewRetro, '/api/v1/retros/review', { key, body: { loop: boss, day: DAY, agentId: LEAD, verdicts: [{ item: second.items[0]!.id, verdict: 'yes', reason: 'ok' }] } });
    expect((reviewed.body as RetroResponse).retro.id).toBe(second.id);
    clock = new Date('2026-12-23T09:00:00Z');
    expect((await written([add])).from).toBe(first.to);
  });

  it('starts by hand over an exact time, beside a scheduled one', async () => {
    const make = async (more: object) => call(createCalendarEvent, '/api/v1/calendar', { owner: true, body: { kind: 'retro', project: 'TVW', ...more } });
    const span = { coversFrom: '2026-12-15T08:00:00.000Z', coversTo: '2026-12-18T08:00:00.000Z' };
    expect((await make({ ...span, everyHours: 24 })).status).toBe(400);
    expect((await make({ coversFrom: span.coversTo, coversTo: span.coversFrom })).status).toBe(400);
    expect((await make({ coversFrom: '2027-01-01T00:00:00Z' })).status).toBe(400);
    const scheduled = (await make({ everyHours: 24 })).body as { event: { id: string } };
    clock = new Date('2026-12-22T21:00:00Z');
    const manual = (await make(span)).body as { event: { id: string } };
    const retro = await written([improve]);
    expect([retro.event, retro.from, retro.to]).toEqual([manual.event.id, span.coversFrom, span.coversTo]);
    // The scheduled one still waits for its own; the manual one can be sent again by name.
    const other = await written([]);
    expect(other.event).toBe(scheduled.event.id);
    const again = ((await write([improve], { event: manual.event.id })).body as RetroResponse).retro;
    expect([again.id, again.items[0]!.id]).toEqual([retro.id, retro.items[0]!.id]);
    expect((await write([], { event: 'nope' })).status).toBe(404);
  });

  it('covers the stretch it is set to, and takes only sensible ones', async () => {
    const make = (more: object) => call(createCalendarEvent, '/api/v1/calendar', { owner: true, body: { kind: 'retro', project: 'TVW', ...more } });
    expect((await make({ everyHours: 1 })).status).toBe(400);
    expect((await make({ coversHours: 9999 })).status).toBe(400);
    await make({ everyHours: 168, coversHours: 72 });
    const run = (await call(startLoopRun, '/api/v1/loops/run', { key, body: { agentId: BOSS, name: 'Boss loop' } })).body as LoopRunResponse;
    expect(run.warnings.join(' ')).toContain('covering the last 3 days');
    expect((await written([])).from).toBe('2026-12-19T20:00:00.000Z');
  });

  it('asks the project’s loops, is answered by their retros, and comes back', async () => {
    expect((await call(createCalendarEvent, '/api/v1/calendar', { owner: true, body: { kind: 'retro' } })).status).toBe(400);
    await call(createCalendarEvent, '/api/v1/calendar', { owner: true, body: { kind: 'retro', project: 'TVW', everyHours: 24 } });
    let [now, next] = await events();
    expect(now!.participants.map((p) => [p.name, p.state])).toEqual([['Boss loop', 'pending'], ['Lead loop', 'pending']]);
    expect([next!.status, next!.startsAt]).toEqual(['upcoming', '2026-12-23T20:00:00.000Z']);
    const run = (await call(startLoopRun, '/api/v1/loops/run', { key, body: { agentId: BOSS, name: 'Boss loop' } })).body as LoopRunResponse;
    expect(run.warnings.join(' ')).toContain('Retro time');
    await written([]);
    [now] = await events();
    expect(now!.participants.find((p) => p.name === 'Boss loop')!.state).toBe('ready');
    expect(await events()).toHaveLength(2);
    // Three days with no PC on: one event for the next day, none for those missed.
    clock = new Date('2026-12-26T21:00:00Z');
    const open = (await events()).filter((e) => e.status === 'upcoming' || e.status === 'active');
    expect(open.map((e) => e.startsAt)).toEqual(['2026-12-27T20:00:00.000Z']);
    await call(endCalendarEvent, '/api/v1/calendar/end', { owner: true, body: { id: open[0]!.id, cancel: true } });
    clock = new Date('2026-12-29T21:00:00Z');
    expect((await events()).filter((e) => e.status === 'upcoming')).toHaveLength(0);
  });
});

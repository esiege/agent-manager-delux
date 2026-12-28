// How long a loop's conversation is, and keeping it short between its runs: every request of a run
// reads the conversation again, so a loop left to grow spends most of its tokens on that. A session
// can't be told to compact, so its PC does it while it's closed: the restart that takes a loop's
// settings compacts first (reporter resume.ts), or opens a new session instead.

import { COMPACT_BETWEEN, effectiveState, isRunning, loopEverySeconds, type Agent, type Compaction, type Loop, type TokenBreakdown, type WriteResponse } from '@agent-manager-delux/shared';
import { requireKey } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
import { machineHold } from './calendar';
import { resumeFor, withResume } from './loops';

const MAX_LOOPS = 500;
const COMPACTIONS_KEPT = 40;
const SUB_AGENTS_KEPT = 60;

/** Notes on the loop a session runs how long its conversation is, and what was compacted, its sub-agents' included. */
export async function noteContext(ctx: Ctx, agent: Agent, input: { loop?: string; context?: number; compactions?: Compaction[]; breakdown?: TokenBreakdown[]; at?: string }): Promise<void> {
  const session = agent.parentId ? await ctx.store.getAgent(agent.parentId) : agent;
  const id = input.loop ?? session?.loopRan?.id;
  const loop = id && session ? await ctx.store.getLoop(id) : null;
  if (!loop || !session || loop.agentId !== session.id) return;
  const at = input.at ?? ctx.now().toISOString();
  const sub = Boolean(agent.parentId);
  const known = loop.compactions ?? [];
  // A session that reopens tells of the last minutes' again.
  const fresh = (input.compactions ?? []).filter((c) => !known.some((k) => k.at === c.at && k.from === c.from)).map((c) => (sub ? { ...c, sub: true as const } : c));
  const compactions = fresh.length ? [...fresh, ...known].sort((a, b) => b.at.localeCompare(a.at)).slice(0, COMPACTIONS_KEPT) : loop.compactions;
  const newer = !sub && input.context && !(loop.context && loop.context.agentId === session.id && loop.context.at > at);
  // A sub-agent reports its whole breakdown when it stops; one picked up again reports a longer one.
  const calls = sub ? (input.breakdown ?? []).flatMap((b) => b.sources).reduce((n, s) => n + (s.source.startsWith('tool:') ? s.calls : 0), 0) : 0;
  const subAgents = calls ? [{ id: agent.id, name: agent.name, at, calls }, ...(loop.subAgents ?? []).filter((s) => s.id !== agent.id)].slice(0, SUB_AGENTS_KEPT) : null;
  if (!fresh.length && !newer && !subAgents) return;
  await ctx.store.putLoop({ ...loop, ...(compactions ? { compactions } : {}), ...(subAgents ? { subAgents } : {}), ...(newer ? { context: { tokens: input.context!, at, agentId: session.id } } : {}) });
}

/** The order goes out this long before the next run is due: its PC takes it at a heartbeat, once the session has been still a while. */
const LEAD_MS = 4 * 60_000;
/** Asked, and the conversation wasn't compacted: something's in the way, so not at every run. */
const COMPACT_RETRY_MS = 6 * 60 * 60_000;
/** A restart that failed isn't tried again before this. */
const FAILED_RETRY_MS = 60 * 60_000;

/** What the loop's conversation needs before its next run, or null. */
export function freshenWith(loop: Loop, now: number): 'compact' | 'fresh' | null {
  const mode = loop.runSettings?.compact;
  const run = loop.runs[0];
  if (!mode || loop.kind !== 'claude-code' || loop.paused || loop.limited || loop.idleStop || loop.resumeWait?.sentAt) return null;
  // Its session has run it, and it's between runs.
  if (!run?.endedAt || run.agentId !== loop.agentId || loop.context?.agentId !== loop.agentId) return null;
  const r = loop.resume;
  if (r && (r.status === null || (r.status === 'failed' && now - Date.parse(r.at) < FAILED_RETRY_MS))) return null;
  // Restarted since its last run: that run comes first.
  if (r?.status === 'opened' && r.at > run.startedAt) return null;
  const every = loopEverySeconds(loop);
  if (loop.lastRunAt && every && now < Date.parse(loop.lastRunAt) + every * 1000 - LEAD_MS) return null;
  if (mode === 'fresh') return 'fresh';
  if (loop.context.tokens <= COMPACT_BETWEEN[mode]) return null;
  const asked = loop.compactAskedAt;
  if (asked && now - Date.parse(asked) < COMPACT_RETRY_MS && !(loop.compactions ?? []).some((c) => !c.sub && c.at > asked)) return null;
  return 'compact';
}

/** This PC's loops due a run with a long conversation: each is asked to restart, compacted or in a new session. */
export async function freshenLoops(ctx: Ctx, machine: string): Promise<void> {
  const now = ctx.now();
  const at = now.toISOString();
  const due = (await ctx.store.listLoops(MAX_LOOPS)).filter((l) => l.machine === machine && freshenWith(l, now.getTime()));
  if (!due.length || (await machineHold(ctx, machine))) return;
  for (const { id } of due) {
    // A fresh copy: its run may have started meanwhile.
    const loop = await ctx.store.getLoop(id);
    const what = loop && freshenWith(loop, now.getTime());
    if (!loop || !what) continue;
    const agent = await ctx.store.getAgent(loop.agentId);
    if (!agent || !isRunning(effectiveState(agent, now.getTime()))) continue;
    const resume = await resumeFor(ctx, loop, 'manager', at, true, false, what === 'fresh');
    const asked = { ...resume, ...(what === 'compact' ? { compact: true } : {}) };
    await ctx.store.putLoop({ ...withResume(loop, asked), ...(what === 'compact' ? { compactAskedAt: at } : {}), updatedAt: at });
  }
}

/** A loop's agent can ask for a fresh session this often. */
const ASK_FRESH_MS = 60 * 60_000;

/**
 * POST /api/v1/loops/ask-restart {"agentId","loop"}, with a machine key: the loop's own session asks
 * for a new one to take the loop over once this run is done (agentctl loop restart).
 */
export const askLoopRestart: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const raw = readJson(req, 4096) as { agentId?: unknown; loop?: unknown };
  if (typeof raw?.agentId !== 'string' || typeof raw.loop !== 'string' || !/^[0-9a-f]{32}$/.test(raw.loop)) throw new HttpError(400, 'agentId and loop are required');
  const loop = await ctx.store.getLoop(raw.loop);
  if (!loop) throw new HttpError(404, 'No such loop');
  if (loop.agentId !== raw.agentId || loop.keyName !== key.name) throw new HttpError(403, 'Only the session that runs a loop can ask for a fresh one');
  if (loop.kind !== 'claude-code') throw new HttpError(409, 'Only loops run by Claude Code sessions can be restarted');
  if (loop.resume?.status === null) throw new HttpError(409, 'A restart is on its way already: end this run');
  const now = ctx.now();
  if (loop.freshAskedAt && now.getTime() - Date.parse(loop.freshAskedAt) < ASK_FRESH_MS) throw new HttpError(409, 'It asked for one within the hour: carry on in this session');
  const at = now.toISOString();
  const saved: Loop = { ...withResume(loop, await resumeFor(ctx, loop, 'its agent', at, true, false, true)), freshAskedAt: at, updatedAt: at };
  if (saved.resume?.status === 'failed') throw new HttpError(409, saved.resume.reason ?? "It can't restart now");
  await ctx.store.putLoop(saved);
  const body: WriteResponse<{ id: string }> = { ok: true, test: false, stored: { id: loop.id }, warnings: [] };
  return ok(body);
};


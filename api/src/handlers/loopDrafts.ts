// New loops made on the Loops tab (shared/src/loopDraft.ts). The owner's draft waits here; a PC
// asked to start it gets the order with its heartbeat and opens a session in the project's folder;
// the loop's first run takes the draft's instructions.

import { randomUUID } from 'node:crypto';
import {
  LIMITS,
  LOOP_DRAFT_CADENCES,
  LOOP_DRAFT_NAME,
  PENDING_LOOP_DAYS,
  checkLoopRunSettings,
  loopSummary,
  newLoopPrompt,
  type LoopCopySource,
  type LoopDraft,
  type LoopDraftResponse,
  type LoopDraftsResponse,
  type LoopStartOrder,
  type MachineRecord,
} from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
import { loopId } from './loops';
import { subscriptionFor } from './subscriptions';

/** Drafts kept, newest first. */
const DRAFTS_KEPT = 40;
/** An order the PC hasn't acted on goes again after this. */
const RESEND_MS = 3 * 60_000;
/** Past this with no word from the PC, starting it has failed. */
const START_WAIT_MS = 10 * 60_000;
/** A PC heard from this recently is on. */
const ONLINE_MS = 3 * 60_000;
/** Projects with an agent seen this recently are offered. */
const PROJECTS_SINCE_MS = 30 * 86_400_000;

/** Starts that waited too long are failed. */
function settle(drafts: LoopDraft[], now: Date): { drafts: LoopDraft[]; changed: boolean } {
  let changed = false;
  const out = drafts.map((d) => {
    if (d.start?.status !== 'asked' || now.getTime() - Date.parse(d.start.askedAt) < START_WAIT_MS) return d;
    changed = true;
    const reason = d.start.sentAt
      ? `${d.start.machine} was handed it but never said it opened a session: is agentctl there up to date, with messages on?`
      : `${d.start.machine} didn't pick it up within 10 minutes: is it on, with a session open so its heartbeat runs?`;
    return { ...d, start: { ...d.start, status: 'failed' as const, reason, at: now.toISOString() } };
  });
  return { drafts: out, changed };
}

/** For the Loops tab: new loops that haven't had their first run, newest first, starts that waited too long shown as failed. */
export async function pendingLoopDrafts(ctx: Ctx): Promise<LoopDraft[]> {
  const now = ctx.now();
  const since = now.getTime() - PENDING_LOOP_DAYS * 86_400_000;
  return settle(await ctx.store.getLoopDrafts(), now).drafts.filter((d) => !d.usedAt && Date.parse(d.createdAt) >= since);
}

/** POST /api/v1/loops/new-discard, as the owner: drops a new loop that never had its first run. */
export const discardLoopDraft: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const drafts = await ctx.store.getLoopDrafts();
  const draft = drafts.find((d) => d.id === id);
  if (!draft) throw new HttpError(404, 'No such new loop: it may have been discarded already');
  if (draft.usedAt) throw new HttpError(409, `${draft.name} has had its first run: it's a loop now, so delete it from its card`);
  await ctx.store.putLoopDrafts(drafts.filter((d) => d.id !== id));
  return ok({ ok: true });
};

/** GET /api/v1/loops/new, as the owner. */
export const listLoopDrafts: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const now = ctx.now();
  const settled = settle(await ctx.store.getLoopDrafts(), now);
  if (settled.changed) await ctx.store.putLoopDrafts(settled.drafts);
  const machines = new Map((await ctx.store.listMachines()).map((m) => [m.machine, m]));
  const byProject = new Map<string, Set<string>>();
  const since = new Date(now.getTime() - PROJECTS_SINCE_MS).toISOString();
  for (const a of await ctx.store.listAgentsSeenSince(since)) {
    if (a.kind !== 'claude-code' || a.parentId || !a.project) continue;
    const set = byProject.get(a.project) ?? new Set<string>();
    set.add(a.machine);
    byProject.set(a.project, set);
  }
  const projects = [...byProject]
    .map(([project, set]) => ({
      project,
      machines: [...set].sort().map((machine) => {
        const why = cantStart(machine, machines.get(machine), now);
        return { machine, canStart: why === null, why };
      }),
    }))
    .sort((a, b) => a.project.localeCompare(b.project));
  const loops: LoopCopySource[] = (await ctx.store.listLoops(500))
    .filter((l) => l.project && l.instructions?.trim())
    .map((l) => ({
      id: l.id,
      name: l.name,
      title: l.title ?? null,
      project: l.project!,
      lead: l.lead === true,
      cadenceSeconds: l.cadenceSeconds,
      runSettings: l.runSettings ?? null,
      summary: loopSummary(l)?.slice(0, 300) ?? null,
      instructions: l.instructions!.trim(),
    }))
    .sort((a, b) => a.project.localeCompare(b.project) || (a.title ?? a.name).localeCompare(b.title ?? b.name));
  const body: LoopDraftsResponse = { drafts: settled.drafts.slice(0, 20), projects, loops };
  return ok(body);
};

/** Why this PC can't open a session (or a sign-in) the owner asks for now, or null when it can. */
export function cantStart(machine: string, m: MachineRecord | undefined, now: Date): string | null {
  if (!m) return `${machine} hasn't sent a heartbeat yet`;
  if (m.agentctl.messages === undefined) return `${machine} runs an older agentctl: update it (Instructions tab, Update all PCs)`;
  if (!m.agentctl.messages) return `Messages are off on ${machine}: run agentctl install --allow-messages there; it shows here within a minute, while a session is open there`;
  if (now.getTime() - Date.parse(m.beatAt) > ONLINE_MS) return `${machine} hasn't been heard from since ${m.beatAt.slice(0, 16).replace('T', ' ')} UTC: it needs a session open for its heartbeat to run`;
  return null;
}

/** POST /api/v1/loops/new, as the owner: saves the new loop, and asks a PC to start it when one is named. */
export const saveLoopDraft: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 64 * 1024) ?? {}) as Record<string, unknown>;
  return ok(await storeDraft(ctx, raw, owner.login, null));
};

/**
 * POST /api/v1/loops/new-asked, with a machine key: a new loop the person asked an agent to make,
 * in their own words (`asked`), started at once on one of their PCs that takes messages. It shows
 * on the Loops tab as made by that agent, and its instructions as the agent's.
 */
export const askLoopDraft: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = (readJson(req, 64 * 1024) ?? {}) as Record<string, unknown>;
  const agentId = typeof raw.agentId === 'string' ? raw.agentId.trim() : '';
  if (!agentId) throw new HttpError(400, 'agentId is required: the session making the loop');
  if (raw.asked !== true) throw new HttpError(400, 'Only the person makes a new loop: on the Loops tab, or by asking an agent for it in their own words (then send asked: true)');
  if (!(await ctx.store.getAgent(agentId))) throw new HttpError(404, `No agent with id ${agentId}: report it first`);
  const machine = typeof raw.machine === 'string' ? raw.machine.trim() : '';
  if (!machine) throw new HttpError(400, 'Name the PC that starts it (machine): an agent only makes a loop that starts now');
  const known = (await ctx.store.listMachines()).find((m) => m.machine.toLowerCase() === machine.toLowerCase());
  const why = cantStart(machine, known, ctx.now());
  if (why) throw new HttpError(409, why);
  return ok(await storeDraft(ctx, { ...raw, machine: known!.machine }, `agent ${agentId}`, agentId));
};

async function storeDraft(ctx: Ctx, raw: Record<string, unknown>, by: string, byAgent: string | null): Promise<LoopDraftResponse> {
  const name = typeof raw.name === 'string' ? raw.name.trim().replace(/\s+/g, ' ') : '';
  if (!LOOP_DRAFT_NAME.test(name)) throw new HttpError(400, "The name needs 1 to 80 letters, numbers, spaces or ( ) . _ , : ' -");
  const project = typeof raw.project === 'string' ? raw.project.trim() : '';
  if (!project || project.length > LIMITS.nameLength) throw new HttpError(400, 'Pick a project');
  const instructions = typeof raw.instructions === 'string' ? raw.instructions.trim() : '';
  if (!instructions) throw new HttpError(400, 'Write the instructions');
  if (instructions.length > LIMITS.loopInstructionsLength) throw new HttpError(400, `The instructions are longer than ${LIMITS.loopInstructionsLength} characters`);
  const cadenceSeconds = raw.cadenceSeconds;
  if (typeof cadenceSeconds !== 'number' || !(LOOP_DRAFT_CADENCES as readonly number[]).includes(cadenceSeconds)) throw new HttpError(400, 'Pick how often it runs');
  const goal = typeof raw.goal === 'string' && raw.goal.trim() ? raw.goal.trim().slice(0, 300) : null;
  const machine = typeof raw.machine === 'string' && raw.machine.trim() ? raw.machine.trim() : null;
  const lead = raw.lead === true;
  const settings = checkLoopRunSettings(raw.runSettings);
  if (!settings.ok) throw new HttpError(400, settings.error);

  const id = loopId(project, '', name);
  if (await ctx.store.getLoop(id)) throw new HttpError(409, `There's already a loop named ${name} in ${project}: pick another name`);

  const at = ctx.now().toISOString();
  const draft: LoopDraft = {
    id: randomUUID().slice(0, 12),
    name,
    project,
    goal,
    instructions,
    cadenceSeconds,
    runSettings: settings.value,
    ...(lead ? { lead: true } : {}),
    ...(byAgent ? { byAgent } : {}),
    by,
    createdAt: at,
    start: machine ? { machine, askedAt: at, sentAt: null, status: 'asked', reason: null, at: null } : null,
    usedAt: null,
    loopId: null,
  };
  // A draft for the same loop that never ran is replaced.
  const others = (await ctx.store.getLoopDrafts()).filter((d) => d.usedAt || d.project !== project || d.name.toLowerCase() !== name.toLowerCase());
  await ctx.store.putLoopDrafts([draft, ...others].slice(0, DRAFTS_KEPT));
  return { draft, prompt: newLoopPrompt(name, cadenceSeconds) };
}

/** For a heartbeat: the new loops this PC was asked to start (each sent again after a few minutes until it answers). */
export async function loopStartOrdersFor(ctx: Ctx, machine: string, test: boolean): Promise<LoopStartOrder[]> {
  const now = ctx.now();
  let { drafts, changed } = settle(await ctx.store.getLoopDrafts(), now);
  const due = (d: LoopDraft) => d.start?.machine === machine && d.start.status === 'asked' && (!d.start.sentAt || now.getTime() - Date.parse(d.start.sentAt) >= RESEND_MS);
  // On the best plan set up on this PC, like a resumed loop: not always main, which may be full.
  // With every one at its cap, starting it fails, with why, rather than run it past a cap.
  const picked = drafts.some(due) ? await subscriptionFor(ctx, machine) : null;
  if (picked && 'error' in picked) {
    if (!test) {
      const at = now.toISOString();
      await ctx.store.putLoopDrafts(drafts.map((d) => (due(d) ? { ...d, start: { ...d.start!, status: 'failed' as const, reason: picked.error, at } } : d)));
    }
    return [];
  }
  const subscription = picked?.id ?? null;
  const orders: LoopStartOrder[] = drafts.filter(due).map((d) => ({ draft: d.id, project: d.project, name: d.name, cadenceSeconds: d.cadenceSeconds, runSettings: d.runSettings ?? null, ...(subscription ? { subscription } : {}) }));
  if (orders.length && !test) {
    drafts = drafts.map((d) => (due(d) ? { ...d, start: { ...d.start!, sentAt: now.toISOString(), ...(subscription ? { subscription } : {}) } } : d));
    changed = true;
  }
  if (changed && !test) await ctx.store.putLoopDrafts(drafts);
  return test ? [] : orders;
}

/** POST /api/v1/loops/new-ack, with a machine key: how starting the session went. */
export const loopStartAck: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Record<string, unknown>;
  const draftId = typeof raw.draft === 'string' ? raw.draft : '';
  const machine = typeof raw.machine === 'string' ? raw.machine : '';
  const status: 'opened' | 'failed' | null = raw.status === 'opened' || raw.status === 'failed' ? raw.status : null;
  if (!draftId || !machine || !status) throw new HttpError(400, 'draft, machine and status (opened or failed) are required');
  const reason = typeof raw.reason === 'string' ? raw.reason.slice(0, 300) : null;
  const drafts = await ctx.store.getLoopDrafts();
  const draft = drafts.find((d) => d.id === draftId);
  if (!draft?.start || draft.start.machine !== machine) throw new HttpError(404, 'No such loop to start on this PC');
  const at = ctx.now().toISOString();
  // A run that already came in says more than the ack.
  const next: LoopDraft = { ...draft, start: { ...draft.start, status, reason, at } };
  await ctx.store.putLoopDrafts(drafts.map((d) => (d.id === draftId ? next : d)));
  return ok({ ok: true });
};

/** For a loop's first run: the draft made for it on the Loops tab, marked as used. */
export async function takeLoopDraft(ctx: Ctx, project: string | null, name: string, loop: string, at: string): Promise<LoopDraft | null> {
  if (!project) return null;
  const drafts = await ctx.store.getLoopDrafts();
  const draft = drafts.find((d) => !d.usedAt && d.project === project && d.name.toLowerCase() === name.trim().toLowerCase());
  if (!draft) return null;
  const used: LoopDraft = {
    ...draft,
    usedAt: at,
    loopId: loop,
    // The loop running is the proof the session opened.
    ...(draft.start && draft.start.status !== 'opened' ? { start: { ...draft.start, status: 'opened' as const, reason: null, at } } : {}),
  };
  await ctx.store.putLoopDrafts(drafts.map((d) => (d.id === draft.id ? used : d)));
  return used;
}

// Updating agentctl on every PC from the site. The API is built with the hash of the agentctl.js
// deployed next to it (api/build.mjs). Heartbeats say which agentctl each PC runs; when the owner
// presses "Auto-update all PCs", a heartbeat from a PC running anything else is answered with the
// update, and agentctl downloads it, checks the hash and installs it (reporter/src/selfupdate.ts).

import type {
  AgentctlStatusResponse,
  ApprovalsAckInput,
  ApprovalsAsk,
  ApprovalsAskResponse,
  MachineRecord,
  AgentctlUpdateInput,
  AgentctlUpdateRequest,
  AgentctlUpdateResponse,
  HeartbeatInput,
  HeartbeatResponse,
} from '@agent-manager-delux/shared';
import { updateRetryDue } from '@agent-manager-delux/shared';
import { requireKey, requireOwner, requireOwnerWrite } from '../auth';
import { cantStart } from './loopDrafts';
import { HttpError, ok, publicOrigin, readJson, type Ctx, type Handler, type Req } from '../http';

declare const __AGENTCTL_SHA256__: string | undefined;

/** SHA-256 of the deployed agentctl.js. AGENTCTL_SHA256 overrides it (tests, local runs). */
export function latestAgentctl(ctx: Ctx): string | null {
  const baked = typeof __AGENTCTL_SHA256__ === 'string' ? __AGENTCTL_SHA256__ : '';
  return ctx.env.AGENTCTL_SHA256 || baked || null;
}

/** GET /api/v1/agentctl: the deployed agentctl, the latest request, and every PC heard from. */
export const agentctlStatus: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const latest = latestAgentctl(ctx);
  const machines = (await ctx.store.listMachines())
    .map((m) => ({ ...m, upToDate: latest !== null && m.agentctl.sha256 === latest }))
    .sort((a, b) => b.beatAt.localeCompare(a.beatAt));
  const body: AgentctlStatusResponse = {
    now: ctx.now().toISOString(),
    latest,
    request: await ctx.store.getUpdateRequest(),
    machines,
    machineNames: await ctx.store.getMachineNames(),
  };
  return ok(body);
};

/**
 * POST /api/v1/agentctl/update: every PC with self-updates on moves to the deployed agentctl.
 * With `auto`, turns auto-update on (updating now too) or off; without it, auto-update stays as it was.
 */
export const requestAgentctlUpdate: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const latest = latestAgentctl(ctx);
  if (!latest) throw new HttpError(409, 'This build of Agent Manager Delux has no agentctl to offer: deploy it with scripts/deploy.ps1');
  const raw = (req.body.trim() ? readJson(req, 1024) : null) as AgentctlUpdateInput | null;
  if (raw?.auto !== undefined && typeof raw.auto !== 'boolean') throw new HttpError(400, 'auto must be true or false');
  const before = await ctx.store.getUpdateRequest();
  const auto = raw?.auto ?? before?.auto ?? false;
  // Turning auto-update off asks nothing new of the PCs.
  const request: AgentctlUpdateRequest =
    raw?.auto === false && before ? { ...before, auto: false } : { requestedAt: ctx.now().toISOString(), sha256: latest, by: owner.login, ...(auto ? { auto: true } : {}) };
  await ctx.store.putUpdateRequest(request);
  const body: AgentctlUpdateResponse = { ok: true, request };
  return ok(body);
};

/**
 * Called by the heartbeat: records the PC's agentctl, and says whether it should update. It
 * should when the owner asked for the agentctl deployed now, the PC runs a different one, and it
 * hasn't already tried this request.
 */
export async function agentctlForHeartbeat(req: Req, ctx: Ctx, input: HeartbeatInput): Promise<HeartbeatResponse['update']> {
  const state = input.agentctl;
  if (!state || input.test) return undefined;
  const at = ctx.now().toISOString();
  const before = (await ctx.store.listMachines()).find((m) => m.machine === input.machine && m.kind === input.kind);
  // Kept while it runs the same agentctl, so the site can say since when.
  const agentctlSince = before && before.agentctl.sha256 === state.sha256 ? before.agentctlSince : at;
  const signInAt = before?.signIn && input.signIn && before.signIn !== input.signIn ? at : before?.signInAt;
  // An ask to turn approvals on is kept, and is done once the PC says they're on.
  const ask = before?.approvalsAsk;
  const approvalsAsk = ask && state.approvals && (ask.status === 'asked' || ask.status === 'opened') ? { ...ask, status: 'on' as const, at } : ask;
  await ctx.store.putMachine({
    machine: input.machine,
    kind: input.kind,
    beatAt: at,
    agentctl: state,
    ...(agentctlSince ? { agentctlSince } : {}),
    ...(input.system ? { system: input.system } : {}),
    ...(input.tokens ? { tokens: input.tokens } : {}),
    ...(input.signIn ? { signIn: input.signIn } : {}),
    ...(signInAt ? { signInAt } : {}),
    ...(approvalsAsk ? { approvalsAsk } : {}),
    // An older agentctl doesn't say: what an earlier beat said is kept.
    ...(input.claudeCode ?? before?.claudeCode ? { claudeCode: input.claudeCode ?? before?.claudeCode } : {}),
    ...(input.jev ? { jev: true } : {}),
  });

  const latest = latestAgentctl(ctx);
  const request = await ctx.store.getUpdateRequest();
  // With auto-update on, the press stands for whatever agentctl is deployed now.
  if (!latest || !request || (request.sha256 !== latest && !request.auto)) return undefined;
  if (!state.autoUpdate || state.sha256 === latest) return undefined;
  // A PC tries each request once, and again a while after a failed try (a busy PC, a dropped download).
  if (state.update?.requestedAt === request.requestedAt && state.update.sha256 === latest && !updateRetryDue(state.update, ctx.now())) return undefined;
  return { requestedAt: request.requestedAt, sha256: latest, url: `${publicOrigin(req, ctx.env)}/agentctl.js` };
}

// ---- Turning approvals on from the site ----

/** An ask the PC hasn't picked up in this long isn't handed to it any more. */
const APPROVALS_ASK_MS = 60 * 60_000;

function claudeMachine(machines: MachineRecord[], machine: string): MachineRecord | undefined {
  const cc = machines.filter((m) => m.kind === 'claude-code');
  return cc.find((m) => m.machine === machine) ?? cc.find((m) => m.machine.toLowerCase() === machine.toLowerCase());
}

/**
 * POST /api/v1/agentctl/approvals, as the owner: asks one PC to turn approvals on. Its heartbeat
 * opens a window there that asks whoever is at it; nothing changes until someone presses Y.
 */
export const askApprovals: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = (readJson(req, 1024) ?? {}) as Record<string, unknown>;
  const machine = typeof raw.machine === 'string' ? raw.machine.trim() : '';
  if (!machine) throw new HttpError(400, 'machine is required');
  const now = ctx.now();
  const m = claudeMachine(await ctx.store.listMachines(), machine);
  const why = cantStart(machine, m, now);
  if (why || !m) throw new HttpError(409, why ?? `${machine} hasn't sent a heartbeat yet`);
  if (m.agentctl.approvals) throw new HttpError(409, `Approvals are already on for ${m.machine}`);
  const at = now.toISOString();
  const ask: ApprovalsAsk = { askedAt: at, by: owner.login, status: 'asked', at };
  await ctx.store.putMachine({ ...m, approvalsAsk: ask });
  const body: ApprovalsAskResponse = { ok: true, ask };
  return ok(body);
};

/** The heartbeat's order to ask for approvals on this PC, if the owner asked and it's still waiting. */
export async function approvalsOrderFor(ctx: Ctx, input: Pick<HeartbeatInput, 'machine' | 'kind' | 'test'>): Promise<HeartbeatResponse['approvals']> {
  if (input.test || input.kind !== 'claude-code') return undefined;
  const ask = claudeMachine(await ctx.store.listMachines(), input.machine)?.approvalsAsk;
  if (!ask || ask.status !== 'asked' || ctx.now().getTime() - Date.parse(ask.askedAt) > APPROVALS_ASK_MS) return undefined;
  return { askedAt: ask.askedAt };
}

/** POST /api/v1/agentctl/approvals-ack, with a machine key: the window opened, or the answer there. */
export const approvalsAck: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const raw = (readJson(req, 4096) ?? {}) as Partial<ApprovalsAckInput>;
  const statuses = ['opened', 'on', 'declined', 'failed'] as const;
  const status = statuses.find((s) => s === raw.status);
  if (typeof raw.machine !== 'string' || typeof raw.askedAt !== 'string' || !status) throw new HttpError(400, 'machine, askedAt and status (opened, on, declined or failed) are required');
  const m = claudeMachine(await ctx.store.listMachines(), raw.machine);
  const ask = m?.approvalsAsk;
  if (!m || !ask || ask.askedAt !== raw.askedAt) throw new HttpError(404, 'No such ask on this PC');
  // The window's answer comes last: a late "opened" doesn't undo it.
  if (status === 'opened' && ask.status !== 'asked') return ok({ ok: true });
  const reason = status === 'failed' && typeof raw.reason === 'string' ? raw.reason.slice(0, 300) : undefined;
  const next: ApprovalsAsk = { askedAt: ask.askedAt, by: ask.by, status, at: ctx.now().toISOString(), ...(reason ? { reason } : {}) };
  await ctx.store.putMachine({ ...m, approvalsAsk: next });
  return ok({ ok: true });
};

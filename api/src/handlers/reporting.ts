// What the Reporting tab reads, as the signed-in owner: requests, finished work and token usage
// over a window, with the agents they belong to. The UI sorts and adds them up (web/src/lib/reporting.ts).

import {
  REPORTING_MAX_DAYS,
  addBreakdowns,
  type Agent,
  type ReportingAgent,
  type ReportingResponse,
  type ReportingResult,
  type ReportingTurn,
  type ReportingUsage,
  type TokenBreakdown,
  type TokenPartsResponse,
} from '@agent-manager-delux/shared';
import { requireOwner } from '../auth';
import { HttpError, ok, query, type Ctx, type Handler } from '../http';

const DEFAULT_DAYS = 30;
/** Enough of the prompt to sort the work by; the full one is on the agent's page. */
const PROMPT_CHARS = 300;

function reportingAgent(a: Agent): ReportingAgent {
  const model = a.details?.model;
  return {
    id: a.id,
    name: a.name,
    kind: a.kind,
    machine: a.machine,
    project: a.project,
    parentId: a.parentId,
    story: a.story ?? null,
    workType: a.workType ?? null,
    model: typeof model === 'string' ? model : null,
    lastSeen: a.lastSeen,
  };
}

/** Reports this close together with the very same tokens are one report sent twice. */
export const DUPLICATE_USAGE_MS = 2000;

/** The usage without reports sent twice (DUPLICATE_USAGE_MS), oldest first per agent. */
export function dedupeUsage<T extends Pick<ReportingUsage, 'agentId' | 'at' | 'usage'>>(list: readonly T[]): T[] {
  const sorted = [...list].sort((a, b) => a.agentId.localeCompare(b.agentId) || a.at.localeCompare(b.at));
  const out: T[] = [];
  let prev: { agentId: string; at: number; key: string } | null = null;
  for (const u of sorted) {
    const at = Date.parse(u.at);
    const key = u.usage.length ? JSON.stringify(u.usage) : '';
    if (key && prev && prev.agentId === u.agentId && prev.key === key && at - prev.at <= DUPLICATE_USAGE_MS) continue;
    out.push(u);
    prev = { agentId: u.agentId, at, key };
  }
  return out;
}

/** What a report's tokens were, with whose they are. */
export interface AgentBreakdown {
  agentId: string;
  at: string;
  breakdown: TokenBreakdown[];
}

export const reporting: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  return ok((await reportingData(ctx, daysOf(req), false)).body);
};

function daysOf(req: Parameters<Handler>[0]): number {
  const daysParam = query(req).get('days');
  const days = daysParam === null ? DEFAULT_DAYS : Number(daysParam);
  if (!Number.isInteger(days) || days < 1 || days > REPORTING_MAX_DAYS) {
    throw new HttpError(400, `days must be a whole number from 1 to ${REPORTING_MAX_DAYS}`);
  }
  return days;
}

/** The project a report's work counts for: the agent's, else its session's. */
export function projectLookup(agents: readonly ReportingAgent[]): (agentId: string) => string | null {
  const by = new Map(agents.map((a) => [a.id, a]));
  return (id) => by.get(id)?.project ?? by.get(by.get(id)?.parentId ?? '')?.project ?? null;
}

/**
 * GET /api/v1/reporting/tokens?days=&minutes=&project=&model=, as the owner: what the period's tokens
 * were (tools, cache rebuilds, starting up, ...), added up here since there are many.
 */
export const reportingTokens: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const params = query(req);
  const days = daysOf(req);
  const minutes = params.get('minutes') === null ? days * 1440 : Number(params.get('minutes'));
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > days * 1440) throw new HttpError(400, 'minutes must be a whole number, within the days');
  const { body, breakdowns } = await reportingData(ctx, days);
  const since = Date.parse(body.now) - minutes * 60_000;
  const project = params.get('project');
  const projectOf = projectLookup(body.agents);
  const kept = breakdowns.filter((b) => Date.parse(b.at) > since && (!project || projectOf(b.agentId) === project));
  // A point an hour, or a day past two weeks; a minute's on the shortest periods.
  const step = minutes <= 60 ? 60_000 : minutes <= 14 * 1440 ? 3_600_000 : 86_400_000;
  const res: TokenPartsResponse = { now: body.now, parts: addBreakdowns(kept, params.get('model'), step) };
  return ok(res);
};

/** The last `days` as the Reporting tab reads them, and (when asked for) what the reports' tokens were. */
export async function reportingData(ctx: Ctx, days: number, withBreakdowns = true): Promise<{ body: ReportingResponse; breakdowns: AgentBreakdown[] }> {

  const now = ctx.now();
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const [events, agents] = await Promise.all([ctx.store.listReportingEvents(since, { breakdowns: withBreakdowns }), ctx.store.listAgentsSeenSince(since)]);

  const turns: ReportingTurn[] = [];
  const usage: ReportingUsage[] = [];
  const results: ReportingResult[] = [];
  const breakdowns = new Map<string, AgentBreakdown>();
  for (const e of events) {
    if (e.type === 'turn' && e.turn) {
      turns.push({
        agentId: e.agentId,
        startedAt: e.turn.startedAt,
        endedAt: e.turn.endedAt,
        outcome: e.turn.outcome,
        prompt: e.turn.prompt ? e.turn.prompt.slice(0, PROMPT_CHARS) : null,
        story: e.story ?? null,
        workType: e.workType ?? null,
      });
    }
    if (e.type === 'result' && e.result) {
      results.push({
        agentId: e.agentId,
        at: e.at,
        title: e.result.title,
        commitUrl: e.result.commitUrl,
        story: e.story ?? null,
        workType: e.workType ?? null,
      });
    }
    if (e.usage?.length || e.managerUsage) {
      const effort = e.effort;
      if (e.breakdown?.length) breakdowns.set(`${e.agentId}\n${e.at}`, { agentId: e.agentId, at: e.at, breakdown: e.breakdown });
      usage.push({ agentId: e.agentId, at: e.at, ...(effort ? { effort } : {}), usage: e.usage ?? [], ...(e.managerUsage ? { manager: e.managerUsage } : {}), story: e.story ?? null, workType: e.workType ?? null, ...(e.loop ? { loop: e.loop } : {}) });
    }
  }

  // Two hooks of one session that fire together can read the same stretch of its transcript and
  // both report its tokens: the same tokens from the same session moments apart are one report.
  const deduped = dedupeUsage(usage);

  // Requests still running count up to now: add them from the agents, which hold the open turn.
  const known = new Set(agents.map((a) => a.id));
  for (const a of agents) {
    if (a.turn?.outcome === 'running' && a.turn.startedAt >= since) {
      turns.push({
        agentId: a.id,
        startedAt: a.turn.startedAt,
        endedAt: null,
        outcome: 'running',
        prompt: a.turn.prompt ? a.turn.prompt.slice(0, PROMPT_CHARS) : null,
        story: a.story ?? null,
        workType: a.workType ?? null,
      });
    }
  }

  // Parents of sub-agents carry the project and story; fetch any that fell outside the window.
  const missing = [...new Set(agents.map((a) => a.parentId).filter((id): id is string => !!id && !known.has(id)))];
  const parents = (await Promise.all(missing.map((id) => ctx.store.getAgent(id)))).filter((a): a is Agent => a !== null);

  const body: ReportingResponse = {
    now: now.toISOString(),
    days,
    agents: [...agents, ...parents].map(reportingAgent),
    turns,
    usage: deduped,
    results,
  };
  // Only the reports kept: one sent twice counts once here too.
  return { body, breakdowns: deduped.flatMap((u) => breakdowns.get(`${u.agentId}\n${u.at}`) ?? []) };
}

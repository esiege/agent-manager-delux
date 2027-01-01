// What agents call, with a machine key: report and heartbeat (R-01, R-02, R-04, R-05).

import { storeArtifacts } from './artifacts';
import { connectorInstallOrdersFor, connectorUseDocs, countCorrection, INTERRUPTED, requestStats, storeConnectorUses } from './connectors';
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_LOST_AFTER_SECONDS,
  isCorrection,
  LIMITS,
  maskSecrets,
  mergeUsage,
  taskKeyOf,
  taskKeysIn,
  validateHeartbeat,
  validateReport,
  type Agent,
  type AgentEvent,
  type AgentPermission,
  type AgentTurn,
  type ReportInput,
  type WorkResult,
  type HeartbeatResponse,
  type ReportResponse,
  type TestRun,
  type TestRunInput,
} from '@agent-manager-delux/shared';
import { notify, sweepLost } from '../alerts';
import { agentctlForHeartbeat, approvalsOrderFor } from './agentctl';
import { claudeCodeOrderFor } from './claudeReleases';
import { endOnReturn, sweepCalendar } from './calendar';
import { requireKey } from '../auth';
import { fail, ok, publicOrigin, readJson, type Ctx, type Handler } from '../http';
import { closeDeadRuns, countForLoop, reopenUnwoken, resumeOrdersFor, reviewOrdersFor, turnEffortTests } from './loops';
import { countAfterRun, loopRanAfter } from './loopAfter';
import { freshenLoops, noteContext } from './loopContext';
import { wakeIdleLoops } from './loopIdle';
import { renamedProjects } from './projectNames';
import { projectSettingsFor } from './projects';
import { loopStartOrdersFor } from './loopDrafts';
import { taskStartOrdersSafe } from './taskStart';
import { steamPackagesFor, steamRunsFor } from './steamUpload';
import { youtubeWorkFor } from './youtubeBatch';
import { noteLimitStop, pingOrdersFor, placeLoops, recordSubscriptionUsage, signInOrdersFor } from './subscriptions';
import { linkTaskToWork, recordTaskEngines, recordTaskSubAgent, startTaskForStory } from './tasks';
import { deliverProjectComments, taskReviewOrdersSafe } from './taskProjects';
import { lockReviewOrdersSafe } from './lockReviews';
import { testReviewOrdersSafe } from './testReviews';
import { tokenReviewOrdersSafe } from './tokenReviews';
import { taskEstimateOrdersSafe } from './taskPoints';
import { withHeldLocks } from './testRuns';

// A heartbeat doesn't rewrite an agent that reported this recently; it's already fresh.
const FRESH_MS = 20_000;

/** The agent's turn after this report, and the turn it ended if it ended one. */
export function nextTurn(
  current: AgentTurn | null,
  input: Pick<ReportInput, 'turn' | 'state' | 'activity' | 'engine'>,
  prompt: string | null | undefined,
  at: string,
): { turn: AgentTurn | null; ended: AgentTurn | null } {
  // A report says what the replies before it ran at, so a new prompt's is the last request's.
  const e = input.engine;
  if (current?.outcome === 'running' && e && !current.engines?.some((x) => x.model === e.model && x.effort === e.effort)) {
    current = { ...current, engines: [...(current.engines ?? []), e].slice(-6) };
  }
  const end = (outcome: AgentTurn['outcome'], reason: string | null): AgentTurn => ({ ...current!, outcome, reason, endedAt: at });
  const running = current?.outcome === 'running';
  if (input.turn === 'start') {
    const ended = running ? end('interrupted', 'A new prompt came before it finished') : null;
    return { turn: { prompt: prompt ?? null, startedAt: at, endedAt: null, outcome: 'running', reason: null }, ended };
  }
  if (!running) return { turn: current, ended: null };
  let ended: AgentTurn | null = null;
  if (input.turn === 'end') ended = end('finished', null);
  else if (input.state === 'failed') ended = end('failed', input.activity || 'Failed');
  else if (input.state === 'stopped') ended = end('interrupted', `${input.activity || 'Stopped'} mid-request`);
  // Idle without an end: the person pressed Esc, or the session restarted, before it finished.
  else if (input.state === 'idle') ended = end('interrupted', 'Stopped before it finished');
  return { turn: ended ?? current, ended };
}

/**
 * A report this much later than a prompt, saying the session isn't waiting, means the prompt is
 * over (answered on the PC). Reports from the same moment can arrive in either order.
 */
const PERMISSION_SETTLE_MS = 3000;

/** The prompts the agent is stopped on after this report. */
export function nextPermissions(
  current: AgentPermission[] | undefined,
  input: Pick<ReportInput, 'permission' | 'permissionOver' | 'state'>,
  newer: boolean,
  at: string,
): AgentPermission[] {
  const list = current ?? [];
  // Only that prompt: the session may be on its next one already.
  if (input.permissionOver) return list.filter((x) => x.id !== input.permissionOver);
  if (input.permission) {
    const p = input.permission;
    const asked: AgentPermission = {
      // What the owner already decided stays, if agentctl sends the same prompt again.
      ...list.find((x) => x.id === p.id),
      ...p,
      summary: maskSecrets(p.summary),
      ...(p.questions
        ? {
            questions: p.questions.map((q) => ({
              ...q,
              question: maskSecrets(q.question),
              options: q.options.map((o) => ({ ...o, label: maskSecrets(o.label), ...(o.description ? { description: maskSecrets(o.description) } : {}) })),
            })),
          }
        : {}),
    };
    return [...list.filter((x) => x.id !== p.id), asked].slice(-LIMITS.permissionsKept);
  }
  if (newer && input.state && input.state !== 'waiting') {
    const cutoff = Date.parse(at) - PERMISSION_SETTLE_MS;
    return list.filter((x) => Date.parse(x.at) > cutoff);
  }
  return list;
}

export const report: Handler = async (req, ctx) => {
  const key = await requireKey(req, ctx);
  const result = validateReport(readJson(req, LIMITS.reportBytes));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;

  const now = ctx.now().toISOString();
  const at = input.at ?? now;
  const existing = await ctx.store.getAgent(input.agentId);
  // Reports can arrive out of order (agents send them in the background). An older report
  // still goes in the timeline, but doesn't overwrite newer state or activity.
  const newer = !existing || at >= existing.lastReportAt;
  const pick = <T>(incoming: T | undefined, current: T): T => (newer && incoming !== undefined ? incoming : current);

  const permissions = nextPermissions(existing?.permissions, input, newer, at);
  // A prompt answered in the session says only that. It goes on if that's what it was waiting on; a later report knows better.
  if (input.permissionOver && existing && (existing.state !== 'waiting' || permissions.length)) {
    delete input.state;
    delete input.activity;
  }
  const state = pick(input.state, existing?.state ?? 'working');
  // Story, task and prompt can quote what the person typed: mask anything that looks like a secret.
  const masked = (v: string | null | undefined) => (typeof v === 'string' ? maskSecrets(v) : v);
  const story = masked(input.story);
  const task = masked(input.task);
  const prompt = masked(input.prompt);
  const { turn, ended } = newer ? nextTurn(existing?.turn ?? null, input, prompt, at) : { turn: existing?.turn ?? null, ended: null };
  const workResult: WorkResult | null = input.result
    ? {
        title: maskSecrets(input.result.title),
        summary: maskSecrets(input.result.summary),
        checks: (input.result.checks ?? []).map(maskSecrets),
        prompt: masked(input.result.prompt) ?? turn?.prompt ?? existing?.prompt ?? null,
        commit: input.result.commit ?? null,
        commitUrl: input.result.commitUrl ?? null,
        branch: input.result.branch ?? null,
        pushed: input.result.pushed ?? null,
        at,
      }
    : null;
  // The tasks this request names, for the models and efforts they keep. A prompt that cut the last
  // request off names nothing itself.
  if (newer && turn && !input.parentId && !existing?.parentId && input.turn !== 'start') {
    const storyKey = story && (input.storySet || story !== existing?.story) ? taskKeyOf(story) : null;
    const named = [...(storyKey ? [storyKey] : []), ...(workResult ? taskKeysIn(workResult.title) : [])];
    // `ended` is this same turn when the report ends it.
    if (named.length && (turn.outcome === 'running' || ended)) turn.taskKeys = [...new Set([...(turn.taskKeys ?? []), ...named])].slice(-20);
  }
  const loopRan = loopRanAfter(existing, input, at);
  const agent: Agent = {
    id: input.agentId,
    kind: input.kind,
    name: input.name ?? existing?.name ?? input.agentId,
    machine: input.machine,
    project: input.project !== undefined ? input.project : (existing?.project ?? null),
    parentId: input.parentId !== undefined ? input.parentId : (existing?.parentId ?? null),
    state,
    activity: pick(input.activity, existing?.activity ?? null),
    story: pick(story, existing?.story ?? null),
    // Named just now, or changed: a hook resending the same story doesn't move it.
    storyAt: story && (input.storySet || story !== existing?.story) ? at : (existing?.storyAt ?? null),
    task: pick(task, existing?.task ?? null),
    prompt: pick(prompt, existing?.prompt ?? null),
    promptAt: pick(prompt === undefined ? undefined : prompt ? at : null, existing?.promptAt ?? null),
    turn,
    // When it went idle: a request ended (a scheduled wake-up's too, which has no start), or it started up.
    idleAt: newer && input.state === 'idle' && (existing?.state !== 'idle' || input.turn === 'end') ? at : (existing?.idleAt ?? null),
    result: pick(workResult ?? undefined, existing?.result ?? null),
    workType: pick(input.workType, existing?.workType ?? null),
    // Which request a "connection lost" alert went out for (alerts.ts), so it isn't sent twice.
    lostAlertFor: existing?.lostAlertFor ?? null,
    hiddenAt: existing?.hiddenAt ?? null,
    ...(permissions.length || existing?.permissions ? { permissions } : {}),
    // Since when, kept while it goes on waiting: Claude Code says so again a few seconds in.
    waitingAt: state === 'waiting' ? (existing?.state === 'waiting' ? (existing.waitingAt ?? existing.lastReportAt) : at) : null,
    ...(loopRan ? { loopRan } : {}),
    ...((input.start ?? existing?.start) ? { start: input.start ?? existing!.start } : {}),
    link: pick(input.link, existing?.link ?? null),
    details: { ...existing?.details, ...input.details },
    ...(input.usage?.length || existing?.usageTotals ? { usageTotals: mergeUsage(existing?.usageTotals ?? [], input.usage ?? []) } : {}),
    lostAfterSeconds: input.lostAfterSeconds ?? existing?.lostAfterSeconds ?? DEFAULT_LOST_AFTER_SECONDS,
    instructionsVersion: input.instructionsVersion ?? existing?.instructionsVersion ?? null,
    firstSeen: existing?.firstSeen ?? now,
    lastSeen: now,
    lastReportAt: newer ? at : existing!.lastReportAt,
    endedAt: state === 'stopped' ? (existing?.endedAt ?? now) : null,
    keyName: key.name,
  };
  // The Connectors tab's numbers for a main session's request: a finished one's tokens, time and
  // work, or a count of one the person cut off. A finished one's docs are kept on the agent, so a
  // next prompt that pushes back on it counts there as a correction.
  const mainRequest = ended && !agent.parentId;
  const request = mainRequest && ended.outcome === 'finished' ? requestStats(input, ended.startedAt, at, Boolean(workResult?.commit)) : mainRequest && ended.outcome === 'interrupted' ? INTERRUPTED : null;
  const corrects = input.turn === 'start' && !ended && !agent.parentId && existing?.lastRequest && isCorrection(prompt) ? existing.lastRequest : null;
  if (request?.requests) agent.lastRequest = { ids: connectorUseDocs(agent.project, agent.machine, input.connectors ?? [], at, true).map((d) => d.id), at };
  else if (input.turn === 'start' || existing?.lastRequest) agent.lastRequest = input.turn === 'start' ? null : existing!.lastRequest;

  const event: AgentEvent = {
    id: randomUUID(),
    agentId: agent.id,
    type: workResult ? 'result' : input.link ? 'action' : input.state && input.state !== existing?.state ? 'state' : 'report',
    at,
    receivedAt: now,
    state: input.state ?? null,
    activity: input.activity ?? null,
    story: story ?? null,
    task: task ?? null,
    prompt: prompt ?? null,
    result: workResult,
    ...(input.workType !== undefined ? { workType: input.workType } : {}),
    ...(input.usage ? { usage: input.usage } : {}),
    ...(input.managerUsage ? { managerUsage: input.managerUsage } : {}),
    ...(input.breakdown ? { breakdown: input.breakdown } : {}),
    ...(input.loop ? { loop: input.loop } : {}),
    link: input.link ?? null,
    details: input.details && Object.keys(input.details).length ? input.details : null,
  };
  const events = [event];
  if (ended) events.push(turnEvent(agent, ended, at, now));

  let relatedNote: string | null = null;
  if (!input.test) {
    await ctx.store.putAgent(agent);
    await ctx.store.addEvents(events);
    // A story that starts with a task's key ("O-008: ...") puts that task In progress.
    // Named again (agentctl story), the same one marks its task worked now.
    if (agent.story && (agent.story !== existing?.story || input.storySet)) {
      relatedNote = await startTaskForStory(ctx, agent, at, publicOrigin(req, ctx.env), input.loop);
      // Comments on the project's tasks that no session could take yet go to this one.
      await deliverProjectComments(ctx, agent, at, publicOrigin(req, ctx.env));
    }
    // A sub-agent's report: it finished when it first says it stopped, as long after it started.
    const finished = Boolean(agent.parentId) && agent.state === 'stopped' && existing?.state !== 'stopped';
    const sub = agent.parentId ? { finished, seconds: finished ? Math.max(0, (Date.parse(at) - Date.parse(agent.firstSeen)) / 1000) : 0 } : null;
    const loop = input.loop
      ? await countForLoop(ctx, input.loop, agent, { usage: input.usage, manager: input.managerUsage, engine: input.engine, result: workResult, sub, ended: Boolean(ended) || input.turn === 'end', end: input.loopEnd, at, storyNamed: Boolean(input.storySet) })
      : null;
    // How big its conversation is, and what compacting did to it. Best effort.
    if (input.context || input.compactions || (agent.parentId && input.breakdown)) await noteContext(ctx, agent, input).catch((e) => console.error(`Noting a loop's context failed: ${(e as Error).message}`));
    if (agent.parentId && input.breakdown?.length) await recordTaskSubAgent(ctx, agent, input.breakdown).catch((e) => console.error(`Noting a task's sub-agent failed: ${(e as Error).message}`));
    // Its request died on its account's limit: its loop is resumed once there's room.
    if (newer && input.state === 'failed') await noteLimitStop(ctx, agent, at);
    // Outside a run: a loop's session between runs, or a sub-agent that outlived its run. Its tokens,
    // finished work and the sub-agent count for the loop's run. Best effort: the report counts
    // whatever happens to the loop's.
    const afterRun =
      !input.loop && (input.usage?.length || workResult || sub?.finished)
        ? await (async () => {
            const session = agent.parentId ? await ctx.store.getAgent(agent.parentId) : agent;
            return countAfterRun(ctx, session, { agentId: agent.id, usage: input.usage, manager: input.managerUsage, result: workResult, sub }, at);
          })().catch(() => null)
        : null;
    // Finished work committed under a task's key links that commit (and the loop) to the task.
    if (workResult?.commit) await linkTaskToWork(ctx, agent, workResult, (loop ?? afterRun)?.name ?? null, at);
    // After a new prompt cut it off, the story it ran under is the one from before.
    if (ended && !agent.parentId) await recordTaskEngines(ctx, agent.project, input.turn === 'start' ? (existing?.story ?? null) : agent.story, ended);
    // Test runs it made, for the Tests tab. Best effort: losing one never fails the report.
    if (input.tests?.length) await storeTestRuns(ctx, agent, input.tests, (loop ?? afterRun)?.name ?? null, now).catch(() => {});
    // Skills and MCP servers it used, for the Connectors tab. Best effort too.
    if (input.connectors?.length || request) await storeConnectorUses(ctx, agent, input.connectors ?? [], (loop ?? afterRun)?.name ?? null, at, request).catch(() => {});
    // Artifacts it published, for the Artifacts tab. Best effort too.
    if (input.artifacts?.length) await storeArtifacts(ctx, agent, input.artifacts, (loop ?? afterRun)?.name ?? null).catch(() => {});
    if (corrects) await countCorrection(ctx, corrects, at).catch(() => {});
    await notify(ctx, existing, agent, publicOrigin(req, ctx.env));
  }
  const body: ReportResponse = {
    ok: true,
    test: Boolean(input.test),
    stored: agent,
    warnings: result.warnings,
    agentUrl: `${publicOrigin(req, ctx.env)}/agents/detail?id=${encodeURIComponent(agent.id)}`,
    ...(relatedNote ? { relatedNote } : {}),
  };
  return ok(body);
};

/** A turn that ended, with the story and work type it ended on (for the Reporting tab). */
function turnEvent(agent: Agent, turn: AgentTurn, at: string, receivedAt: string): AgentEvent {
  const what = { finished: 'Finished the request', failed: 'Request failed', interrupted: 'Request cut off', running: 'Request started' }[turn.outcome];
  return {
    id: randomUUID(),
    agentId: agent.id,
    type: 'turn',
    at,
    receivedAt,
    state: null,
    activity: turn.reason ? `${what}: ${turn.reason}` : what,
    story: agent.story,
    workType: agent.workType ?? null,
    turn,
    link: null,
    details: null,
  };
}

/** A PC silent this long was off or asleep: it beats every minute. */
const AWAY_AFTER_MS = 5 * 60_000;

export const heartbeat: Handler = async (req, ctx) => {
  await requireKey(req, ctx);
  const result = validateHeartbeat(readJson(req, LIMITS.reportBytes));
  if (!result.ok) return fail(400, result.error);
  const input = result.value;

  const nowDate = ctx.now();
  const now = nowDate.toISOString();
  const alive = new Set(input.agentIds);
  const known = await ctx.store.listAgentsOn(input.machine, input.kind);
  const knownIds = new Set(known.map((a) => a.id));

  const writes: Agent[] = [];
  const events: AgentEvent[] = [];
  const stopped: string[] = [];
  for (const agent of known) {
    if (alive.has(agent.id)) {
      // Refresh agents that are still going. A stopped agent stays stopped.
      if (agent.state !== 'stopped' && nowDate.getTime() - Date.parse(agent.lastSeen) > FRESH_MS) {
        writes.push({ ...agent, lastSeen: now });
      }
    } else if (agent.state !== 'stopped') {
      stopped.push(agent.id);
      const activity = `No longer running on ${input.machine}`;
      const { turn, ended } = nextTurn(agent.turn ?? null, { state: 'stopped', activity: 'Closed' }, undefined, now);
      if (ended) events.push(turnEvent(agent, ended, now, now));
      // lastReportAt moves too, so a late report from before the stop can't revive it.
      writes.push({ ...agent, state: 'stopped', activity, turn, endedAt: now, lastSeen: now, lastReportAt: now });
      events.push({
        id: randomUUID(),
        agentId: agent.id,
        type: 'state',
        at: now,
        receivedAt: now,
        state: 'stopped',
        activity,
        link: null,
        details: null,
      });
    }
  }
  // Listed ids the manager has never seen: the agent should send a full report for each.
  const unknown = input.agentIds.filter((id) => !knownIds.has(id));

  if (!input.test) {
    const before = new Map(known.map((a) => [a.id, a]));
    for (const a of writes) await ctx.store.putAgent(a);
    if (events.length) await ctx.store.addEvents(events);
    for (const a of writes) if (a.state === 'stopped') await notify(ctx, before.get(a.id) ?? null, a, publicOrigin(req, ctx.env));
    await sweepLost(ctx, publicOrigin(req, ctx.env));
    // The runs of sessions that died. Best effort: a beat never fails over it.
    await closeDeadRuns(ctx, known.filter((a) => stopped.includes(a.id) && !a.parentId)).catch((e) => console.error(`Closing dead sessions' runs failed: ${(e as Error).message}`));
  }
  // Before this beat is noted: a PC back from silence ends its shutdown or upgrade.
  if (!input.test) await endOnReturn(ctx, input.machine);
  // Off or asleep until now: orders made or left waiting meanwhile get their full time from here.
  const lastBeat = (await ctx.store.listMachines()).find((m) => m.machine === input.machine && m.kind === input.kind)?.beatAt;
  const back = Boolean(lastBeat && nowDate.getTime() - Date.parse(lastBeat) > AWAY_AFTER_MS);
  const update = await agentctlForHeartbeat(req, ctx, input);
  if (!input.test) await sweepCalendar(ctx, publicOrigin(req, ctx.env));
  let loopsWaiting = false;
  if (!input.test) {
    await recordSubscriptionUsage(ctx, input.machine, input.subscriptions);
    loopsWaiting = await placeLoops(ctx, input.machine);
    // Best effort: a beat never fails over it.
    await turnEffortTests(ctx, input.machine).catch(() => {});
    // Loops resumed after a pause whose session never got the word. Best effort too.
    await reopenUnwoken(ctx, input.machine).catch((e) => console.error(`Reopening resumed loops failed: ${(e as Error).message}`));
    // Loops that slowed down or stopped with nothing to do, and have work now.
    await wakeIdleLoops(ctx, input.machine).catch((e) => console.error(`Waking idle loops failed: ${(e as Error).message}`));
    // Loops whose next run is due, with a conversation to compact or start over first.
    await freshenLoops(ctx, input.machine).catch((e) => console.error(`Compacting loops failed: ${(e as Error).message}`));
  }
  const test = Boolean(input.test);
  // The PC waits for this answer, so what doesn't touch the same documents is read at once. The
  // first group writes loops and projects' task documents: one after the other.
  const [[resume, reviews, taskReviews, lockReviews, testReviews, tokenReviews, taskEstimates], newLoops, taskStarts, [signIns, pings], approvals, projectSettings, connectorInstalls, claudeCodeUpdate, youtube, steamRuns, steamPackages] = await Promise.all([
    (async () =>
      [
        await resumeOrdersFor(ctx, input.machine, test, back),
        await reviewOrdersFor(ctx, input.machine, test),
        await taskReviewOrdersSafe(ctx, input.machine, test),
        await lockReviewOrdersSafe(ctx, input.machine, test),
        await testReviewOrdersSafe(ctx, input.machine, test),
        await tokenReviewOrdersSafe(ctx, input.machine, test),
        // Projects this PC has sessions of guess their tasks' points here.
        await taskEstimateOrdersSafe(ctx, input.machine, known.map((a) => a.project), test),
      ] as const)(),
    loopStartOrdersFor(ctx, input.machine, test),
    taskStartOrdersSafe(ctx, input.machine, test),
    (async () => [await signInOrdersFor(ctx, input.machine, test), await pingOrdersFor(ctx, input.machine, test, loopsWaiting)] as const)(),
    approvalsOrderFor(ctx, input),
    projectSettingsFor(ctx, input.machine, input.agentIds, input.projectSettings, test),
    connectorInstallOrdersFor(ctx, input.machine, test),
    claudeCodeOrderFor(ctx, input).catch(() => undefined),
    test ? false : youtubeWorkFor(ctx, input.machine),
    test ? [] : steamRunsFor(ctx, input.machine),
    test ? [] : steamPackagesFor(ctx, input.machine),
  ]);
  const body: HeartbeatResponse = {
    ok: true,
    test: Boolean(input.test),
    stored: { alive: input.agentIds.length - unknown.length, stopped, unknown },
    warnings: result.warnings,
    ...(update ? { update } : {}),
    ...(resume.length ? { resume } : {}),
    ...(loopsWaiting ? { loopsWaiting } : {}),
    ...(reviews.length ? { reviews } : {}),
    ...(taskReviews.length ? { taskReviews } : {}),
    ...(lockReviews.length ? { lockReviews } : {}),
    ...(testReviews.length ? { testReviews } : {}),
    ...(tokenReviews.length ? { tokenReviews } : {}),
    ...(taskEstimates.length ? { taskEstimates } : {}),
    ...(projectSettings.length ? { projectSettings } : {}),
    ...(newLoops.length ? { newLoops } : {}),
    ...(taskStarts.length ? { taskStarts } : {}),
    ...(signIns.length ? { signIns } : {}),
    ...(pings.length ? { pings } : {}),
    ...(approvals ? { approvals } : {}),
    ...(youtube ? { youtube: true as const } : {}),
    ...(steamRuns.length ? { steamRuns } : {}),
    ...(steamPackages.length ? { steamPackages } : {}),
    ...(connectorInstalls.length ? { connectorInstalls } : {}),
    ...(claudeCodeUpdate ? { claudeCodeUpdate } : {}),
    projectNames: await renamedProjects(ctx),
  };
  return ok(body);
};

/** Keeps a report's test runs, each under its tool call's id, so one read twice is stored once. */
async function storeTestRuns(ctx: Ctx, agent: Agent, runs: TestRunInput[], loop: string | null, receivedAt: string): Promise<void> {
  const session = agent.parentId ? await ctx.store.getAgent(agent.parentId).catch(() => null) : agent;
  const details = (session ?? agent).details ?? {};
  const branch = typeof details.branch === 'string' ? details.branch : null;
  const stored: TestRun[] = runs.map((run) => ({
    ...run,
    command: maskSecrets(run.command),
    excerpt: run.excerpt === null ? null : maskSecrets(run.excerpt),
    agentId: agent.id,
    agentName: agent.name,
    sessionId: session?.id ?? agent.id,
    machine: agent.machine,
    project: agent.project ?? session?.project ?? null,
    branch,
    story: agent.story ?? session?.story ?? null,
    loop,
    receivedAt,
  }));
  await ctx.store.putTestRuns(await withHeldLocks(ctx, stored));
}

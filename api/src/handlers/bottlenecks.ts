// The Bottlenecks tab (shared/src/bottlenecks.ts): reports run on demand. analyze() is pure: it
// takes what the store holds and sizes each place time goes, in hours over the window.

import { randomUUID } from 'node:crypto';
import {
  BOTTLENECK_REPORTS_KEPT,
  BOTTLENECK_WINDOWS,
  isBlocker,
  type Agent,
  type BottleneckFinding,
  type BottleneckReport,
  type BottleneckReportsResponse,
  type Feedback,
  type LockJob,
  type Loop,
  type TaskSummary,
  type TestRun,
} from '@agent-manager-delux/shared';
import { requireOwner, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Handler } from '../http';
import { chatCloud, cloudKey } from './chat';

const HOUR = 3_600_000;
/** Statuses that mean waiting, not a step of the work: counted as locks or left out. */
const WAITING_STATUSES = new Set(['locked', 'idle', 'waiting', 'paused']);
/** A task in progress this long without work is stuck. */
const STALE_TASK_HOURS = 72;

export interface Facts {
  loops: Loop[];
  feedback: Feedback[];
  lockJobs: LockJob[];
  tasks: TaskSummary[];
  testRuns: TestRun[];
  agents: Agent[];
}

const round = (h: number) => Math.round(h * 10) / 10;
const hours = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${round(h)} h`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The findings for a window of `days` ending `now`, largest first. */
export function analyze(facts: Facts, now: Date, days: number, project: string | null): BottleneckFinding[] {
  const end = now.getTime();
  const start = end - days * 86_400_000;
  const windowHours = days * 24;
  const mine = (p: string | null | undefined) => project === null || (p ?? null) === project;
  const clip = (fromIso: string, toMs = end) => Math.max(0, (Math.min(toMs, end) - Math.max(Date.parse(fromIso), start)) / HOUR);
  const findings: BottleneckFinding[] = [];
  const add = (f: Omit<BottleneckFinding, 'id'>) => {
    if (f.hours >= 0.05) findings.push({ ...f, id: `${f.kind}:${findings.length}`, hours: round(f.hours) });
  };

  // ---- Waiting on you: questions that held work until answered ----
  // Agents ask and go on with their default, so most questions stop nothing. Only a question that
  // holds a task (asked with --task: the task is Blocked) or a session's prompt keeps work waiting.
  {
    let waited = 0;
    let open = 0;
    let answered = 0;
    let unblocking = 0;
    let oldest: Feedback | null = null;
    const byProject = new Map<string, number>();
    for (const f of facts.feedback) {
      if (!mine(f.project) || (f.questions.length === 0 && !f.body)) continue;
      const answer = f.history.find((s) => s.status !== 'open' && s.status !== 'viewed');
      const waitEnd = answer ? Date.parse(answer.at) : f.status === 'open' || f.status === 'viewed' ? end : Date.parse(f.updatedAt);
      if (waitEnd < start) continue;
      const h = clip(f.createdAt, waitEnd);
      if (h <= 0) continue;
      if (!isBlocker(f)) {
        unblocking++;
        continue;
      }
      waited += h;
      if (answer) answered++;
      else if (f.status === 'open' || f.status === 'viewed') {
        open++;
        if (!oldest || f.createdAt < oldest.createdAt) oldest = f;
      }
      byProject.set(f.project ?? 'no project', (byProject.get(f.project ?? 'no project') ?? 0) + h);
    }
    if (waited > 0) {
      const top = [...byProject.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
      add({
        kind: 'you',
        title: `Work waited ${hours(waited)} for your answer`,
        details: [
          `${plural(answered, 'question')} that held a task or a session answered in the window, ${open} still open.`,
          ...(unblocking > 0 ? [`Not counted: ${plural(unblocking, 'other question')}, asked while the agent went on with its default.`] : []),
          ...(oldest ? [`Oldest open: "${oldest.title}" (${oldest.agentName}), waiting ${hours((end - Date.parse(oldest.createdAt)) / HOUR)}.`] : []),
          ...(top.length > 1 ? [`By project: ${top.map(([p, h]) => `${p} ${hours(h)}`).join(', ')}.`] : []),
        ],
        hours: waited,
        project,
        link: '/feedback',
      });
    }
  }

  // ---- Locks: jobs queued behind another loop's ----
  const lockWaits = new Map<string, { hours: number; jobs: number; loops: Set<string> }>();
  for (const j of facts.lockJobs) {
    if (!j.lock || !mine(j.project)) continue;
    const h = clip(j.queuedAt, j.startedAt ? Date.parse(j.startedAt) : j.endedAt ? Date.parse(j.endedAt) : end);
    if (h <= 0) continue;
    const key = `${j.lock} on ${j.machine}`;
    const w = lockWaits.get(key) ?? { hours: 0, jobs: 0, loops: new Set<string>() };
    w.hours += h;
    w.jobs++;
    w.loops.add(j.loop);
    lockWaits.set(key, w);
  }

  // ---- Loops: where their run time goes, and runs that found nothing to do ----
  const steps = new Map<string, { seconds: number; loops: Set<string> }>();
  let lockedSeconds = 0;
  let runSeconds = 0;
  const idle: { loop: Loop; runs: number; hours: number }[] = [];
  for (const loop of facts.loops) {
    if (!mine(loop.project)) continue;
    let idleRuns = 0;
    for (const run of loop.runs) {
      const ended = run.endedAt ? Date.parse(run.endedAt) : end;
      if (ended < start) continue;
      runSeconds += clip(run.startedAt, ended) * 3600;
      if (run.idle) idleRuns++;
      for (const [status, seconds] of Object.entries(run.statusSeconds ?? {})) {
        const name = status.trim();
        if (WAITING_STATUSES.has(name.toLowerCase())) {
          if (name.toLowerCase() === 'locked') lockedSeconds += seconds;
          continue;
        }
        const s = steps.get(name) ?? { seconds: 0, loops: new Set<string>() };
        s.seconds += seconds;
        s.loops.add(loop.title || loop.name);
        steps.set(name, s);
      }
    }
    // An idle run means the loop had nothing queued: the time until its next run went unused.
    if (idleRuns > 0 && !loop.paused) {
      const cadence = (loop.cadenceSeconds ?? 1800) / 3600;
      idle.push({ loop, runs: idleRuns, hours: Math.min(windowHours, idleRuns * cadence) });
    }
  }

  const lockTotal = [...lockWaits.values()].reduce((n, w) => n + w.hours, 0);
  const lockedHours = Math.max(lockTotal, lockedSeconds / 3600);
  if (lockedHours > 0) {
    const top = [...lockWaits.entries()].sort((a, b) => b[1].hours - a[1].hours).slice(0, 3);
    add({
      kind: 'locks',
      title: `Loops waited ${hours(lockedHours)} for a lock`,
      details: top.length
        ? top.map(([lock, w]) => `${lock}: ${hours(w.hours)} over ${plural(w.jobs, 'job')}, by ${[...w.loops].slice(0, 4).join(', ')}.`)
        : ['Time loops spent in their Locked status.'],
      hours: lockedHours,
      project,
      link: '/locks',
    });
  }

  for (const [name, s] of [...steps.entries()].sort((a, b) => b[1].seconds - a[1].seconds).slice(0, 4)) {
    const h = s.seconds / 3600;
    const share = runSeconds > 0 ? Math.round((s.seconds / runSeconds) * 100) : null;
    add({
      kind: 'loop-step',
      title: `Loops spent ${hours(h)} in ${name}${share !== null ? ` (${share}% of their run time)` : ''}`,
      details: [`By ${[...s.loops].slice(0, 5).join(', ')}.`, 'A step that takes much of every run is the one to make faster.'],
      hours: h,
      project,
      link: '/loops',
    });
  }

  if (idle.length) {
    const total = idle.reduce((n, i) => n + i.hours, 0);
    const runs = idle.reduce((n, i) => n + i.runs, 0);
    add({
      kind: 'idle',
      title: `${plural(runs, 'loop run')} found nothing to do (about ${hours(total)} of loop time unused)`,
      details: idle
        .sort((a, b) => b.hours - a.hours)
        .slice(0, 4)
        .map((i) => `${i.loop.title || i.loop.name}: ${plural(i.runs, 'idle run')}.`)
        .concat(['Loops waiting on work: queue tasks for them, or answer what blocks them.']),
      hours: total,
      project,
      link: '/loops',
    });
  }

  // ---- Tasks: blocked, or started and left ----
  {
    const blocked = facts.tasks.filter((t) => mine(t.project) && t.status === 'blocked');
    const stale = facts.tasks.filter((t) => {
      if (!mine(t.project) || t.status !== 'doing') return false;
      const last = Date.parse(t.workedAt ?? t.startedAt ?? t.updatedAt);
      return end - last > STALE_TASK_HOURS * HOUR;
    });
    const h =
      blocked.reduce((n, t) => n + clip(t.updatedAt), 0) +
      stale.reduce((n, t) => n + clip(new Date(Date.parse(t.workedAt ?? t.startedAt ?? t.updatedAt) + STALE_TASK_HOURS * HOUR).toISOString()), 0);
    if (blocked.length + stale.length > 0) {
      add({
        kind: 'tasks',
        title: `${plural(blocked.length, 'task')} blocked and ${stale.length} in progress with no work for ${STALE_TASK_HOURS / 24} days`,
        details: [...blocked, ...stale].slice(0, 5).map((t) => `${t.key}: ${t.title} (${t.status === 'blocked' ? 'blocked' : 'stale'}, ${t.project}).`),
        hours: h,
        project,
        link: '/tasks',
      });
    }
  }

  // ---- Tests: projects whose tests stay red ----
  {
    const byProject = new Map<string, TestRun[]>();
    for (const r of facts.testRuns) {
      if (!mine(r.project) || Date.parse(r.at) < start) continue;
      const key = r.project ?? 'no project';
      byProject.set(key, [...(byProject.get(key) ?? []), r]);
    }
    for (const [p, runs] of byProject) {
      const sorted = runs.sort((a, b) => a.at.localeCompare(b.at));
      const failed = sorted.filter((r) => r.outcome === 'failed').length;
      if (!failed) continue;
      // Red time: from each failing run to the next passing one (or now).
      let red = 0;
      let since: number | null = null;
      for (const r of sorted) {
        const at = Date.parse(r.at);
        if (r.outcome === 'failed' && since === null) since = at;
        if (r.outcome === 'passed' && since !== null) {
          red += (at - since) / HOUR;
          since = null;
        }
      }
      const failingNow = since !== null;
      if (since !== null) red += (end - since) / HOUR;
      const names = [...new Set(sorted.filter((r) => r.outcome === 'failed').flatMap((r) => r.failures))].slice(0, 3);
      add({
        kind: 'tests',
        title: `${p}'s tests were failing for ${hours(red)}${failingNow ? ', and still are' : ''}`,
        details: [
          `${failed} of ${plural(sorted.length, 'run')} failed.`,
          ...(names.length ? [`Failing: ${names.join('; ')}.`] : []),
        ],
        hours: red,
        project: p === 'no project' ? null : p,
        link: `/tests?project=${encodeURIComponent(p)}`,
      });
    }
  }

  // ---- Agents stopped on a permission prompt or a question ----
  {
    const waiting = facts.agents.filter((a) => mine(a.project) && a.state === 'waiting' && !a.endedAt);
    const h = waiting.reduce((n, a) => n + clip(a.lastReportAt ?? a.lastSeen), 0);
    if (waiting.length) {
      add({
        kind: 'agents',
        title: `${plural(waiting.length, 'agent')} stopped, waiting on a prompt`,
        details: waiting.slice(0, 5).map((a) => `${a.name}${a.project ? ` (${a.project})` : ''}: ${a.activity ?? 'waiting'}.`),
        hours: h,
        project,
        link: '/agents',
      });
    }
  }

  return findings.sort((a, b) => b.hours - a.hours);
}

export function summaryPrompt(findings: BottleneckFinding[], days: number, project: string | null): string {
  return [
    `You are reviewing how a solo developer's fleet of AI coding agents spent the last ${days} day${days === 1 ? '' : 's'}${project ? ` on the project ${project}` : ''}.`,
    'Below are measured findings, each sized in hours lost or spent over that window. Name the one bottleneck that most limits',
    'how fast development moves now (not necessarily the largest number: weigh what each blocks), say why in a sentence, then give',
    'two or three concrete next steps the developer can take today. Plain prose, at most 120 words, no headings, no markdown lists.',
    '',
    JSON.stringify(findings.map(({ kind, title, details, hours: h, project: p }) => ({ kind, title, details, hours: h, project: p })), null, 1),
  ].join('\n');
}

/** GET /api/v1/bottlenecks: the reports kept, newest first. */
export const listBottleneckReports: Handler = async (req, ctx) => {
  requireOwner(req, ctx);
  const [reports, loops, tasks] = await Promise.all([ctx.store.listBottleneckReports(), ctx.store.listLoops(500), ctx.store.listTasks(5000)]);
  const projects = [...new Set([...loops.map((l) => l.project), ...tasks.map((t) => t.project)].filter((p): p is string => !!p))].sort((a, b) => a.localeCompare(b));
  return ok({ now: ctx.now().toISOString(), reports, projects, canSummarize: Boolean(await cloudKey(ctx)) } satisfies BottleneckReportsResponse);
};

/** POST /api/v1/bottlenecks {days, project?}: runs a report now. */
export const runBottleneckReport: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const b = readJson(req, 4096) as Record<string, unknown>;
  const days = typeof b?.days === 'number' && (BOTTLENECK_WINDOWS as readonly number[]).includes(b.days) ? b.days : 7;
  const project = typeof b?.project === 'string' && b.project.trim() ? b.project.trim() : null;
  const now = ctx.now();
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const [loops, feedback, lockJobs, tasks, testRuns, agents] = await Promise.all([
    ctx.store.listLoops(500),
    ctx.store.listFeedback(since),
    ctx.store.listLockJobs(since),
    ctx.store.listTasks(5000),
    ctx.store.listTestRuns(since, 5000),
    ctx.store.listAgentsSeenSince(since),
  ]);
  const findings = analyze({ loops, feedback, lockJobs, tasks, testRuns, agents }, now, days, project);
  let summary: string | null = null;
  let summaryFailed: string | null = null;
  const key = await cloudKey(ctx);
  if (key && findings.length) {
    const reply = await chatCloud.ask(key.key, summaryPrompt(findings, days, project));
    summary = reply.text;
    summaryFailed = reply.failed;
  }
  const report: BottleneckReport = {
    id: randomUUID(),
    createdAt: now.toISOString(),
    by: owner.login,
    days,
    project,
    findings,
    summary,
    summaryFailed,
    looked: {
      loops: loops.filter((l) => !project || l.project === project).length,
      runs: loops.reduce((n, l) => n + l.runs.filter((r) => (r.endedAt ?? now.toISOString()) >= since).length, 0),
      feedback: feedback.length,
      lockJobs: lockJobs.length,
      tasks: tasks.length,
      testRuns: testRuns.length,
      agents: agents.length,
    },
  };
  await ctx.store.putBottleneckReport(report);
  const kept = await ctx.store.listBottleneckReports();
  for (const old of kept.slice(BOTTLENECK_REPORTS_KEPT)) await ctx.store.deleteBottleneckReport(old.id);
  return ok({ report });
};

/** POST /api/v1/bottlenecks/delete {id} */
export const deleteBottleneckReport: Handler = async (req, ctx) => {
  requireOwnerWrite(req, ctx);
  const b = readJson(req, 1024) as Record<string, unknown>;
  if (typeof b?.id !== 'string') throw new HttpError(400, 'id is required');
  await ctx.store.deleteBottleneckReport(b.id);
  return ok({ ok: true });
};


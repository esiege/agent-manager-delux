// What the manager's own numbers say about a loop, with no agent asked: its metrics over a set of
// runs (the baseline a review is measured against), and its findings: the things worth explaining,
// each with the question it raises. The Loops tab shows them as they are; a review sends them to the
// reviewer, whose job is the causes.

import {
  LOOP_STATUS_DEFAULT,
  LOOP_STATUS_LOCKED,
  LOOP_STATUS_WAITING,
  cadenceAllowedGapSeconds,
  loopJobEnd,
  type Loop,
  type LoopFinding,
  type LoopReviewMetrics,
  type LoopRun,
} from './contract';
import { formatCadence } from './loops';
import { runManagerBySource, wholeRunUsage } from './loopAttribution';
import { ballparkTokens, totalTokens } from './pricing';
import { CACHE_READ_FACTOR } from './contract';

const seconds = (run: LoopRun) => Math.max(0, (Date.parse(run.endedAt!) - Date.parse(run.startedAt)) / 1000);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : null);

/** "45s", "6m", "1.5h": short, for a sentence. */
export function shortSpan(s: number): string {
  if (s < 90) return `${Math.round(s)}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  return `${(s / 3600).toFixed(1)}h`;
}

export const percent = (share: number) => `${Math.round(share * 100)}%`;
/** "850 tokens", "340K tokens", "1.2M tokens". */
export const tokenCount = (n: number) =>
  n < 1000 ? `${Math.round(n)} tokens` : n < 999_500 ? `${Math.round(n / 1000)}K tokens` : `${(n / 1_000_000).toFixed(1)}M tokens`;

/** A run's time by status: what the agent named, and its jobs' time outside its own. */
function statusTime(run: LoopRun): Record<string, number> {
  const out: Record<string, number> = { ...(run.statusSeconds ?? {}) };
  for (const [name, s] of Object.entries(run.jobSeconds ?? {})) out[name] = (out[name] ?? 0) + s;
  return out;
}

/** A loop's time by status over its ended runs, largest first. */
export function loopStatusTotals(runs: LoopRun[]): [string, number][] {
  const totals: Record<string, number> = {};
  for (const r of runs) for (const [name, s] of Object.entries(statusTime(r))) totals[name] = (totals[name] ?? 0) + s;
  return Object.entries(totals).sort((a, b) => b[1] - a[1]);
}

// A run's tokens are all it used: its requests' own and those counted after them (LoopRun.after).
const hasUsage = (run: LoopRun) => run.usage.length > 0 || Boolean(run.after?.length);

const runTokens = (run: LoopRun) => wholeRunUsage(run).reduce((sum, u) => sum + totalTokens(u), 0);
const afterTokens = (run: LoopRun) => (run.after ?? []).reduce((sum, u) => sum + totalTokens(u), 0);

/** A run's tokens as a ballpark of cost: its tokens and its cache reads (calculated), for the manager's share. */
const runBallpark = (run: LoopRun) => wholeRunUsage(run).reduce((sum, u) => sum + ballparkTokens(u), 0);

/**
 * Agent Manager Delux's own part of these runs by source, as a ballpark (new tokens and cache reads
 * calculated), over the runs that counted it apart; with those runs' ballpark in all, for its share,
 * and the extra requests' part (calculated). Null without any.
 */
export function managerPart(runs: readonly LoopRun[]): { runs: number; tokens: number; all: number; requests: number; bySource: [string, number][] } | null {
  const counted = runs.filter((r) => runManagerBySource(r) && hasUsage(r));
  if (!counted.length) return null;
  const bySource: Record<string, number> = {};
  for (const r of counted) for (const [s, t] of Object.entries(runManagerBySource(r)!)) bySource[s] = (bySource[s] ?? 0) + t;
  const tokens = Object.values(bySource).reduce((a, b) => a + b, 0);
  const all = counted.reduce((sum, r) => sum + runBallpark(r), 0);
  const requests = counted.reduce((sum, r) => sum + (r.managerRequests ?? 0), 0) * CACHE_READ_FACTOR;
  return { runs: counted.length, tokens, all, requests, bySource: Object.entries(bySource).sort((a, b) => b[1] - a[1]) };
}

/**
 * Agent Manager Delux's extra tokens by kind, largest first: the extra requests its agentctl calls
 * caused, its CLAUDE.md section, and the agentctl text (command lines, output and their re-reads).
 */
export function managerKinds(part: { tokens: number; requests: number; bySource: [string, number][] }): [string, number][] {
  const section = part.bySource.find(([s]) => s === 'instructions')?.[1] ?? 0;
  const kinds: [string, number][] = [
    ['extra requests', part.requests],
    ['CLAUDE.md section', section],
    ['agentctl text', Math.max(0, part.tokens - section - part.requests)],
  ];
  return kinds.filter(([, t]) => t > 0).sort((a, b) => b[1] - a[1]);
}

/** "Sonnet 5.5" for claude-sonnet-5-5 (and its [1m] form); other ids without their claude- prefix. */
export function modelShortName(model: string): string {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(model);
  return m ? `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}.${m[3]}` : model.replace(/^claude-/, '');
}

/**
 * A loop's sub-agents over these runs: how many a run started, their tokens against all the runs
 * used (part of them, not on top), their time, and their tokens by model, largest first. Over the
 * runs the manager kept them for: all of them once the loop was recounted (Loop.subCountedAt),
 * else those that have them. Null when there are none to go by.
 */
export function subagentPart(
  runs: readonly LoopRun[],
  counted: boolean,
): { runs: number; count: number; tokens: number; all: number; seconds: number; timed: number; byModel: [string, number][] } | null {
  const kept = runs.filter((r) => (counted || r.subagents) && hasUsage(r));
  if (!kept.length) return null;
  const byModel: Record<string, number> = {};
  let count = 0;
  let secs = 0;
  let timed = 0;
  for (const r of kept) {
    if (!r.subagents) continue;
    count += r.subagents.count;
    if (r.subagents.seconds !== undefined) {
      secs += r.subagents.seconds;
      timed += r.subagents.count;
    }
    for (const u of r.subagents.usage) {
      const model = u.model.replace(/\[[^\]]*\]$/, '');
      byModel[model] = (byModel[model] ?? 0) + totalTokens(u);
    }
  }
  const tokens = Object.values(byModel).reduce((a, b) => a + b, 0);
  const all = kept.reduce((sum, r) => sum + runTokens(r), 0);
  return { runs: kept.length, count, tokens, all, seconds: secs, timed, byModel: Object.entries(byModel).sort((a, b) => b[1] - a[1]) };
}

/** A source of the manager's tokens as people read it: "its CLAUDE.md section", "agentctl loop run". */
export const managerSourceName = (source: string) => (source === 'instructions' ? 'its CLAUDE.md section' : `agentctl ${source}`);

/** The features of Agent Manager Delux its tokens are spent on, in the order the Delux subtab explains them. */
export const MANAGER_FEATURES = [
  { key: 'instructions', label: 'CLAUDE.md section', about: 'The Agent Manager Delux section of CLAUDE.md, read again by every request.' },
  { key: 'stories', label: 'Stories and reports', about: 'Saying what the agent works on and its status (story, task, status, blocker) and the report when it finishes (done).' },
  { key: 'loops', label: 'Loops', about: "Loop runs: their instructions and comments (loop run), statuses, ends, settings, comments to other loops and reviews." },
  { key: 'tasks', label: 'Tasks', about: "The Tasks tab: listing, adding and moving tasks (tasks), and a loop's queue of its next tasks (loop queue)." },
  { key: 'locks', label: 'Locks', about: 'Jobs that wait for and hold a lock (loop job, locks).' },
  { key: 'feedback', label: 'Feedback', about: 'Asking the person on the Feedback tab, reading answers and keeping their status.' },
  { key: 'releases', label: 'Releases', about: 'Release plans and announcing releases.' },
  { key: 'perf', label: 'Performance and crashes', about: 'Performance numbers and crash reports (perf, crashes).' },
  { key: 'setup', label: 'Setup and upkeep', about: 'Installing, updating and checking agentctl, and anything else.' },
] as const;

export type ManagerFeature = (typeof MANAGER_FEATURES)[number]['key'];

/** The feature a source of the manager's tokens belongs to: "loop run" is Loops, "loop job" is Locks. */
export function managerFeature(source: string): ManagerFeature {
  if (source === 'instructions') return 'instructions';
  const [first, second] = source.split(' ');
  switch (first) {
    case 'story':
    case 'task':
    case 'status':
    case 'blocker':
    case 'done':
      return 'stories';
    case 'loop':
      if (second === 'job') return 'locks';
      if (second === 'queue') return 'tasks';
      return 'loops';
    case 'tasks':
      return 'tasks';
    case 'locks':
      return 'locks';
    case 'feedback':
      return 'feedback';
    case 'release':
      return 'releases';
    case 'perf':
    case 'crashes':
      return 'perf';
    default:
      return 'setup';
  }
}

/** Tokens of these runs in all, and the part counted after their requests (LoopRun.after). */
export function afterShare(runs: readonly LoopRun[]): { all: number; after: number } {
  let all = 0;
  let after = 0;
  for (const r of runs) {
    all += runTokens(r);
    after += afterTokens(r);
  }
  return { all, after };
}

/** The loop's numbers over its ended runs, or over those that started after `since` (and by `until`). */
export function loopReviewMetrics(loop: Pick<Loop, 'runs'>, since?: string | null, until?: string | null): LoopReviewMetrics {
  const runs = loop.runs.filter((r) => r.endedAt && (!since || r.startedAt > since) && (!until || r.startedAt <= until));
  const work = runs.filter((r) => !r.idle);
  const totals = loopStatusTotals(runs);
  const all = totals.reduce((sum, [, s]) => sum + s, 0);
  const share = (name: string) => (all > 0 ? (totals.find(([n]) => n === name)?.[1] ?? 0) / all : null);
  const withUsage = runs.filter(hasUsage);
  const manager = managerPart(runs);
  const starts = runs.map((r) => Date.parse(r.startedAt)).sort((a, b) => a - b);
  return {
    runs: runs.length,
    workRuns: work.length,
    runSeconds: mean(work.map(seconds)),
    idleShare: runs.length ? (runs.length - work.length) / runs.length : null,
    lockedShare: share(LOOP_STATUS_LOCKED),
    waitingShare: share(LOOP_STATUS_WAITING),
    orientShare: share(LOOP_STATUS_DEFAULT),
    tokensPerRun: mean(withUsage.map(runTokens)),
    uncached: true,
    afterPerRun: mean(withUsage.map(afterTokens)),
    managerShare: manager && manager.all > 0 ? manager.tokens / manager.all : null,
    resultsPerRun: runs.length ? runs.reduce((sum, r) => sum + r.results, 0) / runs.length : null,
    gapSeconds: median(starts.slice(1).map((s, i) => (s - starts[i]!) / 1000)),
  };
}

/**
 * A run's tokens before a review and since, counted alike: a review from before the manager counted
 * what runs use after their requests measured their requests' own, so the runs since are weighed so too.
 */
export function reviewTokens(before: LoopReviewMetrics, since: LoopReviewMetrics): { before: number | null; since: number | null } {
  // A review from before cache reads were left out counted them: its tokens don't compare.
  if (!before.uncached && since.uncached) return { before: null, since: since.tokensPerRun };
  if (before.afterPerRun !== undefined || since.tokensPerRun === null) return { before: before.tokensPerRun, since: since.tokensPerRun };
  return { before: before.tokensPerRun, since: since.tokensPerRun - (since.afterPerRun ?? 0) };
}

/** Runs it takes before a share of them says anything. */
const ENOUGH_RUNS = 6;

/** A question the loop asked the person on the Feedback tab, still unanswered (loopAsks). */
export interface LoopAsk {
  title: string;
  createdAt: string;
}

/** An idle run's note that says it waits on the person: their answer, their go, the Feedback tab. */
const PERSON_WAIT = /feedback|\byour (?:answer|go|ok|call|decision|reply)\b|\b(?:user|person)(?:'s)? (?:go|answer|ok|call|decision|reply|says)\b/i;

/** What idle runs said, most said first: the three commonest notes, each with how many said it. */
function idleReasons(idle: readonly LoopRun[]): string {
  const counts = new Map<string, number>();
  for (const r of idle) {
    const note = (r.note ?? '').trim().replace(/\s+/g, ' ');
    // "Nothing to do" is what a run that said nothing more gets: it gives no reason.
    if (note && !/^nothing to do\.?$/i.test(note)) counts.set(note, (counts.get(note) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([note, n]) => `"${note.length > 120 ? `${note.slice(0, 119)}…` : note}"${n > 1 ? ` (${n} runs)` : ''}`)
    .join('; ');
}

/**
 * What the loop's numbers show that's worth explaining, worst first. `others` are the other loops
 * (any project): those in its project are named where they may be the cause.
 */
export function loopFindings(loop: Loop, others: Loop[] = [], extra: { asks?: readonly LoopAsk[]; now?: number } = {}): LoopFinding[] {
  const out: LoopFinding[] = [];
  const add = (f: LoopFinding) => out.push(f);
  const runs = loop.runs.filter((r) => r.endedAt);
  const work = runs.filter((r) => !r.idle);
  const m = loopReviewMetrics(loop);
  const totals = loopStatusTotals(runs);
  const timeIn = (name: string) => totals.find(([n]) => n === name)?.[1] ?? 0;
  const siblings = others.filter((o) => o.id !== loop.id && o.project && o.project === loop.project && !o.paused);

  // Runs that come later than the cadence it says it keeps.
  const change = loop.cadenceChange;
  const lastStep = change?.steps[change.steps.length - 1];
  if (change && lastStep?.step === 'late') {
    add({
      id: 'late',
      severity: 'high',
      title: `Runs come later than every ${formatCadence(change.seconds)}`,
      detail: `${lastStep.note ?? 'The agent confirmed the cadence, but the gap between runs did not change'}.`,
      question: `The loop confirmed a cadence of ${formatCadence(change.seconds)} but its runs come further apart. What schedules the runs (a /loop interval, a cron, a wait it picks itself), and why did it not change?`,
    });
  } else if (loop.cadenceSeconds && !loop.idleSlow && !loop.idleStop && m.gapSeconds !== null && runs.length >= ENOUGH_RUNS && m.gapSeconds > cadenceAllowedGapSeconds(loop.cadenceSeconds)) {
    add({
      id: 'gap',
      severity: 'medium',
      title: `Runs start ${shortSpan(m.gapSeconds)} apart, not every ${formatCadence(loop.cadenceSeconds)}`,
      detail: 'The cadence on the card is what the agent said, and its runs do not keep it.',
      question: `Runs start about ${shortSpan(m.gapSeconds)} apart though the loop says every ${formatCadence(loop.cadenceSeconds)}. What schedules the runs, and what makes them late (long runs, waits, a schedule that was never changed)?`,
    });
  }

  // Its questions to the person still unanswered: a loop never waits on one.
  const asks = extra.asks ?? [];
  const now = extra.now ?? Date.now();
  if (asks.length) {
    const one = asks.length === 1;
    const list = asks.map((a) => `"${a.title}" (asked ${shortSpan(Math.max(0, now - Date.parse(a.createdAt)) / 1000)} ago)`).join(', ');
    const since = runs.filter((r) => r.startedAt >= asks[0]!.createdAt);
    add({
      id: 'asks',
      severity: since.length >= 2 && since.every((r) => r.idle) ? 'high' : 'medium',
      title: one ? 'It has a question for the person with no answer yet' : `It has ${asks.length} questions for the person with no answer yet`,
      detail: `On the Feedback tab: ${list}.${since.length ? ` ${since.filter((r) => r.idle).length} of the ${since.length} runs since ${one ? 'it' : 'the first'} were idle.` : ''}`,
      question:
        `The loop asked the person ${list} on the Feedback tab, still unanswered. A loop never waits on the person: what is its default for ${one ? 'it' : 'each'}, ` +
        'did it go with it and carry on, and if not, what in its instructions, skill or memory makes it hold for an answer?',
    });
  }

  // Idle runs. One that waits on a job of its own (a build, tests, a lock) is fine; any other is
  // the loop sitting there, which it never should: what would have kept it working?
  const jobs = loop.jobs ?? [];
  // A job that never said it was done counts until the manager's cap.
  const onJob = (r: LoopRun) => jobs.some((j) => Date.parse(j.queuedAt) <= Date.parse(r.endedAt!) && (loopJobEnd(j, Infinity) ?? Infinity) >= Date.parse(r.startedAt));
  const idle = runs.filter((r) => r.idle);
  const bare = idle.filter((r) => !onJob(r));
  if (bare.length >= 2) {
    const share = bare.length / runs.length;
    const streak = runs.findIndex((r) => !r.idle);
    const lately = streak === -1 ? runs.length : streak;
    const idleTokens = mean(bare.filter(hasUsage).map(runTokens));
    const idleTime = mean(bare.map(seconds));
    const said = idleReasons(bare);
    const onPerson = asks.length > 0 || bare.some((r) => PERSON_WAIT.test(r.note ?? ''));
    add({
      id: 'idle',
      severity: share >= 0.4 || lately >= 5 || onPerson ? 'high' : 'medium',
      title: `${bare.length} of the last ${runs.length} runs did nothing${onPerson ? ', some waiting on the person' : ''}${lately >= 2 ? `, the last ${lately} in a row` : ''}`,
      detail:
        `No job of its own (a build, tests, a lock) was running then. ` +
        `${said ? `They said: ${said}. ` : ''}` +
        `An idle run takes ${idleTime !== null ? shortSpan(idleTime) : 'a while'}${idleTokens !== null ? ` and uses about ${tokenCount(idleTokens)}` : ''}.` +
        `${idle.length > bare.length ? ` ${idle.length - bare.length} more waited on a job of its own: that's fine.` : ''}`,
      question:
        `${bare.length} of the last ${runs.length} runs did nothing while no job of its own was running${said ? ` (${said})` : ''}. A loop should never sit idle: ` +
        'for each kind, what should those runs have done instead (the next task, the default for a question it asked the person, work it can do meanwhile), ' +
        'and what change to its instructions, skill or scripts makes it do that? Only where there is truly nothing left to do: should it be started by what it waits for, or run less often?',
    });
  }

  if (m.lockedShare !== null && m.lockedShare >= 0.15 && timeIn(LOOP_STATUS_LOCKED) >= 300) {
    add({
      id: 'locked',
      severity: m.lockedShare >= 0.35 ? 'high' : 'medium',
      title: `Locked is ${percent(m.lockedShare)} of its time (${shortSpan(timeIn(LOOP_STATUS_LOCKED))})`,
      detail: siblings.length ? `It waits for something another loop has. Others in ${loop.project}: ${siblings.map((s) => s.name).join(', ')}.` : 'It waits for a lock something else holds.',
      question: `The loop spends ${percent(m.lockedShare)} of its time Locked. Which lock is it, what holds it and for how long, and could the loop do other work meanwhile, hold it for less, or not need it?`,
    });
  }

  if (m.waitingShare !== null && m.waitingShare >= 0.25 && timeIn(LOOP_STATUS_WAITING) >= 300) {
    add({
      id: 'waiting',
      severity: 'medium',
      title: `Waiting is ${percent(m.waitingShare)} of its time (${shortSpan(timeIn(LOOP_STATUS_WAITING))})`,
      detail: 'The agent ends its turn and comes back when something is done.',
      question: `The loop spends ${percent(m.waitingShare)} of its time Waiting between its requests. What does it wait for, and could that be faster or run alongside its other work?`,
    });
  }

  const orientPerRun = work.length ? timeIn(LOOP_STATUS_DEFAULT) / work.length : 0;
  if (m.orientShare !== null && m.orientShare >= 0.2 && orientPerRun >= 45 && work.length >= 3) {
    add({
      id: 'orient',
      severity: m.orientShare >= 0.4 ? 'high' : 'medium',
      title: `Orient (startup) is ${percent(m.orientShare)} of its time: ${shortSpan(orientPerRun)} a run`,
      detail: 'The time before a run names what it is doing: reading its instructions, checking state, deciding.',
      question: `Each run spends about ${shortSpan(orientPerRun)} before it gets to work. What does it read and run in that time, and which of it could be cached, shortened or skipped when nothing changed?`,
    });
  }

  // Runs getting longer, or dearer: the newer half against the older.
  if (work.length >= 8) {
    const half = Math.floor(work.length / 2);
    const newer = work.slice(0, half);
    const older = work.slice(half);
    const [tNew, tOld] = [mean(newer.map(seconds))!, mean(older.map(seconds))!];
    if (tOld > 0 && tNew >= tOld * 1.5 && tNew - tOld >= 60) {
      add({
        id: 'slower',
        severity: 'medium',
        title: `Runs are getting longer: ${shortSpan(tOld)} before, ${shortSpan(tNew)} now`,
        detail: `The newer ${newer.length} runs with work against the ${older.length} before them.`,
        question: `Runs with work went from about ${shortSpan(tOld)} to ${shortSpan(tNew)}. What changed (the work, the project's size, the instructions, the tools), and is the extra time needed?`,
      });
    }
    const cNew = mean(newer.filter(hasUsage).map(runTokens));
    const cOld = mean(older.filter(hasUsage).map(runTokens));
    if (cNew !== null && cOld !== null && cOld > 0 && cNew >= cOld * 1.5 && cNew - cOld >= 20_000) {
      add({
        id: 'dearer',
        severity: 'medium',
        title: `Runs use more tokens: ${tokenCount(cOld)} before, ${tokenCount(cNew)} now`,
        detail: 'A session that keeps growing carries more context into every run.',
        question: `A run's tokens went from about ${tokenCount(cOld)} to ${tokenCount(cNew)}. Is the session's context growing from run to run, and what could each run stop carrying or rereading?`,
      });
    }
  }

  // What it uses after its runs' requests: its session between runs, and sub-agents that finish later.
  const counted = runs.filter(hasUsage);
  const { all: allTokens, after: outside } = afterShare(runs);
  if (counted.length >= ENOUGH_RUNS && allTokens > 0 && outside / allTokens >= 0.4) {
    const share = outside / allTokens;
    add({
      id: 'after',
      severity: share >= 0.6 ? 'high' : 'medium',
      title: `${percent(share)} of its tokens come after its runs' requests`,
      detail: `About ${tokenCount(outside / counted.length)} a run: its session's work until the next run (a wake for a job that ended, a message, a compaction) and sub-agents that finish after their run.`,
      question: `About ${percent(share)} of what the loop uses comes after its runs' requests end. What wakes its session between runs, what do its sub-agents do and on which model, and which of it could be dropped, done inside the run, or done on a smaller model?`,
    });
  }

  // What a run uses only because of Agent Manager Delux: its CLAUDE.md section, the agentctl
  // commands a run makes, and the extra requests those cause when they run in a step of their own.
  const manager = managerPart(runs);
  if (manager && manager.runs >= ENOUGH_RUNS && manager.all > 0 && manager.tokens / manager.all >= 0.05) {
    const share = manager.tokens / manager.all;
    const kinds = managerKinds(manager).map(([k, t]) => `${k} ${percent(t / manager.tokens)}`).join(', ');
    const top = manager.bySource.filter(([s]) => s !== 'instructions').slice(0, 2).map(([s]) => managerSourceName(s)).join(' and ');
    add({
      id: 'manager',
      severity: share >= 0.1 ? 'high' : 'medium',
      title: `${percent(share)} of its tokens are extra, from Agent Manager Delux`,
      detail: `About ${tokenCount(manager.tokens / manager.runs)} a run that it wouldn't use without the manager: ${kinds}.${top ? ` The agentctl calls that cost most, with the requests they add: ${top}.` : ''}`,
      question:
        `${percent(share)} of what a run uses is extra, from Agent Manager Delux (${kinds}). Could its agentctl calls run alongside other work ` +
        `or in one command, instead of in steps of their own that each send the whole conversation again; could the loop's instructions be shorter, or the calls fewer?`,
    });
  }

  const longest = work.length >= 5 ? [...work].sort((a, b) => seconds(b) - seconds(a))[0]! : null;
  const typical = median(work.map(seconds));
  if (longest && typical !== null && seconds(longest) >= typical * 4 && seconds(longest) >= 900) {
    add({
      id: 'outlier',
      severity: 'low',
      title: `One run took ${shortSpan(seconds(longest))}; a usual one takes ${shortSpan(typical)}`,
      detail: longest.note ? `Its note: ${longest.note}` : 'It left no note.',
      question: `The run started ${longest.startedAt.slice(0, 16).replace('T', ' ')} UTC took ${shortSpan(seconds(longest))} against a usual ${shortSpan(typical)}${longest.note ? ` ("${longest.note}")` : ''}. What made it long, and can that happen again?`,
    });
  }

  if (work.length >= 8 && work.every((r) => r.results === 0)) {
    add({
      id: 'no-results',
      severity: 'medium',
      title: `No finished work reported in the last ${work.length} runs with work`,
      detail: 'Either the loop delivers nothing, or it does not report what it finishes.',
      question: `The loop reported no finished work in its last ${work.length} runs with work. What did those runs change (commits, files), and should the loop report it or do something else?`,
    });
  }

  const failed = (loop.jobs ?? []).filter((j) => j.state === 'failed');
  if (failed.length >= 2) {
    add({
      id: 'jobs-failed',
      severity: 'medium',
      title: `${failed.length} of its queued jobs failed`,
      detail: `Jobs: ${[...new Set(failed.map((j) => j.name))].join(', ')}.`,
      question: `${failed.length} of the loop's queued jobs (${[...new Set(failed.map((j) => j.name))].join(', ')}) failed. What fails, and is it the loop's change or the job itself?`,
    });
  }

  const dropped = runs.filter((r) => r.endedByTurn).length;
  if (runs.length >= ENOUGH_RUNS && dropped / runs.length >= 0.3) {
    add({
      id: 'no-end',
      severity: 'low',
      title: `${dropped} of the last ${runs.length} runs never said they ended`,
      detail: 'Their request ended without a "Run:" line (or loop end), so they have no note and their time is a guess.',
      question: `${dropped} of the last ${runs.length} runs ended without the loop saying so. What cuts them short (an error, a limit, a step that stops the turn)?`,
    });
  }

  // Time no status covers: the run's length less what it named.
  const named = totals.reduce((sum, [, s]) => sum + s, 0);
  const whole = work.reduce((sum, r) => sum + seconds(r), 0);
  if (work.length >= 5 && whole > 600 && named < whole * 0.6) {
    add({
      id: 'unnamed',
      severity: 'low',
      title: `${percent(1 - named / whole)} of its time has no status`,
      detail: 'Where that time goes cannot be seen from here.',
      question: `About ${percent(1 - named / whole)} of the loop's run time is in no named status. What is it doing then, and at which steps should it name a status?`,
    });
  }

  if (!loop.instructions) {
    add({
      id: 'no-instructions',
      severity: 'medium',
      title: 'No instructions are saved for it',
      detail: 'What it follows each run lives only in its session or a file, so it cannot be read or edited here.',
      question: 'No instructions are saved for the loop. Where is what it follows each run (a skill, a prompt file, the first message), and what does it say?',
    });
  }

  const order = { high: 0, medium: 1, low: 2 } as const;
  return out.sort((a, b) => order[a.severity] - order[b.severity]);
}

// The manager shows tokens, never money. Reviews and replies written before that rule can still
// carry dollar or cent amounts in their text: these mask them on screen (the saved text is kept).
const MONEY = String.raw`(?:~\s?)?(?:\$\s?\d[\d,]*(?:\.\d+)?\+?(?:\s?[–-]\s?\$?\d[\d,]*(?:\.\d+)?)?|\d[\d,]*(?:\.\d+)?(?:\s?[–-]\s?\d[\d,]*(?:\.\d+)?)?\s?¢)`;
const MONEY_IN_BRACKETS = new RegExp(String.raw`\s*\((?:(?:about|roughly|around|~)\s)?${MONEY}(?:\s(?:a|per|each)\s\w+)?(?:\s(?:of|or)\s${MONEY})?\)`, 'g');
const MONEY_ANYWHERE = new RegExp(MONEY, 'g');

/** Text with any dollar or cent amount taken out: in brackets dropped, elsewhere shown as "…". */
export function withoutMoney(text: string): string {
  return text.replace(MONEY_IN_BRACKETS, '').replace(MONEY_ANYWHERE, '…');
}

/** A copy of a value with withoutMoney applied to every string in it. */
export function withoutMoneyDeep<T>(value: T): T {
  if (typeof value === 'string') return withoutMoney(value) as T;
  if (Array.isArray(value)) return value.map(withoutMoneyDeep) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutMoneyDeep(v)])) as T;
  }
  return value;
}

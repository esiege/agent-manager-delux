// The top of the Loops tab: a meter of what the runs were doing over a period (the statuses loops
// name with `agentctl loop status`, "Locked" among them), and the helpers that split one run by
// status for each loop's ring, run columns and Runs tab. The period is the Tasks tab's (its picker,
// with Custom): a day or more is counted by UTC day, a shorter one from the runs, cut to it.

import { LIMITS, LOOP_STATUS_DEFAULT, LOOP_STATUSES, loopJobEnd, loopJobStretches, lostLoopRun, shownLoopStatus, standardLoopStatus, type AgentEvent, type LoopRun, type LoopView } from '@agent-manager-delux/shared';
import { Anchor, Paper, Text, UnstyledButton } from '@mantine/core';
import { Link } from 'react-router';
import { useRef, useState } from 'react';
import { formatHours } from '../lib/reporting';
import type { TaskPeriod } from '../lib/taskMetrics';
import { TaskPeriodPicker } from './TaskPeriodPicker';

/** The period the tab opens on (TaskPeriodPicker's value): 7 days. */
export const DEFAULT_METRIC_PERIOD = '7';

/** Run time no status was named for. */
export const UNNAMED = 'No status named';

const GREY = 'var(--am-series-other)';

/**
 * Each status its own color, the same in every loop, view and period: the color follows the status,
 * never its share of the hours (by share, a status changed color as the hours moved, and past ten
 * statuses two of them shared one). The eight most used keep the colors they had; the others were
 * picked to stand apart from them, for normal and color-blind vision alike.
 */
const STATUS_COLOR: Record<(typeof LOOP_STATUSES)[number], string> = {
  Code: '#3987e5',
  Build: '#e56a25',
  Orient: '#12a594',
  Tests: '#e0548f',
  Review: '#2fb344',
  Plan: '#9a7bf0',
  Commit: '#3fa9d9',
  Feedback: '#7c9a2e',
  Debug: '#c62f2f',
  Cleanup: '#0b764d',
  Profile: '#635ce5',
  Release: '#8632b6',
  Art: '#a7016d',
  Design: '#c984ba',
  Docs: '#9a6418',
  // Waiting for the lock (a queued job, or a loop saying Locked): bright, so lock time stands out.
  Locked: '#e8b007',
  // Time between a run's requests, waiting on a job: muted, so the work stands out.
  Waiting: '#5f7590',
};
/** A status kept from before they were checked (Other), or a job named in words that aren't one. */
const OTHER_COLOR = '#c0a36e';

/** A status's color, wherever it shows on the Loops tab. */
export function statusColor(name: string): string {
  if (name === UNNAMED) return GREY;
  const standard = standardLoopStatus(name);
  return standard ? STATUS_COLOR[standard] : OTHER_COLOR;
}

export interface LoopTotals {
  loop: LoopView;
  runs: number;
  idleRuns: number;
  runSeconds: number;
  /** Seconds in each status, the unnamed rest of the run time included. */
  statuses: Record<string, number>;
  /** How long the loop has existed within the period. */
  aliveSeconds: number;
  medianRunSeconds: number | null;
}

const NUMERIC = { fontVariantNumeric: 'tabular-nums' } as const;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Where the status the open run is in stops counting: now, or, for a run its session lost
 * (lostLoopRun), the last it heard from it. Its time since is unnamed: nothing says what it was.
 */
export function liveStatusEnd(loop: LoopView, now: number): number {
  const lost = lostLoopRun(loop, now);
  return lost ? Math.min(now, Date.parse(lost.lastWord)) : now;
}

/** Seconds the open run has spent so far in the status it's in now: none for a run that's over, or one its session lost as it named it. */
function liveSeconds(loop: LoopView, run: LoopRun, now: number): number | null {
  if (run.endedAt || run !== loop.runs[0] || !loop.status) return null;
  const end = liveStatusEnd(loop, now);
  const seconds = Math.max(0, (end - Date.parse(loop.status.since)) / 1000);
  return seconds === 0 && end < now ? null : seconds;
}

/**
 * One loop's totals over the last `days` days (UTC days, today included), with what's going on now
 * counted up to now. Under a day, from its runs instead (loopTotalsOfRuns).
 */
export function loopTotals(loop: LoopView, days: number, now: number): LoopTotals {
  if (days < 1) return loopTotalsOfRuns(loop, now - days * 86_400_000, now);
  const firstDay = new Date(now - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const since = Date.parse(`${firstDay}T00:00:00Z`);
  let runs = 0;
  let idleRuns = 0;
  let runSeconds = 0;
  const statuses: Record<string, number> = {};
  for (const [day, d] of Object.entries(loop.days ?? {})) {
    if (day < firstDay) continue;
    runs += d.runs;
    idleRuns += d.idleRuns;
    runSeconds += d.runSeconds;
    for (const [raw, seconds] of Object.entries(d.statusSeconds)) {
      const name = shownLoopStatus(raw);
      statuses[name] = (statuses[name] ?? 0) + seconds;
    }
  }
  // The run and status going on now aren't in the days yet.
  const open = loop.runs[0] && !loop.runs[0].endedAt ? loop.runs[0] : null;
  if (open) runSeconds += Math.max(0, (now - Date.parse(open.startedAt)) / 1000);
  const live = open ? liveSeconds(loop, open, now) : null;
  if (live !== null && loop.status) statuses[shownLoopStatus(loop.status.name)] = (statuses[shownLoopStatus(loop.status.name)] ?? 0) + live;
  const named = Object.values(statuses).reduce((a, b) => a + b, 0);
  if (runSeconds - named > 1) statuses[UNNAMED] = runSeconds - named;
  const ended = loop.runs.filter((r) => r.endedAt && Date.parse(r.startedAt) >= since).map((r) => (Date.parse(r.endedAt!) - Date.parse(r.startedAt)) / 1000);
  return {
    loop,
    runs,
    idleRuns,
    runSeconds: Math.max(runSeconds, named),
    statuses,
    aliveSeconds: Math.max(0, (now - Math.max(since, Date.parse(loop.createdAt))) / 1000),
    medianRunSeconds: median(ended),
  };
}

/**
 * One loop's totals since a time less than a day ago, which whole UTC days can't give: from the runs
 * it keeps, each stretch of each run (runSections, its jobs' time and the unnamed time included) cut
 * to the period.
 */
function loopTotalsOfRuns(loop: LoopView, since: number, now: number): LoopTotals {
  let runs = 0;
  let idleRuns = 0;
  let runSeconds = 0;
  const statuses: Record<string, number> = {};
  const ended: number[] = [];
  for (const run of loop.runs) {
    const sections = runSections(loop, run, [], now);
    const end = Math.max(run.endedAt ? Date.parse(run.endedAt) : now, ...sections.map((s) => s.to));
    if (end < since) continue;
    runs++;
    if (run.idle) idleRuns++;
    for (const s of sections) {
      const seconds = Math.max(0, Math.min(s.to, now) - Math.max(s.from, since)) / 1000;
      if (seconds <= 0) continue;
      statuses[s.name] = (statuses[s.name] ?? 0) + seconds;
      runSeconds += seconds;
    }
    if (run.endedAt && Date.parse(run.startedAt) >= since) ended.push((Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000);
  }
  return { loop, runs, idleRuns, runSeconds, statuses, aliveSeconds: Math.max(0, (now - Math.max(since, Date.parse(loop.createdAt))) / 1000), medianRunSeconds: median(ended) };
}

export interface Section {
  name: string;
  from: number;
  to: number;
  lines: { key: string; text: string; link: string | null; finished: boolean; times: number }[];
}

/**
 * A run cut into its stretches, in order: each named status it was in, and the time between them
 * unnamed. What the agent did (its activity and finished work) goes under the stretch it happened in.
 */
export function runSections(loop: LoopView, run: LoopRun, events: AgentEvent[], now: number): Section[] {
  const start = Date.parse(run.startedAt);
  const end = run.endedAt ? Date.parse(run.endedAt) : now;
  const segments = (run.segments ?? []).map((s) => ({ name: shownLoopStatus(s.name), from: Date.parse(s.from), to: Date.parse(s.to) }));
  if (liveSeconds(loop, run, now) !== null && loop.status) {
    const from = Date.parse(loop.status.since);
    segments.push({ name: shownLoopStatus(loop.status.name), from, to: Math.max(from, Math.min(end, liveStatusEnd(loop, now))) });
  }
  const named = segments.length;
  // Its jobs' time, outside the agent's own: during its time away, and after it ended.
  for (const s of loopJobStretches(run, loop.jobs, now)) segments.push({ name: s.name, from: Date.parse(s.from), to: Date.parse(s.to) });
  segments.sort((a, b) => a.from - b.from);
  const sections: Section[] = [];
  // A run with nothing to do that named no status spent it checking for work: Orient.
  const rest = run.idle && named === 0 ? LOOP_STATUS_DEFAULT : UNNAMED;
  let at = start;
  for (const s of segments) {
    // Time nothing covers is unnamed only while the agent was in the run.
    const gapEnd = Math.min(s.from, end);
    if (gapEnd - at > 1000) sections.push({ name: rest, from: at, to: gapEnd, lines: [] });
    sections.push({ ...s, from: Math.max(s.from, at), lines: [] });
    at = Math.max(at, s.to);
  }
  if (end - at > 1000 || sections.length === 0) sections.push({ name: rest, from: at, to: Math.max(at, end), lines: [] });
  for (const e of events) {
    const t = Date.parse(e.at);
    const section = sections.find((s, i) => t < s.to || i === sections.length - 1) ?? sections[0]!;
    const line = e.result
      ? { key: e.id, text: e.result.title, link: e.result.commitUrl ?? e.link, finished: true, times: 1 }
      : e.activity && e.type !== 'turn'
        ? { key: e.id, text: e.activity, link: null, finished: false, times: 1 }
        : null;
    if (!line) continue;
    const last = section.lines[section.lines.length - 1];
    // The same activity again and again is one line.
    if (last && !last.finished && !line.finished && last.text === line.text) last.times++;
    else section.lines.push(line);
  }
  return sections;
}

interface Part {
  name: string;
  seconds: number;
  color: string;
}

/** How long the agent's run took, or has taken so far. */
export const runSecondsOf = (run: LoopRun, now: number) => Math.max(0, ((run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.startedAt)) / 1000);

const runJobs = (loop: LoopView, run: LoopRun) => (loop.jobs ?? []).filter((j) => j.runId === run.id);

/** True while the run or a job it queued is still going. */
export const runGoing = (loop: LoopView, run: LoopRun, now: number) => !run.endedAt || runJobs(loop, run).some((j) => loopJobEnd(j, now) === null);

/** How long a run took with its jobs: from its start to the end of it or its last job, whichever is later. */
export function runSpanSeconds(loop: LoopView, run: LoopRun, now: number): number {
  let end = run.endedAt ? Date.parse(run.endedAt) : now;
  for (const j of runJobs(loop, run)) end = Math.max(end, loopJobEnd(j, now) ?? now);
  return Math.max(0, (end - Date.parse(run.startedAt)) / 1000);
}

/** What a run's jobs are doing now, when the agent is done with it: "Build", or Locked while queued. */
export function jobNow(loop: LoopView, run: LoopRun, now: number): string | null {
  const last = loopJobStretches(run, loop.jobs, now).at(-1);
  return last && Date.parse(last.to) >= now - 1000 ? last.name : null;
}

/**
 * What one run was doing, in order of time spent: the statuses it named, the one it's in now when
 * it's still going, and the rest of its time unnamed. A run with nothing to do is all that.
 */
export function runParts(loop: LoopView, run: LoopRun, now: number): [string, number][] {
  const total = runSecondsOf(run, now);
  const statuses: Record<string, number> = {};
  for (const [raw, s] of Object.entries(run.statusSeconds ?? {})) statuses[shownLoopStatus(raw)] = (statuses[shownLoopStatus(raw)] ?? 0) + s;
  const live = liveSeconds(loop, run, now);
  if (live !== null && loop.status) statuses[shownLoopStatus(loop.status.name)] = (statuses[shownLoopStatus(loop.status.name)] ?? 0) + live;
  const named = Object.values(statuses).reduce((a, b) => a + b, 0);
  // Its jobs' time: what falls inside the run (while the agent was away) isn't unnamed.
  const start = Date.parse(run.startedAt);
  const end = run.endedAt ? Date.parse(run.endedAt) : now;
  let inside = 0;
  for (const s of loopJobStretches(run, loop.jobs, now)) {
    const from = Date.parse(s.from);
    const to = Date.parse(s.to);
    statuses[s.name] = (statuses[s.name] ?? 0) + (to - from) / 1000;
    inside += Math.max(0, Math.min(to, end) - Math.max(from, start)) / 1000;
  }
  const parts = Object.entries(statuses).sort((a, b) => b[1] - a[1]);
  const unnamed = total - named - inside;
  if (unnamed > 1) parts.push([run.idle && named === 0 ? LOOP_STATUS_DEFAULT : UNNAMED, unnamed]);
  return parts;
}

/** Statuses under this share of the time fold into "more" under the bar. */
const SMALL_SHARE = 2;

/** The bar's gap between stretches, and a stretch's least width (styles.css .am-shares, .am-share). */
const SHARE_GAP = 2;
const SHARE_MIN = 3;

/**
 * Where stretch i's middle ends up in a bar this wide, as flex lays it out once it has grown: the
 * gaps and the smallest stretches' least width put it off from its share of the time.
 */
function stretchMiddle(grows: number[], i: number, width: number): number {
  const widths = grows.map(() => 0);
  const fixed = new Set<number>();
  for (;;) {
    const free = width - SHARE_GAP * (grows.length - 1) - fixed.size * SHARE_MIN;
    const sum = grows.reduce((t, g, j) => (fixed.has(j) ? t : t + g), 0) || 1;
    let more = false;
    grows.forEach((g, j) => {
      if (fixed.has(j)) return;
      widths[j] = (free * g) / sum;
      if (widths[j]! < SHARE_MIN) {
        fixed.add(j);
        more = true;
      }
    });
    if (!more) break;
  }
  fixed.forEach((j) => (widths[j] = SHARE_MIN));
  return widths.slice(0, i).reduce((t, w) => t + w + SHARE_GAP, 0) + widths[i]! / 2;
}

/** How wide the bar's callout is (styles.css .am-share-callout). */
const SHARE_CALLOUT_WIDTH = 240;

/**
 * A bar of shares, with a chip for each under it. Hovering a stretch, or its chip, grows it to at
 * least a fifth of the bar and shows a callout above it, as a run's bar does on the Runs tab.
 */
function Shares({ parts, label, note }: { parts: Part[]; label: string; note?: string }) {
  const [all, setAll] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const total = parts.reduce((sum, p) => sum + p.seconds, 0);
  if (total <= 0) return null;
  const percent = (p: Part) => (p.seconds / total) * 100;
  const big = parts.filter((p) => percent(p) >= SMALL_SHARE || p.name === UNNAMED);
  const small = parts.length - big.length;
  const shown = all || small <= 1 ? parts : big;
  const grow = (p: Part) => Math.max(p.seconds, p.name === hover ? total * 0.2 : 0);
  const grown = parts.reduce((sum, p) => sum + grow(p), 0);
  const i = parts.findIndex((p) => p.name === hover);
  const hovered = i >= 0 ? parts[i]! : null;
  // The callout stays inside the bar; its pointer moves to stay over the stretch.
  const center = hovered ? ((parts.slice(0, i).reduce((sum, p) => sum + grow(p), 0) + grow(hovered) / 2) / grown) * 100 : 0;
  const rowWidth = box.current?.offsetWidth ?? 0;
  const at = hovered && rowWidth ? stretchMiddle(parts.map(grow), i, rowWidth) : (center / 100) * rowWidth;
  const half = SHARE_CALLOUT_WIDTH / 2;
  const left = rowWidth > SHARE_CALLOUT_WIDTH ? Math.min(Math.max(at, half), rowWidth - half) : at;
  return (
    <div>
      <div className="am-shares-wrap" ref={box} onMouseLeave={() => setHover(null)}>
        {hovered && (
          <div
            className="am-run-callout am-share-callout"
            style={{ width: SHARE_CALLOUT_WIDTH, left: rowWidth ? `${left}px` : `${center}%`, ['--am-callout-color' as string]: hovered.color, ['--am-pointer-dx' as string]: `${at - left}px` }}
            role="status"
          >
            <div className="am-run-callout-head">
              <span className="am-share-dot" style={{ background: hovered.color }} aria-hidden />
              <strong>{hovered.name}</strong>
              <span className="am-run-callout-time">
                {percent(hovered).toFixed(1)}% · {formatHours(hovered.seconds / 3600)}
              </span>
            </div>
            {note && <div className="am-run-callout-note">{note}</div>}
          </div>
        )}
        <div className="am-shares" data-hovering={hovered ? true : undefined} role="img" aria-label={`${label}: ${parts.map((p) => `${p.name} ${Math.round(percent(p))}%`).join(', ')}`}>
          {parts.map((p) => (
            <span key={p.name} className="am-share" data-hover={p.name === hover || undefined} onMouseEnter={() => setHover(p.name)} style={{ flexGrow: grow(p), background: p.color }}>
              {percent(p) >= 4 || p.name === hover ? `${Math.round(percent(p))}%` : ''}
            </span>
          ))}
        </div>
      </div>
      <div className="am-share-legend">
        {shown.map((p) => (
          <span key={p.name} className="am-share-item" data-hover={p.name === hover || undefined} onMouseEnter={() => setHover(p.name)} onMouseLeave={() => setHover(null)}>
            <span className="am-share-dot" style={{ background: p.color }} aria-hidden />
            <span>{p.name}</span>
            <span className="am-share-pct">{percent(p) < 1 ? '<1' : Math.round(percent(p))}%</span>
          </span>
        ))}
        {small > 1 && (
          <UnstyledButton className="am-share-item am-share-more" onClick={() => setAll((a) => !a)} aria-expanded={all}>
            {all ? 'Fewer' : `+${small} more`}
          </UnstyledButton>
        )}
      </div>
    </div>
  );
}

export interface LoopsTotals {
  days: number;
  /** The loops that ran in the period. */
  totals: LoopTotals[];
  /** Seconds in each status, across the loops. */
  byStatus: Record<string, number>;
  /** The named statuses, most hours first. */
  names: string[];
  colorOf: (name: string) => string;
  /** The busiest loop's seconds in runs. */
  longest: number;
}

/** Every loop's totals over the period, and each status's color (statusColor). */
export function loopsTotals(loops: LoopView[], days: number, now: number): LoopsTotals {
  const totals = loops.map((l) => loopTotals(l, days, now)).filter((t) => t.runs > 0 || t.runSeconds > 0);
  const byStatus: Record<string, number> = {};
  for (const t of totals) for (const [name, seconds] of Object.entries(t.statuses)) byStatus[name] = (byStatus[name] ?? 0) + seconds;
  const names = Object.keys(byStatus)
    .filter((n) => n !== UNNAMED)
    .sort((a, b) => byStatus[b]! - byStatus[a]!);
  return { days, totals, byStatus, names, colorOf: statusColor, longest: Math.max(1, ...totals.map((t) => t.runSeconds)) };
}

export function LoopMetrics({ all, period, onDays }: { all: LoopsTotals; period: TaskPeriod; onDays: (value: string) => void }) {
  const { totals, byStatus, names, colorOf } = all;
  const statusParts: Part[] = [...names, ...(byStatus[UNNAMED] ? [UNNAMED] : [])].map((name) => ({ name, seconds: byStatus[name]!, color: colorOf(name) }));

  return (
    <Paper withBorder radius="md" p="md" mb="md" component="section" aria-label="What the runs were doing">
      <div className="am-loop-metrics-head">
        <Anchor component={Link} to="/reporting?period=10080&view=loops" state={{ flash: ['loops'] }} size="xs" mr="auto">
          What loops cost, with their sub-agents, by model
        </Anchor>
        <TaskPeriodPicker period={period} onChange={onDays} />
      </div>
      {period.days > LIMITS.loopDaysKept && (
        <Text size="xs" c="dimmed" mb="xs">
          Loops keep their totals for {LIMITS.loopDaysKept} days: this counts those.
        </Text>
      )}
      {totals.length === 0 ? (
        <Text size="sm" c="dimmed">
          No runs in the last {period.text}.
        </Text>
      ) : (
        <Shares parts={statusParts} label="What the runs were doing" note={`Of all loops' run time in the last ${period.text}`} />
      )}
    </Paper>
  );
}

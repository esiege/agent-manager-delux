// A project's lead loop and the work it hands out, at the top of the Loops tab, as a flow: the lead
// on the left, a ribbon to each of the project's other loops as wide as the time that loop ran in the
// period the tab's chart shows, in the colors of its statuses then; each loop with what it's doing
// now; and from each loop a ribbon as wide as the effort points of the tasks it owns (its tasks' Loop:
// line, from the Tasks tab) on to where they stand: to do, in progress, blocked, or done. Both sides
// go by the period of the tab's chart: its runs then, and its tasks added, started, changed or done
// then, as the Tasks tab counts them.
// Folded (always, on each visit to the tab: the cards come first) it's "Dispatch":
// the map in small (out from the lead's square in the loops' status colors, fanned to each loop,
// gathered by where the tasks stand), a line on what's routed, and the lead's latest update: the
// line its last run ended with, which its run guidance (leadNote) asks to say how the loops are doing. Open, the ribbons from the
// lead all leave from inside its box: their bundle is squeezed there to fit, and fans out to the loops.
// Hovering a ribbon shows a callout, as the status bar above does: from the lead, the status, its time
// and share; on from a loop, its tasks in that state, the biggest first. A click on a ribbon on from a
// loop, or on a state's box, opens the Tasks tab filtered to them: the project, the loop, the status and the period.

import { LIMITS, LOOP_MODELS, formatQueue, loopQueues, loopWords, offQueueTask, openCount, pointsText, queuedStatus, queuedTasks, type LoopRun, type LoopView, type QueuedTask, type TaskQueue, type TaskSummary, type TasksResponse } from '@agent-manager-delux/shared';
import { Badge, Group, Paper, Text, UnstyledButton } from '@mantine/core';
import { IconCrown } from '@tabler/icons-react';
import { useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../lib/api';
import { loopTotals, runGoing, runSections, runSpanSeconds, UNNAMED } from './LoopMetrics';
import { formatHours } from '../lib/reporting';
import { tasksBoardPath, touchedIn } from '../lib/tasks';
import { usePolling } from '../lib/usePolling';
import { RelativeTime } from './Time';

/** The board changes slowly next to the loops: every two minutes is enough. */
const TASKS_POLL_MS = 120_000;
/** A loop's row: its panel, and some air above and below it. */
const ROW_H = 82;
/** The widest a ribbon gets: a row's height, less some air. */
const MAX_RIBBON = ROW_H - 16;
/** The ribbons out of the lead's box keep this far from its top and bottom edges, clear of its rounded corners. */
const NODE_INSET = 12;
/** A loop idle in this share of today's runs (with a few runs behind it) could take more work. */
const IDLE_SHARE = 0.5;
const IDLE_MIN_RUNS = 4;

const loadTasks = (signal: AbortSignal) => api.tasks(signal);
const fold = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
const shown = (l: Pick<LoopView, 'name' | 'title'>) => l.title?.trim() || l.name;
const modelLabel = (l: LoopView) => {
  const m = l.runSettings?.model;
  return m ? (LOOP_MODELS.find((x) => x.value === m)?.label ?? m) : null;
};

export interface LoopLook {
  label: string;
  color: string;
  /** Nothing runs it now: paused, or its session is gone. */
  still: boolean;
  /** What its run going now is doing, and since when (ms), as its card's ring says. */
  doing?: { name: string; since: number } | null;
}

interface Row {
  loop: LoopView;
  /** The open tasks queued for it, in order (Loop.queue). */
  queued: QueuedTask[];
  /** The task its last run was on, when that isn't in its queue. */
  off: string | null;
  /** Its tasks by where they stand, counted, and by their effort points. */
  q: TaskQueue;
  pts: TaskQueue;
  /** Its tasks in each state, the most points first. */
  lists: Record<StateKey, TaskSummary[]>;
  runs: number;
  idle: number;
  /** Its time in runs over the chart's period, and that time by status, most first (unnamed time last). */
  seconds: number;
  statuses: [string, number][];
}

const idleMostRuns = (r: Row, still: boolean) => !still && r.runs >= IDLE_MIN_RUNS && r.idle / r.runs >= IDLE_SHARE;

/** The lead's latest update: the line its latest run that did something ended with, else its latest idle one's. */
function leadUpdate(lead: LoopView): { note: string; at: string } | null {
  const run = lead.runs.find((r) => r.note?.trim() && !r.idle) ?? lead.runs.find((r) => r.note?.trim());
  return run ? { note: run.note!.trim(), at: run.endedAt ?? run.startedAt } : null;
}

/** Mini map geometry: the lead's square on the left, each loop's dot in the middle, where its tasks stand on the right. */
const MINI_W = 216;
const MINI_H = 72;
/** The lead's square, its right edge where the strands leave it. */
const MINI_LEAD = 22;
const MINI_X0 = 2 + MINI_LEAD;
const MINI_XM = 112;
const MINI_X2 = MINI_W - 10;
/** Air between the states' bundles on the right, and how wide each state's bar is there. */
const MINI_GAP = 2;
const MINI_BAR = 3.5;

/** The panel's handle: a chevron in a ring, big enough to read as the thing to click. It points right folded, down open. */
function FoldIcon() {
  return (
    <svg className="am-dispatch-chevron" viewBox="0 0 34 34" width={34} height={34} aria-hidden>
      <circle cx={17} cy={17} r={15.5} className="am-dispatch-chevron-ring" />
      <path d="M10.5 14 L17 20.5 L23.5 14" className="am-dispatch-chevron-mark" />
    </svg>
  );
}

/**
 * The open map in small, for the folded panel: one bundle out of the lead fans out to a dot for each
 * loop, each strand as thick as the time that loop ran in the chart's period and split into the colors
 * of its statuses, as the open map's are; from the dots, strands as thick as the effort points of the
 * tasks each loop owns gather again on the right by where those tasks stand (to do, in progress,
 * blocked, done in the period), each split by state.
 */
function MiniDispatch({ rows, look, colorOf }: { rows: Row[]; look: (l: LoopView) => LoopLook; colorOf: (name: string) => string }) {
  const n = rows.length;
  const slot = n > 1 ? (MINI_H - 8) / (n - 1) : 0;
  const dots = rows.map((_, i) => (n > 1 ? 4 + i * slot : MINI_H / 2));
  // At its dot a strand narrows to fit its slot.
  const neck = (w: number) => (n > 1 ? Math.min(w, slot * 0.7) : w);
  const c1 = (MINI_X0 + MINI_XM) / 2;
  const c2 = (MINI_XM + MINI_X2) / 2;

  // Left: the bundle out of the lead's square, centered on it, a strand a loop by its time in runs, a piece a status. By the
  // square root of the time, so the busiest loop doesn't leave the rest as threads; no runs keeps a hairline.
  const roots = rows.map((r) => Math.sqrt(r.seconds));
  const scaleIn = Math.min(6 / Math.max(1, ...roots), (MINI_LEAD - 3) / (roots.reduce((a, b) => a + b, 0) || 1));
  const inWidths = roots.map((v) => Math.max(0.8, v * scaleIn));
  const span = inWidths.reduce((a, b) => a + b, 0);
  let at = MINI_H / 2 - span / 2;
  const fans = rows.map((r, i) => {
    const w = inWidths[i]!;
    const e = neck(w);
    const s0 = at;
    at += w;
    const cy = dots[i]!;
    const parts = r.seconds > 0 ? r.statuses.map(([name, sec]) => ({ name, w: (sec / r.seconds) * w })) : [{ name: '', w }];
    let a = s0;
    let b = cy - e / 2;
    const bands = parts.map((pc, k) => {
      const a0 = a;
      const b0 = b;
      a += pc.w;
      b += (pc.w / w) * e;
      return { key: `${k}-${pc.name}`, name: pc.name, d: `M${MINI_X0} ${a0} C${c1} ${a0} ${c1} ${b0} ${MINI_XM} ${b0} L${MINI_XM} ${b} C${c1} ${b} ${c1} ${a} ${MINI_X0} ${a} Z` };
    });
    return { bands };
  });

  // Right: by effort points, each loop's strand its pieces, one a state; a loop with tasks but no points keeps a hairline to its dot.
  const totals = rows.map((r) => tasksOf(r.pts));
  const scale = Math.min(7 / Math.max(1, ...totals), 20 / (totals.reduce((a, b) => a + b, 0) || 1));
  const pieces = rows.map((r) => STATES.map((st) => (r.q[st.key] ? Math.max(0.8, r.pts[st.key] * scale) : 0)));
  const widths = pieces.map((p) => p.reduce((a, b) => a + b, 0) || 0.8);
  const necks = widths.map(neck);

  // Right: each state's bundle as thick as the pieces into it, the states stacked and centered together.
  const bands = STATES.map((_, k) => pieces.reduce((t, p) => t + p[k]!, 0));
  const shownStates = STATES.map((st, k) => ({ key: st.key, k, band: bands[k]! })).filter((st) => st.band > 0);
  const stack = shownStates.reduce((t, st) => t + st.band, 0) + MINI_GAP * Math.max(0, shownStates.length - 1);
  let top = MINI_H / 2 - stack / 2;
  const into = new Map<number, number>();
  const bars = shownStates.map((st) => {
    into.set(st.k, top);
    const bar = { key: st.key, y: top, h: st.band };
    top += st.band + MINI_GAP;
    return bar;
  });
  const gathers = rows.flatMap((_, i) => {
    const w = widths[i]!;
    const e = necks[i]!;
    let from = dots[i]! - e / 2;
    return STATES.flatMap((st, k) => {
      const piece = pieces[i]![k]!;
      if (!piece) return [];
      const a0 = from;
      from += (piece / w) * e;
      const b0 = into.get(k)!;
      into.set(k, b0 + piece);
      return [{ key: `${i}-${st.key}`, state: st.key, d: `M${MINI_XM} ${a0} C${c2} ${a0} ${c2} ${b0} ${MINI_X2} ${b0} L${MINI_X2} ${b0 + piece} C${c2} ${b0 + piece} ${c2} ${from} ${MINI_XM} ${from} Z` }];
    });
  });

  return (
    <span className="am-dispatch-mini">
      <svg className="am-dispatch-mini-map" viewBox={`0 0 ${MINI_W} ${MINI_H}`} aria-hidden>
        {gathers.map((g) => (
          <path key={g.key} d={g.d} className={`am-dispatch-out am-lead-out-${g.state}`} />
        ))}
        {bars.map((b) => (
          <rect key={b.key} x={MINI_X2} y={b.y} width={MINI_BAR} height={Math.max(b.h, 1.5)} rx={1} className={`am-lead-out-${b.key}`} />
        ))}
        {rows.map((r, i) => {
          const tone = look(r.loop).still ? 'still' : 'go';
          return (
            <g key={r.loop.id}>
              {fans[i]!.bands.map((b) => (
                <path key={b.key} d={b.d} className={`am-dispatch-band am-dispatch-${tone}`} style={{ fill: b.name ? colorOf(b.name) : 'var(--am-series-other)' }} />
              ))}
            </g>
          );
        })}
        {rows.map((r, i) => {
          const still = look(r.loop).still;
          const hungry = idleMostRuns(r, still);
          return <circle key={r.loop.id} cx={MINI_XM} cy={dots[i]} r={2.4} className={`am-dispatch-end am-dispatch-${still ? 'still' : 'go'}${hungry ? ' am-dispatch-hungry' : ''}`} />;
        })}
        <rect className="am-dispatch-source" x={MINI_X0 - MINI_LEAD} y={MINI_H / 2 - MINI_LEAD / 2} width={MINI_LEAD} height={MINI_LEAD} rx={3} />
      </svg>
    </span>
  );
}

/** "42s", "12m 04s", "3h 12m". */
function took(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** Where a loop's tasks stand, top to bottom on the right of the map. */
const STATES = [
  { key: 'new', label: 'To do' },
  { key: 'doing', label: 'In progress' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'done', label: 'Done' },
] as const;
type StateKey = (typeof STATES)[number]['key'];
/** Each state's color, as its ribbons and bar have it (styles.css .am-lead-out-*). */
const STATE_COLOR: Record<StateKey, string> = {
  new: 'var(--am-series-other)',
  doing: 'var(--mantine-color-blue-filled)',
  blocked: 'var(--mantine-color-orange-filled)',
  done: 'var(--mantine-color-teal-filled)',
};
/** How wide a ribbon's callout is, and how many of its tasks it lists. */
const TIP_W = 280;
const TIP_TASKS = 4;

/** What the pointer is on: a status in a ribbon from the lead, or a state in a ribbon on from a loop; and where (px in the map). */
type TipOn = ({ side: 'in'; name: string } | { side: 'out'; key: StateKey }) & { i: number };
type Tip = TipOn & { x: number; y: number };

const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '0%');
/** A state's box is at least this tall, for its words; and this much air between boxes. */
const STATE_MIN_H = 44;
const STATE_GAP = 14;

const tasksOf = (q: TaskQueue) => q.new + q.doing + q.blocked + q.done;

/** The statuses a run went through, in order, as its card's timeline has them (unnamed time left out). */
function runStatuses(loop: LoopView, run: LoopRun, now: number): { name: string; ms: number; to: number }[] {
  return runSections(loop, run, [], now)
    .filter((x) => x.name !== UNNAMED)
    .map((x) => ({ name: x.name, ms: x.to - x.from, to: x.to }));
}

/**
 * What a loop is in now and what it was in before. Running: its status now, and the one before it
 * in this run (or the last of the run before). Between runs: idle since its last run ended, and the
 * status that run ended in. Paused or stopped: that, and the status its last run ended in.
 */
function nowAndBefore(loop: LoopView, look: LoopLook, now: number): { current: { name: string; ms: number | null; idle?: boolean }; before: { name: string; ms: number } | null } {
  const [last, prior] = loop.runs;
  const lastOf = (run: LoopRun | undefined) => (run ? (runStatuses(loop, run, now).at(-1) ?? null) : null);
  if (look.doing) {
    const doing = look.doing;
    const earlier = last ? runStatuses(loop, last, now).filter((x) => x.name !== doing.name && x.to <= doing.since + 1000) : [];
    return { current: { name: doing.name, ms: now - doing.since }, before: earlier.at(-1) ?? lastOf(prior) };
  }
  if (look.still) return { current: { name: look.label, ms: null }, before: lastOf(last) };
  // A run going that hasn't named what it's doing yet.
  if (last && runGoing(loop, last, now)) return { current: { name: 'Running', ms: now - Date.parse(last.startedAt) }, before: lastOf(last) ?? lastOf(prior) };
  const end = last ? Date.parse(last.startedAt) + runSpanSeconds(loop, last, now) * 1000 : null;
  return { current: { name: 'Idle', ms: end ? now - end : null, idle: true }, before: lastOf(last) };
}

/** A loop's panel lines under its name: its status now, the one before, and its tasks by state. */
function LoopLines({ row, look, now, colorOf }: { row: Row; look: LoopLook; now: number; colorOf: (name: string) => string }) {
  const { current, before } = nowAndBefore(row.loop, look, now);
  const hungry = current.idle && idleMostRuns(row, look.still);
  const q = row.q;
  const p = row.pts;
  return (
    <>
      <Group gap={5} wrap="nowrap" justify="center" className="am-lead-line" title={hungry ? `Idle in ${row.idle} of ${row.runs} runs today` : undefined}>
        <span className={current.idle ? 'am-lead-doing-dot am-lead-idle-dot' : 'am-lead-doing-dot'} style={current.idle || look.still || current.name === 'Running' ? undefined : { background: colorOf(current.name) }} aria-hidden />
        <Text size="xs" lh={1.3} fw={600} c={hungry ? 'orange' : current.idle ? 'dimmed' : undefined} truncate="end">
          {current.name}
          {current.ms !== null ? ` · ${took(current.ms / 1000)}` : ''}
        </Text>
      </Group>
      {before && (
        <Group gap={5} wrap="nowrap" justify="center" className="am-lead-line">
          <Text size="xs" lh={1.3} c="dimmed" truncate="end">
            before
          </Text>
          <span className="am-lead-doing-dot am-lead-dot-small" style={{ background: colorOf(before.name) }} aria-hidden />
          <Text size="xs" lh={1.3} c="dimmed" truncate="end">
            {before.name} · {took(before.ms / 1000)}
          </Text>
        </Group>
      )}
      <div className="am-lead-counts" title={`Effort points (tasks): ${STATES.map((st) => `${p[st.key]} (${q[st.key]}) ${st.label.toLowerCase()}`).join(', ')}`}>
        {STATES.map((st) => (
          <span key={st.key} className={`am-lead-count am-lead-count-${st.key}`} data-zero={q[st.key] === 0 || undefined}>
            {p[st.key]}
            <span className="am-lead-count-label"> {st.label.toLowerCase()}</span>
          </span>
        ))}
        {(row.loop.queue !== undefined || row.queued.length > 0) && <QueueSlots queued={row.queued} off={row.off} />}
      </div>
    </>
  );
}

/** On a phone, in the ribbon's place: a loop's time in the period, as long as its share of the busiest loop's, in its statuses' colors. */
function TimeBar({ row, most, colorOf }: { row: Row; most: number; colorOf: (name: string) => string }) {
  const top = row.statuses.filter(([name]) => name !== UNNAMED).slice(0, 3);
  return (
    <div className="am-lead-time">
      <div className="am-lead-time-track" aria-hidden>
        {row.statuses.map(([name, sec]) => (
          <span key={name} style={{ width: `${(sec / Math.max(1, most)) * 100}%`, background: colorOf(name) }} />
        ))}
      </div>
      <Text size="xs" c="dimmed" lh={1.3}>
        {row.seconds > 0 ? `Ran ${formatHours(row.seconds / 3600)}` : 'No runs'}
        {top.length > 0 && `: ${top.map(([name, sec]) => `${name} ${share(sec, row.seconds)}`).join(', ')}`}
      </Text>
    </div>
  );
}

/** A loop's queue as its slots: a task in each (orange when blocked), the places left to fill hollow. */
function QueueSlots({ queued, off }: { queued: readonly QueuedTask[]; off: string | null }) {
  const open = Math.max(0, LIMITS.loopQueue - queued.length);
  const said = queued.map((t) => `${t.key}${t.status === 'new' ? '' : ` (${queuedStatus(t)})`}`).join(', ');
  const title =
    (queued.length ? `Queue: ${said}${open ? `; ${open} to fill` : ''}` : 'Queue empty: the lead fills it') +
    (off ? `. Its last run was on ${off}, outside its queue` : '');
  return (
    <span className="am-lead-queue" title={title}>
      {Array.from({ length: Math.max(LIMITS.loopQueue, queued.length) }, (_, i) => {
        const t = queued[i];
        return <span key={i} className="am-lead-queue-slot" data-state={!t ? 'empty' : t.staleHours !== undefined ? 'stale' : t.status} aria-hidden />;
      })}
      {off && <span className="am-lead-queue-off" aria-hidden>!</span>}
      <span className="am-lead-count-label">
        {' '}
        {queued.length}/{Math.max(LIMITS.loopQueue, queued.length)} queued
      </span>
    </span>
  );
}

/**
 * A ribbon's callout, over the pointer, as the status bar above draws them. From the lead: a status,
 * its share of the loop's run time and how long, and the loop's part of all the loops' time in it.
 * On from a loop: a state, its points and tasks, their share, and its tasks, the most points first.
 */
function RibbonTip({ tip, row, rows, mapW, period, colorOf }: { tip: Tip; row: Row; rows: Row[]; mapW: number; period: string; colorOf: (name: string) => string }) {
  const name = shown(row.loop);
  const half = TIP_W / 2;
  const left = mapW > TIP_W ? Math.min(Math.max(tip.x, half), mapW - half) : tip.x;
  const color = tip.side === 'in' ? (tip.name ? colorOf(tip.name) : 'var(--am-series-other)') : STATE_COLOR[tip.key];
  let body;
  if (tip.side === 'in') {
    const sec = row.statuses.find(([n]) => n === tip.name)?.[1] ?? 0;
    const all = rows.reduce((t, r) => t + (r.statuses.find(([n]) => n === tip.name)?.[1] ?? 0), 0);
    body = tip.name ? (
      <>
        <div className="am-run-callout-head">
          <span className="am-share-dot" style={{ background: color }} aria-hidden />
          <strong>{tip.name}</strong>
          <span className="am-run-callout-time">
            {share(sec, row.seconds)} · {formatHours(sec / 3600)}
          </span>
        </div>
        <div className="am-run-callout-line">
          of {name}'s run time in the last {period} ({formatHours(row.seconds / 3600)})
        </div>
        {all > sec && (
          <div className="am-run-callout-note">
            {share(sec, all)} of the loops' {tip.name} time ({formatHours(all / 3600)})
          </div>
        )}
      </>
    ) : (
      <div className="am-run-callout-head">
        <strong>{name}</strong>
        <span className="am-run-callout-time">no runs in the last {period}</span>
      </div>
    );
  } else {
    const st = STATES.find((x) => x.key === tip.key)!;
    const pts = row.pts[tip.key];
    const count = row.q[tip.key];
    const allPts = rows.reduce((t, r) => t + r.pts[tip.key], 0);
    const list = row.lists[tip.key];
    body = (
      <>
        <div className="am-run-callout-head">
          <span className="am-share-dot" style={{ background: color }} aria-hidden />
          <strong>
            {name} · {st.label}
          </strong>
          <span className="am-run-callout-time">
            {pts} pts ({count} {count === 1 ? 'task' : 'tasks'})
          </span>
        </div>
        <div className="am-run-callout-note">
          {share(pts, tasksOf(row.pts))} of its points · {share(pts, allPts)} of all {st.label.toLowerCase()}
        </div>
        {list.slice(0, TIP_TASKS).map((t) => (
          <div key={t.id} className="am-run-callout-line">
            <span className="am-lead-tip-key">{t.key}</span> {t.points ? `${t.points} pts` : 'no pts'} · {t.title}
          </div>
        ))}
        {list.length > TIP_TASKS && <div className="am-run-callout-note">and {list.length - TIP_TASKS} more</div>}
        <div className="am-run-callout-note">Click to see them on the Tasks tab</div>
      </>
    );
  }
  return (
    <div className="am-lead-tip-at" style={{ left: `${left}px`, top: `${tip.y - 6}px` }} aria-hidden>
      <div className="am-run-callout am-lead-tip" style={{ width: TIP_W, ['--am-callout-color' as string]: color, ['--am-pointer-dx' as string]: `${tip.x - left}px` }}>
        {body}
      </div>
    </div>
  );
}

/** A loop's own badge, when its line under the name doesn't already say it. */
const QUIET_LABELS = new Set(['Running', 'Waiting', 'Working']);

export function LeadMap({
  project,
  lead,
  loops,
  now,
  look,
  colorOf,
  days,
  periodText,
  periodValue,
  onOpen,
}: {
  project: string;
  lead: LoopView;
  loops: LoopView[];
  now: number;
  /** The period of the tab's chart, in days: the time the ribbons from the lead show, and the tasks the ribbons on from the loops do. */
  days: number;
  /** It after "in the last": "7 days", "hour". */
  periodText: string;
  /** The period as the URL has it ("30", "1h"): the Tasks tab's links keep it. */
  periodValue: string;
  look: (l: LoopView) => LoopLook;
  /** The color of each status, as the cards draw them. */
  colorOf: (name: string) => string;
  onOpen: (id: string) => void;
}) {
  const { data } = usePolling<TasksResponse>('tasks', loadTasks, { intervalMs: TASKS_POLL_MS });
  const [hover, setHover] = useState<number | null>(null);
  const [hoverState, setHoverState] = useState<StateKey | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const navigate = useNavigate();
  /** The Tasks tab, filtered to what was clicked: one loop's tasks in a state, or every loop's. */
  const openTasks = (status: StateKey, loop?: LoopView) => navigate(tasksBoardPath({ project, loop: loop?.name ?? null, status, period: periodValue }));
  const mapRef = useRef<HTMLDivElement>(null);
  const [mapW, setMapW] = useState(0);
  const point = (e: MouseEvent, at: TipOn) => {
    const box = mapRef.current?.getBoundingClientRect();
    if (!box) return;
    setMapW(box.width);
    setTip({ ...at, x: e.clientX - box.left, y: e.clientY - box.top });
  };
  const [open, setOpen] = useState(false);
  const mapId = useId();
  // The lead's box, measured: the ribbons out of it are squeezed to leave from inside it.
  const nodeRef = useRef<HTMLButtonElement>(null);
  const [nodeH, setNodeH] = useState(0);
  useLayoutEffect(() => {
    const el = nodeRef.current;
    if (!el) return;
    const measure = () => setNodeH(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);
  const toggle = () => setOpen((o) => !o);
  const today = new Date(now).toISOString().slice(0, 10);

  const { rows, own, total, done, totalPts, donePts } = useMemo(() => {
    // The project's tasks touched in the period (added, started, changed, or done in it), as the Tasks tab counts them.
    const since = now - days * 86_400_000;
    const projectTasks = (data?.tasks ?? []).filter((t) => fold(t.project) === fold(project));
    const tasks = projectTasks.filter((t) => touchedIn(t, { since, now }));
    const q = loopQueues(loops, tasks, since);
    // Effort points: a task not estimated yet counts 0.
    const pq = loopQueues(loops, tasks, since, (t) => t.points ?? 0);
    // Each loop's tasks by state, matched to it as loopQueues does, for the ribbons' callouts.
    const owner = new Map<string, string>();
    for (const l of loops) for (const n of [l.name, l.title]) if (n?.trim()) owner.set(loopWords(n), l.name);
    const lists = new Map<string, Record<StateKey, TaskSummary[]>>(loops.map((l) => [l.name, { new: [], doing: [], blocked: [], done: [] }]));
    for (const t of tasks) {
      const name = t.loop ? owner.get(loopWords(t.loop)) : undefined;
      const state: StateKey | null = t.status === 'done' ? (t.doneAt && Date.parse(t.doneAt) >= since ? 'done' : null) : t.status === 'new' || t.status === 'doing' || t.status === 'blocked' ? t.status : null;
      if (name && state) lists.get(name)![state].push(t);
    }
    for (const byState of lists.values()) for (const list of Object.values(byState)) list.sort((a, b) => (b.points ?? 0) - (a.points ?? 0));
    const rows: Row[] = loops
      .filter((l) => l.id !== lead.id)
      .map((l) => {
        const t = loopTotals(l, days, now);
        const statuses = Object.entries(t.statuses)
          .filter(([, sec]) => sec > 0)
          .sort((a, b) => Number(a[0] === UNNAMED) - Number(b[0] === UNNAMED) || b[1] - a[1]);
        const queued = queuedTasks(l.queue, projectTasks, now);
        return { loop: l, queued, off: l.queue === undefined ? null : (offQueueTask(l.runs.slice(0, 1), queued, projectTasks)?.key ?? null), q: q.byLoop.get(l.name)!, pts: pq.byLoop.get(l.name)!, lists: lists.get(l.name)!, runs: l.days?.[today]?.runs ?? 0, idle: l.days?.[today]?.idleRuns ?? 0, seconds: t.runSeconds, statuses };
      })
      // The most work first; those nothing runs go last.
      .sort(
        (a, b) =>
          Number(look(a.loop).still) - Number(look(b.loop).still) ||
          openCount(b.pts) - openCount(a.pts) ||
          openCount(b.q) - openCount(a.q) ||
          shown(a.loop).localeCompare(shown(b.loop)),
      );
    // Only what the loops own: tasks with no owner, or one that's none of the loops, aren't shown.
    const all = [...q.byLoop.values()];
    const allPts = [...pq.byLoop.values()];
    return {
      rows,
      own: q.byLoop.get(lead.name)!,
      total: all.reduce((n, x) => n + openCount(x), 0),
      done: all.reduce((n, x) => n + x.done, 0),
      totalPts: allPts.reduce((n, x) => n + openCount(x), 0),
      donePts: allPts.reduce((n, x) => n + x.done, 0),
    };
  }, [data, project, loops, lead, now, today, look, days]);
  const period = periodText;

  const H = Math.max(rows.length, 1) * ROW_H;
  // Out to where its tasks stand: their effort points (the folded map's as well).
  const totals = rows.map((r) => tasksOf(r.pts));
  const most = Math.max(1, ...totals);
  const sum = totals.reduce((a, b) => a + b, 0) || 1;
  const scale = Math.min(MAX_RIBBON / most, (H * 0.8) / sum);
  // Each loop's ribbon is its pieces, one a state; tasks with no points yet keep a hairline.
  const pieces = rows.map((r) => STATES.map((st) => (r.q[st.key] ? Math.max(1.5, r.pts[st.key] * scale) : 0)));
  const widths = pieces.map((p) => p.reduce((a, b) => a + b, 0) || 1.5);
  // The states' boxes on the right: each as tall as the ribbons into it (or STATE_MIN_H), centered together.
  const bands = STATES.map((_, k) => pieces.reduce((n, p) => n + p[k]!, 0));
  const shownStates = STATES.map((st, k) => ({ ...st, k, band: bands[k]!, count: rows.reduce((n, r) => n + r.q[st.key], 0), points: rows.reduce((n, r) => n + r.pts[st.key], 0) })).filter((st) => st.count > 0);
  const boxes = shownStates.map((st) => Math.max(STATE_MIN_H, st.band));
  const stack = boxes.reduce((a, b) => a + b, 0) + STATE_GAP * Math.max(0, boxes.length - 1);
  // The map is as tall as the loops' rows, the states' boxes or the lead's box, whichever is most; the rows are centered in it.
  const HR = Math.max(H, stack, nodeH);
  const rowMid = (i: number) => (HR - H) / 2 + i * ROW_H + ROW_H / 2;
  let top = Math.max(0, (HR - stack) / 2);
  const states = shownStates.map((st, j) => {
    const box = { ...st, top, height: boxes[j]!, bandTop: top + (boxes[j]! - st.band) / 2 };
    top += boxes[j]! + STATE_GAP;
    return box;
  });

  // In from the lead: each loop's time in runs over the period, a piece for each status it was in.
  const hours = rows.map((r) => r.seconds);
  const scaleIn = Math.min(MAX_RIBBON / Math.max(1, ...hours), (H * 0.8) / (hours.reduce((a, b) => a + b, 0) || 1));
  const inPieces = rows.map((r) => r.statuses.map(([name, sec]) => ({ name, sec, w: sec * scaleIn })));
  const inWidths = inPieces.map((p) => p.reduce((a, b) => a + b.w, 0) || 1.5);
  const inSpan = inWidths.reduce((a, b) => a + b, 0);
  // At the lead the loops' ribbons stack into one bundle, squeezed to fit inside its box, clear of its
  // rounded corners (until it's measured, not at all); at each loop its ribbon is full width, centered on its row.
  const squeeze = nodeH > 0 ? Math.min(1, Math.max(8, nodeH - 2 * NODE_INSET) / (inSpan || 1)) : 1;
  const ins = rows.flatMap((r, i) => {
    const s0 = HR / 2 - (inSpan * squeeze) / 2 + inWidths.slice(0, i).reduce((a, b) => a + b, 0) * squeeze;
    const t0 = rowMid(i) - inWidths[i]! / 2;
    const parts = inPieces[i]!.length ? inPieces[i]! : [{ name: '', sec: 0, w: 1.5 }];
    let off = 0;
    return parts.map((pc) => {
      const a = s0 + off * squeeze;
      const b = t0 + off;
      off += pc.w;
      return {
        i,
        key: `${r.loop.id}-${pc.name}`,
        name: pc.name,
        d: `M0 ${a} C55 ${a} 45 ${b} 100 ${b} L100 ${b + pc.w} C45 ${b + pc.w} 55 ${a + pc.w * squeeze} 0 ${a + pc.w * squeeze} Z`,
      };
    });
  });
  const allSeconds = hours.reduce((a, b) => a + b, 0);
  // The ribbons out: from each loop's row, its pieces stacked in the states' order, into each state's band, in the loops' order.
  const into = new Map(states.map((st) => [st.key, st.bandTop]));
  const outs = rows.flatMap((r, i) => {
    let from = rowMid(i) - widths[i]! / 2;
    return STATES.flatMap((st, k) => {
      const w = pieces[i]![k]!;
      if (!w) return [];
      const a0 = from;
      from += w;
      const b0 = into.get(st.key)!;
      into.set(st.key, b0 + w);
      return [{ i, key: st.key as StateKey, d: `M0 ${a0} C55 ${a0} 45 ${b0} 100 ${b0} L100 ${b0 + w} C45 ${b0 + w} 55 ${from} 0 ${from} Z` }];
    });
  });
  const leadLook = look(lead);
  const leadRuns = lead.days?.[today];
  const update = leadUpdate(lead);

  return (
    <Paper withBorder radius="md" p="md" mb="md" className="am-lead" component="section" aria-label={`Dispatch: ${project}'s lead loop and the work it hands out`}>
      <UnstyledButton className="am-dispatch-toggle" onClick={toggle} aria-expanded={open} aria-controls={mapId} data-open={open || undefined}>
        <FoldIcon />
        {!open && <MiniDispatch rows={rows} look={look} colorOf={colorOf} />}
        <div className="am-dispatch-text">
          <Group gap={8} align="baseline" wrap="nowrap">
            <Text fw={750} size="lg" className="am-dispatch-title">
              Dispatch
            </Text>
            <Text size="xs" c="dimmed" truncate="end">
              {project}
            </Text>
          </Group>
          {data ? (
            <>
              <Text size="sm" className="am-dispatch-line">
                <b>{shown(lead)}</b> routes <b>{pointsText(totalPts)}</b> ({total} open {total === 1 ? 'task' : 'tasks'}) to <b>{rows.length}</b> {rows.length === 1 ? 'loop' : 'loops'}{' '}
                <span style={{ whiteSpace: 'nowrap' }}>
                  · <b>{pointsText(donePts)}</b> ({done} {done === 1 ? 'task' : 'tasks'}) done
                </span>{' '}
                <span style={{ whiteSpace: 'nowrap' }}>in the last {period}</span>
              </Text>
              {update && (
                <Text size="sm" c="dimmed" className="am-dispatch-line am-dispatch-update" lineClamp={2} title={update.note}>
                  <RelativeTime iso={update.at} inherit />: {update.note}
                </Text>
              )}
            </>
          ) : (
            <Text size="sm" c="dimmed">
              Reading the board…
            </Text>
          )}
        </div>
        <Text size="xs" c="dimmed" className="am-dispatch-hint">
          {open ? 'Fold it' : 'Open the map'}
        </Text>
      </UnstyledButton>
      {open && (
      <div id={mapId} style={{ marginTop: 'var(--mantine-spacing-md)' }}>
      <div className="am-lead-map" ref={mapRef} style={{ ['--am-lead-h' as string]: `${HR}px` }}>
        {tip && rows[tip.i] && <RibbonTip tip={tip} row={rows[tip.i]!} rows={rows} mapW={mapW} period={period} colorOf={colorOf} />}
        <div className="am-lead-node-wrap">
          <UnstyledButton ref={nodeRef} className="am-lead-node" onClick={() => onOpen(lead.id)} aria-label={`Open ${shown(lead)}'s card`}>
            <Group gap={6} wrap="nowrap">
              <IconCrown size={16} className="am-lead-crown" aria-hidden />
              <Text fw={600} truncate="end">
                {shown(lead)}
              </Text>
            </Group>
            <Group gap={4} mt={6} wrap="wrap">
              <Badge size="sm" variant="filled" color="indigo" tt="none">
                Lead
              </Badge>
              <Badge size="sm" variant="light" color={leadLook.color} tt="none">
                {leadLook.label}
              </Badge>
              {modelLabel(lead) && (
                <Badge size="sm" variant="outline" color="gray" tt="none">
                  {modelLabel(lead)}
                </Badge>
              )}
            </Group>
            {leadRuns && (
              <Text size="xs" c="dimmed" mt={6}>
                Today {leadRuns.runs} runs, {leadRuns.idleRuns} idle
              </Text>
            )}
            {data && (
              <Text size="xs" mt={6} className="am-lead-node-sum">
                Its loops ran <b>{formatHours(allSeconds / 3600)}</b> in the last {period}
              </Text>
            )}
            {data && (
              <Text size="xs" mt={4} c={openCount(own) ? 'orange' : 'dimmed'}>
                {openCount(own) ? `Still holds ${formatQueue(own)}: a lead hands these out` : 'Holds no tasks of its own'}
              </Text>
            )}
          </UnstyledButton>
        </div>
        <div className="am-lead-in">
        <svg className="am-lead-ribbons" viewBox={`0 0 100 ${HR}`} preserveAspectRatio="none" aria-hidden>
          {ins.map((o) => (
            <path
              key={o.key}
              d={o.d}
              className={`am-lead-ribbon${look(rows[o.i]!.loop).still ? ' am-lead-ribbon-still' : ''}${hover === o.i || (tip?.side === 'in' && tip.i === o.i && tip.name === o.name) ? ' am-lead-ribbon-hot' : ''}`}
              style={o.name ? { fill: colorOf(o.name) } : undefined}
              vectorEffect="non-scaling-stroke"
              onMouseMove={(e) => point(e, { side: 'in', i: o.i, name: o.name })}
              onMouseLeave={() => setTip(null)}
            />
          ))}
        </svg>
        </div>
        <div className="am-lead-rows">
          {rows.map((r, i) => {
            const enter = () => setHover(i);
            const leave = () => setHover(null);
            const l = r.loop;
            const lk = look(l);
            return (
              <UnstyledButton key={l.id} className={`am-lead-row${lk.still ? ' am-lead-row-still' : ''}`} onClick={() => onOpen(l.id)} onMouseEnter={enter} onMouseLeave={leave} onFocus={enter} onBlur={leave} aria-label={`Open ${shown(l)}'s card`}>
                <div className="am-lead-row-name">
                  <Group gap={6} wrap="nowrap" justify="center">
                    <Text size="sm" lh={1.3} fw={600} truncate="end">
                      {shown(l)}
                    </Text>
                    {!QUIET_LABELS.has(lk.label) ? (
                      <Badge size="xs" variant="light" color={lk.color} tt="none" style={{ flexShrink: 0 }}>
                        {lk.label}
                      </Badge>
                    ) : null}
                  </Group>
                  <LoopLines row={r} look={lk} now={now} colorOf={colorOf} />
                  <TimeBar row={r} most={Math.max(...hours)} colorOf={colorOf} />
                </div>
              </UnstyledButton>
            );
          })}
        </div>
        <svg className="am-lead-ribbons am-lead-ribbons-out" viewBox={`0 0 100 ${HR}`} preserveAspectRatio="none" aria-hidden>
          {outs.map((o) => (
            <path
              key={`${o.i}-${o.key}`}
              d={o.d}
              className={`am-lead-out am-lead-out-${o.key}${hover === o.i || hoverState === o.key || (tip?.side === 'out' && tip.i === o.i && tip.key === o.key) ? ' am-lead-ribbon-hot' : ''}`}
              vectorEffect="non-scaling-stroke"
              onMouseMove={(e) => point(e, { side: 'out', i: o.i, key: o.key })}
              onMouseLeave={() => setTip(null)}
              onClick={() => openTasks(o.key, rows[o.i]!.loop)}
            />
          ))}
        </svg>
        <div className="am-lead-states">
          {states.map((st) => (
            <UnstyledButton
              key={st.key}
              className={`am-lead-state am-lead-state-${st.key}`}
              style={{ ['--am-state-top' as string]: `${st.top}px`, ['--am-state-h' as string]: `${st.height}px` }}
              onMouseEnter={() => setHoverState(st.key)}
              onMouseLeave={() => setHoverState(null)}
              onFocus={() => setHoverState(st.key)}
              onBlur={() => setHoverState(null)}
              onClick={() => openTasks(st.key)}
              aria-label={`${st.label}: ${st.count} ${st.count === 1 ? 'task' : 'tasks'}, on the Tasks tab`}
            >
              <span className="am-lead-state-bar" style={{ top: `${st.bandTop - st.top}px`, height: `${Math.max(3, st.band)}px` }} aria-hidden />
              <div className="am-lead-state-text">
                <Text size="sm" fw={600} lh={1.2} style={{ whiteSpace: 'nowrap' }} title={`${pointsText(st.points)} in ${st.count} ${st.count === 1 ? 'task' : 'tasks'}`}>
                  {st.points} pts{' '}
                  <Text span size="xs" c="dimmed" fw={400}>
                    ({st.count} {st.count === 1 ? 'task' : 'tasks'})
                  </Text>
                </Text>
                <Text size="xs" c="dimmed" lh={1.2} style={{ whiteSpace: 'nowrap' }}>
                  {st.label}
                </Text>
              </div>
            </UnstyledButton>
          ))}
        </div>
      </div>
      </div>
      )}
    </Paper>
  );
}

// A project's lead loop and the work it hands out, at the top of the Loops tab, as a flow: the lead
// on the left, a ribbon to each of the project's other loops as wide as the time that loop ran in the
// period the tab's chart shows, in the colors of its statuses then; each loop with what it's doing
// now; and from each loop a ribbon as wide as the effort points of the tasks it owns (its tasks' Loop:
// line, from the Tasks tab) on to where they stand: to do, in progress, blocked, or done in 24 hours.
// Folded (always, on each visit to the tab: the cards come first) it's "Dispatch":
// the map in small (out from the lead, fanned to each loop, gathered by where the tasks stand), and
// two lines on what's moving and what's stuck.

import { LOOP_MODELS, formatQueue, loopQueues, openCount, pointsText, type LoopRun, type LoopView, type TaskQueue, type TasksResponse } from '@agent-manager-delux/shared';
import { Badge, Group, Paper, Text, UnstyledButton } from '@mantine/core';
import { IconCrown } from '@tabler/icons-react';
import { useId, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { METRIC_PERIODS, loopTotals, runGoing, runSections, runSpanSeconds, UNNAMED } from './LoopMetrics';
import { formatHours } from '../lib/reporting';
import { usePolling } from '../lib/usePolling';

/** The board changes slowly next to the loops: every two minutes is enough. */
const TASKS_POLL_MS = 120_000;
/** A loop's row: its panel, and some air above and below it. */
const ROW_H = 82;
/** The widest a ribbon gets: a row's height, less some air. */
const MAX_RIBBON = ROW_H - 16;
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
  /** Its tasks by where they stand, counted, and by their effort points. */
  q: TaskQueue;
  pts: TaskQueue;
  runs: number;
  idle: number;
  /** Its time in runs over the chart's period, and that time by status, most first (unnamed time last). */
  seconds: number;
  statuses: [string, number][];
}

const idleMostRuns = (r: Row, still: boolean) => !still && r.runs >= IDLE_MIN_RUNS && r.idle / r.runs >= IDLE_SHARE;
const listed = (names: string[]) => (names.length <= 2 ? names.join(' and ') : `${names.length} loops`);

/** Mini map geometry: the lead's node on the left, each loop's dot in the middle, where its tasks stand on the right. */
const MINI_W = 216;
const MINI_H = 72;
const MINI_X0 = 18;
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
 * loop, as thick as the effort points of the tasks it owns, and gathers again on the right by where those tasks stand
 * (to do, in progress, blocked, done in 24 h), each strand split by state as the open map's ribbons are.
 */
function MiniDispatch({ rows, look }: { rows: Row[]; look: (l: LoopView) => LoopLook }) {
  const n = rows.length;
  const totals = rows.map((r) => tasksOf(r.pts));
  const most = Math.max(1, ...totals);
  const sum = totals.reduce((a, b) => a + b, 0) || 1;
  const scale = Math.min(7 / most, 20 / sum);
  // Each loop's strand is its pieces, one a state, by effort points; a loop with no tasks keeps a hairline to its dot.
  const pieces = rows.map((r) => STATES.map((st) => (r.q[st.key] ? Math.max(0.8, r.pts[st.key] * scale) : 0)));
  const widths = pieces.map((p) => p.reduce((a, b) => a + b, 0) || 0.8);
  const slot = n > 1 ? (MINI_H - 8) / (n - 1) : 0;
  const dots = rows.map((_, i) => (n > 1 ? 4 + i * slot : MINI_H / 2));
  // At its dot a strand narrows to fit its slot.
  const necks = widths.map((w) => (n > 1 ? Math.min(w, slot * 0.7) : w));
  const c1 = (MINI_X0 + MINI_XM) / 2;
  const c2 = (MINI_XM + MINI_X2) / 2;

  // Left: the bundle out of the lead, centered on it.
  const span = widths.reduce((a, b) => a + b, 0);
  let at = MINI_H / 2 - span / 2;
  const fans = rows.map((r, i) => {
    const s0 = at;
    at += widths[i]!;
    const cy = dots[i]!;
    const e = necks[i]!;
    return {
      band: `M${MINI_X0} ${s0} C${c1} ${s0} ${c1} ${cy - e / 2} ${MINI_XM} ${cy - e / 2} L${MINI_XM} ${cy + e / 2} C${c1} ${cy + e / 2} ${c1} ${at} ${MINI_X0} ${at} Z`,
      line: `M${MINI_X0} ${(s0 + at) / 2} C${c1} ${(s0 + at) / 2} ${c1} ${cy} ${MINI_XM} ${cy}`,
      thin: Math.min(widths[i]!, e),
    };
  });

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
        <circle className="am-dispatch-pulse" cx={MINI_X0 - 6} cy={MINI_H / 2} r={11} />
        {gathers.map((g) => (
          <path key={g.key} d={g.d} className={`am-dispatch-out am-lead-out-${g.state}`} />
        ))}
        {bars.map((b) => (
          <rect key={b.key} x={MINI_X2} y={b.y} width={MINI_BAR} height={Math.max(b.h, 1.5)} rx={1} className={`am-lead-out-${b.key}`} />
        ))}
        {rows.map((r, i) => {
          const still = look(r.loop).still;
          const tone = still ? 'still' : 'go';
          const f = fans[i]!;
          return (
            <g key={r.loop.id}>
              <path d={f.band} className={`am-dispatch-band am-dispatch-${tone}`} />
              {tone === 'go' && f.thin >= 2.2 && <path d={f.line} className="am-dispatch-flow" style={{ strokeWidth: f.thin * 0.55, animationDelay: `${-((i * 0.37) % 2.4)}s` }} />}
            </g>
          );
        })}
        {rows.map((r, i) => {
          const still = look(r.loop).still;
          const hungry = idleMostRuns(r, still);
          return <circle key={r.loop.id} cx={MINI_XM} cy={dots[i]} r={2.4} className={`am-dispatch-end am-dispatch-${still ? 'still' : 'go'}${hungry ? ' am-dispatch-hungry' : ''}`} />;
        })}
        <circle className="am-dispatch-source" cx={MINI_X0 - 6} cy={MINI_H / 2} r={10.5} />
      </svg>
      <IconCrown size={13} stroke={2.2} className="am-dispatch-crown" aria-hidden />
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
  { key: 'done', label: 'Done in 24 h' },
] as const;
type StateKey = (typeof STATES)[number]['key'];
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
          </span>
        ))}
      </div>
    </>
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
  onOpen,
}: {
  project: string;
  lead: LoopView;
  loops: LoopView[];
  now: number;
  /** The period of the tab's chart, in days: the time the ribbons from the lead show. */
  days: number;
  look: (l: LoopView) => LoopLook;
  /** The color of each status, as the cards draw them. */
  colorOf: (name: string) => string;
  onOpen: (id: string) => void;
}) {
  const { data } = usePolling<TasksResponse>('tasks', loadTasks, { intervalMs: TASKS_POLL_MS });
  const [hover, setHover] = useState<number | null>(null);
  const [hoverState, setHoverState] = useState<StateKey | null>(null);
  const [open, setOpen] = useState(false);
  const mapId = useId();
  const toggle = () => setOpen((o) => !o);
  const today = new Date(now).toISOString().slice(0, 10);

  const { rows, own, total, done, totalPts, donePts } = useMemo(() => {
    const tasks = (data?.tasks ?? []).filter((t) => fold(t.project) === fold(project));
    const since = now - 86_400_000;
    const q = loopQueues(loops, tasks, since);
    // Effort points: a task not estimated yet counts 0.
    const pq = loopQueues(loops, tasks, since, (t) => t.points ?? 0);
    const rows: Row[] = loops
      .filter((l) => l.id !== lead.id)
      .map((l) => {
        const t = loopTotals(l, days, now);
        const statuses = Object.entries(t.statuses)
          .filter(([, sec]) => sec > 0)
          .sort((a, b) => Number(a[0] === UNNAMED) - Number(b[0] === UNNAMED) || b[1] - a[1]);
        return { loop: l, q: q.byLoop.get(l.name)!, pts: pq.byLoop.get(l.name)!, runs: l.days?.[today]?.runs ?? 0, idle: l.days?.[today]?.idleRuns ?? 0, seconds: t.runSeconds, statuses };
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
  const period = METRIC_PERIODS.find((p) => p.value === String(days))?.label ?? `${days} days`;

  const H = Math.max(rows.length, 1) * ROW_H;
  // In from the lead: each loop's time in runs over the period, a piece for each status it was in.
  const hours = rows.map((r) => r.seconds);
  const scaleIn = Math.min(MAX_RIBBON / Math.max(1, ...hours), (H * 0.8) / (hours.reduce((a, b) => a + b, 0) || 1));
  const inPieces = rows.map((r) => r.statuses.map(([name, sec]) => ({ name, sec, w: sec * scaleIn })));
  const inWidths = inPieces.map((p) => p.reduce((a, b) => a + b.w, 0) || 1.5);
  const inSpan = inWidths.reduce((a, b) => a + b, 0);
  const ins = rows.flatMap((r, i) => {
    // At the lead the loops' ribbons stack into one bundle; at each loop its ribbon is centered on its row.
    const s0 = H / 2 - inSpan / 2 + inWidths.slice(0, i).reduce((a, b) => a + b, 0);
    const t0 = i * ROW_H + ROW_H / 2 - inWidths[i]! / 2;
    const parts = inPieces[i]!.length ? inPieces[i]! : [{ name: '', sec: 0, w: 1.5 }];
    let off = 0;
    return parts.map((pc) => {
      const a = s0 + off;
      const b = t0 + off;
      off += pc.w;
      const share = r.seconds ? Math.round((pc.sec / r.seconds) * 100) : 0;
      return {
        i,
        key: `${r.loop.id}-${pc.name}`,
        name: pc.name,
        d: `M0 ${a} C55 ${a} 45 ${b} 100 ${b} L100 ${b + pc.w} C45 ${b + pc.w} 55 ${a + pc.w} 0 ${a + pc.w} Z`,
        title: pc.name ? `${shown(r.loop)}: ${pc.name}, ${took(pc.sec)} (${share}%)` : `${shown(r.loop)}: no runs in the last ${period}`,
      };
    });
  });
  const allSeconds = hours.reduce((a, b) => a + b, 0);
  // Out to where its tasks stand: their effort points, done in 24 h too (the folded map's as well).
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
  const HR = Math.max(H, stack);
  let top = Math.max(0, (HR - stack) / 2);
  const states = shownStates.map((st, j) => {
    const box = { ...st, top, height: boxes[j]!, bandTop: top + (boxes[j]! - st.band) / 2 };
    top += boxes[j]! + STATE_GAP;
    return box;
  });
  // The ribbons out: from each loop's row, its pieces stacked in the states' order, into each state's band, in the loops' order.
  const into = new Map(states.map((st) => [st.key, st.bandTop]));
  const outs = rows.flatMap((r, i) => {
    let from = i * ROW_H + ROW_H / 2 - widths[i]! / 2;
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
  const hungry = rows.filter((r) => idleMostRuns(r, look(r.loop).still)).map((r) => shown(r.loop));
  const stuck = [
    hungry.length ? `${listed(hungry)} ${hungry.length === 1 ? 'sits' : 'sit'} idle most runs` : '',
  ].filter(Boolean);

  return (
    <Paper withBorder radius="md" p="md" mb="md" className="am-lead" component="section" aria-label={`Dispatch: ${project}'s lead loop and the work it hands out`}>
      <UnstyledButton className="am-dispatch-toggle" onClick={toggle} aria-expanded={open} aria-controls={mapId} data-open={open || undefined}>
        <FoldIcon />
        {!open && <MiniDispatch rows={rows} look={look} />}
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
                  · <b>{pointsText(donePts)}</b> ({done} {done === 1 ? 'task' : 'tasks'}) done in 24 h
                </span>
              </Text>
              {stuck.length > 0 && (
                <Text size="sm" c="orange" className="am-dispatch-line">
                  {stuck.join(' · ')}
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
      <div id={mapId}>
      <Text size="sm" c="dimmed" mt="xs" mb="sm">
        From the lead, each ribbon is as wide as the time the loop ran in the last {period} (the chart's period above), in the colors of what it was doing; the number says how long. On from the loop, it's as wide as the effort points of the tasks it owns (by the task's Loop: line), open and done in 24 hours, to where they stand. A task with no points yet counts 0. Click a loop to open its card.
      </Text>
      <div className="am-lead-map" style={{ ['--am-lead-h' as string]: `${HR}px` }}>
        <div className="am-lead-node-wrap">
          <UnstyledButton className="am-lead-node" onClick={() => onOpen(lead.id)} aria-label={`Open ${shown(lead)}'s card`}>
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
        <svg className="am-lead-ribbons" viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" aria-hidden>
          {ins.map((o) => (
            <path
              key={o.key}
              d={o.d}
              className={`am-lead-ribbon${look(rows[o.i]!.loop).still ? ' am-lead-ribbon-still' : ''}${hover === o.i ? ' am-lead-ribbon-hot' : ''}`}
              style={o.name ? { fill: colorOf(o.name) } : undefined}
              vectorEffect="non-scaling-stroke"
            >
              <title>{o.title}</title>
            </path>
          ))}
        </svg>
        {/* Each ribbon's number, where it meets its loop: what its width stands for. */}
        {rows.map((r, i) => (
          <span
            key={r.loop.id}
            className={`am-lead-in-count${look(r.loop).still ? ' am-lead-in-count-still' : ''}${hover === i ? ' am-lead-in-count-hot' : ''}`}
            data-zero={r.seconds < 1 || undefined}
            style={{ top: `${((i * ROW_H + ROW_H / 2) / H) * 100}%` }}
            title={`${shown(r.loop)} ran ${took(r.seconds)} in the last ${period}${r.statuses.length ? `: ${r.statuses.slice(0, 4).map(([name, sec]) => `${name} ${took(sec)}`).join(', ')}` : ''}`}
          >
            {formatHours(r.seconds / 3600)}
          </span>
        ))}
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
              className={`am-lead-out am-lead-out-${o.key}${hover === o.i || hoverState === o.key ? ' am-lead-ribbon-hot' : ''}`}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <div className="am-lead-states">
          {states.map((st) => (
            <div
              key={st.key}
              className={`am-lead-state am-lead-state-${st.key}`}
              style={{ ['--am-state-top' as string]: `${st.top}px`, ['--am-state-h' as string]: `${st.height}px` }}
              onMouseEnter={() => setHoverState(st.key)}
              onMouseLeave={() => setHoverState(null)}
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
            </div>
          ))}
        </div>
      </div>
      </div>
      )}
    </Paper>
  );
}

// A project's lead loop and the work it hands out, at the top of the Loops tab: the lead on the
// left, a ribbon to each of the project's other loops as wide as the open tasks that loop owns (its
// tasks' Loop: line, from the Tasks tab), and each loop's queue, what it finished in the last 24
// hours and how much of today it sat idle. Tasks with no owner, or an owner that is none of the
// loops, wait on the lead: they show as dashed rows in orange. Folded (the default; opening it is
// remembered for that project on this browser) it's "Dispatch": the map in small, work flowing
// out from the lead, and two lines on what's moving and what's stuck.

import { LOOP_MODELS, formatQueue, loopQueues, openCount, type LoopView, type TaskQueue, type TasksResponse } from '@agent-manager-delux/shared';
import { Badge, Group, Paper, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { IconChevronDown, IconCrown } from '@tabler/icons-react';
import { useId, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { usePolling } from '../lib/usePolling';

/** The board changes slowly next to the loops: every two minutes is enough. */
const TASKS_POLL_MS = 120_000;
const ROW_H = 56;
/** The widest a ribbon gets: a row's height, less some air. */
const MAX_RIBBON = ROW_H - 16;
/** A loop idle in this share of today's runs (with a few runs behind it) could take more work. */
const IDLE_SHARE = 0.5;
const IDLE_MIN_RUNS = 4;

const loadTasks = (signal: AbortSignal) => api.tasks(signal);
const openKey = (project: string) => `am-lead-map-open-${project.trim().toLowerCase()}`;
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
}

type Row =
  | { kind: 'loop'; loop: LoopView; q: TaskQueue; runs: number; idle: number }
  | { kind: 'unowned'; q: TaskQueue }
  | { kind: 'stray'; q: TaskQueue; names: string[] };

const idleMostRuns = (r: Row, still: boolean) => r.kind === 'loop' && !still && r.runs >= IDLE_MIN_RUNS && r.idle / r.runs >= IDLE_SHARE;
const listed = (names: string[]) => (names.length <= 2 ? names.join(' and ') : `${names.length} loops`);

/** Mini map geometry: the lead's node on the left, a strand to each row's dot on the right. */
const MINI_W = 176;
const MINI_H = 72;
const MINI_X0 = 18;
const MINI_X1 = MINI_W - 8;

/** The map in small, for the folded panel: a strand from the lead to each loop as thick as its queue, work flowing along it. */
function MiniDispatch({ rows, counts, look }: { rows: Row[]; counts: number[]; look: (l: LoopView) => LoopLook }) {
  const n = rows.length;
  const most = Math.max(1, ...counts);
  const sum = counts.reduce((a, b) => a + b, 0) || 1;
  // Out of the lead's node the strands leave as one bundle, then fan out.
  const scale = Math.min(7 / most, 20 / sum);
  const widths = counts.map((c) => (c ? Math.max(1.2, c * scale) : 0.8));
  const slot = n > 1 ? (MINI_H - 8) / (n - 1) : 0;
  const span = widths.reduce((a, b) => a + b, 0);
  const mid = MINI_X0 + (MINI_X1 - MINI_X0) * 0.45;
  let at = MINI_H / 2 - span / 2;
  return (
    <span className="am-dispatch-mini">
      <svg className="am-dispatch-mini-map" viewBox={`0 0 ${MINI_W} ${MINI_H}`} aria-hidden>
        <circle className="am-dispatch-pulse" cx={MINI_X0 - 6} cy={MINI_H / 2} r={11} />
        {rows.map((r, i) => {
          const w = widths[i]!;
          const s0 = at;
          at += w;
          const cy = n > 1 ? 4 + i * slot : MINI_H / 2;
          // The strand narrows to fit its slot at the dot.
          const e = n > 1 ? Math.min(w, slot * 0.7) : w;
          const band = `M${MINI_X0} ${s0} C${mid} ${s0} ${mid} ${cy - e / 2} ${MINI_X1} ${cy - e / 2} L${MINI_X1} ${cy + e / 2} C${mid} ${cy + e / 2} ${mid} ${at} ${MINI_X0} ${at} Z`;
          const line = `M${MINI_X0} ${(s0 + at) / 2} C${mid} ${(s0 + at) / 2} ${mid} ${cy} ${MINI_X1} ${cy}`;
          const still = r.kind === 'loop' && look(r.loop).still;
          const tone = r.kind !== 'loop' ? 'wait' : still ? 'still' : 'go';
          const hungry = idleMostRuns(r, still);
          return (
            <g key={r.kind === 'loop' ? r.loop.id : r.kind}>
              <path d={band} className={`am-dispatch-band am-dispatch-${tone}`} />
              {tone === 'go' && Math.min(w, e) >= 2.2 && <path d={line} className="am-dispatch-flow" style={{ strokeWidth: Math.min(w, e) * 0.55, animationDelay: `${-((i * 0.37) % 2.4)}s` }} />}
              <circle cx={MINI_W - 4} cy={cy} r={2.4} className={`am-dispatch-end am-dispatch-${tone}${hungry ? ' am-dispatch-hungry' : ''}`} />
            </g>
          );
        })}
        <circle className="am-dispatch-source" cx={MINI_X0 - 6} cy={MINI_H / 2} r={10.5} />
      </svg>
      <IconCrown size={13} stroke={2.2} className="am-dispatch-crown" aria-hidden />
    </span>
  );
}

function sumQueues(qs: Iterable<TaskQueue>): TaskQueue {
  const out: TaskQueue = { new: 0, doing: 0, blocked: 0, done: 0 };
  for (const q of qs) for (const k of ['new', 'doing', 'blocked', 'done'] as const) out[k] += q[k];
  return out;
}

export function LeadMap({ project, lead, loops, now, look, onOpen }: { project: string; lead: LoopView; loops: LoopView[]; now: number; look: (l: LoopView) => LoopLook; onOpen: (id: string) => void }) {
  const { data } = usePolling<TasksResponse>('loops:lead-tasks', loadTasks, { intervalMs: TASKS_POLL_MS });
  const [hover, setHover] = useState<number | null>(null);
  const [open, setOpen] = useState(() => localStorage.getItem(openKey(project)) === '1');
  const mapId = useId();
  const toggle = () =>
    setOpen((o) => {
      if (o) localStorage.removeItem(openKey(project));
      else localStorage.setItem(openKey(project), '1');
      return !o;
    });
  const today = new Date(now).toISOString().slice(0, 10);

  const { rows, own, total, done } = useMemo(() => {
    const tasks = (data?.tasks ?? []).filter((t) => fold(t.project) === fold(project));
    const q = loopQueues(loops, tasks, now - 86_400_000);
    const workers: Row[] = loops
      .filter((l) => l.id !== lead.id)
      .map((l) => ({ kind: 'loop' as const, loop: l, q: q.byLoop.get(l.name)!, runs: l.days?.[today]?.runs ?? 0, idle: l.days?.[today]?.idleRuns ?? 0 }))
      // The busiest first; those nothing runs go last.
      .sort((a, b) => Number(look(a.loop).still) - Number(look(b.loop).still) || openCount(b.q) - openCount(a.q) || shown(a.loop).localeCompare(shown(b.loop)));
    const strays = [...q.strays].sort((a, b) => openCount(b[1]) - openCount(a[1]));
    const extra: Row[] = [
      ...(openCount(q.unowned) ? [{ kind: 'unowned' as const, q: q.unowned }] : []),
      ...(strays.length ? [{ kind: 'stray' as const, q: sumQueues(strays.map((s) => s[1])), names: strays.map(([n, sq]) => `"${n}": ${formatQueue(sq)}`) }] : []),
    ];
    const all = [...q.byLoop.values(), q.unowned, ...q.strays.values()];
    return { rows: [...workers, ...extra], own: q.byLoop.get(lead.name)!, total: all.reduce((n, x) => n + openCount(x), 0), done: all.reduce((n, x) => n + x.done, 0) };
  }, [data, project, loops, lead, now, today, look]);

  const H = Math.max(rows.length, 1) * ROW_H;
  const counts = rows.map((r) => openCount(r.q));
  const most = Math.max(1, ...counts);
  const sum = counts.reduce((a, b) => a + b, 0) || 1;
  const scale = Math.min(MAX_RIBBON / most, (H * 0.8) / sum);
  const widths = counts.map((c) => (c ? Math.max(3, c * scale) : 1.5));
  const span = widths.reduce((a, b) => a + b, 0);
  let at = H / 2 - span / 2;
  const leadLook = look(lead);
  const leadRuns = lead.days?.[today];
  const unowned = rows.find((r) => r.kind === 'unowned');
  const stray = rows.find((r) => r.kind === 'stray');
  const workers = rows.filter((r) => r.kind === 'loop');
  const hungry = workers.filter((r) => r.kind === 'loop' && idleMostRuns(r, look(r.loop).still)).map((r) => (r.kind === 'loop' ? shown(r.loop) : ''));
  const stuck = [
    unowned ? `${openCount(unowned.q)} need an owner` : '',
    stray ? `${openCount(stray.q)} name no loop` : '',
    hungry.length ? `${listed(hungry)} ${hungry.length === 1 ? 'sits' : 'sit'} idle most runs` : '',
  ].filter(Boolean);

  return (
    <Paper withBorder radius="md" p="md" mb="md" className="am-lead" component="section" aria-label={`Dispatch: ${project}'s lead loop and the work it hands out`}>
      <UnstyledButton className="am-dispatch-toggle" onClick={toggle} aria-expanded={open} aria-controls={mapId} data-open={open || undefined}>
        <IconChevronDown size={16} className="am-dispatch-chevron" aria-hidden />
        {!open && <MiniDispatch rows={rows} counts={counts} look={look} />}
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
                <b>{shown(lead)}</b> routes <b>{total}</b> open {total === 1 ? 'task' : 'tasks'} to <b>{workers.length}</b> {workers.length === 1 ? 'loop' : 'loops'}{' '}
                <span style={{ whiteSpace: 'nowrap' }}>
                  · <b>{done}</b> done in 24 h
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
        Each ribbon is as wide as the open tasks that loop owns, by the task's Loop: line. Click a loop to open its card.
      </Text>
      <div className="am-lead-map" style={{ ['--am-lead-h' as string]: `${H}px` }}>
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
              <Text size="xs" mt={4} c={openCount(own) ? 'orange' : 'dimmed'}>
                {openCount(own) ? `Still holds ${formatQueue(own)}: a lead hands these out` : 'Holds no tasks of its own'}
              </Text>
            )}
          </UnstyledButton>
        </div>
        <svg className="am-lead-ribbons" viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" aria-hidden>
          {rows.map((r, i) => {
            const w = widths[i]!;
            const s0 = at;
            at += w;
            const cy = i * ROW_H + ROW_H / 2;
            const t0 = cy - w / 2;
            const t1 = cy + w / 2;
            const d = `M0 ${s0} C55 ${s0} 45 ${t0} 100 ${t0} L100 ${t1} C45 ${t1} 55 ${at} 0 ${at} Z`;
            const waiting = r.kind !== 'loop';
            const still = r.kind === 'loop' && look(r.loop).still;
            return (
              <path
                key={r.kind === 'loop' ? r.loop.id : r.kind}
                d={d}
                className={`am-lead-ribbon${waiting ? ' am-lead-ribbon-wait' : ''}${still ? ' am-lead-ribbon-still' : ''}${hover === i ? ' am-lead-ribbon-hot' : ''}`}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
        <div className="am-lead-rows">
          {rows.map((r, i) => {
            const enter = () => setHover(i);
            const leave = () => setHover(null);
            if (r.kind !== 'loop') {
              const label = r.kind === 'unowned' ? 'No owner' : 'Owned by no loop';
              const why =
                r.kind === 'unowned'
                  ? 'No Loop: line, or "none". The lead gives each one an owner.'
                  : `Their Loop: line names none of ${project}'s loops (a stopped loop's name, or notes). The lead moves each one to a loop that runs.`;
              const row = (
                <div key={r.kind} className="am-lead-row am-lead-row-wait" onMouseEnter={enter} onMouseLeave={leave}>
                  <div className="am-lead-row-name">
                    <Text size="sm" fw={500} c="orange">
                      {label}
                    </Text>
                    <Text size="xs" c="dimmed" truncate="end">
                      {formatQueue(r.q)}
                    </Text>
                  </div>
                  <Text size="xs" c="dimmed" className="am-lead-row-why">
                    {r.kind === 'unowned' ? 'Waiting on the lead' : 'Waiting on the lead to move them'}
                  </Text>
                </div>
              );
              return (
                <Tooltip key={r.kind} label={r.kind === 'stray' ? [why, ...r.names.slice(0, 8), ...(r.names.length > 8 ? [`and ${r.names.length - 8} more`] : [])].join('\n') : why} multiline maw={360} style={{ whiteSpace: 'pre-line' }}>
                  {row}
                </Tooltip>
              );
            }
            const l = r.loop;
            const lk = look(l);
            const idleShare = r.runs ? r.idle / r.runs : 0;
            const idleHigh = !lk.still && r.runs >= IDLE_MIN_RUNS && idleShare >= IDLE_SHARE;
            return (
              <UnstyledButton key={l.id} className={`am-lead-row${lk.still ? ' am-lead-row-still' : ''}`} onClick={() => onOpen(l.id)} onMouseEnter={enter} onMouseLeave={leave} onFocus={enter} onBlur={leave} aria-label={`Open ${shown(l)}'s card`}>
                <div className="am-lead-row-name">
                  <Group gap={6} wrap="nowrap">
                    <Text size="sm" fw={500} truncate="end">
                      {shown(l)}
                    </Text>
                    {lk.still || lk.label !== 'Waiting' ? (
                      <Badge size="xs" variant="light" color={lk.color} tt="none" style={{ flexShrink: 0 }}>
                        {lk.label}
                      </Badge>
                    ) : null}
                  </Group>
                  <Text size="xs" c="dimmed" truncate="end">
                    {formatQueue(r.q)}
                    {r.q.done ? `, ${r.q.done} done in 24 h` : ''}
                  </Text>
                </div>
                <div className="am-lead-row-idle">
                  {r.runs ? (
                    <>
                      <div className="am-lead-idle-bar" aria-hidden>
                        <span style={{ width: `${100 - Math.round(idleShare * 100)}%` }} />
                      </div>
                      <Text size="xs" c={idleHigh ? 'orange' : 'dimmed'} style={{ whiteSpace: 'nowrap' }}>
                        {idleHigh ? `Idle in ${Math.round(idleShare * 100)}% of runs: give it work` : `${r.idle} of ${r.runs} runs idle today`}
                      </Text>
                    </>
                  ) : (
                    <Text size="xs" c="dimmed">
                      No runs today
                    </Text>
                  )}
                </div>
              </UnstyledButton>
            );
          })}
        </div>
      </div>
      </div>
      )}
    </Paper>
  );
}

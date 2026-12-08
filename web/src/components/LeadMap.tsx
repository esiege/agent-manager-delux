// A project's lead loop and the work it hands out, at the top of the Loops tab: the lead on the
// left, a ribbon to each of the project's other loops as wide as the open tasks that loop owns (its
// tasks' Loop: line, from the Tasks tab), and each loop's queue, what it finished in the last 24
// hours and how much of today it sat idle. Tasks with no owner, or an owner that is none of the
// loops, wait on the lead: they show as dashed rows in orange. It starts folded to its header and
// counts; opening it is remembered for that project on this browser.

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

  return (
    <Paper withBorder radius="md" p="md" mb="md" className="am-lead" component="section" aria-label={`${project}'s lead loop and the work it hands out`}>
      <UnstyledButton className="am-lead-toggle" onClick={toggle} aria-expanded={open} aria-controls={mapId}>
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <IconChevronDown size={16} style={{ transform: open ? undefined : 'rotate(-90deg)', transition: 'transform 150ms', flexShrink: 0 }} aria-hidden />
          <IconCrown size={16} className="am-lead-crown" style={{ flexShrink: 0 }} aria-hidden />
          <Text fw={600} truncate="end">
            {project}: the lead hands out the work
          </Text>
        </Group>
        <Group gap={6} wrap="wrap">
          <Badge variant="light" color="gray" tt="none">
            {total} open
          </Badge>
          <Badge variant="light" color="gray" tt="none">
            {done} done in 24 h
          </Badge>
          {unowned && (
            <Badge variant="light" color="orange" tt="none">
              {openCount(unowned.q)} with no owner
            </Badge>
          )}
          {stray && (
            <Badge variant="light" color="orange" tt="none">
              {openCount(stray.q)} owned by no loop
            </Badge>
          )}
        </Group>
      </UnstyledButton>
      {open && (
      <div id={mapId}>
      <Text size="sm" c="dimmed" mt={4} mb="sm" ml={44}>
        Each ribbon is as wide as the open tasks that loop owns, by the task's Loop: line. Click a loop to open its card.
      </Text>
      {!data && (
        <Text size="sm" c="dimmed" mb="xs">
          Loading the board…
        </Text>
      )}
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

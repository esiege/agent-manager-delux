// The Locks tab: every time a loop waited for a lock in the period (a job queued before it ran, or
// the loop saying Locked), what was running on the lock meanwhile, and the totals that show which
// loops are held up and which jobs hold them. The numbers come from shared/src/locks.ts.

import {
  LIMITS,
  LOCK_HISTORY_DAYS,
  LOOP_JOB_MAX_SECONDS,
  lockKey,
  lockProjectOf,
  summarizeLocks,
  type LockGroup,
  type LockHolderTotal,
  type LockLoopTotal,
  type LockRunning,
  type LocksResponse,
  type LockSummary,
  type LockTask,
  type LockTotal,
  type LockWait,
} from '@agent-manager-delux/shared';
import {
  ActionIcon,
  Alert,
  Anchor,
  Autocomplete,
  Badge,
  Box,
  Button,
  Checkbox,
  Group,
  Modal,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Textarea,
  Title,
  Tooltip,
} from '@mantine/core';
import { IconAlertTriangle, IconInfoCircle, IconLock, IconPencil } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { LockReviewButton } from '../components/LockReview';
import { PageHeader } from '../components/PageHeader';
import { SortTh, useTableSort } from '../components/SortTh';
import { TaskPeriodPicker } from '../components/TaskPeriodPicker';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { StackScroll } from '../components/StackScroll';
import { api } from '../lib/api';
import { formatHours } from '../lib/reporting';
import { parsePeriod, type TaskPeriod } from '../lib/taskMetrics';
import { taskPath } from '../lib/tasks';
import { formatStamp } from '../lib/time';
import { usePolling } from '../lib/usePolling';
import { useUrlState } from '../lib/urlState';

const POLL_MS = 60_000;
/** The period the tab opens on (TaskPeriodPicker's value): 7 days. */
const DEFAULT_PERIOD = '7';
const NUMERIC = { fontVariantNumeric: 'tabular-nums' } as const;
/** Waits shown in a lock's list before "Show all". */
const WAITS_SHOWN = 12;

/** "45 s", "12 min", "1.6 h", "18 h". */
function span(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  return formatHours(seconds / 3600);
}

const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '–');

const loopPath = (l: { loopId: string; project: string | null }) => `/loops?${new URLSearchParams({ ...(l.project ? { project: l.project } : {}), id: l.loopId })}`;

/** A lock's name, or for one no one named, the project's kind of job taken as its process: "TwistedVanworld · Build". */
function lockTitle(l: { name?: string | null; lock: string | null; project: string | null; job: string | null }): string {
  return l.name ?? l.lock ?? `${l.project ?? 'No project'} · ${l.job ?? 'Locked (the loop said)'}`;
}

/** A group of jobs as the queue left it: "TwistedVanworld · Build jobs", or the queue's name for it. */
function groupText(g: LockGroup): string {
  if (g.lock) return `jobs the queue calls "${g.lock}"`;
  return g.job ? `${g.project ?? 'No project'} · ${g.job} jobs` : `${g.project ?? 'No project'} · loops saying Locked`;
}

/** The jobs a lock is made of: "Build, Tests and Art jobs of TwistedVanworld". */
function groupsText(groups: LockGroup[]): string {
  const unnamed = groups.filter((g) => !g.lock);
  const projects = [...new Set(unnamed.map((g) => g.project))];
  if (groups.length > 1 && unnamed.length === groups.length && projects.length === 1) {
    const kinds = unnamed.map((g) => g.job ?? 'Locked');
    const list = kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}` : kinds[0];
    return `${list} jobs of ${projects[0] ?? 'no project'}`;
  }
  return groups.map(groupText).join('; ');
}

/** "T-12 the boss arena", linked to the task. */
function TaskRef({ task, project }: { task: LockTask; project: string | null }) {
  const title = task.title.length > 70 ? `${task.title.slice(0, 68)}…` : task.title;
  const tip =
    task.from === 'queue'
      ? 'The queue named this task when it queued the job.'
      : "The story the loop's session was on when it queued the job. A loop on several tasks at once may have queued it for another.";
  return (
    <Tooltip label={tip} multiline maw={320} openDelay={300}>
      <span>
        {task.key && project ? (
          <Anchor component={Link} to={taskPath(project, task.key)} inherit fw={600}>
            {task.key}
          </Anchor>
        ) : task.key ? (
          <Text span inherit fw={600}>
            {task.key}
          </Text>
        ) : null}
        {title && `${task.key ? ' ' : ''}${title}`}
      </span>
    </Tooltip>
  );
}

function holderName(h: { loop: string; job: string }): string {
  return `${h.loop} · ${h.job}`;
}

function Stat({ label, value, note }: { label: string; value: string; note?: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Text size="sm" c="dimmed">
        {label}
      </Text>
      <Text fz={30} fw={650} lh={1.25} style={NUMERIC}>
        {value}
      </Text>
      <Text size="xs" c="dimmed" mih={18} component="div">
        {note}
      </Text>
    </Paper>
  );
}

function Section({ title, about, children }: { title: string; about?: ReactNode; children: ReactNode }) {
  return (
    <Box component="section" aria-label={title} mt="xl">
      <Title order={2} size="h4" mb={4}>
        {title}
      </Title>
      {about && (
        <Text size="sm" c="dimmed" mb="sm">
          {about}
        </Text>
      )}
      {children}
    </Box>
  );
}

/** One row of a meter list: a name over its bar, the figure at the end, and a line of detail under it. */
function MeterRow({ name, seconds, max, detail, muted, tip }: { name: ReactNode; seconds: number; max: number; detail?: ReactNode; muted?: boolean; tip: string }) {
  const width = max > 0 ? Math.max(0.5, (seconds / max) * 100) : 0;
  return (
    <div className="am-lock-row">
      <div className="am-lock-row-head">
        <Text size="sm" fw={550} component="div" className="am-lock-row-name">
          {name}
        </Text>
        <Text size="sm" fw={650} style={NUMERIC}>
          {span(seconds)}
        </Text>
      </div>
      <Tooltip label={tip} openDelay={150}>
        <div className="am-lock-track" tabIndex={0} aria-label={tip}>
          <div className={muted ? 'am-lock-bar am-lock-bar-muted' : 'am-lock-bar'} style={{ width: `${width}%` }} />
        </div>
      </Tooltip>
      {detail && (
        <Text size="xs" c="dimmed" mt={2} component="div">
          {detail}
        </Text>
      )}
    </div>
  );
}

/** "Task loop 10.5 h, Media Loop 6.3 h and 2 more". */
function heldList(items: { loop: string; seconds: number }[], most = 3): string {
  const shown = items.slice(0, most).map((x) => `${x.loop} ${span(x.seconds)}`);
  const more = items.length - most;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

function Bottlenecks({ summary }: { summary: LockSummary }) {
  const rows = summary.holders.slice(0, 10);
  const max = Math.max(rows[0]?.seconds ?? 0, summary.unheld);
  if (rows.length === 0 && summary.unheld === 0) return <Text size="sm" c="dimmed">Nothing held a loop up in this period.</Text>;
  return (
    <Stack gap="sm">
      {rows.map((h: LockHolderTotal) => (
        <MeterRow
          key={h.key}
          name={
            <Anchor component={Link} to={loopPath({ loopId: h.loopId, project: null })} inherit c="var(--mantine-color-text)">
              {holderName(h)}
            </Anchor>
          }
          seconds={h.seconds}
          max={max}
          tip={`${holderName(h)} held others up ${span(h.seconds)}: ${share(h.seconds, summary.seconds)} of all the wait time`}
          detail={
            <>
              Held up {heldList(h.heldUp)} · {h.waits} {h.waits === 1 ? 'wait' : 'waits'}
              {h.tasks[0] && (
                <>
                  {' · mostly for '}
                  <TaskRef task={h.tasks[0]} project={h.tasks[0].project} />
                </>
              )}
              {h.unendedSeconds >= 60 && (
                <Text span size="xs" c="orange">
                  {' '}
                  · {span(h.unendedSeconds)} of it from jobs that never said they ended
                </Text>
              )}
            </>
          }
        />
      ))}
      {summary.unheld >= 60 && (
        <MeterRow
          name="Nothing reported running"
          seconds={summary.unheld}
          max={max}
          muted
          tip={`Nothing that reports was running on the lock for ${span(summary.unheld)} of the waits`}
          detail="The lock was held by something that doesn't report its jobs: the person, a tool, or a job queued without agentctl."
        />
      )}
    </Stack>
  );
}

function HeldUp({ summary, since, periodText }: { summary: LockSummary; since: number; periodText: string }) {
  // Loops with no wait known one by one: Locked only by their days, or only jobs that never ran (under What the numbers miss).
  const rows = summary.loops.filter((l) => l.waits > 0);
  const max = rows[0]?.heldUpSeconds ?? 0;
  if (rows.length === 0) return <Text size="sm" c="dimmed">No loop waited for a lock in this period.</Text>;
  return (
    <Stack gap="sm">
      {rows.map((l: LockLoopTotal) => {
        const partial = l.historySince && Date.parse(l.historySince) > since;
        const top = l.heldBy[0];
        return (
          <MeterRow
            key={l.id}
            name={
              <Anchor component={Link} to={loopPath({ loopId: l.id, project: l.project })} inherit c="var(--mantine-color-text)">
                {l.name}
                {!l.project ? null : (
                  <Text span size="xs" c="dimmed" fw={400}>
                    {' '}
                    {l.project}
                  </Text>
                )}
              </Anchor>
            }
            seconds={l.heldUpSeconds}
            max={max}
            tip={`${l.name} waited for a lock ${span(l.heldUpSeconds)} of the last ${periodText}`}
            detail={
              <>
                {l.waits} {l.waits === 1 ? 'wait' : 'waits'}
                {l.waits > 0 && ` · longest ${span(l.longest)}`}
                {top && ` · mostly behind ${holderName(top)}`}
                {l.neverStarted > 0 && (
                  <Text span size="xs" c="orange">
                    {' '}
                    · {l.neverStarted} {l.neverStarted === 1 ? 'job' : 'jobs'} never ran
                  </Text>
                )}
                {partial && (
                  <Tooltip
                    multiline
                    maw={320}
                    label={`Its waits are known one by one since ${formatStamp(l.historySince)}. The Loops tab counts ${span(l.lockedSeconds)} Locked in the period, by day, with jobs that never ran at up to 6 hours each.`}
                  >
                    <Text span size="xs" c="dimmed" style={{ textDecoration: 'underline dotted', textUnderlineOffset: 3 }}>
                      {' '}
                      · since {formatStamp(l.historySince)}
                    </Text>
                  </Tooltip>
                )}
              </>
            }
          />
        );
      })}
    </Stack>
  );
}

/** The chart's columns for a period: a minute each up to 15 minutes, then 5 or 15 minutes, an hour, 6 hours, a day, a week. */
function whenStep(days: number): { ms: number; unit: string } {
  const minutes = days * 1440;
  const [step, unit] =
    minutes <= 15 + 1e-6
      ? [1, 'minute']
      : minutes <= 60 + 1e-6
        ? [5, '5 minutes']
        : minutes <= 360 + 1e-6
          ? [15, '15 minutes']
          : days <= 2 + 1e-9
            ? [60, 'hour']
            : days <= 7 + 1e-9
              ? [360, '6 hours']
              : days <= 31 + 1e-9
                ? [1440, 'day']
                : [10_080, 'week'];
  return { ms: (step as number) * 60_000, unit: unit as string };
}

/** Wait time per part of the period (whenStep): when the locks are busiest. */
function When({ waits, since, now, days }: { waits: LockWait[]; since: number; now: number; days: number }) {
  const { ms: step, unit } = whenStep(days);
  const count = Math.max(1, Math.ceil((now - since) / step - 1e-9));
  const buckets = Array.from({ length: count }, (_, i) => ({ from: since + i * step, to: Math.min(now, since + (i + 1) * step), seconds: 0, loops: new Set<string>() }));
  for (const w of waits) {
    const from = Math.max(Date.parse(w.from), since);
    const to = Date.parse(w.to);
    for (const b of buckets) {
      const overlap = Math.min(to, b.to) - Math.max(from, b.from);
      if (overlap > 0) {
        b.seconds += overlap / 1000;
        b.loops.add(w.loop);
      }
    }
  }
  const max = Math.max(...buckets.map((b) => b.seconds), 0);
  if (max === 0) return null;
  return (
    <Paper withBorder radius="md" p="md">
      <Group justify="space-between" mb={6}>
        <Text size="sm" fw={550}>
          Wait time per {unit}
        </Text>
        <Text size="xs" c="dimmed" style={NUMERIC}>
          Most: {span(max)}
        </Text>
      </Group>
      <div className="am-lock-columns" role="list" aria-label={`Wait time per ${unit}`}>
        {buckets.map((b) => {
          const tip = `${span(b.seconds)} waiting, ${formatStamp(new Date(b.from).toISOString())} to ${formatStamp(new Date(b.to).toISOString())}${b.loops.size ? `: ${[...b.loops].join(', ')}` : ''}`;
          return (
            <Tooltip key={b.from} label={tip} openDelay={100} multiline maw={320}>
              <div className="am-lock-column" role="listitem" tabIndex={0} aria-label={tip}>
                <div className="am-lock-column-bar" style={{ height: `${(b.seconds / max) * 100}%` }} />
              </div>
            </Tooltip>
          );
        })}
      </div>
      <Group justify="space-between" mt={4}>
        <Text size="xs" c="dimmed">
          {formatStamp(new Date(since).toISOString())}
        </Text>
        <Text size="xs" c="dimmed">
          Now
        </Text>
      </Group>
    </Paper>
  );
}

/** A wait's holders, each loop's jobs of one name together: "Level loop · Build 58 min, Bot loop · Tests 4 min". */
function holdersText(w: LockWait, most = 2): string {
  if (w.holders.length === 0) return w.unheld > 0 ? 'Nothing reported running' : '–';
  const grouped = new Map<string, { loop: string; job: string; seconds: number; unended: boolean }>();
  for (const h of w.holders) {
    const key = `${h.loopId}\u0000${h.job}`;
    const g = grouped.get(key) ?? { loop: h.loop, job: h.job, seconds: 0, unended: false };
    g.seconds += h.seconds;
    g.unended ||= Boolean(h.unended);
    grouped.set(key, g);
  }
  const list = [...grouped.values()].sort((a, b) => b.seconds - a.seconds);
  const names = list.slice(0, most).map((h) => `${holderName(h)} ${span(h.seconds)}${h.unended ? ' (never said it ended)' : ''}`);
  return list.length > most ? `${names.join(', ')} and ${list.length - most} more` : names.join(', ');
}

function WaitsTable({ waits }: { waits: LockWait[] }) {
  const [all, setAll] = useState(false);
  const { rows: sorted, sort } = useTableSort(waits, {
    got: (w) => Date.parse(w.to),
    loop: (w) => w.loop,
    job: (w) => w.job ?? 'Locked (the loop said)',
    task: (w) => (w.task ? (w.task.key ?? w.task.title) : null),
    waited: (w) => w.seconds,
    holders: (w) => (w.holders.length ? holdersText(w) : null),
  });
  const shown = all ? sorted : sorted.slice(0, WAITS_SHOWN);
  return (
    <>
      <StackScroll minWidth={760}>
        <Table verticalSpacing={6} fz="sm" highlightOnHover>
          <Table.Thead>
            <Table.Tr>
              <SortTh sort={sort} col="got">
                Got the lock
              </SortTh>
              <SortTh sort={sort} col="loop">
                Loop
              </SortTh>
              <SortTh sort={sort} col="job">
                Job
              </SortTh>
              <SortTh sort={sort} col="task">
                For task
              </SortTh>
              <SortTh sort={sort} col="waited" ta="right">
                Waited
              </SortTh>
              <SortTh sort={sort} col="holders">
                Running on the lock meanwhile
              </SortTh>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {shown.map((w) => (
              <Table.Tr key={w.id}>
                <Table.Td>{w.open ? <Badge size="sm" variant="light" color="yellow" tt="none">Waiting</Badge> : <RelativeTime iso={w.to} />}</Table.Td>
                <Table.Td>
                  <Anchor component={Link} to={loopPath(w)} size="sm">
                    {w.loop}
                  </Anchor>
                </Table.Td>
                <Table.Td maw={220}>
                  {w.job ?? 'Locked (the loop said)'}
                  {w.reason && (
                    <Text size="xs" c="dimmed" fs="italic" style={{ overflowWrap: 'anywhere' }}>
                      {w.reason}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td maw={260}>{w.task ? <TaskRef task={w.task} project={w.project} /> : <Text span size="sm" c="dimmed">–</Text>}</Table.Td>
                <Table.Td ta="right" style={NUMERIC}>
                  {span(w.seconds)}
                </Table.Td>
                <Table.Td>
                  <Text size="sm" c={w.holders.length ? undefined : 'dimmed'}>
                    {holdersText(w)}
                  </Text>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </StackScroll>
      {waits.length > WAITS_SHOWN && (
        <Button variant="subtle" size="compact-sm" mt={4} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${waits.length}`}
        </Button>
      )}
    </>
  );
}

/** Whether a lock is the one a link names (?lock=, from the Tests tab): by its name, the queue's, or a kind of job. */
function isLock(lock: LockTotal, name: string): boolean {
  const n = name.toLowerCase();
  return [lock.name, lock.lock, lock.job, ...lock.groups.flatMap((g) => [g.lock, g.job])].some((v) => v?.toLowerCase() === n);
}

function LockCard({ lock, waits, total, focused }: { lock: LockTotal; waits: LockWait[]; total: number; focused?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focused]);
  const mine = waits.filter((w) => lockKey(w) === lock.key);
  if (lock.waits === 0) return null;
  return (
    <Paper ref={ref} withBorder radius="md" p="md" style={focused ? { borderColor: 'var(--mantine-color-blue-5)', boxShadow: '0 0 0 2px var(--mantine-color-blue-2)' } : undefined}>
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <div>
          <Group gap={8}>
            <IconLock size={16} aria-hidden />
            <Text fw={650}>{lockTitle(lock)}</Text>
            {!lock.name && (
              <Tooltip
                multiline
                maw={320}
                label={'No one named the process this lock is (the Unreal Engine build, the editor), so each kind of job of a project on a PC is taken as one. Name it under What\'s locked, or queue jobs with --lock "unreal build".'}
              >
                <Badge size="sm" variant="light" color="gray" tt="none">
                  Not named
                </Badge>
              </Tooltip>
            )}
            {lock.open > 0 && (
              <Badge size="sm" variant="light" color="yellow" tt="none">
                {lock.open} waiting now
              </Badge>
            )}
          </Group>
          <Text size="xs" c="dimmed">
            On {lock.machine}
            {lock.jobs.length > 1 && ` · waits by ${lock.jobs.map((j) => `${j.job} ${span(j.seconds)}`).join(', ')}`}
          </Text>
        </div>
        <Text fw={650} style={NUMERIC}>
          {span(lock.seconds)}
          <Text span size="xs" c="dimmed" fw={400}>
            {' '}
            {share(lock.seconds, total)}
          </Text>
        </Text>
      </Group>
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs" mt="sm">
        {[
          ['Waits', String(lock.waits)],
          ['Typical wait', span(lock.median)],
          ['Longest', span(lock.longest)],
          ['Nothing reported running', share(lock.unheld, lock.seconds)],
        ].map(([label, value]) => (
          <div key={label}>
            <Text size="xs" c="dimmed">
              {label}
            </Text>
            <Text size="sm" fw={600} style={NUMERIC}>
              {value}
            </Text>
          </div>
        ))}
      </SimpleGrid>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md" mt="sm">
        <div>
          <Text size="xs" c="dimmed" mb={2}>
            Who waited
          </Text>
          <Text size="sm">{heldList(lock.waiting, 5) || '–'}</Text>
        </div>
        <div>
          <Text size="xs" c="dimmed" mb={2}>
            Held by
          </Text>
          <Text size="sm">{lock.holders.length ? lock.holders.slice(0, 4).map((h) => `${holderName(h)} ${span(h.seconds)}`).join(', ') : 'Nothing that reports'}</Text>
        </div>
      </SimpleGrid>
      {!lock.lock && lock.job && lock.seconds > 0 && lock.unheld / lock.seconds >= 0.3 && (
        <Text size="xs" c="dimmed" mt="sm">
          No other {lock.job} job was running for {share(lock.unheld, lock.seconds)} of these waits, so they likely wait for another process too, such as the Unreal build.
          Naming the lock in the queue script (<code>--lock "unreal build"</code>) shows which.
        </Text>
      )}
      <Button variant="subtle" size="compact-sm" mt="xs" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? 'Hide the waits' : `Show the ${mine.length} ${mine.length === 1 ? 'wait' : 'waits'}`}
      </Button>
      {open && (
        <Box mt="xs">
          <WaitsTable waits={mine} />
        </Box>
      )}
    </Paper>
  );
}

function WaitingNow({ waits }: { waits: LockWait[] }) {
  const open = waits.filter((w) => w.open).sort((a, b) => b.seconds - a.seconds);
  if (open.length === 0) return null;
  return (
    <Alert variant="light" color="yellow" icon={<IconLock size={18} />} title={`${open.length} ${open.length === 1 ? 'job is' : 'jobs are'} waiting for a lock now`} mt="md">
      <Stack gap={4}>
        {open.map((w) => (
          <Text size="sm" key={w.id}>
            <Anchor component={Link} to={loopPath(w)} inherit>
              {w.loop}
            </Anchor>
            {` · ${w.job ?? 'Locked'}, waiting ${span(w.seconds)}`}
            <Text span size="sm" c="dimmed">
              {w.holders.length ? `, behind ${holdersText(w, 3)}` : ', with nothing reported running on the lock'}
            </Text>
          </Text>
        ))}
      </Stack>
    </Alert>
  );
}

/** "12 min", or for a job past an hour "1.6 h": how long a job has held its lock. */
const heldFor = (since: string, now: number) => span(Math.max(0, (now - Date.parse(since)) / 1000));

/** The jobs on a lock now, one loop's jobs of one kind for one task together, the longest running first. */
function holdingGroups(running: LockRunning[]): (LockRunning & { count: number })[] {
  const groups = new Map<string, LockRunning & { count: number }>();
  for (const r of running) {
    const key = `${r.loopId}\u0000${r.job}\u0000${r.task?.key ?? r.task?.title ?? ''}\u0000${r.reason ?? ''}`;
    const g = groups.get(key);
    if (g) {
      g.count += 1;
      if (r.since < g.since) g.since = r.since;
    } else groups.set(key, { ...r, count: 1 });
  }
  return [...groups.values()].sort((a, b) => a.since.localeCompare(b.since));
}

/** What each lock is: the process's name and what it is, who holds it now and for which task, and the tasks that held it most. */
/** What a job does with the lock, where it said: "records the trailer". */
function Reason({ reason }: { reason?: string }) {
  if (!reason) return null;
  return (
    <Text size="sm" fs="italic" style={{ overflowWrap: 'anywhere' }}>
      {reason}
    </Text>
  );
}

function WhatsLocked({ locks, waits, now, data, days, onName, onNamed }: { locks: LockTotal[]; waits: LockWait[]; now: number; data: LocksResponse; days: number; onName: (lock: LockTotal) => void; onNamed: () => void }) {
  const { rows, sort } = useTableSort(locks, {
    process: (l) => lockTitle(l),
    // Held the longest now first.
    holding: (l) => (l.holding.length ? now - Math.min(...l.holding.map((h) => Date.parse(h.since))) : null),
    tasks: (l) => l.tasks[0]?.seconds ?? null,
    waited: (l) => (l.waits ? l.seconds : null),
  });
  if (locks.length === 0) return <Text size="sm" c="dimmed">No lock was waited for or held in this period.</Text>;
  return (
    <StackScroll minWidth={820}>
      <Table verticalSpacing="sm" fz="sm" className="am-locks-what">
        <Table.Thead>
          <Table.Tr>
            <SortTh sort={sort} col="process" w="32%">
              Process
            </SortTh>
            <SortTh sort={sort} col="holding" w="28%">
              Holding it now
            </SortTh>
            <SortTh sort={sort} col="tasks" w="30%">
              Tasks that held it most
            </SortTh>
            <SortTh sort={sort} col="waited" ta="right">
              Waited for
            </SortTh>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((l) => (
            <Table.Tr key={l.key}>
              <Table.Td valign="top">
                <Group gap={6} wrap="nowrap" align="flex-start">
                  <IconLock size={16} aria-hidden style={{ marginTop: 3, flex: 'none' }} />
                  <div style={{ minWidth: 0 }}>
                    <Group gap={6} wrap="nowrap">
                      <Text size="sm" fw={650}>
                        {lockTitle(l)}
                      </Text>
                      {!l.name && (
                        <Badge size="xs" variant="light" color="gray" tt="none" style={{ flex: 'none' }}>
                          Not named
                        </Badge>
                      )}
                      <Tooltip label={l.name ? 'Rename it, or say what it is' : 'Name the process these jobs take turns at'}>
                        <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`Name ${lockTitle(l)}`} onClick={() => onName(l)}>
                          <IconPencil size={14} />
                        </ActionIcon>
                      </Tooltip>
                      {(() => {
                        const project = lockProjectOf(l, waits);
                        return project ? <LockReviewButton lock={l} project={project} data={data} days={days} onNamed={onNamed} /> : null;
                      })()}
                    </Group>
                    {l.about ? (
                      <Text size="sm">{l.about}</Text>
                    ) : (
                      !l.name && (
                        <Anchor component="button" type="button" size="sm" onClick={() => onName(l)}>
                          What process is this?
                        </Anchor>
                      )
                    )}
                    <Text size="xs" c="dimmed">
                      On {l.machine} · {groupsText(l.groups)}
                    </Text>
                  </div>
                </Group>
              </Table.Td>
              <Table.Td valign="top">
                {l.holding.length === 0 ? (
                  <Text size="sm" c="dimmed">
                    Nothing reported running
                  </Text>
                ) : (
                  <Stack gap={6}>
                    {holdingGroups(l.holding).slice(0, 3).map((r) => (
                      <div key={r.jobId}>
                        <Text size="sm">
                          <Anchor component={Link} to={loopPath(r)} inherit>
                            {r.loop}
                          </Anchor>
                          {r.count > 1 ? ` · ${r.count} ${r.job} jobs, the first for ${heldFor(r.since, now)}` : ` · ${r.job}, for ${heldFor(r.since, now)}`}
                        </Text>
                        <Reason reason={r.reason} />
                        <Text size="sm" c={r.task ? undefined : 'dimmed'}>
                          {r.task ? <TaskRef task={r.task} project={r.project} /> : 'Task not known'}
                        </Text>
                      </div>
                    ))}
                    {holdingGroups(l.holding).length > 3 && (
                      <Text size="xs" c="dimmed">
                        and {holdingGroups(l.holding).length - 3} more
                      </Text>
                    )}
                  </Stack>
                )}
                {l.open > 0 && <WaitingFor waits={waits.filter((w) => w.open && lockKey(w) === l.key)} count={l.open} now={now} />}
              </Table.Td>
              <Table.Td valign="top">
                {l.tasks.length === 0 ? (
                  <Text size="sm" c="dimmed">
                    {l.seconds > 0 ? 'Not known: the jobs that held it didn\'t say' : '–'}
                  </Text>
                ) : (
                  <Stack gap={4}>
                    {l.tasks.slice(0, 3).map((t) => (
                      <Text size="sm" key={t.key ?? t.title}>
                        <TaskRef task={t} project={t.project} />
                        <Text span size="xs" c="dimmed" style={NUMERIC}>
                          {' '}
                          · {span(t.seconds)} · {t.loops.join(', ')}
                        </Text>
                      </Text>
                    ))}
                  </Stack>
                )}
              </Table.Td>
              <Table.Td valign="top" ta="right" style={NUMERIC}>
                <Text size="sm" fw={600}>
                  {l.waits ? span(l.seconds) : '–'}
                </Text>
                <Text size="xs" c="dimmed">
                  {l.waits} {l.waits === 1 ? 'wait' : 'waits'}
                </Text>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </StackScroll>
  );
}

/** The jobs waiting for a lock now: who, for how long, and what for. */
function WaitingFor({ waits, count, now }: { waits: LockWait[]; count: number; now: number }) {
  const shown = [...waits].sort((a, b) => a.from.localeCompare(b.from)).slice(0, 3);
  return (
    <Stack gap={2} mt={6} align="flex-start">
      <Badge size="sm" variant="light" color="yellow" tt="none">
        {count} waiting for it
      </Badge>
      {shown.map((w) => (
        <Text key={w.id} size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
          {w.loop} · {w.job ?? 'Locked'}, for {heldFor(w.from, now)}
          {w.reason ? `: ${w.reason}` : ''}
        </Text>
      ))}
      {waits.length > shown.length && (
        <Text size="xs" c="dimmed">
          and {waits.length - shown.length} more
        </Text>
      )}
    </Stack>
  );
}

/** Every group of jobs on a PC the tab knows of: the period's waits, the jobs running now, and the names already given. */
function groupsOn(data: LocksResponse, machine: string): LockGroup[] {
  const all = new Map<string, LockGroup>();
  for (const g of [...data.waits.map((w) => w.group), ...(data.running ?? []).map((r) => r.group), ...(data.labels ?? [])]) {
    if (!g || g.machine !== machine) continue;
    const plain = { machine: g.machine, lock: g.lock, project: g.project, job: g.job };
    all.set(lockKey(plain), plain);
  }
  return [...all.values()].sort((a, b) => groupText(a).localeCompare(groupText(b)));
}

/** Name a lock's process, and say what it is. Ticking more groups makes them one lock. */
function NameLock({ lock, data, onClose, onSaved }: { lock: LockTotal; data: LocksResponse; onClose: () => void; onSaved: () => void }) {
  const groups = useMemo(() => groupsOn(data, lock.machine), [data, lock.machine]);
  const labels = (data.labels ?? []).filter((l) => l.machine === lock.machine);
  const labeled = new Set(labels.map((l) => lockKey(l)));
  const [picked, setPicked] = useState<string[]>(lock.groups.map((g) => lockKey(g)));
  const [name, setName] = useState(lock.name ?? '');
  const [about, setAbout] = useState(lock.about ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = [...new Set(labels.map((l) => l.name))];
  const chosen = groups.filter((g) => picked.includes(lockKey(g)));

  const save = async (clear: boolean) => {
    setSaving(true);
    setError(null);
    try {
      await api.labelLocks({ groups: chosen, name: clear ? '' : name.trim(), about: clear ? null : about.trim() || null });
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={<Text fw={650}>What process is this?</Text>} size="lg">
      <Stack gap="md">
        <Text size="sm" c="dimmed">
          Name the process these jobs take turns at on {lock.machine}. Jobs you give the same name are one lock: if the Build and Tests jobs both wait for the Unreal build, tick both.
        </Text>
        <Autocomplete
          label="Process"
          placeholder="Unreal Engine build"
          data={names}
          value={name}
          onChange={setName}
          maxLength={LIMITS.lockNameLength}
        />
        <Textarea
          label="What it is"
          placeholder="Builds and cooks the game; one at a time on this PC, so the loops' builds, tests and films queue for it"
          value={about}
          onChange={(e) => setAbout(e.currentTarget.value)}
          autosize
          minRows={2}
          maxLength={LIMITS.storyLength}
        />
        <Checkbox.Group label="The jobs that take turns at it" value={picked} onChange={setPicked}>
          <Stack gap={6} mt={6}>
            {groups.map((g) => {
              const key = lockKey(g);
              const label = labels.find((l) => lockKey(l) === key);
              return (
                <Checkbox
                  key={key}
                  value={key}
                  label={
                    <>
                      {groupText(g)}
                      {label && label.name !== name.trim() && (
                        <Text span size="xs" c="dimmed">
                          {' '}
                          (now {label.name})
                        </Text>
                      )}
                    </>
                  }
                />
              );
            })}
          </Stack>
        </Checkbox.Group>
        {error && (
          <Alert color="red" variant="light" icon={<IconAlertTriangle size={18} />}>
            {error}
          </Alert>
        )}
        <Group justify="space-between">
          {chosen.some((g) => labeled.has(lockKey(g))) ? (
            <Button variant="subtle" color="gray" onClick={() => void save(true)} loading={saving}>
              Forget the name
            </Button>
          ) : (
            <span />
          )}
          <Group gap="xs">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => void save(false)} loading={saving} disabled={!name.trim() || chosen.length === 0}>
              Save
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}

function Gaps({ summary }: { summary: LockSummary }) {
  const never = summary.neverStarted;
  const unended = summary.unendedSeconds;
  const unnamed = summary.locks.length > 0 && summary.locks.every((l) => !l.name);
  if (never.length === 0 && unended < 60 && !unnamed) return null;
  return (
    <Section title="What the numbers miss" about="Fix these in the queue scripts and the numbers above get sharper.">
      <Stack gap="sm">
        {never.length > 0 && (
          <Alert variant="light" color="orange" icon={<IconAlertTriangle size={18} />} title={`${never.length} ${never.length === 1 ? 'job was' : 'jobs were'} queued and never said they ran`}>
            <Text size="sm">
              The Loops tab counts each as Locked for up to {LOOP_JOB_MAX_SECONDS / 3600} hours, so those loops look more held up there than they were. They're left out here. The
              queue likely dropped them, or ran them without <code>agentctl loop job start</code>.
            </Text>
            <Text size="sm" c="dimmed" mt={4}>
              {never.slice(0, 8).map((w) => `${w.loop} · ${w.job} (${formatStamp(w.from)})`).join(', ')}
              {never.length > 8 ? ` and ${never.length - 8} more` : ''}
            </Text>
          </Alert>
        )}
        {unended >= 60 && (
          <Alert variant="light" color="orange" icon={<IconAlertTriangle size={18} />} title={`${span(unended)} of the holding is from jobs that never said they ended`}>
            <Text size="sm">
              A job without <code>agentctl loop job done</code> counts as running for {LOOP_JOB_MAX_SECONDS / 3600} hours, and takes a share of every wait meanwhile. The queue
              script should say done (or <code>--failed</code>) however the job ends.
            </Text>
          </Alert>
        )}
        {unnamed && (
          <Alert variant="light" color="blue" icon={<IconInfoCircle size={18} />} title="No lock has a name yet">
            <Text size="sm">
              A lock is the process jobs take turns at, such as the Unreal Engine build. Until it has a name, each kind of job of a project on a PC (its Build jobs, its Tests
              jobs) is taken as one. Name it under What's locked (give its Build and Tests jobs one name, and they're one lock), or have the queue script name the process each
              job waits for: <code>agentctl loop job queue Build --lock "unreal build"</code>, and a loop waiting itself:{' '}
              <code>agentctl loop status Locked --lock "unreal editor"</code>.
            </Text>
          </Alert>
        )}
      </Stack>
    </Section>
  );
}

export function LocksPage() {
  const { params, update } = useUrlState();
  const project = params.get('project');
  // A lock a link names (a test run on the Tests tab): shown highlighted.
  const focusLock = params.get('lock');
  // The period as on the Tasks tab (15 min to a year, or a custom length); an old link's ?days=1|7|30 still works.
  const periodParam = params.get('period') ?? params.get('days');
  const period: TaskPeriod = useMemo(() => parsePeriod(periodParam) ?? parsePeriod(DEFAULT_PERIOD)!, [periodParam]);
  const days = period.days;
  const { data, error, updatedAt, refresh } = usePolling<LocksResponse>(`locks:${period.value}`, (signal) => api.locks(days, signal), { intervalMs: POLL_MS });
  const projects = useMemo(() => [...new Set((data?.loops ?? []).map((l) => l.project).filter((p): p is string => Boolean(p)))].sort((a, b) => a.localeCompare(b)), [data]);
  const summary = useMemo(() => (data ? summarizeLocks(data, project) : null), [data, project]);
  const since = data ? Date.parse(data.since) : 0;
  const now = data ? Date.parse(data.now) : 0;
  const longest = summary?.waits.reduce<LockWait | null>((m, w) => (!m || w.seconds > m.seconds ? w : m), null) ?? null;
  const openCount = summary?.waits.filter((w) => w.open).length ?? 0;
  // Loops that waited whose jobs are known one by one only from after the period's start.
  const partial = (summary?.loops ?? []).filter((l) => l.waits > 0 && l.historySince && Date.parse(l.historySince) > since);
  // Longer than the manager keeps jobs: the waits go back only that far.
  const pastHistory = days > LOCK_HISTORY_DAYS;
  const [naming, setNaming] = useState<LockTotal | null>(null);

  return (
    <>
      <PageHeader title="Locks">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        <TaskPeriodPicker period={period} onChange={(v) => update({ period: v === DEFAULT_PERIOD ? null : v, days: null })} />
        {projects.length > 1 && <Select aria-label="Project" placeholder="All projects" data={projects} value={project} onChange={(value) => update({ project: value })} clearable searchable w={200} />}
      </PageHeader>
      {!data || !summary ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={8} />
        )
      ) : summary.waits.length === 0 && summary.loops.length === 0 && summary.neverStarted.length === 0 ? (
        <EmptyState title="No waits for a lock in this period">
          A loop waits for a lock when a job it queued (<code>agentctl loop job queue Build</code>) waits before it runs, or when it says{' '}
          <code>agentctl loop status Locked</code>. See "Running a loop" on the{' '}
          <Anchor component={Link} to="/instructions" size="sm">
            Instructions
          </Anchor>{' '}
          tab.
        </EmptyState>
      ) : (
        <>
          <Text size="sm" c="dimmed" mb="md">
            Each time a loop waited for a lock in the last {period.text}: a job it queued before the job ran, or the loop saying it was Locked. What ran on the lock
            meanwhile shares the wait, evenly at each moment.
          </Text>
          {pastHistory ? (
            <Alert variant="light" color="gray" icon={<IconInfoCircle size={18} />} mb="md" p="xs">
              <Text size="sm">
                The manager keeps each job for {LOCK_HISTORY_DAYS} days, so the waits here go back only that far
                {data.historySince ? `, to ${formatStamp(data.historySince)}` : ''}. Each loop's Locked time on the Loops tab covers the whole period, by day.
              </Text>
            </Alert>
          ) : partial.length > 0 && (
            <Alert variant="light" color="gray" icon={<IconInfoCircle size={18} />} mb="md" p="xs">
              <Text size="sm">
                Some loops' waits go back only as far as the latest 60 jobs each loop keeps ({partial.map((l) => `${l.name} since ${formatStamp(l.historySince)}`).slice(0, 4).join(', ')}
                {partial.length > 4 ? ` and ${partial.length - 4} more` : ''}). The manager keeps every job for {LOCK_HISTORY_DAYS} days from now on, so the longer periods fill in.
              </Text>
            </Alert>
          )}
          <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }} spacing="md">
            <Stat label="Time waiting" value={span(summary.seconds)} note={`${summary.waits.length} ${summary.waits.length === 1 ? 'wait' : 'waits'}, added up`} />
            <Stat label="Longest wait" value={longest ? span(longest.seconds) : '–'} note={longest ? `${longest.loop} · ${longest.job ?? 'Locked'}` : null} />
            <Stat label="Waiting now" value={String(openCount)} note={openCount ? 'jobs queued for a lock' : 'nothing queued'} />
            <Stat
              label="Biggest bottleneck"
              value={summary.holders[0] ? share(summary.holders[0].seconds, summary.seconds) : '–'}
              note={summary.holders[0] ? `of the wait time, behind ${holderName(summary.holders[0])}` : null}
            />
          </SimpleGrid>
          <WaitingNow waits={summary.waits} />
          <Section
            title="What's locked"
            about="Each process the loops take turns at: what it is, what holds it now, what that job is doing there (as its queue said) and for which task, and who waits for it. A job's task is the one its queue named, else the story its loop was on when it queued the job."
          >
            <WhatsLocked locks={summary.locks} waits={summary.waits} now={now} data={data} days={days} onName={setNaming} onNamed={refresh} />
          </Section>
          <Box mt="md">
            <When waits={summary.waits} since={since} now={now} days={days} />
          </Box>
          <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="xl">
            <Section title="Bottlenecks" about="The jobs running on a lock while others waited for it, the most first.">
              <Bottlenecks summary={summary} />
            </Section>
            <Section title="Held up" about="How long each loop waited for a lock (waits at the same time count once).">
              <HeldUp summary={summary} since={since} periodText={period.text} />
            </Section>
          </SimpleGrid>
          <Section title="Locks" about="Every lock waited for in the period, the busiest first.">
            {summary.locks.length === 0 ? (
              <Text size="sm" c="dimmed">
                No waits in this period.
              </Text>
            ) : (
              <Stack gap="md">
                {focusLock && !summary.locks.some((l) => l.waits > 0 && isLock(l, focusLock)) && (
                  <Text size="sm" c="dimmed">
                    Nothing waited for “{focusLock}” in this period: the run had it to itself.
                  </Text>
                )}
                {summary.locks.map((l) => (
                  <LockCard key={l.key} lock={l} waits={summary.waits} total={summary.seconds} focused={focusLock !== null && isLock(l, focusLock)} />
                ))}
              </Stack>
            )}
          </Section>
          <Gaps summary={summary} />
          {naming && <NameLock lock={naming} data={data} onClose={() => setNaming(null)} onSaved={refresh} />}
        </>
      )}
    </>
  );
}

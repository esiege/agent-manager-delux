// The Locks tab: every time a loop waited for a lock in the period (a job queued before it ran, or
// the loop saying Locked), what was running on the lock meanwhile, and the totals that show which
// loops are held up and which jobs hold them. The numbers come from shared/src/locks.ts.

import {
  LOCK_HISTORY_DAYS,
  LOCK_PERIODS,
  LOOP_JOB_MAX_SECONDS,
  lockKey,
  summarizeLocks,
  type LockHolderTotal,
  type LockLoopTotal,
  type LocksResponse,
  type LockSummary,
  type LockTotal,
  type LockWait,
} from '@agent-manager-delux/shared';
import { Alert, Anchor, Badge, Box, Button, Group, Paper, SegmentedControl, Select, SimpleGrid, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { IconAlertTriangle, IconInfoCircle, IconLock } from '@tabler/icons-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { api } from '../lib/api';
import { formatHours } from '../lib/reporting';
import { formatStamp } from '../lib/time';
import { usePolling } from '../lib/usePolling';
import { useUrlState } from '../lib/urlState';

const POLL_MS = 60_000;
const DEFAULT_DAYS = 7;
const PERIOD_LABEL: Record<number, string> = { 1: '24 hours', 7: '7 days', 30: '30 days' };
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

/** A lock's name, or for one the queue doesn't name, the project's kind of job taken as its process: "TwistedVanworld · Build". */
function lockTitle(l: { lock: string | null; project: string | null; job: string | null }): string {
  return l.lock ?? `${l.project ?? 'No project'} · ${l.job ?? 'Locked (the loop said)'}`;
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

function HeldUp({ summary, since, days }: { summary: LockSummary; since: number; days: number }) {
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
            tip={`${l.name} waited for a lock ${span(l.heldUpSeconds)} of the last ${PERIOD_LABEL[days]}`}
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

/** Wait time per hour (24 hours), per 6 hours (7 days) or per day (30 days): when the locks are busiest. */
function When({ waits, since, now, days }: { waits: LockWait[]; since: number; now: number; days: number }) {
  const step = (days === 1 ? 1 : days === 7 ? 6 : 24) * 3_600_000;
  const count = Math.ceil((now - since) / step);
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
  const unit = days === 1 ? 'hour' : days === 7 ? '6 hours' : 'day';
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
  const shown = all ? waits : waits.slice(0, WAITS_SHOWN);
  return (
    <>
      <Table.ScrollContainer minWidth={640}>
        <Table verticalSpacing={6} fz="sm" highlightOnHover>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Got the lock</Table.Th>
              <Table.Th>Loop</Table.Th>
              <Table.Th>Job</Table.Th>
              <Table.Th ta="right">Waited</Table.Th>
              <Table.Th>Running on the lock meanwhile</Table.Th>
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
                <Table.Td>{w.job ?? 'Locked (the loop said)'}</Table.Td>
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
      </Table.ScrollContainer>
      {waits.length > WAITS_SHOWN && (
        <Button variant="subtle" size="compact-sm" mt={4} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${waits.length}`}
        </Button>
      )}
    </>
  );
}

function LockCard({ lock, waits, total }: { lock: LockTotal; waits: LockWait[]; total: number }) {
  const [open, setOpen] = useState(false);
  const mine = waits.filter((w) => lockKey(w) === lock.key);
  return (
    <Paper withBorder radius="md" p="md">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <div>
          <Group gap={8}>
            <IconLock size={16} aria-hidden />
            <Text fw={650}>{lockTitle(lock)}</Text>
            {!lock.lock && (
              <Tooltip
                multiline
                maw={320}
                label={'The queue doesn\'t name the process this lock is (the Unreal Engine build, the editor), so each kind of job of a project on a PC is taken as one. Queue jobs with --lock "unreal build" to name it.'}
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

function Gaps({ summary }: { summary: LockSummary }) {
  const never = summary.neverStarted;
  const unended = summary.unendedSeconds;
  const unnamed = summary.locks.length > 0 && summary.locks.every((l) => !l.lock);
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
              A lock is the process jobs take turns at, such as the Unreal Engine build. Until the queue names it, each kind of job of a project on a PC (its Build jobs, its
              Tests jobs) is taken as one. A queue script names the process each job waits for: <code>agentctl loop job queue Build --lock "unreal build"</code>, and a loop
              waiting itself: <code>agentctl loop status Locked --lock "unreal editor"</code>. Jobs with the same name then wait for each other, whatever their kind.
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
  const asked = Number(params.get('days'));
  const days = (LOCK_PERIODS as readonly number[]).includes(asked) ? asked : DEFAULT_DAYS;
  const { data, error, updatedAt, refresh } = usePolling<LocksResponse>(`locks:${days}`, (signal) => api.locks(days, signal), { intervalMs: POLL_MS });
  const projects = useMemo(() => [...new Set((data?.loops ?? []).map((l) => l.project).filter((p): p is string => Boolean(p)))].sort((a, b) => a.localeCompare(b)), [data]);
  const summary = useMemo(() => (data ? summarizeLocks(data, project) : null), [data, project]);
  const since = data ? Date.parse(data.since) : 0;
  const now = data ? Date.parse(data.now) : 0;
  const longest = summary?.waits.reduce<LockWait | null>((m, w) => (!m || w.seconds > m.seconds ? w : m), null) ?? null;
  const openCount = summary?.waits.filter((w) => w.open).length ?? 0;
  // Loops that waited whose jobs are known one by one only from after the period's start.
  const partial = (summary?.loops ?? []).filter((l) => l.waits > 0 && l.historySince && Date.parse(l.historySince) > since);

  return (
    <>
      <PageHeader title="Locks">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        <SegmentedControl
          aria-label="Period"
          value={String(days)}
          onChange={(v) => update({ days: v === String(DEFAULT_DAYS) ? null : v })}
          data={LOCK_PERIODS.map((d) => ({ value: String(d), label: PERIOD_LABEL[d]! }))}
        />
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
            Each time a loop waited for a lock in the last {PERIOD_LABEL[days]}: a job it queued before the job ran, or the loop saying it was Locked. What ran on the lock
            meanwhile shares the wait, evenly at each moment.
          </Text>
          {partial.length > 0 && (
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
          <Box mt="md">
            <When waits={summary.waits} since={since} now={now} days={days} />
          </Box>
          <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="xl">
            <Section title="Bottlenecks" about="The jobs running on a lock while others waited for it, the most first.">
              <Bottlenecks summary={summary} />
            </Section>
            <Section title="Held up" about="How long each loop waited for a lock (waits at the same time count once).">
              <HeldUp summary={summary} since={since} days={days} />
            </Section>
          </SimpleGrid>
          <Section title="Locks" about="Every lock waited for in the period, the busiest first.">
            {summary.locks.length === 0 ? (
              <Text size="sm" c="dimmed">
                No waits in this period.
              </Text>
            ) : (
              <Stack gap="md">
                {summary.locks.map((l) => (
                  <LockCard key={l.key} lock={l} waits={summary.waits} total={summary.seconds} />
                ))}
              </Stack>
            )}
          </Section>
          <Gaps summary={summary} />
        </>
      )}
    </>
  );
}

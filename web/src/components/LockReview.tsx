// One lock reviewed, from its row on the Locks tab, like a loop: what the manager's numbers on it
// show with no one asked (findings), then a fresh, read-only session in the folder of the project
// whose loops wait for it, which reads its lock and queue scripts and answers what holds the loops
// up there. Its suggestions are asked of the project's lead loop (a comment it answers), applied
// here when they name groups of jobs as one lock, or skipped. See shared/src/lockReview.ts.

import {
  LOCK_REVIEW_KINDS,
  LOCK_REVIEW_QUESTIONS,
  lockDisplayName,
  lockFindings,
  lockMetricsBetween,
  lockGroupText,
  lockOnly,
  lockPeriodText,
  lockReviewIsOn,
  lockSpan,
  shortSpan,
  summarizeLocks,
  withoutMoney,
  withoutMoneyDeep,
  type LockGroup,
  type LockReview,
  type LockReviewGroup,
  type LockReviewKind,
  type LockReviewMetrics,
  type LockReviewQuestionId,
  type LockReviewSuggestion,
  type LocksResponse,
  type LockTotal,
} from '@agent-manager-delux/shared';
import { Accordion, Alert, Anchor, Badge, Button, Checkbox, Code, Group, Loader, Modal, Paper, ScrollArea, SimpleGrid, Stack, Table, Tabs, Text, Textarea, ThemeIcon, Tooltip } from '@mantine/core';
import { IconAlertTriangle, IconBug, IconBulb, IconCircleCheck, IconZoomQuestion } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';
import { Findings, Part, Refs } from './LoopReview';
import { RelativeTime } from './Time';

const POLL_MS = 30_000;
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const EFFORT_LABEL = { small: 'Small', medium: 'Medium', large: 'Large' } as const;
const KIND_LABEL: Record<LockReviewKind, string> = { name: 'Name a lock', script: 'Script', loop: 'Loop', schedule: 'Schedule', other: 'Other' };
const PICKED_KEY = 'am-lock-review-questions';
/** Time since something was done before its effect shows: less is mostly chance. */
const HOURS_TO_COMPARE = 1;

function savedQuestions(): string[] {
  const known = LOCK_REVIEW_QUESTIONS.map((q) => q.id as string);
  try {
    const raw = JSON.parse(localStorage.getItem(PICKED_KEY) ?? 'null') as unknown;
    if (Array.isArray(raw)) return raw.filter((id): id is string => typeof id === 'string' && known.includes(id));
  } catch {
    // Unreadable: start from all of them.
  }
  return known;
}

const reviewOpen = (r: LockReview) => !r.answeredAt && !r.failed;
const stamp = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const undecided = (r: LockReview) => (r.answer?.suggestions ?? []).filter((s) => !s.state).length;
/** A name suggestion the page can apply: it gives a name and groups the review knows. */
const nameable = (r: LockReview, s: LockReviewSuggestion) => Boolean(s.kind === 'name' && s.name && s.groups?.some((id) => r.groups.some((g) => g.id === id)));
const lockOf = (l: LockTotal): LockGroup => ({ machine: l.machine, lock: l.lock, project: l.project, job: l.job });

/** The Review button on a lock's row in What's locked, and the modal it opens: reviews of that lock alone. */
export function LockReviewButton({ lock, project, data, days, onNamed }: { lock: LockTotal; project: string; data: LocksResponse; days: number; onNamed: () => void }) {
  const [opened, setOpened] = useState(false);
  // One poll per project, shared by its locks' rows.
  const poll = usePolling(`locks:reviews:${project.toLowerCase()}`, (signal) => api.lockReviews(project, signal), { intervalMs: POLL_MS });
  const mine = (poll.data?.reviews ?? []).filter((r) => lockReviewIsOn(r, lock));
  const waiting = mine.some(reviewOpen);
  const toDecide = mine.reduce((n, r) => n + undecided(r), 0);
  const name = lockDisplayName(lock);
  const hint = waiting
    ? `A review of ${name} is under way`
    : toDecide
      ? `${plural(toDecide, 'suggestion')} from a review of ${name} to do or skip`
      : `Have ${name} reviewed: what it is, what holds the loops up on it, and what to change`;
  return (
    <>
      <Tooltip label={hint} multiline maw={260}>
        <Button
          size="compact-xs"
          variant={waiting ? 'light' : 'default'}
          leftSection={waiting ? <Loader size={10} /> : <IconZoomQuestion size={13} />}
          rightSection={
            toDecide > 0 && !waiting ? (
              <Badge size="xs" circle color="orange">
                {toDecide}
              </Badge>
            ) : undefined
          }
          onClick={() => setOpened(true)}
          className={waiting ? 'am-review-waiting' : undefined}
          aria-label={`Review ${name}`}
          style={{ flex: 'none' }}
        >
          Review
        </Button>
      </Tooltip>
      <Modal opened={opened} onClose={() => setOpened(false)} title={`${name}: reviews`} size="min(1280px, 94vw)" scrollAreaComponent={ScrollArea.Autosize}>
        {opened && poll.data && <LockReviewPanel lock={lock} project={project} data={data} days={days} all={poll.data.reviews} onReviews={poll.refresh} onNamed={onNamed} />}
        {opened && !poll.data && (poll.error ? <Text c="red">Couldn't load them: {poll.error.message}</Text> : <Loader size="sm" />)}
      </Modal>
    </>
  );
}

function LockReviewPanel({
  lock,
  project,
  data,
  days,
  all: polled,
  onReviews,
  onNamed,
}: {
  lock: LockTotal;
  project: string;
  data: LocksResponse;
  days: number;
  all: LockReview[];
  onReviews: () => void;
  onNamed: () => void;
}) {
  // What an action answered with (the project's reviews), until the next poll brings the same.
  const [latest, setLatest] = useState<{ reviews: LockReview[]; from: LockReview[] } | null>(null);
  const all = latest && latest.from === polled ? latest.reviews : polled;
  const set = (next: LockReview[]) => {
    setLatest({ reviews: next, from: polled });
    onReviews();
  };
  const reviews = all.filter((r) => lockReviewIsOn(r, lock));
  const answered = reviews.filter((r) => r.answer);
  const pending = reviews.find(reviewOpen) ?? null;
  const broken = !pending && reviews[0]?.failed ? reviews[0] : null;
  const [shown, setShown] = useState<string | null>(null);
  const review = answered.find((r) => r.id === shown) ?? answered[0];
  const [tab, setTab] = useState<string | null>(null);
  const active = tab ?? 'now';
  const findings = useMemo(() => lockFindings(summarizeLocks(lockOnly(data, lock.key), null), Date.parse(data.now)), [data, lock.key]);
  const name = lockDisplayName(lock);

  const remove = async (r: LockReview, done: string) => {
    try {
      const res = await api.cancelLockReview(project, r.id);
      set(res.reviews);
      notifySuccess(done);
    } catch (err) {
      notifyError(err, "Couldn't take the review off");
    }
  };

  return (
    <Tabs value={active} onChange={setTab}>
      <Tabs.List mb="md">
        <Tabs.Tab value="now">The numbers now</Tabs.Tab>
        <Tabs.Tab value="review" disabled={!reviews.length}>
          {reviews.length ? `Reviews (${reviews.length})` : 'No review yet'}
        </Tabs.Tab>
      </Tabs.List>

      <Tabs.Panel value="now">
        <Stack gap="md">
          <Text size="xs" c="dimmed">
            What the numbers of the last {lockPeriodText(days)} show for {name}, with no one asked.
          </Text>
          <Findings findings={findings} empty="Nothing stands out in its numbers. A review can still read the lock scripts and say what holds the loops up on it." />
          {pending ? (
            <Pending review={pending} onCancel={() => void remove(pending, 'Review called off')} />
          ) : (
            <>
              {broken && (
                <Alert color="red" variant="light" title="The last review got no answer" p="sm">
                  <Text size="sm">{broken.failed}</Text>
                  <Anchor component="button" type="button" size="xs" mt={4} onClick={() => void remove(broken, 'Removed')}>
                    Remove it
                  </Anchor>
                </Alert>
              )}
              <AskForm
                project={project}
                lock={lockOf(lock)}
                name={name}
                days={days}
                findings={findings.length}
                again={answered.length > 0}
                onAsked={(next) => {
                  set(next);
                  setTab('now');
                }}
              />
            </>
          )}
        </Stack>
      </Tabs.Panel>

      <Tabs.Panel value="review">
        <Stack gap="md">
          <ReviewList reviews={reviews} data={data} lockKey={lock.key} shown={review?.id ?? null} onShow={setShown} />
          {review?.answer && <Answer project={project} review={review} data={data} lockKey={lock.key} until={nextAsked(reviews, review)} onReviews={set} onNamed={onNamed} />}
        </Stack>
      </Tabs.Panel>
    </Tabs>
  );
}

// ---- Asking and waiting ----

function AskForm({ project, lock, name, days, findings, again, onAsked }: { project: string; lock: LockGroup; name: string; days: number; findings: number; again: boolean; onAsked: (reviews: LockReview[]) => void }) {
  const [picked, setPickedState] = useState<string[]>(savedQuestions);
  const setPicked = (next: string[]) => {
    setPickedState(next);
    try {
      localStorage.setItem(PICKED_KEY, JSON.stringify(next));
    } catch {
      // Storage full or off: the pick still holds for now.
    }
  };
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const ask = async () => {
    setBusy(true);
    try {
      const res = await api.askLockReview({ project, lock, days, questions: picked as LockReviewQuestionId[], ...(extra.trim() ? { extra: extra.trim() } : {}) });
      notifySuccess(res.delivery);
      setExtra('');
      onAsked(res.reviews);
    } catch (err) {
      notifyError(err, "Couldn't start the review");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Paper withBorder p="sm" radius="md">
      <Stack gap="sm">
        <Text fw={600} size="sm">
          {again ? 'Review it again' : 'Have it reviewed'}
        </Text>
        <Text size="sm">
          A fresh Claude Code session reviews {name} from {project}'s folder, on the PC of its latest session. It can only read: it changes nothing. It gets the lock's
          numbers of the last {lockPeriodText(days)} and the project's recent commits, and reads the lock and queue scripts and the loops' instructions.
          {findings > 0 ? ` It is asked about each of the ${plural(findings, 'thing')} above.` : ''}
        </Text>
        <Accordion variant="contained" chevronPosition="left">
          <Accordion.Item value="questions">
            <Accordion.Control>
              <Text size="sm">
                Standing questions ({picked.length} of {LOCK_REVIEW_QUESTIONS.length})
              </Text>
            </Accordion.Control>
            <Accordion.Panel>
              <Checkbox.Group value={picked} onChange={setPicked}>
                <Stack gap={6}>
                  {LOCK_REVIEW_QUESTIONS.map((q) => (
                    <Checkbox key={q.id} value={q.id} label={q.title} description={q.text} />
                  ))}
                </Stack>
              </Checkbox.Group>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
        <Textarea
          label="Anything else to ask"
          placeholder="Why do the tests wait for the build when they only read the snapshot?"
          autosize
          minRows={2}
          maxRows={6}
          value={extra}
          onChange={(e) => setExtra(e.currentTarget.value)}
        />
        <Group justify="flex-end">
          <Button size="xs" loading={busy} leftSection={<IconBulb size={14} />} onClick={() => void ask()}>
            Start the review
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}

function Pending({ review, onCancel }: { review: LockReview; onCancel: () => void }) {
  const steps: { label: string; at: string | null }[] = [
    { label: 'Asked', at: review.askedAt },
    { label: `${review.machine} took it`, at: review.launch.sentAt },
    { label: 'Reviewer started', at: review.startedAt },
    { label: 'Answered', at: review.answeredAt },
  ];
  return (
    <Paper withBorder p="sm" radius="md">
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap">
          <Text fw={600} size="sm">
            A review is under way
          </Text>
          <Button size="compact-xs" variant="default" onClick={onCancel}>
            Call it off
          </Button>
        </Group>
        <div className="am-feedback-steps" role="list" aria-label="Review progress">
          {steps.map((s, i) =>
            s.at ? (
              <div key={s.label} className="am-feedback-step" role="listitem" data-tone={i === 0 ? undefined : 'violet'}>
                <Text size="xs" fw={600} c="inherit">
                  {s.label}
                </Text>
                <RelativeTime iso={s.at} size="xs" c="inherit" style={{ opacity: 0.8 }} />
              </div>
            ) : (
              <div key={s.label} className="am-feedback-step" role="listitem" data-next>
                <Text size="xs" fw={500} c="inherit">
                  {s.label}
                </Text>
              </div>
            ),
          )}
        </div>
        <Text size="xs" c="dimmed">
          {review.startedAt
            ? 'The reviewer is reading the scripts. A review takes a few minutes; this shows it when it arrives.'
            : `Waiting for ${review.machine} to check in, which it does every minute while a session is open there. It reads from ${review.agentName}'s folder.`}
        </Text>
      </Stack>
    </Paper>
  );
}

// ---- The answer ----

/** When the review after this one was asked: the end of the time this one is measured by. */
function nextAsked(reviews: LockReview[], review: LockReview): string | null {
  const later = reviews.filter((r) => r.askedAt > review.askedAt && !r.failed).map((r) => r.askedAt).sort();
  return later[0] ?? null;
}

const perDay = (m: LockReviewMetrics, v: number) => (m.days > 0 ? v / m.days : 0);
const enoughTime = (m: LockReviewMetrics) => m.days * 24 >= HOURS_TO_COMPARE;

/** A review's waiting a day before it, against since its answer, in a few words. */
function sinceText(r: LockReview, after: ReturnType<typeof lockMetricsBetween>): string | null {
  if (!r.answeredAt || r.failed) return null;
  if (!after) return 'nothing since in the period shown: show a longer one to compare';
  if (!enoughTime(after)) return 'too soon to compare';
  return `waiting a day ${lockSpan(perDay(r.metrics, r.metrics.seconds))} → ${lockSpan(perDay(after, after.seconds))}`;
}

/** One suggestion's effect: the lock's numbers when the review was asked, against the time since it was done. */
function Effect({ review, data, lockKey, doneAt, until }: { review: LockReview; data: LocksResponse; lockKey: string; doneAt: string; until: string | null }) {
  const before = review.metrics;
  const after = lockMetricsBetween(data, lockKey, doneAt, until);
  if (!after) {
    return (
      <Text size="xs" c="dimmed" mt={6}>
        {Date.parse(until ?? data.now) <= Date.parse(data.since)
          ? `Its effect is before the last ${lockPeriodText(data.days)}: show a longer period on the Locks tab to see it.`
          : 'Its effect shows once some time has passed since it was done.'}
      </Text>
    );
  }
  if (!enoughTime(after)) {
    return (
      <Text size="xs" c="dimmed" mt={6}>
        {until
          ? 'Too little time passed between this being done and the next review to show its effect.'
          : `Its effect shows once ${plural(HOURS_TO_COMPARE, 'hour')} has passed since it was done.`}
      </Text>
    );
  }
  const avg = (m: LockReviewMetrics) => (m.waits ? m.seconds / m.waits : null);
  const unheld = (m: LockReviewMetrics) => (m.seconds > 0 ? m.unheld / m.seconds : null);
  const span = (v: number | null) => (v === null ? '–' : lockSpan(v));
  const count = (v: number | null) => (v === null ? '–' : v < 10 ? (Math.round(v * 10) / 10).toString() : Math.round(v).toString());
  const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`);
  // Lower is better for all of them.
  const rows: { label: string; a: number | null; b: number | null; fmt: (v: number | null) => string }[] = [
    { label: 'Waiting a day', a: perDay(before, before.seconds), b: perDay(after, after.seconds), fmt: span },
    { label: 'Waits a day', a: perDay(before, before.waits), b: perDay(after, after.waits), fmt: count },
    { label: 'A wait takes', a: avg(before), b: avg(after), fmt: span },
    { label: 'Longest wait', a: before.longest, b: after.longest, fmt: span },
    { label: 'Nothing reported running', a: unheld(before), b: unheld(after), fmt: pct },
    { label: 'Jobs never started, a day', a: perDay(before, before.neverStarted), b: perDay(after, after.neverStarted), fmt: count },
  ];
  return (
    <Paper withBorder radius="md" p="xs" mt={6}>
      <Text fw={600} size="xs" mb={2}>
        {until ? 'Effect, from done to the next review' : 'Effect since it was done'}
      </Text>
      <Table withRowBorders={false} verticalSpacing={2} fz="xs" style={{ fontVariantNumeric: 'tabular-nums' }}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th />
            <Table.Th>Before (last {lockPeriodText(before.days)})</Table.Th>
            <Table.Th>After ({lockSpan(after.days * 86_400)}{after.cut ? ' shown' : ''})</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows
            .filter((r) => r.a !== null && r.b !== null)
            .map((r) => {
              const change = r.a! > 0 ? (r.b! - r.a!) / r.a! : r.b! > 0 ? 1 : 0;
              const moved = Math.abs(change) >= 0.1 && Math.abs(r.b! - r.a!) > 1e-9;
              const better = moved && change < 0;
              return (
                <Table.Tr key={r.label}>
                  <Table.Td>{r.label}</Table.Td>
                  <Table.Td>{r.fmt(r.a)}</Table.Td>
                  <Table.Td>{r.fmt(r.b)}</Table.Td>
                  <Table.Td>
                    {moved ? (
                      <Text span size="xs" c={better ? 'teal' : 'red'}>
                        {change > 0 ? '+' : '−'}
                        {Math.round(Math.abs(change) * 100)}% · {better ? 'better' : 'worse'}
                      </Text>
                    ) : (
                      <Text span size="xs" c="dimmed">
                        about the same
                      </Text>
                    )}
                  </Table.Td>
                </Table.Tr>
              );
            })}
        </Table.Tbody>
      </Table>
      <Text size="xs" c="dimmed" mt={4}>
        {after.cut ? `Only the part of it in the last ${lockPeriodText(data.days)} is counted: show a longer period on the Locks tab for all of it. ` : ''}
        A short time moves a lot by chance, and other changes made then count here too: read it as a direction, not a result.
      </Text>
    </Paper>
  );
}

function suggestionTally(r: LockReview): string {
  const all = r.answer?.suggestions ?? [];
  if (!all.length) return 'no suggestions';
  let done = 0;
  let waiting = 0;
  let skipped = 0;
  for (const s of all) {
    if (s.state === 'skipped') skipped++;
    else if (s.state === 'named' || (s.state === 'asked' && s.reply)) done++;
    else if (s.state === 'asked') waiting++;
  }
  const open = all.length - done - waiting - skipped;
  const parts = [done && `${done} done`, waiting && `${waiting} asked`, skipped && `${skipped} skipped`, open && `${open} not acted on`].filter(Boolean);
  return `${plural(all.length, 'suggestion')}: ${parts.join(', ')}`;
}

function ReviewList({ reviews, data, lockKey, shown, onShow }: { reviews: LockReview[]; data: LocksResponse; lockKey: string; shown: string | null; onShow: (id: string) => void }) {
  const sorted = [...reviews].sort((a, b) => b.askedAt.localeCompare(a.askedAt));
  return (
    <Stack gap={4}>
      {sorted.map((r) => {
        const picked = r.id === shown;
        const done = Boolean(r.answeredAt && !r.failed);
        return (
          <Paper
            key={r.id}
            withBorder
            radius="sm"
            px="sm"
            py={6}
            component={done ? 'button' : 'div'}
            onClick={done ? () => onShow(r.id) : undefined}
            className={`am-review-row${picked ? ' am-review-row-picked' : ''}${r.failed ? ' am-review-row-failed' : ''}`}
            aria-pressed={done ? picked : undefined}
          >
            <Group gap="xs" wrap="nowrap" align="baseline">
              <Text span size="sm" fw={picked ? 700 : 500} style={{ whiteSpace: 'nowrap' }}>
                {stamp(r.answeredAt ?? r.askedAt)}
              </Text>
              <Text span size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                {lockSpan(r.metrics.seconds)} waiting in the last {lockPeriodText(r.days)} · {plural(r.metrics.locks, 'lock')}
              </Text>
              {r.failed ? (
                <Text span size="xs" c="dimmed">
                  No answer: {r.failed}
                </Text>
              ) : !r.answeredAt ? (
                <Group gap={6} wrap="nowrap">
                  <Loader size={10} />
                  <Text span size="xs" c="dimmed">
                    Under way
                  </Text>
                </Group>
              ) : (
                <Text span size="xs" c="dimmed">
                  {[suggestionTally(r), sinceText(r, lockMetricsBetween(data, lockKey, r.answeredAt, nextAsked(reviews, r)))].filter(Boolean).join(' · ')}
                </Text>
              )}
            </Group>
          </Paper>
        );
      })}
    </Stack>
  );
}

function GroupList({ groups }: { groups: LockReviewGroup[] }) {
  if (!groups.length) return null;
  return (
    <Group gap={4} mt={4} wrap="wrap">
      {groups.map((g) => (
        <Tooltip key={g.id} label={`${plural(g.waits, 'wait')}, ${lockSpan(g.seconds)}, on ${g.machine}${g.name ? `; counted as "${g.name}" then` : ''}`}>
          <Badge size="sm" variant="outline" tt="none">
            {g.project && !g.lock ? `${g.project} · ` : ''}
            {lockGroupText(g)}
          </Badge>
        </Tooltip>
      ))}
    </Group>
  );
}

function Suggestion({
  project,
  review,
  index,
  s,
  data,
  lockKey,
  until,
  onReviews,
  onNamed,
}: {
  project: string;
  review: LockReview;
  index: number;
  s: LockReviewSuggestion;
  data: LocksResponse;
  lockKey: string;
  until: string | null;
  onReviews: (r: LockReview[]) => void;
  onNamed: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (action: 'do' | 'name' | 'skip' | 'reset') => {
    setBusy(action);
    try {
      const res = await api.lockReviewSuggestion({ project, review: review.id, index, action });
      if (res.delivery) notifySuccess(res.delivery);
      onReviews(res.reviews);
      if (action === 'name') onNamed();
    } catch (err) {
      notifyError(err, "Couldn't do that");
    } finally {
      setBusy(null);
    }
  };
  const groups = review.groups.filter((g) => s.groups?.includes(g.id));
  const canName = nameable(review, s);
  const done = s.state === 'named' || (s.state === 'asked' && s.reply);
  // When it was done: named here, or the answer that said so (older answers carry no time: when it was asked).
  const doneAt = s.state === 'named' ? (s.stateAt ?? null) : s.state === 'asked' && s.reply ? (s.repliedAt ?? s.stateAt ?? null) : null;
  const asked = s.askedLoop === null ? 'A session of the project' : 'The lead loop';
  return (
    <div className="am-review-suggestion" data-state={done ? 'done' : s.state}>
      <Group gap="sm" wrap="nowrap" align="flex-start">
        <Text fw={700} c="dimmed" style={{ flexShrink: 0, width: 18 }}>
          {index + 1}
        </Text>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Text size="sm" fw={500} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {s.text}
          </Text>
          {s.why && (
            <Text size="xs" c="dimmed" mt={2} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {s.why}
            </Text>
          )}
          <Group gap={6} mt={6} wrap="wrap">
            {s.saves && (
              <Badge size="sm" variant="light" color="teal" tt="none">
                {s.saves}
              </Badge>
            )}
            {s.effort && (
              <Badge size="sm" variant="default" tt="none">
                {EFFORT_LABEL[s.effort]} effort
              </Badge>
            )}
            {s.kind && (LOCK_REVIEW_KINDS as readonly string[]).includes(s.kind) && (
              <Badge size="sm" variant="default" tt="none">
                {KIND_LABEL[s.kind]}
              </Badge>
            )}
            {s.loops?.map((l) => (
              <Badge key={l} size="sm" variant="light" color="gray" tt="none">
                {l}
              </Badge>
            ))}
          </Group>
          {s.kind === 'name' && s.name && (
            <Text size="xs" mt={6}>
              One lock, "{s.name}"{s.about ? `: ${s.about}` : ''}
            </Text>
          )}
          <GroupList groups={groups} />
          <Refs refs={s.refs} source={review.source} />
          {s.state === 'named' && (
            <Text size="xs" mt={6} c="teal">
              Named "{s.name}": the Locks tab counts these jobs as one lock, past waits too.
            </Text>
          )}
          {s.state === 'asked' && (
            <Text size="xs" mt={6} c={s.reply ? 'teal' : 'violet'} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {s.reply ? `Done. ${s.repliedBy ?? 'The agent'}: ${withoutMoney(s.reply)}` : `${asked} was asked to do it. Its answer shows here.`}
            </Text>
          )}
          {doneAt && <Effect review={review} data={data} lockKey={lockKey} doneAt={doneAt} until={until} />}
        </div>
        <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
          {!s.state && (
            <>
              {canName && (
                <Tooltip label={`Names these groups of jobs "${s.name}" here, as the Name button in What's locked does`} multiline maw={240}>
                  <Button size="compact-xs" loading={busy === 'name'} onClick={() => void act('name')}>
                    Name them
                  </Button>
                </Tooltip>
              )}
              <Tooltip label="Asks the project's lead loop to do it (a session of the project if it has none): a comment it answers when it's done" multiline maw={240}>
                <Button size="compact-xs" variant={canName ? 'light' : 'filled'} loading={busy === 'do'} onClick={() => void act('do')}>
                  Do it
                </Button>
              </Tooltip>
              <Button size="compact-xs" variant="default" loading={busy === 'skip'} onClick={() => void act('skip')}>
                Skip
              </Button>
            </>
          )}
          {s.state === 'skipped' && (
            <Button size="compact-xs" variant="subtle" loading={busy === 'reset'} onClick={() => void act('reset')}>
              Skipped · undo
            </Button>
          )}
        </Group>
      </Group>
    </div>
  );
}

function Answer({ project, review, data, lockKey, until, onReviews, onNamed }: { project: string; review: LockReview; data: LocksResponse; lockKey: string; until: string | null; onReviews: (r: LockReview[]) => void; onNamed: () => void }) {
  const a = useMemo(() => withoutMoneyDeep(review.answer!), [review.answer]);
  const issues = [...a.issues].sort((x, y) => SEVERITY_ORDER[x.severity ?? 'low'] - SEVERITY_ORDER[y.severity ?? 'low']);
  // Do all names the groups it can here (as Name them does) and asks the lead loop for the rest.
  const toDo = review.answer!.suggestions.map((s, i) => [s, i] as const).filter(([s]) => !s.state);
  const [doingAll, setDoingAll] = useState(false);
  const doAll = async () => {
    setDoingAll(true);
    let done = 0;
    let named = 0;
    try {
      // One at a time: each answer carries the reviews as they are after it.
      for (const [s, index] of toDo) {
        const action = nameable(review, s) ? 'name' : 'do';
        const res = await api.lockReviewSuggestion({ project, review: review.id, index, action });
        onReviews(res.reviews);
        done++;
        if (action === 'name') named++;
      }
      const asked = done - named;
      notifySuccess([named ? `Named ${plural(named, 'lock')}` : '', asked ? `asked for ${plural(asked, 'suggestion')}` : ''].filter(Boolean).join(', ').replace(/^a/, 'A'));
    } catch (err) {
      notifyError(err, done ? `Did ${done} of ${toDo.length}, then couldn't go on` : "Couldn't do them");
    } finally {
      setDoingAll(false);
      if (named) onNamed();
    }
  };
  return (
    <Stack gap="md">
      <Paper radius="md" p="sm" className="am-review-summary">
        <Text size="xs" c="dimmed" mb={4}>
          Answered <RelativeTime iso={review.answeredAt!} size="xs" c="dimmed" /> by a fresh session on {review.machine}
          {review.cost?.seconds ? ` · took ${shortSpan(review.cost.seconds)}` : ''}
          {review.refsDropped ? ` · ${plural(review.refsDropped, 'reference')} left out (not files in the project)` : ''}
        </Text>
        <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
          {a.summary}
        </Text>
      </Paper>

      <div>
        <Group gap="xs" mb="xs">
          <ThemeIcon variant="light" color="blue" size="sm">
            <IconBulb size={14} />
          </ThemeIcon>
          <Text fw={600} size="sm" style={{ flex: 1 }}>
            What to change, most worth doing first
          </Text>
          {toDo.length > 0 && (
            <Tooltip
              label={`Does the ${plural(toDo.length, 'suggestion')} not acted on yet: names the groups of jobs it can here, and asks the project's lead loop for the rest`}
              multiline
              maw={280}
            >
              <Button size="compact-sm" loading={doingAll} onClick={() => void doAll()}>
                Do all ({toDo.length})
              </Button>
            </Tooltip>
          )}
        </Group>
        {a.suggestions.length === 0 ? (
          <Text size="xs" c="dimmed">
            It suggests no change.
          </Text>
        ) : (
          <Stack gap={0}>
            {a.suggestions.map((s, i) => (
              <Suggestion key={i} project={project} review={review} index={i} s={s} data={data} lockKey={lockKey} until={until} onReviews={onReviews} onNamed={onNamed} />
            ))}
          </Stack>
        )}
      </div>

      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
        <Part title="Issues found" color="red" icon={<IconBug size={14} />} items={issues} empty="None found." source={review.source} />
        <Part title="What's not working" color="orange" icon={<IconAlertTriangle size={14} />} items={a.notWorking} empty="Nothing named." source={review.source} />
      </SimpleGrid>
      <Part title="What's working: keep it" color="teal" icon={<IconCircleCheck size={14} />} items={a.working} empty="Nothing named." source={review.source} />

      <Accordion variant="separated" multiple>
        {a.answers.length > 0 && (
          <Accordion.Item value="answers">
            <Accordion.Control>
              <Text size="sm" fw={600}>
                Answers to the questions ({a.answers.length})
              </Text>
            </Accordion.Control>
            <Accordion.Panel>
              <Stack gap="md">
                {a.answers.map((x, i) => (
                  <div key={i}>
                    <Text size="sm" fw={600}>
                      {x.question}
                    </Text>
                    <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                      {x.answer}
                    </Text>
                    <Refs refs={x.refs} source={review.source} />
                  </div>
                ))}
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        )}
        <Accordion.Item value="facts">
          <Accordion.Control>
            <Text size="sm" fw={600}>
              What the reviewer was given
            </Text>
          </Accordion.Control>
          <Accordion.Panel>
            <Stack gap="xs">
              {review.findings.length > 0 && <Findings findings={review.findings} />}
              <Code block style={{ whiteSpace: 'pre-wrap' }}>
                {review.facts}
              </Code>
              <Text size="xs" c="dimmed">
                It also had the project's recent commits, which stay on {review.machine}.
              </Text>
            </Stack>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </Stack>
  );
}

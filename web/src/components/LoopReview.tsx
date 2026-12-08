// A loop review: one turn of making a loop better.
//   1. What the manager's own numbers show, with no one asked: the findings, there as soon as the
//      modal opens.
//   2. A reviewer explains them from the project: a fresh, read-only session in the loop's folder
//      on its PC (the loop's own agent when that can't be started), with the loop session's latest
//      runs tool by tool as evidence.
//   3. Its suggestions, the one that saves most first, each done (the loop's agent is asked, and
//      its reply says so) or skipped.
//   4. The runs since, set against the numbers from before.

import {
  LOOP_REVIEW_QUESTIONS,
  cadenceFlag,
  tokenCount,
  formatCadence,
  loopFindings,
  type LoopAsk,
  loopReviewMetrics,
  reviewTokens,
  percent,
  shortSpan,
  type LoopFinding,
  type LoopReview,
  type LoopReviewItem,
  type LoopReviewMetrics,
  type LoopReviewQuestionId,
  type LoopReviewSource,
  type LoopReviewSuggestion,
  type LoopView,
  withoutMoney,
  withoutMoneyDeep,
} from '@agent-manager-delux/shared';
import { Accordion, Alert, Anchor, Badge, Button, Checkbox, Code, Group, Loader, Modal, Paper, ScrollArea, SimpleGrid, Stack, Table, Tabs, Text, Textarea, ThemeIcon, Tooltip } from '@mantine/core';
import { IconAlertTriangle, IconBug, IconBulb, IconCircleCheck, IconClipboardCheck } from '@tabler/icons-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { diffLines, foldDiff } from '../lib/diff';
import { notifyError, notifySuccess } from '../lib/notify';
import { RelativeTime } from './Time';

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const SEVERITY_COLOR = { high: 'red', medium: 'orange', low: 'gray' } as const;
const EFFORT_LABEL = { small: 'Small', medium: 'Medium', large: 'Large' } as const;
const KIND_LABEL = { instructions: 'Instructions', code: 'Code', cadence: 'Cadence', 'other-loop': 'Another loop', other: 'Other' } as const;
/** The standing questions ticked to start with: the ones about a run's time and cost. */
/** The standing questions picked, kept in this browser once changed; all of them until then. */
const PICKED_KEY = 'am-loop-review-questions';
function savedQuestions(): string[] {
  const known = LOOP_REVIEW_QUESTIONS.map((q) => q.id as string);
  try {
    const raw = JSON.parse(localStorage.getItem(PICKED_KEY) ?? 'null') as unknown;
    if (Array.isArray(raw)) return raw.filter((id): id is string => typeof id === 'string' && known.includes(id));
  } catch {
    // Unreadable: start from all of them.
  }
  return known;
}
/** Runs since a review before the numbers are set against it. */
const RUNS_TO_COMPARE = 3;

const reviewOpen = (r: LoopReview) => !r.answeredAt && !r.failed;

/** The Review button on a loop's card, and the modal it opens. */
export function LoopReviewButton({ loop, loops, asks = [], onChanged }: { loop: LoopView; loops: LoopView[]; asks?: readonly LoopAsk[]; onChanged: () => void }) {
  const [opened, setOpened] = useState(false);
  const waiting = (loop.reviews ?? []).some(reviewOpen);
  const findings = useMemo(() => loopFindings(loop, loops, { asks }), [loop, loops, asks]);
  // The count is what waits on the owner: review suggestions neither asked for nor skipped yet.
  const undecided = (loop.reviews ?? []).reduce((n, r) => n + (r.undecided ?? 0), 0);
  return (
    <>
      <Tooltip
        label={
          waiting
            ? 'A review is under way'
            : undecided
              ? `Review: ${undecided} suggestion${undecided === 1 ? '' : 's'} to do or skip`
              : 'Review: how the loop is doing, and what would make it better'
        }
        multiline
        maw={260}
      >
        <Button
          variant={waiting ? 'light' : 'default'}
          size="compact-sm"
          leftSection={waiting ? <Loader size={12} /> : <IconClipboardCheck size={14} />}
          rightSection={
            undecided > 0 && !waiting ? (
              <Badge size="xs" circle color="orange">
                {undecided}
              </Badge>
            ) : undefined
          }
          onClick={() => setOpened(true)}
          aria-label={`Review ${loop.name}`}
          className={waiting ? 'am-review-waiting' : undefined}
        >
          Review
        </Button>
      </Tooltip>
      <Modal opened={opened} onClose={() => setOpened(false)} title={`Review: ${loop.title ?? loop.name}`} size="min(1280px, 94vw)" scrollAreaComponent={ScrollArea.Autosize}>
        {opened && <LoopReviewPanel loop={loop} findings={findings} onChanged={onChanged} />}
      </Modal>
    </>
  );
}

function LoopReviewPanel({ loop, findings, onChanged }: { loop: LoopView; findings: LoopFinding[]; onChanged: () => void }) {
  // The list every tab polls leaves the reviews' bodies out: they're read here, again when one changes.
  const [full, setFull] = useState<LoopReview[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const stamp = (loop.reviews ?? []).map((r) => `${r.id}:${r.answeredAt}:${r.failed}:${r.startedAt}:${r.launch?.status}:${r.reviewer}`).join('|');
  useEffect(() => {
    const ctl = new AbortController();
    api
      .loopReviews(loop.id, ctl.signal)
      .then((res) => (setFull(res.reviews), setFailed(null)))
      .catch((err: Error) => !ctl.signal.aborted && setFailed(err.message));
    return () => ctl.abort();
  }, [loop.id, stamp]);

  const reviews = full ?? loop.reviews ?? [];
  const answered = reviews.filter((r) => r.answer);
  const pending = reviews.find(reviewOpen) ?? null;
  const broken = !pending && reviews[0]?.failed ? reviews[0] : null;
  const [shown, setShown] = useState<string | null>(null);
  const review = answered.find((r) => r.id === shown) ?? answered[0];
  const [tab, setTab] = useState<string | null>(null);
  const active = tab ?? (review && !pending ? 'review' : 'now');

  const remove = async (r: LoopReview, done: string) => {
    try {
      await api.cancelLoopReview(loop.id, r.id);
      notifySuccess(done);
      onChanged();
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
          <Numbers metrics={loopReviewMetrics(loop)} />
          <Findings findings={findings} />
          {pending ? (
            <Pending loop={loop} review={pending} onCancel={() => void remove(pending, 'Review called off')} />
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
              <AskForm loop={loop} findings={findings} again={answered.length > 0} onAsked={onChanged} />
            </>
          )}
        </Stack>
      </Tabs.Panel>

      <Tabs.Panel value="review">
        {failed && !full && (
          <Text size="xs" c="red">
            Couldn't load the review: {failed}
          </Text>
        )}
        <Stack gap="md">
          <ReviewList loop={loop} reviews={reviews} shown={review?.id ?? null} onShow={setShown} />
          {review && !review.answer && <Loader size="sm" />}
          {review?.answer && <Answer loop={loop} review={review} until={nextAsked(reviews, review)} onChanged={onChanged} onReviews={setFull} />}
        </Stack>
      </Tabs.Panel>
    </Tabs>
  );
}

// ---- The numbers, and what they show ----

export function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Tooltip label={hint} disabled={!hint} multiline maw={240}>
      <div className="am-review-tile">
        <Text size="xs" c="dimmed">
          {label}
        </Text>
        <Text fw={600} style={{ fontVariantNumeric: 'tabular-nums' }}>
          {value}
        </Text>
      </div>
    </Tooltip>
  );
}

const show = {
  span: (v: number | null) => (v === null ? '–' : shortSpan(v)),
  share: (v: number | null) => (v === null ? '–' : percent(v)),
  tokens: (v: number | null) => (v === null ? '–' : tokenCount(v)),
  count: (v: number | null) => (v === null ? '–' : v.toFixed(2)),
};

function Numbers({ metrics: m }: { metrics: LoopReviewMetrics }) {
  if (m.runs === 0) {
    return (
      <Text size="sm" c="dimmed">
        No run of this loop has ended yet, so there are no numbers to go on.
      </Text>
    );
  }
  return (
    <div>
      <Text size="xs" c="dimmed" mb={6}>
        Over its last {m.runs} runs ({m.workRuns} with work)
      </Text>
      <SimpleGrid cols={{ base: 2, sm: 4, md: 7 }} spacing="xs">
        <Tile label="A run takes" value={show.span(m.runSeconds)} hint="A run with work, start to end, on average" />
        <Tile label="Nothing to do" value={show.share(m.idleShare)} hint="The share of runs that found nothing to do" />
        <Tile label="A run uses" value={show.tokens(m.tokensPerRun)} hint="Tokens a run uses (input, output and cache), averaged over runs that reported them: its requests, its sub-agents, and its session's work until the next run" />
        <Tile
          label="Extra, from the manager"
          value={show.share(m.managerShare ?? null)}
          hint="The share of a run's tokens used only because of Agent Manager Delux, already counted in what a run uses: its CLAUDE.md section, the agentctl commands the run makes and what they print, read again until the session is compacted, and the extra requests made only to carry on after an agentctl call in a step of its own. Over runs whose PC counts it."
        />
        <Tile label="Locked" value={show.share(m.lockedShare)} hint="The share of its time spent waiting for a lock" />
        <Tile label="Startup" value={show.share(m.orientShare)} hint="The share of its time in Orient: reading and deciding before it starts work. Runs from before Dec 3, 2026 also count work they never named a status for." />
        <Tile label="Finished a run" value={show.count(m.resultsPerRun)} hint="Reports of finished work per run" />
      </SimpleGrid>
    </div>
  );
}

export function Findings({ findings, empty }: { findings: LoopFinding[]; empty?: string }) {
  return (
    <div>
      <Text fw={600} size="sm" mb={6}>
        What the numbers show
      </Text>
      {findings.length === 0 ? (
        <Text size="sm" c="dimmed">
          {empty ?? 'Nothing stands out in its numbers. A review can still look at how it does its work.'}
        </Text>
      ) : (
        <Stack gap={8}>
          {findings.map((f) => (
            <Group key={f.id} gap="xs" wrap="nowrap" align="flex-start">
              <Badge size="xs" color={SEVERITY_COLOR[f.severity]} variant="filled" style={{ flexShrink: 0, marginTop: 3 }}>
                {f.severity}
              </Badge>
              <div>
                <Text size="sm" fw={500}>
                  {f.title}
                </Text>
                <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                  {f.detail}
                </Text>
              </div>
            </Group>
          ))}
        </Stack>
      )}
    </div>
  );
}

// ---- Asking, and waiting ----

function AskForm({ loop, findings, again, onAsked }: { loop: LoopView; findings: LoopFinding[]; again: boolean; onAsked: () => void }) {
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
  const [byLoopAgent, setByLoopAgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const fresh = loop.kind === 'claude-code' && !byLoopAgent;
  const ask = async () => {
    setBusy(true);
    try {
      const res = await api.askLoopReview({ id: loop.id, questions: picked as LoopReviewQuestionId[], ...(extra.trim() ? { extra: extra.trim() } : {}), ...(byLoopAgent ? { byLoopAgent: true } : {}) });
      notifySuccess(res.delivery);
      onAsked();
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
          {fresh
            ? `A fresh Claude Code session on ${loop.machine} reviews the loop from the project's folder. It can only read: it changes nothing. It gets these numbers, what the loop's session did in its latest runs tool by tool, and the project's recent commits, and explains the causes in the code.`
            : `${loop.agentName}, the loop's own agent, reviews it in its session: at once if messages are on for ${loop.machine}, at the loop's next run otherwise.`}
          {findings.length > 0 ? ` It is asked about each of the ${findings.length} thing${findings.length === 1 ? '' : 's'} above.` : ''}
        </Text>
        <Accordion variant="contained" chevronPosition="left">
          <Accordion.Item value="questions">
            <Accordion.Control>
              <Text size="sm">Standing questions ({picked.length} of {LOOP_REVIEW_QUESTIONS.length})</Text>
            </Accordion.Control>
            <Accordion.Panel>
              <Checkbox.Group value={picked} onChange={setPicked}>
                <Stack gap={6}>
                  {LOOP_REVIEW_QUESTIONS.map((q) => (
                    <Checkbox key={q.id} value={q.id} label={q.title} description={q.text} />
                  ))}
                </Stack>
              </Checkbox.Group>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
        <Textarea label="Anything else to ask" placeholder="Why did the tour runs get slower this week?" autosize minRows={2} maxRows={6} value={extra} onChange={(e) => setExtra(e.currentTarget.value)} />
        <Group justify="space-between" gap="xs" wrap="wrap">
          {loop.kind === 'claude-code' ? (
            <Checkbox
              size="xs"
              checked={byLoopAgent}
              onChange={(e) => setByLoopAgent(e.currentTarget.checked)}
              label="Ask the loop's own agent instead"
              description="It remembers why it did things, but grades its own work, and the review stays in its context"
            />
          ) : (
            <span />
          )}
          <Button size="xs" loading={busy} leftSection={<IconClipboardCheck size={14} />} onClick={() => void ask()}>
            Start the review
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}

/** Where a review asked and not answered has got to. */
function Pending({ loop, review, onCancel }: { loop: LoopView; review: LoopReview; onCancel: () => void }) {
  const fresh = review.reviewer === 'session';
  const steps: { label: string; at: string | null | undefined }[] = fresh
    ? [
        { label: 'Asked', at: review.askedAt },
        { label: `${loop.machine} took it`, at: review.launch?.sentAt },
        { label: 'Reviewer started', at: review.startedAt },
        { label: 'Answered', at: review.answeredAt },
      ]
    : [
        { label: review.sentNow ? 'Asked, sent to the session' : 'Asked', at: review.askedAt },
        { label: 'Handed over at a run', at: review.deliveredAt },
        { label: 'Agent began', at: review.startedAt },
        { label: 'Answered', at: review.answeredAt },
      ];
  const stopped = loop.agentState === 'stopped';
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
        {review.launch?.status === 'failed' && (
          <Alert color="orange" variant="light" p="xs">
            <Text size="xs">
              A fresh session couldn't be started on {loop.machine}: {review.launch.reason ?? 'no reason given'}. The loop's own agent was asked instead.
            </Text>
          </Alert>
        )}
        {!fresh && stopped && !review.startedAt && (
          <Alert color="orange" variant="light" p="xs">
            <Text size="xs">Its session is stopped: the agent gets this when the loop runs again. Resume the loop on its card to start it now.</Text>
          </Alert>
        )}
        <Text size="xs" c="dimmed">
          {fresh
            ? review.startedAt
              ? 'The reviewer is reading the project. A review takes a few minutes; this page shows it when it arrives.'
              : `Waiting for ${loop.machine} to check in, which it does every minute while a session is open there.`
            : 'The answer shows here when the agent sends it.'}
        </Text>
      </Stack>
    </Paper>
  );
}

// ---- The answer ----

/** A reference as a link to the file at the reviewed commit, or text to copy when the repo isn't on a known host. */
export function Refs({ refs, source }: { refs?: string[]; source?: LoopReviewSource | null }) {
  if (!refs?.length) return null;
  return (
    <Group gap={4} mt={4} wrap="wrap">
      {refs.map((r) => {
        const m = /^(.*?)(?::(\d+)(?:-(\d+))?)?$/.exec(r);
        const path = m?.[1] ?? r;
        const href = source?.fileBase ? `${source.fileBase}${path.split('/').map(encodeURIComponent).join('/')}${m?.[2] ? `#L${m[2]}${m[3] ? `-L${m[3]}` : ''}` : ''}` : null;
        return href ? (
          <Code key={r} className="am-review-ref" component="a" {...{ href, target: '_blank', rel: 'noreferrer' }}>
            {r}
          </Code>
        ) : (
          <Tooltip key={r} label="Copy">
            <Code
              className="am-review-ref"
              style={{ cursor: 'copy' }}
              onClick={() => {
                void navigator.clipboard?.writeText(r);
                notifySuccess(`Copied ${r}`);
              }}
            >
              {r}
            </Code>
          </Tooltip>
        );
      })}
    </Group>
  );
}

export function Part({ title, color, icon, items, empty, source }: { title: string; color: string; icon: ReactNode; items: LoopReviewItem[]; empty: string; source?: LoopReviewSource | null }) {
  return (
    <Paper withBorder radius="md" p="sm" className="am-review-part" style={{ borderTopColor: `var(--mantine-color-${color}-6)` }}>
      <Group gap="xs" mb="xs">
        <ThemeIcon variant="light" color={color} size="sm">
          {icon}
        </ThemeIcon>
        <Text fw={600} size="sm">
          {title}
        </Text>
        <Badge size="xs" variant="light" color={color}>
          {items.length}
        </Badge>
      </Group>
      {items.length === 0 ? (
        <Text size="xs" c="dimmed">
          {empty}
        </Text>
      ) : (
        <Stack gap="sm">
          {items.map((item, i) => (
            <div key={i}>
              <Group gap={6} wrap="nowrap" align="flex-start">
                {item.severity && (
                  <Badge size="xs" color={SEVERITY_COLOR[item.severity]} variant="filled" style={{ flexShrink: 0, marginTop: 2 }}>
                    {item.severity}
                  </Badge>
                )}
                <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {item.text}
                </Text>
              </Group>
              <Refs refs={item.refs} source={source} />
            </div>
          ))}
        </Stack>
      )}
    </Paper>
  );
}

/** When the review after this one was asked: the end of the runs this one is measured by. */
function nextAsked(reviews: LoopReview[], review: LoopReview): string | null {
  const later = reviews.filter((r) => r.askedAt > review.askedAt && !r.failed).map((r) => r.askedAt).sort();
  return later[0] ?? null;
}

const stamp = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** What became of a review's suggestions, in a few words. */
function suggestionTally(loop: LoopView, review: LoopReview): string {
  const all = review.answer?.suggestions ?? [];
  if (!all.length) return 'no suggestions';
  let done = 0;
  let waiting = 0;
  let skipped = 0;
  for (const s of all) {
    if (s.state === 'skipped') skipped++;
    else if (s.state === 'asked') loop.comments.find((c) => c.id === s.commentId)?.reply ? done++ : waiting++;
  }
  const open = all.length - done - waiting - skipped;
  const parts = [done && `${done} done`, waiting && `${waiting} with the agent`, skipped && `${skipped} skipped`, open && `${open} not acted on`].filter(Boolean);
  return `${all.length} suggestion${all.length === 1 ? '' : 's'}: ${parts.join(', ')}`;
}

/** Every review the loop keeps, newest first: when, by whom, what came of it. The one picked opens below. */
function ReviewList({ loop, reviews, shown, onShow }: { loop: LoopView; reviews: LoopReview[]; shown: string | null; onShow: (id: string) => void }) {
  const sorted = [...reviews].sort((a, b) => b.askedAt.localeCompare(a.askedAt));
  return (
    <Stack gap={4}>
      {sorted.map((r) => {
        const who = r.reviewer === 'session' ? 'fresh session' : "loop's agent";
        let what: ReactNode;
        if (r.failed) {
          what = <Text span size="xs" c="dimmed">No answer: {r.failed}</Text>;
        } else if (!r.answer) {
          what = (
            <Group gap={6} wrap="nowrap">
              <Loader size={10} />
              <Text span size="xs" c="dimmed">Under way</Text>
            </Group>
          );
        } else {
          const after = loopReviewMetrics(loop, r.answeredAt, nextAsked(reviews, r));
          const tokens = reviewTokens(r.metrics, after);
          const moves =
            after.runs >= RUNS_TO_COMPARE
              ? [
                  tokens.before !== null && tokens.since !== null && `a run ${show.tokens(tokens.before)} → ${show.tokens(tokens.since)}`,
                  r.metrics.idleShare !== null && after.idleShare !== null && `idle ${show.share(r.metrics.idleShare)} → ${show.share(after.idleShare)}`,
                ].filter(Boolean)
              : [`${after.runs} run${after.runs === 1 ? '' : 's'} since, too few to compare`];
          what = <Text span size="xs" c="dimmed">{[suggestionTally(loop, r), ...moves].join(' · ')}</Text>;
        }
        const picked = r.id === shown;
        return (
          <Paper
            key={r.id}
            withBorder
            radius="sm"
            px="sm"
            py={6}
            component={r.answer ? 'button' : 'div'}
            onClick={r.answer ? () => onShow(r.id) : undefined}
            className={`am-review-row${picked ? ' am-review-row-picked' : ''}${r.failed ? ' am-review-row-failed' : ''}`}
            aria-pressed={r.answer ? picked : undefined}
          >
            <Group gap="xs" wrap="nowrap" align="baseline">
              <Text span size="sm" fw={picked ? 700 : 500} style={{ whiteSpace: 'nowrap' }}>
                {stamp(r.answeredAt ?? r.askedAt)}
              </Text>
              <Text span size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                {who}
              </Text>
              {what}
            </Group>
          </Paper>
        );
      })}
    </Stack>
  );
}

/** One suggestion's effect: the loop's numbers when the review was asked, against its runs since the agent said it was done. */
function Effect({ loop, review, doneAt, until }: { loop: LoopView; review: LoopReview; doneAt: string; until: string | null }) {
  const before = review.metrics;
  const after = loopReviewMetrics(loop, doneAt, until);
  const tokens = reviewTokens(before, after);
  if (after.runs < RUNS_TO_COMPARE) {
    return (
      <Text size="xs" c="dimmed" mt={6}>
        {until
          ? `Only ${after.runs} run${after.runs === 1 ? '' : 's'} ended between this being done and the next review, too few to show its effect.`
          : `Its effect shows once ${RUNS_TO_COMPARE} runs have ended since it was done (${after.runs} so far).`}
      </Text>
    );
  }

  // Lower is better for all but the last.
  const rows: { label: string; a: number | null; b: number | null; fmt: (v: number | null) => string; lowerIsBetter: boolean }[] = [
    { label: 'A run takes', a: before.runSeconds, b: after.runSeconds, fmt: show.span, lowerIsBetter: true },
    { label: 'A run uses', a: tokens.before, b: tokens.since, fmt: show.tokens, lowerIsBetter: true },
    { label: 'Runs with nothing to do', a: before.idleShare, b: after.idleShare, fmt: show.share, lowerIsBetter: true },
    { label: 'Locked', a: before.lockedShare, b: after.lockedShare, fmt: show.share, lowerIsBetter: true },
    { label: 'Startup', a: before.orientShare, b: after.orientShare, fmt: show.share, lowerIsBetter: true },
    { label: 'Finished work a run', a: before.resultsPerRun, b: after.resultsPerRun, fmt: show.count, lowerIsBetter: false },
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
            <Table.Th>Before ({before.runs} runs)</Table.Th>
            <Table.Th>After ({after.runs} runs)</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows
            .filter((r) => r.a !== null && r.b !== null)
            .map((r) => {
              const change = r.a! > 0 ? (r.b! - r.a!) / r.a! : r.b! > 0 ? 1 : 0;
              const moved = Math.abs(change) >= 0.1 && Math.abs(r.b! - r.a!) > 1e-9;
              const better = moved && (change < 0) === r.lowerIsBetter;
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
        Few runs move a lot by chance, and other changes made at the same time count here too: read it as a direction, not a result.
      </Text>
    </Paper>
  );
}

function Suggestion({ loop, review, index, s, until, onReviews, onChanged }: { loop: LoopView; review: LoopReview; index: number; s: LoopReviewSuggestion; until: string | null; onReviews: (r: LoopReview[]) => void; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (action: 'do' | 'skip' | 'reset') => {
    setBusy(action);
    try {
      const res = await api.reviewSuggestion({ id: loop.id, review: review.id, index, action });
      if (action === 'do') notifySuccess(`Asked the loop's agent to do it. ${res.delivery}`);
      onReviews(res.reviews);
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't do that");
    } finally {
      setBusy(null);
    }
  };
  const comment = s.commentId ? loop.comments.find((c) => c.id === s.commentId) : undefined;
  const done = s.state === 'asked' && comment?.reply;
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
                Saves {s.saves.replace(/^saves\s+/i, '')}
              </Badge>
            )}
            {s.effort && (
              <Badge size="sm" variant="default" tt="none">
                {EFFORT_LABEL[s.effort]} effort
              </Badge>
            )}
            {s.kind && (
              <Badge size="sm" variant="default" tt="none">
                {KIND_LABEL[s.kind]}
              </Badge>
            )}
          </Group>
          <Refs refs={s.refs} source={review.source} />
          {s.state === 'asked' && (
            <Text size="xs" mt={6} c={done ? 'teal' : 'violet'} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {done ? `Done. The agent: ${withoutMoney(comment!.reply!)}` : `The loop's agent was asked to do it${comment ? '' : ' (its comment is no longer kept)'}. Its answer shows here.`}
            </Text>
          )}
          {done && comment!.repliedAt && <Effect loop={loop} review={review} doneAt={comment!.repliedAt} until={until} />}
        </div>
        <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
          {!s.state && (
            <>
              <Tooltip label="Asks the loop's agent to do it: a comment on the loop, which it answers when it's done" multiline maw={240}>
                <Button size="compact-xs" loading={busy === 'do'} onClick={() => void act('do')}>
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

function InstructionsChange({ loop, suggested, onChanged }: { loop: LoopView; suggested: string; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const current = loop.instructions ?? '';
  const same = suggested.trim() === current.trim();
  const lines = useMemo(() => foldDiff(diffLines(current, suggested)), [current, suggested]);
  const added = lines.filter((l) => l.type === 'add').length;
  const removed = lines.filter((l) => l.type === 'del').length;
  const apply = async () => {
    if (!window.confirm("Replace the loop's instructions with these? The agent gets them at its next run. The ones in use now stay in the instructions' history.")) return;
    setBusy(true);
    try {
      await api.updateLoop(loop.id, { instructions: suggested });
      notifySuccess('Instructions replaced: the agent gets them at its next run');
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't change the instructions");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Accordion variant="contained" chevronPosition="left">
      <Accordion.Item value="instructions">
        <Accordion.Control>
          <Text size="sm">
            New instructions{' '}
            <Text span size="xs" c="dimmed">
              {same ? 'in use' : `${added} line${added === 1 ? '' : 's'} added, ${removed} taken out`}
            </Text>
          </Text>
        </Accordion.Control>
        <Accordion.Panel>
          <Stack gap="xs">
            <div className="am-review-diff">
              {lines.map((l, i) =>
                l.type === 'fold' ? (
                  <div key={i} data-type="fold">
                    {l.count} line{l.count === 1 ? '' : 's'} the same
                  </div>
                ) : (
                  <div key={i} data-type={l.type}>
                    <span aria-hidden>{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>
                    {l.text || ' '}
                  </div>
                ),
              )}
            </div>
            <Group justify="flex-end">
              <Button size="xs" variant="light" disabled={same} loading={busy} onClick={() => void apply()}>
                {same ? 'In use' : 'Use these instructions'}
              </Button>
            </Group>
          </Stack>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}

function Answer({ loop, review, until, onChanged, onReviews }: { loop: LoopView; review: LoopReview; until: string | null; onChanged: () => void; onReviews: (r: LoopReview[]) => void }) {
  const a = useMemo(() => withoutMoneyDeep(review.answer!), [review.answer]);
  const [busy, setBusy] = useState(false);
  const issues = [...a.issues].sort((x, y) => SEVERITY_ORDER[x.severity ?? 'low'] - SEVERITY_ORDER[y.severity ?? 'low']);
  const askCadence = async () => {
    setBusy(true);
    try {
      await api.updateLoop(loop.id, { cadenceSeconds: a.cadenceSeconds! });
      notifySuccess(`Every ${formatCadence(a.cadenceSeconds!)} now: its agent is told to reschedule`);
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't change the cadence");
    } finally {
      setBusy(false);
    }
  };
  const sameCadence = a.cadenceSeconds && a.cadenceSeconds === loop.cadenceSeconds;
  const open = a.suggestions.map((s, i) => [s, i] as const).filter(([s]) => !s.state);
  // Do all leaves the cadence out: a cadence change is the owner's to ask for, with its own button.
  const toDo = open.filter(([s]) => s.kind !== 'cadence');
  const [doingAll, setDoingAll] = useState(false);
  const doAll = async () => {
    setDoingAll(true);
    let asked = 0;
    try {
      // One at a time: each answer carries the reviews as they are after it.
      for (const [, index] of toDo) {
        const res = await api.reviewSuggestion({ id: loop.id, review: review.id, index, action: 'do' });
        onReviews(res.reviews);
        asked++;
      }
      notifySuccess(`Asked the loop's agent for ${asked} suggestion${asked === 1 ? '' : 's'}`);
    } catch (err) {
      notifyError(err, asked ? `Asked for ${asked} of ${toDo.length}, then couldn't go on` : "Couldn't ask for them");
    } finally {
      setDoingAll(false);
      onChanged();
    }
  };
  const by = review.reviewer === 'session' ? `a fresh session on ${loop.machine}` : `${loop.agentName}, the loop's own agent`;
  return (
    <Stack gap="md">
      <Paper radius="md" p="sm" className="am-review-summary">
        <Text size="xs" c="dimmed" mb={4}>
          Answered <RelativeTime iso={review.answeredAt!} size="xs" c="dimmed" /> by {by}
          {review.cost?.seconds ? ` · took ${shortSpan(review.cost.seconds)}` : ''}
          {review.refsDropped ? ` · ${review.refsDropped} reference${review.refsDropped === 1 ? '' : 's'} left out (not files in the project)` : ''}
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
              label={`Asks the loop's agent to do the ${toDo.length} suggestion${toDo.length === 1 ? '' : 's'} not acted on yet. The cadence and the new instructions below stay yours to use or not.`}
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
              <Suggestion key={i} loop={loop} review={review} index={i} s={s} until={until} onReviews={onReviews} onChanged={onChanged} />
            ))}
          </Stack>
        )}
        {(a.instructions || a.cadenceSeconds) && (
          <Stack gap="xs" mt="sm">
            {a.cadenceSeconds && (
              <Group justify="space-between" wrap="wrap">
                <Text size="sm">
                  It suggests running every {formatCadence(a.cadenceSeconds)}
                  {loop.cadenceSeconds ? ` (now ${formatCadence(loop.cadenceSeconds)})` : ''}
                </Text>
                <Button size="xs" variant="light" disabled={Boolean(sameCadence)} loading={busy} onClick={() => void askCadence()}>
                  {sameCadence ? 'Already asked' : `Ask for ${cadenceFlag(a.cadenceSeconds)}`}
                </Button>
              </Group>
            )}
            {a.instructions && <InstructionsChange loop={loop} suggested={a.instructions} onChanged={onChanged} />}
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
              {review.reviewer === 'session' && (
                <Text size="xs" c="dimmed">
                  It also had what the loop's session did in its latest runs, tool by tool, and the project's recent commits. Those stay on {loop.machine}.
                </Text>
              )}
            </Stack>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </Stack>
  );
}

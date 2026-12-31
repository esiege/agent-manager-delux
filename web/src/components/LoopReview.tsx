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
  LOOP_REVIEWS_AT_ONCE,
  cadenceFlag,
  tokenCount,
  formatCadence,
  loopFindings,
  type LoopAsk,
  loopReviewMetrics,
  loopSuggestionEffect,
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
import { Accordion, Alert, Anchor, Badge, Button, Checkbox, Code, Group, Loader, Modal, Paper, ScrollArea, SimpleGrid, Stack, Table, Tabs, Text, Textarea, ThemeIcon, Tooltip, UnstyledButton } from '@mantine/core';
import { IconAlertTriangle, IconBug, IconBulb, IconChecks, IconChevronRight, IconCircleCheck, IconClipboardCheck } from '@tabler/icons-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { diffLines, foldDiff } from '../lib/diff';
import { waitingSuggestions, type WaitingSuggestion } from '../lib/loopReviews';
import { notifyError, notifySuccess } from '../lib/notify';
import { RelativeTime } from './Time';
import { AnswerLine, EffectTable, UndoesBadge, filedNotDone, suggestionDoneAt } from './SuggestionOutcome';
import { useDraft } from '../lib/useDraft';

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
/** What waits on the owner: review suggestions neither asked for nor skipped yet. */
const undecidedOf = (loop: LoopView) => (loop.reviews ?? []).reduce((n, r) => n + (r.undecided ?? 0), 0);

export function LoopReviewButton({ loop, loops, asks = [], onChanged }: { loop: LoopView; loops: LoopView[]; asks?: readonly LoopAsk[]; onChanged: () => void }) {
  const [opened, setOpened] = useState(false);
  const waiting = (loop.reviews ?? []).some(reviewOpen);
  const findings = useMemo(() => loopFindings(loop, loops, { asks }), [loop, loops, asks]);
  const undecided = undecidedOf(loop);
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

/** The standing questions picked, and setting them: one pick for every loop, kept in this browser. */
function usePickedQuestions(): [string[], (next: string[]) => void] {
  const [picked, setPicked] = useState<string[]>(savedQuestions);
  const pick = (next: string[]) => {
    setPicked(next);
    try {
      localStorage.setItem(PICKED_KEY, JSON.stringify(next));
    } catch {
      // Storage full or off: the pick still holds for now.
    }
  };
  return [picked, pick];
}

function StandingQuestions({ picked, onPick }: { picked: string[]; onPick: (next: string[]) => void }) {
  return (
    <Accordion variant="contained" chevronPosition="left">
      <Accordion.Item value="questions">
        <Accordion.Control>
          <Text size="sm">Standing questions ({picked.length} of {LOOP_REVIEW_QUESTIONS.length})</Text>
        </Accordion.Control>
        <Accordion.Panel>
          <Checkbox.Group value={picked} onChange={onPick}>
            <Stack gap={6}>
              {LOOP_REVIEW_QUESTIONS.map((q) => (
                <Checkbox key={q.id} value={q.id} label={q.title} description={q.text} />
              ))}
            </Stack>
          </Checkbox.Group>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}

/** One waiting suggestion, in about 5 words; a click opens the whole of it below. */
function SuggestionLine({ s }: { s: WaitingSuggestion }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <UnstyledButton onClick={() => setOpen(!open)} aria-expanded={open} style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%' }}>
        <IconChevronRight size={12} style={{ flexShrink: 0, opacity: 0.6, transform: open ? 'rotate(90deg)' : undefined }} />
        <Text size="xs" c={open ? undefined : 'dimmed'} truncate>
          {s.short}
        </Text>
      </UnstyledButton>
      {open && (
        <Text size="xs" c="dimmed" pl={16} pb={6} style={{ overflowWrap: 'anywhere' }}>
          {s.text}
          {s.saves ? ` (saves ${s.saves})` : ''}
        </Text>
      )}
    </div>
  );
}

/** A loop's waiting suggestions, about 5 words each. */
function SuggestionLines({ lines }: { lines: WaitingSuggestion[] | 'failed' | undefined }) {
  if (!lines) return <Loader size="xs" mt={4} />;
  if (lines === 'failed') {
    return (
      <Text size="xs" c="red">
        Couldn't load its suggestions. Open Review on its card to read them.
      </Text>
    );
  }
  return (
    <Stack gap={2} mt={2}>
      {lines.map((s) => (
        <SuggestionLine key={s.key} s={s} />
      ))}
    </Stack>
  );
}

/** Approve all: every suggestion waiting on the loops shown, asked of their agents in one go. */
function ApproveAll({ loops, count, project, onReviewAll, onChanged }: { loops: LoopView[]; count: number; project: string | null; onReviewAll: () => void; onChanged: () => void }) {
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const withSome = loops.filter((l) => undecidedOf(l) > 0);
  // The list every tab polls leaves the suggestions' text out: read here while the dialog is open.
  const [texts, setTexts] = useState<Record<string, WaitingSuggestion[] | 'failed'>>({});
  const stamp = withSome.map((l) => `${l.id}:${undecidedOf(l)}`).join('|');
  useEffect(() => {
    if (!opened || !stamp) return;
    const ctl = new AbortController();
    for (const id of stamp.split('|').map((part) => part.split(':')[0]!)) {
      api
        .loopReviews(id, ctl.signal)
        .then((res) => !ctl.signal.aborted && setTexts((t) => ({ ...t, [id]: waitingSuggestions(res.reviews) })))
        .catch(() => !ctl.signal.aborted && setTexts((t) => ({ ...t, [id]: 'failed' })));
    }
    return () => ctl.abort();
  }, [opened, stamp]);
  const approve = async () => {
    setBusy(true);
    try {
      const res = await api.approveAllSuggestions(withSome.map((l) => l.id));
      notifySuccess(`${res.approved} ${res.approved === 1 ? 'suggestion' : 'suggestions'} approved: ${res.loops === 1 ? 'the loop does it' : 'each loop does its own'} now, or at its next run`);
      setOpened(false);
    } catch (err) {
      notifyError(err, "Couldn't approve them all");
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  return (
    <>
      <Button size="compact-sm" variant="light" color="orange" leftSection={<IconChecks size={14} />} onClick={() => setOpened(true)}>
        Approve all ({count})
      </Button>
      <Modal opened={opened} onClose={() => !busy && setOpened(false)} title={`Approve ${count === 1 ? 'the suggestion' : `all ${count} suggestions`}${project ? ` for ${project}` : ''}?`} size="xl">
        <Stack gap="md">
          <Text size="sm" c="dimmed">
            Each loop's agent is asked to do what its reviews suggest, as Do it on each one would. It checks each against the code first. Click one to read it in full. To skip some, open Review on the loop's card.
          </Text>
          {/* Not a ScrollArea: its content grows as wide as the longest line, so none would be cut short. */}
          <div style={{ maxHeight: '50vh', overflowY: 'auto', paddingRight: 8 }}>
            <Stack gap="md">
              {withSome.map((l) => (
                <div key={l.id}>
                  <Group justify="space-between" wrap="nowrap" gap="sm">
                    <Text size="sm" fw={600} truncate>
                      {l.title ?? l.name}
                      {!project && l.project ? (
                        <Text span size="xs" c="dimmed">
                          {' '}
                          {l.project}
                        </Text>
                      ) : null}
                    </Text>
                    <Badge size="sm" variant="light" color="orange" style={{ flexShrink: 0 }}>
                      {undecidedOf(l)}
                    </Badge>
                  </Group>
                  <SuggestionLines lines={texts[l.id]} />
                </div>
              ))}
            </Stack>
          </div>
          <Group justify="space-between">
            <Anchor
              component="button"
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => {
                setOpened(false);
                onReviewAll();
              }}
            >
              Start new reviews instead
            </Anchor>
            <Group gap="xs">
              <Button variant="default" disabled={busy} onClick={() => setOpened(false)}>
                Cancel
              </Button>
              <Button loading={busy} onClick={() => void approve()}>
                Approve {count}
              </Button>
            </Group>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

/**
 * Review all: a review of each loop shown, asked in one go. One already under review is left as it
 * is. While reviews' suggestions wait on the owner, the button approves those instead.
 */
export function ReviewAllLoops({ loops, project, onChanged }: { loops: LoopView[]; project: string | null; onChanged: () => void }) {
  const [opened, setOpened] = useState(false);
  const [picked, setPicked] = usePickedQuestions();
  const [extra, setExtra] = useState('');
  // What's unticked, not what's ticked: a loop that shows up meanwhile is in.
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const [done, setDone] = useState<number | null>(null);
  const underWay = (l: LoopView) => (l.reviews ?? []).some(reviewOpen);
  const free = loops.filter((l) => !underWay(l));
  const chosen = free.filter((l) => !leftOut.includes(l.id));
  const byOwnAgent = chosen.filter((l) => l.kind !== 'claude-code').length;
  const busy = done !== null;
  const undecided = loops.reduce((n, l) => n + undecidedOf(l), 0);
  const close = () => {
    if (busy) return;
    setOpened(false);
    setExtra('');
    setLeftOut([]);
  };
  const start = async () => {
    const failed: string[] = [];
    let asked = 0;
    setDone(0);
    for (const [i, l] of chosen.entries()) {
      try {
        await api.askLoopReview({ id: l.id, questions: picked as LoopReviewQuestionId[], ...(extra.trim() ? { extra: extra.trim() } : {}) });
        asked += 1;
      } catch (err) {
        failed.push(`${l.title ?? l.name}: ${(err as Error).message}`);
      }
      setDone(i + 1);
    }
    setDone(null);
    onChanged();
    if (asked) notifySuccess(`${asked} ${asked === 1 ? 'review' : 'reviews'} asked for. Each shows on its loop's Review button when it's answered.`);
    // The dialog stays open on a failure, with what was typed: the loops asked show as under review.
    if (failed.length) notifyError(new Error(failed.join('; ')), `Couldn't start ${failed.length} of ${chosen.length} reviews`);
    else {
      setOpened(false);
      setExtra('');
      setLeftOut([]);
    }
  };
  return (
    <>
      {undecided > 0 ? (
        <ApproveAll loops={loops} count={undecided} project={project} onReviewAll={() => setOpened(true)} onChanged={onChanged} />
      ) : (
        <Button size="compact-sm" variant="default" leftSection={<IconClipboardCheck size={14} />} onClick={() => setOpened(true)}>
          Review all
        </Button>
      )}
      <Modal opened={opened} onClose={close} title={`Review ${project ? `the loops of ${project}` : 'all loops'}`} size="lg">
        <Stack gap="md">
          <Text size="sm" c="dimmed">
            Each loop gets a review of its own: a fresh, read-only Claude Code session on its PC, asked about what that loop's numbers show. Each one uses tokens. A PC runs {LOOP_REVIEWS_AT_ONCE} at a time; the rest wait their turn.
            {byOwnAgent > 0 ? ` ${byOwnAgent} of them ${byOwnAgent === 1 ? "isn't a Claude Code loop: its own agent reviews it" : "aren't Claude Code loops: their own agents review them"}.` : ''}
          </Text>
          <Stack gap={6}>
            <Checkbox
              label={`All loops (${chosen.length} of ${free.length})`}
              fw={600}
              checked={free.length > 0 && chosen.length === free.length}
              indeterminate={chosen.length > 0 && chosen.length < free.length}
              disabled={busy || !free.length}
              onChange={() => setLeftOut(chosen.length === free.length ? free.map((l) => l.id) : [])}
            />
            <ScrollArea.Autosize mah={280}>
              <Stack gap={6} pl="lg">
                {loops.map((l) => (
                  <Checkbox
                    key={l.id}
                    size="xs"
                    label={l.title ?? l.name}
                    description={[project ? null : l.project, l.machine, underWay(l) ? 'a review is under way' : null].filter(Boolean).join(' · ')}
                    checked={!underWay(l) && !leftOut.includes(l.id)}
                    disabled={busy || underWay(l)}
                    onChange={(e) => setLeftOut(e.currentTarget.checked ? leftOut.filter((id) => id !== l.id) : [...leftOut, l.id])}
                  />
                ))}
              </Stack>
            </ScrollArea.Autosize>
          </Stack>
          <StandingQuestions picked={picked} onPick={setPicked} />
          <Textarea label="Anything else to ask every one of them" autosize minRows={2} maxRows={6} value={extra} disabled={busy} onChange={(e) => setExtra(e.currentTarget.value)} />
          <Group justify="flex-end">
            <Button variant="default" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button disabled={busy || !chosen.length} leftSection={busy ? <Loader size={14} /> : <IconClipboardCheck size={14} />} onClick={() => void start()}>
              {busy ? `Asked ${done} of ${chosen.length}` : `Start ${chosen.length} ${chosen.length === 1 ? 'review' : 'reviews'}`}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

function AskForm({ loop, findings, again, onAsked }: { loop: LoopView; findings: LoopFinding[]; again: boolean; onAsked: () => void }) {
  const [picked, setPicked] = usePickedQuestions();
  const [extra, setExtra] = useDraft(`review.loop.${loop.id}`);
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
        <StandingQuestions picked={picked} onPick={setPicked} />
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
              : review.launch?.heldAt && !review.launch.sentAt
                ? `Waiting its turn: ${loop.machine} runs ${LOOP_REVIEWS_AT_ONCE} reviews at a time.`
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
  let filed = 0;
  let waiting = 0;
  let skipped = 0;
  for (const s of all) {
    if (s.state === 'skipped') skipped++;
    else if (s.state === 'asked') {
      const c = loop.comments.find((x) => x.id === s.commentId);
      if (c?.reply && suggestionDoneAt(s, c.repliedAt)) done++;
      else if (filedNotDone(s)) filed++;
      else waiting++;
    }
  }
  const open = all.length - done - filed - waiting - skipped;
  const parts = [done && `${done} done`, filed && `${filed} filed as tasks`, waiting && `${waiting} with the agent`, skipped && `${skipped} skipped`, open && `${open} not acted on`].filter(Boolean);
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

/** One suggestion's effect: the loop's numbers when the review was asked, against its runs since its change was in. */
function Effect({ loop, review, doneAt, until }: { loop: LoopView; review: LoopReview; doneAt: string; until: string | null }) {
  const effect = loopSuggestionEffect(loop, review.metrics, doneAt, until);
  const runs = effect.afterText.replace(/ runs$/, '');
  return (
    <EffectTable
      effect={effect}
      tooSoon={
        until
          ? `Only ${runs} run${runs === '1' ? '' : 's'} ended between this being done and the next review, too few to show its effect.`
          : `Its effect shows once ${RUNS_TO_COMPARE} runs have ended since it was done (${runs} so far).`
      }
    />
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
  // Done once the change is in: an answer that filed it as tasks isn't, until they are.
  const doneAt = s.state === 'asked' && comment?.reply ? suggestionDoneAt(s, comment.repliedAt) : null;
  const done = Boolean(doneAt);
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
            <UndoesBadge undoes={s.undoes} />
          </Group>
          <Refs refs={s.refs} source={review.source} />
          {s.state === 'asked' && (
            <AnswerLine reply={comment?.reply} by="The agent" progress={s.progress} waiting={`The loop's agent was asked to do it${comment ? '' : ' (its comment is no longer kept)'}. Its answer shows here.`} />
          )}
          {doneAt && (!until || doneAt < until) && <Effect loop={loop} review={review} doneAt={doneAt} until={until} />}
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
              {review.earlier && (
                <>
                  <Text size="xs" fw={600}>
                    Earlier reviews and what came of them: it was asked to keep what worked and may suggest undoing what didn't
                  </Text>
                  <Code block style={{ whiteSpace: 'pre-wrap' }}>
                    {review.earlier}
                  </Code>
                </>
              )}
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

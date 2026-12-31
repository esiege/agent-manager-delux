// Where a project's tokens go, reviewed, from the Reporting tab's Token usage subtab, like a lock or a
// loop: what the manager's numbers show with no one asked (findings), then a fresh, read-only session
// in the project's folder, which reads the instructions and scripts behind them and answers how to do
// the same work with fewer tokens. Its suggestions are asked of the project's lead loop (a comment it
// answers), or skipped. See shared/src/tokenReview.ts.

import {
  TOKEN_REVIEW_DAYS,
  TOKEN_REVIEW_KINDS,
  TOKEN_REVIEW_QUESTIONS,
  shortSpan,
  tokenCount,
  withoutMoney,
  withoutMoneyDeep,
  type TokenReview,
  type TokenReviewKind,
  type TokenReviewQuestionId,
  type TokenReviewSuggestion,
} from '@agent-manager-delux/shared';
import {
  Accordion,
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Code,
  Group,
  Loader,
  Menu,
  Modal,
  Paper,
  ScrollArea,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Tabs,
  Text,
  Textarea,
  ThemeIcon,
  Tooltip,
} from '@mantine/core';
import { IconAlertTriangle, IconBug, IconBulb, IconChevronDown, IconCircleCheck, IconZoomQuestion } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';
import { Findings, Part, Refs } from './LoopReview';
import { RelativeTime } from './Time';
import { AnswerLine, EffectTable, UndoesBadge, filedNotDone, suggestionDoneAt } from './SuggestionOutcome';
import { useDraft } from '../lib/useDraft';

const POLL_MS = 30_000;
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const EFFORT_LABEL = { small: 'Small', medium: 'Medium', large: 'Large' } as const;
const KIND_LABEL: Record<TokenReviewKind, string> = {
  instructions: 'Instructions',
  script: 'A script',
  loop: 'Loop',
  model: 'Model or effort',
  other: 'Other',
};
const PICKED_KEY = 'am-token-review-questions';

function savedQuestions(): string[] {
  const known = TOKEN_REVIEW_QUESTIONS.map((q) => q.id as string);
  try {
    const raw = JSON.parse(localStorage.getItem(PICKED_KEY) ?? 'null') as unknown;
    if (Array.isArray(raw)) return raw.filter((id): id is string => typeof id === 'string' && known.includes(id));
  } catch {
    // Unreadable: start from all of them.
  }
  return known;
}

const reviewOpen = (r: TokenReview) => !r.answeredAt && !r.failed;
const stamp = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const undecided = (r: TokenReview) => (r.answer?.suggestions ?? []).filter((s) => !s.state).length;
const periodText = (days: number) => (days === 1 ? '24 hours' : `${days} days`);

/** The Review button, and the modal it opens: for the project picked on the page, or one picked from its menu (most tokens first). */
export function TokenReviewButton({ project, projects }: { project: string | null; projects: readonly string[] }) {
  const [picked, setPicked] = useState<string | null>(null);
  if (project) return <ProjectReviewButton project={project} onOpen={() => setPicked(project)} picked={picked} onClose={() => setPicked(null)} />;
  return (
    <>
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <Button variant="default" leftSection={<IconZoomQuestion size={16} />} rightSection={<IconChevronDown size={14} />} disabled={!projects.length}>
            Review a project
          </Button>
        </Menu.Target>
        <Menu.Dropdown mah={360} style={{ overflowY: 'auto' }}>
          <Menu.Label>Whose tokens? Most used first</Menu.Label>
          {projects.map((p) => (
            <Menu.Item key={p} onClick={() => setPicked(p)}>
              {p}
            </Menu.Item>
          ))}
        </Menu.Dropdown>
      </Menu>
      {picked && <ReviewModal project={picked} onClose={() => setPicked(null)} />}
    </>
  );
}

const useReviews = (project: string) =>
  usePolling(`tokens:reviews:${project.toLowerCase()}`, (signal) => api.tokenReviews(project, null, signal), { intervalMs: POLL_MS });

function ProjectReviewButton({ project, picked, onOpen, onClose }: { project: string; picked: string | null; onOpen: () => void; onClose: () => void }) {
  const reviews = useReviews(project).data?.reviews ?? [];
  const waiting = reviews.some(reviewOpen);
  const toDecide = reviews.reduce((n, r) => n + undecided(r), 0);
  const hint = waiting
    ? `A review of ${project}'s tokens is under way`
    : toDecide
      ? `${plural(toDecide, 'suggestion')} from a review of ${project}'s tokens to do or skip`
      : `Have ${project}'s token usage reviewed: what is wasted, what brings the most in, and what to change`;
  return (
    <>
      <Tooltip label={hint} multiline maw={260}>
        <Button
          variant={waiting ? 'light' : 'default'}
          leftSection={waiting ? <Loader size={10} /> : <IconZoomQuestion size={16} />}
          rightSection={
            toDecide > 0 && !waiting ? (
              <Badge size="xs" circle color="orange">
                {toDecide}
              </Badge>
            ) : undefined
          }
          onClick={onOpen}
          className={waiting ? 'am-review-waiting' : undefined}
          aria-label={`Review ${project}'s token usage`}
          style={{ flex: 'none' }}
        >
          Review
        </Button>
      </Tooltip>
      {picked === project && <ReviewModal project={project} onClose={onClose} />}
    </>
  );
}

function ReviewModal({ project, onClose }: { project: string; onClose: () => void }) {
  const poll = useReviews(project);
  return (
    <Modal opened onClose={onClose} title={`${project}: token usage reviews`} size="min(1280px, 94vw)" scrollAreaComponent={ScrollArea.Autosize}>
      {poll.data ? (
        <TokenReviewPanel project={project} all={poll.data.reviews} onReviews={poll.refresh} />
      ) : poll.error ? (
        <Text c="red">Couldn't load them: {poll.error.message}</Text>
      ) : (
        <Loader size="sm" />
      )}
    </Modal>
  );
}

function TokenReviewPanel({ project, all: polled, onReviews }: { project: string; all: TokenReview[]; onReviews: () => void }) {
  // What an action answered with (the project's reviews), until the next poll brings the same.
  const [latest, setLatest] = useState<{ reviews: TokenReview[]; from: TokenReview[] } | null>(null);
  const reviews = latest && latest.from === polled ? latest.reviews : polled;
  const set = (next: TokenReview[]) => {
    setLatest({ reviews: next, from: polled });
    onReviews();
  };
  const [days, setDays] = useState(7);
  const numbers = usePolling(`tokens:findings:${project.toLowerCase()}:${days}`, (signal) => api.tokenReviews(project, days, signal), {
    intervalMs: 5 * 60_000,
  });
  const findings = numbers.data?.findings ?? null;
  const answered = reviews.filter((r) => r.answer);
  const pending = reviews.find(reviewOpen) ?? null;
  const broken = !pending && reviews[0]?.failed ? reviews[0] : null;
  const [shown, setShown] = useState<string | null>(null);
  const review = answered.find((r) => r.id === shown) ?? answered[0];
  const [tab, setTab] = useState<string | null>(null);
  const active = tab ?? 'now';

  const remove = async (r: TokenReview, done: string) => {
    try {
      const res = await api.cancelTokenReview(project, r.id);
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
          <Group justify="space-between" gap="xs">
            <Text size="xs" c="dimmed">
              What the tokens of the last {periodText(days)} show for {project}, with no one asked.
            </Text>
            <SegmentedControl
              size="xs"
              aria-label="Period"
              value={String(days)}
              onChange={(v) => setDays(Number(v))}
              data={TOKEN_REVIEW_DAYS.map((d) => ({ value: String(d), label: d === 1 ? '24 h' : `${d} days` }))}
            />
          </Group>
          {findings ? (
            <Findings
              findings={findings}
              empty="Nothing stands out in its numbers. A review can still read the instructions and scripts, and say what could use less."
            />
          ) : numbers.error ? (
            <Text size="sm" c="red">
              Couldn't load the numbers: {numbers.error.message}
            </Text>
          ) : (
            <Loader size="sm" />
          )}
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
              <AskForm project={project} days={days} findings={findings?.length ?? 0} again={answered.length > 0} onAsked={set} />
            </>
          )}
        </Stack>
      </Tabs.Panel>

      <Tabs.Panel value="review">
        <Stack gap="md">
          <ReviewList reviews={reviews} shown={review?.id ?? null} onShow={setShown} />
          {review?.answer && <Answer project={project} review={review} onReviews={set} />}
        </Stack>
      </Tabs.Panel>
    </Tabs>
  );
}

// ---- Asking and waiting ----

function AskForm({
  project,
  days,
  findings,
  again,
  onAsked,
}: {
  project: string;
  days: number;
  findings: number;
  again: boolean;
  onAsked: (reviews: TokenReview[]) => void;
}) {
  const [picked, setPickedState] = useState<string[]>(savedQuestions);
  const setPicked = (next: string[]) => {
    setPickedState(next);
    try {
      localStorage.setItem(PICKED_KEY, JSON.stringify(next));
    } catch {
      // Storage full or off: the pick still holds for now.
    }
  };
  const [extra, setExtra] = useDraft(`review.tokens.${project}`);
  const [busy, setBusy] = useState(false);
  const ask = async () => {
    setBusy(true);
    try {
      const res = await api.askTokenReview({ project, days, questions: picked as TokenReviewQuestionId[], ...(extra.trim() ? { extra: extra.trim() } : {}) });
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
          A fresh Claude Code session reviews where {project}'s tokens go from its folder, on the PC of its latest session. It can only read: it changes
          nothing. It gets the numbers of the last {periodText(days)}, the files and commands that PC's latest sessions read most, and the project's recent
          commits, and reads the instructions and scripts behind them. The review itself uses tokens too, like any session.
          {findings > 0 ? ` It is asked about each of the ${plural(findings, 'thing')} above.` : ''}
        </Text>
        <Accordion variant="contained" chevronPosition="left">
          <Accordion.Item value="questions">
            <Accordion.Control>
              <Text size="sm">
                Standing questions ({picked.length} of {TOKEN_REVIEW_QUESTIONS.length})
              </Text>
            </Accordion.Control>
            <Accordion.Panel>
              <Checkbox.Group value={picked} onChange={setPicked}>
                <Stack gap={6}>
                  {TOKEN_REVIEW_QUESTIONS.map((q) => (
                    <Checkbox key={q.id} value={q.id} label={q.title} description={q.text} />
                  ))}
                </Stack>
              </Checkbox.Group>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
        <Textarea
          label="Anything else to ask"
          placeholder="Could the Task loop run on a smaller model for its small tasks?"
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

function Pending({ review, onCancel }: { review: TokenReview; onCancel: () => void }) {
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
            ? 'The reviewer is reading what is behind the numbers. A review takes a few minutes; this shows it when it arrives.'
            : `Waiting for ${review.machine} to check in, which it does every minute while a session is open there. It reads from ${review.agentName}'s folder.`}
        </Text>
      </Stack>
    </Paper>
  );
}

// ---- The answer ----

function suggestionTally(r: TokenReview): string {
  const all = r.answer?.suggestions ?? [];
  if (!all.length) return 'no suggestions';
  let done = 0;
  let filed = 0;
  let waiting = 0;
  let skipped = 0;
  for (const s of all) {
    if (s.state === 'skipped') skipped++;
    else if (s.state === 'asked' && s.reply && suggestionDoneAt(s, s.repliedAt)) done++;
    else if (filedNotDone(s)) filed++;
    else if (s.state === 'asked') waiting++;
  }
  const open = all.length - done - filed - waiting - skipped;
  const parts = [
    done && `${done} done`,
    filed && `${filed} filed as tasks`,
    waiting && `${waiting} asked`,
    skipped && `${skipped} skipped`,
    open && `${open} not acted on`,
  ].filter(Boolean);
  return `${plural(all.length, 'suggestion')}: ${parts.join(', ')}`;
}

function ReviewList({ reviews, shown, onShow }: { reviews: TokenReview[]; shown: string | null; onShow: (id: string) => void }) {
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
            <Group gap="xs" wrap="wrap" align="baseline">
              <Text span size="sm" fw={picked ? 700 : 500} style={{ whiteSpace: 'nowrap' }}>
                {stamp(r.answeredAt ?? r.askedAt)}
              </Text>
              <Text span size="xs" c="dimmed">
                {tokenCount(r.metrics.tokens)} in the last {periodText(r.days)}, {tokenCount(r.metrics.tokens / Math.max(1, r.days))} a day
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
                  {suggestionTally(r)}
                </Text>
              )}
            </Group>
          </Paper>
        );
      })}
    </Stack>
  );
}

function Suggestion({
  project,
  review,
  index,
  s,
  onReviews,
}: {
  project: string;
  review: TokenReview;
  index: number;
  s: TokenReviewSuggestion;
  onReviews: (r: TokenReview[]) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (action: 'do' | 'skip' | 'reset') => {
    setBusy(action);
    try {
      const res = await api.tokenReviewSuggestion({ project, review: review.id, index, action });
      if (res.delivery) notifySuccess(res.delivery);
      onReviews(res.reviews);
    } catch (err) {
      notifyError(err, "Couldn't do that");
    } finally {
      setBusy(null);
    }
  };
  // Done once the change is in: an answer that filed it as tasks isn't, until they are.
  const done = s.state === 'asked' && s.reply && suggestionDoneAt(s, s.repliedAt);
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
            {s.kind && (TOKEN_REVIEW_KINDS as readonly string[]).includes(s.kind) && (
              <Badge size="sm" variant="default" tt="none">
                {KIND_LABEL[s.kind]}
              </Badge>
            )}
            <UndoesBadge undoes={s.undoes} />
            {s.loops?.map((l) => (
              <Badge key={l} size="sm" variant="light" color="gray" tt="none">
                {l}
              </Badge>
            ))}
          </Group>
          <Refs refs={s.refs} source={review.source} />
          {s.state === 'asked' && (
            <AnswerLine reply={s.reply} by={s.repliedBy ?? 'The agent'} progress={s.progress} waiting={`${asked} was asked to do it. Its answer shows here.`} />
          )}
          {s.effect && (
            <EffectTable
              effect={s.effect}
              tooSoon={
                s.effect.until
                  ? 'Too little time between this being done and the next review to show its effect.'
                  : 'Its effect shows once a day has passed since it was done.'
              }
            />
          )}
        </div>
        <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
          {!s.state && (
            <>
              <Tooltip
                label="Asks the project's lead loop to do it (a session of the project if it has none): a comment it answers when it's done"
                multiline
                maw={240}
              >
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

function Answer({ project, review, onReviews }: { project: string; review: TokenReview; onReviews: (r: TokenReview[]) => void }) {
  const a = useMemo(() => withoutMoneyDeep(review.answer!), [review.answer]);
  const issues = [...a.issues].sort((x, y) => SEVERITY_ORDER[x.severity ?? 'low'] - SEVERITY_ORDER[y.severity ?? 'low']);
  const toDo = review.answer!.suggestions.map((s, i) => [s, i] as const).filter(([s]) => !s.state);
  const [doingAll, setDoingAll] = useState(false);
  const doAll = async () => {
    setDoingAll(true);
    let done = 0;
    try {
      // One at a time: each answer carries the reviews as they are after it.
      for (const [, index] of toDo) {
        const res = await api.tokenReviewSuggestion({ project, review: review.id, index, action: 'do' });
        onReviews(res.reviews);
        done++;
      }
      notifySuccess(`Asked for ${plural(done, 'suggestion')}`);
    } catch (err) {
      notifyError(err, done ? `Asked for ${done} of ${toDo.length}, then couldn't go on` : "Couldn't ask for them");
    } finally {
      setDoingAll(false);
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
            <Tooltip label={`Asks the project's lead loop to do the ${plural(toDo.length, 'suggestion')} not acted on yet`} multiline maw={280}>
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
              <Suggestion key={i} project={project} review={review} index={i} s={s} onReviews={onReviews} />
            ))}
          </Stack>
        )}
      </div>

      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
        <Part title="Issues found" color="red" icon={<IconBug size={14} />} items={issues} empty="None found." source={review.source} />
        <Part
          title="What's not working"
          color="orange"
          icon={<IconAlertTriangle size={14} />}
          items={a.notWorking}
          empty="Nothing named."
          source={review.source}
        />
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
              <Text size="xs" c="dimmed">
                It also had what the latest sessions on {review.machine} read, and the project's recent commits. Those stay on that PC.
              </Text>
            </Stack>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </Stack>
  );
}

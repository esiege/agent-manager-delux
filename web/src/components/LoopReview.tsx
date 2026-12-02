// A loop review: the owner picks from canned questions (and adds their own), and the loop's agent
// answers from the project itself, with the manager's numbers on the loop to go on. The answer
// comes back in parts (what works, what doesn't, issues found, suggestions), each pointing at the
// code, and with any instructions or cadence it suggests ready to apply.

import { LOOP_REVIEW_QUESTIONS, cadenceFlag, formatCadence, type LoopReview, type LoopReviewItem, type LoopReviewQuestionId, type LoopView } from '@agent-manager-delux/shared';
import { Accordion, Alert, Badge, Button, Checkbox, Code, Group, Modal, Paper, ScrollArea, Select, SimpleGrid, Stack, Text, Textarea, ThemeIcon, Tooltip } from '@mantine/core';
import { IconAlertTriangle, IconBug, IconBulb, IconCircleCheck, IconClipboardCheck } from '@tabler/icons-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { RelativeTime } from './Time';

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const SEVERITY_COLOR = { high: 'red', medium: 'orange', low: 'gray' } as const;

/** The Review button on a loop's card, and the modal it opens. */
export function LoopReviewButton({ loop, onChanged }: { loop: LoopView; onChanged: () => void }) {
  const [opened, setOpened] = useState(false);
  const latest = loop.reviews?.[0];
  const waiting = latest && !latest.answer;
  return (
    <>
      <Tooltip label={waiting ? 'A review is waiting on the agent' : 'Review: ask the agent how the loop is doing, from its code'} multiline maw={260}>
        <Button
          variant={waiting ? 'light' : 'default'}
          size="compact-sm"
          leftSection={<IconClipboardCheck size={14} />}
          onClick={() => setOpened(true)}
          aria-label={`Review ${loop.name}`}
          className={waiting ? 'am-review-waiting' : undefined}
        >
          Review
        </Button>
      </Tooltip>
      <Modal opened={opened} onClose={() => setOpened(false)} title={`Review: ${loop.title ?? loop.name}`} size="xl" scrollAreaComponent={ScrollArea.Autosize}>
        {opened && <LoopReviewPanel loop={loop} onChanged={onChanged} />}
      </Modal>
    </>
  );
}

function LoopReviewPanel({ loop, onChanged }: { loop: LoopView; onChanged: () => void }) {
  const reviews = loop.reviews ?? [];
  const answered = reviews.filter((r) => r.answer);
  const pending = reviews[0] && !reviews[0].answer ? reviews[0] : null;
  const [shown, setShown] = useState<string | null>(answered[0]?.id ?? null);
  const [asking, setAsking] = useState(reviews.length === 0);
  // A newly answered review comes into view.
  const newest = answered[0]?.id;
  useEffect(() => {
    if (newest) setShown(newest);
  }, [newest]);
  const review = answered.find((r) => r.id === shown) ?? answered[0];
  return (
    <Stack gap="md">
      {pending && <Pending loop={loop} review={pending} />}
      {asking ? (
        <AskForm loop={loop} onCancel={reviews.length ? () => setAsking(false) : undefined} onAsked={() => (setAsking(false), onChanged())} />
      ) : (
        !pending && (
          <Group justify="flex-end">
            <Button size="xs" variant="light" leftSection={<IconClipboardCheck size={14} />} onClick={() => setAsking(true)}>
              Ask for a new review
            </Button>
          </Group>
        )
      )}
      {review && (
        <>
          {answered.length > 1 && (
            <Select
              size="xs"
              label="Review"
              value={review.id}
              onChange={setShown}
              data={answered.map((r) => ({ value: r.id, label: `${new Date(r.answeredAt!).toLocaleString()} · asked by ${r.by}` }))}
              allowDeselect={false}
              maw={360}
            />
          )}
          <Answer loop={loop} review={review} onChanged={onChanged} />
        </>
      )}
    </Stack>
  );
}

/** Where a review asked and not answered has got to. */
function Pending({ loop, review }: { loop: LoopView; review: LoopReview }) {
  const steps: { label: string; at: string | null | undefined }[] = [
    { label: review.sentNow ? 'Asked, sent to the session' : 'Asked', at: review.askedAt },
    { label: 'Handed over at a run', at: review.deliveredAt },
    { label: 'Agent began', at: review.startedAt },
    { label: 'Answered', at: review.answeredAt },
  ];
  const stopped = loop.agentState === 'stopped';
  return (
    <Stack gap="xs">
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
      {stopped && !review.startedAt && (
        <Alert color="orange" variant="light" p="xs">
          <Text size="xs">Its session is stopped: the agent gets this when the loop runs again. Resume the loop on its card to start it now.</Text>
        </Alert>
      )}
      <Text size="xs" c="dimmed">
        Asked: {review.questions.length} question{review.questions.length === 1 ? '' : 's'}. The answer shows here when the agent sends it.
      </Text>
    </Stack>
  );
}

function AskForm({ loop, onAsked, onCancel }: { loop: LoopView; onAsked: () => void; onCancel?: () => void }) {
  const [picked, setPicked] = useState<string[]>(LOOP_REVIEW_QUESTIONS.map((q) => q.id));
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const ask = async () => {
    setBusy(true);
    try {
      const res = await api.askLoopReview({ id: loop.id, questions: picked as LoopReviewQuestionId[], ...(extra.trim() ? { extra: extra.trim() } : {}) });
      notifySuccess(res.delivery);
      onAsked();
    } catch (err) {
      notifyError(err, "Couldn't ask for the review");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Paper withBorder p="sm" radius="md">
      <Stack gap="sm">
        <Text size="sm">
          {loop.agentName} reviews the loop from the project itself (its code, scripts, logs and history) and points to what it finds. It gets the manager's numbers on
          the loop too: run times, idle runs, where the time goes and the latest notes. It only answers: nothing is changed until you apply it.
        </Text>
        <Checkbox.Group value={picked} onChange={setPicked} label="Questions">
          <Stack gap={6} mt={6}>
            {LOOP_REVIEW_QUESTIONS.map((q) => (
              <Checkbox key={q.id} value={q.id} label={q.title} description={q.text} />
            ))}
          </Stack>
        </Checkbox.Group>
        <Textarea label="Anything else to ask" placeholder="Why did the tour runs get slower this week?" autosize minRows={2} maxRows={6} value={extra} onChange={(e) => setExtra(e.currentTarget.value)} />
        <Group justify="flex-end" gap="xs">
          {onCancel && (
            <Button variant="default" size="xs" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button size="xs" loading={busy} disabled={picked.length === 0 && !extra.trim()} onClick={() => void ask()}>
            Ask {loop.agentName}
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}

function Refs({ refs }: { refs?: string[] }) {
  if (!refs?.length) return null;
  return (
    <Group gap={4} mt={4} wrap="wrap">
      {refs.map((r) => (
        <Tooltip key={r} label="Copy">
          <Code
            className="am-review-ref"
            onClick={() => {
              void navigator.clipboard?.writeText(r);
              notifySuccess(`Copied ${r}`);
            }}
          >
            {r}
          </Code>
        </Tooltip>
      ))}
    </Group>
  );
}

function Part({ title, color, icon, items, empty }: { title: string; color: string; icon: ReactNode; items: LoopReviewItem[]; empty: string }) {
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
              <Refs refs={item.refs} />
            </div>
          ))}
        </Stack>
      )}
    </Paper>
  );
}

function Answer({ loop, review, onChanged }: { loop: LoopView; review: LoopReview; onChanged: () => void }) {
  const a = review.answer!;
  const [busy, setBusy] = useState<'instructions' | 'cadence' | null>(null);
  const issues = [...a.issues].sort((x, y) => SEVERITY_ORDER[x.severity ?? 'low'] - SEVERITY_ORDER[y.severity ?? 'low']);
  const apply = async (what: 'instructions' | 'cadence') => {
    if (what === 'instructions' && !window.confirm('Replace the loop\'s instructions with the ones this review suggests? The agent gets them at its next run.')) return;
    setBusy(what);
    try {
      await api.updateLoop(loop.id, what === 'instructions' ? { instructions: a.instructions! } : { wantedCadenceSeconds: a.cadenceSeconds! });
      notifySuccess(what === 'instructions' ? 'Instructions replaced: the agent gets them at its next run' : `Asked for every ${formatCadence(a.cadenceSeconds!)}`);
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't change the loop");
    } finally {
      setBusy(null);
    }
  };
  const sameInstructions = a.instructions && a.instructions.trim() === (loop.instructions ?? '').trim();
  const sameCadence = a.cadenceSeconds && (a.cadenceSeconds === (loop.wantedCadenceSeconds ?? loop.cadenceSeconds));
  return (
    <Stack gap="md">
      <Paper radius="md" p="sm" className="am-review-summary">
        <Group gap="xs" mb={4}>
          <Text size="xs" c="dimmed">
            Answered <RelativeTime iso={review.answeredAt!} size="xs" c="dimmed" /> · asked by {review.by}
          </Text>
        </Group>
        <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
          {a.summary}
        </Text>
      </Paper>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
        <Part title="What's working" color="teal" icon={<IconCircleCheck size={14} />} items={a.working} empty="Nothing named." />
        <Part title="What's not working" color="orange" icon={<IconAlertTriangle size={14} />} items={a.notWorking} empty="Nothing named." />
        <Part title="Issues found" color="red" icon={<IconBug size={14} />} items={issues} empty="None found." />
        <Part title="Suggestions" color="blue" icon={<IconBulb size={14} />} items={a.suggestions} empty="None." />
      </SimpleGrid>
      {(a.instructions || a.cadenceSeconds) && (
        <Paper withBorder radius="md" p="sm">
          <Text fw={600} size="sm" mb="xs">
            Changes it suggests
          </Text>
          <Stack gap="sm">
            {a.cadenceSeconds && (
              <Group justify="space-between" wrap="wrap">
                <Text size="sm">
                  Run every {formatCadence(a.cadenceSeconds)}
                  {loop.cadenceSeconds ? ` (now ${formatCadence(loop.cadenceSeconds)})` : ''}
                </Text>
                <Button size="xs" variant="light" disabled={Boolean(sameCadence)} loading={busy === 'cadence'} onClick={() => void apply('cadence')}>
                  {sameCadence ? 'Already asked' : `Ask for ${cadenceFlag(a.cadenceSeconds)}`}
                </Button>
              </Group>
            )}
            {a.instructions && (
              <Accordion variant="contained" chevronPosition="left">
                <Accordion.Item value="instructions">
                  <Accordion.Control>
                    <Text size="sm">New instructions</Text>
                  </Accordion.Control>
                  <Accordion.Panel>
                    <Stack gap="xs">
                      <Code block style={{ whiteSpace: 'pre-wrap', maxHeight: 360, overflow: 'auto' }}>
                        {a.instructions}
                      </Code>
                      <Group justify="flex-end">
                        <Button size="xs" variant="light" disabled={Boolean(sameInstructions)} loading={busy === 'instructions'} onClick={() => void apply('instructions')}>
                          {sameInstructions ? 'In use' : 'Use these instructions'}
                        </Button>
                      </Group>
                    </Stack>
                  </Accordion.Panel>
                </Accordion.Item>
              </Accordion>
            )}
          </Stack>
        </Paper>
      )}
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
                    <Refs refs={x.refs} />
                  </div>
                ))}
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        )}
        <Accordion.Item value="facts">
          <Accordion.Control>
            <Text size="sm" fw={600}>
              What the manager sent with it
            </Text>
          </Accordion.Control>
          <Accordion.Panel>
            <Code block style={{ whiteSpace: 'pre-wrap' }}>
              {review.facts}
            </Code>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </Stack>
  );
}

// Feedback cards. FeedbackCard is a request waiting on you: who asks, what they show (pictures,
// clips, sounds, with captions), their questions, and a quick form to answer them, with a note under
// any question and files of your own. FeedbackProgressCard is one you've answered: your answer and
// how far the agent has got with it.
//
// The cards don't call the API themselves: the Feedback tab wires them to the signed-in API, and
// the answer page an email links to wires them to that link's API. Loaded on demand: it brings
// Markdown.

import {
  LIMITS,
  TASK_PRIORITIES,
  isBlocker,
  TASK_PRIORITY_LABEL,
  type AgentMessage,
  type Feedback,
  type FeedbackAgentInfo,
  type FeedbackRelease,
  type FeedbackAnswerValue,
  type FeedbackChoiceQuestion,
  type FeedbackMedia,
  type FeedbackQuestion,
  type FeedbackRatingQuestion,
  type TaskPriority,
} from '@agent-manager-delux/shared';
import {
  ActionIcon,
  Anchor,
  Badge,
  Button,
  CloseButton,
  FileButton,
  Group,
  Image,
  Loader,
  Menu,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  Title,
  Tooltip,
  Typography,
  UnstyledButton,
} from '@mantine/core';
import {
  IconArrowBackUp,
  IconBan,
  IconCheck,
  IconDeviceDesktop,
  IconDeviceFloppy,
  IconFile,
  IconFlag,
  IconHash,
  IconLibraryPlus,
  IconMail,
  IconMessageCircle,
  IconMessageCircleOff,
  IconMessages,
  IconMusic,
  IconPaperclip,
  IconReplace,
  IconTag,
  IconHandStop,
  IconVideo,
  IconZoomIn,
} from '@tabler/icons-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';
import { agentPath, STATE_COLOR, STATE_LABEL } from '../lib/labels';
import { whyNotAttach } from '../lib/media';
import { READ_AFTER_ANSWER, unreadUntilAnswered } from '../lib/blocked';
import { notifyError } from '../lib/notify';
import { PRIORITY_COLOR } from '../lib/tasks';
import { formatAbsolute } from '../lib/time';
import { FeedbackProgress, FeedbackReleaseTag } from './FeedbackProgress';
import { LoopTag } from './LoopTag';
import { PictureViewer } from './PictureViewer';
import { RelativeTime } from './Time';
import { readDraft, writeDraft } from '../lib/useDraft';

/** A body longer than this starts folded. */
const FOLD_CHARS = 400;
const FOLD_LINES = 6;

/** Where a file's bytes are: the signed-in API on the Feedback tab, a signed link on the answer page. */
export type MediaUrl = (mediaId: string) => string;

/** Finds another request (the one this follows or replaces) when it's on the page. */
export type FindRequest = (id: string) => Feedback | undefined;

/** The last part of an agent id, which tells sessions of the same agent apart. */
function instanceId(agentId: string): string {
  const last = agentId.split('/').pop() ?? agentId;
  return last.length > 8 ? last.slice(0, 8) : last;
}

export function scrollToFeedback(id: string) {
  document.getElementById(`feedback-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ---- Media ----

/** The files questions and options point at, by name. The rest show at the top. */
function mediaIndex(f: Feedback) {
  const byName = new Map<string, FeedbackMedia>();
  for (const m of f.media) if (m.name && !byName.has(m.name)) byName.set(m.name, m);
  const referenced = new Set<string>();
  for (const q of f.questions) {
    for (const n of q.media ?? []) referenced.add(n);
    if (q.type === 'choice') for (const o of q.options) if (o.media) referenced.add(o.media);
  }
  const loose = f.media.filter((m) => !m.name || !referenced.has(m.name) || byName.get(m.name) !== m);
  const pick = (names: string[] | undefined) => (names ?? []).map((n) => byName.get(n)).filter((m): m is FeedbackMedia => Boolean(m));
  return { byName, loose, pick };
}

function Caption({ text }: { text: string | undefined }) {
  if (!text) return null;
  return (
    <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
      {text}
    </Text>
  );
}

function fileSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Keeps a picture, clip or sound on the Assets tab, where it outlives the request. */
export type OnKeep = (m: FeedbackMedia) => Promise<void>;

function KeepButton({ m, onKeep, compact = false }: { m: FeedbackMedia; onKeep?: OnKeep; compact?: boolean }) {
  const [state, setState] = useState<'idle' | 'busy' | 'kept'>('idle');
  if (!onKeep || m.kind === 'file') return null;
  const keep = async () => {
    setState('busy');
    try {
      await onKeep(m);
      setState('kept');
    } catch {
      setState('idle');
    }
  };
  if (compact) {
    return (
      <Tooltip label={state === 'kept' ? 'Kept in Assets' : 'Keep as asset'}>
        <ActionIcon size="xs" variant="subtle" color={state === 'kept' ? 'green' : 'gray'} loading={state === 'busy'} disabled={state === 'kept'} onClick={keep} aria-label={`Keep ${m.name ?? m.kind} as an asset`}>
          {state === 'kept' ? <IconCheck size={12} /> : <IconLibraryPlus size={12} />}
        </ActionIcon>
      </Tooltip>
    );
  }
  return (
    <Button
      size="compact-xs"
      variant="subtle"
      color={state === 'kept' ? 'green' : 'gray'}
      loading={state === 'busy'}
      disabled={state === 'kept'}
      style={{ alignSelf: 'flex-start' }}
      onClick={keep}
    >
      {state === 'kept' ? 'Kept in Assets' : 'Keep as asset'}
    </Button>
  );
}

function Clip({ m, mediaUrl, caption, onKeep }: { m: FeedbackMedia; mediaUrl: MediaUrl; caption?: string; onKeep?: OnKeep }) {
  const src = mediaUrl(m.id);
  if (m.kind === 'file') {
    return (
      <Stack gap={2}>
        <Anchor href={src} download={m.name ?? true} size="sm" style={{ overflowWrap: 'anywhere' }}>
          <Group gap={4} wrap="nowrap" component="span">
            <IconFile size={16} aria-hidden />
            {m.name ?? 'File'} ({fileSize(m.bytes)})
          </Group>
        </Anchor>
        <Caption text={caption} />
      </Stack>
    );
  }
  if (m.kind === 'video') {
    return (
      <Stack gap={2}>
        <video className="am-feedback-video" src={src} controls preload="metadata" playsInline aria-label={caption ?? m.name ?? 'Video'} />
        <Caption text={caption} />
        <KeepButton m={m} onKeep={onKeep} />
      </Stack>
    );
  }
  return (
    <Stack gap={2}>
      <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
        {caption ?? m.name}
      </Text>
      <audio className="am-feedback-audio" src={src} controls preload="metadata" aria-label={caption ?? m.name ?? 'Sound'} />
      <KeepButton m={m} onKeep={onKeep} />
    </Stack>
  );
}

export function MediaStrip({ items, mediaUrl, captions, onKeep }: { items: FeedbackMedia[]; mediaUrl: MediaUrl; captions: Record<string, string>; onKeep?: OnKeep }) {
  // The picture open full size, by its place among the pictures; the arrows page through them.
  const [openAt, setOpenAt] = useState<number | null>(null);
  if (items.length === 0) return null;
  const images = items.filter((m) => m.kind === 'image');
  const clips = items.filter((m) => m.kind !== 'image');
  const caption = (m: FeedbackMedia) => (m.name ? captions[m.name] : undefined);
  // One picture shows large; several show as a row of thumbnails, each with its caption.
  const single = images.length === 1;
  return (
    <Stack gap="xs">
      {clips.map((m) => (
        <Clip key={m.id} m={m} mediaUrl={mediaUrl} caption={caption(m)} onKeep={onKeep} />
      ))}
      {images.length > 0 && (
        <Group gap="xs" wrap="wrap" align="flex-start">
          {images.map((m, i) => (
            <Stack key={m.id} gap={2} className="am-feedback-figure" data-single={single || undefined}>
              <UnstyledButton
                onClick={() => setOpenAt(i)}
                className="am-feedback-thumb"
                data-single={single || undefined}
                aria-label={`Open ${caption(m) ?? m.name ?? 'picture'} full size`}
              >
                <Image src={mediaUrl(m.id)} alt={caption(m) ?? m.name ?? 'Picture'} loading="lazy" fit="contain" h="100%" />
              </UnstyledButton>
              <Caption text={caption(m)} />
              <KeepButton m={m} onKeep={onKeep} />
            </Stack>
          ))}
        </Group>
      )}
      <PictureViewer pictures={images.map((m) => ({ id: m.id, src: mediaUrl(m.id), title: caption(m) ?? m.name ?? 'Picture' }))} at={openAt} onAt={setOpenAt} />
    </Stack>
  );
}

function Body({ text }: { text: string }) {
  const long = text.length > FOLD_CHARS || text.split('\n').length > FOLD_LINES;
  const [expanded, setExpanded] = useState(false);
  return (
    <div>
      <Typography className="am-markdown am-feedback-details" data-folded={long && !expanded ? true : undefined} fz="sm">
        <Markdown remarkPlugins={[remarkGfm]} skipHtml>
          {text}
        </Markdown>
      </Typography>
      {long && (
        <Anchor component="button" type="button" size="xs" onClick={() => setExpanded((e) => !e)} aria-expanded={expanded}>
          {expanded ? 'Show less' : 'Show more'}
        </Anchor>
      )}
    </div>
  );
}

// ---- The header both cards share ----

/** A request's loop, session and PC: links in the app, plain text where there's nothing to link to (the answer page). */
function CardHeader({ feedback, agent, linkAgent, onPriority }: { feedback: Feedback; agent: FeedbackAgentInfo | undefined; linkAgent: boolean; onPriority?: OnPriority }) {
  const who = feedback.project || feedback.agentName;
  // The loop its session ran when it asked; for requests from before that was kept, the one it ran last.
  const loop = feedback.loop !== undefined ? feedback.loop : agent?.loop;
  const session = (
    <>
      {feedback.agentName !== who ? `${feedback.agentName} · ` : ''}
      {instanceId(feedback.agentId)}
    </>
  );
  return (
    <Group justify="space-between" align="flex-start" wrap="nowrap" gap="xs">
      <Stack gap={2} miw={0}>
        <Group gap="xs" wrap="nowrap" miw={0}>
          {linkAgent ? (
            <Anchor component={Link} to={agentPath(feedback.agentId)} fw={600} truncate="end">
              {who}
            </Anchor>
          ) : (
            <Text fw={600} truncate="end">
              {who}
            </Text>
          )}
          {agent && (
            <Badge size="sm" variant="light" color={STATE_COLOR[agent.state]} tt="none" style={{ flexShrink: 0 }}>
              {STATE_LABEL[agent.state]}
            </Badge>
          )}
        </Group>
        <Group gap="sm" wrap="wrap">
          {loop && (
            <LoopTag loop={loop} link={linkAgent} tip={linkAgent ? `Asked from the loop ${loop.name}: open it on the Loops tab` : `Asked from the loop ${loop.name}`} />
          )}
          {isBlocker(feedback) && (
            <Tooltip
              label={
                feedback.holds
                  ? `${feedback.holds.key} is Blocked until you answer: its loop moved on to other tasks`
                  : 'A session is stopped at this prompt until you answer'
              }
              openDelay={400}
            >
              <Badge size="sm" variant="filled" color="red" tt="none" leftSection={<IconHandStop size={11} aria-hidden />} style={{ flexShrink: 0 }}>
                {feedback.holds ? `Blocker: ${feedback.holds.key}` : 'Blocker'}
              </Badge>
            </Tooltip>
          )}
          {feedback.group && (
            <Badge size="sm" variant="outline" color="gray" tt="none" leftSection={<IconTag size={11} aria-hidden />}>
              {feedback.group}
            </Badge>
          )}
          <FeedbackPriority feedback={feedback} onPriority={onPriority} />
          <Tooltip label={feedback.agentId}>
            <Group gap={4} wrap="nowrap" miw={0}>
              <IconHash size={13} color="var(--mantine-color-dimmed)" aria-hidden />
              {linkAgent ? (
                <Anchor component={Link} to={agentPath(feedback.agentId)} size="xs" c="dimmed" truncate="end" maw={260}>
                  {session}
                </Anchor>
              ) : (
                <Text size="xs" c="dimmed" truncate="end" maw={260}>
                  {session}
                </Text>
              )}
            </Group>
          </Tooltip>
          <Group gap={4} wrap="nowrap">
            <IconDeviceDesktop size={13} color="var(--mantine-color-dimmed)" aria-hidden />
            {linkAgent ? (
              <Anchor component={Link} to={`/agents?${new URLSearchParams({ machine: feedback.machine })}`} size="xs" c="dimmed">
                {feedback.machine}
              </Anchor>
            ) : (
              <Text size="xs" c="dimmed">
                {feedback.machine}
              </Text>
            )}
          </Group>
        </Group>
      </Stack>
      <Stack gap={0} align="flex-end" style={{ flexShrink: 0 }}>
        <RelativeTime iso={feedback.createdAt} size="xs" fw={500} />
        <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
          {formatAbsolute(feedback.createdAt)}
        </Text>
      </Stack>
    </Group>
  );
}

// ---- Priority ----

/** Sets a request's priority; false when it didn't take. */
export type OnPriority = (priority: TaskPriority) => Promise<boolean>;

/**
 * A request's priority, which the tasks filed from it take: a tag that opens a menu to pick one, or
 * just the tag where it can't be changed (the answer page). Nothing there, then, while it has none.
 */
export function FeedbackPriority({ feedback, onPriority, size = 'sm' }: { feedback: Feedback; onPriority?: OnPriority; size?: 'xs' | 'sm' }) {
  const [shown, setShown] = useState<TaskPriority | undefined>(feedback.priority);
  const [busy, setBusy] = useState(false);
  useEffect(() => setShown(feedback.priority), [feedback.priority]);
  if (!onPriority && !shown) return null;
  const label = shown ? `${TASK_PRIORITY_LABEL[shown]} priority` : 'Priority';
  const look = {
    size,
    radius: 'sm',
    tt: 'none',
    variant: !shown || shown === 'normal' ? 'default' : shown === 'low' ? 'outline' : 'light',
    color: (shown && PRIORITY_COLOR[shown]) || 'gray',
    leftSection: busy ? <Loader size={9} color="gray" /> : <IconFlag size={11} aria-hidden />,
    style: { flexShrink: 0 },
  } as const;
  if (!onPriority) {
    return (
      <Tooltip label={`${label}: the tasks filed from it take it`} openDelay={400}>
        <Badge {...look}>{label}</Badge>
      </Tooltip>
    );
  }
  async function pick(p: TaskPriority) {
    if (p === shown || busy) return;
    const before = shown;
    setShown(p);
    setBusy(true);
    if (!(await onPriority!(p))) setShown(before);
    setBusy(false);
  }
  return (
    <Menu position="bottom-start" withinPortal shadow="md">
      <Menu.Target>
        <Tooltip label={shown ? `${label}: the tasks filed from it take it. Click to change it` : 'No priority yet: pick one, and the tasks filed from it take it'} openDelay={400}>
          <Badge
            {...look}
            component="button"
            type="button"
            className="am-feedback-priority"
            data-unset={shown ? undefined : true}
            aria-label={`${label}: change it`}
          >
            {label}
          </Badge>
        </Tooltip>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>The tasks filed from it take it</Menu.Label>
        {TASK_PRIORITIES.map((p) => (
          <Menu.Item
            key={p}
            onClick={() => void pick(p)}
            leftSection={p === shown ? <IconCheck size={14} aria-hidden /> : <span style={{ display: 'inline-block', width: 14 }} />}
            color={PRIORITY_COLOR[p] ?? undefined}
          >
            {TASK_PRIORITY_LABEL[p]}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

function LinkLine({ icon, label, other }: { icon: ReactNode; label: string; other: Feedback | undefined }) {
  return (
    <Group gap={4} wrap="nowrap" miw={0}>
      {icon}
      <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
        {label}
      </Text>
      {/* The title shrinks to the card and ends in "…": at full length it would widen the card past a phone's screen. */}
      {other ? (
        <Anchor component="button" type="button" size="xs" truncate="end" miw={0} maw="100%" title={other.title} onClick={() => scrollToFeedback(other.id)}>
          {other.title}
        </Anchor>
      ) : (
        <Text size="xs" c="dimmed" truncate="end" miw={0}>
          an earlier request
        </Text>
      )}
    </Group>
  );
}

/** "Follows up on: …" and "Replaces: …", which scroll to the earlier request when it's on the page. */
function Links({ feedback, findRequest }: { feedback: Feedback; findRequest: FindRequest }) {
  return (
    <>
      {feedback.follows && (
        <LinkLine
          icon={<IconArrowBackUp size={14} color="var(--mantine-color-dimmed)" aria-hidden />}
          label="Follows up on:"
          other={findRequest(feedback.follows)}
        />
      )}
      {feedback.supersedes && (
        <LinkLine
          icon={<IconReplace size={14} color="var(--mantine-color-dimmed)" aria-hidden />}
          label="Replaces:"
          other={findRequest(feedback.supersedes)}
        />
      )}
    </>
  );
}

// ---- Answers ----

type Answers = Record<string, FeedbackAnswerValue>;
type Notes = Record<string, string>;

/** One answer as words: the option labels, "4 of 5", "Didn't see it", or the text. */
export function answerText(q: FeedbackQuestion, value: FeedbackAnswerValue | undefined): string | null {
  if (value === undefined) return null;
  if (q.type === 'text') return String(value);
  if (q.type === 'rating') return value === 'n/a' ? (q.notApplicable ?? 'n/a') : `${value} of ${q.max}`;
  const ids = Array.isArray(value) ? value : [String(value)];
  return ids.map((id) => q.options.find((o) => o.id === id)?.label ?? id).join(', ');
}

/** Files attached to the answer: thumbnails for pictures, a named chip for clips and sounds. */
function AttachmentList({
  items,
  mediaUrl,
  previews,
  onRemove,
  removing,
  onKeep,
}: {
  items: FeedbackMedia[];
  mediaUrl: MediaUrl;
  onKeep?: OnKeep;
  /** Local previews of files just uploaded, by media id, for pages without a signed address yet. */
  previews?: Record<string, string>;
  onRemove?: (m: FeedbackMedia) => void;
  removing?: string | null;
}) {
  if (items.length === 0) return null;
  return (
    <Group gap="xs" wrap="wrap">
      {items.map((m) => {
        const src = previews?.[m.id] ?? mediaUrl(m.id);
        return (
          <div key={m.id} className="am-feedback-attachment">
            {m.kind === 'image' ? (
              <a href={src} target="_blank" rel="noopener noreferrer" aria-label={`Open ${m.name ?? 'picture'}`}>
                <img src={src} alt={m.name ?? 'Picture'} loading="lazy" />
              </a>
            ) : (
              <a href={src} target="_blank" rel="noopener noreferrer" className="am-feedback-attachment-clip">
                {m.kind === 'video' ? <IconVideo size={16} aria-hidden /> : m.kind === 'file' ? <IconFile size={16} aria-hidden /> : <IconMusic size={16} aria-hidden />}
              </a>
            )}
            <Text size="xs" truncate="end" maw={120} title={m.name ?? undefined}>
              {m.name ?? m.kind}
            </Text>
            <KeepButton m={m} onKeep={onKeep} compact />
            {onRemove &&
              (removing === m.id ? (
                <Loader size={12} />
              ) : (
                <CloseButton size="xs" aria-label={`Remove ${m.name ?? 'file'}`} onClick={() => onRemove(m)} />
              ))}
          </div>
        );
      })}
    </Group>
  );
}

/**
 * Your answer, question by question, with your notes and files. With `lines`, each part shows that
 * many lines, and a "Show more" link under them shows all of it when any part is cut off.
 */
export function AnswerSummary({ feedback, lines, mediaUrl, onKeep }: { feedback: Feedback; lines?: number; mediaUrl?: MediaUrl; onKeep?: OnKeep }) {
  const r = feedback.response;
  const files = feedback.answerMedia ?? [];
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || lines === undefined || open) return;
    const check = () => setClamped([...el.querySelectorAll<HTMLElement>('[data-line-clamp]')].some((t) => t.scrollHeight > t.clientHeight + 1));
    check();
    const watch = new ResizeObserver(check);
    watch.observe(el);
    return () => watch.disconnect();
  }, [r, lines, open]);
  const clamp = open ? undefined : lines;
  if (!r) {
    return feedback.history.some((s) => s.status === 'dismissed') ? (
      <Text size="sm" c="dimmed">
        You dismissed it: the agent goes ahead with its default.
      </Text>
    ) : null;
  }
  const shown = feedback.questions.filter((q) => r.answers[q.id] !== undefined || r.notes?.[q.id]);
  return (
    <Stack gap={4} ref={box}>
      {shown.map((q) => {
        const text = answerText(q, r.answers[q.id]);
        const note = r.notes?.[q.id];
        return (
          <div key={q.id}>
            <Text size="sm" lineClamp={clamp} style={{ overflowWrap: 'anywhere' }}>
              <Text span c="dimmed" size="sm">
                {q.prompt}{' '}
              </Text>
              {text && (
                <Text span fw={500} size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                  {text}
                </Text>
              )}
            </Text>
            {note && (
              <Text size="xs" c="dimmed" lineClamp={clamp} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                Note: {note}
              </Text>
            )}
          </div>
        );
      })}
      {r.note && (
        <Text size="sm" lineClamp={clamp} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {r.note}
        </Text>
      )}
      {lines !== undefined && (open || clamped) && (
        <Anchor component="button" type="button" size="xs" onClick={() => setOpen((o) => !o)} aria-expanded={open} style={{ alignSelf: 'flex-start' }}>
          {open ? 'Show less' : 'Show more'}
        </Anchor>
      )}
      {mediaUrl && <AttachmentList items={files} mediaUrl={mediaUrl} onKeep={onKeep} />}
      {!mediaUrl && files.length > 0 && (
        <Text size="xs" c="dimmed">
          {files.length === 1 ? '1 file attached' : `${files.length} files attached`}
        </Text>
      )}
      {shown.length === 0 && !r.note && files.length === 0 && (
        <Text size="sm" c="dimmed">
          Sent without a note: good as it is.
        </Text>
      )}
      {r.via === 'email' && (
        <Group gap={4} wrap="nowrap">
          <IconMail size={12} color="var(--mantine-color-dimmed)" aria-hidden />
          <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
            Answered by email ({r.by})
          </Text>
        </Group>
      )}
    </Stack>
  );
}

/** A value from an email link (?q=&a=) as an answer to that question, or null when it doesn't fit. */
function preselected(q: FeedbackQuestion, value: string): FeedbackAnswerValue | null {
  if (q.type === 'choice') {
    if (!q.options.some((o) => o.id === value)) return null;
    return q.multiple ? [value] : value;
  }
  if (q.type === 'rating') {
    if (value === 'n/a') return q.notApplicable ? 'n/a' : null;
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 && n <= q.max ? n : null;
  }
  return null;
}

function initialAnswers(questions: FeedbackQuestion[], preselect: Preselect | undefined, draft: Answers | undefined): Answers {
  // A saved draft is what you had; otherwise the recommended options start picked.
  const out: Answers = { ...draft };
  if (!draft) {
    for (const q of questions) {
      if (q.type === 'choice' && q.recommended) out[q.id] = q.multiple ? [q.recommended] : q.recommended;
    }
  }
  const q = preselect && questions.find((x) => x.id === preselect.questionId);
  if (q && preselect) {
    const v = preselected(q, preselect.value);
    if (v !== null) out[q.id] = v;
  }
  return out;
}

/** The answer as it's sent or saved: blanks dropped, text trimmed. */
/** The unsaved answer kept in this browser for a card, if any. */
function localDraft(key: string): { answers: Answers; notes: Notes; note: string } | null {
  const raw = readDraft(key);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { answers?: unknown; notes?: unknown; note?: unknown };
    if (typeof v.answers !== 'object' || !v.answers || typeof v.notes !== 'object' || !v.notes || typeof v.note !== 'string') return null;
    return { answers: v.answers as Answers, notes: v.notes as Notes, note: v.note };
  } catch {
    return null;
  }
}

function cleaned(answers: Answers, notes: Notes, note: string): FeedbackAnswer {
  const clean: Answers = {};
  for (const [id, v] of Object.entries(answers)) if (hasValue(v)) clean[id] = typeof v === 'string' ? v.trim() : v;
  const cleanNotes: Notes = {};
  for (const [id, n] of Object.entries(notes)) if (n.trim()) cleanNotes[id] = n.trim();
  return { answers: clean, notes: cleanNotes, note: note.trim() };
}

function hasValue(v: FeedbackAnswerValue | undefined): boolean {
  if (v === undefined) return false;
  if (typeof v === 'number') return true;
  if (Array.isArray(v)) return v.length > 0;
  return v.trim() !== '';
}

function QuestionPrompt({ children }: { children: ReactNode }) {
  return (
    <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
      {children}
    </Text>
  );
}

function ChoiceField({
  q,
  value,
  media,
  mediaUrl,
  captions,
  disabled,
  onChange,
}: {
  q: FeedbackChoiceQuestion;
  value: FeedbackAnswerValue | undefined;
  media: Map<string, FeedbackMedia>;
  mediaUrl: MediaUrl;
  captions: Record<string, string>;
  disabled: boolean;
  onChange: (v: FeedbackAnswerValue | undefined) => void;
}) {
  const picked = new Set(Array.isArray(value) ? value : typeof value === 'string' ? [value] : []);
  const withMedia = q.options.some((o) => o.media && media.has(o.media));
  // The options' pictures, full size: the arrows page from one option's to the next.
  const [zoomAt, setZoomAt] = useState<number | null>(null);
  const pictures = q.options.flatMap((o) => {
    const m = o.media ? media.get(o.media) : undefined;
    if (!m || m.kind !== 'image') return [];
    const caption = captions[o.media!];
    return [{ id: m.id, src: mediaUrl(m.id), title: caption ? `${o.label}: ${caption}` : o.label }];
  });
  const toggle = (id: string) => {
    if (q.multiple) {
      const next = new Set(picked);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      // Keep the order the options are in.
      onChange(q.options.filter((o) => next.has(o.id)).map((o) => o.id));
    } else {
      onChange(picked.has(id) ? undefined : id);
    }
  };
  const options = q.options.map((o) => {
    const m = o.media ? media.get(o.media) : undefined;
    const caption = o.media ? captions[o.media] : undefined;
    const checked = picked.has(o.id);
    const pictureAt = m && m.kind === 'image' ? pictures.findIndex((p) => p.id === m.id) : -1;
    return (
      <Stack key={o.id} gap={4}>
        {/* Videos and sounds have their own controls, so they sit above the option, not inside it. */}
        {m && m.kind !== 'image' && <Clip m={m} mediaUrl={mediaUrl} caption={caption} />}
        <div className="am-feedback-option-wrap">
          <button
            type="button"
            className="am-feedback-option"
            role={q.multiple ? 'checkbox' : 'radio'}
            aria-checked={checked}
            data-checked={checked || undefined}
            disabled={disabled}
            onClick={() => toggle(o.id)}
          >
            {m && m.kind === 'image' && <img className="am-feedback-option-media" src={mediaUrl(m.id)} alt={caption ?? o.label} loading="lazy" />}
            {m && m.kind === 'image' && caption && (
              <Text size="xs" c="dimmed" mb={4} style={{ overflowWrap: 'anywhere' }}>
                {caption}
              </Text>
            )}
            <Group gap="xs" wrap="nowrap" justify="space-between" align="flex-start">
              <Group gap={6} wrap="nowrap" miw={0} align="flex-start">
                {checked ? (
                  <IconCheck size={16} color="var(--mantine-color-blue-filled)" style={{ flexShrink: 0, marginTop: 2 }} aria-hidden />
                ) : (
                  <span style={{ width: 16, flexShrink: 0 }} aria-hidden />
                )}
                <Stack gap={0} miw={0}>
                  <Text size="sm" fw={500} style={{ overflowWrap: 'anywhere' }}>
                    {o.label}
                  </Text>
                  {o.detail && (
                    <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                      {o.detail}
                    </Text>
                  )}
                </Stack>
              </Group>
              {q.recommended === o.id && (
                <Badge size="xs" variant="light" color="teal" tt="none" style={{ flexShrink: 0 }}>
                  Recommended
                </Badge>
              )}
            </Group>
          </button>
          {pictureAt >= 0 && (
            <Tooltip label="See it full size">
              <ActionIcon className="am-feedback-option-zoom" variant="filled" color="dark" radius="xl" size="md" onClick={() => setZoomAt(pictureAt)} aria-label={`See the picture for ${o.label} full size`}>
                <IconZoomIn size={16} />
              </ActionIcon>
            </Tooltip>
          )}
        </div>
      </Stack>
    );
  });
  return (
    <div role={q.multiple ? 'group' : 'radiogroup'} aria-label={q.prompt}>
      {withMedia ? (
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="xs" verticalSpacing="xs">
          {options}
        </SimpleGrid>
      ) : (
        <Stack gap={6}>{options}</Stack>
      )}
      {q.multiple && (
        <Text size="xs" c="dimmed" mt={4}>
          Pick any number.
        </Text>
      )}
      <PictureViewer pictures={pictures} at={zoomAt} onAt={setZoomAt} />
    </div>
  );
}

function RatingField({
  q,
  value,
  disabled,
  onChange,
}: {
  q: FeedbackRatingQuestion;
  value: FeedbackAnswerValue | undefined;
  disabled: boolean;
  onChange: (v: FeedbackAnswerValue | undefined) => void;
}) {
  const scores = Array.from({ length: q.max }, (_, i) => i + 1);
  return (
    <Group gap="xs" wrap="wrap" align="flex-start">
      <Stack gap={2} role="radiogroup" aria-label={q.prompt}>
        <Group gap={4} wrap="wrap">
          {scores.map((n) => (
            <Button
              key={n}
              size="xs"
              px={10}
              miw={34}
              variant={value === n ? 'filled' : 'default'}
              role="radio"
              aria-checked={value === n}
              disabled={disabled}
              onClick={() => onChange(value === n ? undefined : n)}
            >
              {n}
            </Button>
          ))}
          {q.notApplicable && (
            <Button
              size="xs"
              variant={value === 'n/a' ? 'filled' : 'default'}
              color={value === 'n/a' ? 'gray' : undefined}
              role="radio"
              aria-checked={value === 'n/a'}
              disabled={disabled}
              onClick={() => onChange(value === 'n/a' ? undefined : 'n/a')}
            >
              {q.notApplicable}
            </Button>
          )}
        </Group>
        {(q.low || q.high) && (
          <Group justify="space-between" gap="md" wrap="nowrap" maw={q.max * 38}>
            <Text size="xs" c="dimmed">
              {q.low ?? ''}
            </Text>
            <Text size="xs" c="dimmed" ta="right">
              {q.high ?? ''}
            </Text>
          </Group>
        )}
      </Stack>
    </Group>
  );
}

/** "Add a note" under a question: a link that opens a short box. */
function QuestionNote({ prompt, value, disabled, onChange }: { prompt: string; value: string; disabled: boolean; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(value !== '');
  if (!open) {
    return (
      <Anchor component="button" type="button" size="xs" c="dimmed" onClick={() => setOpen(true)} style={{ alignSelf: 'flex-start' }} disabled={disabled}>
        + Add a note
      </Anchor>
    );
  }
  return (
    <Textarea
      aria-label={`A note on: ${prompt}`}
      placeholder="A note on this question"
      autosize
      minRows={1}
      maxRows={6}
      size="xs"
      maxLength={LIMITS.feedbackQuestionNoteLength}
      value={value}
      disabled={disabled}
      autoFocus={value === ''}
      onChange={(e) => onChange(e.currentTarget.value)}
    />
  );
}

// ---- A request waiting on you ----

/** Whether the answer will reach the session now, in one line under the form. */
function DeliveryHint({ status }: { status: FeedbackAgentInfo | undefined }) {
  if (status && status.noMessages === null) {
    return (
      <Group gap={4} wrap="nowrap">
        <IconMessageCircle size={14} color="var(--mantine-color-teal-text)" aria-hidden />
        <Text size="xs" c="dimmed">
          Your answer goes to the session as a message.
        </Text>
      </Group>
    );
  }
  const why = status?.noMessages ?? 'The agent is gone';
  return (
    <Tooltip label={why} multiline maw={320}>
      <Group gap={4} wrap="nowrap">
        <IconMessageCircleOff size={14} color="var(--mantine-color-dimmed)" aria-hidden />
        <Text size="xs" c="dimmed">
          The agent reads your answer when it checks.
        </Text>
      </Group>
    </Tooltip>
  );
}

/** "send" is the card's Close button; Close with nothing filled in dismisses it. "save" keeps it open. */
export type FeedbackAction = 'send' | 'save' | 'dismiss';

export interface FeedbackAnswer {
  answers: Answers;
  notes: Notes;
  note: string;
}

/** A pick carried in from an email link: ?q=<question id>&a=<option id, score or n/a>. */
export interface Preselect {
  questionId: string;
  value: string;
}

export interface FeedbackCardProps {
  feedback: Feedback;
  findRequest: FindRequest;
  /** How the agent is now; the answer page doesn't know, and leaves it out. */
  agent?: FeedbackAgentInfo;
  /** Whether to say how the answer reaches the session (the Feedback tab knows; the answer page doesn't). */
  showDelivery?: boolean;
  highlighted?: boolean;
  /** Link the agent's name to its page (signed in only). */
  linkAgent?: boolean;
  mediaUrl: MediaUrl;
  uploadAnswerMedia: (file: File) => Promise<FeedbackMedia>;
  removeAnswerMedia: (mediaId: string) => Promise<void>;
  onAnswer: (action: FeedbackAction, answer: FeedbackAnswer) => Promise<boolean>;
  /** Ends it as not relevant (out of date); the answer page leaves it out. */
  onSkip?: () => Promise<boolean>;
  /** Brings it to a chat, and opens that; the answer page leaves it out. */
  onChat?: () => Promise<boolean>;
  /** Sets its priority; the answer page leaves it out, and shows the priority it has. */
  onPriority?: OnPriority;
  /** Keeps one of its files on the Assets tab (signed in only). */
  onKeepMedia?: OnKeep;
  preselect?: Preselect;
}

export function FeedbackCard({
  feedback,
  findRequest,
  agent,
  showDelivery = true,
  highlighted = false,
  linkAgent = true,
  mediaUrl,
  uploadAnswerMedia,
  removeAnswerMedia,
  onAnswer,
  onSkip,
  onChat,
  onPriority,
  onKeepMedia,
  preselect,
}: FeedbackCardProps) {
  const [skipping, setSkipping] = useState(false);
  const [moving, setMoving] = useState(false);
  const draft = feedback.draft ?? undefined;
  // What you typed and didn't save is kept in this browser, so a refresh or another tab doesn't lose it.
  const localKey = `feedback.${feedback.id}`;
  const [local] = useState(() => localDraft(localKey));
  const [answers, setAnswers] = useState<Answers>(() => local?.answers ?? initialAnswers(feedback.questions, preselect, draft?.answers));
  const [notes, setNotes] = useState<Notes>(() => ({ ...(local?.notes ?? draft?.notes) }));
  const [note, setNote] = useState(local?.note ?? draft?.note ?? '');
  const [busy, setBusy] = useState<FeedbackAction | null>(null);
  const [attached, setAttached] = useState<FeedbackMedia[]>(() => feedback.answerMedia ?? []);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState<string[]>([]);
  const [removing, setRemoving] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const previewsRef = useRef(previews);
  previewsRef.current = previews;
  const { byName, loose, pick } = mediaIndex(feedback);
  const captions = feedback.captions ?? {};
  const noQuestions = feedback.questions.length === 0;
  const anyNote = Object.values(notes).some((n) => n.trim() !== '');
  const canSend = note.trim() !== '' || anyNote || attached.length > 0 || Object.values(answers).some(hasValue);
  const working = busy !== null || skipping || moving || uploading.length > 0;
  const current = cleaned(answers, notes, note);
  // What was last saved (or the untouched form), to tell whether there's anything new to save.
  const [savedKey, setSavedKey] = useState(() =>
    JSON.stringify(draft ? cleaned(draft.answers, draft.notes ?? {}, draft.note ?? '') : cleaned(initialAnswers(feedback.questions, preselect, undefined), {}, '')),
  );
  const [savedAt, setSavedAt] = useState(draft?.at ?? null);
  const unsaved = JSON.stringify(current) !== savedKey;
  const typed = JSON.stringify({ answers, notes, note });
  useEffect(() => writeDraft(localKey, unsaved ? typed : ''), [localKey, typed, unsaved]);

  // Local previews are object URLs: let them go with the card.
  useEffect(() => () => Object.values(previewsRef.current).forEach((u) => URL.revokeObjectURL(u)), []);

  function set(id: string, v: FeedbackAnswerValue | undefined) {
    setAnswers((a) => {
      const next = { ...a };
      if (v === undefined) delete next[id];
      else next[id] = v;
      return next;
    });
  }

  async function attach(files: File[]) {
    for (const file of files) {
      const why = whyNotAttach(file);
      if (why) {
        notifyError(new Error(why), "Can't attach that file");
        continue;
      }
      if (attached.length + uploading.length >= LIMITS.feedbackAnswerMedia) {
        notifyError(new Error(`An answer holds at most ${LIMITS.feedbackAnswerMedia} files`), "Can't attach more files");
        return;
      }
      setUploading((u) => [...u, file.name]);
      try {
        const stored = await uploadAnswerMedia(file);
        setAttached((a) => [...a, stored]);
        if (stored.kind === 'image') setPreviews((p) => ({ ...p, [stored.id]: URL.createObjectURL(file) }));
      } catch (e) {
        notifyError(e, `Couldn't attach ${file.name}`);
      } finally {
        setUploading((u) => {
          const i = u.indexOf(file.name);
          return i < 0 ? u : [...u.slice(0, i), ...u.slice(i + 1)];
        });
      }
    }
  }

  async function remove(m: FeedbackMedia) {
    setRemoving(m.id);
    try {
      await removeAnswerMedia(m.id);
      setAttached((a) => a.filter((x) => x.id !== m.id));
    } catch (e) {
      notifyError(e, `Couldn't remove ${m.name ?? 'the file'}`);
    } finally {
      setRemoving(null);
    }
  }

  async function skip() {
    if (working || !onSkip) return;
    setSkipping(true);
    if (!(await onSkip())) setSkipping(false);
  }

  async function chat() {
    if (working || !onChat) return;
    setMoving(true);
    if (!(await onChat())) setMoving(false);
  }

  async function answer(action: FeedbackAction) {
    if (working) return;
    // Closing with nothing filled in is "no opinion": the agent goes ahead with its default.
    const act: FeedbackAction = action === 'send' && !canSend ? 'dismiss' : action;
    setBusy(act);
    const done = await onAnswer(act, act === 'dismiss' ? { answers: {}, notes: {}, note: '' } : current);
    if (done) writeDraft(localKey, '');
    if (act === 'save') {
      setBusy(null);
      if (done) {
        setSavedKey(JSON.stringify(current));
        setSavedAt(new Date().toISOString());
      }
    } else if (!done) setBusy(null);
  }

  return (
    <Paper
      withBorder
      p="md"
      radius="md"
      id={`feedback-${feedback.id}`}
      className="am-feedback"
      data-highlighted={highlighted || undefined}
      data-dragging={dragging || undefined}
      component="article"
      aria-label={`Feedback: ${feedback.title}`}
      onDragOver={(e) => {
        if (busy || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        void attach([...e.dataTransfer.files]);
      }}
      onPaste={(e) => {
        const files = [...e.clipboardData.files];
        if (files.length === 0 || busy) return;
        e.preventDefault();
        void attach(files);
      }}
    >
      <Stack
        gap="sm"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void answer('send');
          } else if (e.key.toLowerCase() === 's' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void answer('save');
          }
        }}
      >
        <CardHeader feedback={feedback} agent={agent} linkAgent={linkAgent} onPriority={onPriority} />
        <Links feedback={feedback} findRequest={findRequest} />

        <Title order={2} size="h4" style={{ overflowWrap: 'anywhere' }}>
          {feedback.title}
        </Title>

        <MediaStrip items={loose} mediaUrl={mediaUrl} captions={captions} onKeep={onKeepMedia} />
        {feedback.body && <Body text={feedback.body} />}

        {feedback.questions.map((q) => (
          <Stack key={q.id} gap={6}>
            <QuestionPrompt>{q.prompt}</QuestionPrompt>
            <MediaStrip items={pick(q.media)} mediaUrl={mediaUrl} captions={captions} onKeep={onKeepMedia} />
            {q.type === 'text' && (
              <Textarea
                aria-label={q.prompt}
                placeholder={q.placeholder ?? 'Your answer'}
                autosize
                minRows={2}
                maxRows={10}
                maxLength={LIMITS.feedbackAnswerLength}
                value={typeof answers[q.id] === 'string' ? (answers[q.id] as string) : ''}
                disabled={busy !== null}
                onChange={(e) => set(q.id, e.currentTarget.value)}
              />
            )}
            {q.type === 'choice' && (
              <ChoiceField
                q={q}
                value={answers[q.id]}
                media={byName}
                mediaUrl={mediaUrl}
                captions={captions}
                disabled={busy !== null}
                onChange={(v) => set(q.id, v)}
              />
            )}
            {q.type === 'rating' && <RatingField q={q} value={answers[q.id]} disabled={busy !== null} onChange={(v) => set(q.id, v)} />}
            {/* A text question is its own note. */}
            {q.type !== 'text' && (
              <QuestionNote
                prompt={q.prompt}
                value={notes[q.id] ?? ''}
                disabled={busy !== null}
                onChange={(v) => setNotes((n) => ({ ...n, [q.id]: v }))}
              />
            )}
          </Stack>
        ))}

        <Stack gap={6}>
          {/* The agent's own text question may already be "Anything else?". */}
          {!noQuestions && <QuestionPrompt>{feedback.questions.some((q) => q.type === 'text') ? 'Note' : 'Anything else?'}</QuestionPrompt>}
          <Textarea
            aria-label={noQuestions ? `Your feedback on: ${feedback.title}` : 'A note for the agent'}
            placeholder={noQuestions ? 'Your feedback. Ctrl+S saves, Ctrl+Enter closes.' : 'A note for the agent (optional). Ctrl+S saves, Ctrl+Enter closes.'}
            autosize
            minRows={noQuestions ? 2 : 1}
            maxRows={10}
            maxLength={LIMITS.feedbackAnswerLength}
            value={note}
            disabled={busy !== null}
            onChange={(e) => setNote(e.currentTarget.value)}
          />

          <AttachmentList items={attached} mediaUrl={mediaUrl} previews={previews} onRemove={busy ? undefined : (m) => void remove(m)} removing={removing} />
          {uploading.length > 0 && (
            <Group gap={6} wrap="nowrap">
              <Loader size={12} />
              <Text size="xs" c="dimmed" truncate="end">
                Attaching {uploading.join(', ')}…
              </Text>
            </Group>
          )}

          <Group justify="space-between" wrap="wrap" gap="xs">
            <Group gap="xs" wrap="wrap">
              <FileButton onChange={(files) => void attach(files)} multiple disabled={busy !== null}>
                {(props) => (
                  <Tooltip label="Pictures, clips or sounds of your own. You can also paste or drop them on the card.">
                    <Button {...props} variant="subtle" color="gray" size="compact-xs" leftSection={<IconPaperclip size={14} />}>
                      Attach files
                    </Button>
                  </Tooltip>
                )}
              </FileButton>
              {showDelivery && <DeliveryHint status={agent} />}
            </Group>
            <Group gap="xs" wrap="wrap" justify="flex-end" ml="auto">
              {(savedAt || unsaved) && (
                <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                  {unsaved ? (
                    'Not saved'
                  ) : (
                    <>
                      Saved <RelativeTime iso={savedAt!} span size="xs" />
                    </>
                  )}
                </Text>
              )}
              {onChat && (
                <Tooltip
                  label={
                    isBlocker(feedback)
                      ? 'Opens a chat with this in it, to talk it over. Work waits on this one, so it stays here for your answer.'
                      : 'Moves this to a chat, to talk it over there. It closes here without an answer, and the agent goes ahead with its default.'
                  }
                  multiline
                  maw={280}
                >
                  <Button variant="subtle" size="xs" leftSection={<IconMessages size={14} />} loading={moving} disabled={working && !moving} onClick={() => void chat()}>
                    Chat about it
                  </Button>
                </Tooltip>
              )}
              {onSkip && <SkipButton loading={skipping} disabled={busy !== null || moving || uploading.length > 0} onSkip={() => void skip()} />}
              <Tooltip label="Keep your answer to finish later. The agent doesn't see it until you close it.">
                <Button
                  variant="default"
                  size="xs"
                  leftSection={<IconDeviceFloppy size={14} />}
                  loading={busy === 'save'}
                  disabled={(busy !== null && busy !== 'save') || moving || uploading.length > 0 || !unsaved}
                  onClick={() => void answer('save')}
                >
                  Save
                </Button>
              </Tooltip>
              <Tooltip label={canSend ? 'Done: send your answer to the agent' : 'Nothing filled in: the agent goes ahead with its default'}>
                <Button
                  size="xs"
                  leftSection={<IconCheck size={14} />}
                  loading={busy === 'send' || busy === 'dismiss'}
                  disabled={busy === 'save' || moving || uploading.length > 0}
                  onClick={() => void answer('send')}
                >
                  Close
                </Button>
              </Tooltip>
            </Group>
          </Group>
        </Stack>
      </Stack>
    </Paper>
  );
}

/** Ends a request as not relevant: it's out of date, and the agent shouldn't act on it or ask it again. */
function SkipButton({ onSkip, loading, disabled }: { onSkip: () => void; loading: boolean; disabled: boolean }) {
  return (
    <Tooltip label="Out of date: end it without an answer. The agent is told not to act on it or ask it again." multiline maw={280}>
      <Button variant="subtle" color="gray" size="compact-xs" leftSection={<IconBan size={14} />} loading={loading} disabled={disabled} onClick={onSkip}>
        Not relevant
      </Button>
    </Tooltip>
  );
}

// ---- A request you've answered, while the agent works on it ----

/** Opens a request again where it is, with its answer filled in to change. It counts as waiting on you. */
export function ReopenButton({ feedback, onReopen }: { feedback: Feedback; onReopen: (feedback: Feedback) => Promise<boolean> }) {
  const [busy, setBusy] = useState(false);
  // Answered but not yet acted on: taking it back is unsending it.
  const unsend = feedback.status === 'sent' || feedback.status === 'dismissed' || feedback.status === 'viewed';
  return (
    <Tooltip
      label={
        unsend
          ? 'Take your answer back: it opens right here, filled in for you to change. The agent is told to wait for the new one.'
          : 'Opens right here, with your answer filled in to change. The agent is told to wait for the new one.'
      }
      multiline
      maw={280}
    >
      <Button
        variant="subtle"
        size="compact-xs"
        leftSection={<IconArrowBackUp size={14} />}
        loading={busy}
        onClick={async () => {
          setBusy(true);
          if (!(await onReopen(feedback))) setBusy(false);
        }}
      >
        {unsend ? 'Unsend' : 'Reopen'}
      </Button>
    </Tooltip>
  );
}

/** What happened to the message that carried the answer, or the server's note on why none went. */
function deliveryLine(f: Feedback, message: AgentMessage | undefined, now: string, blockedSince: string | null): { text: string; color: string } {
  if (!message) return { text: f.delivery ?? '', color: 'dimmed' };
  if (message.status === 'delivered' && blockedSince && unreadUntilAnswered(message.doneAt, { since: blockedSince })) return { text: READ_AFTER_ANSWER, color: 'orange' };
  if (message.status === 'delivered') return { text: 'Posted to the session', color: 'teal' };
  if (message.status === 'failed') return { text: `Not delivered: ${message.reason ?? 'agentctl couldn’t post it'}`, color: 'red' };
  if (message.expiresAt < now) {
    return { text: `Not picked up by ${f.machine}: messages may be off there. The agent can still check for it.`, color: 'orange' };
  }
  return { text: `Waiting for ${f.machine} to pick it up`, color: 'blue' };
}

interface FeedbackProgressCardProps {
  feedback: Feedback;
  findRequest: FindRequest;
  agent: FeedbackAgentInfo | undefined;
  message: AgentMessage | undefined;
  now: string;
  /** The release its change went out in, when known (FeedbackListResponse.releases). */
  release?: FeedbackRelease | null;
  highlighted: boolean;
  mediaUrl: MediaUrl;
  onClose: (feedback: Feedback) => Promise<boolean>;
  /** Ends it as not relevant (out of date): the agent is told not to act on it. */
  onSkip?: (feedback: Feedback) => Promise<boolean>;
  onReopen: (feedback: Feedback) => Promise<boolean>;
  onPriority?: OnPriority;
  /** Keeps one of the answer's files on the Assets tab. */
  onKeepMedia?: OnKeep;
  /** Its session is stopped on a prompt: since when, and the prompt with its buttons. */
  blocked?: { since: string; prompts: ReactNode } | null;
}

export function FeedbackProgressCard({ blocked, feedback, findRequest, agent, message, now, release, highlighted, mediaUrl, onClose, onSkip, onReopen, onPriority, onKeepMedia }: FeedbackProgressCardProps) {
  const [busy, setBusy] = useState(false);
  const [skipping, setSkipping] = useState(false);

  async function skip() {
    if (busy || skipping || !onSkip) return;
    setSkipping(true);
    if (!(await onSkip(feedback))) setSkipping(false);
  }
  const delivery = feedback.status === 'sent' || feedback.status === 'dismissed' ? deliveryLine(feedback, message, now, agent?.blockedSince ?? null) : null;

  async function close() {
    if (busy) return;
    setBusy(true);
    if (!(await onClose(feedback))) setBusy(false);
  }

  return (
    <Paper
      withBorder
      p="md"
      radius="md"
      id={`feedback-${feedback.id}`}
      className="am-feedback"
      data-stage="progress"
      data-highlighted={highlighted || undefined}
      component="article"
      aria-label={`Feedback: ${feedback.title}`}
    >
      <Stack gap="xs">
        <CardHeader feedback={feedback} agent={agent} linkAgent onPriority={onPriority} />
        <Links feedback={feedback} findRequest={findRequest} />
        <Group gap="xs" wrap="nowrap" align="baseline" justify="space-between">
          <Title order={3} size="h5" style={{ overflowWrap: 'anywhere' }}>
            {feedback.title}
          </Title>
          <FeedbackReleaseTag release={release} />
        </Group>
        <AnswerSummary feedback={feedback} lines={4} mediaUrl={mediaUrl} onKeep={onKeepMedia} />
        <FeedbackProgress feedback={feedback} blockedSince={blocked?.since} />
        {blocked?.prompts}
        <Group justify="space-between" wrap="wrap" gap="xs">
          {delivery?.text ? (
            <Text size="xs" c={delivery.color}>
              {delivery.text}
            </Text>
          ) : (
            <span />
          )}
          <Group gap="xs" wrap="nowrap">
            <ReopenButton feedback={feedback} onReopen={onReopen} />
            {onSkip && <SkipButton loading={skipping} disabled={busy} onSkip={() => void skip()} />}
            <Tooltip label="Close it yourself: for a request the agent will never get back to">
              <Button variant="subtle" color="gray" size="compact-xs" loading={busy} disabled={skipping} onClick={() => void close()}>
                Close
              </Button>
            </Tooltip>
          </Group>
        </Group>
      </Stack>
    </Paper>
  );
}

/** All of a finished request, under its line in the Done list: what was asked with its files, each question with its choices, your answer and every step. */
export function FeedbackDetails({ feedback, mediaUrl, onKeepMedia }: { feedback: Feedback; mediaUrl: MediaUrl; onKeepMedia?: OnKeep }) {
  return (
    <Stack gap="sm" py="xs">
      <MediaStrip items={feedback.media} mediaUrl={mediaUrl} captions={feedback.captions ?? {}} onKeep={onKeepMedia} />
      {feedback.body && <Body text={feedback.body} />}
      {feedback.questions.map((q) => (
        <div key={q.id}>
          <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
            {q.prompt}
          </Text>
          {q.type === 'choice' && (
            <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
              The choices: {q.options.map((o) => o.label).join(' · ')}
            </Text>
          )}
        </div>
      ))}
      <Stack gap={4}>
        <Text size="sm" fw={600}>
          Your answer
        </Text>
        {feedback.response || feedback.history.some((s) => s.status === 'dismissed') ? (
          <AnswerSummary feedback={feedback} mediaUrl={mediaUrl} onKeep={onKeepMedia} />
        ) : (
          <Text size="sm" c="dimmed">
            Closed without one.
          </Text>
        )}
      </Stack>
      <FeedbackProgress feedback={feedback} />
    </Stack>
  );
}

/**
 * A request read-only, for the answer page once it's answered: what was asked, your answer and how
 * far the agent has got.
 */
export function FeedbackReadOnlyCard({ feedback, mediaUrl, findRequest }: { feedback: Feedback; mediaUrl: MediaUrl; findRequest: FindRequest }) {
  const { loose } = mediaIndex(feedback);
  return (
    <Paper withBorder p="md" radius="md" className="am-feedback" data-stage="progress" component="article" aria-label={`Feedback: ${feedback.title}`}>
      <Stack gap="sm">
        <CardHeader feedback={feedback} agent={undefined} linkAgent={false} />
        <Links feedback={feedback} findRequest={findRequest} />
        <Title order={2} size="h4" style={{ overflowWrap: 'anywhere' }}>
          {feedback.title}
        </Title>
        <MediaStrip items={loose} mediaUrl={mediaUrl} captions={feedback.captions ?? {}} />
        {feedback.body && <Body text={feedback.body} />}
        {(feedback.response || feedback.status !== 'open') && (
          <Stack gap={4}>
            <Text size="sm" fw={600}>
              The answer
            </Text>
            <AnswerSummary feedback={feedback} mediaUrl={mediaUrl} />
          </Stack>
        )}
        <FeedbackProgress feedback={feedback} />
      </Stack>
    </Paper>
  );
}

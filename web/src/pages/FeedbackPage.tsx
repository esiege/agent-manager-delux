// Feedback: what agents want your view on. Requests waiting on you are panels you answer in place;
// ones you've answered show how far the agent has got (viewed, planning, implementing); finished
// ones from the last week are listed underneath. Tabs at the top pick a status; the filters pick a
// game, loop, agent, PC or group (a release, say), a search, and the sort order. They live in the URL, so a view can
// be bookmarked. Each section shows a page at a time, so a long list doesn't load every picture at
// once. At the bottom you choose which email addresses get each new request.

import {
  FEEDBACK_DONE_STATUSES,
  FEEDBACK_RECENT_DAYS,
  TASK_PRIORITY_LABEL,
  feedbackStatusLabel,
  isBlocker,
  type Feedback,
  type FeedbackMedia,
  type FeedbackAgentInfo,
  type FeedbackListResponse,
  type FeedbackLoop,
  type FeedbackRelease,
  type TaskPriority,
} from '@agent-manager-delux/shared';
import { Anchor, Badge, Button, Group, Pagination, Paper, Select, SimpleGrid, Stack, Tabs, Text, Title, Tooltip, UnstyledButton } from '@mantine/core';
import { IconChevronDown, IconClockX, IconSearch, IconX } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { AutoCloseFeedback } from '../components/AutoCloseFeedback';
import { DebouncedTextInput } from '../components/DebouncedTextInput';
import { EmailSubscriptions } from '../components/EmailSubscriptions';
import { FilterBar } from '../components/FilterBar';
import {
  AnswerSummary,
  FeedbackCard,
  FeedbackDetails,
  FeedbackPriority,
  FeedbackProgressCard,
  ReopenButton,
  scrollToFeedback,
  type FeedbackAction,
  type FeedbackAnswer,
} from '../components/FeedbackCard';
import { FeedbackReleaseTag, FeedbackTaskLinks, feedbackStatusColor } from '../components/FeedbackProgress';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { api, feedbackMediaUrl } from '../lib/api';
import { chatThreadPath } from '../lib/askInChat';
import { shownSection, statusSection, withLatest, type FeedbackSection } from '../lib/feedbackPlace';
import { flashIds, flashState } from '../lib/flash';
import { mediaTypeOf } from '../lib/media';
import { agentPath, plural } from '../lib/labels';
import { notifyError, notifySuccess, notifyUndo } from '../lib/notify';
import { blockedFeedback } from '../lib/blocked';
import { useBlocked } from '../hooks/useBlocked';
import { PermissionPrompts } from '../components/PermissionPrompts';
import { usePolling } from '../lib/usePolling';
import { useStableOrder } from '../lib/useStableOrder';
import { useUrlState } from '../lib/urlState';
import { spelledAs, usePageProjects } from '../lib/siteProject';

const POLL_MS = 5000;

const loadFeedback = (signal: AbortSignal) => api.feedback(signal);

const isDone = (f: Feedback) => FEEDBACK_DONE_STATUSES.includes(f.status);

/**
 * The loop a request came from, as its card shows it: the one its session ran when it asked or, for
 * requests from before that was kept, the one it ran last.
 */
function loopOf(f: Feedback, agents: Record<string, FeedbackAgentInfo>): FeedbackLoop | null {
  return (f.loop !== undefined ? f.loop : agents[f.agentId]?.loop) ?? null;
}

/** The loops requests came from, for the Loop filter: by name, under their game when there's more than one. */
function loopChoices(loops: readonly FeedbackLoop[]) {
  const byGame = new Map<string, { value: string; label: string }[]>();
  for (const l of [...loops].sort((a, b) => a.name.localeCompare(b.name))) {
    const game = l.project ?? 'No game';
    byGame.set(game, [...(byGame.get(game) ?? []), { value: l.id, label: l.name }]);
  }
  if (byGame.size <= 1) return [...byGame.values()].flat();
  return [...byGame].sort(([a], [b]) => a.localeCompare(b)).map(([group, items]) => ({ group, items }));
}

/** Everything a search looks through: the request, its loop and questions, your answer and the notes on its steps. */
function searchText(f: Feedback, loop: FeedbackLoop | null): string {
  const answer = f.response ?? f.draft;
  return [
    f.id,
    f.title,
    f.body,
    f.agentName,
    f.project,
    loop?.name,
    f.machine,
    f.group,
    feedbackStatusLabel(f),
    ...f.questions.flatMap((q) => [q.prompt, ...(q.type === 'choice' ? q.options.map((o) => o.label) : [])]),
    answer?.note,
    ...Object.values(answer?.notes ?? {}),
    ...Object.values(answer?.answers ?? {}).filter((v): v is string => typeof v === 'string'),
    ...f.history.map((h) => h.note),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/** Every word of the search appears somewhere in the request. */
function matchesSearch(f: Feedback, loop: FeedbackLoop | null, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = searchText(f, loop);
  return words.every((w) => text.includes(w));
}

/** The status tabs: which sections show. */
const STATUS_TABS = [
  { value: 'all', label: 'All' },
  { value: 'waiting', label: 'Waiting on you' },
  { value: 'progress', label: 'In progress' },
  { value: 'done', label: 'Done' },
] as const;
type StatusTab = (typeof STATUS_TABS)[number]['value'];

const SORTS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'updated', label: 'Recently changed' },
  { value: 'game', label: 'Game, A to Z' },
  { value: 'agent', label: 'Agent, A to Z' },
] as const;
type Sort = (typeof SORTS)[number]['value'];

const COMPARE: Record<Sort, (a: Feedback, b: Feedback) => number> = {
  newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
  oldest: (a, b) => a.createdAt.localeCompare(b.createdAt),
  updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  game: (a, b) => (a.project ?? '').localeCompare(b.project ?? '') || b.createdAt.localeCompare(a.createdAt),
  agent: (a, b) => a.agentName.localeCompare(b.agentName) || b.createdAt.localeCompare(a.createdAt),
};

/** How many of each section show at once: answer cards are heavy (pictures, clips), done rows light. */
const PAGE_SIZE = { waiting: 6, progress: 9, done: 25 } as const;

/**
 * One page of a list. It goes back to the first page when the filters change (`resetKey`), keeps to
 * the last page when the list shrinks, and turns to the page holding `focusId` when that appears.
 */
function usePage<T extends { id: string }>(list: T[], size: number, resetKey: string, focusId: string | null) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(list.length / size));
  useEffect(() => setPage(1), [resetKey]);
  const focusAt = focusId ? list.findIndex((x) => x.id === focusId) : -1;
  useEffect(() => {
    if (focusAt >= 0) setPage(Math.floor(focusAt / size) + 1);
  }, [focusAt, size]);
  const current = Math.min(page, pages);
  return { items: list.slice((current - 1) * size, current * size), page: current, pages, setPage };
}

function Pager({ page, pages, total, size, onChange, anchor }: { page: number; pages: number; total: number; size: number; onChange: (p: number) => void; anchor: string }) {
  if (pages <= 1) return null;
  const first = (page - 1) * size + 1;
  return (
    <Group justify="space-between" gap="xs" wrap="wrap">
      <Text size="xs" c="dimmed">
        {first} to {Math.min(total, page * size)} of {total}
      </Text>
      <Pagination
        size="sm"
        total={pages}
        value={page}
        onChange={(p) => {
          onChange(p);
          document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }}
        siblings={1}
        boundaries={1}
      />
    </Group>
  );
}

/** The distinct values of one field, sorted, for a filter's choices. */
function choices(list: readonly Feedback[], pick: (f: Feedback) => string | null | undefined): string[] {
  return [...new Set(list.map(pick).filter((v): v is string => Boolean(v)))].sort((a, b) => a.localeCompare(b));
}

function DoneRow({
  f,
  fresh,
  release,
  focused,
  onReopen,
  onPriority,
  onKeepMedia,
}: {
  f: Feedback;
  fresh: boolean;
  /** The release its change went out in (FeedbackListResponse.releases). */
  release: FeedbackRelease | null | undefined;
  /** A link names it: it starts open. */
  focused: boolean;
  onReopen: (f: Feedback) => Promise<boolean>;
  onPriority: (f: Feedback, p: TaskPriority) => Promise<boolean>;
  onKeepMedia: (f: Feedback, m: FeedbackMedia) => Promise<void>;
}) {
  const [open, setOpen] = useState(focused);
  const pictures = f.media.length;
  const last = f.history[f.history.length - 1];
  return (
    <Stack gap={2} py={6} className={fresh ? 'am-feedback-done am-arrive-new' : 'am-feedback-done'} id={`feedback-${f.id}`}>
      <Group gap="xs" wrap="nowrap" align="baseline">
        <Badge size="sm" variant="light" color={feedbackStatusColor(f)} tt="none" style={{ flexShrink: 0 }}>
          {feedbackStatusLabel(f)}
        </Badge>
        <UnstyledButton className="am-feedback-open" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <Text size="sm" fw={500} style={{ overflowWrap: 'anywhere' }}>
            {f.title}
            <IconChevronDown className="am-feedback-chevron" data-open={open || undefined} size={16} aria-hidden />
          </Text>
        </UnstyledButton>
        {f.group && (
          <Badge size="xs" variant="outline" color="gray" tt="none" style={{ flexShrink: 0 }}>
            {f.group}
          </Badge>
        )}
        <FeedbackReleaseTag release={release} />
        {/* Done, it matters for the tasks it was filed as: the tag shows on those, and where one was set. */}
        {Boolean(f.priority || f.tasks?.length) && <FeedbackPriority feedback={f} size="xs" onPriority={(p) => onPriority(f, p)} />}
      </Group>
      <Group justify="space-between" gap="xs" wrap="nowrap">
        <Text size="xs" c="dimmed" component="div">
          <Anchor component={Link} to={agentPath(f.agentId)} size="xs">
            {f.project || f.agentName}
          </Anchor>{' '}
          on {f.machine} · {last ? `by ${last.by} ` : ''}
          <RelativeTime iso={f.updatedAt} span size="xs" />
        </Text>
        <div style={{ flexShrink: 0 }}>
          <ReopenButton feedback={f} onReopen={onReopen} />
        </div>
      </Group>
      {!open && last?.note && (
        <Text size="sm" lineClamp={3} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {last.note}
        </Text>
      )}
      {!open && <FeedbackTaskLinks feedback={f} />}
      {f.chat?.moved && (
        <Anchor component={Link} to={chatThreadPath(f.chat.project, f.chat.thread)} size="xs" style={{ alignSelf: 'flex-start' }}>
          Open the chat
        </Anchor>
      )}
      {f.followedBy && (
        <Anchor component="button" type="button" size="xs" onClick={() => scrollToFeedback(f.followedBy!)} style={{ alignSelf: 'flex-start' }}>
          {f.history.some((s) => s.status === 'followup') ? 'See the follow-up' : 'See what replaced it'}
        </Anchor>
      )}
      {open ? (
        <FeedbackDetails feedback={f} mediaUrl={(m) => feedbackMediaUrl(f.id, m)} onKeepMedia={(m) => onKeepMedia(f, m)} />
      ) : (
        <>
          <Text size="xs" c="dimmed" component="div">
            <AnswerSummary feedback={f} lines={2} mediaUrl={(m) => feedbackMediaUrl(f.id, m)} />
          </Text>
          <Anchor component="button" type="button" size="xs" onClick={() => setOpen(true)} style={{ alignSelf: 'flex-start' }}>
            Show all of it{pictures > 0 ? `, with ${plural(pictures, 'file')}` : ''}
          </Anchor>
        </>
      )}
    </Stack>
  );
}

function SectionTitle({ title, hint }: { title: string; hint?: { short: string; long: string } }) {
  return (
    <Group gap="xs" align="baseline">
      <Title order={2} size="h4">
        {title}
      </Title>
      {hint && (
        <Tooltip label={hint.long}>
          <Text size="xs" c="dimmed">
            {hint.short}
          </Text>
        </Tooltip>
      )}
    </Group>
  );
}

export function FeedbackPage() {
  const { data, error, updatedAt, stale, refresh } = usePolling<FeedbackListResponse>('feedback', loadFeedback, { intervalMs: POLL_MS });
  const { params, update } = useUrlState();
  const focusId = params.get('id');
  const navigate = useNavigate();
  // A request a toast's View button asked to highlight: its section turns to the page it's on.
  const flashFeedback = flashIds(useLocation().state).find((id) => id.startsWith('feedback-'))?.slice('feedback-'.length) ?? null;
  // Answered or closed here but not yet reloaded: hidden so the panel goes as soon as you act.
  const [handled, setHandled] = useState<ReadonlyMap<string, string>>(new Map());
  // Reopened here: each stays in the section it was in, to edit there, until another tab, filter or sort (`key`).
  const [reopened, setReopened] = useState<{ key: string; from: ReadonlyMap<string, FeedbackSection> }>({ key: '', from: new Map() });
  // What reopening or answering in place returned, shown until the next load has it.
  const [latest, setLatest] = useState<ReadonlyMap<string, Feedback>>(new Map());
  const [autoClose, setAutoClose] = useState(false);

  const blockedNow = useBlocked();
  const isBlocked = (f: Feedback) => blockedFeedback(f, blockedNow) !== null;
  /** Its session as the blocked list has it, which is newer than what came with the requests. */
  const agentOf = (f: Feedback): FeedbackAgentInfo | undefined => {
    const info = data?.agents[f.agentId];
    const b = blockedNow.byId.get(f.agentId);
    if (!info) return info;
    if (b) return { ...info, state: 'waiting', blockedSince: b.since };
    return info.state === 'waiting' && blockedNow.at !== null && blockedNow.at > data!.now ? { ...info, state: 'working' } : info;
  };
  const everything = useMemo(() => withLatest(data?.feedback ?? [], latest), [data, latest]);
  const byId = new Map(everything.map((f) => [f.id, f]));
  const loopById = useMemo(() => new Map(everything.map((f) => [f.id, loopOf(f, data?.agents ?? {})])), [everything, data]);
  const loops = useMemo(() => [...new Map([...loopById.values()].filter((l): l is FeedbackLoop => l !== null).map((l) => [l.id, l])).values()], [loopById]);
  const loopOptions = useMemo(() => loopChoices(loops), [loops]);
  const projects = useMemo(() => choices(everything, (f) => f.project), [everything]);
  const agentNames = useMemo(() => choices(everything, (f) => f.agentName), [everything]);
  const machines = useMemo(() => choices(everything, (f) => f.machine), [everything]);
  const groups = useMemo(() => choices(everything, (f) => f.group), [everything]);

  // From the URL. A value that's no longer in the list (its last request aged out) is ignored.
  const tab: StatusTab = STATUS_TABS.some((t) => t.value === params.get('status')) ? (params.get('status') as StatusTab) : 'all';
  const sort: Sort = SORTS.some((x) => x.value === params.get('sort')) ? (params.get('sort') as Sort) : 'newest';
  const pickIn = (key: string, list: string[]) => {
    const v = params.get(key);
    return v && list.includes(v) ? v : null;
  };
  const game = spelledAs(params.get('game'), projects);
  usePageProjects({ projects });
  const loopId = pickIn('loop', loops.map((l) => l.id));
  const agentName = pickIn('agent', agentNames);
  const machine = pickIn('pc', machines);
  const group = pickIn('group', groups);
  const q = params.get('q') ?? '';
  const activeCount = [loopId, agentName, machine, group, q.trim()].filter(Boolean).length;

  const matching = everything
    .filter((f) => {
      const loop = loopById.get(f.id) ?? null;
      return (
        (!game || f.project === game) &&
        (!loopId || loop?.id === loopId) &&
        (!agentName || f.agentName === agentName) &&
        (!machine || f.machine === machine) &&
        (!group || f.group === group) &&
        matchesSearch(f, loop, q)
      );
    })
    // Blockers first, whatever the sort: work stands still until they're answered.
    .sort((a, b) => Number(isBlocked(b)) - Number(isBlocked(a)) || Number(isBlocker(b)) - Number(isBlocker(a)) || COMPARE[sort](a, b));
  // Hidden only while the list still shows the status it had when you acted.
  const shown = (f: Feedback) => handled.get(f.id) !== f.status;
  const resetKey = [tab, sort, game, loopId, agentName, machine, group, q].join('|');
  const stayed: ReadonlyMap<string, FeedbackSection> = reopened.key === resetKey ? reopened.from : new Map();
  useEffect(() => setReopened((r) => (r.key === resetKey ? r : { key: resetKey, from: new Map() })), [resetKey]);
  const inSection = (section: FeedbackSection) => matching.filter((f) => shownSection(f, stayed, isBlocked(f)) === section);
  // A temporary order while you're on the page: a request that arrives (or moves into a section) goes at the
  // end and fades in, instead of pushing the ones you're reading around. Another sort, filter or tab sorts again.
  // Not on what an earlier visit loaded: what came in since then sorts in, rather than going at the end.
  const ready = Boolean(data) && !stale;
  const byFeedbackId = (f: Feedback) => f.id;
  const waitingNow = inSection('waiting').filter(shown);
  const progressNow = inSection('progress').filter(shown);
  const { items: open, isFresh: openFresh } = useStableOrder(waitingNow, byFeedbackId, `${resetKey}|${blockedNow.list.map((b) => b.id).join()}`, ready);
  const { items: progress, isFresh: progressFresh } = useStableOrder(progressNow, byFeedbackId, resetKey, ready);
  const { items: done, isFresh: doneFresh } = useStableOrder(inSection('done'), byFeedbackId, resetKey, ready);
  // By status, not by where it shows: a reopened one is waiting on you wherever it sits.
  const counts: Record<StatusTab, number> = { all: 0, waiting: 0, progress: 0, done: 0 };
  for (const f of [...open, ...progress, ...done]) {
    counts.all++;
    counts[statusSection(f, isBlocked(f))]++;
  }
  const show = (section: Exclude<StatusTab, 'all'>) => tab === 'all' || tab === section;
  const openPage = usePage(open, PAGE_SIZE.waiting, resetKey, focusId);
  const progressPage = usePage(progress, PAGE_SIZE.progress, resetKey, focusId ?? flashFeedback);
  const donePage = usePage(done, PAGE_SIZE.done, resetKey, focusId);
  // For Auto-close: what the tab and filters show, and what's on screen now (done ones never close).
  const shownOpen = [...(show('waiting') ? open : []), ...(show('progress') ? progress : []), ...(show('done') ? done.filter((f) => !isDone(f)) : [])];
  const onPage = [...(show('waiting') ? openPage.items : []), ...(show('progress') ? progressPage.items : []), ...(show('done') ? donePage.items.filter((f) => !isDone(f)) : [])];
  const messages = new Map((data?.messages ?? []).map((m) => [m.id, m]));

  // A link from an alert opens the page on that request: show it whatever the filters say.
  const focusFound = Boolean(focusId && byId.has(focusId));
  useEffect(() => {
    if (focusFound) update({ status: null, game: null, loop: null, agent: null, pc: null, group: null, q: null });
    // Only when the link's request first appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusFound]);
  useEffect(() => {
    if (focusFound && focusId) scrollToFeedback(focusId);
  }, [focusFound, focusId]);

  async function onAnswer(f: Feedback, action: FeedbackAction, { answers, notes, note }: FeedbackAnswer): Promise<boolean> {
    try {
      const { feedback: next } = await api.respondFeedback({ id: f.id, action, answers, notes, note: note || null });
      // A saved answer stays where it is, to finish later.
      if (action === 'save') notifySuccess(`Saved your answer to "${f.title}"`);
      else {
        // One you reopened turns back into its progress card at once, in the same spot.
        if (stayed.has(f.id)) {
          setLatest((m) => new Map(m).set(f.id, next));
          if (stayed.get(f.id) === 'done') forgetReopened(f.id);
        } else setHandled((m) => new Map(m).set(f.id, f.status));
        notifyUndo(`${action === 'dismiss' ? 'Dismissed' : 'Sent'} "${f.title}"`, () => void undo([f]), () => viewInProgress(f));
      }
      refresh();
      return true;
    } catch (e) {
      notifyError(e, action === 'save' ? "Couldn't save your answer" : "Couldn't close the request");
      refresh();
      return false;
    }
  }

  /** Opens the In progress tab, keeping the filters, and highlights the request there once it shows. */
  function viewInProgress(f: Feedback) {
    // The filters on screen now, or, from another page, the ones you sent it with.
    const next = new URLSearchParams(window.location.pathname === '/feedback' ? window.location.search : params);
    next.set('status', 'progress');
    next.delete('id');
    navigate({ pathname: '/feedback', search: `?${next}` }, { state: flashState([`feedback-${f.id}`]) });
  }

  /** Takes back what you just did: each request goes back to Waiting on you, with its answer to change. */
  async function undo(list: Feedback[]) {
    let failed = 0;
    for (const f of list) {
      try {
        await api.respondFeedback({ id: f.id, action: 'reopen' });
      } catch {
        failed++;
      }
    }
    setHandled((m) => {
      const next = new Map(m);
      for (const f of list) next.delete(f.id);
      return next;
    });
    if (failed) notifyError(new Error(`${failed} of ${list.length} couldn't be taken back`), "Couldn't undo it all");
    else notifySuccess(list.length === 1 ? `"${list[0]!.title}" is waiting on you again` : `${list.length} requests are waiting on you again`);
    refresh();
  }

  function forgetReopened(id: string) {
    setReopened((r) => ({ ...r, from: new Map([...r.from].filter(([k]) => k !== id)) }));
  }

  /** Opens a request again where it is, with its answer to change. */
  async function onReopen(f: Feedback): Promise<boolean> {
    try {
      const { feedback: next } = await api.respondFeedback({ id: f.id, action: 'reopen' });
      setHandled((m) => new Map([...m].filter(([k]) => k !== f.id)));
      setLatest((m) => new Map(m).set(f.id, next));
      setReopened((r) => ({ ...r, from: new Map(r.from).set(f.id, statusSection(f)) }));
      notifySuccess(`"${f.title}" is open again: change your answer right here`);
      refresh();
      return true;
    } catch (e) {
      notifyError(e, "Couldn't open the request");
      refresh();
      return false;
    }
  }

  /** Sets a request's priority, and says which of its tasks took it. */
  async function keepAsAsset(f: Feedback, m: FeedbackMedia): Promise<void> {
    try {
      const { asset } = await api.assetFromFeedback({ feedbackId: f.id, mediaId: m.id });
      notifySuccess(`Kept on the Assets tab, under ${asset.category}`);
    } catch (e) {
      notifyError(e, "Couldn't keep it as an asset");
      throw e;
    }
  }

  async function onPriority(f: Feedback, priority: TaskPriority): Promise<boolean> {
    try {
      const { tasks } = await api.respondFeedback({ id: f.id, action: 'priority', priority });
      const label = TASK_PRIORITY_LABEL[priority];
      notifySuccess(`"${f.title}" is ${label} priority${tasks?.length ? `, and so ${tasks.length === 1 ? 'is its task' : 'are its tasks'} ${tasks.join(', ')}` : ''}`);
      refresh();
      return true;
    } catch (e) {
      notifyError(e, "Couldn't set the priority");
      refresh();
      return false;
    }
  }

  async function onSkip(f: Feedback): Promise<boolean> {
    try {
      await api.respondFeedback({ id: f.id, action: 'skip' });
      setHandled((m) => new Map(m).set(f.id, f.status));
      notifyUndo(`Marked "${f.title}" not relevant`, () => void undo([f]));
      refresh();
      return true;
    } catch (e) {
      notifyError(e, "Couldn't mark the request not relevant");
      refresh();
      return false;
    }
  }

  /** Moves a request to a chat, as its first message, and opens it there. A blocker stays here too. */
  async function onChat(f: Feedback): Promise<boolean> {
    try {
      const { project, thread, feedback: next } = await api.chatAboutFeedback(f.id);
      if (next.status !== 'open') notifyUndo(`Moved "${f.title}" to this chat`, () => void undo([f]));
      navigate(chatThreadPath(project, thread.id));
      return true;
    } catch (e) {
      notifyError(e, "Couldn't open a chat about it");
      refresh();
      return false;
    }
  }

  async function onClose(f: Feedback): Promise<boolean> {
    try {
      await api.respondFeedback({ id: f.id, action: 'close' });
      setHandled((m) => new Map(m).set(f.id, f.status));
      notifyUndo(`Closed "${f.title}"`, () => void undo([f]));
      refresh();
      return true;
    } catch (e) {
      notifyError(e, "Couldn't close the request");
      refresh();
      return false;
    }
  }

  const findRequest = (id: string) => byId.get(id);

  async function uploadAnswerMedia(f: Feedback, file: File) {
    return (await api.addAnswerMedia(f.id, file, mediaTypeOf(file))).stored;
  }

  const answerCard = (f: Feedback) => (
    <FeedbackCard
      feedback={f}
      findRequest={findRequest}
      agent={agentOf(f)}
      highlighted={f.id === focusId}
      mediaUrl={(m) => feedbackMediaUrl(f.id, m)}
      uploadAnswerMedia={(file) => uploadAnswerMedia(f, file)}
      removeAnswerMedia={async (m) => {
        await api.removeAnswerMedia(f.id, m);
      }}
      onAnswer={(action, answer) => onAnswer(f, action, answer)}
      onSkip={() => onSkip(f)}
      onChat={f.project ? () => onChat(f) : undefined}
      onPriority={(p) => onPriority(f, p)}
      onKeepMedia={(m) => keepAsAsset(f, m)}
    />
  );

  const progressCard = (f: Feedback) => {
    const b = blockedFeedback(f, blockedNow);
    return (
      <FeedbackProgressCard
        feedback={f}
        findRequest={findRequest}
        agent={agentOf(f)}
        blocked={b && { since: b.since, prompts: <PermissionPrompts agent={b} brief onChange={() => (blockedNow.refresh(), refresh())} /> }}
        message={f.messageId ? messages.get(f.messageId) : undefined}
        now={data!.now}
        release={data!.releases?.[f.id]}
        highlighted={f.id === focusId}
        mediaUrl={(m) => feedbackMediaUrl(f.id, m)}
        onClose={onClose}
        onSkip={onSkip}
        onReopen={onReopen}
        onPriority={(p) => onPriority(f, p)}
        onKeepMedia={(m) => keepAsAsset(f, m)}
      />
    );
  };

  return (
    <>
      <PageHeader title="Feedback">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        {data && (
          <Button variant="default" size="xs" leftSection={<IconClockX size={14} />} onClick={() => setAutoClose(true)}>
            Auto-close
          </Button>
        )}
      </PageHeader>
      {data && (
        <AutoCloseFeedback
          opened={autoClose}
          onClose={() => setAutoClose(false)}
          everything={everything.filter(shown)}
          shown={shownOpen}
          onPage={onPage}
          filtered={activeCount > 0 || game !== null || tab !== 'all'}
          projects={projects}
          initialProject={game}
          now={data.now}
          onClosed={(closed, message) => {
            setHandled((m) => {
              const next = new Map(m);
              for (const f of closed) next.set(f.id, byId.get(f.id)?.status ?? 'open');
              return next;
            });
            if (closed.length) notifyUndo(message, () => void undo(closed));
            refresh();
          }}
        />
      )}
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={6} />
        )
      ) : (
        <Stack gap="xl">
          <Stack gap="sm">
            <Tabs value={tab} onChange={(v) => update({ status: v === 'all' ? null : v })} keepMounted={false}>
              <Tabs.List>
                {STATUS_TABS.map((t) => (
                  <Tabs.Tab
                    key={t.value}
                    value={t.value}
                    rightSection={
                      <Badge size="xs" variant={t.value === 'waiting' && counts.waiting > 0 ? 'filled' : 'light'} color={t.value === 'waiting' && counts.waiting > 0 ? 'red' : 'gray'} circle={counts[t.value] < 10}>
                        {counts[t.value]}
                      </Badge>
                    }
                  >
                    {t.label}
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs>
            <FilterBar activeCount={activeCount}>
              <DebouncedTextInput
                label="Search"
                placeholder="Title, question, answer, agent, loop"
                leftSection={<IconSearch size={16} />}
                value={q}
                onCommit={(v) => update({ q: v.trim() ? v : null })}
                size="xs"
                w={{ base: '100%', sm: 240 }}
              />
              {loops.length > 0 && (
                <Select label="Loop" placeholder="All loops" data={loopOptions} value={loopId} onChange={(v) => update({ loop: v })} clearable searchable size="xs" w={180} />
              )}
              <Select label="Agent" placeholder="All agents" data={agentNames} value={agentName} onChange={(v) => update({ agent: v })} clearable searchable size="xs" w={180} />
              <Select label="PC" placeholder="All PCs" data={machines} value={machine} onChange={(v) => update({ pc: v })} clearable searchable size="xs" w={150} />
              {groups.length > 0 && (
                <Select label="Group" placeholder="All groups" data={groups} value={group} onChange={(v) => update({ group: v })} clearable searchable size="xs" w={150} />
              )}
              <Select
                label="Sort"
                data={SORTS.map((x) => ({ value: x.value, label: x.label }))}
                value={sort}
                onChange={(v) => update({ sort: v === 'newest' ? null : v })}
                allowDeselect={false}
                size="xs"
                w={170}
              />
              {activeCount > 0 && (
                <Button variant="subtle" size="xs" leftSection={<IconX size={14} />} onClick={() => update({ loop: null, agent: null, pc: null, group: null, q: null })}>
                  Clear filters
                </Button>
              )}
            </FilterBar>
          </Stack>

          {(activeCount > 0 || game) && counts.all === 0 && (
            <EmptyState title={activeCount > 0 ? 'Nothing matches these filters' : `No feedback in ${game} yet`}>
              {activeCount > 0 ? 'Clear a filter to see more.' : 'Pick another project at the top of the page to see its requests.'}
            </EmptyState>
          )}

          {!show('waiting') || (open.length === 0 && (activeCount > 0 || game !== null || counts.waiting > 0)) ? null : open.length === 0 ? (
            <EmptyState title="Nothing waiting on you">
              When an agent wants your view on something it made, or can't get past something without you, it asks here. Agents
              ask with{' '}
              <Text span ff="monospace" size="sm">
                agentctl feedback ask
              </Text>{' '}
              (see{' '}
              <Anchor component={Link} to="/instructions" size="sm">
                Instructions
              </Anchor>
              ).
            </EmptyState>
          ) : (
            <Stack gap="sm" id="feedback-waiting">
              <SectionTitle title="Waiting on you" />
              <Text size="sm" c="dimmed">
                {plural(counts.waiting, 'request is', 'requests are')} waiting on you. Pick, rate or write, then press Close when you're done, or Save
                to come back to it later.
              </Text>
              <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing="md" verticalSpacing="md">
                {openPage.items.map((f) => (
                  <div key={f.id} className={openFresh(f) ? 'am-arrive am-arrive-new' : 'am-arrive'}>
                    {f.status === 'open' ? answerCard(f) : progressCard(f)}
                  </div>
                ))}
              </SimpleGrid>
              <Pager {...openPage} total={open.length} size={PAGE_SIZE.waiting} onChange={openPage.setPage} anchor="feedback-waiting" />
            </Stack>
          )}

          {show('progress') && (progress.length > 0 || tab === 'progress') && (
            <Stack gap="sm" id="feedback-progress">
              <SectionTitle title="In progress" />
              {progress.length === 0 && (
                <Text size="sm" c="dimmed">
                  Nothing in progress: requests you've answered show here until the agent closes them.
                </Text>
              )}
              <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing="md" verticalSpacing="md">
                {progressPage.items.map((f) => (
                  <div key={f.id} className={progressFresh(f) ? 'am-arrive am-arrive-new' : 'am-arrive'}>
                    {f.status === 'open' ? (
                      answerCard(f)
                    ) : (
                      progressCard(f)
                    )}
                  </div>
                ))}
              </SimpleGrid>
              <Pager {...progressPage} total={progress.length} size={PAGE_SIZE.progress} onChange={progressPage.setPage} anchor="feedback-progress" />
            </Stack>
          )}

          {show('done') && (done.length > 0 || tab === 'done') && (
            <Stack gap="xs" id="feedback-done">
              <SectionTitle
                title="Done"
                hint={{ short: `last ${FEEDBACK_RECENT_DAYS} days`, long: `Requests closed or followed up in the last ${FEEDBACK_RECENT_DAYS} days` }}
              />
              {done.length === 0 ? (
                <Text size="sm" c="dimmed">
                  Nothing closed in the last {FEEDBACK_RECENT_DAYS} days.
                </Text>
              ) : (
                <>
                  <Paper withBorder px="md" py="xs" radius="md">
                    {donePage.items.map((f) =>
                      f.status === 'open' ? (
                        <div key={f.id} className="am-feedback-done" style={{ paddingBlock: 10 }}>
                          <div style={{ maxWidth: 720 }}>{answerCard(f)}</div>
                        </div>
                      ) : (
                        <DoneRow key={f.id} f={f} fresh={doneFresh(f)} release={data.releases?.[f.id]} focused={f.id === focusId} onReopen={onReopen} onPriority={onPriority} onKeepMedia={keepAsAsset} />
                      ),
                    )}
                  </Paper>
                  <Pager {...donePage} total={done.length} size={PAGE_SIZE.done} onChange={donePage.setPage} anchor="feedback-done" />
                </>
              )}
            </Stack>
          )}

          <EmailSubscriptions projects={projects} />
        </Stack>
      )}
    </>
  );
}

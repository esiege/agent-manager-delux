// Releases: what agents have shipped, newest release date first. Each one links to where the release
// is, with its screenshots, change notes and what the agent has to say about it. The newest release
// of each project is marked Latest, and "Latest only" hides the rest. A project's guide, site or
// roadmap is a product of it, named after the project, with a Latest of its own. Each release folds
// to a row: the latest ones start open and older ones folded, and Collapse all and Expand all fold or
// open them all. Filters pick a project, type (game, website or artifact), agent or PC; they live in
// the URL, and ?id= opens on one.
// Playtest notes: any number of notes on a release. Saving sends each to the agent that released it
// as a Feedback item, already answered, so it shows on the Feedback tab under In progress. A release
// lists all its notes, done or not; one filed as a task shows "Filed as task" and links to the task,
// with where the task is now. One linked to a task that was there before it shows "Task already
// exists" and links to that task. A note posted on the wrong release can be deleted (the bin beside
// it): if the agent has it, it's told the note was posted there by mistake and to drop it.
// Release settings (the header button): each game's cadence and versioning rules (ReleaseSettings.tsx).
// Incoming releases, above the list: the ones asked for with Request one now that haven't gone out,
// with when each should be out (IncomingReleases.tsx).
// Change notes link the tasks they name ("1020: UFOs only in Las Vegas", "T-12") that are on the
// project's board, with the task's status and title on hover.

import { LIMITS, TASK_STATUS_LABEL, feedbackReleases, feedbackStatusLabel, madeTaskOf, RELEASE_TYPES, RELEASE_TYPE_LABEL, releasedAtOf, releaseNameOf, releaseTypeOf, type Feedback, type FeedbackMedia, type FeedbackRelease, type IncomingReleasesResponse, type LoopView, type Release, type ReleaseNotesListResponse, type ReleasesResponse, type ReleaseTask, type TaskSummary } from '@agent-manager-delux/shared';
import { ActionIcon, Anchor, Badge, Box, Button, FileButton, Group, Paper, Select, Stack, Switch, Text, Textarea, Title, Tooltip, Typography, UnstyledButton } from '@mantine/core';
import { IconChevronDown, IconChevronRight, IconExternalLink, IconFoldDown, IconFoldUp, IconLink, IconPhoto, IconPlus, IconSettings, IconTrash, IconX } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import Markdown, { type Components, type Options } from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';
import { MediaStrip } from '../components/FeedbackCard';
import { FeedbackReleaseTag, FeedbackTaskLinks, feedbackStatusColor, taskLinkKey } from '../components/FeedbackProgress';
import { FilterBar } from '../components/FilterBar';
import { IncomingReleases } from '../components/IncomingReleases';
import { PageHeader } from '../components/PageHeader';
import { ReleaseSettings } from '../components/ReleaseSettings';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { api, feedbackMediaUrl, releaseScreenshotUrl } from '../lib/api';
import { agentPath } from '../lib/labels';
import { mediaTypeOf, whyNotAttach } from '../lib/media';
import { notifyError, notifyInfo, notifySuccess } from '../lib/notify';
import { remarkTaskLinks, type TaskLinkOf } from '../lib/taskLinks';
import { taskPath } from '../lib/tasks';
import { usePolling } from '../lib/usePolling';
import { useUrlState } from '../lib/urlState';

const POLL_MS = 30_000;
const FOLD_CHARS = 900;
const FOLD_LINES = 14;

const loadReleases = (signal: AbortSignal) => api.releases(signal, { tasks: true });
const loadNotes = (signal: AbortSignal) => api.releaseNotes(signal);
const loadIncoming = (signal: AbortSignal) => api.incomingReleases(signal);

const projectOf = (r: Release) => r.project ?? r.agentName;

/** A release's project, then its product when it's a guide, site or the like of that project. */
function ReleaseName({ release: r }: { release: Release }) {
  return (
    <>
      {projectOf(r)}
      {r.product && (
        <Text span inherit c="dimmed" fw={500}>
          {' · '}
          {r.product}
        </Text>
      )}
    </>
  );
}

/** A date only: release dates are often given as a day, stored as midnight UTC. */
const releaseDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Screenshots in the shape the feedback picture strip shows. */
const asMedia = (r: Release): FeedbackMedia[] => (r.screenshots ?? []).map((s) => ({ ...s, kind: 'image' }));

function choices(list: readonly Release[], pick: (r: Release) => string | null): string[] {
  return [...new Set(list.map(pick).filter((v): v is string => Boolean(v)))].sort((a, b) => a.localeCompare(b));
}

/** Links in change notes: a task's opens in the site, others as before. */
const NOTES_COMPONENTS: Components = {
  a({ href, title, children }) {
    return href?.startsWith('/') ? (
      <Link to={href} title={title}>
        {children}
      </Link>
    ) : (
      <a href={href} title={title}>
        {children}
      </a>
    );
  },
};

/** Change notes, with the tasks they name that are on the project's board linked. */
function Notes({ text, project, tasks }: { text: string; project: string | null; tasks: ReadonlyMap<string, ReleaseTask> }) {
  const long = text.length > FOLD_CHARS || text.split('\n').length > FOLD_LINES;
  const [expanded, setExpanded] = useState(false);
  const plugins = useMemo<Options['remarkPlugins']>(() => {
    const linkOf: TaskLinkOf = (key) => {
      const t = project ? tasks.get(taskLinkKey(project, key)) : undefined;
      return t ? { url: taskPath(t.project, t.key), title: `${t.key} · ${TASK_STATUS_LABEL[t.status]}: ${t.title}` } : null;
    };
    return [remarkGfm, [remarkTaskLinks, linkOf]];
  }, [project, tasks]);
  return (
    <div>
      <Typography className="am-markdown am-release-notes" data-folded={long && !expanded ? true : undefined} fz="sm">
        <Markdown remarkPlugins={plugins} components={NOTES_COMPONENTS} skipHtml>
          {text}
        </Markdown>
      </Typography>
      {long && (
        <Anchor component="button" type="button" size="xs" onClick={() => setExpanded((e) => !e)} aria-expanded={expanded}>
          {expanded ? 'Show less' : 'Show all the notes'}
        </Anchor>
      )}
    </div>
  );
}

interface NoteDraft {
  text: string;
  /** Pictures to send with the note, each with a local preview. */
  pictures: { file: File; preview: string }[];
}

/** A note answered that no session has: its session stopped, so it waits (Feedback.delivery says for what). */
const waiting = (f: Feedback) => (f.status === 'sent' || f.status === 'dismissed') && !f.messageId;

const fold = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

/**
 * Where a release's playtest notes go: the agent that sent it, or the loop it was handed to. Hand
 * it to a loop (or another one) here; the notes no session has read yet go along.
 */
function NotesGoTo({ release, onChanged }: { release: Release; onChanged: () => void }) {
  const [picking, setPicking] = useState(false);
  const [loops, setLoops] = useState<LoopView[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!picking || loops) return;
    const ctl = new AbortController();
    api
      .loops(ctl.signal)
      .then((r) => setLoops(r.loops))
      .catch((e) => !ctl.signal.aborted && notifyError(e, "Couldn't load the loops"));
    return () => ctl.abort();
  }, [picking, loops]);
  // The game's own loops; every loop when it has none.
  const choices = useMemo(() => {
    const all = loops ?? [];
    const own = all.filter((l) => fold(l.project) === fold(release.project));
    return (own.length ? own : all)
      .filter((l) => l.id !== release.loop?.id)
      .map((l) => ({ value: l.id, label: `${l.title || l.name}${own.length ? '' : ` (${l.project ?? 'no project'})`}${l.agentState && l.agentState !== 'stopped' ? '' : ' · stopped'}` }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [loops, release.project, release.loop?.id]);
  const hand = async (loop: string) => {
    setBusy(true);
    try {
      const res = await api.setReleaseLoop(release.id, loop);
      const name = res.release.loop?.name ?? 'the loop';
      notifySuccess(`${release.version} handed to ${name}: ${res.moved ? `${res.moved === 1 ? 'its unread note went' : `its ${res.moved} unread notes went`} along` : 'new notes go there'}.`);
      setPicking(false);
      onChanged();
    } catch (e) {
      notifyError(e, "Couldn't hand the release to the loop");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Group gap={6} mb={4} wrap="wrap" align="center">
      <Text size="xs" c="dimmed">
        Playtest notes · go to{' '}
        {release.loop ? (
          <>
            the loop{' '}
            <Text span size="xs" fw={500} c="var(--mantine-color-text)">
              {release.loop.name}
            </Text>
          </>
        ) : (
          <>{release.agentName}, which sent it</>
        )}
      </Text>
      {picking ? (
        <>
          <Select
            size="xs"
            w={240}
            placeholder={loops ? 'Pick a loop' : 'Loading the loops…'}
            data={choices}
            searchable
            disabled={busy || !loops}
            onChange={(v) => v && void hand(v)}
            comboboxProps={{ withinPortal: true }}
            aria-label="Loop to send the notes to"
          />
          <Anchor component="button" type="button" size="xs" c="dimmed" onClick={() => setPicking(false)}>
            Cancel
          </Anchor>
        </>
      ) : (
        <Anchor component="button" type="button" size="xs" onClick={() => setPicking(true)}>
          {release.loop ? 'Change' : 'Send to a loop instead'}
        </Anchor>
      )}
    </Group>
  );
}

/** A note with only pictures still needs words for the agent. */
const noteText = (d: NoteDraft) => d.text.trim() || (d.pictures.length ? (d.pictures.length === 1 ? 'See the picture.' : 'See the pictures.') : '');

/** The notes sent on a release, and a form to write more, each with pictures if you like. */
function PlaytestNotes({
  release,
  sent,
  tasks,
  fixedIn,
  onSaved,
}: {
  release: Release;
  sent: Feedback[];
  tasks: ReadonlyMap<string, TaskSummary>;
  /** The release each note's change went out in, by note id (feedbackReleases). */
  fixedIn: Readonly<Record<string, FeedbackRelease | null>>;
  onSaved: () => void;
}) {
  const [drafts, setDrafts] = useState<NoteDraft[]>([]);
  const [busy, setBusy] = useState(false);
  // The sent note asked about before it's deleted, and the one being deleted.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const filled = drafts.filter((d) => noteText(d));
  const change = (i: number, next: (d: NoteDraft) => NoteDraft) => setDrafts((prev) => prev.map((d, j) => (j === i ? next(d) : d)));
  // Previews are object URLs: let them go with the card.
  const previews = useRef(new Set<string>());
  useEffect(() => () => previews.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const addPictures = (i: number, files: File[]) => {
    const room = LIMITS.feedbackAnswerMedia - (drafts[i]?.pictures.length ?? 0);
    const taken: NoteDraft['pictures'] = [];
    for (const file of files) {
      const type = mediaTypeOf(file);
      const why = !type || !type.startsWith('image/') ? `${file.name}: attach a picture (PNG, JPEG, WebP or GIF)` : whyNotAttach(file);
      if (why) {
        notifyError(new Error(why), "Can't attach that file");
        continue;
      }
      if (taken.length >= room) {
        notifyError(new Error(`A note holds at most ${LIMITS.feedbackAnswerMedia} pictures`), "Can't attach more pictures");
        break;
      }
      const preview = URL.createObjectURL(file);
      previews.current.add(preview);
      taken.push({ file, preview });
    }
    if (taken.length) change(i, (d) => ({ ...d, pictures: [...d.pictures, ...taken] }));
  };

  const save = async () => {
    setBusy(true);
    // Sent so far, so a failure part-way doesn't send those again on the next try.
    const done = new Set<NoteDraft>();
    // Where the notes went: a note its session can't take yet says what it waits for.
    let waitingNote: Feedback | undefined;
    // The tasks made for them as they went out, for the toast.
    const made: string[] = [];
    const tasksOf = (list: Feedback[]) => made.push(...list.flatMap((f) => (madeTaskOf(f) ? [madeTaskOf(f)!.key] : [])));
    try {
      const plain = filled.filter((d) => d.pictures.length === 0);
      if (plain.length) {
        const sent = (await api.addReleaseNotes(release.id, plain.map(noteText))).feedback;
        waitingNote = sent.find(waiting);
        tasksOf(sent);
        plain.forEach((d) => done.add(d));
      }
      // A note with pictures is held open while they upload, then sent, so the agent is told about them.
      for (const d of filled.filter((x) => x.pictures.length > 0)) {
        const [held] = (await api.addReleaseNotes(release.id, [noteText(d)], true)).feedback;
        if (!held) throw new Error("The note wasn't saved");
        done.add(d);
        for (const p of d.pictures) await api.addAnswerMedia(held.id, p.file, mediaTypeOf(p.file) ?? p.file.type);
        const sent = (await api.respondFeedback({ id: held.id, action: 'send', note: noteText(d) })).feedback;
        if (waiting(sent)) waitingNote = sent;
        tasksOf([sent]);
      }
      const asTasks = made.length ? ` ${made.length === 1 ? 'Its task' : 'Their tasks'}: ${made.join(', ')}.` : '';
      if (waitingNote?.delivery) notifyInfo(`${waitingNote.delivery}${asTasks}`, filled.length === 1 ? 'Note saved, not delivered yet' : 'Notes saved, not delivered yet');
      else notifySuccess(`${filled.length === 1 ? 'Note sent to the agent' : `${filled.length} notes sent to the agent`}.${asTasks}`);
      setDrafts([]);
    } catch (err) {
      notifyError(err, done.size ? "Couldn't finish a note: it's waiting on the Feedback tab, where you can attach its pictures and send it" : "Couldn't save the notes");
      setDrafts((prev) => prev.filter((d) => !done.has(d)));
    } finally {
      setBusy(false);
      onSaved();
    }
  };
  const remove = async (f: Feedback) => {
    setDeleting(f.id);
    try {
      const { told } = await api.deleteReleaseNote(f.id);
      notifyInfo(told, 'Note deleted');
      setConfirming(null);
    } catch (err) {
      notifyError(err, "Couldn't delete the note");
    } finally {
      setDeleting(null);
      onSaved();
    }
  };
  return (
    <div>
      <NotesGoTo release={release} onChanged={onSaved} />
      <Stack gap="xs">
        {sent.map((f) => (
          <div key={f.id}>
            <Group gap="xs" wrap="nowrap" align="flex-start">
              <Badge size="xs" variant="light" color={noteColor(f)} tt="none" mt={3} style={{ flexShrink: 0 }}>
                {waiting(f) ? 'Waiting' : feedbackStatusLabel(f)}
              </Badge>
              <Box style={{ flex: 1, minWidth: 0 }}>
                <Anchor component={Link} to={`/feedback?id=${encodeURIComponent(f.id)}`} size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {f.response?.note ?? f.draft?.note ?? f.title}
                </Anchor>
              </Box>
              <Box mt={3}>
                <FeedbackReleaseTag release={fixedIn[f.id]} />
              </Box>
              {confirming !== f.id && (
                <Tooltip label="Delete this note: posted on the wrong release?">
                  <ActionIcon variant="subtle" color="gray" size="sm" onClick={() => setConfirming(f.id)} disabled={deleting !== null} aria-label="Delete this note">
                    <IconTrash size={14} />
                  </ActionIcon>
                </Tooltip>
              )}
            </Group>
            {confirming === f.id && (
              <Group gap="xs" mt={4} wrap="wrap">
                <Text size="xs" c="dimmed">
                  {f.status === 'open' ? 'Delete this note? It was never sent.' : "Delete this note? If the agent has it, it's told the note was posted here by mistake."}
                </Text>
                <Button size="compact-xs" variant="default" onClick={() => setConfirming(null)} disabled={deleting === f.id}>
                  Keep it
                </Button>
                <Button size="compact-xs" color="red" onClick={() => void remove(f)} loading={deleting === f.id}>
                  Delete
                </Button>
              </Group>
            )}
            {waiting(f) && f.delivery && (
              <Text size="xs" c="dimmed" mt={2}>
                {f.delivery}
              </Text>
            )}
            {(f.tasks ?? []).length > 0 && (
              <Box mt={4}>
                <FeedbackTaskLinks feedback={f} tasks={tasks} />
              </Box>
            )}
            {(f.answerMedia ?? []).length > 0 && (
              <Box mt={4}>
                <MediaStrip items={f.answerMedia ?? []} mediaUrl={(mediaId) => feedbackMediaUrl(f.id, mediaId)} captions={{}} />
              </Box>
            )}
          </div>
        ))}
        {drafts.map((d, i) => (
          <Group key={i} gap="xs" wrap="nowrap" align="flex-start">
            <Stack gap={6} style={{ flex: 1, minWidth: 0 }}>
              <Textarea
                value={d.text}
                onChange={(e) => {
                  const text = e.currentTarget.value;
                  change(i, (x) => ({ ...x, text }));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    if (!busy && filled.length > 0) void save();
                  }
                }}
                onPaste={(e) => {
                  const files = [...e.clipboardData.files];
                  if (files.length === 0 || busy) return;
                  e.preventDefault();
                  addPictures(i, files);
                }}
                placeholder="What you noticed: a bug, a feel, an idea. Paste a screenshot to attach it. Ctrl+Enter saves."
                autosize
                minRows={2}
                maxLength={4000}
                size="sm"
                autoFocus={i === drafts.length - 1}
                aria-label={`Playtest note ${i + 1}`}
              />
              <Group gap="xs" wrap="wrap" align="center">
                {d.pictures.map((p) => (
                  <div key={p.preview} className="am-note-picture">
                    <img src={p.preview} alt={p.file.name} />
                    <ActionIcon
                      size="xs"
                      radius="xl"
                      variant="filled"
                      color="dark"
                      disabled={busy}
                      onClick={() => change(i, (x) => ({ ...x, pictures: x.pictures.filter((y) => y !== p) }))}
                      aria-label={`Remove ${p.file.name}`}
                    >
                      <IconX size={10} />
                    </ActionIcon>
                  </div>
                ))}
                <FileButton onChange={(files) => addPictures(i, files)} accept="image/png,image/jpeg,image/webp,image/gif" multiple disabled={busy}>
                  {(props) => (
                    <Button {...props} variant="subtle" size="compact-xs" leftSection={<IconPhoto size={14} />}>
                      Add pictures
                    </Button>
                  )}
                </FileButton>
              </Group>
            </Stack>
            <Tooltip label="Remove this note">
              <ActionIcon variant="subtle" color="gray" mt={4} onClick={() => setDrafts((prev) => prev.filter((_, j) => j !== i))} aria-label={`Remove note ${i + 1}`}>
                <IconX size={16} />
              </ActionIcon>
            </Tooltip>
          </Group>
        ))}
        <Group gap="xs">
          <Button variant="default" size="xs" leftSection={<IconPlus size={14} />} onClick={() => setDrafts((prev) => [...prev, { text: '', pictures: [] }])} disabled={busy}>
            Add a note
          </Button>
          {drafts.length > 0 && (
            <Button size="xs" onClick={save} loading={busy} disabled={filled.length === 0}>
              Save
            </Button>
          )}
        </Group>
        {drafts.length > 0 && (
          <Text size="xs" c="dimmed">
            Saving sends each note, with its pictures, to {release.agentName} as feedback. They show on the Feedback tab under In progress.
          </Text>
        )}
      </Stack>
    </div>
  );
}

interface ReleaseCardProps {
  release: Release;
  latest: boolean;
  highlighted: boolean;
  collapsed: boolean;
  onToggle: () => void;
  notes: Feedback[];
  /** The tasks notes were filed as, by taskLinkKey. */
  tasks: ReadonlyMap<string, TaskSummary>;
  /** The tasks change notes name, by taskLinkKey. */
  namedTasks: ReadonlyMap<string, ReleaseTask>;
  /** The release each note's change went out in, by note id. */
  fixedIn: Readonly<Record<string, FeedbackRelease | null>>;
  onNotesSaved: () => void;
}

/** A note's status badge color: green once closed, orange while it waits, cyan for "Task already exists", else blue. */
function noteColor(f: Feedback): string {
  if (f.status === 'closed') return 'green';
  if (waiting(f)) return 'orange';
  return feedbackStatusColor(f) === 'cyan' ? 'cyan' : 'blue';
}

/** Where a release's notes are, for its folded row: "3 Filed as task, 1 Agent planning". */
function notesByStatus(notes: Feedback[]): string {
  const counts = new Map<string, number>();
  for (const f of notes) {
    const label = waiting(f) ? 'Waiting' : feedbackStatusLabel(f);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, n]) => `${n} ${label}`).join(', ');
}

/** A folded release: one row with its project, version, name and date. */
function ReleaseRow({ release: r, latest, highlighted, onToggle, notes }: ReleaseCardProps) {
  const shots = r.screenshots?.length ?? 0;
  return (
    <Paper withBorder radius="md" px="sm" py={6} className="am-release" id={`release-${r.id}`} data-latest={latest || undefined} data-highlighted={highlighted || undefined}>
      <Group gap="xs" wrap="nowrap" align="flex-start">
        <UnstyledButton onClick={onToggle} aria-expanded={false} aria-label={`Expand ${releaseNameOf(r)} ${r.version}`} miw={0} style={{ flex: 1 }}>
          <Group gap="xs" wrap="nowrap" miw={0} align="flex-start">
            <IconChevronRight size={16} aria-hidden style={{ flexShrink: 0, marginTop: 3 }} />
            {/* One row on a wide screen; on a narrow one the name gets a row to itself, in full. */}
            <div className="am-release-row">
              <Text fw={600} size="sm" className="am-release-row-name">
                <ReleaseName release={r} />
              </Text>
              <Group gap="xs" wrap="wrap" miw={0}>
                <Badge variant="light" tt="none" style={{ maxWidth: '100%' }}>
                  {r.version}
                </Badge>
                {latest && (
                  <Badge size="xs" color="green" variant="filled" tt="none" style={{ flexShrink: 0 }}>
                    Latest
                  </Badge>
                )}
                {r.title && (
                  <Text size="sm" c="dimmed" className="am-release-row-title">
                    {r.title}
                  </Text>
                )}
                <Text size="xs" c="dimmed" hiddenFrom="sm" style={{ whiteSpace: 'nowrap' }}>
                  {releaseDate(releasedAtOf(r))}
                </Text>
              </Group>
            </div>
          </Group>
        </UnstyledButton>
        {shots > 0 && (
          <Tooltip label={`${shots} screenshot${shots === 1 ? '' : 's'}`}>
            <Group gap={2} wrap="nowrap" c="dimmed" visibleFrom="xs">
              <IconPhoto size={14} aria-hidden />
              <Text size="xs">{shots}</Text>
            </Group>
          </Tooltip>
        )}
        {notes.length > 0 && (
          <Tooltip label={notesByStatus(notes)} multiline maw={320}>
            <Badge size="xs" variant="light" tt="none" visibleFrom="xs" style={{ flexShrink: 0 }}>
              {notes.length} note{notes.length === 1 ? '' : 's'}
            </Badge>
          </Tooltip>
        )}
        <Text size="xs" c="dimmed" visibleFrom="sm" style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
          {releaseDate(releasedAtOf(r))}
        </Text>
        <Tooltip label="Open release">
          <ActionIcon component="a" href={r.url} target="_blank" rel="noopener noreferrer" variant="subtle" size="md" aria-label="Open release">
            <IconExternalLink size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
    </Paper>
  );
}

function ReleaseCard(props: ReleaseCardProps) {
  const { release: r, latest, highlighted, collapsed, onToggle, notes, tasks, namedTasks, fixedIn, onNotesSaved } = props;
  if (collapsed) return <ReleaseRow {...props} />;
  const shots = asMedia(r);
  return (
    <Paper withBorder radius="md" p="md" className="am-release" id={`release-${r.id}`} data-latest={latest || undefined} data-highlighted={highlighted || undefined}>
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
          <Group gap={6} align="flex-start" wrap="nowrap" miw={0}>
            <Tooltip label="Fold to a row">
              <ActionIcon variant="subtle" color="gray" size="md" mt={2} onClick={onToggle} aria-expanded aria-label={`Collapse ${releaseNameOf(r)} ${r.version}`}>
                <IconChevronDown size={16} />
              </ActionIcon>
            </Tooltip>
            <Stack gap={2} miw={0}>
              <Group gap="xs" align="center" wrap="wrap">
                <Title order={2} size="h4" style={{ overflowWrap: 'anywhere' }}>
                  <ReleaseName release={r} />
                </Title>
                <Badge size="lg" variant="light" tt="none" style={{ maxWidth: '100%' }}>
                  {r.version}
                </Badge>
                {latest && (
                  <Badge size="sm" color="green" variant="filled" tt="none">
                    Latest
                  </Badge>
                )}
                <Badge size="sm" color="gray" variant="outline" tt="none">
                  {RELEASE_TYPE_LABEL[releaseTypeOf(r)]}
                </Badge>
              </Group>
              {r.title && (
                <Text fw={500} style={{ overflowWrap: 'anywhere' }}>
                  {r.title}
                </Text>
              )}
            </Stack>
          </Group>
          <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
            <Button component="a" href={r.url} target="_blank" rel="noopener noreferrer" size="xs" leftSection={<IconExternalLink size={14} />} visibleFrom="xs">
              Open release
            </Button>
            <Tooltip label="Open release">
              <ActionIcon component="a" href={r.url} target="_blank" rel="noopener noreferrer" variant="filled" size="lg" aria-label="Open release" hiddenFrom="xs">
                <IconExternalLink size={16} />
              </ActionIcon>
            </Tooltip>
          </Group>
        </Group>

        {r.links.length > 0 && (
          <Group gap="md" wrap="wrap">
            {r.links.map((l) => (
              <Anchor key={l.url} href={l.url} target="_blank" rel="noopener noreferrer" size="sm">
                <Group gap={4} wrap="nowrap" component="span">
                  <IconLink size={14} aria-hidden />
                  {l.label}
                </Group>
              </Anchor>
            ))}
          </Group>
        )}

        {shots.length > 0 && <MediaStrip items={shots} mediaUrl={(shotId) => releaseScreenshotUrl(r.id, shotId)} captions={{}} />}

        {r.notes && (
          <div>
            <Text size="xs" c="dimmed" mb={4}>
              Change notes
            </Text>
            <Notes text={r.notes} project={r.project} tasks={namedTasks} />
          </div>
        )}

        {r.comment && (
          <Box className="am-release-comment">
            <Text size="xs" c="dimmed" mb={4}>
              From {r.agentName}
            </Text>
            <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {r.comment}
            </Text>
          </Box>
        )}

        <PlaytestNotes release={r} sent={notes} tasks={tasks} fixedIn={fixedIn} onSaved={onNotesSaved} />

        <Text size="xs" c="dimmed" component="div">
          Released{' '}
          <Text span size="xs" fw={500} c="var(--mantine-color-text)" title={new Date(releasedAtOf(r)).toLocaleString()}>
            {releaseDate(releasedAtOf(r))}
          </Text>{' '}
          · sent by{' '}
          <Anchor component={Link} to={agentPath(r.agentId)} size="xs">
            {r.agentName}
          </Anchor>{' '}
          on {r.machine} · <RelativeTime iso={r.createdAt} span size="xs" />
          {r.updatedAt !== r.createdAt && (
            <>
              {' '}
              · updated <RelativeTime iso={r.updatedAt} span size="xs" />
            </>
          )}
        </Text>
      </Stack>
    </Paper>
  );
}

export function ReleasesPage() {
  const { data, error, updatedAt, refresh } = usePolling<ReleasesResponse>('releases', loadReleases, { intervalMs: POLL_MS });
  const notesPoll = usePolling<ReleaseNotesListResponse>('release-notes', loadNotes, { intervalMs: POLL_MS });
  const incomingPoll = usePolling<IncomingReleasesResponse>('releases-incoming', loadIncoming, { intervalMs: POLL_MS });
  const { params, update } = useUrlState();
  const focusId = params.get('id');
  const latestOnly = params.get('show') === 'latest';
  // How releases start: latest open and older folded, or all of one after Collapse all or Expand
  // all; and the ones folded or opened one at a time since.
  const [fold, setFold] = useState<'older' | 'all' | 'none'>('older');
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const [settingsOpen, setSettingsOpen] = useState(false);

  const foldAll = (value: boolean) => {
    setFold(value ? 'all' : 'none');
    setToggled(new Set());
  };
  const toggle = (id: string) =>
    setToggled((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const everything = useMemo(() => data?.releases ?? [], [data]);
  // Playtest notes by release, oldest first: all of them, done or not, for as long as feedback is kept.
  const notesByRelease = useMemo(() => {
    const by = new Map<string, Feedback[]>();
    for (const f of notesPoll.data?.feedback ?? []) if (f.release) by.set(f.release, [...(by.get(f.release) ?? []), f]);
    for (const list of by.values()) list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return by;
  }, [notesPoll.data]);
  // The tasks notes were filed as, as they are now.
  const notesTasks = useMemo(() => new Map((notesPoll.data?.tasks ?? []).map((t) => [taskLinkKey(t.project, t.key), t])), [notesPoll.data]);
  // The release each note's change went out in.
  const fixedIn = useMemo(() => feedbackReleases(notesPoll.data?.feedback ?? [], everything), [notesPoll.data, everything]);
  // The tasks change notes name, to link.
  const namedTasks = useMemo(() => new Map((data?.tasks ?? []).map((t) => [taskLinkKey(t.project, t.key), t])), [data]);
  const games = useMemo(() => choices(everything, projectOf), [everything]);
  // Only the types some release has, in their own order.
  const types = useMemo(() => {
    const present = new Set(everything.map(releaseTypeOf));
    return RELEASE_TYPES.filter((t) => present.has(t)).map((t) => ({ value: t as string, label: RELEASE_TYPE_LABEL[t] }));
  }, [everything]);
  const agentNames = useMemo(() => choices(everything, (r) => r.agentName), [everything]);
  const machines = useMemo(() => choices(everything, (r) => r.machine), [everything]);
  // The list is newest release first, so the first of each project (and of each product of one) is its latest.
  const latestIds = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of everything) if (!seen.has(releaseNameOf(r))) seen.set(releaseNameOf(r), r.id);
    return new Set(seen.values());
  }, [everything]);

  const pickIn = (key: string, list: string[]) => {
    const v = params.get(key);
    return v && list.includes(v) ? v : null;
  };
  const game = pickIn('game', games);
  const type = pickIn(
    'type',
    types.map((t) => t.value),
  );
  const agentName = pickIn('agent', agentNames);
  const machine = pickIn('pc', machines);
  const activeCount = [game, type, agentName, machine].filter(Boolean).length;
  const incoming = (incomingPoll.data?.incoming ?? []).filter((i) => !game || i.game.toLowerCase() === game.toLowerCase());
  const shown = everything.filter(
    (r) =>
      (!latestOnly || latestIds.has(r.id)) &&
      (!game || projectOf(r) === game) &&
      (!type || releaseTypeOf(r) === type) &&
      (!agentName || r.agentName === agentName) &&
      (!machine || r.machine === machine),
  );
  const olderCount = everything.length - latestIds.size;
  // A linked release always opens.
  const isCollapsed = (id: string) => {
    if (id === focusId) return false;
    const folded = fold === 'all' || (fold === 'older' && !latestIds.has(id));
    return folded !== toggled.has(id);
  };

  // A link to one release opens the page on it: show it whatever the filters say.
  const focusFound = Boolean(focusId && everything.some((r) => r.id === focusId));
  useEffect(() => {
    if (!focusFound || !focusId) return;
    update({ game: null, type: null, agent: null, pc: null, show: null });
    requestAnimationFrame(() => document.getElementById(`release-${focusId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    // Only when the link's release first appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusFound, focusId]);

  return (
    <>
      <PageHeader title="Releases">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        <Button variant="default" size="xs" leftSection={<IconSettings size={14} />} onClick={() => setSettingsOpen(true)}>
          Release settings
        </Button>
      </PageHeader>
      <ReleaseSettings opened={settingsOpen} onClose={() => setSettingsOpen(false)} games={games} initialGame={game} onRequested={incomingPoll.refresh} />
      {Boolean(incoming.length) && (
        <Box maw={960} mb="md">
          <IncomingReleases items={incoming} onCancelled={incomingPoll.refresh} />
        </Box>
      )}
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={6} />
        )
      ) : everything.length === 0 ? (
        <EmptyState title="No releases yet">
          When an agent ships a build, it announces it here with a link, screenshots, its change notes and its comments. Agents announce with{' '}
          <Text span ff="monospace" size="sm">
            agentctl release
          </Text>{' '}
          (see{' '}
          <Anchor component={Link} to="/instructions" size="sm">
            Instructions
          </Anchor>
          ).
        </EmptyState>
      ) : (
        <Stack gap="md" maw={960}>
          <FilterBar activeCount={activeCount}>
            <Select label="Project" placeholder="All projects" data={games} value={game} onChange={(v) => update({ game: v })} clearable searchable size="xs" w={200} />
            <Select label="Type" placeholder="All types" data={types} value={type} onChange={(v) => update({ type: v })} clearable size="xs" w={130} />
            <Select label="Agent" placeholder="All agents" data={agentNames} value={agentName} onChange={(v) => update({ agent: v })} clearable searchable size="xs" w={180} />
            <Select label="PC" placeholder="All PCs" data={machines} value={machine} onChange={(v) => update({ pc: v })} clearable searchable size="xs" w={150} />
            {activeCount > 0 && (
              <Button variant="subtle" size="xs" leftSection={<IconX size={14} />} onClick={() => update({ game: null, type: null, agent: null, pc: null })}>
                Clear filters
              </Button>
            )}
          </FilterBar>
          <Group justify="space-between" gap="sm" wrap="wrap">
            <Switch
              label={latestOnly || olderCount === 0 ? 'Latest only' : `Latest only (hides ${olderCount} older)`}
              checked={latestOnly}
              onChange={(e) => update({ show: e.currentTarget.checked ? 'latest' : null })}
              size="sm"
            />
            <Group gap="xs">
              <Button variant="default" size="xs" leftSection={<IconFoldUp size={14} />} onClick={() => foldAll(true)}>
                Collapse all
              </Button>
              <Button variant="default" size="xs" leftSection={<IconFoldDown size={14} />} onClick={() => foldAll(false)}>
                Expand all
              </Button>
            </Group>
          </Group>
          {shown.length === 0 ? (
            <EmptyState title="Nothing matches these filters">Clear a filter to see more.</EmptyState>
          ) : (
            <Stack gap="sm">
              {shown.map((r) => (
                <ReleaseCard
                  key={r.id}
                  release={r}
                  latest={latestIds.has(r.id)}
                  highlighted={r.id === focusId}
                  collapsed={isCollapsed(r.id)}
                  onToggle={() => toggle(r.id)}
                  notes={notesByRelease.get(r.id) ?? []}
                  tasks={notesTasks}
                  namedTasks={namedTasks}
                  fixedIn={fixedIn}
                  onNotesSaved={() => {
                    notesPoll.refresh();
                    refresh();
                  }}
                />
              ))}
            </Stack>
          )}
          {data.truncated && (
            <Text size="xs" c="dimmed">
              Showing the newest {everything.length} releases.
            </Text>
          )}
        </Stack>
      )}
    </>
  );
}

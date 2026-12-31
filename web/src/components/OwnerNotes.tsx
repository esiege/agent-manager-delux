// Notes the owner writes on a release (playtest notes) or on an artifact (comments). Saving sends each to
// the agent as a Feedback item, already answered, with a task made for it; the list shows where each is.

import { LIMITS, feedbackStatusLabel, madeTaskOf, type Feedback, type FeedbackRelease, type TaskSummary } from '@agent-manager-delux/shared';
import { ActionIcon, Anchor, Badge, Box, Button, FileButton, Group, Stack, Text, Textarea, Tooltip } from '@mantine/core';
import { IconPhoto, IconPlus, IconTrash, IconX } from '@tabler/icons-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useBlocked } from '../hooks/useBlocked';
import { api, feedbackMediaUrl } from '../lib/api';
import { BLOCKED_LABEL, NOTHING_BLOCKED, blockedFeedback, type BlockedNow } from '../lib/blocked';
import { mediaTypeOf, whyNotAttach } from '../lib/media';
import { notifyError, notifyInfo, notifySuccess } from '../lib/notify';
import { MediaStrip } from './FeedbackCard';
import { FeedbackReleaseTag, FeedbackTaskLinks, feedbackStatusColor } from './FeedbackProgress';

/** What the form says, which differs between a release and an artifact. */
export interface OwnerNoteWords {
  /** "Playtest note", for screen readers. */
  name: string;
  addLabel: string;
  placeholder: string;
  /** Under the form: what Save does. */
  savingDoes: string;
  deleteTip: string;
  deleteAsk: string;
}

interface NoteDraft {
  text: string;
  /** Pictures to send with the note, each with a local preview. */
  pictures: { file: File; preview: string }[];
}

/** A note answered that no session has: its session stopped, so it waits (Feedback.delivery says for what). */
export const waiting = (f: Feedback) => (f.status === 'sent' || f.status === 'dismissed') && !f.messageId;

/** A note with only pictures still needs words for the agent. */
const noteText = (d: NoteDraft) => d.text.trim() || (d.pictures.length ? (d.pictures.length === 1 ? 'See the picture.' : 'See the pictures.') : '');

/** A note's status badge color: green once closed, orange while it waits, cyan for "Task already exists", else blue. */
function noteColor(f: Feedback): string {
  if (f.status === 'closed') return 'green';
  if (waiting(f)) return 'orange';
  return feedbackStatusColor(f) === 'cyan' ? 'cyan' : 'blue';
}

/** Where the notes are, for a folded row: "3 Filed as task, 1 Agent planning". */
export function notesByStatus(notes: Feedback[], now: BlockedNow = NOTHING_BLOCKED): string {
  const counts = new Map<string, number>();
  for (const f of notes) {
    const label = blockedFeedback(f, now) ? BLOCKED_LABEL : waiting(f) ? 'Waiting' : feedbackStatusLabel(f);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, n]) => `${n} ${label}`).join(', ');
}

/** The notes sent on a release or an artifact, and a form to write more, each with pictures if you like. */
export function OwnerNotes({
  add,
  words,
  header,
  sent,
  tasks,
  fixedIn,
  onSaved,
}: {
  /** Saves notes; as drafts they're held open for their pictures. */
  add: (notes: string[], draft: boolean) => Promise<{ feedback: Feedback[] }>;
  words: OwnerNoteWords;
  /** Above the notes: where they go. */
  header?: ReactNode;
  sent: Feedback[];
  tasks: ReadonlyMap<string, TaskSummary>;
  /** The release each note's change went out in, by note id (feedbackReleases). */
  fixedIn?: Readonly<Record<string, FeedbackRelease | null>>;
  onSaved: () => void;
}) {
  const [drafts, setDrafts] = useState<NoteDraft[]>([]);
  const blockedNow = useBlocked();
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
      const why = !type.startsWith('image/') ? `${file.name}: attach a picture (PNG, JPEG, WebP or GIF)` : whyNotAttach(file);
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
        const sent = (await add(plain.map(noteText), false)).feedback;
        waitingNote = sent.find(waiting);
        tasksOf(sent);
        plain.forEach((d) => done.add(d));
      }
      // A note with pictures is held open while they upload, then sent, so the agent is told about them.
      for (const d of filled.filter((x) => x.pictures.length > 0)) {
        const [held] = (await add([noteText(d)], true)).feedback;
        if (!held) throw new Error("The note wasn't saved");
        done.add(d);
        for (const p of d.pictures) await api.addAnswerMedia(held.id, p.file, mediaTypeOf(p.file));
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
      {header}
      <Stack gap="xs">
        {sent.map((f) => (
          <div key={f.id}>
            <Group gap="xs" wrap="nowrap" align="flex-start">
              <Badge size="xs" variant="light" color={blockedFeedback(f, blockedNow) ? 'orange' : noteColor(f)} tt="none" mt={3} style={{ flexShrink: 0 }}>
                {blockedFeedback(f, blockedNow) ? BLOCKED_LABEL : waiting(f) ? 'Waiting' : feedbackStatusLabel(f)}
              </Badge>
              <Box style={{ flex: 1, minWidth: 0 }}>
                <Anchor component={Link} to={`/feedback?id=${encodeURIComponent(f.id)}`} size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {f.response?.note ?? f.draft?.note ?? f.title}
                </Anchor>
              </Box>
              <Box mt={3}>
                <FeedbackReleaseTag release={fixedIn?.[f.id]} />
              </Box>
              {confirming !== f.id && (
                <Tooltip label={words.deleteTip}>
                  <ActionIcon variant="subtle" color="gray" size="sm" onClick={() => setConfirming(f.id)} disabled={deleting !== null} aria-label="Delete this note">
                    <IconTrash size={14} />
                  </ActionIcon>
                </Tooltip>
              )}
            </Group>
            {confirming === f.id && (
              <Group gap="xs" mt={4} wrap="wrap">
                <Text size="xs" c="dimmed">
                  {f.status === 'open' ? 'Delete this note? It was never sent.' : words.deleteAsk}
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
                placeholder={words.placeholder}
                autosize
                minRows={2}
                maxLength={4000}
                size="sm"
                autoFocus={i === drafts.length - 1}
                aria-label={`${words.name} ${i + 1}`}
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
            {words.addLabel}
          </Button>
          {drafts.length > 0 && (
            <Button size="xs" onClick={save} loading={busy} disabled={filled.length === 0}>
              Save
            </Button>
          )}
        </Group>
        {drafts.length > 0 && (
          <Text size="xs" c="dimmed">
            {words.savingDoes}
          </Text>
        )}
      </Stack>
    </div>
  );
}

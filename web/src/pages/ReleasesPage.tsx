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
// Deploy to Steam, in each release's card, for that release (SteamDeploy.tsx), for the games set up in
// Steam settings (SteamSettings.tsx) or in the chat. Epic is above the list (EpicPanel.tsx):
// the person releases from Epic's own portal.
// A release whose file is still going to Google Drive shows how far it is, with Cancel and, later,
// Upload now (ReleaseUpload.tsx).
// Change notes link the tasks they name ("1020: UFOs only in Las Vegas", "T-12") that are on the
// project's board, with the task's status and title on hover.

import { TASK_STATUS_LABEL, feedbackReleases, RELEASE_TYPES, RELEASE_TYPE_LABEL, releasedAtOf, releaseNameOf, releaseTypeOf, releaseUploadActive, releaseUploadQuiet, steamByRelease, steamRunActive, type EpicResponse, type Feedback, type FeedbackMedia, type FeedbackRelease, type IncomingReleasesResponse, type LoopView, type Release, type ReleaseNotesListResponse, type ReleasesResponse, type ReleaseTask, type SteamResponse, type TaskSummary } from '@agent-manager-delux/shared';
import { ActionIcon, Anchor, Badge, Box, Button, Group, Paper, Select, Stack, Switch, Text, Title, Tooltip, Typography, UnstyledButton } from '@mantine/core';
import { IconBrandSteam, IconFileText, IconChevronDown, IconChevronRight, IconExternalLink, IconFoldDown, IconFoldUp, IconLink, IconPhoto, IconSettings, IconX } from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Markdown, { type Components, type Options } from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';
import { MediaStrip } from '../components/FeedbackCard';
import { taskLinkKey } from '../components/FeedbackProgress';
import { EpicPanel } from '../components/EpicPanel';
import { FilterBar } from '../components/FilterBar';
import { IncomingReleases } from '../components/IncomingReleases';
import { notesByStatus, OwnerNotes } from '../components/OwnerNotes';
import { PageHeader } from '../components/PageHeader';
import { ReleaseInstructions } from '../components/ReleaseInstructions';
import { ReleaseUpload, ReleaseUploadBadge } from '../components/ReleaseUpload';
import { ReleaseSettings } from '../components/ReleaseSettings';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { SteamDeploy, SteamTag, type SteamDeployProps } from '../components/SteamDeploy';
import { SteamSettings } from '../components/SteamSettings';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { useBlocked } from '../hooks/useBlocked';
import { api, releaseScreenshotUrl } from '../lib/api';
import { agentPath } from '../lib/labels';
import { notifyError, notifySuccess } from '../lib/notify';
import { remarkTaskLinks, type TaskLinkOf } from '../lib/taskLinks';
import { taskPath } from '../lib/tasks';
import { usePolling } from '../lib/usePolling';
import { useUrlState } from '../lib/urlState';
import { spelledAs, usePageProjects } from '../lib/siteProject';

const POLL_MS = 30_000;
/** While a release's file, or a build for Steam, is uploading. */
const UPLOADING_POLL_MS = 5000;
const FOLD_CHARS = 900;
const FOLD_LINES = 14;

const loadReleases = (signal: AbortSignal) => api.releases(signal, { tasks: true });
const loadNotes = (signal: AbortSignal) => api.releaseNotes(signal);
const loadIncoming = (signal: AbortSignal) => api.incomingReleases(signal);
const loadEpic = (signal: AbortSignal) => api.epic(signal);
const loadSteam = (signal: AbortSignal) => api.steam(signal);

const projectOf = (r: Release) => r.project ?? r.agentName;

/** Whether its link leads somewhere yet: not while the link is its file, still on its way. */
const hasLink = (r: Release) => !r.upload?.isRelease || r.upload.state === 'done';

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
  /** Its part of the game's Steam setup, when it has one. */
  steam: Omit<SteamDeployProps, 'version' | 'onChanged'> | undefined;
  onSteamChanged: () => void;
  /** The manager's clock as the releases were loaded. */
  now: Date;
  onChanged: () => void;
}

/** A folded release: one row with its project, version, name and date. */
function ReleaseRow({ release: r, latest, highlighted, onToggle, notes, steam, now }: ReleaseCardProps) {
  const blockedNow = useBlocked();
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
        {r.upload && <ReleaseUploadBadge upload={r.upload} now={now} />}
        {steam && (
          <Box visibleFrom="xs" mt={3} lh={1}>
            <SteamTag {...steam} />
          </Box>
        )}
        {shots > 0 && (
          <Tooltip label={`${shots} screenshot${shots === 1 ? '' : 's'}`}>
            <Group gap={2} wrap="nowrap" c="dimmed" visibleFrom="xs">
              <IconPhoto size={14} aria-hidden />
              <Text size="xs">{shots}</Text>
            </Group>
          </Tooltip>
        )}
        {notes.length > 0 && (
          <Tooltip label={notesByStatus(notes, blockedNow)} multiline maw={320}>
            <Badge size="xs" variant="light" tt="none" visibleFrom="xs" style={{ flexShrink: 0 }}>
              {notes.length} note{notes.length === 1 ? '' : 's'}
            </Badge>
          </Tooltip>
        )}
        <Text size="xs" c="dimmed" visibleFrom="sm" style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
          {releaseDate(releasedAtOf(r))}
        </Text>
        {hasLink(r) && (
          <Tooltip label="Open release">
            <ActionIcon component="a" href={r.url} target="_blank" rel="noopener noreferrer" variant="subtle" size="md" aria-label="Open release">
              <IconExternalLink size={16} />
            </ActionIcon>
          </Tooltip>
        )}
      </Group>
    </Paper>
  );
}

function ReleaseCard(props: ReleaseCardProps) {
  const { release: r, latest, highlighted, collapsed, onToggle, notes, tasks, namedTasks, fixedIn, onNotesSaved, steam, onSteamChanged, now, onChanged } = props;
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
          <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }} display={hasLink(r) ? undefined : 'none'}>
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

        {r.upload && <ReleaseUpload release={r} upload={r.upload} now={now} onChanged={onChanged} />}

        {steam && <SteamDeploy {...steam} version={r.version} onChanged={onSteamChanged} />}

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

        <OwnerNotes
          add={(list, draft) => api.addReleaseNotes(r.id, list, draft)}
          words={{
            name: 'Playtest note',
            addLabel: 'Add a note',
            placeholder: 'What you noticed: a bug, a feel, an idea. Paste a screenshot to attach it. Ctrl+Enter saves.',
            savingDoes: `Saving sends each note, with its pictures, to ${r.agentName} as feedback. They show on the Feedback tab under In progress.`,
            deleteTip: 'Delete this note: posted on the wrong release?',
            deleteAsk: "Delete this note? If the agent has it, it's told the note was posted here by mistake.",
          }}
          header={<NotesGoTo release={r} onChanged={onNotesSaved} />}
          sent={notes}
          tasks={tasks}
          fixedIn={fixedIn}
          onSaved={onNotesSaved}
        />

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
  const [uploading, setUploading] = useState(false);
  const { data, error, updatedAt, refresh } = usePolling<ReleasesResponse>('releases', loadReleases, { intervalMs: uploading ? UPLOADING_POLL_MS : POLL_MS });
  useEffect(() => setUploading((data?.releases ?? []).some((r) => r.upload && releaseUploadActive(r.upload) && !releaseUploadQuiet(r.upload, new Date(data!.now)))), [data]);
  const notesPoll = usePolling<ReleaseNotesListResponse>('release-notes', loadNotes, { intervalMs: POLL_MS });
  const incomingPoll = usePolling<IncomingReleasesResponse>('releases-incoming', loadIncoming, { intervalMs: POLL_MS });
  const epicPoll = usePolling<EpicResponse>('releases-epic', loadEpic, { intervalMs: POLL_MS });
  const [steamRunning, setSteamRunning] = useState(false);
  const steamPoll = usePolling<SteamResponse>('releases-steam', loadSteam, { intervalMs: steamRunning ? UPLOADING_POLL_MS : POLL_MS });
  useEffect(() => setSteamRunning((steamPoll.data?.games ?? []).some((g) => g.upload?.runs.some(steamRunActive))), [steamPoll.data]);
  const { params, update } = useUrlState();
  const focusId = params.get('id');
  const latestOnly = params.get('show') === 'latest';
  // How releases start: latest open and older folded, or all of one after Collapse all or Expand
  // all; and the ones folded or opened one at a time since.
  const [fold, setFold] = useState<'older' | 'all' | 'none'>('older');
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [steamOpen, setSteamOpen] = useState(false);
  const refreshSteam = steamPoll.refresh;
  const steamChanged = useCallback(() => {
    refreshSteam();
    refresh();
  }, [refreshSteam, refresh]);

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
  // Each release's own part of its game's Steam setup; none for websites, guides and games not on Steam.
  const steamOf = useMemo(() => {
    const by = new Map<string, Omit<SteamDeployProps, 'version' | 'onChanged'>>();
    for (const view of steamPoll.data?.games ?? [])
      for (const [id, of] of steamByRelease(view, everything)) by.set(id, { view, of, keySet: steamPoll.data!.keySet });
    return by;
  }, [steamPoll.data, everything]);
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
  const game = spelledAs(params.get('game'), games);
  usePageProjects({ projects: games });
  const type = pickIn(
    'type',
    types.map((t) => t.value),
  );
  const agentName = pickIn('agent', agentNames);
  const machine = pickIn('pc', machines);
  const activeCount = [type, agentName, machine].filter(Boolean).length;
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
        <Button variant="default" size="xs" leftSection={<IconFileText size={14} />} onClick={() => setInstructionsOpen(true)}>
          Release instructions
        </Button>
        <Button variant="default" size="xs" leftSection={<IconBrandSteam size={14} />} onClick={() => setSteamOpen(true)}>
          Steam settings
        </Button>
        <Button variant="default" size="xs" leftSection={<IconSettings size={14} />} onClick={() => setSettingsOpen(true)}>
          Release settings
        </Button>
      </PageHeader>
      <ReleaseInstructions
        opened={instructionsOpen}
        onClose={() => setInstructionsOpen(false)}
        games={games}
        initialGame={game}
        uploads={(steamPoll.data?.games ?? []).flatMap((g) => (g.config.upload ? [{ game: g.config.game, name: g.config.upload.name }] : []))}
      />
      <ReleaseSettings opened={settingsOpen} onClose={() => setSettingsOpen(false)} games={games} initialGame={game} onRequested={incomingPoll.refresh} />
      <SteamSettings opened={steamOpen} onClose={() => setSteamOpen(false)} games={games} initialGame={game} data={steamPoll.data} onSaved={steamPoll.refresh} />
      <EpicPanel
        data={epicPoll.data}
        game={game}
        onChanged={() => {
          epicPoll.refresh();
          refresh();
        }}
      />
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
            <Select label="Type" placeholder="All types" data={types} value={type} onChange={(v) => update({ type: v })} clearable size="xs" w={130} />
            <Select label="Agent" placeholder="All agents" data={agentNames} value={agentName} onChange={(v) => update({ agent: v })} clearable searchable size="xs" w={180} />
            <Select label="PC" placeholder="All PCs" data={machines} value={machine} onChange={(v) => update({ pc: v })} clearable searchable size="xs" w={150} />
            {activeCount > 0 && (
              <Button variant="subtle" size="xs" leftSection={<IconX size={14} />} onClick={() => update({ type: null, agent: null, pc: null })}>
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
            <EmptyState title={game && !activeCount ? `No releases of ${game} yet` : 'Nothing matches these filters'}>
              {game && !activeCount ? 'Pick another project at the top of the page to see its releases.' : 'Clear a filter to see more.'}
            </EmptyState>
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
                  steam={steamOf.get(r.id)}
                  onSteamChanged={steamChanged}
                  now={new Date(data!.now)}
                  onChanged={refresh}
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

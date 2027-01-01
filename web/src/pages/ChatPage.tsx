// The Chat tab: ask a project's agent anything ("where's the UI story at?"). A question goes to a PC
// with a session of the project, where a fresh read-only session answers from the manager's state of
// the project and its files; or, when the person picks it or no PC can, to the cloud, where Claude answers
// on the API key set here from the manager's state alone. The tasks, loops, sessions and feedback requests an answer names show
// as small tags that open them.

import {
  CHAT_ALL_CHANGES,
  CHAT_CAPABILITIES,
  CHAT_CAPABILITY_INFO,
  CHAT_LIMITS,
  CHAT_STOPPED,
  CHAT_TASK_FIELDS,
  CHAT_WHERE,
  chatWaiting,
  chatUnreadCount,
  chatChangesIn,
  chatChangeTask,
  type ChatPending,
  type ChatStep,
  TASK_PRIORITY_LABEL,
  TASK_STATUS_LABEL,
  type ChatCapability,
  type ChatChange,
  type ChatConnectorChange,
  type ChatStoreChange,
  type SteamUpload,
  chatCapabilityOn,
  skillFile,
  type ChatLoopChange,
  type ChatSavingChange,
  type ChatChangeResponse,
  type ChatTaskChange,
  type ChatTaskFields,
  type TaskPoints,
  type TaskPriority,
  type TaskStatus,
  type ChatCloud,
  type ChatLongText,
  type ChatMessage,
  type ChatSettings,
  type ChatThread,
  type ChatWhere,
  type FeedbackMedia,
} from '@agent-manager-delux/shared';
import {
  ActionIcon,
  Alert,
  Accordion,
  Anchor,
  Badge,
  Box,
  Button,
  Code,
  Drawer,
  FileButton,
  Group,
  Indicator,
  Modal,
  Paper,
  PasswordInput,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Textarea,
  Tooltip,
  Title,
  Typography,
  UnstyledButton,
  Loader,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { EffortBadge, EffortChange } from '../components/EffortBadge';
import {
  IconCheck,
  IconBulb,
  IconCloud,
  IconPlug,
  IconLayoutKanban,
  IconMessages,
  IconPencil,
  IconPhoto,
  IconPlayerStopFilled,
  IconPlus,
  IconRocket,
  IconSend,
  IconSettings,
  IconPlayerPlay,
  IconSparkles,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';
import { LoopTag } from '../components/LoopTag';
import { MediaStrip } from '../components/FeedbackCard';
import { PageHeader } from '../components/PageHeader';
import { CodeBlock } from '../components/CodeBlock';
import { Answer, AnswerSoFar, ThreadScroll, plainChatText } from '../components/ChatParts';
import { CopyIcon } from '../components/Copy';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { api, chatMediaUrl } from '../lib/api';
import { diffLines, foldDiff } from '../lib/diff';
import { mediaTypeOf } from '../lib/media';
import { notifyError, notifySuccess } from '../lib/notify';
import { TASK_COLOR, taskPath } from '../lib/tasks';
import { usePolling } from '../lib/usePolling';
import { useUrlState } from '../lib/urlState';
import { useDraft } from '../lib/useDraft';
import { NO_PROJECT, usePageProjects, useSiteProject } from '../lib/siteProject';

const LAST_PROJECT = 'am:chatProject';
const LAST_WHERE = 'am:chatWhere';
const SEND_NOW = 'am:chatSendNow';

const WHERE_LABELS: Record<ChatWhere, string> = { auto: 'PC, else cloud', pc: 'PC only', cloud: 'Cloud' };
const WHERE_HELP: Record<ChatWhere, string> = {
  auto: 'A read-only session on a PC with a session of the project answers from its files, usually within a minute or two; when no PC is on, Claude answers in the cloud.',
  pc: 'A read-only session on a PC with a session of the project answers from its files, usually within a minute or two.',
  cloud: 'Claude answers in the cloud within seconds, from the manager’s tasks, loops and sessions, without the project’s files.',
};
/** Says so when a message is past what the manager takes; it stays in the box, never cut. */
function tooLong(text: string): boolean {
  if (text.length <= CHAT_LIMITS.questionLength) return false;
  notifyError(
    new Error(`It’s ${text.length.toLocaleString()} characters; a message can be ${CHAT_LIMITS.questionLength.toLocaleString()}. Send it in parts.`),
    'Too long for one message',
  );
  return true;
}

/** Too narrow for the chats beside the open one: they go in a drawer, and the chat fills the screen (.am-chat-page). */
const NARROW = '(max-width: 61.99em)';

const ago = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // No storage: the pick lasts for this page.
  }
}

function rememberedWhere(): ChatWhere {
  const v = remembered(LAST_WHERE);
  return CHAT_WHERE.includes(v as ChatWhere) ? (v as ChatWhere) : 'auto';
}

/** The chat's settings: the capabilities turned on, and the API key cloud answers run on (never shown again, only its last characters). */
function SettingsModal({
  opened,
  onClose,
  cloud,
  settings,
  onSaved,
}: {
  opened: boolean;
  onClose: () => void;
  cloud: ChatCloud | undefined;
  settings: ChatSettings | undefined;
  onSaved: () => void;
}) {
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  // The switches flip at once; the save goes on behind them, and a failed one flips back.
  const [mine, setMine] = useState<Partial<Record<ChatCapability, boolean>>>({});
  const save = async (value: string) => {
    setSaving(true);
    try {
      await api.setChatKey(value);
      setKey('');
      onSaved();
      notifySuccess(value ? 'Cloud key saved' : 'Cloud key removed');
    } catch (e) {
      notifyError(e, 'Couldn’t save the key');
    } finally {
      setSaving(false);
    }
  };
  const toggle = async (c: ChatCapability, on: boolean) => {
    setMine((m) => ({ ...m, [c]: on }));
    try {
      await api.setChatSettings({ [c]: on });
      onSaved();
    } catch (e) {
      setMine((m) => ({ ...m, [c]: !on }));
      notifyError(e, 'Couldn’t change the setting');
    }
  };
  return (
    <Modal opened={opened} onClose={onClose} title="Chat settings">
      <Stack gap="sm">
        <Title order={5}>Capabilities</Title>
        <Text size="sm" c="dimmed">
          What the chat may do beyond answering, for every project.
        </Text>
        {CHAT_CAPABILITIES.map((c) => (
          <Switch
            key={c}
            label={CHAT_CAPABILITY_INFO[c].title}
            description={CHAT_CAPABILITY_INFO[c].detail}
            checked={mine[c] ?? (settings ? chatCapabilityOn(settings, c) : false)}
            disabled={!settings}
            styles={{ track: { cursor: 'pointer' }, label: { cursor: 'pointer' } }}
            onChange={(e) => void toggle(c, e.currentTarget.checked)}
          />
        ))}
        <Title order={5} mt="sm">
          Cloud key
        </Title>
        <Text size="sm">
          Cloud answers run on an Anthropic API key from the Claude Console, billed on the API. The key stays on the server and is never shown again.
        </Text>
        {cloud?.ready && (
          <Text size="sm" c="dimmed">
            {cloud.from === 'site' ? 'Now: the site’s ANTHROPIC_API_KEY' : 'Now: a key set here'}, ending in …{cloud.hint}. A key set here goes first.
          </Text>
        )}
        <PasswordInput label="API key" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.currentTarget.value)} autoComplete="off" />
        <Group justify="flex-end" gap="xs">
          {cloud?.from === 'tab' && (
            <Button variant="subtle" color="red" onClick={() => void save('')} loading={saving}>
              Remove the key
            </Button>
          )}
          <Button onClick={() => void save(key.trim())} disabled={!key.trim()} loading={saving}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

const FIELD_LABEL: Record<keyof ChatTaskFields, string> = {
  title: 'Title',
  body: 'Description',
  bodyAppend: 'Added to the description',
  status: 'Status',
  priority: 'Priority',
  group: 'Group',
  loop: 'Loop',
  points: 'Effort',
  type: 'Kind of work',
  note: 'Note',
};

function fieldText(name: keyof ChatTaskFields, v: unknown): ReactNode {
  if (v === null || v === undefined || v === '') return '—';
  if (name === 'status') return TASK_STATUS_LABEL[v as TaskStatus];
  if (name === 'priority') return TASK_PRIORITY_LABEL[v as TaskPriority];
  if (name === 'points') return <EffortBadge points={v as TaskPoints} />;
  return String(v);
}

/** A task change's effort: a new task's, the task's own, or the old one turning into the new one. */
function ChangeEffort({ change }: { change: ChatTaskChange }) {
  const to = change.fields.points;
  if (!change.key) return <EffortBadge points={to ?? null} label />;
  if (to === undefined) return change.points ? <EffortBadge points={change.points} label /> : null;
  return <EffortChange from={change.before?.points ?? null} to={to} />;
}

/** What a task change does: a new task's fields, or each field's old and new value. */
function TaskChangeBody({ change, project }: { change: ChatTaskChange; project: string }) {
  const names = CHAT_TASK_FIELDS.filter((n) => change.fields[n] !== undefined && n !== 'body' && n !== 'bodyAppend' && n !== 'title');
  return (
    <Stack gap={6}>
      {change.key && change.fields.title !== undefined && (
        <Text size="sm">
          <Text span c="dimmed">
            Title:{' '}
          </Text>
          <Text span td="line-through" c="dimmed">
            {change.before?.title}
          </Text>{' '}
          → {change.fields.title}
        </Text>
      )}
      {names.map((n) => (
        <Text key={n} size="sm">
          <Text span c="dimmed">
            {FIELD_LABEL[n]}:{' '}
          </Text>
          {change.key && (
            <>
              <Text span td={n === 'points' ? undefined : 'line-through'} c="dimmed">
                {fieldText(n, change.before?.[n])}
              </Text>{' '}
              →{' '}
            </>
          )}
          {fieldText(n, change.fields[n])}
        </Text>
      ))}
      {(change.fields.body || change.fields.bodyAppend) && (
        <Box>
          <Text size="xs" c="dimmed">
            {FIELD_LABEL[change.fields.body ? 'body' : 'bodyAppend']}
          </Text>
          <Typography className="am-markdown" fz="sm">
            <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{ pre: CodeBlock }}>
              {change.fields.body ?? change.fields.bodyAppend ?? ''}
            </Markdown>
          </Typography>
        </Box>
      )}
      {change.created && (
        <Text size="sm">
          Added as{' '}
          <Anchor component={Link} to={taskPath(project, change.created)}>
            {change.created}
          </Anchor>
        </Text>
      )}
    </Stack>
  );
}

/** New instructions for a loop, line by line. */
function LoopChangeBody({ change }: { change: ChatLoopChange }) {
  const lines = useMemo(() => foldDiff(diffLines(change.before, change.text)), [change.before, change.text]);
  return (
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
  );
}

function loopDiffCounts(change: ChatLoopChange): string {
  const lines = diffLines(change.before, change.text);
  const added = lines.filter((l) => l.type === 'add').length;
  const removed = lines.filter((l) => l.type === 'del').length;
  return `${added} line${added === 1 ? '' : 's'} added, ${removed} taken out`;
}

/** Apply all or Dismiss all, for an answer with more than one change still proposed. */
function AllChanges({ message, thread, project, onChanged }: { message: ChatMessage; thread: ChatThread; project: string; onChanged: () => void }) {
  const [busy, setBusy] = useState<'apply' | 'dismiss' | null>(null);
  const allNewTasks = (message.changes ?? []).every((c) => c.status !== 'proposed' || c.kind === 'saving' || (c.kind === 'task' && !c.key));
  const proposed = (message.changes ?? []).filter((c) => c.status === 'proposed' && c.kind !== 'saving').length;
  if (proposed < 2) return null;
  const act = async (action: 'apply' | 'dismiss') => {
    setBusy(action);
    try {
      const res = await api.actOnChatChange({ project, thread: thread.id, message: message.id, change: CHAT_ALL_CHANGES, action });
      const done = res.done?.length ?? 0;
      const failed = res.failed ?? [];
      if (action === 'apply') {
        const made = (res.done ?? []).filter((c) => c.kind === 'task' && c.created).length;
        if (done) notifySuccess(`Applied ${done} change${done === 1 ? '' : 's'}${made ? `, ${made} new task${made === 1 ? '' : 's'}` : ''}`);
      } else if (done) notifySuccess(`Dismissed ${done} change${done === 1 ? '' : 's'}`);
      if (failed.length) notifyError(new Error(failed.map((f) => `${f.title}: ${f.reason}`).join('\n')), `${failed.length} couldn’t be applied`);
      onChanged();
    } catch (e) {
      notifyError(e, action === 'apply' ? 'Couldn’t apply the changes' : 'Couldn’t dismiss the changes');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Group gap="xs" mt="xs" justify="flex-end">
      <Button size="compact-sm" variant="subtle" color="gray" onClick={() => void act('dismiss')} loading={busy === 'dismiss'} disabled={busy !== null}>
        Dismiss all
      </Button>
      <Button size="compact-sm" onClick={() => void act('apply')} loading={busy === 'apply'} disabled={busy !== null}>
        {allNewTasks ? 'Approve' : 'Apply'} all {proposed}
      </Button>
    </Group>
  );
}

/** The upload in a proposed Steam profile: every step as it would run. */
const uploadRows = (u: SteamUpload): [string, string][] => [
  ['Upload', u.name],
  ['Depot', String(u.depotId)],
  ['PC', u.machine],
  ['Package', u.package],
  ['Build', u.build || 'The newest finished one on that PC'],
  ['Steam has a build already', u.hasBuild ? 'Yes' : 'No'],
  ...u.steps.map((s, i): [string, string] => [
    `Step ${i + 1}`,
    [
      `${s.title}: ${[s.script, ...s.args].join(' ')}`,
      s.firstArgs.length ? `with ${s.firstArgs.join(' ')} while Steam has no build` : '',
      s.says.length ? `must say ${s.says.map((t) => `"${t}"`).join(' and ')}` : '',
      s.never.length ? `no line with ${s.never.join(' or ')}` : '',
      s.kind === 'check' ? '' : 'you sign in to Steam in its window',
      s.kind === 'upload' ? 'only you can start it' : '',
    ]
      .filter(Boolean)
      .join('; '),
  ]),
];

/** A proposed release profile for a store: what would be saved. */
function StoreChangeBody({ change }: { change: ChatStoreChange }) {
  const p = change.profile;
  const rows =
    p.store === 'steam'
      ? [
          ['App ID', String(p.appId)],
          ['Staging branch', p.stagingBranch],
          ['Approving SteamID', p.steamId || 'None: only promotions need one'],
          ...(p.upload ? uploadRows(p.upload) : []),
        ]
      : [
          ['Dev Portal page', p.portalUrl],
          ['Store page', p.storeUrl ?? 'None yet'],
        ];
  return (
    <Stack gap={4}>
      {rows.map(([label, value]) => (
        <Text key={label} size="sm" style={{ overflowWrap: 'anywhere' }}>
          <Text span c="dimmed" size="sm">
            {label}:
          </Text>{' '}
          {value}
        </Text>
      ))}
      <Text size="xs" c="dimmed">
        Saving this releases nothing. It shows on the{' '}
        <Anchor component={Link} to="/releases" size="xs">
          Releases tab
        </Anchor>
        {p.store === 'steam' ? (p.upload ? ', where you start the upload.' : ', where you turn promotions on.') : '.'}
      </Text>
    </Stack>
  );
}

/** A proposed skill, plugin or MCP server: what it is and where it goes. */
function ConnectorChangeBody({ change }: { change: ChatConnectorChange }) {
  const s = change.spec;
  const where = change.project
    ? s.kind === 'skill'
      ? `Goes into ${change.project}'s repo: a task asks an agent there to write and commit it.`
      : `Goes to the PCs that have ${change.project}, for its sessions only.`
    : 'Goes to every PC, for all their sessions.';
  return (
    <Stack gap={6}>
      <Text size="xs" c="dimmed">
        {where} PCs add it only with messages on. It shows on the{' '}
        <Anchor component={Link} to="/connectors?view=all" size="xs">
          Connectors tab
        </Anchor>
        .
      </Text>
      {s.kind === 'skill' ? (
        <Code block style={{ whiteSpace: 'pre-wrap', maxHeight: 360, overflow: 'auto' }}>
          {skillFile(s)}
        </Code>
      ) : (
        <Code block style={{ whiteSpace: 'pre-wrap' }}>
          {s.kind === 'plugin'
            ? `claude plugin install ${s.name}${s.source ? ` --marketplace ${s.source}` : ''}`
            : s.transport === 'stdio'
              ? `${s.command} ${(s.args ?? []).join(' ')}`
              : `${s.transport} ${s.url}`}
        </Code>
      )}
    </Stack>
  );
}

type TaskStatuses = Readonly<Record<string, TaskStatus>>;
/** The running loop each card's task is assigned to, by key. */
type TaskLoops = Readonly<Record<string, string>>;

/** Where the card's task is now: New, In progress, Done. */
function TaskStatusBadge({ status }: { status: TaskStatus | undefined }) {
  if (!status) return null;
  return (
    <Badge size="sm" variant="dot" color={TASK_COLOR[status]} tt="none" style={{ flexShrink: 0 }}>
      {TASK_STATUS_LABEL[status]}
    </Badge>
  );
}

/** Whether "Start task" can start it: open, and nobody on it. */
const canStartTask = (status: TaskStatus | undefined) => status === 'new' || status === 'hold' || status === 'blocked';

/** Says how "Start task" went. */
function notifyStart(res: ChatChangeResponse) {
  const c = res.change;
  const key = (c && chatChangeTask(c)) ?? 'The task';
  if (res.notStarted) notifyError(new Error(res.notStarted), `${key} wasn’t started`);
  else notifySuccess(`${c?.started ?? 'A PC'} opens a new session for ${key} within a minute or so`);
}

function StartTask({ onClick }: { onClick: () => void }) {
  return (
    <Tooltip multiline maw={320} label="Opens a new session on one of your PCs that works on it only. No loop is involved.">
      <Button size="xs" leftSection={<IconPlayerPlay size={14} />} onClick={onClick}>
        Start task
      </Button>
    </Tooltip>
  );
}

/** In place of a card's buttons while what was pressed is on its way. */
function Going({ what }: { what: string }) {
  return (
    <Group gap={6} role="status">
      <Loader size={14} />
      <Text size="xs" c="dimmed">
        {what}
      </Text>
    </Group>
  );
}

/** In place of "Start task": the running loop the task is assigned to. */
function LoopHasIt({ loop }: { loop: string }) {
  return (
    <Text size="xs" c="dimmed">
      Assigned to {loop}, which is running
    </Text>
  );
}

/** Approves a new task, or a cheaper way to do one. Once approved, "Start task" takes its place. */
function Approve({ tip, disabled, onClick, effort }: { tip: string; disabled?: boolean; onClick: () => void; effort?: ReactNode }) {
  return (
    <Tooltip multiline maw={320} label={tip}>
      <Button size="xs" color="teal" leftSection={<IconCheck size={14} />} rightSection={effort} disabled={disabled} onClick={onClick}>
        Approve
      </Button>
    </Tooltip>
  );
}

/** A cheaper way to do a task: the idea, and one button that takes the task's effort down and puts the plan in it. */
function SavingCard({
  change,
  message,
  thread,
  project,
  taskStatus,
  taskLoop,
  onChanged,
}: {
  change: ChatSavingChange;
  message: ChatMessage;
  thread: ChatThread;
  project: string;
  taskStatus: TaskStatuses;
  taskLoop: TaskLoops;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<'apply' | 'start' | null>(null);
  const status = change.key ? taskStatus[change.key] : undefined;
  const loop = change.key ? taskLoop[change.key] : undefined;
  // Busy until the card shows what the press did, so the button never comes back for a moment.
  useEffect(() => setBusy(null), [change.status, status]);
  const pick = async (action: 'apply' | 'start') => {
    setBusy(action);
    try {
      const res = await api.actOnChatChange({ project, thread: thread.id, message: message.id, change: change.id, action });
      if (action === 'start') notifyStart(res);
      else notifySuccess(`${change.key} is now an effort ${change.to}, done the cheaper way`);
      if (res.notStarted) setBusy(null);
      onChanged();
    } catch (e) {
      notifyError(e, action === 'start' ? 'Couldn’t start the task' : 'Couldn’t switch to this plan');
      setBusy(null);
    }
  };
  const picked = change.status === 'applied';
  return (
    <Paper withBorder radius="md" mt="xs" px="md" py="sm" bg="var(--mantine-color-body)" className="am-chat-saving" data-status={change.status}>
      <Group gap={6} className="am-chat-change-head">
        <IconBulb size={14} aria-hidden />
        <Text size="sm" fw={500} className="am-chat-change-title">
          {change.title}
        </Text>
        {picked && (
          <Badge size="sm" variant="light" color="green" style={{ flexShrink: 0 }}>
            Plan approved
          </Badge>
        )}
        {change.key && (
          <Badge
            component={Link}
            to={taskPath(project, change.key)}
            size="sm"
            variant="light"
            color="blue"
            tt="none"
            leftSection={<IconLayoutKanban size={11} aria-hidden />}
            style={{ cursor: 'pointer', flexShrink: 0 }}
          >
            {change.key}
          </Badge>
        )}
        <TaskStatusBadge status={status} />
        {change.status !== 'proposed' && <EffortChange from={change.from} to={change.to} />}
      </Group>
      <Text size="sm" mt={4} style={{ whiteSpace: 'pre-wrap' }}>
        {change.idea}
      </Text>
      {change.status === 'proposed' && (
        <Group justify="flex-end" mt="xs" gap="xs">
          {!change.key && (
            <Text size="xs" c="dimmed">
              Approve the task first
            </Text>
          )}
          {busy ? (
            <Going what="Approving…" />
          ) : (
            <Approve tip="Switches the task to this plan. Nothing starts yet." disabled={!change.key} onClick={() => void pick('apply')} effort={<EffortChange from={change.from} to={change.to} />} />
          )}
        </Group>
      )}
      {picked && canStartTask(status) && (
        <Group justify="flex-end" mt="xs">
          {loop ? <LoopHasIt loop={loop} /> : busy ? <Going what="Starting…" /> : <StartTask onClick={() => void pick('start')} />}
        </Group>
      )}
    </Paper>
  );
}

/** A change an answer proposed: what it changes, and Apply or Dismiss while it's proposed. */
function ChangeCard({
  change,
  message,
  thread,
  project,
  taskStatus,
  taskLoop,
  onChanged,
}: {
  change: Exclude<ChatChange, ChatSavingChange>;
  message: ChatMessage;
  thread: ChatThread;
  project: string;
  taskStatus: TaskStatuses;
  taskLoop: TaskLoops;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<'apply' | 'dismiss' | 'start' | null>(null);
  const counts = useMemo(() => (change.kind === 'loop-instructions' ? loopDiffCounts(change) : null), [change]);
  const newTask = change.kind === 'task' && !change.key;
  const act = async (action: 'apply' | 'dismiss' | 'start') => {
    setBusy(action);
    try {
      const res = await api.actOnChatChange({ project, thread: thread.id, message: message.id, change: change.id, action });
      if (action === 'start') notifyStart(res);
      else if (action === 'apply') {
        const c = res.change as typeof change;
        notifySuccess(
          c.kind === 'store'
            ? `Saved the ${c.title}: it’s on the Releases tab`
            : c.kind === 'connector'
              ? c.created
                ? `Added ${c.created}: an agent writes the skill into the repo`
                : `Adding ${c.title}: the PCs add it at their next heartbeat (Connectors tab)`
              : c.kind === 'loop-instructions'
                ? `${c.loopName}'s instructions changed: its agent gets them at its next run`
                : c.created
                  ? `Added ${c.created} to the Tasks tab`
                  : `${c.key} changed`,
        );
      }
      if (res.notStarted) setBusy(null);
      onChanged();
    } catch (e) {
      setBusy(null);
      notifyError(e, action === 'start' ? 'Couldn’t start the task' : action === 'apply' ? (newTask ? 'Couldn’t approve the task' : 'Couldn’t apply the change') : 'Couldn’t dismiss the change');
    }
  };
  const cardTask = chatChangeTask(change);
  const status = cardTask ? taskStatus[cardTask] : undefined;
  const loop = cardTask ? taskLoop[cardTask] : undefined;
  // Busy until the card shows what the press did, so the button never comes back for a moment.
  useEffect(() => setBusy(null), [change.status, status]);
  // Approved, by the person or by itself (Auto-approve tasks), and still waiting to be worked on: it can be started from here.
  const startable = change.kind === 'task' && change.status === 'applied' && !!change.created && canStartTask(status);
  // An applied task change shows the task it made or changed, as a tag that opens it; a loop's shows when.
  const taskKey =
    change.status === 'applied'
      ? change.kind === 'task'
        ? (change.created ?? change.key ?? null)
        : change.kind === 'connector'
          ? (change.created ?? null)
          : null
      : null;
  const done =
    change.status === 'applied'
      ? taskKey
        ? change.kind === 'task' && change.created
          ? change.auto
            ? 'Approved automatically'
            : 'Approved'
          : change.auto
            ? 'Changed automatically'
            : 'Task changed'
        : `Applied ${ago(change.doneAt ?? message.at)}`
      : change.status === 'dismissed'
        ? 'Dismissed'
        : null;
  return (
    <Paper withBorder radius="md" mt="xs" bg="var(--mantine-color-body)">
      <Accordion variant="default" chevronPosition="left" defaultValue={change.status === 'proposed' ? 'diff' : null}>
        <Accordion.Item value="diff" style={{ borderBottom: 0 }}>
          <Accordion.Control>
            <Group gap={6} className="am-chat-change-head">
              {change.kind === 'loop-instructions' ? (
                <>
                  <Text size="sm" fw={500}>
                    New instructions for
                  </Text>
                  <LoopTag loop={{ id: change.loop, name: change.loopName, project }} label={change.loopName} tip={change.loopName} link={false} />
                  <Text size="xs" c="dimmed">
                    {counts}
                  </Text>
                </>
              ) : change.kind === 'store' ? (
                <>
                  <IconRocket size={14} aria-hidden />
                  <Text size="sm" fw={500}>
                    {change.title} for {project}
                  </Text>
                </>
              ) : change.kind === 'connector' ? (
                <>
                  <IconPlug size={14} aria-hidden />
                  <Text size="sm" fw={500} lineClamp={2} className="am-chat-change-title">
                    Add {change.title} {change.project ? `to ${change.project}` : 'for every session'}
                  </Text>
                </>
              ) : (
                <>
                  <IconLayoutKanban size={14} aria-hidden />
                  <Text size="sm" fw={500} lineClamp={2} className="am-chat-change-title">
                    {change.key ? `Change ${change.key}: ${change.title}` : `New task: ${change.title}`}
                  </Text>
                  <ChangeEffort change={change} />
                </>
              )}
              {done && (
                <Badge size="sm" variant="light" color={change.status === 'applied' ? 'green' : 'gray'} style={{ flexShrink: 0 }}>
                  {done}
                </Badge>
              )}
              {taskKey && (
                <Tooltip label={`Open ${taskKey} on the Tasks tab`}>
                  <Badge
                    component={Link}
                    to={taskPath(project, taskKey)}
                    onClick={(e) => e.stopPropagation()}
                    size="sm"
                    variant="light"
                    color="blue"
                    tt="none"
                    leftSection={<IconLayoutKanban size={11} aria-hidden />}
                    style={{ cursor: 'pointer', flexShrink: 0 }}
                  >
                    {taskKey}
                  </Badge>
                </Tooltip>
              )}
              <TaskStatusBadge status={status} />
            </Group>
          </Accordion.Control>
          <Accordion.Panel>
            <Stack gap="xs">
              {change.kind === 'loop-instructions' ? (
                <LoopChangeBody change={change} />
              ) : change.kind === 'store' ? (
                <StoreChangeBody change={change} />
              ) : change.kind === 'connector' ? (
                <ConnectorChangeBody change={change} />
              ) : (
                <TaskChangeBody change={change} project={project} />
              )}
              {change.status === 'proposed' && newTask && busy && (
                <Group justify="flex-end">
                  <Going what={busy === 'dismiss' ? 'Dismissing…' : 'Approving…'} />
                </Group>
              )}
              {change.status === 'proposed' && !(newTask && busy) && (
                <Group justify="flex-end" gap="xs">
                  <Button size="xs" variant="subtle" color="gray" loading={busy === 'dismiss'} disabled={!!busy} onClick={() => void act('dismiss')}>
                    Dismiss
                  </Button>
                  {newTask ? (
                    <Approve tip="Puts it on the Tasks tab. Nothing starts yet: this button turns into Start task." onClick={() => void act('apply')} />
                  ) : (
                    <Button size="xs" loading={busy === 'apply'} disabled={!!busy} onClick={() => void act('apply')}>
                      {change.kind === 'connector' ? 'Add it' : 'Apply'}
                    </Button>
                  )}
                </Group>
              )}
            </Stack>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
      {startable && (
        <Group justify="flex-end" px="md" pb="sm">
          {loop ? <LoopHasIt loop={loop} /> : busy ? <Going what="Starting…" /> : <StartTask onClick={() => void act('start')} />}
        </Group>
      )}
    </Paper>
  );
}

/** What the thread's question handlers do: the page passes them down. */
interface ThreadActions {
  /** Each card's task's status now, by key. */
  taskStatus: TaskStatuses;
  taskLoop: TaskLoops;
  onChanged: () => void;
  /** Rewrites a question; resolves true when it went. */
  onEdit: (message: ChatMessage, text: string) => Promise<boolean>;
  onUnqueue: (id: string) => void;
  /** Sends a queued message now: it joins the question waiting. */
  onSendQueued: (id: string) => void;
  /** Queued messages on their way out after Send now. */
  sendingQueued: ReadonlySet<string>;
}

/** Pictures sent with a question: thumbnails that open full size. */
function MessagePictures({ urls, names }: { urls: string[]; names: (string | null)[] }) {
  if (!urls.length) return null;
  return (
    <Group gap={6} mt={4} justify="flex-end" wrap="wrap">
      {urls.map((u, i) => (
        <a key={u} href={u} target="_blank" rel="noreferrer" className="am-chat-picture">
          <img src={u} alt={names[i] ?? 'Picture'} loading="lazy" />
        </a>
      ))}
    </Group>
  );
}

const pictureUrls = (project: string, media: FeedbackMedia[] | undefined) => (media ?? []).map((m) => chatMediaUrl(project, m.id));

/** The person's own text. Of a long one, the start, with a button that brings the rest. */
function OwnText({ text, long, project }: { text: string; long?: ChatLongText; project: string }) {
  const [whole, setWhole] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  if (!text) return null;
  const toggle = async () => {
    if (open || whole !== null || !long) return setOpen(!open);
    setLoading(true);
    try {
      setWhole(await api.chatText(project, long.id));
      setOpen(true);
    } catch (e) {
      notifyError(e, 'Couldn’t get the whole message');
    }
    setLoading(false);
  };
  return (
    <>
      <Text size="sm" style={{ whiteSpace: 'pre-wrap', ...(open ? { maxHeight: '60vh', overflowY: 'auto' } : {}) }}>
        {open && whole !== null ? whole : text}
      </Text>
      {long && (
        <Group gap={4} mt={4}>
          <Button size="compact-xs" variant="subtle" loading={loading} onClick={() => void toggle()}>
            {open ? 'Show less' : `Show all ${long.chars.toLocaleString()} characters`}
          </Button>
          {open && whole !== null && <CopyIcon value={whole} label="Copy the whole message" size="xs" />}
        </Group>
      )}
    </>
  );
}

/** A message on its way: shown at once, before the manager has it. */
interface Outgoing {
  id: string;
  /** The thread it goes to; null for a new one. */
  thread: string | null;
  text: string;
  previews: string[];
}

/** A picture in the input box: uploaded as soon as it's added. */
interface Attached {
  key: string;
  preview: string;
  name: string;
  /** Owned by this page (an object URL), so let go when done. */
  local: boolean;
  upload: Promise<FeedbackMedia | null>;
}

/** A question being rewritten: saving drops what came after it and asks again. */
function EditQuestion({
  message,
  project,
  isLast,
  onEdit,
  onDone,
}: {
  message: ChatMessage;
  project: string;
  isLast: boolean;
  onEdit: ThreadActions['onEdit'];
  onDone: () => void;
}) {
  // Null until a long message's whole text is here: saving only its start would lose the rest.
  const [loaded, setText] = useState<string | null>(message.long ? null : message.text);
  const text = loaded ?? '';
  const longId = message.long?.id;
  useEffect(() => {
    if (!longId) return;
    let gone = false;
    api
      .chatText(project, longId)
      .then((t) => !gone && setText(t))
      .catch((e) => {
        if (gone) return;
        notifyError(e, 'Couldn’t get the whole message');
        onDone();
      });
    return () => {
      gone = true;
    };
    // Once for the message: onDone is new on every render.
  }, [project, longId]);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const t = text.trim();
    if (!t || saving || tooLong(t)) return;
    setSaving(true);
    if (await onEdit(message, t)) onDone();
    setSaving(false);
  };
  return (
    <Paper withBorder px="sm" py="xs" radius="lg" className="am-chat-editing">
      <Textarea
        aria-label="Your question, rewritten"
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save();
          }
          if (e.key === 'Escape') onDone();
        }}
        autosize
        minRows={1}
        maxRows={10}
        disabled={loaded === null}
        placeholder={loaded === null ? 'Getting the whole message…' : undefined}
        autoFocus
      />
      <Group justify="space-between" mt={6} gap="xs">
        <Text size="xs" c="dimmed">
          {isLast ? 'Asks it again, in a fresh session.' : 'The chat goes back to here: what came after is dropped, and it’s asked again.'}
        </Text>
        <Group gap="xs" wrap="nowrap" ml="auto">
          <Button size="compact-sm" variant="subtle" color="gray" onClick={onDone} disabled={saving}>
            Cancel
          </Button>
          <Button size="compact-sm" onClick={() => void save()} loading={saving} disabled={!text.trim()}>
            Send
          </Button>
        </Group>
      </Group>
    </Paper>
  );
}

function Bubble({
  message,
  thread,
  project,
  actions,
  isLast,
}: {
  message: ChatMessage;
  thread: ChatThread;
  project: string;
  actions: ThreadActions;
  isLast: boolean;
}) {
  const mine = message.role === 'user';
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <Group justify="flex-end" wrap="nowrap">
        <EditQuestion message={message} project={project} isLast={isLast} onEdit={actions.onEdit} onDone={() => setEditing(false)} />
      </Group>
    );
  }
  return (
    <Group justify={mine ? 'flex-end' : 'flex-start'} wrap="nowrap" gap={4} className="am-chat-row">
      {mine && (
        <Tooltip label="Edit: the chat goes back to here">
          <ActionIcon variant="subtle" color="gray" size="sm" aria-label="Edit this question" className="am-chat-edit" onClick={() => setEditing(true)}>
            <IconPencil size={14} />
          </ActionIcon>
        </Tooltip>
      )}
      <Paper
        px="md"
        py="xs"
        radius="lg"
        className="am-chat-bubble"
        data-mine={mine || undefined}
        data-feedback={message.feedback ? true : undefined}
        bg={mine ? 'var(--mantine-primary-color-light)' : 'var(--mantine-color-default-hover)'}
        style={{ overflowWrap: 'anywhere' }}
      >
        {mine ? (
          <>
            <OwnText text={message.text} long={message.long} project={project} />
            <MessagePictures urls={pictureUrls(project, message.media)} names={(message.media ?? []).map((m) => m.name)} />
          </>
        ) : (
          <>
            {message.feedback && (
              <Text size="xs" c="dimmed" mb={4}>
                <Anchor component={Link} to={`/feedback?id=${encodeURIComponent(message.feedback.id)}`} size="xs">
                  Feedback request
                </Anchor>{' '}
                from {message.feedback.agentName}
              </Text>
            )}
            <Answer message={message} project={project} />
            {message.feedback && message.media && (
              <Box mt="xs">
                <MediaStrip items={message.media} mediaUrl={(id) => chatMediaUrl(project, id)} captions={message.captions ?? {}} />
              </Box>
            )}
          </>
        )}
        <AllChanges message={message} thread={thread} project={project} onChanged={actions.onChanged} />
        {message.changes?.map((c) =>
          c.kind === 'saving' ? (
            <SavingCard key={c.id} change={c} message={message} thread={thread} project={project} taskStatus={actions.taskStatus} taskLoop={actions.taskLoop} onChanged={actions.onChanged} />
          ) : (
            <ChangeCard key={c.id} change={c} message={message} thread={thread} project={project} taskStatus={actions.taskStatus} taskLoop={actions.taskLoop} onChanged={actions.onChanged} />
          ),
        )}
        <AllChanges message={message} thread={thread} project={project} onChanged={actions.onChanged} />
        <Group gap={4} justify={mine ? 'flex-end' : 'flex-start'} mt={4} wrap="nowrap">
          <Text size="xs" c="dimmed">
            {ago(message.at)}
            {!mine && message.machine ? ` · ${message.machine}` : ''}
            {!mine && message.seconds ? ` · ${message.seconds < 90 ? `${message.seconds}s` : `${Math.round(message.seconds / 60)} min`}` : ''}
          </Text>
          {message.text && !message.long && (
            <span className="am-chat-copy">
              <CopyIcon value={plainChatText(message)} label={mine ? 'Copy the question' : 'Copy the answer'} size="xs" />
            </span>
          )}
        </Group>
      </Paper>
    </Group>
  );
}

function OutgoingBubble({ o }: { o: Outgoing }) {
  return (
    <Group justify="flex-end" wrap="nowrap">
      <Paper
        px="md"
        py="xs"
        radius="lg"
        className="am-chat-bubble"
        data-mine
        bg="var(--mantine-primary-color-light)"
        style={{ overflowWrap: 'anywhere', opacity: 0.8 }}
      >
        {o.text && (
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
            {o.text.length > CHAT_LIMITS.inlineLength ? `${o.text.slice(0, CHAT_LIMITS.previewLength)}…` : o.text}
          </Text>
        )}
        <MessagePictures urls={o.previews} names={o.previews.map(() => null)} />
        <Text size="xs" c="dimmed" ta="right" mt={4}>
          Sending…
        </Text>
      </Paper>
    </Group>
  );
}

/** How often the answer so far is fetched while it's written. */
const PARTIAL_MS = 1000;

/** The question being answered: what's written so far, as it comes, and where it's being answered. */
function Writing({ p, label, thread, project, onDone }: { p: ChatPending; label: string; thread: ChatThread; project: string; onDone: () => void }) {
  const [text, setText] = useState('');
  const [steps, setSteps] = useState<ChatStep[]>([]);
  const had = useRef(false);
  const started = !!p.startedAt;
  useEffect(() => {
    if (!started) return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      api
        .chatPartial(project, thread.id, p.question, stop.signal)
        .then((r) => {
          if (stop.signal.aborted) return;
          // Gone with nothing in its place: the answer is in, so the words stay until it shows.
          if (!r.text && !r.doing && had.current) {
            onDone();
            return;
          }
          had.current = !!r.text;
          setText(r.text);
          setSteps(r.steps ?? []);
        })
        .catch(() => undefined)
        .finally(() => {
          if (!stop.signal.aborted) timer = setTimeout(tick, PARTIAL_MS);
        });
    };
    tick();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [started, project, thread.id, p.question]);
  // Change blocks show as cards once the answer is in: while it's written, only the words.
  const shown = useMemo(() => chatChangesIn(text).text.trim(), [text]);
  return <AnswerSoFar text={shown} status={shown ? 'Adding details…' : label} steps={steps} project={project} />;
}

/** How many messages the person has in a chat, sent or on their way. */
const sentCount = (thread: ChatThread | null, outgoing: Outgoing[]) =>
  (thread?.messages.filter((m) => m.role === 'user').length ?? 0) + (thread?.queue?.length ?? 0) + outgoing.length;

function Thread({ thread, project, actions, outgoing }: { thread: ChatThread | null; project: string; actions: ThreadActions; outgoing: Outgoing[] }) {
  const lastQuestion = thread?.messages.filter((m) => m.role === 'user').at(-1)?.id;
  if (!thread && outgoing.length) {
    return (
      <Stack gap="sm" p="sm">
        {outgoing.map((o) => (
          <OutgoingBubble key={o.id} o={o} />
        ))}
      </Stack>
    );
  }
  if (!thread) {
    return (
      <Stack align="center" justify="center" h="100%" gap={4} py="xl">
        <Text fw={500}>Ask the {project} agent anything</Text>
        <Text size="sm" c="dimmed" ta="center" maw={420}>
          "Where's the UI story at?", "What did the loops finish today?", "Why is T-12 blocked?" It answers from the manager's tasks, loops and sessions, and,
          on a PC, the project's own files.
        </Text>
      </Stack>
    );
  }
  return (
    <Stack gap="sm" p="sm">
      {thread.messages.map((m) => (
        <Bubble key={m.id} message={m} thread={thread} project={project} actions={actions} isLast={m.id === lastQuestion} />
      ))}
      {chatWaiting(thread).map((p, i, all) => (
        <Writing
          key={p.question}
          p={p}
          thread={thread}
          project={project}
          onDone={actions.onChanged}
          label={`${p.cloud ? 'Thinking in the cloud' : p.startedAt ? `Thinking on ${p.machine}` : `Waiting for ${p.machine} to pick it up`}${all.length > 1 ? ` (question ${i + 1} of ${all.length})` : ''}…`}
        />
      ))}
      {thread.failed &&
        !chatWaiting(thread).length &&
        (thread.failed === CHAT_STOPPED ? (
          <Text size="sm" c="dimmed">
            Stopped.
          </Text>
        ) : (
          <Alert color="red" variant="light" p="xs">
            <Text size="sm">No answer: {thread.failed}</Text>
          </Alert>
        ))}
      {thread.queue?.map((q) => (
        <Group key={q.id} justify="flex-end" wrap="nowrap" gap={4}>
          {!actions.sendingQueued.has(q.id) && (
            <Tooltip label="Take it out of the queue">
              <ActionIcon variant="subtle" color="gray" size="md" aria-label="Take this message out of the queue" onClick={() => actions.onUnqueue(q.id)}>
                <IconX size={14} />
              </ActionIcon>
            </Tooltip>
          )}
          <Paper
            px="md"
            py="xs"
            radius="lg"
            className="am-chat-bubble"
            data-mine
            withBorder
            style={{ overflowWrap: 'anywhere', borderStyle: 'dashed', opacity: 0.75 }}
          >
            <OwnText text={q.text} long={q.long} project={project} />
            <MessagePictures urls={pictureUrls(project, q.media)} names={(q.media ?? []).map((m) => m.name)} />
            {actions.sendingQueued.has(q.id) ? (
              <Text size="xs" c="dimmed" ta="right" mt={4}>
                Sending…
              </Text>
            ) : (
              <Group gap="xs" justify="flex-end" mt={4}>
                <Text size="xs" c="dimmed">
                  {thread.pending ? 'Queued: goes out when the answer comes' : 'Queued: goes out with your next message'}
                </Text>
                <Tooltip
                  multiline
                  w={240}
                  label={thread.pending ? 'Send async: it joins your question now, and the answer starts over to cover both' : 'Send it now'}
                >
                  <Button size="compact-xs" variant="light" leftSection={<IconSend size={12} aria-hidden />} onClick={() => actions.onSendQueued(q.id)}>
                    Send now
                  </Button>
                </Tooltip>
              </Group>
            )}
          </Paper>
        </Group>
      ))}
      {outgoing.map((o) => (
        <OutgoingBubble key={o.id} o={o} />
      ))}
    </Stack>
  );
}

export function ChatPage() {
  const { params, update } = useUrlState();
  const urlProject = params.get('project');
  const threadId = params.get('thread');
  // The project picked in the header; with every project picked, the one last chatted about.
  const site = useSiteProject();
  const sitePick = site === NO_PROJECT ? null : site;
  const [fallback, setFallback] = useState<string | null>(() => remembered(LAST_PROJECT));
  const project = urlProject ?? sitePick ?? fallback;
  const [where, setWhere] = useState<ChatWhere>(rememberedWhere);
  // "Auto-approve tasks" flips at once; the save goes on behind it, and a failed one flips back.
  const [autoMine, setAutoMine] = useState<boolean | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const narrow = useMediaQuery(NARROW, undefined, { getInitialValueInEffect: false }) ?? false;
  const [listOpen, setListOpen] = useState(false);
  const [draft, setDraft] = useDraft(`chat.question.${project ?? ''}`);
  const [attached, setAttached] = useState<Attached[]>([]);
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const [dragging, setDragging] = useState(false);
  // While an answer is coming: send at once (it joins the question waiting: one answer covers both), or queue.
  const [sendNow, setSendNow] = useState(() => remembered(SEND_NOW) === '1');
  // Threads as the last send answered, until a poll brings them as new.
  const [answered, setAnswered] = useState<Record<string, ChatThread>>({});
  // Queued messages taken out (gone at once, whatever a poll already on its way says) or being sent now. A failure puts them back.
  const [leaving, setLeaving] = useState<Record<string, 'out' | 'sending'>>({});
  const sendingQueued = useMemo(() => new Set(Object.keys(leaving).filter((id) => leaving[id] === 'sending')), [leaving]);

  const [waiting, setWaiting] = useState(false);
  const { data, error, loading, refresh } = usePolling(`chat:${project ?? ''}`, (signal) => api.chats(project, signal), {
    intervalMs: waiting ? 3000 : 20_000,
  });
  const threads = useMemo(() => {
    const polled = data?.threads ?? [];
    const newer = (t: ChatThread) => {
      const a = answered[t.id];
      return a && a.updatedAt > t.updatedAt ? a : t;
    };
    // A chat just made, before a poll brings it.
    const missing = Object.values(answered).filter((a) => !polled.some((t) => t.id === a.id));
    return [...missing, ...polled.map(newer)].map((t) =>
      t.queue?.some((q) => leaving[q.id] === 'out') ? { ...t, queue: t.queue.filter((q) => leaving[q.id] !== 'out') } : t,
    );
  }, [data, answered, leaving, project]);
  const projects = data?.projects ?? [];
  const thread = threads.find((t) => t.id === threadId) ?? null;
  // Read here, before a poll brings it: thread id to when.
  const [readNow, setReadNow] = useState<Record<string, string>>({});
  const unreadCount = (t: ChatThread) => chatUnreadCount(readNow[t.id] && (!t.seenAt || readNow[t.id]! > t.seenAt) ? { ...t, seenAt: readNow[t.id] } : t);
  const unread = (t: ChatThread) => unreadCount(t) > 0;
  const openUnread = thread && unread(thread) ? thread : null;
  // The open chat with an answer not read yet: read, once the page is in view.
  useEffect(() => {
    if (!project || !openUnread) return;
    const mark = () => {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', mark);
      setReadNow((prev) => ({ ...prev, [openUnread.id]: new Date().toISOString() }));
      api.seenChat(project, openUnread.id).catch(() => undefined);
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [project, openUnread]);
  // Sends go one after another, each to the thread the one before made.
  const threadNow = useRef<string | null>(null);
  threadNow.current = thread?.id ?? null;
  const chain = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    setWaiting(threads.some((t) => t.naming || chatWaiting(t).length > 0));
  }, [threads]);
  // Chats being renamed, from the click until a poll says how it went.
  const [renaming, setRenaming] = useState<Record<string, 'asked' | 'answered'>>({});
  const namingBefore = useRef(new Set<string>());
  useEffect(() => {
    setRenaming((prev) => Object.fromEntries(Object.entries(prev).filter(([, s]) => s === 'asked')));
    const polled = data?.threads ?? [];
    for (const t of polled) if (!t.naming && t.nameFailed && namingBefore.current.has(t.id)) notifyError(new Error(t.nameFailed), 'Couldn’t rename the chat');
    namingBefore.current = new Set(polled.filter((t) => t.naming).map((t) => t.id));
  }, [data]);

  // No project picked yet: the one with the latest session.
  useEffect(() => {
    if (!project && projects.length) setFallback(projects[0]!);
  }, [project, projects]);
  useEffect(() => setAnswered({}), [project]);
  useEffect(() => {
    if (!project) return;
    remember(LAST_PROJECT, project);
    // A pick from the header gets into the link by itself (useRememberedFilters).
    if (!urlProject && !sitePick) update({ project });
  }, [project, urlProject, sitePick, update]);
  usePageProjects({ projects, one: project });

  const addPictures = (files: File[]) => {
    if (!project) return;
    const room = CHAT_LIMITS.pictures - attached.length;
    const taken: Attached[] = [];
    for (const file of files) {
      const type = mediaTypeOf(file);
      if (!type.startsWith('image/')) {
        notifyError(new Error(`${file.name}: attach a picture (PNG, JPEG, WebP or GIF)`), "Can't attach that file");
        continue;
      }
      if (file.size > CHAT_LIMITS.pictureBytes) {
        notifyError(
          new Error(`${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB; the limit is ${CHAT_LIMITS.pictureBytes / 1024 / 1024} MB`),
          "Can't attach that picture",
        );
        continue;
      }
      if (taken.length >= room) {
        notifyError(new Error(`At most ${CHAT_LIMITS.pictures} pictures a message`), "Can't attach more pictures");
        break;
      }
      const upload = api
        .addChatMedia(project, file, type)
        .then((r) => r.stored)
        .catch((e) => {
          notifyError(e, `Couldn’t upload ${file.name}`);
          setAttached((prev) => prev.filter((a) => a.upload !== upload));
          return null;
        });
      taken.push({ key: `${Date.now()}-${Math.random()}`, preview: URL.createObjectURL(file), name: file.name, local: true, upload });
    }
    if (taken.length) setAttached((prev) => [...prev, ...taken]);
  };
  const letGo = (list: Attached[]) => list.forEach((a) => a.local && URL.revokeObjectURL(a.preview));
  const unattach = (a: Attached) => {
    setAttached((prev) => prev.filter((x) => x !== a));
    letGo([a]);
  };

  // Shown at once; the manager gets it right after (pictures still uploading are waited for).
  const send = () => {
    const text = draft.trim();
    const pictures = attached;
    if ((!text && !pictures.length) || !project || tooLong(text)) return;
    const o: Outgoing = { id: `out-${Date.now()}`, thread: threadNow.current, text, previews: pictures.map((p) => p.preview) };
    setOutgoing((prev) => [...prev, o]);
    setDraft('');
    setAttached([]);
    const go = async () => {
      try {
        const media = (await Promise.all(pictures.map((p) => p.upload))).filter((m): m is FeedbackMedia => !!m);
        if (!text && !media.length) throw new Error('The pictures didn’t upload');
        const res = await api.askChat(project, text, threadNow.current ?? undefined, where, media, sendNow ? 'now' : 'queue');
        threadNow.current = res.thread.id;
        setAnswered((prev) => ({ ...prev, [res.thread.id]: res.thread }));
        setWaiting(true);
        update({ thread: res.thread.id });
        letGo(pictures);
        refresh();
      } catch (e) {
        notifyError(e, 'Couldn’t send the question');
        // Back in the box, to send again.
        setDraft((d) => [text, d].filter((x) => x.trim()).join('\n\n'));
        setAttached((prev) => [...pictures, ...prev]);
      } finally {
        setOutgoing((prev) => prev.filter((x) => x !== o));
      }
    };
    chain.current = chain.current.then(go);
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    // A screenshot comes as a file with no text; text copied with a picture of it pastes as text.
    const files = [...e.clipboardData.files];
    if (!files.length || e.clipboardData.getData('text/plain')) return;
    e.preventDefault();
    addPictures(files);
  };
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    setDragging(false);
    addPictures([...e.dataTransfer.files]);
  };

  // Ask why on another tab opens this one with ?ask=: it goes out as a new chat once the project is set.
  const ask = params.get('ask');
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!ask || !project || (urlProject && urlProject !== project) || asked.current === ask) return;
    asked.current = ask;
    api
      .askChat(project, ask, undefined, where)
      .then((res) => {
        setWaiting(true);
        update({ ask: null, thread: res.thread.id });
        refresh();
      })
      .catch((e) => {
        // Left in the box to send again.
        setDraft(ask);
        update({ ask: null, thread: null });
        notifyError(e, 'Couldn’t send the question');
      });
  }, [ask, project, urlProject, where, update, refresh]);

  // A question waiting in the cloud is answered by this call, from the page (the effect below makes it once each).
  const cloudAsked = useRef(new Set<string>());
  useEffect(() => {
    if (!project) return;
    for (const t of threads) {
      for (const p of chatWaiting(t)) {
        if (!p.cloud || p.startedAt || cloudAsked.current.has(p.question)) continue;
        cloudAsked.current.add(p.question);
        api
          .answerChatInCloud(project, t.id, p.question)
          .catch((e) => notifyError(e, 'The cloud couldn’t answer'))
          .finally(refresh);
      }
    }
  }, [threads, project, refresh]);

  const stop = async () => {
    if (!project || !thread) return;
    try {
      const res = await api.stopChat(project, thread.id);
      // What was queued comes back to the input box, ahead of anything typed since.
      if (res.queued.length) setDraft((d) => [...res.queued, d].filter((x) => x.trim()).join('\n\n'));
      if (res.queuedMedia?.length) {
        const back = res.queuedMedia.map((m): Attached => ({
          key: m.id,
          preview: chatMediaUrl(project, m.id),
          name: m.name ?? 'Picture',
          local: false,
          upload: Promise.resolve(m),
        }));
        setAttached((prev) => [...back, ...prev].slice(0, CHAT_LIMITS.pictures));
      }
      setAnswered((prev) => ({ ...prev, [res.thread.id]: res.thread }));
      refresh();
    } catch (e) {
      notifyError(e, 'Couldn’t stop it');
    }
  };

  const stay = (id: string) => setLeaving(({ [id]: _back, ...rest }) => rest);
  const actions: ThreadActions = {
    taskStatus: data?.taskStatus ?? {},
    taskLoop: data?.taskLoop ?? {},
    onChanged: refresh,
    onEdit: async (message, text) => {
      if (!project || !thread) return false;
      try {
        await api.editChat({ project, thread: thread.id, message: message.id, text, where });
        setWaiting(true);
        refresh();
        return true;
      } catch (e) {
        notifyError(e, 'Couldn’t send the question');
        return false;
      }
    },
    onUnqueue: (id) => {
      if (!project || !thread) return;
      setLeaving((prev) => ({ ...prev, [id]: 'out' }));
      api
        .unqueueChat(project, thread.id, id)
        .catch((e) => {
          stay(id);
          notifyError(e, 'Couldn’t take it out');
        })
        .finally(refresh);
    },
    onSendQueued: (id) => {
      if (!project || !thread) return;
      setLeaving((prev) => ({ ...prev, [id]: 'sending' }));
      api
        .sendQueuedChat(project, thread.id, id)
        .then((res) => {
          setAnswered((prev) => ({ ...prev, [res.thread.id]: res.thread }));
          setWaiting(true);
        })
        .catch((e) => {
          stay(id);
          notifyError(e, 'Couldn’t send it');
        })
        .finally(refresh);
    },
    sendingQueued,
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  const autoTasks = autoMine ?? data?.settings?.autoTasks === true;
  const toggleAutoTasks = async (on: boolean) => {
    setAutoMine(on);
    try {
      await api.setChatAutoTasks(on);
      refresh();
    } catch (e) {
      setAutoMine(null);
      notifyError(e, 'Couldn’t change Auto-approve tasks');
    }
  };
  // Once the saved settings come back, they speak for themselves.
  const settingsAt = data?.settings?.updatedAt;
  useEffect(() => setAutoMine(null), [settingsAt]);

  const rename = async (t: ChatThread) => {
    if (!project) return;
    setRenaming((prev) => ({ ...prev, [t.id]: 'asked' }));
    try {
      await api.nameChat(project, t.id, where);
      // A failure in the cloud comes with the next poll, as a PC's does.
      namingBefore.current.add(t.id);
      setRenaming((prev) => ({ ...prev, [t.id]: 'answered' }));
      refresh();
    } catch (e) {
      setRenaming(({ [t.id]: _gone, ...rest }) => rest);
      notifyError(e, 'Couldn’t rename the chat');
    }
  };

  const remove = async (t: ChatThread) => {
    if (!project) return;
    if (!window.confirm(`Delete the chat "${t.title}"? Its messages can't be brought back.`)) return;
    try {
      await api.deleteChat(project, t.id);
      setAnswered(({ [t.id]: _gone, ...rest }) => rest);
      if (t.id === threadId) update({ thread: null });
      refresh();
    } catch (e) {
      notifyError(e, 'Couldn’t delete the chat');
    }
  };

  const openThreadOutgoing = outgoing.filter((o) => o.thread === (thread?.id ?? null));
  const unreadElsewhere = threads.filter((t) => t.id !== threadId && unread(t)).length;
  const threadList = (
    <Stack gap={4}>
      {threads.length === 0 && (
        <Text size="sm" c="dimmed">
          No chats about {project} yet.
        </Text>
      )}
      {threads.map((t) => (
        <Group key={t.id} gap={4} wrap="nowrap">
          <UnstyledButton
            onClick={() => {
              update({ thread: t.id });
              setListOpen(false);
            }}
            p="xs"
            style={{ flex: 1, minWidth: 0, borderRadius: 'var(--mantine-radius-sm)' }}
            bg={t.id === threadId ? 'var(--mantine-primary-color-light)' : undefined}
          >
            <Group gap={6} wrap="nowrap" justify="space-between">
              <Text size="sm" truncate fw={t.id === threadId || unread(t) ? 600 : 400}>
                {t.title}
              </Text>
              {unread(t) && t.id !== threadId && (
                <Badge size="xs" color="red" radius="xl" px={5} miw={16} style={{ flexShrink: 0 }} aria-label={`${unreadCount(t)} unread`}>
                  {unreadCount(t)}
                </Badge>
              )}
            </Group>
            <Text size="xs" c="dimmed">
              {chatWaiting(t).length ? 'Waiting for an answer…' : ago(t.updatedAt)}
            </Text>
          </UnstyledButton>
          <Tooltip label={t.naming || renaming[t.id] ? 'Reading the chat to name it…' : 'Rename: Claude reads the whole chat and names it'}>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              aria-label={`Rename the chat "${t.title}"`}
              loading={!!t.naming || !!renaming[t.id]}
              onClick={() => void rename(t)}
            >
              <IconSparkles size={14} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Delete this chat">
            <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`Delete the chat "${t.title}"`} onClick={() => void remove(t)}>
              <IconTrash size={14} />
            </ActionIcon>
          </Tooltip>
        </Group>
      ))}
    </Stack>
  );

  return (
    <div className="am-chat-page">
      {narrow ? (
        <Group gap="xs" mb="xs" wrap="nowrap" justify="flex-end">
          <title>Chat · Agent Manager Delux</title>
          <Indicator label={unreadElsewhere} size={16} color="red" disabled={!unreadElsewhere}>
            <ActionIcon
              size={36}
              variant="default"
              aria-label={unreadElsewhere ? `Chats, ${unreadElsewhere} unread` : 'Chats'}
              onClick={() => setListOpen(true)}
            >
              <IconMessages size={18} />
            </ActionIcon>
          </Indicator>
          <ActionIcon size={36} variant="light" aria-label="New chat" onClick={() => update({ thread: null })} disabled={!thread}>
            <IconPlus size={18} />
          </ActionIcon>
          <ActionIcon size={36} variant="default" aria-label="Settings" onClick={() => setKeyOpen(true)}>
            <IconSettings size={18} />
          </ActionIcon>
        </Group>
      ) : (
        <PageHeader title="Chat">
          <Button leftSection={<IconPlus size={16} />} variant="light" onClick={() => update({ thread: null })} disabled={!thread}>
            New chat
          </Button>
          <Tooltip label="Capabilities, and the cloud key">
            <Button leftSection={<IconSettings size={16} />} variant="default" onClick={() => setKeyOpen(true)}>
              Settings
            </Button>
          </Tooltip>
        </PageHeader>
      )}
      <Drawer opened={narrow && listOpen} onClose={() => setListOpen(false)} title="Chats" size="min(22rem, 88vw)">
        {threadList}
      </Drawer>
      <SettingsModal opened={keyOpen} onClose={() => setKeyOpen(false)} cloud={data?.cloud} settings={data?.settings} onSaved={refresh} />
      {error && !data ? (
        <LoadError message={error.message} onRetry={refresh} />
      ) : loading && !data ? (
        <TableSkeleton rows={6} />
      ) : !project ? (
        <EmptyState title="No projects yet">Chat works with a project once one of its sessions reports here.</EmptyState>
      ) : (
        <div className="am-chat-columns">
          {!narrow && <div className="am-chat-list">{threadList}</div>}
          <Paper withBorder radius="md" className="am-chat-panel">
            <ThreadScroll id={thread?.id ?? null} sent={sentCount(thread, openThreadOutgoing)}>
              <Thread thread={thread} project={project} actions={actions} outgoing={openThreadOutgoing} />
            </ThreadScroll>
            <Box
              p="sm"
              style={{
                borderTop: '1px solid var(--mantine-color-default-border)',
                outline: dragging ? '2px dashed var(--mantine-primary-color-filled)' : undefined,
                outlineOffset: -4,
              }}
              onDragOver={(e) => {
                if (![...e.dataTransfer.types].includes('Files')) return;
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
            >
              {attached.length > 0 && (
                <Group gap="xs" mb={6}>
                  {attached.map((a) => (
                    <div key={a.key} className="am-note-picture">
                      <img src={a.preview} alt={a.name} />
                      <ActionIcon size="xs" radius="xl" variant="filled" color="dark" onClick={() => unattach(a)} aria-label={`Remove ${a.name}`}>
                        <IconX size={10} />
                      </ActionIcon>
                    </div>
                  ))}
                </Group>
              )}
              <Group align="flex-end" gap="xs" wrap="nowrap">
                <Textarea
                  aria-label="Your question"
                  placeholder={
                    thread?.pending
                      ? sendNow
                        ? 'Send async: it joins your question, for one answer…'
                        : 'Queue a message: it goes out when the answer comes…'
                      : thread
                        ? thread.messages.some((m) => m.role === 'user')
                          ? 'Ask a follow-up…'
                          : 'Say what you think, or ask about it…'
                        : `Ask about ${project}…`
                  }
                  value={draft}
                  onChange={(e) => setDraft(e.currentTarget.value)}
                  onKeyDown={onKey}
                  onPaste={onPaste}
                  autosize
                  minRows={1}
                  maxRows={8}
                  style={{ flex: 1 }}
                />
                {thread && chatWaiting(thread).length > 0 && (
                  <Tooltip label="Stop: the answer is dropped, and what's queued comes back here">
                    <ActionIcon size="lg" variant="light" color="red" aria-label="Stop" onClick={() => void stop()}>
                      <IconPlayerStopFilled size={16} />
                    </ActionIcon>
                  </Tooltip>
                )}
                <Tooltip label={thread?.pending && !sendNow ? 'Queue it' : 'Send'}>
                  <ActionIcon
                    size="lg"
                    variant="filled"
                    aria-label={thread?.pending && !sendNow ? 'Queue' : 'Send'}
                    onClick={send}
                    disabled={!draft.trim() && !attached.length}
                  >
                    <IconSend size={18} />
                  </ActionIcon>
                </Tooltip>
              </Group>
              <Group gap="xs" mt={6}>
                <SegmentedControl
                  size="xs"
                  aria-label="Where it's answered"
                  value={where}
                  onChange={(v) => {
                    setWhere(v as ChatWhere);
                    remember(LAST_WHERE, v);
                  }}
                  data={CHAT_WHERE.map((w) => ({ value: w, label: WHERE_LABELS[w] }))}
                />
                <Tooltip
                  multiline
                  w={280}
                  label={
                    autoTasks
                      ? 'Auto-approve tasks is on: the chat adds a task whenever the talk turns up work worth doing, and it goes on the Tasks tab at once, ready to start. Press to turn it off: new tasks then wait for you to approve them.'
                      : 'Auto-approve tasks is off: each new task waits for you to approve it. Turned on, the chat adds tasks on its own whenever the talk turns up work worth doing, not only when you ask. For every project.'
                  }
                >
                  <Button
                    size="compact-xs"
                    variant={autoTasks ? 'light' : 'default'}
                    leftSection={<IconLayoutKanban size={12} aria-hidden />}
                    aria-pressed={autoTasks}
                    disabled={!data?.settings}
                    onClick={() => void toggleAutoTasks(!autoTasks)}
                    style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                  >
                    Auto-approve tasks{autoTasks ? ': on' : ''}
                  </Button>
                </Tooltip>
                <FileButton onChange={addPictures} accept="image/png,image/jpeg,image/webp,image/gif" multiple>
                  {(props) => (
                    <Tooltip label="Add pictures (or paste or drop them here)">
                      <ActionIcon {...props} size="sm" variant="subtle" color="gray" aria-label="Add pictures">
                        <IconPhoto size={16} />
                      </ActionIcon>
                    </Tooltip>
                  )}
                </FileButton>
                <Tooltip
                  multiline
                  w={260}
                  label={
                    sendNow
                      ? 'Send async: a message sent while an answer is coming joins your question: the answer starts over and covers everything you sent. Press for Queue.'
                      : 'Queue: a message sent while an answer is coming waits, and goes out when the answer comes. Press for Send async.'
                  }
                >
                  <Button
                    size="compact-xs"
                    variant={sendNow ? 'light' : 'default'}
                    onClick={() => {
                      setSendNow(!sendNow);
                      remember(SEND_NOW, sendNow ? '0' : '1');
                    }}
                    style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                  >
                    {sendNow ? 'Send async' : 'Queue'}
                  </Button>
                </Tooltip>
              </Group>
              {/* On its own row, never squeezed beside the buttons; a phone shows only what needs doing. */}
              {!narrow && (
                <Text size="xs" c="dimmed" mt={6}>
                  {WHERE_HELP[where]} Enter sends; Shift+Enter starts a new line.
                </Text>
              )}
              {where !== 'pc' && data?.cloud && !data.cloud.ready && (
                <Anchor size="xs" component="button" type="button" mt={4} onClick={() => setKeyOpen(true)}>
                  <IconCloud size={11} aria-hidden /> The cloud needs a key.
                </Anchor>
              )}
            </Box>
          </Paper>
        </div>
      )}
    </div>
  );
}

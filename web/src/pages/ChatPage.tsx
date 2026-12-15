// The Chat tab: ask a project's agent anything ("where's the UI story at?"). A question goes to a PC
// with a session of the project, where a fresh read-only session answers from the manager's state of
// the project and its files; or, when the person picks it or no PC can, to the cloud, where Claude answers
// on the API key set here from the manager's state alone. The tasks, loops, sessions and feedback requests an answer names show
// as small tags that open them.

import { CHAT_WHERE, chatTagsIn, type ChatCloud, type ChatMessage, type ChatRef, type ChatThread, type ChatWhere } from '@agent-manager-delux/shared';
import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Grid,
  Group,
  Loader,
  Modal,
  Paper,
  PasswordInput,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Text,
  Textarea,
  Tooltip,
  Typography,
  UnstyledButton,
} from '@mantine/core';
import { IconCloud, IconKey, IconLayoutKanban, IconMessageQuestion, IconPlus, IconRobot, IconSend, IconTrash } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';
import { LoopTag } from '../components/LoopTag';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';
import { taskPath } from '../lib/tasks';
import { usePolling } from '../lib/usePolling';
import { useUrlState } from '../lib/urlState';

const LAST_PROJECT = 'am:chatProject';
const LAST_WHERE = 'am:chatWhere';

const WHERE_LABELS: Record<ChatWhere, string> = { auto: 'PC, else cloud', pc: 'PC only', cloud: 'Cloud' };
const WHERE_HELP: Record<ChatWhere, string> = {
  auto: 'A read-only session on a PC with a session of the project answers from its files, usually within a minute or two; when no PC is on, Claude answers in the cloud.',
  pc: 'A read-only session on a PC with a session of the project answers from its files, usually within a minute or two.',
  cloud: 'Claude answers in the cloud within seconds, from the manager’s tasks, loops and sessions, without the project’s files.',
};
const TAG_HREF = '#chat-tag/';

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

/** Sets or removes the API key cloud answers run on. The key is never shown again, only its last characters. */
function CloudKeyModal({ opened, onClose, cloud, onSaved }: { opened: boolean; onClose: () => void; cloud: ChatCloud | undefined; onSaved: () => void }) {
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async (value: string) => {
    setSaving(true);
    try {
      await api.setChatKey(value);
      setKey('');
      onSaved();
      onClose();
    } catch (e) {
      notifyError(e, 'Couldn’t save the key');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal opened={opened} onClose={onClose} title="Cloud key">
      <Stack gap="sm">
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

/** The answer's tags as Markdown links the page draws as badges; tags the manager didn't know stay as their words. */
function withTagLinks(text: string, refs: ChatRef[]): string {
  let out = '';
  let at = 0;
  for (const tag of chatTagsIn(text)) {
    out += text.slice(at, tag.start);
    const ref = refs.find((r) => r.kind === tag.kind && r.id.toLowerCase() === tag.id.toLowerCase());
    const label = (tag.label ?? ref?.label ?? tag.id).replace(/[[\]]/g, '');
    out += ref ? `[${label}](${TAG_HREF}${refs.indexOf(ref)})` : label;
    at = tag.end;
  }
  return out + text.slice(at);
}

function ChatTag({ chip, project, children }: { chip: ChatRef; project: string; children: ReactNode }) {
  const tip = [chip.detail, chip.status].filter(Boolean).join(' · ') || chip.label;
  const badge = (to: string, color: string, icon: ReactNode) => (
    <Tooltip label={tip} multiline maw={320}>
      <Badge component={Link} to={to} size="sm" variant="light" color={color} tt="none" leftSection={icon} style={{ cursor: 'pointer', verticalAlign: 'middle' }}>
        {children}
      </Badge>
    </Tooltip>
  );
  switch (chip.kind) {
    case 'task':
      return badge(taskPath(project, chip.id), 'blue', <IconLayoutKanban size={11} aria-hidden />);
    case 'agent':
      return badge(`/agents/detail?${new URLSearchParams({ id: chip.id })}`, 'teal', <IconRobot size={11} aria-hidden />);
    case 'feedback':
      return badge(`/feedback?${new URLSearchParams({ id: chip.id })}`, 'orange', <IconMessageQuestion size={11} aria-hidden />);
    case 'loop':
      return <LoopTag loop={{ id: chip.id, name: chip.label, project }} label={String(children)} tip={tip} />;
  }
}

function Answer({ message, project }: { message: ChatMessage; project: string }) {
  const refs = message.refs ?? [];
  const text = useMemo(() => withTagLinks(message.text, refs), [message.text, refs]);
  return (
    <Typography className="am-markdown" fz="sm">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ href, children }) => {
            if (href?.startsWith(TAG_HREF)) {
              const chip = refs[Number(href.slice(TAG_HREF.length))];
              if (chip) return <ChatTag chip={chip} project={project}>{children}</ChatTag>;
            }
            return (
              <Anchor href={href} target="_blank" rel="noreferrer">
                {children}
              </Anchor>
            );
          },
        }}
      >
        {text}
      </Markdown>
    </Typography>
  );
}

function Bubble({ message, project }: { message: ChatMessage; project: string }) {
  const mine = message.role === 'user';
  return (
    <Group justify={mine ? 'flex-end' : 'flex-start'} wrap="nowrap">
      <Paper
        px="md"
        py="xs"
        radius="lg"
        maw="85%"
        bg={mine ? 'var(--mantine-primary-color-light)' : 'var(--mantine-color-default-hover)'}
        style={{ overflowWrap: 'anywhere' }}
      >
        {mine ? (
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
            {message.text}
          </Text>
        ) : (
          <Answer message={message} project={project} />
        )}
        <Text size="xs" c="dimmed" ta={mine ? 'right' : 'left'} mt={4}>
          {ago(message.at)}
          {!mine && message.machine ? ` · ${message.machine}` : ''}
          {!mine && message.seconds ? ` · ${message.seconds < 90 ? `${message.seconds}s` : `${Math.round(message.seconds / 60)} min`}` : ''}
        </Text>
      </Paper>
    </Group>
  );
}

function Thread({ thread, project }: { thread: ChatThread | null; project: string }) {
  const bottom = useRef<HTMLDivElement>(null);
  const count = thread?.messages.length ?? 0;
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [count, thread?.pending, thread?.id]);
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
        <Bubble key={m.id} message={m} project={project} />
      ))}
      {thread.pending && (
        <Group gap="xs" c="dimmed">
          <Loader size="xs" type="dots" />
          <Text size="sm" c="dimmed">
            {thread.pending.cloud
              ? 'Thinking in the cloud…'
              : thread.pending.startedAt
                ? `Thinking on ${thread.pending.machine}…`
                : `Waiting for ${thread.pending.machine} to pick it up…`}
          </Text>
        </Group>
      )}
      {thread.failed && !thread.pending && (
        <Alert color="red" variant="light" p="xs">
          <Text size="sm">No answer: {thread.failed}</Text>
        </Alert>
      )}
      <div ref={bottom} />
    </Stack>
  );
}

export function ChatPage() {
  const { params, update } = useUrlState();
  const urlProject = params.get('project');
  const threadId = params.get('thread');
  const [project, setProject] = useState<string | null>(urlProject ?? remembered(LAST_PROJECT));
  const [where, setWhere] = useState<ChatWhere>(rememberedWhere);
  const [keyOpen, setKeyOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  const [waiting, setWaiting] = useState(false);
  const { data, error, loading, refresh } = usePolling(`chat:${project ?? ''}`, (signal) => api.chats(project, signal), { intervalMs: waiting ? 3000 : 20_000 });
  const threads = useMemo(() => data?.threads ?? [], [data]);
  const projects = data?.projects ?? [];
  const thread = threads.find((t) => t.id === threadId) ?? null;
  useEffect(() => {
    setWaiting(threads.some((t) => t.pending));
  }, [threads]);

  // No project picked yet: the one with the latest session.
  useEffect(() => {
    if (!project && projects.length) setProject(projects[0]!);
  }, [project, projects]);
  useEffect(() => {
    if (!project) return;
    remember(LAST_PROJECT, project);
    if (project !== urlProject) update({ project });
  }, [project, urlProject, update]);

  const send = async () => {
    const text = draft.trim();
    if (!text || !project || sending) return;
    setSending(true);
    try {
      const res = await api.askChat(project, text, thread?.id, where);
      setDraft('');
      setWaiting(true);
      update({ thread: res.thread.id });
      refresh();
      // In the cloud, this call is what answers; the thread shows it waiting meanwhile.
      if (res.cloud) {
        api
          .answerChatInCloud(project, res.thread.id)
          .catch((e) => notifyError(e, 'The cloud couldn’t answer'))
          .finally(refresh);
      }
    } catch (e) {
      notifyError(e, 'Couldn’t send the question');
    } finally {
      setSending(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  const remove = async (t: ChatThread) => {
    if (!project) return;
    try {
      await api.deleteChat(project, t.id);
      if (t.id === threadId) update({ thread: null });
      refresh();
    } catch (e) {
      notifyError(e, 'Couldn’t delete the chat');
    }
  };

  const projectOptions = [...new Set([...(project ? [project] : []), ...projects])];

  return (
    <>
      <PageHeader title="Chat">
        <Select
          aria-label="Project"
          placeholder="Project"
          data={projectOptions}
          value={project}
          onChange={(v) => {
            if (!v) return;
            setProject(v);
            update({ project: v, thread: null });
          }}
          searchable
          w={240}
        />
        <Button leftSection={<IconPlus size={16} />} variant="light" onClick={() => update({ thread: null })} disabled={!thread}>
          New chat
        </Button>
        <Tooltip label={data?.cloud?.ready ? `Cloud answers run on the key ending in …${data.cloud.hint}` : 'Set an API key to have questions answered in the cloud'}>
          <Button leftSection={<IconKey size={16} />} variant="default" onClick={() => setKeyOpen(true)}>
            Cloud key
          </Button>
        </Tooltip>
      </PageHeader>
      <CloudKeyModal opened={keyOpen} onClose={() => setKeyOpen(false)} cloud={data?.cloud} onSaved={refresh} />
      {error && !data ? (
        <LoadError message={error.message} onRetry={refresh} />
      ) : loading && !data ? (
        <TableSkeleton rows={6} />
      ) : !project ? (
        <EmptyState title="No projects yet">Chat works with a project once one of its sessions reports here.</EmptyState>
      ) : (
        <Grid gutter="md">
          <Grid.Col span={{ base: 12, md: 3 }}>
            <Stack gap={4}>
              {threads.length === 0 && (
                <Text size="sm" c="dimmed">
                  No chats about {project} yet.
                </Text>
              )}
              {threads.map((t) => (
                <Group key={t.id} gap={4} wrap="nowrap">
                  <UnstyledButton
                    onClick={() => update({ thread: t.id })}
                    p="xs"
                    style={{ flex: 1, minWidth: 0, borderRadius: 'var(--mantine-radius-sm)' }}
                    bg={t.id === threadId ? 'var(--mantine-primary-color-light)' : undefined}
                  >
                    <Text size="sm" truncate fw={t.id === threadId ? 600 : 400}>
                      {t.title}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {t.pending ? 'Waiting for an answer…' : ago(t.updatedAt)}
                    </Text>
                  </UnstyledButton>
                  <Tooltip label="Delete this chat">
                    <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`Delete the chat "${t.title}"`} onClick={() => void remove(t)}>
                      <IconTrash size={14} />
                    </ActionIcon>
                  </Tooltip>
                </Group>
              ))}
            </Stack>
          </Grid.Col>
          <Grid.Col span={{ base: 12, md: 9 }}>
            <Paper withBorder radius="md">
              <ScrollArea.Autosize mah="calc(100vh - 300px)" mih={240}>
                <Thread thread={thread} project={project} />
              </ScrollArea.Autosize>
              <Box p="sm" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
                <Group align="flex-end" gap="xs" wrap="nowrap">
                  <Textarea
                    aria-label="Your question"
                    placeholder={thread ? 'Ask a follow-up…' : `Ask about ${project}…`}
                    value={draft}
                    onChange={(e) => setDraft(e.currentTarget.value)}
                    onKeyDown={onKey}
                    autosize
                    minRows={1}
                    maxRows={8}
                    maxLength={4000}
                    disabled={!!thread?.pending}
                    style={{ flex: 1 }}
                  />
                  <ActionIcon size="lg" variant="filled" aria-label="Send" onClick={() => void send()} loading={sending} disabled={!draft.trim() || !!thread?.pending}>
                    <IconSend size={18} />
                  </ActionIcon>
                </Group>
                <Group gap="xs" mt={6} wrap="nowrap" align="flex-start">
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
                  <Text size="xs" c="dimmed" style={{ flex: 1 }}>
                    {WHERE_HELP[where]}
                    {where !== 'pc' && data?.cloud && !data.cloud.ready && (
                      <>
                        {' '}
                        <Anchor size="xs" component="button" onClick={() => setKeyOpen(true)}>
                          <IconCloud size={11} aria-hidden /> The cloud needs a key.
                        </Anchor>
                      </>
                    )}{' '}
                    Enter sends; Shift+Enter starts a new line.
                  </Text>
                </Group>
              </Box>
            </Paper>
          </Grid.Col>
        </Grid>
      )}
    </>
  );
}

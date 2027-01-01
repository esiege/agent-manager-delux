// What a conversation with an agent is drawn with, wherever it is: the Chat tab, the comments on
// tasks, loops and projects, and the messages on a session's page. An answer's tags show as badges, its
// code and quotes have copy buttons, the assets it names show under it, and while it's on its way its
// thinking and steps do.

import { chatTagsIn, type ChatMessage, type ChatRef, type ChatStep } from '@agent-manager-delux/shared';
import { Accordion, Anchor, Badge, Box, Button, Code, Group, Loader, Paper, Stack, Text, Tooltip, Typography } from '@mantine/core';
import { IconArrowDown, IconBulb, IconDownload, IconFile, IconFileSearch, IconLayoutKanban, IconMessageQuestion, IconPencil, IconRobot, IconRocket } from '@tabler/icons-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';
import { assetFileUrl } from '../lib/api';
import { downloadAsset } from '../lib/assetDownload';
import { taskPath } from '../lib/tasks';
import { CodeBlock, QuoteBlock, quotedMarkdown } from './CodeBlock';
import { EffortBadge } from './EffortBadge';
import { LoopTag } from './LoopTag';

const TAG_HREF = '#chat-tag/';
/** The answer's tags as Markdown links the page draws as badges; tags the manager didn't know stay as their words. */
function withTagLinks(text: string, refs: ChatRef[]): string {
  let out = '';
  let at = 0;
  for (const tag of chatTagsIn(text)) {
    out += text.slice(at, tag.start);
    const named = (r: ChatRef) => r.id.toLowerCase() === tag.id.toLowerCase() || r.label.toLowerCase() === tag.id.toLowerCase();
    const ref = refs.find((r) => r.kind === tag.kind && named(r));
    const label = (tag.label ?? ref?.label ?? tag.id).replace(/[[\]]/g, '');
    out += ref ? `[${label}](${TAG_HREF}${refs.indexOf(ref)})` : label;
    at = tag.end;
  }
  return out + text.slice(at);
}

/** Markdown with the links `withTagLinks` made put back to their words. */
const withoutTagLinks = (text: string): string => text.replace(/\[([^[\]]*)\]\(#chat-tag\/\d+\)/g, '$1');

function ChatTag({ chip, project, children }: { chip: ChatRef; project: string; children: ReactNode }) {
  const tip = [chip.detail, chip.status].filter(Boolean).join(' · ') || chip.label;
  const badge = (to: string, color: string, icon: ReactNode) => (
    <Tooltip label={tip} multiline maw={320}>
      <Badge
        component={Link}
        to={to}
        size="sm"
        variant="light"
        color={color}
        tt="none"
        leftSection={icon}
        maw="100%"
        style={{ cursor: 'pointer', verticalAlign: 'middle' }}
      >
        {children}
      </Badge>
    </Tooltip>
  );
  switch (chip.kind) {
    case 'task':
      return (
        // With its effort, the two are halves of one pill.
        <span className={chip.points ? 'am-task-pill' : undefined}>
          {badge(taskPath(project, chip.id), 'blue', <IconLayoutKanban size={11} aria-hidden />)}
          {chip.points && <EffortBadge points={chip.points} />}
        </span>
      );
    case 'agent':
      return badge(`/agents/detail?${new URLSearchParams({ id: chip.id })}`, 'teal', <IconRobot size={11} aria-hidden />);
    case 'feedback':
      return badge(`/feedback?${new URLSearchParams({ id: chip.id })}`, 'orange', <IconMessageQuestion size={11} aria-hidden />);
    case 'asset':
      return badge('/assets', 'grape', <IconFile size={11} aria-hidden />);
    case 'release':
      return badge(`/releases?${new URLSearchParams({ id: chip.id })}`, 'green', <IconRocket size={11} aria-hidden />);
    case 'loop':
      return <LoopTag loop={{ id: chip.id, name: chip.label, project }} label={String(children)} tip={tip} />;
  }
}

export function Answer({ message, project }: { message: Pick<ChatMessage, 'text' | 'refs'>; project: string }) {
  const refs = message.refs ?? [];
  const text = useMemo(() => withTagLinks(message.text, refs), [message.text, refs]);
  // Kept between renders, so a button that says "Copied" isn't replaced by a new one.
  const quote = useMemo(
    () =>
      function Quote({ node, children }: { node?: unknown; children?: ReactNode }) {
        return <QuoteBlock value={withoutTagLinks(quotedMarkdown(text, node))}>{children}</QuoteBlock>;
      },
    [text],
  );
  return (
    <Typography className="am-markdown" fz="sm">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          pre: CodeBlock,
          blockquote: quote,
          // A wide table scrolls sideways on its own, with columns wide enough to read.
          table: ({ children }) => (
            <div className="am-chat-table">
              <table>{children}</table>
            </div>
          ),
          a: ({ href, children }) => {
            if (href?.startsWith(TAG_HREF)) {
              const chip = refs[Number(href.slice(TAG_HREF.length))];
              if (chip)
                return (
                  <ChatTag chip={chip} project={project}>
                    {children}
                  </ChatTag>
                );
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
      <AssetPreviews refs={refs} />
    </Typography>
  );
}

/** The assets an answer names, under it: the picture, a player for sound and video, or a download for anything else. */
function AssetPreviews({ refs }: { refs: ChatRef[] }) {
  const assets = refs.filter((r) => r.kind === 'asset').slice(0, 6);
  if (!assets.length) return null;
  return (
    <Stack gap="xs" mt="xs">
      {assets.map((a) => {
        const src = assetFileUrl(a.id);
        return (
          <Box key={a.id}>
            {a.media === 'image' ? (
              <Anchor href={src} target="_blank" rel="noreferrer">
                <img src={src} alt={a.label} loading="lazy" style={{ maxWidth: '100%', maxHeight: 360, borderRadius: 6, display: 'block' }} />
              </Anchor>
            ) : a.media === 'video' ? (
              <video
                src={src}
                controls
                preload="metadata"
                playsInline
                style={{ maxWidth: '100%', maxHeight: 360, borderRadius: 6, background: '#000', display: 'block' }}
              />
            ) : a.media === 'audio' ? (
              <audio src={src} controls preload="none" style={{ width: '100%', maxWidth: 420, display: 'block' }} />
            ) : null}
            <Group gap={6} mt={2}>
              <Text size="xs" c="dimmed">
                {a.label}
                {a.status ? ` · ${a.status}` : ''}
              </Text>
              <Anchor component="button" type="button" onClick={() => void downloadAsset(a.id, a.label)} size="xs" aria-label={`Download ${a.label}`}>
                <IconDownload size={12} aria-hidden />
              </Anchor>
            </Group>
          </Box>
        );
      })}
    </Stack>
  );
}

/** A message's text to copy: its tags as the names they show as. */
export function plainChatText(message: Pick<ChatMessage, 'text' | 'refs'>): string {
  const refs = message.refs ?? [];
  return message.text.replace(/\[\[(\w+):([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (_all, kind: string, id: string, label?: string) => {
    if (label) return label;
    const ref = refs.find((r) => r.kind === kind && r.id.toLowerCase() === id.toLowerCase());
    return ref ? (ref.kind === 'task' ? ref.id : ref.label) : id;
  });
}

/** An answer being written: the words so far, what's happening, and its thinking and steps. */
export function AnswerSoFar({ text, status, steps, project }: { text: string; status: string; steps: ChatStep[]; project: string }) {
  // One bar, closed until the person opens it, so nothing around it moves while the session works. Its steps are inside.
  const bar = (
    <Accordion chevronPosition="left" variant="separated" radius="md" className="am-chat-working">
      <Accordion.Item value="steps">
        <Accordion.Control disabled={!steps.length}>
          <Group gap="xs" wrap="nowrap" miw={0}>
            <Loader size="xs" type="dots" />
            <Text size="sm" c="dimmed" truncate role="status">
              {status}
            </Text>
          </Group>
        </Accordion.Control>
        <Accordion.Panel>
          <Steps steps={steps} />
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
  return (
    <Stack gap={4}>
      {text && (
        <Group justify="flex-start" wrap="nowrap" gap={4}>
          <Paper px="md" py="xs" radius="lg" className="am-chat-bubble" bg="var(--mantine-color-default-hover)" style={{ overflowWrap: 'anywhere' }}>
            <Answer message={{ text }} project={project} />
          </Paper>
        </Group>
      )}
      {bar}
    </Stack>
  );
}

const STEP_ICON: Record<ChatStep['kind'], typeof IconBulb> = { thinking: IconBulb, tool: IconFileSearch, note: IconPencil };

/** What the session did on the way, a row a step: open one to see what it thought, read or found. */
function Steps({ steps }: { steps: ChatStep[] }) {
  // Kept by step number, so a row stays open as more steps come.
  const [open, setOpen] = useState<string[]>([]);
  if (!steps.length) return null;
  const last = steps.at(-1)!.n;
  return (
    <Accordion multiple value={open} onChange={setOpen} chevronPosition="left" variant="separated" radius="md" className="am-chat-steps">
      {steps.map((st) => {
        const Icon = STEP_ICON[st.kind];
        const running = st.n === last && (st.kind === 'thinking' || (st.kind === 'tool' && st.result == null));
        const first = st.detail.split('\n')[0] ?? '';
        return (
          <Accordion.Item key={st.n} value={String(st.n)}>
            <Accordion.Control py={2}>
              <Group gap={6} wrap="nowrap" miw={0}>
                <Icon size={14} aria-hidden style={{ flexShrink: 0 }} />
                <Text size="xs" fw={500} truncate style={{ flexShrink: st.kind === 'tool' ? 1 : 0 }}>
                  {st.title}
                </Text>
                {st.kind !== 'tool' && first && (
                  <Text size="xs" c="dimmed" truncate>
                    {first}
                  </Text>
                )}
                {running && <Loader size={10} type="dots" />}
              </Group>
            </Accordion.Control>
            <Accordion.Panel>
              {st.brief ? (
                // A working session says only what each tool was for.
                <Text size="xs" c="dimmed">
                  {st.result == null ? 'Still going…' : 'Done.'}
                </Text>
              ) : st.kind === 'tool' ? (
                <Stack gap={4}>
                  <Code block fz="xs">
                    {st.detail || '(nothing)'}
                  </Code>
                  <Text size="xs" c="dimmed">
                    {st.result == null ? 'Waiting for it…' : 'What it found:'}
                  </Text>
                  {st.result != null && (
                    <Code block fz="xs" style={{ maxHeight: 240, overflow: 'auto' }}>
                      {st.result || '(nothing)'}
                    </Code>
                  )}
                </Stack>
              ) : (
                <Text size="xs" style={{ whiteSpace: 'pre-wrap' }}>
                  {st.detail || (running ? 'Thinking…' : '(no summary)')}
                </Text>
              )}
            </Accordion.Panel>
          </Accordion.Item>
        );
      })}
    </Accordion>
  );
}

/** How far from the end, in pixels, the "Latest" button shows. */
const AWAY_PX = 120;

/**
 * The open chat's messages, scrolling on their own. It goes to the end when a chat opens and when the person
 * sends something, and otherwise stays where they are reading: an answer being written and the
 * polls never move it. "Latest" goes to the end.
 */
export function ThreadScroll({ id, sent, children }: { id: string | null; sent: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const last = useRef<{ id: string | null; sent: number } | null>(null);
  const [away, setAway] = useState(false);
  // Only this box scrolls: scrollIntoView would move the page too.
  const toEnd = () => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  };
  const look = () => {
    const b = box.current;
    if (b) setAway(b.scrollHeight - b.scrollTop - b.clientHeight > AWAY_PX);
  };
  useLayoutEffect(() => {
    const was = last.current;
    last.current = { id, sent };
    if (!was || was.id !== id || sent > was.sent) toEnd();
  }, [id, sent]);
  useEffect(() => {
    const sizes = new ResizeObserver(look);
    sizes.observe(box.current!);
    sizes.observe(content.current!);
    return () => sizes.disconnect();
  }, []);
  return (
    <div className="am-chat-scroll-wrap">
      <div ref={box} className="am-chat-scroll" onScroll={look}>
        <div ref={content}>{children}</div>
      </div>
      {away && (
        <Button
          className="am-chat-latest"
          size="compact-sm"
          radius="xl"
          variant="default"
          leftSection={<IconArrowDown size={14} aria-hidden />}
          onClick={toEnd}
        >
          Latest
        </Button>
      )}
    </div>
  );
}


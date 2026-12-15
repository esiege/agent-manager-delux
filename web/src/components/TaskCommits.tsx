// A task's commits on its page: every commit whose subject names it (the PC sends them after each
// commit or run's end), the ones that change code, config or content marked apart from notes-only
// ones, each with the files it changed and its lines added and taken out.

import type { TaskCommit } from '@agent-manager-delux/shared';
import { Anchor, Badge, Box, Code, Group, Paper, SegmentedControl, Stack, Text, Title, UnstyledButton } from '@mantine/core';
import { IconChevronDown, IconChevronRight, IconGitCommit } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { RelativeTime } from './Time';

/** Rows shown before "Show all". */
const FIRST_ROWS = 30;

type Show = 'code' | 'all';

const lines = (n: number | null) => (n === null ? 'bin' : String(n));

function Lines({ added, removed }: { added: number | null; removed: number | null }) {
  return (
    <Text span size="xs" ff="monospace" style={{ whiteSpace: 'nowrap' }}>
      <Text span inherit c="teal">
        +{lines(added)}
      </Text>{' '}
      <Text span inherit c="red">
        −{lines(removed)}
      </Text>
    </Text>
  );
}

function CommitRow({ commit, open, onToggle }: { commit: TaskCommit; open: boolean; onToggle: () => void }) {
  const sha = commit.sha.slice(0, 7);
  const more = commit.fileCount - commit.files.length;
  return (
    <Box className="am-task-commit" data-code={commit.code || undefined}>
      <Group gap={8} wrap="nowrap" align="flex-start">
        <UnstyledButton onClick={onToggle} aria-label={open ? `Hide ${sha}'s files` : `Show ${sha}'s files`} aria-expanded={open} mt={2}>
          {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        </UnstyledButton>
        <Badge size="xs" radius="sm" variant={commit.code ? 'filled' : 'light'} color={commit.code ? 'teal' : 'gray'} style={{ flexShrink: 0 }} mt={2}>
          {commit.code ? 'Code' : 'Notes'}
        </Badge>
        <Box style={{ minWidth: 0, flex: 1 }}>
          <Text size="sm" c={commit.code ? undefined : 'dimmed'} style={{ overflowWrap: 'anywhere' }}>
            {commit.subject || '(no subject)'}
          </Text>
          <Group gap={8} wrap="wrap">
            {commit.url ? (
              <Anchor href={commit.url} target="_blank" rel="noreferrer" size="xs">
                <Code fz="xs">{sha}</Code>
              </Anchor>
            ) : (
              <Code fz="xs">{sha}</Code>
            )}
            <RelativeTime iso={commit.at} size="xs" c="dimmed" />
            <Text span size="xs" c="dimmed">
              {commit.fileCount} file{commit.fileCount === 1 ? '' : 's'}
            </Text>
            <Lines added={commit.added} removed={commit.removed} />
          </Group>
          {open && (
            <Stack gap={2} mt={6}>
              {commit.files.map((f) => (
                <Group key={f.path} gap={8} wrap="nowrap">
                  <Lines added={f.added} removed={f.removed} />
                  <Text size="xs" ff="monospace" c="dimmed" truncate title={f.path}>
                    {f.path}
                  </Text>
                </Group>
              ))}
              {more > 0 && (
                <Text size="xs" c="dimmed">
                  and {more} more file{more === 1 ? '' : 's'}
                  {commit.url ? ': the commit link has them all' : ''}
                </Text>
              )}
            </Stack>
          )}
        </Box>
      </Group>
    </Box>
  );
}

export function TaskCommits({ commits, taskKey }: { commits: readonly TaskCommit[]; taskKey: string }) {
  const code = commits.filter((c) => c.code).length;
  const [show, setShow] = useState<Show>(code ? 'code' : 'all');
  const [all, setAll] = useState(false);
  /** Commits whose files are shown: those that change code start open. */
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  useEffect(() => {
    setShow(code ? 'code' : 'all');
    setAll(false);
    setToggled(new Set());
  }, [taskKey]); // eslint-disable-line react-hooks/exhaustive-deps -- a new task starts fresh; new commits keep the reader's choice

  const listed = show === 'code' ? commits.filter((c) => c.code) : commits;
  const rows = all ? listed : listed.slice(0, FIRST_ROWS);
  const toggle = (sha: string) =>
    setToggled((s) => {
      const next = new Set(s);
      if (next.has(sha)) next.delete(sha);
      else next.add(sha);
      return next;
    });

  return (
    <Paper withBorder radius="md" p="md">
      <Group justify="space-between" mb="xs" wrap="wrap" gap="xs">
        <Group gap={6} wrap="nowrap">
          <IconGitCommit size={16} />
          <Title order={2} size="h6">
            Commits
          </Title>
          <Text size="xs" c="dimmed">
            {commits.length} · {code ? `${code} change${code === 1 ? 's' : ''} code` : 'none changes code yet'}
          </Text>
        </Group>
        {code > 0 && code < commits.length && (
          <SegmentedControl
            size="xs"
            value={show}
            onChange={(v) => {
              setShow(v as Show);
              setAll(false);
            }}
            data={[
              { value: 'code', label: `Code changes (${code})` },
              { value: 'all', label: `All (${commits.length})` },
            ]}
            aria-label="Which commits"
          />
        )}
      </Group>
      {!code && (
        <Text size="xs" c="dimmed" mb="xs">
          Every commit naming {taskKey} so far changed only notes (Markdown, docs or task files).
        </Text>
      )}
      <Stack gap="sm">
        {rows.map((c) => (
          <CommitRow key={c.sha} commit={c} open={c.code !== toggled.has(c.sha)} onToggle={() => toggle(c.sha)} />
        ))}
      </Stack>
      {listed.length > rows.length && (
        <Anchor component="button" type="button" size="xs" mt="sm" onClick={() => setAll(true)}>
          Show all {listed.length}
        </Anchor>
      )}
    </Paper>
  );
}

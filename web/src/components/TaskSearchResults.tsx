// What a search on the Tasks board found away from the board: in other projects, or in this one
// outside the period picked. With how many are on the board, and a plain "nothing anywhere" when no
// task in any project has the words, so a search never leaves you wondering where else to look.

import { TASK_STATUS_LABEL, type TaskSearchHit, type TaskSummary } from '@agent-manager-delux/shared';
import { Anchor, Badge, Button, Code, Group, Highlight, Loader, Paper, Stack, Text, UnstyledButton } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { useState } from 'react';
import { plural } from '../lib/labels';
import { TASK_COLOR } from '../lib/tasks';

/** Rows shown before "Show all". */
const SHOWN = 12;

export function TaskSearchResults({
  search,
  words,
  onBoard,
  dropped,
  onShowDropped,
  elsewhere,
  project,
  hits,
  loading,
  failed,
  truncated,
  onOpen,
}: {
  search: string;
  /** The words, for marking them. */
  words: string[];
  /** Matches on the board as it shows now. */
  onBoard: number;
  /** Matches left off it because they were dropped and "Show dropped" is off. */
  dropped: number;
  onShowDropped: () => void;
  /** Matches not on it: other projects, or this one outside the period. */
  elsewhere: TaskSummary[];
  /** The board's project. */
  project: string | null;
  hits: Map<string, TaskSearchHit>;
  loading: boolean;
  failed: boolean;
  truncated: boolean;
  onOpen: (t: TaskSummary) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? elsewhere : elsewhere.slice(0, SHOWN);
  const here = (t: TaskSummary) => t.project.trim().toLowerCase() === (project ?? '').trim().toLowerCase();
  const other = elsewhere.filter((t) => !here(t));
  const otherProjects = new Set(other.map((t) => t.project)).size;
  const outside = elsewhere.length - other.length;
  const more = [
    other.length ? `${other.length} in ${plural(otherProjects, 'other project')}` : '',
    outside ? `${outside} in this project outside the period` : '',
  ].filter(Boolean);
  const none = !loading && onBoard === 0 && dropped === 0 && elsewhere.length === 0;
  return (
    <Paper withBorder radius="md" p="sm" mb="md" className="am-task-search">
      <Group gap={8} wrap="nowrap" align="center">
        <IconSearch size={16} aria-hidden />
        <Text size="sm">
          {none ? (
            <>
              No task in any project has “{search}” in its key, title, sprint, note or description.
              <Text span size="sm" c="dimmed">
                {' '}
                A task kept only in a loop's files isn't here until it's imported.
              </Text>
            </>
          ) : (
            <>
              {plural(onBoard, 'match', 'matches')} on this board
              {more.length > 0 && `; ${more.join(' and ')}`}
              {truncated && ' (the first 300 with descriptions)'}
              {dropped > 0 && (
                <>
                  {' · '}
                  <Anchor component="button" type="button" size="sm" onClick={onShowDropped}>
                    Show {dropped} dropped
                  </Anchor>
                </>
              )}
            </>
          )}
        </Text>
        {loading && (
          <Group gap={6} wrap="nowrap">
            <Loader size={12} />
            <Text size="xs" c="dimmed">
              Searching descriptions…
            </Text>
          </Group>
        )}
        {failed && (
          <Text size="xs" c="red">
            Couldn't search the descriptions: keys, titles, sprints and notes only
          </Text>
        )}
      </Group>
      {shown.length > 0 && (
        <Stack gap={2} mt={8}>
          {shown.map((t) => {
            const hit = hits.get(t.id);
            return (
              <UnstyledButton key={t.id} className="am-task-search-row" onClick={() => onOpen(t)} aria-label={`Open ${t.key} in ${t.project}: ${t.title}`}>
                <Group gap={8} wrap="nowrap" align="baseline">
                  <Text size="xs" c="dimmed" w={150} truncate style={{ flexShrink: 0 }}>
                    {here(t) ? 'Outside the period' : t.project}
                  </Text>
                  <Code style={{ flexShrink: 0 }}>{t.key}</Code>
                  <Badge size="xs" variant="light" color={TASK_COLOR[t.status]} style={{ flexShrink: 0 }}>
                    {TASK_STATUS_LABEL[t.status]}
                  </Badge>
                  <Stack gap={0} style={{ minWidth: 0 }}>
                    <Highlight highlight={words} size="sm" truncate>
                      {t.title}
                    </Highlight>
                    {hit?.snippet && (
                      <Highlight highlight={words} size="xs" c="dimmed" lineClamp={1}>
                        {hit.snippet}
                      </Highlight>
                    )}
                  </Stack>
                </Group>
              </UnstyledButton>
            );
          })}
          {elsewhere.length > SHOWN && (
            <Button variant="subtle" size="xs" onClick={() => setAll((a) => !a)} style={{ alignSelf: 'flex-start' }}>
              {all ? 'Show fewer' : `Show all ${elsewhere.length}`}
            </Button>
          )}
        </Stack>
      )}
    </Paper>
  );
}

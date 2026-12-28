// The Token usage subtab's By story and Per effort point views. The numbers are worked out in
// lib/tokenStories.ts; the tables look like the ones beside them in TokenUsage.tsx.

import { BarChart } from '@mantine/charts';
import { TASK_STATUS_LABEL, sliceTokens, type TaskSummary, type TokenDimension, type TokenItem, type TokenSlice } from '@agent-manager-delux/shared';
import { Anchor, Button, Select, SimpleGrid, Stack, Table, Text, TextInput, Tooltip } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { formatCount } from '../lib/reporting';
import { BUCKET_TEXT, type TaskBucket } from '../lib/taskMetrics';
import { taskPath } from '../lib/tasks';
import { pointsReport, storyTokens, type StoryTokens } from '../lib/tokenStories';
import { SortTh, useTableSort, type TableSort } from './SortTh';
import { DIMENSION_OPTIONS, Name, Panel, Share, Tile, orDash, useOpen } from './TokenUsageParts';

const ROWS = 25;
const count = (n: number | null) => (n === null ? '–' : formatCount(n));

function Head({ tip, sort, col, children }: { tip?: string; sort: TableSort<string>; col: string; children: ReactNode }) {
  return (
    <SortTh sort={sort} col={col} ta="right">
      {tip ? (
        <Tooltip label={tip} multiline maw={300} openDelay={300}>
          <span style={{ textDecoration: 'underline dotted', textUnderlineOffset: 3 }}>{children}</span>
        </Tooltip>
      ) : (
        children
      )}
    </SortTh>
  );
}

function PartRow({ part, whole }: { part: TokenSlice; whole: number }) {
  return (
    <Table.Tr>
      <Table.Td colSpan={4}>
        <Name depth={1} open={null} tip={part.label.length > 55 ? part.label : undefined}>
          {part.label}
        </Name>
      </Table.Td>
      <Table.Td>
        <Share part={part.tokens} whole={whole} />
      </Table.Td>
      <Table.Td ta="right">{formatCount(part.tokens)}</Table.Td>
      <Table.Td />
      <Table.Td ta="right">{orDash(part.output)}</Table.Td>
      <Table.Td ta="right">{orDash(part.reports)}</Table.Td>
      <Table.Td />
      <Table.Td ta="right" c="dimmed">
        {orDash(part.cacheReads)}
      </Table.Td>
    </Table.Tr>
  );
}

export function StoriesView({
  items,
  tasks,
  since,
  then,
  onThen,
}: {
  items: readonly TokenItem[];
  tasks: readonly TaskSummary[];
  since: number;
  then: TokenDimension;
  onThen: (id: string | null) => void;
}) {
  const stories = useMemo(() => storyTokens(items, tasks, since), [items, tasks, since]);
  const whole = useMemo(() => stories.reduce((n, s) => n + s.tokens, 0), [stories]);
  const [find, setFind] = useState('');
  const [all, setAll] = useState(false);
  const { open, toggle } = useOpen();
  const words = find.trim().toLowerCase();
  const found = useMemo(() => (words ? stories.filter((s) => `${s.label} ${s.project}`.toLowerCase().includes(words)) : stories), [stories, words]);
  const { rows, sort } = useTableSort(found, {
    story: (s: StoryTokens) => s.label,
    project: (s: StoryTokens) => s.project,
    status: (s: StoryTokens) => (s.task ? TASK_STATUS_LABEL[s.task.status] : null),
    points: (s: StoryTokens) => s.task?.points ?? null,
    tokens: (s: StoryTokens) => s.tokens,
    perPoint: (s: StoryTokens) => s.perPoint,
    output: (s: StoryTokens) => s.output,
    reports: (s: StoryTokens) => s.reports,
    sessions: (s: StoryTokens) => s.sessions,
    reads: (s: StoryTokens) => s.cacheReads,
  });
  const shown = all ? rows : rows.slice(0, ROWS);
  return (
    <Panel
      title="Tokens by story"
      description={`Every token under the story its session was on, sub-agents included. A story that starts with a task's key has the task's points. Open one to split it by ${then.label.toLowerCase()}.`}
      side={
        <>
          <TextInput
            label="Find"
            size="xs"
            w={190}
            placeholder="Story or project"
            leftSection={<IconSearch size={14} />}
            value={find}
            onChange={(e) => setFind(e.currentTarget.value)}
          />
          <Select
            label="Split each by"
            size="xs"
            w={170}
            data={DIMENSION_OPTIONS.filter((d) => d.value !== 'story')}
            value={then.id}
            allowDeselect={false}
            searchable
            onChange={onThen}
          />
        </>
      }
    >
      <Table.ScrollContainer minWidth={1080} type="native">
        <Table fz="sm" verticalSpacing={4} highlightOnHover aria-label="Tokens by story">
          <Table.Thead>
            <Table.Tr>
              <SortTh sort={sort} col="story">
                Story
              </SortTh>
              <SortTh sort={sort} col="project">
                Project
              </SortTh>
              <SortTh sort={sort} col="status">
                Status
              </SortTh>
              <Head sort={sort} col="points">
                Points
              </Head>
              <SortTh sort={sort} col="tokens">
                Share
              </SortTh>
              <Head sort={sort} col="tokens">
                Tokens
              </Head>
              <Head
                sort={sort}
                col="perPoint"
                tip="Its tokens in this period over its points. A star: work on it began before the period, so it took more than this."
              >
                Per point
              </Head>
              <Head sort={sort} col="output">
                Written
              </Head>
              <Head sort={sort} col="reports" tip="Requests from the prompt to the end, and sub-agents.">
                Reports
              </Head>
              <Head sort={sort} col="sessions">
                Sessions
              </Head>
              <Head sort={sort} col="reads">
                Cache reads
              </Head>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
            {shown.map((s) => (
              <Fragment key={s.id}>
                <Table.Tr>
                  <Table.Td>
                    <Name depth={0} open={open.has(s.id)} onToggle={() => toggle(s.id)} tip={s.label.length > 50 ? s.label : undefined}>
                      {s.label}
                    </Name>
                  </Table.Td>
                  <Table.Td>{s.project}</Table.Td>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}>
                    {s.task ? (
                      <Anchor component={Link} to={taskPath(s.task.project, s.task.key)} size="sm">
                        {TASK_STATUS_LABEL[s.task.status]}
                      </Anchor>
                    ) : (
                      '–'
                    )}
                  </Table.Td>
                  <Table.Td ta="right">{s.task?.points ?? '–'}</Table.Td>
                  <Table.Td>
                    <Share part={s.tokens} whole={whole} />
                  </Table.Td>
                  <Table.Td ta="right">{formatCount(s.tokens)}</Table.Td>
                  <Table.Td ta="right">
                    {count(s.perPoint)}
                    {s.perPoint !== null && s.partial ? '*' : ''}
                  </Table.Td>
                  <Table.Td ta="right">{orDash(s.output)}</Table.Td>
                  <Table.Td ta="right">{orDash(s.reports)}</Table.Td>
                  <Table.Td ta="right">{s.sessions}</Table.Td>
                  <Table.Td ta="right" c="dimmed">
                    {orDash(s.cacheReads)}
                  </Table.Td>
                </Table.Tr>
                {open.has(s.id) && sliceTokens(s.items, then).map((p) => <PartRow key={p.key} part={p} whole={s.tokens} />)}
              </Fragment>
            ))}
            {rows.length === 0 && (
              <Table.Tr>
                <Table.Td colSpan={11}>
                  <Text size="sm" c="dimmed" ta="center" py="md">
                    {words ? 'No story matches.' : 'No tokens in this period.'}
                  </Text>
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {rows.length > ROWS && (
        <Button size="compact-sm" variant="subtle" mt="xs" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </Button>
      )}
    </Panel>
  );
}

const slotLabel = (key: string, bucket: TaskBucket) => {
  const [day, time] = key.split('T');
  if (time) return bucket === 'hour' ? `${time}:00` : time;
  const [y, m, d] = day!.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

export function PointsView({
  items,
  tasks,
  since,
  now,
  project,
  bucket,
  period,
}: {
  items: readonly TokenItem[];
  tasks: readonly TaskSummary[];
  since: number;
  now: number;
  project: string | null;
  bucket: TaskBucket;
  period: string;
}) {
  const report = useMemo(
    () => pointsReport(storyTokens(items, tasks, since), tasks, { since, now, project, bucket }),
    [items, tasks, since, now, project, bucket],
  );
  const { total } = report;
  const { rows, sort } = useTableSort(report.projects, {
    project: (p) => p.project,
    tokens: (p) => p.tokens,
    points: (p) => p.points,
    done: (p) => p.done,
    perPoint: (p) => p.perPoint,
    own: (p) => p.ownPerPoint,
  });
  const chart = report.trend.map((t) => ({ at: slotLabel(t.key, bucket), perPoint: t.perPoint === null ? null : Math.round(t.perPoint) }));
  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 2, md: 4 }} spacing="sm">
        <Tile
          label="Tokens per point"
          value={count(total.perPoint)}
          note={`all ${project ? "the project's" : "the projects'"} tokens over the points finished`}
        />
        <Tile
          label="On the tasks themselves"
          value={count(total.ownPerPoint)}
          note={
            total.measured ? `tokens per point of the ${total.measured} finished tasks whose stories name them` : 'no finished task has a story that names it'
          }
        />
        <Tile
          label="Points finished"
          value={total.points.toLocaleString()}
          note={`${total.done} tasks${total.noPoints ? `, ${total.noPoints} of them with no points` : ''}`}
        />
        <Tile label="Tokens" value={formatCount(total.tokens)} note="cache reads left out" />
      </SimpleGrid>

      <Panel
        title="Tokens per point over time"
        description={`Each ${BUCKET_TEXT[bucket]}'s tokens over the points finished in it. No bar means no points were finished then. Work often finishes later than its tokens were used, so go by the longer run.`}
      >
        {total.points ? (
          <BarChart
            h={220}
            data={chart}
            dataKey="at"
            series={[{ name: 'perPoint', label: 'Tokens per point', color: 'var(--am-series-1)' }]}
            valueFormatter={formatCount}
            gridAxis="x"
            maxBarWidth={24}
            strokeDasharray="0"
            tooltipAnimationDuration={120}
            barProps={{ radius: [4, 4, 0, 0] }}
          />
        ) : (
          <Text size="sm" c="dimmed" ta="center" py="lg">
            No points were finished in the last {period}. Pick a longer period, or give tasks points on the Tasks tab.
          </Text>
        )}
      </Panel>

      <Panel
        title="By project"
        description="Tokens per point counts everything the project used: its tasks, and the planning, reviews, idle runs and unfinished work around them. A big gap to the tasks themselves is work outside the finished tasks."
      >
        <Table.ScrollContainer minWidth={680} type="native">
          <Table fz="sm" verticalSpacing={4} highlightOnHover aria-label="Tokens per point by project">
            <Table.Thead>
              <Table.Tr>
                <SortTh sort={sort} col="project">
                  Project
                </SortTh>
                <Head sort={sort} col="perPoint">
                  Tokens per point
                </Head>
                <Head sort={sort} col="own" tip="Only the tokens of finished tasks whose stories name them, over those tasks' points.">
                  On the tasks themselves
                </Head>
                <Head sort={sort} col="points">
                  Points finished
                </Head>
                <Head sort={sort} col="done">
                  Tasks finished
                </Head>
                <Head sort={sort} col="tokens">
                  Tokens
                </Head>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
              {rows.map((p) => (
                <Table.Tr key={p.project}>
                  <Table.Td fw={500} style={{ whiteSpace: 'nowrap' }}>{p.project}</Table.Td>
                  <Table.Td ta="right" fw={600}>
                    {count(p.perPoint)}
                  </Table.Td>
                  <Table.Td ta="right">{count(p.ownPerPoint)}</Table.Td>
                  <Table.Td ta="right">{p.points ? p.points.toLocaleString() : '–'}</Table.Td>
                  <Table.Td ta="right">{p.done || '–'}</Table.Td>
                  <Table.Td ta="right">{orDash(p.tokens)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </Panel>

      {report.sizes.length > 0 && (
        <Panel
          title="By size of the task"
          description="Finished tasks whose stories name them. Shows whether small or big tasks take more tokens for their points."
        >
          <Table.ScrollContainer minWidth={420} type="native">
            <Table fz="sm" verticalSpacing={4} maw={640} aria-label="Tokens per point by size of the task">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Points</Table.Th>
                  <Table.Th ta="right">Tasks</Table.Th>
                  <Table.Th ta="right">Tokens a task</Table.Th>
                  <Table.Th ta="right">Tokens per point</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
                {report.sizes.map((s) => (
                  <Table.Tr key={s.points}>
                    <Table.Td>{s.points}</Table.Td>
                    <Table.Td ta="right">{s.tasks}</Table.Td>
                    <Table.Td ta="right">{formatCount(s.tokens / s.tasks)}</Table.Td>
                    <Table.Td ta="right">{formatCount(s.tokens / (s.tasks * s.points))}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Panel>
      )}
    </Stack>
  );
}

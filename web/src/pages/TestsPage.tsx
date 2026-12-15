// The Tests tab: every test run an agent made, newest first. agentctl picks them out of the
// sessions' transcripts (the command that ran a test runner and the summary it printed), so nothing
// needs setting up. At the top, each project's latest run: is it green now?

import type { TestRun, TestRunsResponse } from '@agent-manager-delux/shared';
import { Anchor, Badge, Code, Group, Paper, SegmentedControl, Select, SimpleGrid, Stack, Switch, Table, Text, Tooltip } from '@mantine/core';
import { IconChevronDown, IconChevronRight, IconCircleCheck, IconCircleX } from '@tabler/icons-react';
import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { api } from '../lib/api';
import { formatAbsolute } from '../lib/time';
import { useUrlState } from '../lib/urlState';
import { usePolling } from '../lib/usePolling';

const WINDOWS = [
  { value: '1', label: 'Today' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
];

const NO_RUNS: TestRun[] = [];
const NO_PROJECT = '(no project)';

function duration(ms: number | null): string {
  if (ms === null) return '–';
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(s < 10 ? 1 : 0)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

function Outcome({ run }: { run: TestRun }) {
  return run.outcome === 'passed' ? (
    <Badge color="green" variant="light" leftSection={<IconCircleCheck size={12} />}>
      Passed
    </Badge>
  ) : (
    <Badge color="red" variant="light" leftSection={<IconCircleX size={12} />}>
      Failed
    </Badge>
  );
}

function Counts({ run }: { run: TestRun }) {
  const parts: { n: number; label: string; color?: string }[] = [];
  if (run.passed !== null) parts.push({ n: run.passed, label: 'passed', color: 'green' });
  if (run.failed) parts.push({ n: run.failed, label: 'failed', color: 'red' });
  if (run.skipped) parts.push({ n: run.skipped, label: 'skipped' });
  if (!parts.length) return <Text size="sm" c="dimmed">–</Text>;
  return (
    <Text size="sm" style={{ whiteSpace: 'nowrap' }}>
      {parts.map((p, i) => (
        <Fragment key={p.label}>
          {i > 0 && ' · '}
          <Text span fw={600} c={p.color}>
            {p.n}
          </Text>{' '}
          {p.label}
        </Fragment>
      ))}
    </Text>
  );
}

/** Who ran it: the agent (a link to its page), and the loop when a loop's run did. */
function Who({ run }: { run: TestRun }) {
  const agent = run.agentId.startsWith('script/') ? (
    <Text span size="sm">
      a script on {run.machine}
    </Text>
  ) : (
    <Anchor component={Link} to={`/agents/detail?id=${encodeURIComponent(run.sessionId)}`} size="sm" onClick={(e) => e.stopPropagation()}>
      {run.agentName}
    </Anchor>
  );
  return (
    <Stack gap={0}>
      {agent}
      {run.loop && (
        <Text size="xs" c="dimmed">
          {run.loop}
        </Text>
      )}
    </Stack>
  );
}

interface ProjectSummary {
  project: string;
  latest: TestRun;
  runs: number;
  failedRuns: number;
}

function summarize(runs: TestRun[]): ProjectSummary[] {
  const by = new Map<string, ProjectSummary>();
  for (const run of runs) {
    const project = run.project ?? NO_PROJECT;
    const s = by.get(project);
    // Runs come newest first: the first one seen is the latest.
    if (!s) by.set(project, { project, latest: run, runs: 1, failedRuns: run.outcome === 'failed' ? 1 : 0 });
    else {
      s.runs++;
      if (run.outcome === 'failed') s.failedRuns++;
    }
  }
  return [...by.values()].sort((a, b) => b.latest.at.localeCompare(a.latest.at));
}

function ProjectCards({ summaries, onPick }: { summaries: ProjectSummary[]; onPick: (project: string) => void }) {
  return (
    <SimpleGrid cols={{ base: 1, xs: 2, md: 3, xl: 4 }} spacing="sm" mb="md">
      {summaries.map((s) => {
        const green = s.latest.outcome === 'passed';
        return (
          <Paper
            key={s.project}
            withBorder
            radius="md"
            p="sm"
            style={{ cursor: 'pointer', borderLeft: `4px solid var(--mantine-color-${green ? 'green' : 'red'}-6)` }}
            onClick={() => onPick(s.project)}
            aria-label={`${s.project}: latest run ${s.latest.outcome}. Show only its runs`}
          >
            <Group justify="space-between" wrap="nowrap" gap="xs">
              <Text fw={600} truncate="end">
                {s.project}
              </Text>
              <Outcome run={s.latest} />
            </Group>
            <Counts run={s.latest} />
            <Text size="xs" c="dimmed" mt={4}>
              Latest <RelativeTime iso={s.latest.at} span size="xs" /> · {s.runs} run{s.runs === 1 ? '' : 's'}
              {s.failedRuns ? `, ${s.failedRuns} failed` : ', all passed'}
            </Text>
          </Paper>
        );
      })}
    </SimpleGrid>
  );
}

/** A failed run's details: the tests that failed and the end of its output. */
function RunDetails({ run }: { run: TestRun }) {
  return (
    <Stack gap="xs" py="xs">
      <Text size="xs" c="dimmed">
        {formatAbsolute(run.at)} · {run.machine}
        {run.branch ? ` · branch ${run.branch}` : ''}
        {run.story ? ` · ${run.story}` : ''}
      </Text>
      <Code block style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {run.command}
      </Code>
      {run.failures.length > 0 && (
        <div>
          <Text size="sm" fw={600}>
            Failed tests
          </Text>
          <Stack gap={2} component="ul" m={0} pl="md">
            {run.failures.map((f) => (
              <Text key={f} component="li" size="sm" style={{ overflowWrap: 'anywhere' }}>
                {f}
              </Text>
            ))}
          </Stack>
        </div>
      )}
      {run.excerpt && (
        <div>
          <Text size="sm" fw={600}>
            End of the output
          </Text>
          <Code block style={{ maxHeight: 320, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {run.excerpt}
          </Code>
        </div>
      )}
    </Stack>
  );
}

export function TestsPage() {
  const { params, update } = useUrlState();
  const days = WINDOWS.some((w) => w.value === params.get('days')) ? Number(params.get('days')) : 7;
  const project = params.get('project');
  const failedOnly = params.get('failed') === '1';
  const [open, setOpen] = useState<string | null>(null);
  const { data, error, updatedAt, refresh } = usePolling<TestRunsResponse>(`tests:${days}`, (signal) => api.testRuns(days, signal), {
    intervalMs: 30_000,
  });
  const all = data?.runs ?? NO_RUNS;
  const summaries = useMemo(() => summarize(all), [all]);
  const projects = summaries.map((s) => s.project).sort((a, b) => a.localeCompare(b));
  const runs = all.filter((r) => (!project || (r.project ?? NO_PROJECT) === project) && (!failedOnly || r.outcome === 'failed'));

  return (
    <>
      <PageHeader title="Tests">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
        <Select
          aria-label="Project"
          placeholder="All projects"
          data={projects}
          value={project}
          onChange={(value) => update({ project: value })}
          clearable
          searchable
          w={200}
        />
        <Switch label="Failed only" checked={failedOnly} onChange={(e) => update({ failed: e.currentTarget.checked ? '1' : null })} />
        <SegmentedControl aria-label="Time window" data={WINDOWS} value={String(days)} onChange={(value) => update({ days: value === '7' ? null : value })} />
      </PageHeader>
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={8} />
        )
      ) : all.length === 0 ? (
        <EmptyState title="No test runs yet">
          When an agent runs its tests (npm test, vitest, pytest, cargo test, go test, dotnet test and the like), the run shows
          here with what passed and what failed, once its request ends. Nothing to set up. A run agentctl can't see, such as one a
          script made, can be reported with <Code>agentctl tests add</Code>.
        </EmptyState>
      ) : (
        <>
          {!project && <ProjectCards summaries={summaries} onPick={(p) => update({ project: p })} />}
          {runs.length === 0 ? (
            <EmptyState title="Nothing failed">No run failed here in this window.</EmptyState>
          ) : (
            <Paper withBorder radius="md">
              <Table.ScrollContainer minWidth={860} type="native">
                <Table highlightOnHover verticalSpacing="xs" fz="sm" aria-label="Test runs">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th w={28} />
                      <Table.Th>When</Table.Th>
                      <Table.Th>Result</Table.Th>
                      <Table.Th>Tests</Table.Th>
                      <Table.Th>Project</Table.Th>
                      <Table.Th>Command</Table.Th>
                      <Table.Th>Ran by</Table.Th>
                      <Table.Th>Took</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {runs.map((run) => {
                      const expanded = open === run.id;
                      return (
                        <Fragment key={run.id}>
                          <Table.Tr style={{ cursor: 'pointer' }} onClick={() => setOpen(expanded ? null : run.id)} aria-expanded={expanded}>
                            <Table.Td>{expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</Table.Td>
                            <Table.Td style={{ whiteSpace: 'nowrap' }}>
                              <RelativeTime iso={run.at} />
                            </Table.Td>
                            <Table.Td>
                              <Outcome run={run} />
                            </Table.Td>
                            <Table.Td>
                              <Counts run={run} />
                            </Table.Td>
                            <Table.Td style={{ whiteSpace: 'nowrap' }}>{run.project ?? '–'}</Table.Td>
                            <Table.Td maw={360}>
                              <Tooltip label={run.command} multiline maw={480} openDelay={400}>
                                <Code style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{run.command}</Code>
                              </Tooltip>
                            </Table.Td>
                            <Table.Td>
                              <Who run={run} />
                            </Table.Td>
                            <Table.Td style={{ whiteSpace: 'nowrap' }}>{duration(run.durationMs)}</Table.Td>
                          </Table.Tr>
                          {expanded && (
                            <Table.Tr>
                              <Table.Td />
                              <Table.Td colSpan={7}>
                                <RunDetails run={run} />
                              </Table.Td>
                            </Table.Tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </Paper>
          )}
        </>
      )}
    </>
  );
}

// The Tests tab's catalog: each test agents' repos hold, by file, with a short description of what it
// checks. Opening a file has Claude describe its tests that have none yet (on the Chat tab's key);
// opening a test shows its code. Agents can write descriptions too (agentctl tests describe).

import '@mantine/charts/styles.css';
import { BarChart } from '@mantine/charts';
import type { TestCase, TestCasesResponse, TestRun } from '@agent-manager-delux/shared';
import { Accordion, Alert, Anchor, Badge, Button, Code, Drawer, Group, Loader, Paper, Stack, Text, Textarea, TextInput, Tooltip } from '@mantine/core';
import { IconAlertTriangle, IconPencil, IconSearch, IconSparkles } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';
import { fileStats, historyBars, runsByFile, shortDuration, type FileRun, type FileStats, type HistoryBar } from '../lib/testHistory';
import type { TaskPeriod } from '../lib/taskMetrics';
import { formatAbsolute } from '../lib/time';
import { usePolling } from '../lib/usePolling';
import { nonZeroTooltip } from './NonZeroTooltip';
import { EmptyState, LoadError, TableSkeleton } from './States';
import { RelativeTime } from './Time';

const NO_CASES: TestCase[] = [];

/** Whether a failed test named in a run is this one: run outputs name tests their own way. */
function failedIn(run: TestRun | undefined, test: TestCase): boolean {
  if (!run || run.outcome !== 'failed') return false;
  const last = test.name.split(' > ').pop()!;
  return run.failures.some((f) => f.includes(last) && (f.includes(test.file.split('/').pop()!) || f.includes(test.name) || f.endsWith(last)));
}

function DescribedBy({ test }: { test: TestCase }) {
  if (!test.description) return null;
  return (
    <Tooltip label={`${test.descriptionStale ? 'Written before the code last changed. ' : ''}${test.describedAt ? formatAbsolute(test.describedAt) : ''}`}>
      <Badge size="xs" variant="light" color={test.descriptionStale ? 'yellow' : test.describedBy === 'Claude' ? 'violet' : 'blue'} tt="none" style={{ flexShrink: 0 }}>
        {test.describedBy ?? 'described'}
        {test.descriptionStale ? ' · stale' : ''}
      </Badge>
    </Tooltip>
  );
}

/** One test opened: its description (which you can change) and its code. */
function TestDrawer({ test, canDescribe, onClose, onChanged }: { test: TestCase | null; canDescribe: boolean; onClose: () => void; onChanged: () => void }) {
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setSource(null);
    setError(null);
    setEditing(false);
    if (!test) return;
    const controller = new AbortController();
    api
      .testCase(test.id, controller.signal)
      .then((r) => setSource(r.case.source ?? ''))
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [test?.id]);

  const save = async () => {
    if (!test) return;
    setBusy(true);
    try {
      await api.setTestDescription(test.id, draft);
      setEditing(false);
      onChanged();
    } catch (e) {
      notifyError(e, "Couldn't save the description");
    } finally {
      setBusy(false);
    }
  };
  const redo = async () => {
    if (!test) return;
    setBusy(true);
    try {
      const r = await api.describeTests([test.id], true);
      if (r.failed) notifyError(new Error(r.failed), "Claude couldn't describe it");
      onChanged();
    } catch (e) {
      notifyError(e, "Claude couldn't describe it");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer opened={test !== null} onClose={onClose} position="right" size="xl" title={test?.name.split(' > ').pop()}>
      {test && (
        <Stack gap="sm">
          <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
            {test.project} · {test.file}:{test.line}
            {test.name.includes(' > ') ? ` · ${test.name.split(' > ').slice(0, -1).join(' › ')}` : ''}
          </Text>
          <Paper withBorder p="sm" radius="md">
            <Group justify="space-between" mb={4}>
              <Text size="sm" fw={600}>
                What it checks
              </Text>
              <Group gap={4}>
                <DescribedBy test={test} />
                {!editing && (
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    leftSection={<IconPencil size={12} />}
                    onClick={() => {
                      setDraft(test.description ?? '');
                      setEditing(true);
                    }}
                  >
                    Edit
                  </Button>
                )}
                {!editing && canDescribe && (
                  <Button size="compact-xs" variant="subtle" leftSection={<IconSparkles size={12} />} loading={busy} onClick={() => void redo()}>
                    {test.description ? 'Describe again' : 'Describe'}
                  </Button>
                )}
              </Group>
            </Group>
            {editing ? (
              <Stack gap="xs">
                <Textarea autosize minRows={2} maxLength={600} value={draft} onChange={(e) => setDraft(e.currentTarget.value)} aria-label="Description" />
                <Group gap="xs">
                  <Button size="xs" loading={busy} onClick={() => void save()}>
                    Save
                  </Button>
                  <Button size="xs" variant="default" onClick={() => setEditing(false)}>
                    Cancel
                  </Button>
                </Group>
              </Stack>
            ) : (
              <Text size="sm" c={test.description ? undefined : 'dimmed'}>
                {test.description ?? 'No description yet.'}
              </Text>
            )}
          </Paper>
          <Text size="sm" fw={600}>
            Code
          </Text>
          {error ? (
            <Alert color="red" variant="light">
              {error}
            </Alert>
          ) : source === null ? (
            <Loader size="sm" />
          ) : (
            <Code block style={{ maxHeight: '60vh', overflow: 'auto', whiteSpace: 'pre', fontSize: 12 }}>
              {source || '(no code kept)'}
            </Code>
          )}
        </Stack>
      )}
    </Drawer>
  );
}

/** A file's runs in the period, for its header: how many, passed and failed, and their times. */
function FileCounts({ stats }: { stats: FileStats }) {
  if (!stats.runs) {
    return (
      <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
        No runs
      </Text>
    );
  }
  const untimed = stats.runs - stats.timed;
  return (
    <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
      <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
        {stats.runs} run{stats.runs === 1 ? '' : 's'}
      </Text>
      <Badge size="xs" variant="light" color="teal">
        {stats.passed} passed
      </Badge>
      {stats.failed + stats.unclear > 0 && (
        <Badge size="xs" variant="light" color="red">
          {stats.failed + stats.unclear} failed
        </Badge>
      )}
      {stats.avgMs !== null && (
        <Tooltip label={`Whole runs that ran this file${untimed ? `; ${untimed} of them didn't say how long` : ''}.`}>
          <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }} visibleFrom="sm">
            avg {shortDuration(stats.avgMs)} · total {shortDuration(stats.totalMs)}
          </Text>
        </Tooltip>
      )}
    </Group>
  );
}

const HISTORY_SERIES: { name: keyof Omit<HistoryBar, 'when'>; color: string }[] = [
  { name: 'Passed', color: 'teal.6' },
  { name: 'Failed', color: 'red.6' },
  { name: 'Failed, tests not named', color: 'gray.5' },
];
const plainCount = (n: number) => String(n);

/** A file's run history over the period: the runs that ran it in each part of it, passed and failed. */
function FileHistoryChart({ runs, stats, file, period }: { runs: FileRun[]; stats: FileStats; file: string; period: TaskPeriod }) {
  const { bars, per } = useMemo(() => historyBars(runs, period.days), [runs, period.days]);
  if (!stats.last) {
    return (
      <Text size="xs" c="dimmed" mb="xs">
        No run in the last {period.text} ran this file.
      </Text>
    );
  }
  const series = HISTORY_SERIES.filter((s) => s.name !== 'Failed, tests not named' || stats.unclear > 0);
  return (
    <Paper withBorder p="xs" radius="md" mb="xs">
      <Text size="xs" c="dimmed" mb={4}>
        {stats.runs} run{stats.runs === 1 ? '' : 's'} in the last {period.text}: {stats.passed} passed, {stats.failed} failed
        {stats.unclear ? `, ${stats.unclear} failed without naming its tests` : ''}.
        {stats.avgMs !== null && ` Each took ${shortDuration(stats.avgMs)} on average, ${shortDuration(stats.totalMs)} in all${stats.timed < stats.runs ? ` (${stats.timed} timed)` : ''}.`} Last{' '}
        {stats.last.outcome === 'passed' ? 'passed' : 'failed'} <RelativeTime iso={stats.last.run.at} span size="xs" />.
      </Text>
      <BarChart
        h={140}
        data={bars}
        dataKey="when"
        type="stacked"
        series={series}
        gridAxis="y"
        yAxisProps={{ allowDecimals: false, width: 28 }}
        withLegend={stats.unclear > 0}
        valueFormatter={plainCount}
        barProps={{ radius: [3, 3, 0, 0], isAnimationActive: false }}
        tooltipProps={nonZeroTooltip(series, plainCount)}
        aria-label={`Runs of ${file} per ${per}: passed and failed`}
      />
    </Paper>
  );
}

const NO_FILE_RUNS: FileRun[] = [];

export function TestCatalog({ project, runs, period }: { project: string | null; runs: TestRun[]; period: TaskPeriod }) {
  const { data, error, refresh } = usePolling<TestCasesResponse>(`testCases:${project ?? ''}`, (signal) => api.testCases(project, signal), { intervalMs: 120_000 });
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [describing, setDescribing] = useState<Set<string>>(new Set());
  // Files Claude was asked about this visit: each at most once, so a failure doesn't repeat.
  const asked = useRef(new Set<string>());
  const [opened, setOpened] = useState<string[]>([]);
  const cases = data?.cases ?? NO_CASES;
  const latestRun = (p: string) => runs.find((r) => r.project === p);
  // Each file's runs in the period, worked out once per project.
  const fileRuns = useMemo(() => {
    const out = new Map<string, FileRun[]>();
    for (const p of new Set(cases.map((c) => c.project))) for (const [file, list] of runsByFile(runs, p, cases)) out.set(`${p}\u0000${file}`, list);
    return out;
  }, [runs, cases]);
  const stats = useMemo(() => new Map([...fileRuns].map(([key, list]) => [key, fileStats(list)])), [fileRuns]);

  const q = search.trim().toLowerCase();
  const files = useMemo(() => {
    const by = new Map<string, TestCase[]>();
    for (const c of cases) {
      if (q && !`${c.file} ${c.name} ${c.description ?? ''}`.toLowerCase().includes(q)) continue;
      const key = `${c.project}\u0000${c.file}`;
      by.set(key, [...(by.get(key) ?? []), c]);
    }
    return [...by.entries()].map(([key, tests]) => ({ key, project: tests[0]!.project, file: tests[0]!.file, tests }));
  }, [cases, q]);

  const describeFile = (key: string) => {
    if (!data?.canDescribe || asked.current.has(key)) return;
    const file = files.find((f) => f.key === key);
    const ids = file?.tests.filter((t) => !t.description || t.descriptionStale).map((t) => t.id).slice(0, 30) ?? [];
    if (!ids.length) return;
    asked.current.add(key);
    setDescribing((s) => new Set(s).add(key));
    api
      .describeTests(ids)
      .then((r) => {
        if (r.failed) notifyError(new Error(r.failed), "Claude couldn't describe these tests");
        refresh();
      })
      .catch((e) => notifyError(e, "Claude couldn't describe these tests"))
      .finally(() =>
        setDescribing((s) => {
          const next = new Set(s);
          next.delete(key);
          return next;
        }),
      );
  };

  if (!data) return error ? <LoadError message={error.message} onRetry={refresh} /> : <TableSkeleton rows={8} />;
  if (!cases.length) {
    return (
      <EmptyState title="No tests catalogued yet">
        After an agent runs a repo's tests, agentctl lists the tests the repo holds here, each with its code, by itself. To do it now, run{' '}
        <Code>agentctl tests scan</Code> in the repo.
      </EmptyState>
    );
  }
  const described = cases.filter((c) => c.description && !c.descriptionStale).length;

  return (
    <>
      <Group justify="space-between" mb="sm" gap="sm">
        <Text size="sm" c="dimmed">
          {cases.length} tests in {new Set(cases.map((c) => `${c.project}/${c.file}`)).size} files · {described} described.{' '}
          {data.canDescribe ? (
            'Open a file and Claude describes the tests in it that have no description yet.'
          ) : (
            <>
              Set a Claude API key on the{' '}
              <Anchor href="/chat" size="sm">
                Chat tab
              </Anchor>{' '}
              to have them described here, or have an agent run <Code>agentctl tests describe</Code>.
            </>
          )}
        </Text>
        <TextInput leftSection={<IconSearch size={14} />} placeholder="Find a test" value={search} onChange={(e) => setSearch(e.currentTarget.value)} w={240} aria-label="Find a test" />
      </Group>
      <Accordion
        multiple
        variant="separated"
        radius="md"
        value={opened}
        onChange={(keys) => {
          setOpened(keys);
          keys.forEach(describeFile);
        }}
      >
        {files.map((f) => {
          const run = latestRun(f.project);
          const failing = f.tests.filter((t) => failedIn(run, t)).length;
          return (
            <Accordion.Item key={f.key} value={f.key}>
              <Accordion.Control>
                <Group gap="xs" wrap="wrap" w="100%" pr="xs">
                  <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
                    {f.file}
                  </Text>
                  {!project && (
                    <Badge size="xs" variant="outline" color="gray" tt="none">
                      {f.project}
                    </Badge>
                  )}
                  <Badge size="xs" variant="light" color="gray">
                    {f.tests.length}
                  </Badge>
                  {failing > 0 && (
                    <Badge size="xs" color="red" variant="light">
                      {failing} failing
                    </Badge>
                  )}
                  {describing.has(f.key) && <Loader size={12} />}
                  <div style={{ flex: 1 }} />
                  {stats.get(f.key) && <FileCounts stats={stats.get(f.key)!} />}
                </Group>
              </Accordion.Control>
              <Accordion.Panel>
                {opened.includes(f.key) && stats.get(f.key) && <FileHistoryChart runs={fileRuns.get(f.key) ?? NO_FILE_RUNS} stats={stats.get(f.key)!} file={f.file} period={period} />}
                <Stack gap={2}>
                  {f.tests.map((t) => (
                    <Paper
                      key={t.id}
                      p="xs"
                      radius="sm"
                      className="am-test-row"
                      onClick={() => setOpenId(t.id)}
                      style={{ cursor: 'pointer' }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') setOpenId(t.id);
                      }}
                    >
                      <Group justify="space-between" wrap="nowrap" gap="xs" align="flex-start">
                        <div style={{ minWidth: 0 }}>
                          <Text size="sm" fw={500} style={{ overflowWrap: 'anywhere' }}>
                            {t.name.includes(' > ') && (
                              <Text span size="sm" c="dimmed">
                                {t.name.split(' > ').slice(0, -1).join(' › ')} ›{' '}
                              </Text>
                            )}
                            {t.name.split(' > ').pop()}
                          </Text>
                          <Text size="xs" c={t.description ? undefined : 'dimmed'}>
                            {t.description ?? (describing.has(f.key) ? 'Being described…' : 'No description yet')}
                          </Text>
                        </div>
                        <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
                          {failedIn(run, t) && (
                            <Badge size="xs" color="red" variant="filled" leftSection={<IconAlertTriangle size={10} />}>
                              Failed last run
                            </Badge>
                          )}
                          <DescribedBy test={t} />
                          <Text size="xs" c="dimmed">
                            :{t.line}
                          </Text>
                        </Group>
                      </Group>
                    </Paper>
                  ))}
                </Stack>
              </Accordion.Panel>
            </Accordion.Item>
          );
        })}
      </Accordion>
      <TestDrawer test={cases.find((c) => c.id === openId) ?? null} canDescribe={data.canDescribe} onClose={() => setOpenId(null)} onChanged={refresh} />
    </>
  );
}

// The Tests tab's catalog: each test agents' repos hold, by file, with a short description of what it
// checks. Opening a file has Claude describe its tests that have none yet (on the Chat tab's key);
// opening a test shows its code. Agents can write descriptions too (agentctl tests describe).

import type { TestCase, TestCasesResponse, TestRun } from '@agent-manager-delux/shared';
import { Accordion, Alert, Anchor, Badge, Button, Code, Drawer, Group, Loader, Paper, Stack, Text, Textarea, TextInput, Tooltip } from '@mantine/core';
import { IconAlertTriangle, IconPencil, IconSearch, IconSparkles } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';
import { formatAbsolute } from '../lib/time';
import { usePolling } from '../lib/usePolling';
import { EmptyState, LoadError, TableSkeleton } from './States';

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

export function TestCatalog({ project, latestRun }: { project: string | null; latestRun: (project: string) => TestRun | undefined }) {
  const { data, error, refresh } = usePolling<TestCasesResponse>(`testCases:${project ?? ''}`, (signal) => api.testCases(project, signal), { intervalMs: 120_000 });
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [describing, setDescribing] = useState<Set<string>>(new Set());
  // Files Claude was asked about this visit: each at most once, so a failure doesn't repeat.
  const asked = useRef(new Set<string>());
  const cases = data?.cases ?? NO_CASES;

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
      <Accordion multiple variant="separated" radius="md" onChange={(keys) => keys.forEach(describeFile)}>
        {files.map((f) => {
          const run = latestRun(f.project);
          const failing = f.tests.filter((t) => failedIn(run, t)).length;
          return (
            <Accordion.Item key={f.key} value={f.key}>
              <Accordion.Control>
                <Group gap="xs" wrap="nowrap">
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
                </Group>
              </Accordion.Control>
              <Accordion.Panel>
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

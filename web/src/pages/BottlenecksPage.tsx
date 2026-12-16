// The Bottlenecks tab: reports you run when you want one. Each goes through what the manager knows
// (questions waiting on you, locks, loops' steps and idle runs, tasks, tests, agents on a prompt),
// sizes each place time goes in hours, and names the largest. With a Claude key on the Chat tab,
// Claude says what to do about it. Ask why on a finding asks about it on the Chat tab. The latest
// reports are kept to compare.

import {
  BOTTLENECK_KIND_LABEL,
  BOTTLENECK_WINDOWS,
  type BottleneckFinding,
  type BottleneckReport,
  type BottleneckReportsResponse,
} from '@agent-manager-delux/shared';
import { ActionIcon, Alert, Anchor, Badge, Button, Group, Paper, SegmentedControl, Select, Stack, Text, Title, Tooltip } from '@mantine/core';
import { IconMessageQuestion, IconPlayerPlay, IconSparkles, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime } from '../components/Time';
import { api } from '../lib/api';
import { askInChatPath } from '../lib/askInChat';
import { notifyError } from '../lib/notify';
import { formatAbsolute } from '../lib/time';
import { useUrlState } from '../lib/urlState';
import { usePolling } from '../lib/usePolling';

const WINDOW_LABEL: Record<number, string> = { 1: '24 hours', 3: '3 days', 7: '7 days', 14: '14 days', 30: '30 days' };
const KIND_COLOR: Record<BottleneckFinding['kind'], string> = {
  you: 'red',
  locks: 'orange',
  'loop-step': 'blue',
  idle: 'gray',
  tasks: 'yellow',
  tests: 'pink',
  agents: 'grape',
};

const hoursText = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${h} h`);

/** Ask why puts this to the project's agent on the Chat tab, as a new chat to follow up in. */
function whyQuestion(finding: BottleneckFinding, report: BottleneckReport): string {
  const window = WINDOW_LABEL[report.days] ?? `${report.days} days`;
  return (
    `Ask why, from the Bottlenecks tab: over the last ${window}${finding.project ? ` in ${finding.project}` : ''}, it sizes "${finding.title}" ` +
    `(${BOTTLENECK_KIND_LABEL[finding.kind]}) at ${hoursText(finding.hours)}.` +
    (finding.details.length ? ` What it sees: ${finding.details.join(' ')}` : '') +
    ' Why is this happening, is that read right, and what would cut it down?'
  );
}

function Finding({ finding, report, max, top }: { finding: BottleneckFinding; report: BottleneckReport; max: number; top: boolean }) {
  const color = KIND_COLOR[finding.kind];
  return (
    <Paper withBorder radius="md" p="sm" style={top ? { borderColor: `var(--mantine-color-${color}-6)`, borderWidth: 2 } : undefined}>
      <Group justify="space-between" wrap="nowrap" gap="sm" align="flex-start">
        <Stack gap={4} style={{ minWidth: 0, flex: 1 }}>
          <Group gap={6}>
            {top && (
              <Badge color={color} variant="filled" size="sm">
                Bottleneck
              </Badge>
            )}
            <Badge color={color} variant="light" size="sm" tt="none">
              {BOTTLENECK_KIND_LABEL[finding.kind]}
            </Badge>
          </Group>
          <Text fw={600} size={top ? 'lg' : 'sm'}>
            {finding.title}
          </Text>
          {finding.details.map((d) => (
            <Text key={d} size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
              {d}
            </Text>
          ))}
          <Group gap="sm" mt={2}>
            <Tooltip label="Opens the Chat tab and asks there; follow up in the same chat." multiline maw={280}>
              <Button
                component={Link}
                to={askInChatPath(finding.project ?? report.project, whyQuestion(finding, report))}
                size="compact-xs"
                variant="default"
                leftSection={<IconMessageQuestion size={14} />}
              >
                Ask why
              </Button>
            </Tooltip>
            {finding.link && (
              <Anchor component={Link} to={finding.link} size="sm">
                Look at it
              </Anchor>
            )}
          </Group>
        </Stack>
        <Text fw={700} size={top ? 'xl' : 'md'} style={{ whiteSpace: 'nowrap' }}>
          {hoursText(finding.hours)}
        </Text>
      </Group>
      <div
        aria-hidden
        style={{ marginTop: 8, height: 6, borderRadius: 3, background: 'var(--mantine-color-default-border)', overflow: 'hidden' }}
      >
        <div style={{ width: `${Math.max(2, (finding.hours / max) * 100)}%`, height: '100%', background: `var(--mantine-color-${color}-6)` }} />
      </div>
    </Paper>
  );
}

function Report({ report }: { report: BottleneckReport }) {
  const max = Math.max(...report.findings.map((f) => f.hours), 0.1);
  const l = report.looked;
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        {report.project ?? 'All projects'} · last {WINDOW_LABEL[report.days] ?? `${report.days} days`} · run {formatAbsolute(report.createdAt)}. Based on {l.loops} loops ({l.runs}{' '}
        runs), {l.feedback} questions, {l.lockJobs} lock jobs, {l.tasks} tasks, {l.testRuns} test runs and {l.agents} agents.
      </Text>
      {report.summary && (
        <Alert variant="light" color="violet" icon={<IconSparkles size={18} />} title="Claude's read">
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
            {report.summary}
          </Text>
        </Alert>
      )}
      {report.summaryFailed && (
        <Text size="xs" c="dimmed">
          No summary: {report.summaryFailed}
        </Text>
      )}
      {report.findings.length === 0 ? (
        <EmptyState title="Nothing slowed things down">Nothing measurable waited or failed in this window.</EmptyState>
      ) : (
        report.findings.map((f, i) => <Finding key={f.id} finding={f} report={report} max={max} top={i === 0} />)
      )}
    </Stack>
  );
}

export function BottlenecksPage() {
  const { params, update } = useUrlState();
  const days = (BOTTLENECK_WINDOWS as readonly number[]).includes(Number(params.get('days'))) ? Number(params.get('days')) : 7;
  const project = params.get('project');
  const shown = params.get('id');
  const { data, error, refresh } = usePolling<BottleneckReportsResponse>('bottlenecks', (signal) => api.bottlenecks(signal), { intervalMs: null });
  const [running, setRunning] = useState(false);

  const run = async () => {
    setRunning(true);
    try {
      const r = await api.runBottleneckReport(days, project);
      update({ id: r.report.id });
      refresh();
    } catch (e) {
      notifyError(e, "The report didn't run");
    } finally {
      setRunning(false);
    }
  };
  const remove = async (id: string) => {
    try {
      await api.deleteBottleneckReport(id);
      if (shown === id) update({ id: null });
      refresh();
    } catch (e) {
      notifyError(e, "Couldn't delete the report");
    }
  };

  const reports = data?.reports ?? [];
  const current = reports.find((r) => r.id === shown) ?? reports[0];

  return (
    <>
      <PageHeader title="Bottlenecks">
        <Select
          aria-label="Project"
          placeholder="All projects"
          data={data?.projects ?? []}
          value={project}
          onChange={(value) => update({ project: value })}
          clearable
          searchable
          w={200}
        />
        <SegmentedControl
          aria-label="Window"
          data={BOTTLENECK_WINDOWS.map((d) => ({ value: String(d), label: d === 1 ? '24 h' : `${d} d` }))}
          value={String(days)}
          onChange={(value) => update({ days: value === '7' ? null : value })}
        />
        <Button leftSection={<IconPlayerPlay size={16} />} loading={running} onClick={() => void run()}>
          Run report
        </Button>
      </PageHeader>
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={6} />
        )
      ) : !current ? (
        <EmptyState title="No report yet">
          Run one to see what's slowing development down: questions waiting on you, loops waiting for locks or with nothing to do, slow
          steps, stuck tasks, failing tests and agents stopped on a prompt, each sized in hours.
          {data.canSummarize ? ' Claude reads the findings and says what to do.' : ' Set a Claude API key on the Chat tab and Claude also says what to do about it.'}
        </EmptyState>
      ) : (
        <Group align="flex-start" gap="lg" wrap="wrap">
          <div style={{ flex: '1 1 560px', minWidth: 0 }}>
            <Report report={current} />
          </div>
          <Paper withBorder radius="md" p="sm" style={{ flex: '0 1 300px' }}>
            <Title order={2} size="h6" mb="xs">
              Earlier reports
            </Title>
            <Stack gap={4}>
              {reports.map((r) => (
                <Group
                  key={r.id}
                  justify="space-between"
                  wrap="nowrap"
                  gap={4}
                  p={6}
                  style={{ borderRadius: 6, cursor: 'pointer', background: r.id === current.id ? 'var(--mantine-color-default-hover)' : undefined }}
                  onClick={() => update({ id: r.id })}
                >
                  <Stack gap={0} style={{ minWidth: 0 }}>
                    <Text size="sm" fw={r.id === current.id ? 600 : 400} truncate="end">
                      {r.findings[0] ? BOTTLENECK_KIND_LABEL[r.findings[0].kind] : 'Nothing found'}
                    </Text>
                    <Text size="xs" c="dimmed">
                      <RelativeTime iso={r.createdAt} span size="xs" /> · {r.project ?? 'all'} · {WINDOW_LABEL[r.days] ?? `${r.days} d`}
                    </Text>
                  </Stack>
                  <Tooltip label="Delete this report">
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      size="sm"
                      aria-label="Delete this report"
                      onClick={(e) => {
                        e.stopPropagation();
                        void remove(r.id);
                      }}
                    >
                      <IconTrash size={14} />
                    </ActionIcon>
                  </Tooltip>
                </Group>
              ))}
            </Stack>
          </Paper>
        </Group>
      )}
    </>
  );
}

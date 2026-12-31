// U-01: everything at a glance. What needs the owner, then a card per tab with its numbers and latest items.

import {
  RECENT_DAYS,
  needsAttention,
  releaseNameOf,
  unfinishedReason,
  type AgentctlStatusResponse,
  type AgentView,
  type CrashesResponse,
  type FeedbackListResponse,
  type KeysResponse,
  type TestRun,
  type TestRunsResponse,
  type LoopsResponse,
  type PerfSessionsResponse,
  type ReleasesResponse,
  type ReportingResponse,
} from '@agent-manager-delux/shared';
import { Anchor, Badge, Group, Paper, SimpleGrid, Skeleton, Stack, Text, ThemeIcon, Title, UnstyledButton } from '@mantine/core';
import { IconChevronRight } from '@tabler/icons-react';
import { useMemo, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { StateBadge } from '../components/Badges';
import { BlockedSessions } from '../components/BlockedSessions';
import { NewModelNotice } from '../components/NewModelNotice';
import { NewProjectsNotice } from '../components/NewProjectsNotice';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { useAgentsFeed } from '../hooks/useAgentsFeed';
import { useBlocked } from '../hooks/useBlocked';
import { activeLoopsByAgent, withLoopWork } from '../hooks/useLoopWork';
import { countByState } from '../lib/agents';
import { api } from '../lib/api';
import { agentPath, isOldSetup, plural, STATE_COLOR, STATE_LABEL } from '../lib/labels';
import { useNavTabs, type NavTab } from '../lib/navTabs';
import { summarizeFeedback, summarizeLoops, summarizeReleases, summarizeRuntime } from '../lib/overview';
import { formatDuration } from '../lib/perf';
import { buildReport, formatCount, formatHours } from '../lib/reporting';
import { usePolling, type Polled } from '../lib/usePolling';

/** The window the cards count over, in days. */
const WEEK = 7;
const MINUTE = 60_000;

/** Requests cut off this long ago stop asking for attention. */
const UNFINISHED_WINDOW_MS = 24 * 3600_000;

/** When the agent started needing the owner: when it went silent if Lost, else its last report. */
function since(agent: AgentView): string {
  return agent.effectiveState === 'lost' ? agent.lastSeen : agent.lastReportAt;
}

/** Needs the owner: waiting, failed or lost, or a request that never finished in the last day. */
function needsYou(agent: AgentView, now: number): boolean {
  if (needsAttention(agent.effectiveState)) return true;
  const reason = unfinishedReason(agent);
  return reason !== null && !agent.parentId && now - Date.parse(agent.turn?.endedAt ?? agent.lastSeen) < UNFINISHED_WINDOW_MS;
}

// ---- The feeds behind the cards ----

function useFeeds() {
  const loops = usePolling<LoopsResponse>('loops', (s) => api.loops(s), { intervalMs: 15_000 });
  const feedback = usePolling<FeedbackListResponse>('feedback', (s) => api.feedback(s), { intervalMs: 15_000 });
  const releases = usePolling<ReleasesResponse>('releases', (s) => api.releases(s), { intervalMs: 2 * MINUTE });
  const reporting = usePolling<ReportingResponse>(`reporting:${WEEK}`, (s) => api.reporting(WEEK, s), { intervalMs: 2 * MINUTE });
  const sessions = usePolling<PerfSessionsResponse>(`perf:${WEEK}:false`, (s) => api.perfSessions(WEEK, s), { intervalMs: MINUTE });
  const crashes = usePolling<CrashesResponse>(`crashes:${WEEK}:false`, (s) => api.crashes(WEEK, s), { intervalMs: MINUTE });
  const pcs = usePolling<AgentctlStatusResponse>('agentctl', (s) => api.agentctl(s), { intervalMs: MINUTE });
  const keys = usePolling<KeysResponse>('keys', (s) => api.keys(s), { intervalMs: 5 * MINUTE });
  const tests = usePolling<TestRunsResponse>(`tests:${WEEK}`, (s) => api.testRuns(WEEK, s), { intervalMs: MINUTE });
  return { loops, feedback, releases, reporting, sessions, crashes, pcs, keys, tests };
}

type Feeds = ReturnType<typeof useFeeds>;

// ---- Needs you: agents, questions, crashes and PCs, in one list ----

/** Badge-sized state names. */
const SHORT_STATE: Record<AgentView['effectiveState'], string> = { ...STATE_LABEL, waiting: 'Waiting' };

interface Attention {
  key: string;
  kind: string;
  color: string;
  title: string;
  to: string;
  detail: ReactNode;
  at: string | null;
}

function attentionItems(agents: AgentView[], feeds: Feeds, now: number): Attention[] {
  const items: Attention[] = [];
  for (const f of summarizeFeedback(feeds.feedback.data?.feedback ?? []).open) {
    items.push({
      key: `f:${f.id}`,
      kind: 'Question',
      color: 'red',
      title: f.title,
      to: `/feedback?id=${encodeURIComponent(f.id)}`,
      detail: `${f.agentName}${f.project ? ` · ${f.project}` : ''}`,
      at: f.createdAt,
    });
  }
  // Sessions stopped on a prompt have their own list above this one (BlockedSessions), where none is cut off.
  for (const a of agents.filter((x) => needsYou(x, now) && (x.effectiveState !== 'waiting' || x.parentId))) {
    const reason = unfinishedReason(a);
    items.push({
      key: `a:${a.id}`,
      kind: reason && !needsAttention(a.effectiveState) ? 'Unfinished' : SHORT_STATE[a.effectiveState],
      color: reason && !needsAttention(a.effectiveState) ? 'orange' : STATE_COLOR[a.effectiveState],
      title: a.name || a.id,
      to: agentPath(a.id),
      detail: reason ? `Unfinished: ${reason}` : (a.activity ?? a.machine),
      at: since(a),
    });
  }
  for (const c of summarizeRuntime([], feeds.crashes.data?.crashes ?? [], now).crashesLastDay) {
    items.push({
      key: `c:${c.id}`,
      kind: 'Crash',
      color: 'red',
      title: `${c.game}${c.build ? ` ${c.build}` : ''}`,
      to: `/performance/crash?id=${encodeURIComponent(c.id)}`,
      detail: c.reason,
      at: c.at,
    });
  }
  const pcs = feeds.pcs.data?.machines ?? [];
  const behind = pcs.filter((m) => !m.upToDate);
  if (feeds.pcs.data?.latest && behind.length > 0) {
    items.push({
      key: 'pcs',
      kind: 'Update',
      color: 'yellow',
      title: `${plural(behind.length, 'PC')} on an older agentctl`,
      to: '/instructions',
      detail: behind.map((m) => feeds.pcs.data?.machineNames[m.machine] ?? m.machine).join(', '),
      at: null,
    });
  }
  return items.sort((a, b) => (b.at ? Date.parse(b.at) : 0) - (a.at ? Date.parse(a.at) : 0));
}

function Headline({ needs, agents }: { needs: number; agents: AgentView[] }) {
  const counts = countByState(agents);
  const machines = new Set(agents.filter((a) => a.effectiveState !== 'stopped').map((a) => a.machine)).size;
  const live = counts.working + counts.idle + counts.waiting;
  return (
    <Stack gap={4} mb="md">
      <Title order={2} size="h3" c={needs ? undefined : 'teal'}>
        {needs ? `${plural(needs, 'thing')} need${needs === 1 ? 's' : ''} you` : 'All clear'}
      </Title>
      <Text c="dimmed" size="sm">
        {live ? `${counts.working} working, ${counts.idle} idle on ${plural(machines, 'machine')}.` : 'Nothing is running.'}
      </Text>
    </Stack>
  );
}

const ATTENTION_SHOWN = 8;

function NeedsYou({ items, flashing }: { items: Attention[]; flashing: ReadonlySet<string> }) {
  const navigate = useNavigate();
  const { list: blocked } = useBlocked();
  if (items.length === 0) {
    if (blocked.length > 0) return null;
    return (
      <Paper withBorder radius="md" p="md" mb="xl">
        <Text size="sm" c="dimmed">
          No questions waiting, no agent stuck, failed or lost, no crash in the last day, and every PC is up to date.
        </Text>
      </Paper>
    );
  }
  return (
    <Paper withBorder radius="md" mb="xl" aria-labelledby="needs-you" component="section">
      <Group justify="space-between" px="md" pt="sm" pb={6}>
        <Title id="needs-you" order={2} size="h5">
          Needs you
        </Title>
        {items.length > ATTENTION_SHOWN && (
          <Text size="xs" c="dimmed">
            Newest {ATTENTION_SHOWN} of {items.length}
          </Text>
        )}
      </Group>
      <Stack gap={0}>
        {items.slice(0, ATTENTION_SHOWN).map((item) => (
          <UnstyledButton
            key={item.key}
            onClick={() => navigate(item.to)}
            className={flashing.has(item.key.slice(2)) ? 'am-flash' : undefined}
            px="md"
            py={8}
            style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}
          >
            <Group gap="sm" wrap="nowrap">
              <Badge color={item.color} variant="light" size="sm" w={92} style={{ flexShrink: 0 }}>
                {item.kind}
              </Badge>
              <Stack gap={0} style={{ minWidth: 0, flex: 1 }}>
                <Text size="sm" fw={500} truncate="end">
                  {item.title}
                </Text>
                <Text size="xs" c="dimmed" truncate="end">
                  {item.detail}
                </Text>
              </Stack>
              {item.at && <RelativeTime iso={item.at} size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }} />}
              <IconChevronRight size={16} color="var(--mantine-color-dimmed)" style={{ flexShrink: 0 }} />
            </Group>
          </UnstyledButton>
        ))}
      </Stack>
    </Paper>
  );
}

// ---- One card per tab ----

interface Line {
  key: string;
  text: ReactNode;
  to?: string;
  at?: string | null;
}

interface CardProps {
  tab: NavTab;
  /** null while loading. */
  stat: ReactNode | null;
  statLabel: string;
  /** Turns the number this color: it asks for the owner. */
  alert?: string;
  facts?: (string | false | null | undefined)[];
  lines?: Line[];
  empty?: string;
  error?: Polled<unknown>['error'];
  onRetry?: () => void;
}

function TabCard({ tab, stat, statLabel, alert, facts = [], lines = [], empty, error, onRetry }: CardProps) {
  const Icon = tab.icon;
  const shownFacts = facts.filter(Boolean) as string[];
  return (
    <Paper withBorder radius="md" p="md" style={{ display: 'flex', flexDirection: 'column', borderColor: alert ? `var(--mantine-color-${alert}-filled)` : undefined }}>
      <Group justify="space-between" mb="xs" wrap="nowrap">
        <Anchor component={Link} to={tab.to} c="inherit" underline="hover">
          <Group gap={8} wrap="nowrap">
            <ThemeIcon variant="light" size="md" radius="md" color={alert ?? 'gray'}>
              <Icon size={18} />
            </ThemeIcon>
            <Text fw={600}>{tab.label}</Text>
          </Group>
        </Anchor>
        <Anchor component={Link} to={tab.to} size="xs" c="dimmed" aria-label={`Open ${tab.label}`}>
          Open <IconChevronRight size={12} style={{ verticalAlign: 'middle' }} />
        </Anchor>
      </Group>
      {stat === null && error ? (
        <LoadError message={error.message} onRetry={onRetry} />
      ) : stat === null ? (
        <Stack gap={6}>
          <Skeleton height={34} width={80} />
          <Skeleton height={12} />
          <Skeleton height={12} width="70%" />
        </Stack>
      ) : (
        <>
          <Group gap={8} align="baseline" mb={4}>
            <Text fz={30} fw={700} lh={1.1} c={alert}>
              {stat}
            </Text>
            <Text size="sm" c="dimmed">
              {statLabel}
            </Text>
          </Group>
          {shownFacts.length > 0 && (
            <Text size="xs" c="dimmed" mb="xs">
              {shownFacts.join(' · ')}
            </Text>
          )}
          {lines.length > 0 ? (
            <Stack gap={4} mt="auto" pt={6} style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
              {lines.map((line) => (
                <Group key={line.key} gap="xs" wrap="nowrap" justify="space-between">
                  {line.to ? (
                    <Anchor component={Link} to={line.to} size="sm" truncate="end" style={{ minWidth: 0 }}>
                      {line.text}
                    </Anchor>
                  ) : (
                    <Text size="sm" truncate="end" style={{ minWidth: 0 }}>
                      {line.text}
                    </Text>
                  )}
                  {line.at && <RelativeTime iso={line.at} size="xs" c="dimmed" style={{ whiteSpace: 'nowrap', flexShrink: 0 }} />}
                </Group>
              ))}
            </Stack>
          ) : (
            empty && (
              <Text size="sm" c="dimmed" mt="auto">
                {empty}
              </Text>
            )
          )}
        </>
      )}
    </Paper>
  );
}

const LATEST = 3;

/** Each project's latest test run, newest first, and how many are failing now. */
function summarizeTests(runs: TestRun[]) {
  const latest = new Map<string, TestRun>();
  for (const r of runs) if (!latest.has(r.project ?? '')) latest.set(r.project ?? '', r);
  const list = [...latest.values()];
  return { latest: list, failing: list.filter((r) => r.outcome === 'failed').length, runs: runs.length, failedRuns: runs.filter((r) => r.outcome === 'failed').length };
}

function useCards(agents: AgentView[], feeds: Feeds, now: number): Record<string, Omit<CardProps, 'tab'>> {
  const { loops, feedback, releases, reporting, sessions, crashes, pcs, keys, tests } = feeds;
  const report = useMemo(() => (reporting.data ? buildReport(reporting.data, { project: null }) : null), [reporting.data]);

  const loopList = loops.data?.loops ?? [];
  const working = withLoopWork(agents, activeLoopsByAgent(loopList));
  const counts = countByState(working);
  const tops = working.filter((a) => !a.parentId);

  const fb = feedback.data && summarizeFeedback(feedback.data.feedback);
  const lp = loops.data && summarizeLoops(loops.data.loops, now);
  const rel = releases.data && summarizeReleases(releases.data.releases, now, WEEK);
  const tr = tests.data && summarizeTests(tests.data.runs);
  const rt = sessions.data && crashes.data && summarizeRuntime(sessions.data.sessions, crashes.data.crashes, now);
  const oldSetups = agents.filter((a) => !a.parentId && a.effectiveState !== 'stopped' && isOldSetup(a)).length;
  const pcsBehind = pcs.data?.latest ? pcs.data.machines.filter((m) => !m.upToDate).length : 0;
  const liveKeys = keys.data?.keys.filter((k) => !k.revokedAt) ?? [];

  return {
    '/dashboard': {
      stat: counts.working,
      statLabel: 'working now',
      alert: counts.waiting ? STATE_COLOR.waiting : undefined,
      facts: [
        counts.waiting > 0 && `${counts.waiting} waiting on you`,
        `${counts.idle} idle`,
        counts.lost > 0 && `${counts.lost} lost`,
        lp && lp.active > 0 && plural(lp.active, 'active loop'),
      ],
      lines: tops
        .filter((a) => a.effectiveState === 'working' || a.effectiveState === 'waiting')
        .sort((a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen))
        .slice(0, LATEST)
        .map((a) => ({
          key: a.id,
          to: agentPath(a.id),
          text: (
            <>
              {a.name || a.id}
              {a.activity && (
                <Text span c="dimmed" size="sm">
                  {' '}
                  · {a.activity}
                </Text>
              )}
            </>
          ),
        })),
      empty: 'No agent is at work.',
    },
    '/feedback': {
      stat: fb ? fb.open.length : null,
      statLabel: 'waiting on you',
      alert: fb && fb.open.length > 0 ? 'red' : undefined,
      facts: fb ? [`${fb.inProgress} in progress with agents`, `${fb.done} done lately`] : [],
      lines: (fb?.open ?? []).slice(0, LATEST).map((f) => ({ key: f.id, to: `/feedback?id=${encodeURIComponent(f.id)}`, text: f.title, at: f.createdAt })),
      empty: 'No question is waiting for an answer.',
      error: feedback.error,
      onRetry: feedback.refresh,
    },
    '/releases': {
      stat: rel ? rel.recent : null,
      statLabel: `in the last ${WEEK} days`,
      facts: rel ? [rel.recent > 0 && `across ${plural(rel.projects, 'game or app', 'games and apps')}`, `${releases.data!.releases.length}${releases.data!.truncated ? '+' : ''} in all`] : [],
      lines: (rel?.latest ?? []).slice(0, LATEST).map((r) => ({
        key: r.id,
        to: `/releases?id=${encodeURIComponent(r.id)}`,
        text: `${releaseNameOf(r)} ${r.version}`,
        at: r.releasedAt || r.createdAt,
      })),
      empty: 'Nothing released yet.',
      error: releases.error,
      onRetry: releases.refresh,
    },
    '/tests': {
      stat: tr ? tr.failing : null,
      statLabel: tr?.failing === 1 ? 'project failing now' : 'projects failing now',
      facts: tr ? [`${plural(tr.runs, 'run')} in the last ${WEEK} days`, tr.runs > 0 && `${tr.failedRuns} failed`] : [],
      lines: (tr?.latest ?? []).slice(0, LATEST).map((r) => ({
        key: r.id,
        to: `/tests?project=${encodeURIComponent(r.project ?? '(no project)')}`,
        text: `${r.outcome === 'passed' ? '✓' : '✗'} ${r.project ?? 'No project'}${r.passed !== null ? ` · ${r.passed} passed` : ''}${r.failed ? `, ${r.failed} failed` : ''}`,
        at: r.at,
      })),
      empty: 'No test runs yet: they show as agents run their tests.',
      error: tests.error,
      onRetry: tests.refresh,
    },
    '/loops': {
      stat: lp ? lp.active : null,
      statLabel: lp?.active === 1 ? 'active loop' : 'active loops',
      facts: lp
        ? [
            `${lp.runningNow.length} in a run now`,
            `${plural(lp.runsLastDay, 'run')} in the last day${lp.runsLastDay ? ` (${lp.idleLastDay} idle)` : ''}`,
            lp.paused > 0 && `${lp.paused} paused`,
            lp.stopped > 0 && `${lp.stopped} stopped`,
          ]
        : [],
      lines: (lp ? (lp.runningNow.length ? lp.runningNow : lp.recent) : []).slice(0, LATEST).map((l) => {
        const running = lp!.runningNow.includes(l);
        return {
          key: l.id,
          to: `/loops?id=${encodeURIComponent(l.id)}`,
          text: (
            <>
              {l.title || l.name}
              <Text span c="dimmed" size="sm">
                {' '}
                · {running ? (l.status?.name ?? 'Running') : l.paused ? 'Paused' : l.runs[0] ? (l.runs[0].note ?? (l.runs[0].idle ? 'Nothing to do' : 'Run ended')) : l.lastRunAt ? plural(l.runCount, 'run') : 'No run yet'}
              </Text>
            </>
          ),
          at: running ? (l.status?.since ?? l.runs[0]?.startedAt) : l.lastRunAt,
        };
      }),
      empty: 'No loops yet.',
      error: loops.error,
      onRetry: loops.refresh,
    },
    '/reporting': {
      stat: report ? formatHours(report.totals.hours) : null,
      statLabel: `of agent work in ${WEEK} days`,
      facts: report
        ? [
            report.totals.tokens > 0 && `${formatCount(report.totals.tokens)} tokens`,
            plural(report.totals.requests, 'request'),
            plural(report.totals.results, 'finished report'),
            report.byProject.length > 0 && `most on ${report.byProject[0]!.project}`,
          ]
        : [],
      lines: [...(reporting.data?.results ?? [])]
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, LATEST)
        .map((r, i) => ({ key: `${r.agentId}:${r.at}:${i}`, to: agentPath(r.agentId), text: r.title, at: r.at })),
      empty: 'No finished work reported this week.',
      error: reporting.error,
      onRetry: reporting.refresh,
    },
    '/performance': {
      stat: rt ? rt.sessions : null,
      statLabel: `play ${rt?.sessions === 1 ? 'session' : 'sessions'} in ${WEEK} days`,
      alert: rt && rt.crashesLastDay.length > 0 ? 'red' : undefined,
      facts: rt
        ? [
            rt.liveNow > 0 && `${rt.liveNow} running now`,
            rt.playHours > 0 && `${formatDuration(rt.playHours * 3600)} played`,
            rt.games > 0 && plural(rt.games, 'game'),
            plural(rt.crashes, 'crash', 'crashes'),
          ]
        : [],
      lines: rt
        ? rt.latestCrashes.length > 0
          ? rt.latestCrashes.slice(0, LATEST).map((c) => ({
              key: c.id,
              to: `/performance/crash?id=${encodeURIComponent(c.id)}`,
              text: `Crash · ${c.game}: ${c.reason}`,
              at: c.at,
            }))
          : rt.latestSessions.slice(0, LATEST).map((s) => ({
              key: s.id,
              to: `/performance/session?id=${encodeURIComponent(s.id)}`,
              text: `${s.game}${s.build ? ` ${s.build}` : ''} · ${sessions.data?.machineNames?.[s.machine] ?? s.machine}`,
              at: s.lastSeen,
            }))
        : [],
      empty: 'No game sent a session this week.',
      error: sessions.error ?? crashes.error,
      onRetry: () => {
        sessions.refresh();
        crashes.refresh();
      },
    },
    '/agents': {
      stat: tops.length,
      statLabel: `seen in ${RECENT_DAYS} days`,
      facts: [
        plural(working.length - tops.length, 'sub-agent'),
        plural(new Set(working.map((a) => a.machine)).size, 'machine'),
        counts.stopped > 0 && `${counts.stopped} stopped`,
        oldSetups > 0 && `${oldSetups} on old instructions`,
      ],
      lines: [...tops]
        .sort((a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen))
        .slice(0, LATEST)
        .map((a) => ({
          key: a.id,
          to: agentPath(a.id),
          text: (
            <>
              {a.name || a.id}
              <Text span c="dimmed" size="sm">
                {' '}
                · {STATE_LABEL[a.effectiveState]}
              </Text>
            </>
          ),
          at: a.lastSeen,
        })),
    },
    '/instructions': {
      stat: pcs.data ? `${pcs.data.machines.length - pcsBehind}/${pcs.data.machines.length}` : null,
      statLabel: 'PCs up to date',
      alert: pcsBehind > 0 || oldSetups > 0 ? 'yellow' : undefined,
      facts: pcs.data
        ? [
            pcsBehind > 0 ? `${plural(pcsBehind, 'PC')} to update` : 'agentctl is current everywhere',
            oldSetups > 0 && `${plural(oldSetups, 'agent')} set up from older instructions`,
          ]
        : [],
      lines: (pcs.data?.machines ?? [])
        .filter((m) => !m.upToDate)
        .slice(0, LATEST)
        .map((m) => ({ key: m.machine, text: pcs.data?.machineNames[m.machine] ?? m.machine, at: m.beatAt })),
      error: pcs.error,
      onRetry: pcs.refresh,
    },
    '/keys': {
      stat: keys.data ? liveKeys.length : null,
      statLabel: liveKeys.length === 1 ? 'machine key' : 'machine keys',
      facts: keys.data ? [`${keys.data.keys.length - liveKeys.length} revoked`] : [],
      lines: [...liveKeys]
        .filter((k) => k.lastUsedAt)
        .sort((a, b) => Date.parse(b.lastUsedAt!) - Date.parse(a.lastUsedAt!))
        .slice(0, LATEST)
        .map((k) => ({ key: k.id, text: `${k.name} · last used`, at: k.lastUsedAt })),
      empty: 'No key yet: make one to set up a PC.',
      error: keys.error,
      onRetry: keys.refresh,
    },
  };
}

function TabCards({ agents, feeds, now }: { agents: AgentView[]; feeds: Feeds; now: number }) {
  const { visible } = useNavTabs();
  const cards = useCards(agents, feeds, now);
  return (
    <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="md" aria-label="Every tab at a glance">
      {visible
        .filter((tab) => cards[tab.to])
        .map((tab) => (
          <TabCard key={tab.to} tab={tab} {...cards[tab.to]!} />
        ))}
    </SimpleGrid>
  );
}

export function OverviewPage() {
  const { data, error, updatedAt, refresh, flashing } = useAgentsFeed();
  const { list: blocked } = useBlocked();
  const feeds = useFeeds();
  const now = Date.now();
  const agents = data?.agents ?? [];
  const items = data ? attentionItems(agents, feeds, now) : [];

  return (
    <>
      <PageHeader title="Overview">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
      </PageHeader>
      {/* Above everything, news included: these agents do nothing until you answer. */}
      <BlockedSessions onChange={refresh} />
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={4} />
        )
      ) : (
        <>
          <NewModelNotice />
          <NewProjectsNotice now={now} />
          {agents.length === 0 ? (
            <EmptyState title="No agents yet">
              No agents have reported yet. See the{' '}
              <Anchor component={Link} to="/instructions" size="sm">
                Instructions
              </Anchor>{' '}
              tab.
            </EmptyState>
          ) : (
            <Headline needs={items.length + blocked.length} agents={agents} />
          )}
          <NeedsYou items={items} flashing={flashing} />
          <TabCards agents={agents} feeds={feeds} now={now} />
        </>
      )}
    </>
  );
}

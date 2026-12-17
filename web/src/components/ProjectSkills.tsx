// The Connectors tab's Projects view: each repo's own skills (and MCP servers), how its sessions
// use them, and a push to write more. A project skill is a SKILL.md in the repo's .claude/skills:
// every session in the repo has it, so the project's way of building, testing and shipping is
// written down once instead of re-explained in every prompt.

import { connectorKey, REQUESTS_KEY, type ConnectorItem, type ConnectorsResponse, type ConnectorUseDay } from '@agent-manager-delux/shared';
import { Anchor, Badge, Button, Code, Group, List, Paper, SimpleGrid, Stack, Table, Text, ThemeIcon, Title, UnstyledButton } from '@mantine/core';
import { IconBulb, IconChevronDown, IconChevronRight, IconMessages, IconPlus, IconSparkles } from '@tabler/icons-react';
import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { askInChatPath } from '../lib/askInChat';
import { NewTask } from './NewTask';
import { RelativeTime } from './Time';
import { BeforeAfterTable, EffectBadge, EffectTable } from './ConnectorEffect';
import { SkillSourceButton, SkillSourceModal } from './SkillSource';
import { baselines, beforeAfter, effectOf, type Stats } from '../lib/connectorStats';

interface Used {
  key: string;
  kind: 'skill' | 'mcp';
  name: string;
  calls: number;
  sessions: Set<string>;
  lastAt: string;
}

export interface ProjectSummary {
  project: string;
  /** The repo's own skills and servers, as its PCs' last scans list them. */
  own: ConnectorItem[];
  /** Uses in the project in the period, each connector once. */
  used: Used[];
  ownCalls: number;
  allCalls: number;
  /** Its connectors' days, and the baseline: for each skill's effect. */
  days: ConnectorUseDay[];
  base: Map<string, Stats>;
}

function usedIn(days: ConnectorUseDay[]): Used[] {
  const by = new Map<string, Used>();
  for (const d of days) {
    const u = by.get(d.key) ?? {
      key: d.key,
      kind: d.kind as Used['kind'],
      name: d.name,
      calls: 0,
      sessions: new Set<string>(),
      lastAt: d.lastAt,
    };
    u.calls += d.calls;
    for (const s of d.sessions) u.sessions.add(s);
    if (d.lastAt > u.lastAt) u.lastAt = d.lastAt;
    by.set(d.key, u);
  }
  return [...by.values()].sort((a, b) => b.calls - a.calls);
}

export function summarizeProjects(data: ConnectorsResponse): ProjectSummary[] {
  const base = baselines(data.usage);
  const projects = new Set<string>();
  for (const inv of data.inventories) if (inv.project) projects.add(inv.project);
  for (const d of data.usage) if (d.project) projects.add(d.project);
  return [...projects]
    .map((project) => {
      const own = new Map<string, ConnectorItem>();
      for (const inv of data.inventories) if (inv.project === project) for (const i of inv.items) own.set(connectorKey(i.kind, i.name), i);
      const days = data.usage.filter((d) => d.project === project && d.kind !== 'all' && d.key !== REQUESTS_KEY);
      const used = usedIn(days);
      const ownKeys = new Set(own.keys());
      return {
        project,
        own: [...own.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)),
        used,
        ownCalls: used.filter((u) => ownKeys.has(u.key)).reduce((n, u) => n + u.calls, 0),
        allCalls: used.reduce((n, u) => n + u.calls, 0),
        days,
        base,
      };
    })
    .sort((a, b) => b.allCalls - a.allCalls || a.project.localeCompare(b.project));
}

const SKILL_QUESTION = (project: string) =>
  `Which project skills should ${project} have? Look at the repo, its recent tasks and what its sessions keep doing or being told (how to build, test, run, deploy and release it, its conventions, the steps agents get wrong). ` +
  `Suggest 3 to 5 skills for .claude/skills/<name>/SKILL.md: for each, its name, the description that tells a session when to use it, and what it would say. Put first the ones the sessions would use most, and propose a task to write each.`;

const SKILL_TASK = (project: string) =>
  `Write a project skill for ${project}\n` +
  `Pick something sessions in this repo keep doing or being told (building, running the tests, deploying, a release checklist, a convention) and write it down as a skill: .claude/skills/<name>/SKILL.md, ` +
  `with front matter giving its name and a description that says when a session should use it, then the steps. Keep it short and concrete. Commit it; it shows on the Connectors tab once a session starts in the repo.`;

function WriteSkills({ project, first }: { project: string; first: boolean }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Group gap="xs">
        <Button component={Link} to={askInChatPath(project, SKILL_QUESTION(project))} size="xs" variant="light" leftSection={<IconMessages size={14} />}>
          Suggest skills
        </Button>
        <Button size="xs" variant={first ? 'filled' : 'default'} leftSection={<IconPlus size={14} />} onClick={() => setAdding(true)}>
          Add a task to write one
        </Button>
      </Group>
      <NewTask
        opened={adding}
        onClose={() => setAdding(false)}
        project={project}
        projects={[project]}
        groups={[]}
        initialText={SKILL_TASK(project)}
        onAdded={() => {}}
      />
    </>
  );
}

function Nudge({ project }: { project: string }) {
  return (
    <Paper withBorder radius="md" p="md" style={{ borderLeft: '4px solid var(--mantine-color-yellow-6)' }}>
      <Group gap="sm" align="flex-start" wrap="nowrap">
        <ThemeIcon variant="light" color="yellow" size="lg" radius="xl">
          <IconBulb size={18} />
        </ThemeIcon>
        <Stack gap={6}>
          <Text fw={600}>{project} has no skills of its own yet</Text>
          <Text size="sm">
            A project skill is a <Code>SKILL.md</Code> in the repo's <Code>.claude/skills/&lt;name&gt;/</Code>. Every session in the repo has it, and uses it
            when its description fits the work, so what you'd otherwise explain in every prompt is written down once. Good first ones:
          </Text>
          <List size="sm" spacing={2}>
            <List.Item>How to build and run it, and the test commands that matter</List.Item>
            <List.Item>The deploy or release steps, in order, with the checks between them</List.Item>
            <List.Item>Conventions agents keep getting wrong: naming, where files go, what not to touch</List.Item>
          </List>
          <WriteSkills project={project} first />
        </Stack>
      </Group>
    </Paper>
  );
}

/** A project skill opened: its numbers against the project's other requests, and before and after it was added. */
function SkillNumbers({ item, project, days, base }: { item: ConnectorItem; project: string; days: ConnectorUseDay[]; base: Map<string, Stats> }) {
  const effect = effectOf(days, base);
  const firstUse = days.reduce<string | null>((a, d) => (!a || d.day < a ? d.day : a), null);
  const since = item.addedAt?.slice(0, 10) ?? firstUse;
  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg" py={4}>
      <Stack gap={6}>
        <Text size="sm" fw={600}>
          Requests that used it
        </Text>
        <EffectTable effect={effect} />
      </Stack>
      <Stack gap={6}>
        <Text size="sm" fw={600}>
          {project} before and after
        </Text>
        {since ? (
          <BeforeAfterTable effect={beforeAfter(base, new Set([project]), since)} since={since} guessed={!item.addedAt} />
        ) : (
          <Text size="xs" c="dimmed">
            Not used yet, and its add date isn't known yet: it comes with the PCs' next scan.
          </Text>
        )}
        <div>
          <SkillSourceButton skillKey={connectorKey('skill', item.name)} name={item.name} project={project} />
        </div>
      </Stack>
    </SimpleGrid>
  );
}

function ProjectDetail({ s, onShowAll }: { s: ProjectSummary; onShowAll: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [source, setSource] = useState<ConnectorItem | null>(null);
  const ownKeys = new Set(s.own.map((i) => connectorKey(i.kind, i.name)));
  const uses = new Map(s.used.map((u) => [u.key, u]));
  const skills = s.own.filter((i) => i.kind === 'skill');
  const servers = s.own.filter((i) => i.kind === 'mcp');
  const others = s.used.filter((u) => !ownKeys.has(u.key));
  return (
    <Stack gap="md">
      {source && <SkillSourceModal skillKey={connectorKey('skill', source.name)} name={source.name} project={s.project} onClose={() => setSource(null)} />}
      {skills.length === 0 ? (
        <Nudge project={s.project} />
      ) : (
        <Paper withBorder radius="md" p="md">
          <Group justify="space-between" mb="xs" wrap="wrap">
            <Title order={3} size="h4">
              {s.project}'s skills
            </Title>
            <WriteSkills project={s.project} first={false} />
          </Group>
          <Table verticalSpacing="xs" fz="sm" aria-label={`${s.project}'s skills`}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Skill</Table.Th>
                <Table.Th>Uses</Table.Th>
                <Table.Th>Last used</Table.Th>
                <Table.Th>Worth it?</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {skills.map((i) => {
                const key = connectorKey(i.kind, i.name);
                const u = uses.get(key);
                const days = s.days.filter((d) => d.key === key);
                const effect = effectOf(days, s.base);
                const isOpen = open === key;
                return (
                  <Fragment key={i.name}>
                    <Table.Tr style={{ cursor: 'pointer' }} onClick={() => setOpen(isOpen ? null : key)}>
                      <Table.Td>
                        <Group gap={6} wrap="nowrap" align="flex-start">
                          {isOpen ? <IconChevronDown size={14} style={{ marginTop: 3 }} /> : <IconChevronRight size={14} style={{ marginTop: 3 }} />}
                          <div>
                            <UnstyledButton
                              onClick={(e) => {
                                e.stopPropagation();
                                setSource(i);
                              }}
                              title="View its source"
                            >
                              <Text size="sm" fw={600} c="violet">
                                /{i.name}
                              </Text>
                            </UnstyledButton>
                            {i.description && (
                              <Text size="xs" c="dimmed" lineClamp={isOpen ? undefined : 2}>
                                {i.description}
                              </Text>
                            )}
                          </div>
                        </Group>
                      </Table.Td>
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>
                        {u ? (
                          `${u.calls} in ${u.sessions.size} session${u.sessions.size === 1 ? '' : 's'}`
                        ) : (
                          <Badge size="sm" variant="light" color="gray">
                            Unused
                          </Badge>
                        )}
                      </Table.Td>
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>{u ? <RelativeTime iso={u.lastAt} /> : '–'}</Table.Td>
                      <Table.Td>
                        <EffectBadge effect={effect} />
                      </Table.Td>
                    </Table.Tr>
                    {isOpen && (
                      <Table.Tr>
                        <Table.Td colSpan={4}>
                          <SkillNumbers item={i} project={s.project} days={days} base={s.base} />
                        </Table.Td>
                      </Table.Tr>
                    )}
                  </Fragment>
                );
              })}
            </Table.Tbody>
          </Table>
          <Text size="xs" c="dimmed" mt="xs">
            Click a skill's name for its source, or its row for every number.
          </Text>
          {skills.some((i) => !uses.has(connectorKey(i.kind, i.name))) && (
            <Text size="xs" c="dimmed" mt="xs">
              An unused skill usually has a description that doesn't say when to use it: sessions pick a skill by its description.
            </Text>
          )}
        </Paper>
      )}
      {servers.length > 0 && (
        <Text size="sm">
          MCP servers of its own:{' '}
          {servers.map((i) => `${i.name}${uses.get(connectorKey(i.kind, i.name)) ? ` (${uses.get(connectorKey(i.kind, i.name))!.calls})` : ''}`).join(', ')}
        </Text>
      )}
      <Paper withBorder radius="md" p="md">
        <Group justify="space-between" mb="xs">
          <Title order={3} size="h4">
            Also used in {s.project}
          </Title>
          <Anchor size="sm" component="button" onClick={onShowAll}>
            Every connector
          </Anchor>
        </Group>
        {others.length === 0 ? (
          <Text size="sm" c="dimmed">
            No other skill or MCP server was used here in this period.
          </Text>
        ) : (
          <Group gap="xs">
            {others.slice(0, 30).map((u) => (
              <Badge
                key={u.key}
                variant="light"
                color={u.kind === 'skill' ? 'violet' : 'blue'}
                leftSection={u.kind === 'skill' ? <IconSparkles size={12} /> : undefined}
              >
                {u.name} · {u.calls}
              </Badge>
            ))}
          </Group>
        )}
      </Paper>
    </Stack>
  );
}

export function ProjectSkills({
  data,
  project,
  onPick,
  onShowAll,
}: {
  data: ConnectorsResponse;
  project: string | null;
  onPick: (p: string) => void;
  onShowAll: () => void;
}) {
  const summaries = useMemo(() => summarizeProjects(data), [data]);
  const picked = project ? summaries.find((s) => s.project === project) : null;
  if (project) {
    return picked ? <ProjectDetail s={picked} onShowAll={onShowAll} /> : <Nudge project={project} />;
  }
  if (!summaries.length) {
    return (
      <Text size="sm" c="dimmed">
        No project has sent its skills yet. Each repo's are sent when a session starts in it, once its PC's agentctl has updated itself.
      </Text>
    );
  }
  const without = summaries.filter((s) => !s.own.some((i) => i.kind === 'skill')).length;
  return (
    <Stack gap="sm">
      {summaries.length > 0 && (
        <Text size="sm" c="dimmed">
          {without ? `${without} of ${summaries.length} projects have no skills of their own yet. ` : 'Every project has skills of its own. '}
          Open one to see its skills, how its sessions use them, and to write more.
        </Text>
      )}
      <SimpleGrid cols={{ base: 1, xs: 2, md: 3, xl: 4 }} spacing="sm">
        {summaries.map((s) => {
          const skills = s.own.filter((i) => i.kind === 'skill').length;
          return (
            <Paper
              key={s.project}
              withBorder
              radius="md"
              p="sm"
              style={{
                cursor: 'pointer',
                borderLeft: `4px solid var(--mantine-color-${skills ? 'violet' : 'yellow'}-6)`,
              }}
              onClick={() => onPick(s.project)}
              aria-label={`${s.project}: ${skills} skills. Open`}
            >
              <Group justify="space-between" wrap="nowrap" gap="xs">
                <Text fw={600} truncate="end">
                  {s.project}
                </Text>
                {skills ? (
                  <Badge variant="light" color="violet">
                    {skills} skill{skills === 1 ? '' : 's'}
                  </Badge>
                ) : (
                  <Badge variant="light" color="yellow">
                    No skills yet
                  </Badge>
                )}
              </Group>
              <Text size="xs" c="dimmed" mt={4}>
                {s.allCalls ? `${s.allCalls} uses in this period${skills ? `, ${s.ownCalls} of its own skills'` : ''}` : 'No uses in this period'}
              </Text>
            </Paper>
          );
        })}
      </SimpleGrid>
    </Stack>
  );
}

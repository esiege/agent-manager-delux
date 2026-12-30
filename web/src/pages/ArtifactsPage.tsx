// The Artifacts tab: every Claude artifact (a page published on claude.ai) made for the projects, the
// latest published first. agentctl finds them in the sessions' transcripts; releases and feedback
// requests bring in the ones they link to. The pages themselves stay on claude.ai.

import type { ArtifactRow, ArtifactsResponse } from '@agent-manager-delux/shared';
import { ActionIcon, Anchor, Badge, Button, Group, Menu, Paper, Select, Stack, Switch, Table, Text, TextInput, Tooltip } from '@mantine/core';
import { IconCopy, IconDots, IconExternalLink, IconEye, IconEyeOff, IconSearch } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { FilterBar } from '../components/FilterBar';
import { PageHeader } from '../components/PageHeader';
import { StackScroll } from '../components/StackScroll';
import { EmptyState, LoadError, TableSkeleton } from '../components/States';
import { RelativeTime, UpdatedAgo } from '../components/Time';
import { api, toRequestError } from '../lib/api';
import { filterArtifacts, isOffList, NO_PROJECT, projectCounts } from '../lib/artifacts';
import { notifyError, notifySuccess } from '../lib/notify';
import { useUrlState } from '../lib/urlState';
import { usePolling } from '../lib/usePolling';

const NONE: ArtifactRow[] = [];
/** Rows shown at first, and added by Show more. */
const PAGE = 100;
/** Links to releases and requests shown before "+3". */
const MENTIONS_SHOWN = 2;

function MadeBy({ artifact }: { artifact: ArtifactRow }) {
  if (!artifact.agentId) return <Text size="sm" c="dimmed">{artifact.machine ?? '–'}</Text>;
  return (
    <Stack gap={0}>
      <Anchor component={Link} to={`/agents/detail?id=${encodeURIComponent(artifact.agentId)}`} size="sm">
        {artifact.agentName ?? artifact.agentId}
      </Anchor>
      <Text size="xs" c="dimmed">
        {[artifact.loop, artifact.machine].filter(Boolean).join(' · ')}
      </Text>
    </Stack>
  );
}

/** The releases and feedback requests that link to it. */
function Mentions({ artifact }: { artifact: ArtifactRow }) {
  const { mentions } = artifact;
  if (!mentions.length) return <Text size="sm" c="dimmed">–</Text>;
  const rest = mentions.slice(MENTIONS_SHOWN);
  return (
    <Stack gap={2}>
      {mentions.slice(0, MENTIONS_SHOWN).map((m) => (
        <Anchor key={`${m.kind}:${m.id}`} component={Link} to={`/${m.kind === 'release' ? 'releases' : 'feedback'}?id=${encodeURIComponent(m.id)}`} size="xs" lineClamp={1}>
          {m.kind === 'release' ? 'Release' : 'Feedback'}: {m.label}
        </Anchor>
      ))}
      {rest.length > 0 && (
        <Tooltip label={rest.map((m) => m.label).join(' · ')} multiline maw={360}>
          <Text size="xs" c="dimmed" w="fit-content">
            +{rest.length} more
          </Text>
        </Tooltip>
      )}
    </Stack>
  );
}

function RowMenu({ artifact, onHide }: { artifact: ArtifactRow; onHide: (hidden: boolean) => void }) {
  const copy = () =>
    navigator.clipboard.writeText(artifact.url).then(
      () => notifySuccess('Link copied'),
      () => notifyError(new Error("Couldn't copy the link")),
    );
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" aria-label={`More for ${artifact.title ?? 'this artifact'}`}>
          <IconDots size={16} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item leftSection={<IconCopy size={14} />} onClick={() => void copy()}>
          Copy link
        </Menu.Item>
        {artifact.hiddenAt ? (
          <Menu.Item leftSection={<IconEye size={14} />} onClick={() => onHide(false)}>
            Show in the list again
          </Menu.Item>
        ) : (
          <Menu.Item leftSection={<IconEyeOff size={14} />} onClick={() => onHide(true)}>
            Hide from the list
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

export function ArtifactsPage() {
  const { params, update } = useUrlState();
  const project = params.get('project');
  const search = params.get('q') ?? '';
  const showHidden = params.get('hidden') === '1';
  const [shown, setShown] = useState(PAGE);
  const { data, error, updatedAt, refresh } = usePolling<ArtifactsResponse>('artifacts', (signal) => api.artifacts(signal), { intervalMs: 120_000 });
  const all = data?.artifacts ?? NONE;
  const projects = useMemo(() => projectCounts(all, showHidden), [all, showHidden]);
  const rows = useMemo(() => filterArtifacts(all, { project, search, showHidden }), [all, project, search, showHidden]);
  const offList = all.filter(isOffList).length;

  const hide = (artifact: ArtifactRow, hidden: boolean) => {
    api.hideArtifact(artifact.url, hidden).then(
      () => {
        notifySuccess(hidden ? 'Hidden. Its page on claude.ai is still there.' : 'Back in the list');
        refresh();
      },
      (e: unknown) => notifyError(toRequestError(e)),
    );
  };

  return (
    <>
      <PageHeader title="Artifacts">
        <UpdatedAgo updatedAt={updatedAt} error={error} />
      </PageHeader>
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={8} />
        )
      ) : all.length === 0 ? (
        <EmptyState title="No artifacts yet">When an agent publishes a Claude artifact (a guide, a mockup, a report), it shows here once its request ends. Nothing to set up.</EmptyState>
      ) : (
        <>
          <FilterBar activeCount={[project, search, showHidden].filter(Boolean).length}>
            <Select
              label="Project"
              placeholder="All projects"
              data={projects.map((p) => ({ value: p.project, label: `${p.project} (${p.count})` }))}
              value={project}
              onChange={(value) => update({ project: value })}
              clearable
              searchable
              w={260}
            />
            <TextInput
              label="Search"
              placeholder="Title, agent or loop"
              leftSection={<IconSearch size={14} />}
              value={search}
              onChange={(e) => update({ q: e.currentTarget.value })}
              w={240}
            />
            {(offList > 0 || showHidden) && (
              <Switch label={`Show hidden and deleted (${offList})`} checked={showHidden} onChange={(e) => update({ hidden: e.currentTarget.checked ? '1' : null })} mb={8} />
            )}
          </FilterBar>
          {rows.length === 0 ? (
            <EmptyState title="Nothing matches">No artifact fits these filters.</EmptyState>
          ) : (
            <Paper withBorder radius="md">
              <StackScroll minWidth={860}>
                <Table highlightOnHover verticalSpacing="xs" fz="sm" aria-label="Artifacts">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Artifact</Table.Th>
                      <Table.Th>Project</Table.Th>
                      <Table.Th>Made by</Table.Th>
                      <Table.Th>Linked from</Table.Th>
                      <Table.Th>Updated</Table.Th>
                      <Table.Th w={40} aria-label="Actions" />
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.slice(0, shown).map((a) => (
                      <Table.Tr key={a.id} opacity={isOffList(a) ? 0.6 : 1}>
                        <Table.Td maw={420}>
                          <Group gap={6} wrap="nowrap">
                            <Anchor href={a.url} target="_blank" rel="noreferrer" fw={600} size="sm" style={{ overflowWrap: 'anywhere' }}>
                              {a.title ?? 'Untitled artifact'} <IconExternalLink size={12} aria-label="opens on claude.ai" />
                            </Anchor>
                            {a.deletedAt && <Badge color="red" variant="light" size="sm">Deleted</Badge>}
                            {a.hiddenAt && <Badge color="gray" variant="light" size="sm">Hidden</Badge>}
                          </Group>
                          {a.description && (
                            <Text size="xs" c="dimmed" lineClamp={2}>
                              {a.description}
                            </Text>
                          )}
                        </Table.Td>
                        <Table.Td>{a.project ?? NO_PROJECT}</Table.Td>
                        <Table.Td>
                          <MadeBy artifact={a} />
                        </Table.Td>
                        <Table.Td maw={300}>
                          <Mentions artifact={a} />
                        </Table.Td>
                        <Table.Td style={{ whiteSpace: 'nowrap' }}>
                          <RelativeTime iso={a.updatedAt} />
                          {a.publishes.length > 1 && (
                            <Text size="xs" c="dimmed">
                              {a.publishes.length} versions
                            </Text>
                          )}
                        </Table.Td>
                        <Table.Td>
                          <RowMenu artifact={a} onHide={(hidden) => hide(a, hidden)} />
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </StackScroll>
            </Paper>
          )}
          {rows.length > shown && (
            <Button variant="default" mt="sm" onClick={() => setShown(shown + PAGE)}>
              Show more ({rows.length - shown})
            </Button>
          )}
        </>
      )}
    </>
  );
}

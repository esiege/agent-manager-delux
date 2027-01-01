// Settings: every name projects go by, with what's under each, to rename one everywhere, make two
// names one, or take a stray one away (api/src/handlers/projectNames.ts). The work runs in steps this
// page asks for: closed halfway, it goes on when the page is opened again.

import {
  alikeProjects,
  PROJECT_NAME_KINDS,
  type ProjectNameJob,
  type ProjectNameKind,
  type ProjectNamesResponse,
  type ProjectNameUse,
  type ProjectRenameCheck,
  type ProjectRenameProgress,
} from '@agent-manager-delux/shared';
import { Alert, Anchor, Autocomplete, Button, Group, List, Loader, Modal, Paper, Stack, Table, Text, Title } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { setRenamedProjects } from '../lib/siteProject';
import { RelativeTime } from './Time';

/** Rows shown before "Show all". */
const SHOWN = 12;

const holds = (n: ProjectNameUse, max = 4): string => {
  const kinds = (Object.keys(PROJECT_NAME_KINDS) as ProjectNameKind[]).filter((k) => n.counts[k]);
  const shown = kinds.slice(0, max).map((k) => `${n.counts[k]!.toLocaleString()} ${PROJECT_NAME_KINDS[k][n.counts[k] === 1 ? 0 : 1]}`);
  return kinds.length > max ? `${shown.join(', ')} and more` : shown.join(', ');
};

interface Ask {
  from: string;
  /** Null: remove it. */
  to: string | null;
}

export function ProjectNames() {
  const [data, setData] = useState<ProjectNamesResponse | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [job, setJob] = useState<ProjectNameJob | null>(null);
  const [stuck, setStuck] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [all, setAll] = useState(false);

  const load = useCallback(
    (signal?: AbortSignal) =>
      api
        .projectNames(signal)
        .then((res) => {
          setData(res);
          setJob(res.job);
          setFailed(null);
          setRenamedProjects(res.rules.flatMap((r) => (r.to === null ? [] : [{ from: r.from, to: r.to }])));
        })
        .catch((e: Error) => !signal?.aborted && setFailed(e.message)),
    [],
  );
  useEffect(() => {
    const ctl = new AbortController();
    void load(ctl.signal);
    return () => ctl.abort();
  }, [load]);

  // One step after another until it's done.
  const running = job !== null && stuck === null;
  const startedAt = job?.startedAt;
  useEffect(() => {
    if (!running) return;
    const ctl = new AbortController();
    void (async () => {
      let last: ProjectNameJob | null = null;
      try {
        for (;;) {
          const p: ProjectRenameProgress = await api.stepProjectRename(ctl.signal);
          if (ctl.signal.aborted) return;
          if (!p.job) {
            setJob(null);
            notifySuccess(
              `Done: ${p.moved.toLocaleString()} ${p.moved === 1 ? 'record' : 'records'} changed${last ? ` for ${last.to ?? last.from}` : ''}.${p.note ? ` ${p.note}` : ''}`,
            );
            return void load();
          }
          last = p.job;
          setJob(p.job);
          if (p.wait) await new Promise((r) => setTimeout(r, p.wait * 1000));
          if (ctl.signal.aborted) return;
        }
      } catch (e) {
        if (!ctl.signal.aborted) setStuck((e as Error).message);
      }
    })();
    return () => ctl.abort();
  }, [running, startedAt, load]);

  const forget = async (from: string) => {
    try {
      const { rules } = await api.forgetProjectName(from);
      setData((d) => d && { ...d, rules });
      setRenamedProjects(rules.flatMap((r) => (r.to === null ? [] : [{ from: r.from, to: r.to }])));
    } catch (e) {
      notifyError(e, "Couldn't change it");
    }
  };

  const names = data?.names ?? [];
  const sorted = [...names].sort((a, b) => b.total - a.total);
  const alike = alikeProjects(names);
  const busy = job !== null;

  return (
    <div id="project-names">
      <Title order={2} size="h4" mt="xl" mb={4}>
        Project names
      </Title>
      <Text size="sm" c="dimmed" mb="sm" maw={720}>
        Rename a project everywhere its name is used, make two names one, or remove a stray one. PCs name a project after its folder, so the old name is turned
        into the new one whenever it comes in: no folder has to be renamed. Text that people and agents wrote stays as it is.
      </Text>

      {failed && !data && (
        <Text size="sm" c="red">
          Couldn't load the project names: {failed}
        </Text>
      )}
      {!data && !failed && <Loader size="sm" />}

      {job && (
        <Alert
          color={stuck ? 'red' : 'blue'}
          mb="md"
          maw={980}
          title={job.to === null ? `Removing ${job.from}` : job.merge ? `Merging ${job.from} into ${job.to}` : `Renaming ${job.from} to ${job.to}`}
        >
          <Group gap="sm">
            {!stuck && <Loader size="xs" />}
            <Text size="sm">
              {job.moved.toLocaleString()} {job.moved === 1 ? 'record' : 'records'} changed so far.{' '}
              {stuck ? `It stopped: ${stuck}` : 'Keep this page open; if you close it, it goes on when you open it again.'}
            </Text>
            {stuck && (
              <Button size="xs" onClick={() => setStuck(null)}>
                Go on
              </Button>
            )}
          </Group>
        </Alert>
      )}

      {data && (
        <Stack gap="md" maw={980}>
          {alike.length > 0 && (
            <Paper withBorder radius="md" p="md">
              <Text fw={600} mb="xs">
                These look like one project
              </Text>
              <Stack gap="xs">
                {alike.map(([main, ...others]) =>
                  others.map((o) => (
                    <Group key={`${main!.name}/${o.name}`} gap="sm" justify="space-between" wrap="wrap">
                      <Text size="sm">
                        <b>{o.name}</b> ({holds(o, 2)}) and <b>{main!.name}</b> ({holds(main!, 2)})
                      </Text>
                      <Group gap="xs">
                        <Button size="xs" variant="light" disabled={busy} onClick={() => setAsk({ from: o.name, to: main!.name })}>
                          Merge into {main!.name}
                        </Button>
                        <Button size="xs" variant="subtle" color="gray" disabled={busy} onClick={() => setAsk({ from: main!.name, to: o.name })}>
                          Into {o.name}
                        </Button>
                      </Group>
                    </Group>
                  )),
                )}
              </Stack>
            </Paper>
          )}

          <Table.ScrollContainer minWidth={640}>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Name</Table.Th>
                  <Table.Th>What's under it</Table.Th>
                  <Table.Th>PCs</Table.Th>
                  <Table.Th>Last change</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {(all ? sorted : sorted.slice(0, SHOWN)).map((n) => (
                  <Table.Tr key={n.name}>
                    <Table.Td fw={600}>{n.name}</Table.Td>
                    <Table.Td>
                      <Text size="sm">{holds(n)}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">{n.machines.join(', ') || '-'}</Text>
                    </Table.Td>
                    <Table.Td>{n.lastAt ? <RelativeTime iso={n.lastAt} size="sm" /> : '-'}</Table.Td>
                    <Table.Td>
                      <Group gap={4} wrap="nowrap" justify="flex-end">
                        <Button
                          size="compact-sm"
                          variant="light"
                          disabled={busy}
                          onClick={() => setAsk({ from: n.name, to: '' })}
                          aria-label={`Rename ${n.name}`}
                        >
                          Rename
                        </Button>
                        <Button
                          size="compact-sm"
                          variant="subtle"
                          color="red"
                          disabled={busy}
                          onClick={() => setAsk({ from: n.name, to: null })}
                          aria-label={`Remove ${n.name}`}
                        >
                          Remove
                        </Button>
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {sorted.length > SHOWN && (
            <Anchor component="button" size="sm" onClick={() => setAll(!all)} style={{ alignSelf: 'flex-start' }}>
              {all ? 'Show fewer' : `Show all ${sorted.length}`}
            </Anchor>
          )}

          {data.rules.length > 0 && (
            <Paper withBorder radius="md" p="md">
              <Text fw={600}>Old names</Text>
              <Text size="xs" c="dimmed" mb="xs">
                What comes in under one of these goes to its new name. Stop it only if the old name should be a project of its own again.
              </Text>
              <Stack gap={4}>
                {data.rules.map((r) => (
                  <Group key={r.from} gap="sm">
                    <Text size="sm">
                      {r.from}{' '}
                      {r.to === null ? (
                        'is left out'
                      ) : (
                        <>
                          is now <b>{r.to}</b>
                        </>
                      )}
                    </Text>
                    <RelativeTime iso={r.at} size="xs" c="dimmed" />
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="gray"
                      disabled={busy}
                      onClick={() => void forget(r.from)}
                      aria-label={`Stop renaming ${r.from}`}
                    >
                      Stop
                    </Button>
                  </Group>
                ))}
              </Stack>
            </Paper>
          )}
        </Stack>
      )}

      {ask && (
        <RenameDialog
          key={`${ask.from}/${ask.to}`}
          ask={ask}
          names={names.map((n) => n.name).filter((n) => n !== ask.from)}
          onClose={() => setAsk(null)}
          onStarted={(p) => {
            setAsk(null);
            setStuck(null);
            setJob(p.job);
          }}
        />
      )}
    </div>
  );
}

/** Asks for the new name, then says what will happen before anything does. */
function RenameDialog({ ask, names, onClose, onStarted }: { ask: Ask; names: string[]; onClose: () => void; onStarted: (p: ProjectRenameProgress) => void }) {
  const [to, setTo] = useState(ask.to ?? '');
  const [check, setCheck] = useState<ProjectRenameCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const look = useCallback(
    async (name: string | null) => {
      setBusy(true);
      setError(null);
      try {
        setCheck(await api.checkProjectRename(ask.from, name));
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [ask.from],
  );
  // Removing and merging name both already: straight to what it does.
  useEffect(() => {
    if (ask.to !== '') void look(ask.to);
  }, [ask.to, look]);

  const go = async () => {
    if (!check) return;
    setBusy(true);
    setError(null);
    try {
      onStarted(await api.renameProject({ from: check.from, to: check.to, merge: check.merge }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const title = ask.to === null ? `Remove ${ask.from}` : check?.merge ? `Merge ${ask.from} into ${check.to}` : `Rename ${ask.from}`;
  return (
    <Modal opened onClose={onClose} title={title} size="lg">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void (check ? go() : look(ask.to === null ? null : to));
        }}
      >
        <Stack gap="md">
          {ask.to !== null && (
            <Autocomplete
              label="New name"
              description="Pick a name that's in use to make the two one."
              data={names}
              value={to}
              onChange={(v) => {
                setTo(v);
                setCheck(null);
                setError(null);
              }}
              maxLength={120}
              data-autofocus
            />
          )}
          {check && check.problems.length > 0 && (
            <Alert color="orange" title="Not yet">
              {check.problems.map((p) => (
                <Text key={p} size="sm">
                  {p}
                </Text>
              ))}
            </Alert>
          )}
          {check && check.problems.length === 0 && <What check={check} />}
          {error && (
            <Text size="sm" c="red" role="alert">
              {error}
            </Text>
          )}
          <Group justify="flex-end" gap="sm">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            {check && check.problems.length === 0 ? (
              <Button type="submit" loading={busy} color={check.to === null || check.merge ? 'red' : undefined}>
                {check.to === null ? 'Remove' : check.merge ? 'Merge' : 'Rename'}
              </Button>
            ) : (
              ask.to !== null && (
                <Button type="submit" loading={busy} disabled={!to.trim() || check !== null}>
                  Continue
                </Button>
              )
            )}
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

function What({ check }: { check: ProjectRenameCheck }) {
  const { from, to, merge, rekeyed } = check;
  return (
    <List size="sm" spacing={4}>
      {to === null ? (
        <>
          <List.Item>Its sessions, feedback and test runs stay, under no project.</List.Item>
          <List.Item>Its list of tests, connectors and retros are deleted.</List.Item>
          <List.Item>Sessions that run in its folder from now on count under no project.</List.Item>
        </>
      ) : (
        <>
          <List.Item>
            Everything of {from} goes to <b>{to}</b>: tasks, loops, releases, assets, chats, feedback, sessions, tests and settings, and its Google Drive folder
            if it has one.
          </List.Item>
          {merge && <List.Item>The two can't be taken apart again. Where both have a setting, {to}'s stays.</List.Item>}
          {merge && <List.Item>If both have a lead loop, {to}'s stays the lead.</List.Item>}
          {rekeyed.length > 0 && (
            <List.Item>
              {rekeyed.length} {rekeyed.length === 1 ? 'task gets' : 'tasks get'} a new key, as {to} has one with the same: {rekeyed.slice(0, 6).join(', ')}
              {rekeyed.length > 6 ? ` and ${rekeyed.length - 6} more` : ''}.
            </List.Item>
          )}
          <List.Item>The folders on your PCs keep their names, and old links still work.</List.Item>
        </>
      )}
    </List>
  );
}

// Release settings, from the Releases tab: when a game releases (the cadence) and how its version
// goes up (MAJOR.MINOR.PATCH), for every game or one game. Agents read them with `agentctl release
// plan`, which this modal previews for the game picked. Request one now asks for a release of that
// game straight away: a High priority task on its board, and its lead loop asked.

import {
  DEFAULT_RELEASE_SETTINGS,
  RELEASE_CADENCE_LABEL,
  SEMVER_DOCS,
  STORIES_MAX,
  type ReleaseCadence,
  type ReleasePlan,
  type ReleaseSettingsRecord,
  type ReleaseSettingsValues,
} from '@agent-manager-delux/shared';
import { Alert, Anchor, Badge, Button, Chip, Divider, Group, Modal, NumberInput, Paper, SegmentedControl, Select, Stack, Switch, Table, Text, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconInfoCircle, IconRocket } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { notifyError, notifyInfo, notifySuccess } from '../lib/notify';
import { taskPath } from '../lib/tasks';

const EVERY_GAME = '';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const CADENCE_ABOUT: Record<ReleaseCadence, string> = {
  manual: 'Agents release when you ask, or when a piece of work is ready to ship.',
  scheduled: 'Agents release at a set time on the days you pick, when anything was finished since the last release.',
  progress: 'Agents release once enough stories are finished since the last release.',
};

/** "v1.46.2" read as its three parts, to show what each would become. */
function example(plan: ReleasePlan | null) {
  return plan?.last?.version ?? 'v1.4.2';
}

/** Request one now: asks for a release of the game straight away, or says one was asked for and stands. */
function RequestNow({ game, plan, busy, onRequest }: { game: string; plan: ReleasePlan | null; busy: boolean; onRequest: () => void }) {
  const asked = plan?.requested ?? null;
  return (
    <Group justify="space-between" wrap="nowrap" gap="sm" align="center">
      <Text size="xs" c="dimmed">
        {asked ? (
          <>
            You asked for one {new Date(asked.at).toLocaleString()}
            {asked.task && (
              <>
                {' '}
                as{' '}
                <Anchor component={Link} to={taskPath(game, asked.task)} size="xs">
                  {asked.task}
                </Anchor>
              </>
            )}
            . It stands until a release of {game} goes out.
          </>
        ) : (
          <>Need a build now? This adds a High priority task to {game}'s board and asks its lead loop to ship one.</>
        )}
      </Text>
      <Button size="xs" color="orange" variant={asked ? 'light' : 'filled'} leftSection={<IconRocket size={14} />} onClick={onRequest} loading={busy} disabled={Boolean(asked) || !plan} style={{ flexShrink: 0 }}>
        {asked ? 'Requested' : 'Request one now'}
      </Button>
    </Group>
  );
}

function Preview({ plan, loading }: { plan: ReleasePlan | null; loading: boolean }) {
  if (loading && !plan)
    return (
      <Text size="xs" c="dimmed">
        Working out the next release…
      </Text>
    );
  if (!plan) return null;
  return (
    <Alert variant="light" color={plan.due ? 'green' : 'blue'} icon={<IconInfoCircle size={16} />} title={plan.due ? 'A release is due' : 'Next release (as saved)'}>
      <Stack gap={4}>
        <Text size="sm">
          Last: <b>{plan.last ? plan.last.version : 'none yet'}</b> · {plan.storiesSince} {plan.storiesSince === 1 ? 'story' : 'stories'} finished since
          {plan.next && (
            <>
              {' '}
              · next: <b>{plan.next}</b> ({plan.bump}: {plan.storiesSinceMinor} stories and {plan.releasesSinceMinor} releases since MINOR last went up)
            </>
          )}
          {plan.hotfix && plan.hotfix !== plan.next && <> · a critical fix: {plan.hotfix}</>}
        </Text>
        <Text size="xs" c="dimmed">
          {plan.why}
          {plan.nextAt && ` Next scheduled: ${new Date(plan.nextAt).toLocaleString()}.`}
        </Text>
      </Stack>
    </Alert>
  );
}

export function ReleaseSettings({
  opened,
  onClose,
  games,
  initialGame,
  onRequested,
}: {
  opened: boolean;
  onClose: () => void;
  games: string[];
  initialGame: string | null;
  /** After Request one now: the Releases tab shows it as incoming. */
  onRequested?: () => void;
}) {
  const [records, setRecords] = useState<ReleaseSettingsRecord[] | null>(null);
  const [game, setGame] = useState<string>(EVERY_GAME);
  const [draft, setDraft] = useState<ReleaseSettingsValues>(DEFAULT_RELEASE_SETTINGS);
  const [plan, setPlan] = useState<ReleasePlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [requesting, setRequesting] = useState(false);
  // On a phone: full screen, and the cadence choices one under another.
  const narrow = useMediaQuery('(max-width: 36em)') ?? false;

  useEffect(() => {
    if (!opened) return;
    setGame(initialGame ?? EVERY_GAME);
    const ctl = new AbortController();
    api
      .releaseSettings(ctl.signal)
      .then((r) => setRecords(r.settings))
      .catch((e) => !ctl.signal.aborted && notifyError(e, "Couldn't load the release settings"));
    return () => ctl.abort();
    // Only as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  const own = records?.find((r) => r.game.toLowerCase() === game.toLowerCase()) ?? null;
  const fallback = records?.find((r) => r.game === EVERY_GAME) ?? null;
  // The form starts from what the game goes by: its own, else the default, else the built-in.
  useEffect(() => {
    if (!records) return;
    const start = own?.values ??
      fallback?.values ?? {
        ...DEFAULT_RELEASE_SETTINGS,
        timeZone: localZone(),
      };
    setDraft(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records, game]);

  useEffect(() => {
    if (!opened || !game) {
      setPlan(null);
      return;
    }
    const ctl = new AbortController();
    setPlanLoading(true);
    api
      .releasePlan(game, ctl.signal)
      .then(setPlan)
      .catch(() => !ctl.signal.aborted && setPlan(null))
      .finally(() => !ctl.signal.aborted && setPlanLoading(false));
    return () => ctl.abort();
  }, [opened, game, records]);

  const gameChoices = useMemo(() => {
    const named = new Set([...games, ...(records ?? []).map((r) => r.game).filter(Boolean)]);
    return [{ value: EVERY_GAME, label: 'Every project (the default)' }, ...[...named].sort((a, b) => a.localeCompare(b)).map((g) => ({ value: g, label: g }))];
  }, [games, records]);

  const set = (patch: Partial<ReleaseSettingsValues>) => setDraft((d) => ({ ...d, ...patch }));
  const save = async (values: ReleaseSettingsValues | null) => {
    setBusy(true);
    try {
      await api.saveReleaseSettings({ game, values });
      const fresh = await api.releaseSettings();
      setRecords(fresh.settings);
      notifySuccess(values ? `Release settings saved for ${game || 'every project'}` : `${game} goes by the default again`);
    } catch (e) {
      notifyError(e, "Couldn't save the release settings");
    } finally {
      setBusy(false);
    }
  };

  const requestNow = async () => {
    setRequesting(true);
    try {
      const res = await api.requestRelease(game);
      setPlan(res.plan);
      onRequested?.();
      if (res.created) notifySuccess(res.delivery);
      else notifyInfo(res.delivery, 'Already asked for');
    } catch (e) {
      notifyError(e, "Couldn't ask for a release");
    } finally {
      setRequesting(false);
    }
  };

  const v = example(plan);
  const parts = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(v);
  const [maj, min, pat] = parts ? [Number(parts[1]), Number(parts[2]), Number(parts[3] ?? 0)] : [1, 4, 2];
  const goesBy = own ? 'its own settings' : fallback ? 'the default for every project' : 'the built-in settings';

  return (
    <Modal opened={opened} onClose={onClose} title={<Text fw={600}>Release settings</Text>} size="lg" fullScreen={narrow}>
      <Stack gap="md">
        <div>
          <Select
            label="For"
            data={gameChoices}
            value={game}
            onChange={(g) => setGame(g ?? EVERY_GAME)}
            allowDeselect={false}
            searchable
            size="sm"
            comboboxProps={{ withinPortal: true }}
          />
          {game && (
            <Text size="xs" c="dimmed" mt={4}>
              {game} goes by {goesBy}.{!own && ' Saving gives it settings of its own.'}
            </Text>
          )}
        </div>

        <Divider label="Cadence: when to release" labelPosition="left" />
        <SegmentedControl
          fullWidth
          orientation={narrow ? 'vertical' : 'horizontal'}
          size="sm"
          data={(Object.keys(RELEASE_CADENCE_LABEL) as ReleaseCadence[]).map((c) => ({ value: c, label: RELEASE_CADENCE_LABEL[c] }))}
          value={draft.cadence}
          onChange={(c) => set({ cadence: c as ReleaseCadence })}
        />
        <Text size="xs" c="dimmed" mt={-8}>
          {CADENCE_ABOUT[draft.cadence]}
        </Text>
        {draft.cadence === 'scheduled' && (
          <Stack gap="xs">
            <Chip.Group multiple value={draft.days.map(String)} onChange={(d) => set({ days: d.map(Number).sort((a, b) => a - b) })}>
              <Group gap={6}>
                {DAYS.map((d, i) => (
                  <Chip key={d} value={String(i)} size="xs">
                    {d}
                  </Chip>
                ))}
              </Group>
            </Chip.Group>
            <Group gap="sm" align="flex-end">
              <TextInput label="At" type="time" size="xs" w={120} value={draft.time} onChange={(e) => set({ time: e.currentTarget.value })} />
              <TextInput label="Time zone" size="xs" w={220} value={draft.timeZone} onChange={(e) => set({ timeZone: e.currentTarget.value.trim() })} />
              {draft.timeZone !== localZone() && (
                <Button variant="subtle" size="compact-xs" onClick={() => set({ timeZone: localZone() })}>
                  Use mine ({localZone()})
                </Button>
              )}
            </Group>
          </Stack>
        )}
        {draft.cadence === 'progress' && (
          <NumberInput
            label="Release after this many finished stories"
            description="Stories an agent named with agentctl story and reported done; a report without a story counts as one."
            size="xs"
            w={320}
            min={1}
            max={STORIES_MAX}
            value={draft.progressStories}
            onChange={(n) =>
              set({
                progressStories: typeof n === 'number' ? n : Number(n) || 1,
              })
            }
          />
        )}
        <Switch
          size="sm"
          checked={draft.hotfixes}
          onChange={(e) => set({ hotfixes: e.currentTarget.checked })}
          label="Critical fixes can release any time"
          description="A fix that can't wait goes out as a patch release, between the ones the cadence sets."
        />

        <Paper withBorder radius="md" p="sm">
          <Stack gap="xs">
            <Group gap="xs" align="baseline">
              <Text fw={600} size="sm">
                Versioning
              </Text>
              <Text ff="monospace" size="sm" c="dimmed">
                MAJOR.MINOR.PATCH
              </Text>
            </Group>
            <Text size="xs" c="dimmed">
              The three numbers of{' '}
              <Anchor href={SEMVER_DOCS} target="_blank" rel="noopener noreferrer" size="xs">
                Semantic Versioning
              </Anchor>
              , as agents use them here:
            </Text>
            <Table withRowBorders={false} verticalSpacing={6} horizontalSpacing="xs">
              <Table.Tbody>
                <Table.Tr>
                  <Table.Td w={90}>
                    <Badge variant="light" tt="none">
                      MAJOR
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">
                      Yours alone: agents never raise it.
                    </Text>
                    <Text size="xs" c="dimmed">
                      {maj}.{min}.{pat} → {maj + 1}.0.0, when you say
                    </Text>
                  </Table.Td>
                </Table.Tr>
                <Table.Tr>
                  <Table.Td>
                    <Badge variant="light" tt="none">
                      MINOR
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    <Group gap={6} wrap="wrap" align="center">
                      <Text size="sm">After</Text>
                      <NumberInput
                        size="xs"
                        w={80}
                        min={1}
                        max={STORIES_MAX}
                        value={draft.minorStories}
                        onChange={(n) =>
                          set({
                            minorStories: typeof n === 'number' ? n : Number(n) || 1,
                          })
                        }
                        aria-label="Stories or releases before MINOR goes up"
                      />
                      <Text size="sm">
                        finished stories or releases since it last went up, whichever comes first.
                      </Text>
                    </Group>
                    <Text size="xs" c="dimmed">
                      {maj}.{min}.{pat} → {maj}.{min + 1}.0. PATCH never goes past {draft.minorStories}.
                    </Text>
                  </Table.Td>
                </Table.Tr>
                <Table.Tr>
                  <Table.Td>
                    <Badge variant="light" tt="none">
                      PATCH
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">
                      Any smaller release, such as a critical fix.
                    </Text>
                    <Text size="xs" c="dimmed">
                      {maj}.{min}.{pat} → {maj}.{min}.{pat + 1}
                    </Text>
                  </Table.Td>
                </Table.Tr>
              </Table.Tbody>
            </Table>
          </Stack>
        </Paper>

        {game && <Preview plan={plan} loading={planLoading} />}
        {game && <RequestNow game={game} plan={plan} busy={requesting} onRequest={() => void requestNow()} />}
        <Text size="xs" c="dimmed">
          Agents read these with{' '}
          <Text span ff="monospace" size="xs">
            agentctl release plan
          </Text>
          , which gives the next version and whether a release is due. A release that raises MAJOR, or MINOR too early, gets a warning back.
        </Text>

        <Group justify="space-between">
          <div>
            {game && own && (
              <Button variant="subtle" color="gray" size="xs" onClick={() => void save(null)} disabled={busy}>
                Use the default instead
              </Button>
            )}
          </div>
          <Group gap="xs">
            <Button variant="default" size="sm" onClick={onClose}>
              Close
            </Button>
            <Button size="sm" onClick={() => void save(draft)} loading={busy} disabled={!records || (draft.cadence === 'scheduled' && draft.days.length === 0)}>
              Save
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}

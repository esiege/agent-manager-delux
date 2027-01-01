// Settings: Claude Code settings per project. Each PC with a session in the project writes them
// into that project's .claude/settings.local.json (reporter/src/projectSettings.ts).

import {
  CLAUDE_SETTINGS_DOCS,
  PROJECT_SETTING_GROUPS,
  PROJECT_SETTINGS,
  type ProjectSettingSpec,
  type ProjectSettingValue,
  type ProjectSettingValues,
  type ProjectSettingsResponse,
} from '@agent-manager-delux/shared';
import { Alert, Anchor, Autocomplete, Badge, Button, Group, Loader, NumberInput, Paper, SegmentedControl, Select, Stack, Text, Title } from '@mantine/core';
import { IconExternalLink } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { spelledAs, useSiteProject } from '../lib/siteProject';
import { RelativeTime } from './Time';

const same = (a: ProjectSettingValues, b: ProjectSettingValues) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => a[k] === b[k]);
};

export function ProjectSettings() {
  const [data, setData] = useState<ProjectSettingsResponse | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [draft, setDraft] = useState<ProjectSettingValues>({});
  const [saving, setSaving] = useState(false);

  const load = (signal?: AbortSignal) =>
    api
      .projectSettings(signal)
      .then((res) => {
        setData(res);
        setFailed(null);
      })
      .catch((err: Error) => !signal?.aborted && setFailed(err.message));

  useEffect(() => {
    const ctl = new AbortController();
    void load(ctl.signal);
    // While the page is open, what each PC wrote comes in with its heartbeats.
    const timer = setInterval(() => void load(ctl.signal), 30_000);
    return () => {
      ctl.abort();
      clearInterval(timer);
    };
  }, []);

  const projects = data?.projects ?? [];
  // Starts on the project picked in the header.
  const site = useSiteProject();
  const names = projects.map((p) => p.project);
  const chosen = project ?? names.find((n) => n === spelledAs(site, names)) ?? names[0] ?? null;
  const record = data?.settings.find((s) => s.project === chosen) ?? null;
  const savedAt = record?.updatedAt ?? null;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the values change only with updatedAt; the poll makes a new object each time.
  const saved = useMemo(() => record?.values ?? {}, [chosen, savedAt]);
  // A poll doesn't reset the edits: only another project, or a new save, does.
  useEffect(() => setDraft(saved), [saved]);
  const dirty = !same(draft, saved);
  const machines = projects.find((p) => p.project === chosen)?.machines ?? [];

  const set = (key: string, value: ProjectSettingValue | null) =>
    setDraft((d) => {
      const next = { ...d };
      if (value === null || value === '') delete next[key];
      else next[key] = value;
      return next;
    });

  const save = async () => {
    if (!chosen) return;
    setSaving(true);
    try {
      await api.saveProjectSettings({ project: chosen, values: draft });
      notifySuccess(`Saved. Each PC with a session in ${chosen} writes them at its next heartbeat.`);
      await load();
    } catch (err) {
      notifyError(err, "Couldn't save the settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Group justify="space-between" align="flex-end" gap="sm" mt="xl" mb="sm" wrap="wrap">
        <div style={{ maxWidth: 720 }}>
          <Title order={2} size="h4" mb={4}>
            Project settings
          </Title>
          <Text size="sm" c="dimmed">
            Claude Code settings for every session in a project, loops included. Each PC with a session in the project writes them into the project's{' '}
            <code>.claude/settings.local.json</code>, the local settings file git leaves out, and keeps the rest of that file as it is. A setting left on Default isn't written, so Claude Code's own default applies.
            A running session may only pick up a change when it restarts.{' '}
            <Anchor href={CLAUDE_SETTINGS_DOCS} target="_blank" rel="noreferrer" size="sm">
              Claude Code settings docs <IconExternalLink size={12} style={{ verticalAlign: 'middle' }} />
            </Anchor>
          </Text>
        </div>
      </Group>

      {failed && !data && (
        <Text size="sm" c="red">
          Couldn't load the project settings: {failed}
        </Text>
      )}
      {!data && !failed && <Loader size="sm" />}
      {data && projects.length === 0 && (
        <Text size="sm" c="dimmed">
          No projects yet: they appear once an agent reports from one.
        </Text>
      )}

      {data && chosen && (
        <Stack gap="md" maw={980}>
          <Group gap="sm" align="flex-end" wrap="wrap">
            <Select
              label="Project"
              data={projects.map((p) => ({ value: p.project, label: data.settings.some((s) => s.project === p.project && Object.keys(s.values).length) ? `${p.project} · set` : p.project }))}
              value={chosen}
              onChange={(v) => {
                if (dirty && !window.confirm('Leave this project without saving its changes?')) return;
                setProject(v);
              }}
              allowDeselect={false}
              searchable
              w={320}
            />
            <Button onClick={() => void save()} loading={saving} disabled={!dirty}>
              Save
            </Button>
            <Button variant="default" onClick={() => setDraft(saved)} disabled={!dirty}>
              Undo changes
            </Button>
            <Button variant="subtle" color="gray" onClick={() => setDraft({})} disabled={!Object.keys(draft).length}>
              All to default
            </Button>
          </Group>

          <Applied record={record} machines={machines} />

          {PROJECT_SETTING_GROUPS.map((group) => (
            <Paper key={group.id} withBorder radius="md" p="md">
              <Text fw={600}>{group.label}</Text>
              <Text size="xs" c="dimmed" mb="sm">
                {group.description}
              </Text>
              <Stack gap="sm">
                {PROJECT_SETTINGS.filter((s) => s.group === group.id).map((spec) => (
                  <SettingRow key={spec.key} spec={spec} value={draft[spec.key]} changed={draft[spec.key] !== saved[spec.key]} onChange={(v) => set(spec.key, v)} />
                ))}
              </Stack>
            </Paper>
          ))}
        </Stack>
      )}
    </>
  );
}

/** Which PCs have written the saved settings, and which haven't yet. */
function Applied({ record, machines }: { record: { updatedAt: string; updatedBy: string; applied: Record<string, { rev: string; at: string; folders: number; error: string | null }> } | null; machines: string[] }) {
  if (!record) {
    return (
      <Text size="xs" c="dimmed">
        Nothing set for this project yet: its sessions use Claude Code's defaults and their own settings files.
      </Text>
    );
  }
  const all = [...new Set([...machines, ...Object.keys(record.applied)])].sort();
  return (
    <Stack gap={4}>
      <Text size="xs" c="dimmed">
        Saved <RelativeTime iso={record.updatedAt} size="xs" c="dimmed" /> by {record.updatedBy}.
      </Text>
      {all.map((m) => {
        const a = record.applied[m];
        const current = a?.rev === record.updatedAt;
        if (current && a.error) {
          return (
            <Alert key={m} color="red" variant="light" p="xs" title={`${m}: not written`}>
              <Text size="xs">{a.error}</Text>
            </Alert>
          );
        }
        return (
          <Group key={m} gap={6}>
            <Badge size="sm" variant="light" color={current ? 'teal' : 'gray'} tt="none">
              {m}
            </Badge>
            <Text size="xs" c="dimmed">
              {current ? (
                <>
                  written in {a.folders} folder{a.folders === 1 ? '' : 's'} <RelativeTime iso={a.at} size="xs" c="dimmed" />
                </>
              ) : (
                'not yet: it writes them at its next heartbeat while it has a session in this project (agentctl from this release on)'
              )}
            </Text>
          </Group>
        );
      })}
    </Stack>
  );
}

function SettingRow({ spec, value, changed, onChange }: { spec: ProjectSettingSpec; value: ProjectSettingValue | undefined; changed: boolean; onChange: (v: ProjectSettingValue | null) => void }) {
  const placeholder = `Default (${spec.defaultText})`;
  let input;
  switch (spec.kind) {
    case 'boolean':
      input = (
        <SegmentedControl
          size="xs"
          value={value === true ? 'on' : value === false ? 'off' : 'default'}
          onChange={(v) => onChange(v === 'on' ? true : v === 'off' ? false : null)}
          data={[
            { value: 'default', label: `Default (${spec.defaultText})` },
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
          aria-label={spec.label}
        />
      );
      break;
    case 'number':
      input = (
        <NumberInput
          size="xs"
          w={220}
          value={typeof value === 'number' ? value : ''}
          onChange={(v) => onChange(typeof v === 'number' ? v : null)}
          min={spec.min}
          max={spec.max}
          step={spec.step}
          thousandSeparator={spec.max !== undefined && spec.max >= 10_000 ? ',' : undefined}
          decimalScale={spec.step !== undefined && spec.step < 1 ? 3 : 0}
          placeholder={placeholder}
          clampBehavior="blur"
          aria-label={spec.label}
        />
      );
      break;
    case 'choice':
      input = <Select size="xs" w={220} data={spec.options!} value={typeof value === 'string' ? value : null} onChange={(v) => onChange(v)} clearable placeholder={placeholder} aria-label={spec.label} />;
      break;
    case 'text':
      input = <Autocomplete size="xs" w={220} data={spec.options ?? []} value={typeof value === 'string' ? value : ''} onChange={(v) => onChange(v.trim() || null)} placeholder={placeholder} aria-label={spec.label} />;
      break;
  }
  return (
    <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm" className="am-project-setting" data-changed={changed || undefined}>
      <div style={{ flex: '1 1 360px', minWidth: 0 }}>
        <Text size="sm" fw={500}>
          {spec.label}{' '}
          <Anchor href={spec.docs} target="_blank" rel="noreferrer" size="xs" c="dimmed">
            <code>{spec.env ? `env.${spec.key}` : spec.key}</code>
          </Anchor>
          {changed && (
            <Badge size="xs" variant="light" color="yellow" ml={6} tt="none">
              not saved
            </Badge>
          )}
        </Text>
        <Text size="xs" c="dimmed">
          {spec.description}
        </Text>
      </div>
      <div style={{ flexShrink: 0 }}>{input}</div>
    </Group>
  );
}

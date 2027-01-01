// The upload part of Steam settings: which package, on which PC, and the project's scripts to run.

import type { SteamStepKind, SteamUpload } from '@agent-manager-delux/shared';
import { ActionIcon, Button, Checkbox, Group, Paper, Select, Stack, Text, TextInput } from '@mantine/core';
import { IconArrowUp, IconPlus, IconTrash } from '@tabler/icons-react';

/** As typed: lists are one line, parted by spaces (arguments) or by | (texts). */
export interface UploadDraft {
  name: string;
  depotId: string;
  machine: string;
  package: string;
  build: string;
  hasBuild: boolean;
  steps: { title: string; kind: SteamStepKind; script: string; args: string; firstArgs: string; says: string; never: string; logs: string }[];
}

const NEW_STEP: UploadDraft['steps'][number] = { title: '', kind: 'check', script: 'Scripts/', args: '', firstArgs: '', says: '', never: '', logs: '' };
export const NEW_UPLOAD: UploadDraft = {
  name: '',
  depotId: '',
  machine: '',
  package: '',
  build: '',
  hasBuild: false,
  steps: [
    { ...NEW_STEP, title: 'Check the package', says: '{build}' },
    { ...NEW_STEP, title: 'Upload', kind: 'upload', never: 'ERROR' },
  ],
};

export const draftOf = (u: SteamUpload): UploadDraft => ({
  ...u,
  depotId: String(u.depotId),
  steps: u.steps.map((s) => ({
    ...s,
    args: s.args.join(' '),
    firstArgs: s.firstArgs.join(' '),
    says: s.says.join(' | '),
    never: s.never.join(' | '),
    logs: s.logs ?? '',
  })),
});

const words = (s: string) => s.split(/\s+/).filter(Boolean);
const texts = (s: string) =>
  s
    .split('|')
    .map((t) => t.trim())
    .filter(Boolean);
export const uploadOf = (d: UploadDraft): SteamUpload => ({
  ...d,
  depotId: Number(d.depotId),
  steps: d.steps.map((s) => ({
    ...s,
    args: words(s.args),
    firstArgs: words(s.firstArgs),
    says: s.kind === 'check' ? texts(s.says) : [],
    never: texts(s.never),
    logs: s.kind !== 'check' && s.logs.trim() ? s.logs : null,
  })),
});

export function SteamUploadForm({ draft: d, onChange }: { draft: UploadDraft; onChange: (d: UploadDraft) => void }) {
  const set = (part: Partial<UploadDraft>) => onChange({ ...d, ...part });
  const step = (i: number, part: Partial<UploadDraft['steps'][number]>) => set({ steps: d.steps.map((s, n) => (n === i ? { ...s, ...part } : s)) });
  return (
    <Stack gap="sm">
      <TextInput label="Name" placeholder="Steam friends test" value={d.name} onChange={(e) => set({ name: e.currentTarget.value })} />
      <Group grow align="flex-start">
        <TextInput label="Depot ID" value={d.depotId} onChange={(e) => set({ depotId: e.currentTarget.value.replace(/\D/g, '') })} inputMode="numeric" />
        <TextInput
          label="PC"
          description="It runs on this one only"
          inputWrapperOrder={['label', 'input', 'description']}
          value={d.machine}
          onChange={(e) => set({ machine: e.currentTarget.value })}
        />
      </Group>
      <TextInput label="Package folder" description="Inside the project's folder" value={d.package} onChange={(e) => set({ package: e.currentTarget.value })} />
      <TextInput
        label="Build name (optional)"
        description="Found by itself, from the build.txt beside the package folder. Only used if there is none"
        placeholder="v0.46.0 test 2 (f53e2a2)"
        value={d.build}
        onChange={(e) => set({ build: e.currentTarget.value })}
      />
      <Checkbox
        label="Steam has a build of this app already"
        description="Tick it if one was uploaded without this. Uploads made here are remembered"
        checked={d.hasBuild}
        onChange={(e) => set({ hasBuild: e.currentTarget.checked })}
      />
      <Text size="sm" fw={500}>
        Steps, in order
      </Text>
      {d.steps.map((s, i) => (
        <Paper key={i} withBorder p="sm" radius="sm">
          <Stack gap="xs">
            <Group gap="xs" wrap="nowrap" align="flex-end">
              <TextInput style={{ flex: 1 }} size="xs" label={`Step ${i + 1}`} value={s.title} onChange={(e) => step(i, { title: e.currentTarget.value })} />
              <ActionIcon
                variant="subtle"
                color="gray"
                aria-label={`Move step ${i + 1} up`}
                disabled={i === 0}
                onClick={() => set({ steps: d.steps.map((x, n) => (n === i - 1 ? d.steps[i]! : n === i ? d.steps[i - 1]! : x)) })}
              >
                <IconArrowUp size={14} />
              </ActionIcon>
              <ActionIcon variant="subtle" color="red" aria-label={`Remove step ${i + 1}`} onClick={() => set({ steps: d.steps.filter((_, n) => n !== i) })}>
                <IconTrash size={14} />
              </ActionIcon>
            </Group>
            <Select
              size="xs"
              label="What it is"
              allowDeselect={false}
              data={[
                { value: 'check', label: 'A check: no Steam sign-in' },
                { value: 'preview', label: 'A dry run: signs in, uploads nothing' },
                { value: 'upload', label: 'The upload: only you can start it' },
              ]}
              value={s.kind}
              onChange={(v) => v && step(i, { kind: v as SteamStepKind })}
            />
            <TextInput size="xs" label="Script" value={s.script} onChange={(e) => step(i, { script: e.currentTarget.value })} />
            <Group grow align="flex-start">
              <TextInput size="xs" label="Arguments" value={s.args} onChange={(e) => step(i, { args: e.currentTarget.value })} />
              <TextInput size="xs" label="Also, while Steam has no build" value={s.firstArgs} onChange={(e) => step(i, { firstArgs: e.currentTarget.value })} />
            </Group>
            {s.kind === 'check' ? (
              <TextInput
                size="xs"
                label="It must say"
                description="Put | between two. {build}, {app}, {depot} and {branch} stand for the values above"
                value={s.says}
                onChange={(e) => step(i, { says: e.currentTarget.value })}
              />
            ) : (
              <TextInput
                size="xs"
                label="SteamPipe's log folder"
                description="Inside the project's folder"
                value={s.logs}
                onChange={(e) => step(i, { logs: e.currentTarget.value })}
              />
            )}
            <TextInput size="xs" label="No line may say" value={s.never} onChange={(e) => step(i, { never: e.currentTarget.value })} />
          </Stack>
        </Paper>
      ))}
      <Group>
        <Button
          size="xs"
          variant="default"
          leftSection={<IconPlus size={14} />}
          disabled={d.steps.length >= 8}
          onClick={() => set({ steps: [NEW_STEP, ...d.steps] })}
        >
          Add a step
        </Button>
      </Group>
    </Stack>
  );
}

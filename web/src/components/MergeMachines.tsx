// Merging machines: a game that makes a new id for the same PC (after a reinstall, or a new build
// in a new folder) shows that PC as many machines. The manager counts ids that report the same
// hardware as one machine on its own (shared/src/machineGroups.ts); a name given here goes first.

import type { PerfSession } from '@agent-manager-delux/shared';
import { Button, Group, Modal, MultiSelect, Stack, Text, TextInput } from '@mantine/core';
import { IconArrowMerge } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { api } from '../lib/api';

interface MachineInfo {
  id: string;
  gpu: string;
  sessions: number;
}

/** Each machine id the sessions ran on, with the GPU it last reported; most recently seen first. */
export function machineIds(sessions: PerfSession[]): MachineInfo[] {
  const byId = new Map<string, MachineInfo>();
  for (const s of sessions) {
    const m = byId.get(s.machine) ?? { id: s.machine, gpu: s.gpu ?? '', sessions: 0 };
    m.sessions += 1;
    if (!m.gpu && s.gpu) m.gpu = s.gpu;
    byId.set(s.machine, m);
  }
  return [...byId.values()];
}

interface Props {
  sessions: PerfSession[];
  names: Record<string, string> | undefined;
  onSaved: (names: Record<string, string>) => void;
}

export function MergeMachines({ sessions, names, onSaved }: Props) {
  const [opened, setOpened] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const machines = useMemo(() => machineIds(sessions), [sessions]);
  // Ids that report the same GPU are likely the same PC: offer to pick them together.
  const gpus = useMemo(() => {
    const counts = new Map<string, string[]>();
    for (const m of machines) if (m.gpu) counts.set(m.gpu, [...(counts.get(m.gpu) ?? []), m.id]);
    return [...counts.entries()].filter(([, ids]) => ids.length > 1);
  }, [machines]);

  const pick = (ids: string[]) => {
    setPicked(ids);
    if (!name.trim()) {
      const existing = ids.map((id) => names?.[id]).find(Boolean);
      if (existing) setName(existing);
    }
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.nameMachines(picked, name.trim());
      onSaved(res.names);
      setOpened(false);
      setPicked([]);
      setName('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="subtle" size="compact-sm" leftSection={<IconArrowMerge size={16} />} onClick={() => setOpened(true)}>
        Merge machines
      </Button>
      <Modal opened={opened} onClose={() => setOpened(false)} title="Merge machines" size="lg">
        <Stack gap="sm">
          <Text size="sm">
            Ids that report the same CPU, GPU and memory already count as one machine, under the name the PC sent or its hardware. Give ids one name here to
            merge others, or a different name to keep one apart. Names show here, in the Crashes tab and in <code>agentctl perf --machine</code>.
          </Text>
          {gpus.length > 0 && (
            <Stack gap={4}>
              <Text size="xs" c="dimmed">
                Pick every id that reported a GPU:
              </Text>
              <Group gap="xs">
                {gpus.map(([gpu, ids]) => (
                  <Button key={gpu} variant="light" size="compact-xs" onClick={() => pick(ids)}>
                    {gpu} ({ids.length})
                  </Button>
                ))}
              </Group>
            </Stack>
          )}
          <MultiSelect
            label="Machine ids"
            placeholder="Pick the ids that are one PC"
            data={machines.map((m) => ({
              value: m.id,
              label: `${m.id}${names?.[m.id] ? ` (${names[m.id]})` : ''}${m.gpu ? ` · ${m.gpu}` : ''} · ${m.sessions} session${m.sessions === 1 ? '' : 's'}`,
            }))}
            value={picked}
            onChange={pick}
            searchable
            clearable
            maxDropdownHeight={280}
          />
          <TextInput
            label="Name"
            placeholder="laptop"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            maxLength={40}
            description="An empty name clears the names you gave: the ids go back to the name their hardware gives them."
          />
          {error && (
            <Text size="xs" c="red">
              {error}
            </Text>
          )}
          <Group justify="flex-end" gap="xs">
            <Button variant="subtle" color="gray" onClick={() => setOpened(false)}>
              Cancel
            </Button>
            <Button onClick={() => void save()} loading={busy} disabled={picked.length === 0}>
              {name.trim() ? `Merge ${picked.length} as “${name.trim()}”` : `Clear ${picked.length} name${picked.length === 1 ? '' : 's'}`}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

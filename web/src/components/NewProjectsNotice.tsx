// The Overview tab's notice of a project agents started reporting from in the last week: big, at
// the top, with links to give it its first tasks and loops. Dismissing one hides it in this browser.

import { Alert, Button, CloseButton, Group, Stack, Text, Title } from '@mantine/core';
import { IconFolderPlus, IconListCheck, IconRepeat } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { newProjects, useKnownProjects } from '../hooks/useKnownProjects';
import { RelativeTime } from './Time';

const DISMISSED_KEY = 'am-new-projects-dismissed';

function readDismissed(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

export function NewProjectsNotice({ now }: { now: number }) {
  const known = useKnownProjects();
  const [dismissed, setDismissed] = useState(readDismissed);
  const shown = newProjects(known, now).filter((p) => !dismissed.includes(p.project));
  if (!shown.length) return null;

  const dismiss = (project: string) => {
    // Only the new ones are kept, so the list doesn't grow.
    const next = [...dismissed.filter((d) => known.some((k) => k.project === d)), project];
    setDismissed(next);
    try {
      localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
    } catch {
      // Private mode: it stays hidden until the page reloads.
    }
  };

  return (
    <Stack gap="sm" mb="lg" aria-label="New projects">
      {shown.map((p) => {
        const q = new URLSearchParams({ project: p.project });
        return (
          <Alert key={p.project} variant="light" color="grape" radius="md" p="lg" icon={<IconFolderPlus size={32} />} styles={{ icon: { width: 40, height: 40 } }}>
            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap={6}>
                <Title order={3}>New project: {p.project}</Title>
                <Text size="sm">
                  Agents started reporting from it <RelativeTime iso={p.firstSeen} span inherit /> on {p.machines.join(', ')}. Give it tasks and a loop to keep agents busy there.
                </Text>
                <Group gap="xs" mt={6}>
                  <Button component={Link} to={`/tasks?${q}`} size="sm" leftSection={<IconListCheck size={16} />}>
                    Add tasks
                  </Button>
                  <Button component={Link} to={`/loops?${q}`} size="sm" variant="light" leftSection={<IconRepeat size={16} />}>
                    Make a loop
                  </Button>
                </Group>
              </Stack>
              <CloseButton aria-label={`Hide the notice for ${p.project}`} onClick={() => dismiss(p.project)} />
            </Group>
          </Alert>
        );
      })}
    </Stack>
  );
}

// Settings: the header's tabs. Drag one to move it, switch one off to hide it. Kept in this browser.

import { Button, Group, Paper, Stack, Switch, Text, Title } from '@mantine/core';
import { IconGripVertical } from '@tabler/icons-react';
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ALWAYS_SHOWN, moveTab, resetTabs, setTabHidden, useNavTabs } from '../lib/navTabs';

export function TabsSettings() {
  const { tabs, isHidden, changed } = useNavTabs();
  const list = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);

  // The row moves as the pointer crosses its neighbors: its place is how many other rows sit above the pointer.
  const onPointerMove = (to: string) => (event: PointerEvent<HTMLButtonElement>) => {
    if (dragging !== to || !list.current) return;
    let index = 0;
    for (const row of list.current.querySelectorAll<HTMLElement>('[data-tab]')) {
      if (row.dataset.tab === to) continue;
      const rect = row.getBoundingClientRect();
      if (event.clientY > rect.top + rect.height / 2) index += 1;
    }
    moveTab(to, index);
  };

  const onKeyDown = (to: string, index: number) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    moveTab(to, index + (event.key === 'ArrowUp' ? -1 : 1));
  };

  return (
    <>
      <Group justify="space-between" align="flex-end" gap="sm" mt="xl" mb="sm" wrap="nowrap">
        <div>
          <Title order={2} size="h4" mb={4}>
            Header tabs
          </Title>
          <Text size="sm" c="dimmed">
            Drag a tab to move it, or switch it off to hide it. A hidden page still opens from its links. Kept in this browser.
          </Text>
        </div>
        <Button variant="default" size="compact-sm" disabled={!changed} onClick={resetTabs} style={{ flexShrink: 0 }}>
          Reset
        </Button>
      </Group>
      <Stack ref={list} gap={6} maw={420}>
        {tabs.map(({ to, label, icon: Icon }, index) => {
          const hidden = isHidden(to);
          return (
            <Paper key={to} withBorder radius="md" className="am-tab-row" data-tab={to} data-dragging={dragging === to || undefined}>
              <button
                type="button"
                className="am-tab-grip"
                aria-label={`Move ${label}: drag, or press the up and down arrows`}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setDragging(to);
                }}
                onPointerMove={onPointerMove(to)}
                onPointerUp={() => setDragging(null)}
                onPointerCancel={() => setDragging(null)}
                onKeyDown={onKeyDown(to, index)}
              >
                <IconGripVertical size={16} aria-hidden />
              </button>
              <Icon size={16} stroke={1.75} aria-hidden style={{ flexShrink: 0, opacity: hidden ? 0.45 : 1 }} />
              <Text size="sm" fw={500} c={hidden ? 'dimmed' : undefined} style={{ flex: 1, minWidth: 0 }} truncate="end">
                {label}
              </Text>
              {to === ALWAYS_SHOWN ? (
                <Text size="xs" c="dimmed">
                  Always shown
                </Text>
              ) : (
                <Switch
                  size="sm"
                  checked={!hidden}
                  onChange={(event) => setTabHidden(to, !event.currentTarget.checked)}
                  aria-label={`Show ${label} in the header`}
                />
              )}
            </Paper>
          );
        })}
      </Stack>
    </>
  );
}

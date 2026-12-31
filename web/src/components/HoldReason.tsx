// Putting a task on hold asks why: the reason is saved as the task's note, shown on its card and page.

import { Button, Group, Modal, Text, Textarea } from '@mantine/core';
import { useEffect, useState } from 'react';

export function HoldReason({
  taskKey,
  onCancel,
  onHold,
}: {
  /** The task being put on hold; null keeps the dialog closed. */
  taskKey: string | null;
  onCancel: () => void;
  onHold: (reason: string) => void | Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (taskKey) setReason('');
  }, [taskKey]);
  const text = reason.trim();
  async function submit() {
    if (!text || saving) return;
    setSaving(true);
    try {
      await onHold(text);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal className="am-confirm" opened={taskKey !== null} onClose={onCancel} title={`Put ${taskKey ?? ''} on hold`} centered>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Text size="sm" c="dimmed" mb="xs">
          No loop takes it while it's on hold. Say why, so whoever looks at it later knows.
        </Text>
        <Textarea
          label="Hold reason"
          placeholder="Waiting for the new art pass"
          autosize
          minRows={2}
          maxRows={6}
          required
          data-autofocus
          value={reason}
          onChange={(e) => setReason(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" color="yellow" disabled={!text} loading={saving}>
            Put on hold
          </Button>
        </Group>
      </form>
    </Modal>
  );
}

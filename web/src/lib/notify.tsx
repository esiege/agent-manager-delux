import { Button, Group, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { toRequestError } from './api';

/** Shows the API's one-line error. */
export function notifyError(error: unknown, title = 'Request failed'): void {
  notifications.show({ color: 'red', title, message: toRequestError(error).message, autoClose: 8000 });
}

export function notifySuccess(message: string): void {
  notifications.show({ color: 'teal', message, autoClose: 4000 });
}

/** A success notice with an Undo button, shown long enough to change your mind. */
export function notifyUndo(message: string, onUndo: () => void): void {
  const id = `undo-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  notifications.show({
    id,
    color: 'teal',
    autoClose: 10000,
    message: (
      <Group justify="space-between" wrap="nowrap" gap="sm">
        <Text size="sm">{message}</Text>
        <Button
          size="compact-xs"
          variant="light"
          onClick={() => {
            notifications.hide(id);
            onUndo();
          }}
        >
          Undo
        </Button>
      </Group>
    ),
  });
}

import { Button, Group, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { toRequestError } from './api';
import { isQueuedOffline } from './offlineQueue';

/** Shows the API's one-line error. */
export function notifyError(error: unknown, title = 'Request failed'): void {
  // Not a failure: the change waits in this browser and goes when the connection is back.
  if (isQueuedOffline(error)) {
    notifications.show({ id: 'offline-kept', color: 'gray', title: 'Saved offline', message: error.message, autoClose: 6000 });
    return;
  }
  notifications.show({ color: 'red', title, message: toRequestError(error).message, autoClose: 8000 });
}

export function notifySuccess(message: string): void {
  notifications.show({ color: 'teal', message, autoClose: 4000 });
}

/** Something worth knowing that isn't a failure: shown a little longer than a success. */
export function notifyInfo(message: string, title?: string): void {
  notifications.show({ color: 'blue', ...(title ? { title } : {}), message, autoClose: 8000 });
}

/** A success notice with an Undo button, shown long enough to change your mind; with `onView`, a View button that takes you to it. */
export function notifyUndo(message: string, onUndo: () => void, onView?: () => void): void {
  const id = `undo-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  notifications.show({
    id,
    color: 'teal',
    autoClose: 10000,
    message: (
      <Group justify="space-between" wrap="nowrap" gap="sm">
        <Text size="sm" style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          {message}
        </Text>
        {/* Never squeezed by a long message: the message wraps instead. */}
        <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
          {onView && (
            <Button
              size="compact-xs"
              variant="default"
              onClick={() => {
                notifications.hide(id);
                onView();
              }}
            >
              View
            </Button>
          )}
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
      </Group>
    ),
  });
}

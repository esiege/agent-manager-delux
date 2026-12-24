// Pictures waiting to go on a task: pasted into a text box or picked with Add pictures, shown as
// thumbnails, and uploaded when what they belong to is saved (NewTask, the task's page).

import type { Task } from '@agent-manager-delux/shared';
import { ActionIcon, Button, FileButton, Group, Text } from '@mantine/core';
import { IconPhoto, IconX } from '@tabler/icons-react';
import { useEffect, useRef, useState, type ClipboardEvent } from 'react';
import { api } from '../lib/api';
import { mediaTypeOf, whyNotAttach } from '../lib/media';
import { notifyError } from '../lib/notify';

export interface Picture {
  file: File;
  preview: string;
  /** Its id on the task once uploaded, so trying again doesn't upload it twice. */
  id?: string;
}

export function usePictures(max: number) {
  const [pictures, setPictures] = useState<Picture[]>([]);
  // Previews are object URLs: let them go when the pictures are cleared or the component goes.
  const previews = useRef(new Set<string>());
  const dropPreviews = () => {
    previews.current.forEach((u) => URL.revokeObjectURL(u));
    previews.current.clear();
  };
  useEffect(() => dropPreviews, []);

  const add = (files: File[]) => {
    const taken: Picture[] = [];
    for (const file of files) {
      const type = mediaTypeOf(file);
      const why = !type.startsWith('image/') ? `${file.name}: attach a picture (PNG, JPEG, WebP or GIF)` : whyNotAttach(file);
      if (why) {
        notifyError(new Error(why), "Can't attach that file");
        continue;
      }
      if (pictures.length + taken.length >= max) {
        notifyError(new Error(`At most ${max} pictures`), "Can't attach more pictures");
        break;
      }
      const preview = URL.createObjectURL(file);
      previews.current.add(preview);
      taken.push({ file, preview });
    }
    if (taken.length) setPictures((prev) => [...prev, ...taken]);
  };
  const remove = (p: Picture) => setPictures((prev) => prev.filter((x) => x !== p));
  const clear = () => {
    setPictures([]);
    dropPreviews();
  };
  /** Puts it on the task; its id there. */
  const upload = async (task: Pick<Task, 'project' | 'key'>, p: Picture): Promise<string> => {
    p.id ??= (await api.addTaskMedia(task.project, task.key, p.file, mediaTypeOf(p.file))).stored.id;
    return p.id;
  };
  return { pictures, add, remove, clear, upload };
}

/** A text box's onPaste: a screenshot attaches, text pastes as usual. */
export const pasteImages = (add: (files: File[]) => void, busy: boolean) => (e: ClipboardEvent) => {
  // A screenshot comes as a file with no text; text copied with a picture of it pastes as text.
  const files = [...e.clipboardData.files];
  if (files.length === 0 || busy || e.clipboardData.getData('text/plain')) return;
  e.preventDefault();
  add(files);
};

/** The thumbnails, each with a remove button, and Add pictures. */
export function PictureRow({
  pictures,
  onAdd,
  onRemove,
  disabled,
  hint,
  touch,
}: {
  pictures: Picture[];
  onAdd: (files: File[]) => void;
  onRemove: (p: Picture) => void;
  disabled?: boolean;
  hint?: string;
  /** Buttons big enough for a finger. */
  touch?: boolean;
}) {
  return (
    <Group gap="xs" wrap="wrap" align="center">
      {pictures.map((p) => (
        <div key={p.preview} className="am-note-picture">
          <img src={p.preview} alt={p.file.name} />
          <ActionIcon size={touch ? 'md' : 'xs'} radius="xl" variant="filled" color="dark" disabled={disabled} onClick={() => onRemove(p)} aria-label={`Remove ${p.file.name}`}>
            <IconX size={touch ? 16 : 10} />
          </ActionIcon>
        </div>
      ))}
      {hint && (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      )}
      <FileButton onChange={onAdd} accept="image/png,image/jpeg,image/webp,image/gif" multiple disabled={disabled}>
        {(props) => (
          <Button {...props} variant={touch ? 'light' : 'subtle'} size={touch ? 'sm' : 'compact-xs'} leftSection={<IconPhoto size={touch ? 18 : 14} />}>
            Add pictures
          </Button>
        )}
      </FileButton>
    </Group>
  );
}

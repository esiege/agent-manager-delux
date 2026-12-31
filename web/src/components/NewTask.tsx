// A new task, typed as text: the first line is its title, the rest its description. The Tasks tab
// opens it for the project shown, which its Project field starts on and can change; a loop's card opens it for that loop, which then owns the task.
// It has no effort field: an agent estimates the points of a task added without them (agentctl
// tasks estimate). An "Effort: 3" line in the text still sets them.
// Pictures pasted into the text (or added with Add pictures) go on the task once it's added.
// On a phone it fills the screen, with the fields stacked and Add task right under them, so the
// button stays above the keyboard.

import { Button, Flex, Group, Modal, MultiSelect, Select, Stack, Text, Textarea } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useEffect, useMemo, useState } from 'react';
import { TASK_LIMITS, TASK_PRIORITIES, TASK_PRIORITY_LABEL, compareTaskKeys, isOpenStatus, type Task, type TaskPriority, type TaskSummary } from '@agent-manager-delux/shared';
import { api } from '../lib/api';
import { mediaTypeOf } from '../lib/media';
import { notifyError, notifySuccess } from '../lib/notify';
import { draftTask } from '../lib/tasks';
import { PictureRow, pasteImages, usePictures } from './Pictures';

/** The loop a task is added for: `name` goes on the task as its owner, `label` is what the card shows. */
export interface NewTaskLoop {
  name: string;
  label: string;
}

export function NewTask({
  opened,
  onClose,
  project,
  projects,
  groups,
  loop,
  tasks,
  initialText = '',
  onAdded,
}: {
  opened: boolean;
  onClose: () => void;
  project: string | null;
  projects: string[];
  groups: string[];
  /** Added for this loop: it owns the task, and the project is the loop's. */
  loop?: NewTaskLoop;
  /** Every project's tasks, to pick the ones it depends on. Left out, the dialog doesn't ask. */
  tasks?: readonly TaskSummary[];
  /** What the text starts as: a suggested task (the Connectors tab's "write a skill"). */
  initialText?: string;
  onAdded: (t: Task) => void;
}) {
  const phone = useMediaQuery('(max-width: 36em)', false, { getInitialValueInEffect: false });
  // 16px text on a phone: iOS zooms the page into a field with anything smaller.
  const fieldSize = phone ? 'md' : 'sm';
  const [text, setText] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  /** The project picked in the dialog: the one it opened for, until another is chosen. */
  const [chosen, setChosen] = useState<string | null>(project);
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const { pictures, add: addPictures, remove: removePicture, clear: clearPictures } = usePictures(TASK_LIMITS.media);
  useEffect(() => {
    if (opened) {
      setText(initialText);
      setPriority('normal');
      setDependsOn([]);
      setChosen(project);
      clearPictures();
    }
  }, [opened]);

  // What the text gives: title, description, and any Kind:, Group: or Effort: lines.
  const draft = useMemo(() => draftTask(text, { project: chosen, projects, groups }), [text, chosen, projects, groups]);
  // A loop's task stays in the loop's project, whatever project the text names.
  const target = loop ? project : (draft?.project ?? null);
  // The Project field's choices: the projects known, and the one it opened for.
  const projectChoices = useMemo(() => [...new Set([...(project ? [project] : []), ...projects])], [project, projects]);
  // The open tasks it could wait for: keys belong to a project, so another project has others.
  const inProject = (target ?? chosen)?.trim().toLowerCase();
  const dependChoices = useMemo(
    () =>
      (tasks ?? [])
        .filter((t) => isOpenStatus(t.status) && t.project.trim().toLowerCase() === inProject)
        .sort((a, b) => compareTaskKeys(b.key, a.key))
        .map((t) => ({ value: t.key, label: `${t.key} · ${t.title}` })),
    [tasks, inProject],
  );
  useEffect(() => setDependsOn([]), [inProject]);
  // What the text says, if it does: else an agent estimates them.
  const points = draft?.points ?? null;

  async function add() {
    if (!draft || !target || saving) return;
    setSaving(true);
    try {
      const res = await api.saveTask({
        project: target,
        title: draft.title,
        create: true,
        ...(draft.key ? { key: draft.key } : {}),
        ...(draft.body ? { body: draft.body } : {}),
        ...(draft.group ? { group: draft.group } : {}),
        ...(draft.type ? { type: draft.type } : {}),
        ...(priority !== 'normal' ? { priority } : {}),
        ...(points ? { points } : {}),
        ...(dependsOn.length ? { depend: dependsOn } : {}),
        ...(loop ? { loop: loop.name } : {}),
      });
      let added = res.stored;
      // The task is in; its pictures follow. One that fails says so, and the task stays.
      let failed = 0;
      for (const p of pictures) {
        try {
          added = (await api.addTaskMedia(added.project, added.key, p.file, mediaTypeOf(p.file))).task;
        } catch (e) {
          failed++;
          notifyError(e, `Added ${added.key}, but ${p.file.name} didn't attach`);
        }
      }
      const attached = pictures.length - failed;
      const withPictures = attached ? ` with ${attached} picture${attached === 1 ? '' : 's'}` : '';
      notifySuccess(loop ? `Added ${added.key}${withPictures} for ${loop.label}: its next run finds it among its tasks` : `Added ${added.key}${withPictures}`);
      onAdded(added);
      onClose();
    } catch (e) {
      notifyError(e, "Couldn't add the task");
    } finally {
      setSaving(false);
    }
  }

  // Clicking off the dialog, Escape or its X asks first when something's typed or attached.
  const dismiss = () => {
    if (saving) return;
    if (((text.trim() && text !== initialText) || pictures.length) && !window.confirm('Discard this task? What you typed is lost.')) return;
    onClose();
  };

  return (
    <Modal opened={opened} onClose={dismiss} title={loop ? `New task for ${loop.label}` : 'New task'} size="lg" fullScreen={phone}>
      <Stack gap="sm">
        <Textarea
          aria-label="The task"
          placeholder={
            phone
              ? 'What needs doing? The first line is the title, the rest the description.'
              : 'What needs doing? The first line is the title, the rest the description.\nSay "Kind: art" or "Group: Sprint 24" on a line of its own to set those. Paste a screenshot to attach it.'
          }
          size={fieldSize}
          autosize
          minRows={phone ? 4 : 5}
          maxRows={phone ? 8 : 16}
          value={text}
          maxLength={TASK_LIMITS.bodyLength}
          onChange={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void add();
            }
          }}
          onPaste={pasteImages(addPictures, saving)}
          data-autofocus
        />
        <PictureRow pictures={pictures} onAdd={addPictures} onRemove={removePicture} disabled={saving} touch={phone} />
        {!phone && (
          <Text size="xs" c="dimmed">
            {loop
              ? `Ctrl+Enter adds it to ${project ?? 'the project'}'s tasks, owned by ${loop.label}: its runs see it among the tasks it owns.`
              : 'Ctrl+Enter adds it. Agents pick it up with agentctl tasks list.'}
          </Text>
        )}
        {dependChoices.length > 0 && (
          <MultiSelect
            label="Depends on"
            placeholder={dependsOn.length ? undefined : 'Tasks to finish first (optional)'}
            data={dependChoices}
            value={dependsOn}
            onChange={setDependsOn}
            maxValues={TASK_LIMITS.dependsOn}
            searchable
            hidePickedOptions
            nothingFoundMessage="No such open task"
            size={fieldSize}
          />
        )}
        <Flex direction={phone ? 'column' : 'row'} justify="space-between" align={phone ? 'stretch' : 'flex-end'} gap="md">
          <Group align="flex-end" wrap="nowrap" gap="sm" grow={phone} preventGrowOverflow={false}>
            {!loop && (
              <Select
                label="Project"
                data={projectChoices}
                value={target ?? chosen}
                onChange={(v) => v && setChosen(v)}
                allowDeselect={false}
                // Searching would bring up the keyboard over the list.
                searchable={!phone}
                size={fieldSize}
                w={phone ? undefined : 220}
              />
            )}
            <Select
              label="Priority"
              data={TASK_PRIORITIES.map((p) => ({ value: p, label: TASK_PRIORITY_LABEL[p] }))}
              value={priority}
              onChange={(v) => setPriority((v as TaskPriority | null) ?? 'normal')}
              allowDeselect={false}
              size={fieldSize}
              w={phone ? undefined : 150}
            />
          </Group>
          <Group justify="flex-end" gap="xs">
            {/* On a phone the X closes it, and asks first if something's typed. */}
            {!phone && (
              <Button variant="default" onClick={onClose}>
                Cancel
              </Button>
            )}
            <Button size={fieldSize} fullWidth={phone} onClick={() => void add()} loading={saving} disabled={!draft || !target}>
              Add task
            </Button>
          </Group>
        </Flex>
      </Stack>
    </Modal>
  );
}

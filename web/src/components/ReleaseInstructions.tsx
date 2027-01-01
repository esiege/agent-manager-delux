// Release instructions, from the Releases tab's header: a Markdown file for each kind of release a game
// has (shared/src/releaseInstructions.ts), such as what to hide in the Steam one. Typed here or loaded
// from a .md file. Agents get them from `agentctl release plan`.

import { EVERY_RELEASE, RELEASE_INSTRUCTIONS, RELEASE_INSTRUCTIONS_TEMPLATE, sameRelease, type ReleaseInstructionFile } from '@agent-manager-delux/shared';
import { Button, FileButton, Group, Modal, Select, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconFileUpload } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';

const NEW = '\u0000new';

export function ReleaseInstructions({
  opened,
  onClose,
  games,
  initialGame,
  uploads,
}: {
  opened: boolean;
  onClose: () => void;
  games: string[];
  initialGame: string | null;
  /** The name of each game's Steam upload: a release it surely has. */
  uploads: { game: string; name: string }[];
}) {
  const [game, setGame] = useState<string | null>(null);
  const [files, setFiles] = useState<ReleaseInstructionFile[] | null>(null);
  const [name, setName] = useState(EVERY_RELEASE);
  const [newName, setNewName] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const narrow = useMediaQuery('(max-width: 36em)') ?? false;

  const file = files?.find((f) => sameRelease(f.name, name)) ?? null;
  const dirty = text.trim() !== (file?.text ?? '') && text.trim() !== RELEASE_INSTRUCTIONS_TEMPLATE.trim();
  const forName = name === NEW ? newName.trim() : name;
  const leaves = () => !dirty || window.confirm('Leave without saving what you wrote?');

  const show = (list: ReleaseInstructionFile[], which: string) => {
    setName(which);
    setNewName('');
    setText(list.find((f) => sameRelease(f.name, which))?.text ?? RELEASE_INSTRUCTIONS_TEMPLATE);
  };
  useEffect(() => {
    if (opened) setGame(initialGame ?? uploads[0]?.game ?? games[0] ?? null);
    // Only as it opens: a poll behind it must not undo what's being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);
  useEffect(() => {
    if (!opened || !game) return;
    const ctl = new AbortController();
    setFiles(null);
    api
      .releaseInstructions(game, ctl.signal)
      .then((r) => {
        setFiles(r.files);
        show(r.files, r.files[0]?.name ?? uploads.find((u) => sameRelease(u.game, game))?.name ?? EVERY_RELEASE);
      })
      .catch((e) => !ctl.signal.aborted && notifyError(e, "Couldn't load the instructions"));
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, game]);

  const names = [EVERY_RELEASE, 'Local', ...uploads.filter((u) => game && sameRelease(u.game, game)).map((u) => u.name), ...(files ?? []).map((f) => f.name)];
  const choices = names.filter((n, i) => names.findIndex((x) => sameRelease(x, n)) === i);

  const save = async (body: string) => {
    if (!game || !forName) return;
    setBusy(true);
    try {
      const { files: next } = await api.saveReleaseInstruction({
        game,
        name: forName,
        text: body,
        baseRev: files?.find((f) => sameRelease(f.name, forName))?.rev ?? 0,
      });
      setFiles(next);
      show(next, body ? forName : EVERY_RELEASE);
      notifySuccess(body ? `Saved the instructions for ${forName}` : `Removed the instructions for ${forName}`);
    } catch (e) {
      notifyError(e, "Couldn't save the instructions");
    } finally {
      setBusy(false);
    }
  };
  const load = async (f: File | null) => {
    if (!f) return;
    if (f.size > RELEASE_INSTRUCTIONS.length * 4) return notifyError(new Error('The file is too long'), "Couldn't load the file");
    if (leaves()) setText(await f.text());
  };

  return (
    <Modal opened={opened} onClose={() => leaves() && onClose()} title={<Text fw={600}>Release instructions</Text>} size="lg" fullScreen={narrow}>
      <Stack gap="md">
        <Text size="sm" c="dimmed">
          What's different in a release: what to hide, turn on or add. Agents read it before they make the build.
        </Text>
        <Group grow align="flex-start">
          <Select
            label="Game"
            data={[...new Set([...games, ...uploads.map((u) => u.game)])]}
            value={game}
            onChange={(g) => leaves() && setGame(g)}
            allowDeselect={false}
            searchable
          />
          <Select
            label="Release"
            data={[
              ...choices.map((n) => ({ value: n, label: files?.some((f) => sameRelease(f.name, n)) ? n : `${n} (none yet)` })),
              { value: NEW, label: 'Another release…' },
            ]}
            value={name}
            onChange={(n) => n && leaves() && show(files ?? [], n)}
            allowDeselect={false}
            disabled={!files}
          />
        </Group>
        {name === NEW && (
          <TextInput label="Its name" maxLength={RELEASE_INSTRUCTIONS.name} value={newName} onChange={(e) => setNewName(e.currentTarget.value)} />
        )}
        <Textarea
          label="Instructions"
          description={file ? `Revision ${file.rev}, saved ${new Date(file.updatedAt).toLocaleString()}` : 'Markdown'}
          autosize
          minRows={12}
          maxRows={26}
          maxLength={RELEASE_INSTRUCTIONS.length}
          value={text}
          disabled={!files}
          onChange={(e) => setText(e.currentTarget.value)}
          styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
        />
        <Group justify="space-between">
          <Group gap="xs">
            <FileButton accept=".md,.markdown,.txt" onChange={(f) => void load(f)}>
              {(props) => (
                <Button {...props} variant="default" size="sm" leftSection={<IconFileUpload size={14} />} disabled={!files}>
                  Load a file
                </Button>
              )}
            </FileButton>
            {file && (
              <Button
                variant="subtle"
                color="red"
                size="sm"
                disabled={busy}
                onClick={() => window.confirm(`Remove the instructions for ${file.name}?`) && void save('')}
              >
                Remove
              </Button>
            )}
          </Group>
          <Button size="sm" loading={busy} disabled={!files || !dirty || !text.trim() || !forName} onClick={() => void save(text)}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

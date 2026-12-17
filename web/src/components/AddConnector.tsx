// The Connectors tab's Add: say what's needed and Chat finds it, or add a skill, a plugin or an MCP
// server yourself. A project's skill goes to its repo as a task (an agent writes and commits it);
// the rest go to the PCs with their next heartbeat (shared/src/connectors.ts, ConnectorInstall).
// The installs list shows what each PC did.

import {
  connectorSpecLabel,
  MCP_TRANSPORTS,
  readConnectorSpec,
  skillSlug,
  type ConnectorInstall,
  type ConnectorKind,
  type McpTransport,
} from '@agent-manager-delux/shared';
import {
  Anchor,
  Badge,
  Button,
  Divider,
  Group,
  Modal,
  MultiSelect,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { IconMessages, IconPlus } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../lib/api';
import { askInChatPath } from '../lib/askInChat';
import { notifyError, notifySuccess } from '../lib/notify';
import { taskPath } from '../lib/tasks';
import { RelativeTime } from './Time';

const EVERY = '(every session)';

const FIND_QUESTION = (need: string, project: string | null) =>
  `I need this for ${project ?? 'my projects'}: ${need}\n\n` +
  `Find the skill, plugin or MCP server that does it. Check "Connectors already there" first: if one already does, say which and how to use it. ` +
  `Otherwise propose adding the best one (a skill you write for this project, or a plugin or server you know exists), and say why it's the one.`;

export function AddConnector({
  opened,
  onClose,
  project,
  projects,
  machines,
  onAdded,
}: {
  opened: boolean;
  onClose: () => void;
  project: string | null;
  projects: string[];
  machines: string[];
  onAdded: () => void;
}) {
  const navigate = useNavigate();
  const [need, setNeed] = useState('');
  const [kind, setKind] = useState<ConnectorKind>('skill');
  const [where, setWhere] = useState<string>(project ?? EVERY);
  const [pcs, setPcs] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const [source, setSource] = useState('');
  const [transport, setTransport] = useState<McpTransport>('http');
  const [url, setUrl] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!opened) return;
    setWhere(project ?? EVERY);
    setNeed('');
    setName('');
    setDescription('');
    setBody('');
    setSource('');
    setUrl('');
    setCommand('');
    setArgs('');
    setPcs([]);
  }, [opened, project]);

  const forProject = where === EVERY ? null : where;
  const raw = {
    kind,
    name: kind === 'skill' ? skillSlug(name) : name.trim(),
    description,
    body,
    source,
    transport: kind === 'mcp' ? transport : undefined,
    url,
    command,
    args: args.trim() ? args.trim().split(/\s+/) : [],
  };
  const spec = readConnectorSpec(raw);
  const problem = typeof spec === 'string' ? spec : null;
  const goesBy =
    kind === 'skill' && forProject
      ? `A task on ${forProject}'s Tasks tab asks an agent there to write it into the repo and commit it: every PC gets it with the repo.`
      : kind === 'skill'
        ? `Written to ~/.claude/skills on ${pcs.length ? pcs.join(', ') : 'every PC'}, for all their sessions.`
        : `Each of ${pcs.length ? pcs.join(', ') : forProject ? `the PCs that have ${forProject}` : 'the PCs'} adds it at its next heartbeat${forProject ? `, for ${forProject}'s sessions only` : ', for all their sessions'}. PCs add things only with messages on.`;

  async function add() {
    if (typeof spec === 'string' || saving) return;
    setSaving(true);
    try {
      const res = await api.addConnectorInstall({ spec, project: forProject, machines: pcs.length ? pcs : null });
      notifySuccess(
        res.install.task
          ? `Added ${res.install.task}: an agent writes ${connectorSpecLabel(spec)} into the repo`
          : `Adding ${connectorSpecLabel(spec)}: the PCs add it at their next heartbeat`,
      );
      onAdded();
      onClose();
    } catch (e) {
      notifyError(e, "Couldn't add it");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal opened={opened} onClose={onClose} title="Add a skill, plugin or MCP server" size="lg">
      <Stack gap="sm">
        <Paper withBorder radius="md" p="sm" bg="var(--mantine-color-default-hover)">
          <Stack gap={6}>
            <Text size="sm" fw={600}>
              Not sure what? Say what you need
            </Text>
            <Textarea
              placeholder="e.g. agents keep forgetting how to deploy the server; read our Figma files; post build results to Slack"
              autosize
              minRows={2}
              value={need}
              onChange={(e) => setNeed(e.currentTarget.value)}
            />
            <Group justify="space-between" gap="xs">
              <Text size="xs" c="dimmed">
                Chat finds or writes one and proposes it; you add it with one click. It needs "Add skills, plugins and MCP servers" on in Chat's settings.
              </Text>
              <Button
                size="xs"
                variant="light"
                leftSection={<IconMessages size={14} />}
                disabled={!need.trim()}
                onClick={() => {
                  onClose();
                  void navigate(askInChatPath(forProject, FIND_QUESTION(need.trim(), forProject)));
                }}
              >
                Ask Chat
              </Button>
            </Group>
          </Stack>
        </Paper>
        <Divider label="or add one yourself" labelPosition="center" />
        <SegmentedControl
          value={kind}
          onChange={(v) => setKind(v as ConnectorKind)}
          data={[
            { value: 'skill', label: 'Skill' },
            { value: 'plugin', label: 'Plugin' },
            { value: 'mcp', label: 'MCP server' },
          ]}
        />
        <Group grow align="flex-start">
          <Select label="For" data={[EVERY, ...projects]} value={where} onChange={(v) => setWhere(v ?? EVERY)} allowDeselect={false} searchable />
          {!(kind === 'skill' && forProject) && (
            <MultiSelect
              label="PCs"
              placeholder={pcs.length ? undefined : forProject ? 'Every PC that has it' : 'Every PC'}
              data={machines}
              value={pcs}
              onChange={setPcs}
              clearable
            />
          )}
        </Group>
        {kind === 'skill' && (
          <>
            <TextInput
              label="Name"
              description={name && skillSlug(name) !== name ? `Sessions call it /${skillSlug(name)}` : 'Sessions call it /<name>'}
              placeholder="deploy-server"
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            <TextInput
              label="When to use it"
              description="Sessions pick a skill by this line: name the work it's for"
              placeholder="Use when deploying or restarting the game server, or when a deploy fails"
              value={description}
              onChange={(e) => setDescription(e.currentTarget.value)}
            />
            <Textarea
              label="Instructions"
              description="Markdown: the steps, the commands, what to check"
              autosize
              minRows={5}
              maxRows={14}
              value={body}
              onChange={(e) => setBody(e.currentTarget.value)}
            />
          </>
        )}
        {kind === 'plugin' && (
          <>
            <TextInput
              label="Plugin"
              placeholder="code-review, or code-review@claude-plugins-official"
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            <TextInput
              label="Marketplace"
              description="Where it's listed, if the PCs haven't added that marketplace yet"
              placeholder="anthropics/claude-plugins-official, or a git URL"
              value={source}
              onChange={(e) => setSource(e.currentTarget.value)}
            />
          </>
        )}
        {kind === 'mcp' && (
          <>
            <Group grow align="flex-start">
              <TextInput label="Name" placeholder="figma" value={name} onChange={(e) => setName(e.currentTarget.value)} />
              <Select
                label="Transport"
                data={[...MCP_TRANSPORTS]}
                value={transport}
                onChange={(v) => setTransport((v as McpTransport) ?? 'http')}
                allowDeselect={false}
              />
            </Group>
            {transport === 'stdio' ? (
              <Group grow align="flex-start">
                <TextInput label="Command" placeholder="npx" value={command} onChange={(e) => setCommand(e.currentTarget.value)} />
                <TextInput label="Arguments" placeholder="-y @some/mcp-server" value={args} onChange={(e) => setArgs(e.currentTarget.value)} />
              </Group>
            ) : (
              <TextInput label="URL" placeholder="https://mcp.example.com/mcp" value={url} onChange={(e) => setUrl(e.currentTarget.value)} />
            )}
            <Text size="xs" c="dimmed">
              No keys here: a server that needs one signs in on its own (OAuth), or gets it on the PC.
            </Text>
          </>
        )}
        <Text size="xs" c="dimmed">
          {goesBy}
        </Text>
        <Group justify="flex-end" gap="xs">
          {problem && (name || description || body || url || command) ? (
            <Text size="xs" c="red" mr="auto">
              {problem}
            </Text>
          ) : null}
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button leftSection={<IconPlus size={14} />} onClick={() => void add()} loading={saving} disabled={Boolean(problem)}>
            Add
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Installs of the last two weeks: where each went and what each PC did. */
export function InstallsList({ installs, onChanged }: { installs: ConnectorInstall[]; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (!installs.length) return null;
  async function cancel(id: string) {
    setBusy(id);
    try {
      await api.cancelConnectorInstall(id);
      onChanged();
    } catch (e) {
      notifyError(e, "Couldn't cancel it");
    } finally {
      setBusy(null);
    }
  }
  return (
    <Paper withBorder radius="md" p="sm" mb="md">
      <Text size="sm" fw={600} mb={6}>
        Being added
      </Text>
      <Stack gap={6}>
        {installs.slice(0, 12).map((i) => {
          const results = Object.entries(i.results);
          const open = !i.cancelledAt && !i.task;
          return (
            <Group key={i.id} justify="space-between" wrap="nowrap" gap="xs">
              <Stack gap={0} miw={0}>
                <Text size="sm" truncate="end">
                  {connectorSpecLabel(i.spec)}{' '}
                  <Text span c="dimmed" size="xs">
                    {i.project ? `· ${i.project}` : '· every session'}
                    {i.machines ? ` · ${i.machines.join(', ')}` : ''}
                  </Text>
                </Text>
                <Text size="xs" c="dimmed">
                  by {i.by}, <RelativeTime iso={i.createdAt} span size="xs" />
                </Text>
              </Stack>
              <Group gap={4} wrap="wrap" justify="flex-end">
                {i.task && i.project && (
                  <Badge component={Link} to={taskPath(i.project, i.task)} variant="light" color="blue" style={{ cursor: 'pointer' }}>
                    {i.task}
                  </Badge>
                )}
                {results.map(([pc, r]) => (
                  <Tooltip key={pc} label={r.detail ?? r.status} multiline maw={360}>
                    <Badge variant="light" color={r.status === 'done' ? 'green' : 'red'}>
                      {pc}: {r.status === 'done' ? 'added' : 'failed'}
                    </Badge>
                  </Tooltip>
                ))}
                {i.cancelledAt ? (
                  <Badge variant="light" color="gray">
                    Cancelled
                  </Badge>
                ) : (
                  open && (
                    <>
                      {!results.length && (
                        <Badge variant="light" color="yellow">
                          Waiting for the PCs
                        </Badge>
                      )}
                      <Anchor component="button" size="xs" c="dimmed" disabled={busy === i.id} onClick={() => void cancel(i.id)}>
                        Cancel
                      </Anchor>
                    </>
                  )
                )}
              </Group>
            </Group>
          );
        })}
      </Stack>
    </Paper>
  );
}

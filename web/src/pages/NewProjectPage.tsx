// Setup, New project: a few questions, then one message that has a Claude Code session set the project
// up. Someone with projects gets "Copy from a project" (its setup, mechanics, style or world);
// someone with none gets the same steps with more explained, and a way back if no PC is connected yet.
// The manager's own project doesn't count: whoever set it up from its repo has it (lib/newProject.ts).

import {
  LIMITS,
  effectiveState,
  isRunning,
  leadInstructionsTemplate,
  loopInstructionsTemplate,
  type AgentsResponse,
  type KnownProjectsResponse,
} from '@agent-manager-delux/shared';
import {
  Alert,
  Anchor,
  Button,
  Checkbox,
  Code,
  Group,
  Loader,
  Paper,
  Progress,
  SegmentedControl,
  Select,
  Stack,
  Stepper,
  Switch,
  Text,
  TextInput,
  Textarea,
  Title,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconCircleCheck, IconInfoCircle, IconListCheck, IconPlugConnected, IconRepeat, IconSend } from '@tabler/icons-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CopyTextButton } from '../components/Copy';
import { PageHeader } from '../components/PageHeader';
import { LoadError } from '../components/States';
import { api } from '../lib/api';
import { COPY_PARTS, knownPcs, loopNameOk, nameProblem, newProjectPrompt, ownProjects, type CopyPart } from '../lib/newProject';
import { notifyError, notifySuccess } from '../lib/notify';
import { usePolling } from '../lib/usePolling';

const loadProjects = (signal: AbortSignal) => api.knownProjects(signal);
const loadAgents = (signal: AbortSignal) => api.agents(2, signal);
const CADENCES = [
  { value: '600', label: 'Every 10 minutes' },
  { value: '1200', label: 'Every 20 minutes' },
  { value: '3600', label: 'Every hour' },
  { value: '86400', label: 'Once a day' },
];

/** Explained only to someone setting up their first project. */
function Tip({ show, title, children }: { show: boolean; title: string; children: ReactNode }) {
  if (!show) return null;
  return (
    <Alert variant="light" color="blue" icon={<IconInfoCircle size={18} />} title={title} p="sm">
      <Text size="sm">{children}</Text>
    </Alert>
  );
}

export function NewProjectPage() {
  // Often enough that the last step notices the project's first session soon.
  const poll = usePolling<KnownProjectsResponse>('new-project:known', loadProjects, { intervalMs: 20_000 });
  const known = useMemo(() => poll.data?.projects ?? [], [poll.data]);
  return (
    <>
      <PageHeader title="New project" />
      {!poll.data ? (
        poll.error ? (
          <LoadError message={poll.error.message} onRetry={poll.refresh} />
        ) : (
          <Loader size="sm" />
        )
      ) : known.length === 0 ? (
        <Paper withBorder radius="md" p="lg" maw={640}>
          <Stack gap="sm" align="flex-start">
            <Title order={2} size="h4">
              First, connect a PC
            </Title>
            <Text size="sm">
              Projects live on your PCs, and Claude Code works on them there. None of your PCs reports here yet: send one sentence to Claude Code on the PC you
              work on, and this page carries on from there.
            </Text>
            <Button component={Link} to="/instructions" leftSection={<IconPlugConnected size={16} />}>
              Connect a PC
            </Button>
          </Stack>
        </Paper>
      ) : (
        <Wizard known={known} />
      )}
    </>
  );
}

function Wizard({ known }: { known: KnownProjectsResponse['projects'] }) {
  const phone = useMediaQuery('(max-width: 48em)', false, { getInitialValueInEffect: false });
  // As they were when the page opened: the new project turning up later doesn't change the steps.
  const [before] = useState(known);
  const own = useMemo(() => ownProjects(before), [before]);
  const first = own.length === 0;
  const pcs = useMemo(() => knownPcs(before), [before]);

  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [machine, setMachine] = useState<string | null>(pcs[0] ?? null);
  const [folder, setFolder] = useState('');
  const [from, setFrom] = useState<'new' | 'copy'>('new');
  const [source, setSource] = useState<string | null>(null);
  const [parts, setParts] = useState<CopyPart[]>(['setup']);
  const [notes, setNotes] = useState('');
  const [withLoop, setWithLoop] = useState(true);
  const [loopName, setLoopName] = useState('Task loop');
  const [lead, setLead] = useState(false);
  const [cadence, setCadence] = useState('1200');
  const [loop, setLoop] = useState<{ id: string; name: string; prompt: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const problem = nameProblem(name, before);
  const copying = !first && from === 'copy';
  const sourcePcs = own.find((p) => p.project === source)?.machines ?? [];
  const elsewhere = copying && source && machine && !sourcePcs.includes(machine);

  // The steps there are: with no project to copy, that one is left out.
  const steps = [
    { id: 'what', label: 'The project', description: 'Name, goal and PC' },
    ...(first ? [] : [{ id: 'copy', label: 'Start from', description: 'New, or like another' }]),
    { id: 'loop', label: 'First loop', description: 'Work that repeats' },
    { id: 'go', label: 'Set it up', description: 'Hand it to Claude' },
  ];
  const at = steps[step]!.id;
  const ready = {
    what: Boolean(name.trim() && !problem && goal.trim() && machine),
    copy: from === 'new' || Boolean(source && parts.length),
    loop: !withLoop || loopNameOk(loopName),
    go: false,
  }[at as 'what' | 'copy' | 'loop' | 'go'];

  const next = async () => {
    if (at === 'loop') {
      setSaving(true);
      try {
        // Back and Next again: the loop saved before goes, or a renamed one would leave it on the Loops tab.
        if (loop) await api.discardLoopDraft(loop.id).catch(() => undefined);
        setLoop(null);
        if (withLoop) {
          // Kept on the Loops tab as being set up: its first run, in the new folder, takes these instructions.
          const does = goal.trim().slice(0, 300);
          const res = await api.saveLoopDraft({
            name: loopName.trim(),
            project: name.trim(),
            goal: does,
            instructions: lead
              ? leadInstructionsTemplate('', name.trim())
              : loopInstructionsTemplate(`Work through ${name.trim()}'s tasks (agentctl tasks). The project: ${does}`),
            cadenceSeconds: Number(cadence),
            ...(lead ? { lead: true } : {}),
            machine: null,
          });
          setLoop({ id: res.draft.id, name: res.draft.name, prompt: res.prompt });
        }
      } catch (e) {
        notifyError(e, "Couldn't save the loop");
        return;
      } finally {
        setSaving(false);
      }
    }
    setStep((s) => s + 1);
    window.scrollTo({ top: 0 });
  };

  return (
    <Paper withBorder radius="md" p={{ base: 'sm', sm: 'lg' }} maw={860}>
      <Text size="sm" c="dimmed" mb="md">
        {first
          ? 'Your first project, step by step. Agent Manager Delux is running already: here you say what you want to make, and Claude Code on your PC sets it up.'
          : 'Say what it is and what to take over from your other projects. Claude Code on the PC you pick sets it up; it knows the manager is there already.'}
      </Text>
      {phone ? (
        <div style={{ marginBottom: 'var(--mantine-spacing-md)' }}>
          <Text size="sm" fw={600} mb={6}>
            Step {step + 1} of {steps.length}: {steps[step]!.label}
          </Text>
          <Progress value={((step + 1) / steps.length) * 100} size="sm" aria-label={`Step ${step + 1} of ${steps.length}`} />
        </div>
      ) : (
        <Stepper active={step} onStepClick={(s) => s < step && setStep(s)} size="sm" allowNextStepsSelect={false} mb="lg">
          {steps.map((s) => (
            <Stepper.Step key={s.id} label={s.label} description={s.description} />
          ))}
        </Stepper>
      )}

      {at === 'what' && (
        <Stack gap="md">
          <Tip show={first} title="What is a project?">
            A folder on one of your PCs that Claude Code works in: a game, an app, a site, a book. Everything here (tasks, loops, releases) is sorted by
            project.
          </Tip>
          <TextInput
            label="Name"
            description="Its folder gets this name too, and the manager shows it by it."
            placeholder="MoonGarden"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            error={problem}
            maxLength={60}
          />
          <Textarea
            label="What is it?"
            description={
              first
                ? 'In your own words, a few sentences: what it is, who it is for, and what a first version can do.'
                : 'A few sentences: what it is, and what a first version can do.'
            }
            placeholder="A calm idle game about a garden on the moon. In the first version you plant three kinds of seed and watch them grow."
            autosize
            minRows={3}
            maxRows={10}
            maxLength={2000}
            value={goal}
            onChange={(e) => setGoal(e.currentTarget.value)}
          />
          <Select
            label="PC"
            description="The one that holds it and does the work."
            data={pcs}
            value={machine}
            onChange={setMachine}
            allowDeselect={false}
            maw={320}
          />
          <TextInput
            label="Folder (optional)"
            description="Left empty, it goes beside your other projects on that PC."
            placeholder="D:\projects\MoonGarden"
            value={folder}
            onChange={(e) => setFolder(e.currentTarget.value)}
            maxLength={260}
          />
        </Stack>
      )}

      {at === 'copy' && (
        <Stack gap="md">
          <SegmentedControl
            aria-label="Start from"
            value={from}
            onChange={(v) => setFrom(v as 'new' | 'copy')}
            data={[
              { value: 'new', label: 'From nothing' },
              { value: 'copy', label: 'Copy from a project' },
            ]}
            style={{ alignSelf: 'flex-start' }}
          />
          {copying && (
            <>
              <Select
                label="Project to copy from"
                placeholder="Pick the most similar one"
                data={own.map((p) => p.project).sort((a, b) => a.localeCompare(b))}
                value={source}
                onChange={setSource}
                searchable
                maw={420}
              />
              <Checkbox.Group label="What to take over" value={parts} onChange={(v) => setParts(v as CopyPart[])}>
                <Stack gap="sm" mt="xs">
                  {COPY_PARTS.map((c) => (
                    <Checkbox key={c.id} value={c.id} label={c.label} description={c.hint} />
                  ))}
                </Stack>
              </Checkbox.Group>
              <TextInput
                label="Anything else to bring, or leave behind? (optional)"
                value={notes}
                onChange={(e) => setNotes(e.currentTarget.value)}
                maxLength={500}
              />
              <Text size="xs" c="dimmed">
                The old project stays as it is: it is only read.
              </Text>
              {elsewhere && (
                <Alert variant="light" color="yellow" p="sm">
                  <Text size="sm">
                    {source} is on {sourcePcs.join(', ')}, not {machine}. Claude will ask you where to get it, or go back and pick {sourcePcs[0]}.
                  </Text>
                </Alert>
              )}
            </>
          )}
        </Stack>
      )}

      {at === 'loop' && (
        <Stack gap="md">
          <Tip show={first} title="What is a loop?">
            Work Claude repeats by itself on a schedule: it wakes up, takes the next task from the board, does it, reports to you, and rests until the next run.
            You can pause it at any time on the Loops tab.
          </Tip>
          <Switch
            label="Start with a loop"
            description="It works through the project's tasks. You can also add one later."
            checked={withLoop}
            onChange={(e) => setWithLoop(e.currentTarget.checked)}
          />
          {withLoop && (
            <>
              <TextInput
                label="Loop name"
                value={loopName}
                onChange={(e) => setLoopName(e.currentTarget.value)}
                error={loopNameOk(loopName) ? undefined : "Letters, numbers, spaces and ( ) . _ , : ' - only"}
                maw={320}
              />
              <Select
                label="How often it runs"
                description="Every 20 minutes suits active work. A run with nothing to do ends at once."
                data={CADENCES}
                value={cadence}
                onChange={(v) => v && setCadence(v)}
                allowDeselect={false}
                maw={320}
              />
              {!first && (
                <Switch
                  label="Make it the lead loop"
                  description="A lead hands work to other loops and doesn't build. For a new project, a loop that builds is the better first one."
                  checked={lead}
                  onChange={(e) => {
                    const on = e.currentTarget.checked;
                    setLead(on);
                    if (loopName === (on ? 'Task loop' : 'Lead loop')) setLoopName(on ? 'Lead loop' : 'Task loop');
                  }}
                />
              )}
              <Text size="xs" c="dimmed">
                Its instructions start from a template; change them on its card on the Loops tab.
              </Text>
            </>
          )}
        </Stack>
      )}

      {at === 'go' && (
        <HandOver
          first={first}
          known={known}
          name={name.trim()}
          machine={machine!}
          loop={loop}
          prompt={newProjectPrompt({
            name: name.trim(),
            goal,
            machine: machine!,
            folder,
            copy: copying && source ? { project: source, parts, notes } : null,
            loop,
          })}
        />
      )}

      <Group justify="space-between" mt="xl">
        <Button variant="default" disabled={step === 0 || saving} onClick={() => setStep((s) => s - 1)}>
          Back
        </Button>
        {at !== 'go' && (
          <Button disabled={!ready} loading={saving} onClick={() => void next()}>
            Next
          </Button>
        )}
      </Group>
    </Paper>
  );
}

/** The last step: send the message to a session on the PC, or copy it; then the project's first sign of life. */
function HandOver({
  first,
  known,
  name,
  machine,
  loop,
  prompt,
}: {
  first: boolean;
  known: KnownProjectsResponse['projects'];
  name: string;
  machine: string;
  loop: { name: string; prompt: string } | null;
  prompt: string;
}) {
  const { data } = usePolling<AgentsResponse>('agents:2', loadAgents, { intervalMs: 30_000 });
  // Sessions on that PC that can take a message; those between requests first.
  const sessions = useMemo(() => {
    if (!data) return [];
    const now = Date.parse(data.now);
    return data.agents
      .filter(
        (a) =>
          a.kind === 'claude-code' &&
          !a.parentId &&
          a.machine === machine &&
          !a.hiddenAt &&
          isRunning(effectiveState(a, now)) &&
          a.details.permissionMode !== 'bypassPermissions',
      )
      .sort((a, b) => Number(a.state === 'working') - Number(b.state === 'working') || b.lastSeen.localeCompare(a.lastSeen));
  }, [data, machine]);
  const [picked, setPicked] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const there = known.some((k) => k.project.toLowerCase() === name.toLowerCase());
  const q = new URLSearchParams({ project: name });
  const tooLong = prompt.length > LIMITS.agentMessageLength;

  async function send() {
    const to = sessions.find((s) => s.id === picked);
    if (!to) return;
    setSending(true);
    try {
      await api.sendMessage({ agentId: to.id, text: prompt });
      setSentTo(to.name);
      notifySuccess(`Sent to ${to.name}`);
    } catch (e) {
      notifyError(e, "Couldn't send it");
    } finally {
      setSending(false);
    }
  }

  if (there) {
    return (
      <Alert color="teal" variant="light" icon={<IconCircleCheck size={22} />} title={`${name} is up`}>
        <Text size="sm">A Claude Code session has reported from it. Its tasks and loops are here from now on.</Text>
        <Group gap="xs" mt="sm">
          <Button component={Link} to={`/tasks?${q}`} size="sm" leftSection={<IconListCheck size={16} />}>
            Its tasks
          </Button>
          <Button component={Link} to={`/loops?${q}`} size="sm" variant="light" leftSection={<IconRepeat size={16} />}>
            Its loops
          </Button>
        </Group>
      </Alert>
    );
  }
  return (
    <Stack gap="md">
      <Tip show={first} title="What happens now?">
        On {machine}, open Claude Code in the folder you keep projects in, paste this message and press Enter. Claude makes the project and tells you when it is
        ready.
      </Tip>
      <div>
        <Text size="sm" fw={600}>
          1. Send this to Claude Code on {machine}
        </Text>
        <Text size="xs" c="dimmed" mb="xs">
          It has everything you picked. Read it over; Back changes it.
        </Text>
        <Code block mah={320} style={{ whiteSpace: 'pre-wrap', overflowY: 'auto' }}>
          {prompt}
        </Code>
        <Group gap="sm" mt="sm" align="flex-end">
          <CopyTextButton value={prompt} size="sm">
            Copy the message
          </CopyTextButton>
        </Group>
      </div>
      {sessions.length > 0 && !tooLong && (
        <Paper withBorder radius="md" p="sm">
          <Text size="sm" fw={600}>
            Or give it to a session that is open there
          </Text>
          <Text size="xs" c="dimmed" mb="xs">
            Pick one you aren&apos;t using for something else. It needs messages on, and may ask you before it makes the folder.
          </Text>
          <Group gap="sm" align="flex-end">
            <Select
              aria-label="Session"
              placeholder="Pick a session"
              data={sessions.map((s) => ({ value: s.id, label: `${s.name}${s.state === 'working' ? ' (working)' : ''}` }))}
              value={picked}
              onChange={setPicked}
              searchable
              style={{ flex: '1 1 220px' }}
            />
            <Button leftSection={<IconSend size={16} />} disabled={!picked || Boolean(sentTo)} loading={sending} onClick={() => void send()}>
              {sentTo ? 'Sent' : 'Send'}
            </Button>
          </Group>
          {sentTo && (
            <Text size="xs" c="dimmed" mt="xs">
              {sentTo} has it. Follow it on the{' '}
              <Anchor component={Link} to="/agents" size="xs">
                Agents tab
              </Anchor>
              .
            </Text>
          )}
        </Paper>
      )}
      <div>
        <Text size="sm" fw={600}>
          2. When it says the project is ready, open Claude Code in its folder
        </Text>
        <Text size="sm" c="dimmed">
          {loop ? `Send it this, and "${loop.name}" starts working:` : 'Send it anything, and the project shows up here by itself.'}
        </Text>
        {loop && (
          <Stack gap="xs" mt="xs" align="flex-start">
            <Code block style={{ whiteSpace: 'pre-wrap', width: '100%' }}>
              {loop.prompt}
            </Code>
            <CopyTextButton value={loop.prompt} size="xs" variant="default">
              Copy the loop&apos;s message
            </CopyTextButton>
          </Stack>
        )}
      </div>
      <Group gap="xs" wrap="nowrap">
        <Loader size={14} />
        <Text size="sm" c="dimmed">
          Waiting for {name}&apos;s first session. This page says so when it reports; you can leave it meanwhile.
        </Text>
      </Group>
    </Stack>
  );
}

// New loop: a step-by-step modal on the Loops tab. The owner names the loop, picks its project,
// writes what each run does and how often it runs; the manager keeps that as a draft, and the
// loop's first run takes its instructions from it. The last step copies the prompt that starts it
// in Claude Code, or asks a PC with messages on to open the session itself.

import {
  LOOP_DRAFT_CADENCES,
  LOOP_DRAFT_NAME,
  formatCadence,
  loopInstructionsTemplate,
  type LoopDraft,
  type LoopRunSettings,
  type LoopDraftResponse,
  type LoopDraftsResponse,
} from '@agent-manager-delux/shared';
import { Alert, Badge, Button, Group, List, Loader, Modal, Paper, Radio, ScrollArea, Select, Stack, Stepper, Text, TextInput, Textarea, ThemeIcon } from '@mantine/core';
import { IconCircleCheck, IconPlayerPlay, IconPlus } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';
import { CopyField, CopyTextButton } from './Copy';
import { LoopRunSettingsFields } from './LoopRunSettings';

const CADENCE_HINT: Record<number, string> = {
  300: 'For work that arrives all the time and should be picked up at once. Every run reloads the session, so idle runs add up fast.',
  600: 'Busy queues: feedback coming in through the day.',
  1200: 'A good default for active work: quick to react, few idle runs.',
  1800: 'Steady work that is fine to wait half an hour.',
  3600: 'Checks, reports and tidying that change slowly.',
  7200: 'Slow background work.',
  21_600: 'A few times a day: nightly-style passes, summaries.',
  86_400: 'Once a day: reports, clean-ups, release checks.',
};

export function NewLoopButton({ project, onStarted }: { project: string | null; onStarted: () => void }) {
  const [opened, setOpened] = useState(false);
  return (
    <>
      <Button size="compact-sm" leftSection={<IconPlus size={14} />} onClick={() => setOpened(true)}>
        New loop
      </Button>
      <Modal opened={opened} onClose={() => setOpened(false)} title="New loop" size="min(960px, 94vw)" scrollAreaComponent={ScrollArea.Autosize} closeOnClickOutside={false}>
        {opened && <NewLoopWizard initialProject={project} onStarted={onStarted} onClose={() => setOpened(false)} />}
      </Modal>
    </>
  );
}

function NewLoopWizard({ initialProject, onStarted, onClose }: { initialProject: string | null; onStarted: () => void; onClose: () => void }) {
  const [info, setInfo] = useState<LoopDraftsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [project, setProject] = useState<string | null>(initialProject);
  const [goal, setGoal] = useState('');
  const [instructions, setInstructions] = useState('');
  const [cadence, setCadence] = useState(1200);
  const [runSettings, setRunSettings] = useState<LoopRunSettings>({});
  const [saved, setSaved] = useState<LoopDraftResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = (signal?: AbortSignal) =>
    api
      .loopDrafts(signal)
      .then((res) => (setInfo(res), setLoadError(null)))
      .catch((err: Error) => !signal?.aborted && setLoadError(err.message));
  useEffect(() => {
    const ctl = new AbortController();
    void load(ctl.signal);
    return () => ctl.abort();
  }, []);

  // While a PC is starting it, follow along.
  const draft = saved ? (info?.drafts.find((d) => d.id === saved.draft.id) ?? saved.draft) : null;
  const following = Boolean(draft?.start && (draft.start.status === 'asked' || (draft.start.status === 'opened' && !draft.usedAt)));
  useEffect(() => {
    if (!following) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [following]);
  useEffect(() => {
    if (draft?.usedAt) onStarted();
  }, [draft?.usedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const projects = info?.projects ?? [];
  const chosenProject = project ?? (projects.length === 1 ? projects[0]!.project : null);
  const machines = projects.find((p) => p.project === chosenProject)?.machines ?? [];
  const cleanName = name.trim().replace(/\s+/g, ' ');
  const nameOk = LOOP_DRAFT_NAME.test(cleanName);

  const canNext = [nameOk && Boolean(chosenProject), instructions.trim().length > 0, true][step] ?? false;

  const save = async (machine: string | null) => {
    setBusy(machine ?? 'save');
    setSaveError(null);
    try {
      const res = await api.saveLoopDraft({ name: cleanName, project: chosenProject!, goal: goal.trim() || null, instructions: instructions.trim(), cadenceSeconds: cadence, runSettings: Object.values(runSettings).some((v) => v !== null && v !== undefined) ? runSettings : null, machine });
      setSaved(res);
      await load();
      return true;
    } catch (err) {
      setSaveError((err as Error).message);
      if (machine) notifyError(err, "Couldn't ask it to start");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const next = async () => {
    if (step === 0 && !instructions.trim()) setInstructions(loopInstructionsTemplate(goal));
    // The last step shows the prompt: the draft is saved on the way, so its first run finds the instructions.
    if (step === 2 && !(await save(null))) return;
    setStep((s) => s + 1);
  };

  if (!info) {
    return loadError ? (
      <Text size="sm" c="red">
        Couldn't load the projects: {loadError}
      </Text>
    ) : (
      <Loader size="sm" />
    );
  }

  return (
    <Stack gap="md">
      <Stepper active={step} onStepClick={(s) => s < step && !draft?.start && setStep(s)} size="sm" allowNextStepsSelect={false}>
        <Stepper.Step label="What" description="Name and project">
          <Stack gap="sm" mt="md">
            <TextInput
              label="Name"
              description="Short and plain: it's how the loop shows on this tab, and what its agent names it each run."
              placeholder="Boss loop"
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              error={name && !nameOk ? "Letters, numbers, spaces and ( ) . _ , : ' - only, up to 80" : undefined}
              data-autofocus
            />
            <Select
              label="Project"
              description="The folder it runs in: a project an agent has reported from."
              data={projects.map((p) => p.project)}
              value={chosenProject}
              onChange={setProject}
              searchable
              placeholder={projects.length ? 'Pick a project' : 'No projects yet'}
              nothingFoundMessage="No such project"
            />
            <Textarea
              label="Goal"
              description="One or two sentences: what the loop is for, and what done looks like. It starts the instructions in the next step."
              placeholder="Work through the boss playtest tasks: each boss fight polished, proven in its arena and landed."
              autosize
              minRows={2}
              value={goal}
              onChange={(e) => setGoal(e.currentTarget.value)}
            />
          </Stack>
        </Stepper.Step>

        <Stepper.Step label="Each run" description="Its instructions">
          <Stack gap="sm" mt="md">
            <Text size="sm" c="dimmed">
              What the agent does every run. It gets these at the start of each run, and you can change them on the loop's card later. Plain steps work best.
            </Text>
            <Textarea autosize minRows={10} maxRows={24} value={instructions} onChange={(e) => setInstructions(e.currentTarget.value)} styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 13 } }} />
            <Group gap="xs">
              <Button size="compact-xs" variant="default" onClick={() => setInstructions(loopInstructionsTemplate(goal))}>
                Start again from the template
              </Button>
            </Group>
            <Paper withBorder radius="md" p="sm">
              <Text size="sm" fw={600} mb={4}>
                What makes a loop cheap and useful
              </Text>
              <List size="sm" spacing={2}>
                <List.Item>Say what to check first, so a run with nothing to do ends in seconds.</List.Item>
                <List.Item>One piece of work a run, proven and committed, beats several half done.</List.Item>
                <List.Item>Long builds in the background: the run ends instead of waiting.</List.Item>
                <List.Item>A short notes file the next run picks up from, rather than rereading everything.</List.Item>
                <List.Item>Name what it must not touch, if another loop owns it.</List.Item>
              </List>
            </Paper>
          </Stack>
        </Stepper.Step>

        <Stepper.Step label="How often" description="Its cadence">
          <Stack gap="sm" mt="md">
            <Text size="sm" c="dimmed">
              Every run reloads the session's whole conversation, so a loop that runs often costs more even when it has nothing to do. Pick the slowest that still feels quick enough; its agent can change it later, and so can you on its card.
            </Text>
            <Radio.Group value={String(cadence)} onChange={(v) => setCadence(Number(v))}>
              <Stack gap={6}>
                {LOOP_DRAFT_CADENCES.map((s) => (
                  <Radio key={s} value={String(s)} label={`Every ${formatCadence(s)}`} description={CADENCE_HINT[s]} />
                ))}
              </Stack>
            </Radio.Group>
            <Paper withBorder p="sm" radius="md">
              <Text size="sm" fw={600} mb={4}>
                Model and effort
              </Text>
              <Text size="xs" c="dimmed" mb="xs">
                The loop's own, given to its session when a PC starts it from here. Defaults follow the project's settings; you can change them later on its card.
              </Text>
              <LoopRunSettingsFields value={runSettings} onChange={setRunSettings} />
            </Paper>
            {saveError && (
              <Alert color="red" variant="light" p="sm">
                {saveError}
              </Alert>
            )}
          </Stack>
        </Stepper.Step>

        <Stepper.Step label="Start it" description="Copy or start">
          {saved && (
            <StartStep
              draft={draft!}
              prompt={saved.prompt}
              machines={machines}
              busy={busy}
              error={saveError}
              onStart={(m) => void save(m)}
            />
          )}
        </Stepper.Step>
      </Stepper>

      <Group justify="space-between">
        <Button variant="default" onClick={() => (step === 0 ? onClose() : setStep((s) => s - 1))} disabled={Boolean(draft?.start)}>
          {step === 0 ? 'Cancel' : 'Back'}
        </Button>
        {step < 3 ? (
          <Button onClick={() => void next()} disabled={!canNext} loading={busy === 'save'}>
            {step === 2 ? 'Save and show the prompt' : 'Next'}
          </Button>
        ) : (
          <Button variant="default" onClick={onClose}>
            Close
          </Button>
        )}
      </Group>
    </Stack>
  );
}

function StartStep({
  draft,
  prompt,
  machines,
  busy,
  error,
  onStart,
}: {
  draft: LoopDraft;
  prompt: string;
  machines: LoopDraftsResponse['projects'][number]['machines'];
  busy: string | null;
  error: string | null;
  onStart: (machine: string) => void;
}) {
  return (
    <Stack gap="md" mt="md">
      <Group gap={6}>
        <ThemeIcon size="sm" color="teal" variant="light">
          <IconCircleCheck size={14} />
        </ThemeIcon>
        <Text size="sm">
          Saved. <b>{draft.name}</b> in {draft.project}, every {formatCadence(draft.cadenceSeconds)}: its first run takes the instructions you wrote.
        </Text>
      </Group>

      <Paper withBorder radius="md" p="md">
        <Text fw={600} size="sm">
          Copy the prompt
        </Text>
        <Text size="xs" c="dimmed" mb="xs">
          Open a new Claude Code session in the project's folder ({draft.project}) and paste this as its first message. The loop shows on this tab when its first run starts.
        </Text>
        <CopyField value={prompt} label="Copy the prompt" />
        <Group mt="xs">
          <CopyTextButton value={prompt} size="xs">
            Copy prompt
          </CopyTextButton>
        </Group>
      </Paper>

      <Paper withBorder radius="md" p="md">
        <Text fw={600} size="sm">
          Or start it on a PC
        </Text>
        <Text size="xs" c="dimmed" mb="xs">
          A PC with messages on opens a new Claude Code window in the project's folder and starts the loop. Windows only for now.
        </Text>
        {draft.start ? (
          <StartProgress draft={draft} />
        ) : machines.length === 0 ? (
          <Text size="sm" c="dimmed">
            No PC has reported from {draft.project} yet.
          </Text>
        ) : (
          <Stack gap={6}>
            {machines.map((m) => (
              <Group key={m.machine} gap="sm" wrap="nowrap" align="center">
                <Button size="xs" leftSection={<IconPlayerPlay size={14} />} disabled={!m.canStart} loading={busy === m.machine} onClick={() => onStart(m.machine)}>
                  Start on {m.machine}
                </Button>
                {m.why && (
                  <Text size="xs" c="dimmed">
                    {m.why}
                  </Text>
                )}
              </Group>
            ))}
          </Stack>
        )}
        {error && (
          <Text size="xs" c="red" mt={6}>
            {error}
          </Text>
        )}
      </Paper>
    </Stack>
  );
}

/** Where starting it on a PC has got to. */
function StartProgress({ draft }: { draft: LoopDraft }) {
  const s = draft.start!;
  if (draft.usedAt) {
    return (
      <Group gap={6}>
        <Badge color="teal" variant="light" tt="none">
          Running
        </Badge>
        <Text size="sm">Its first run came in: it's on the Loops tab now.</Text>
      </Group>
    );
  }
  if (s.status === 'failed') {
    return (
      <Alert color="red" variant="light" p="sm" title={`${s.machine} couldn't start it`}>
        <Text size="sm">{s.reason}</Text>
        <Text size="xs" c="dimmed" mt={4}>
          The prompt above still works: paste it into a session yourself.
        </Text>
      </Alert>
    );
  }
  const steps: [string, boolean][] = [
    [`Asked ${s.machine}`, true],
    [`${s.machine} has it`, Boolean(s.sentAt)],
    ['Session open', s.status === 'opened'],
    ['First run', false],
  ];
  const current = steps.findIndex(([, done]) => !done);
  return (
    <Stack gap={4}>
      <Group gap={6}>
        {steps.map(([label, done], i) => (
          <Badge key={label} variant={done ? 'light' : 'outline'} color={done ? 'teal' : i === current ? 'blue' : 'gray'} tt="none" leftSection={i === current ? <Loader size={8} /> : undefined}>
            {label}
          </Badge>
        ))}
      </Group>
      <Text size="xs" c="dimmed">
        {!s.sentAt
          ? `Waiting for ${s.machine}'s next heartbeat (every minute or so, while it has a session open).`
          : s.status === 'opened'
            ? 'The window is open: the loop shows on this tab when its first run starts.'
            : `${s.machine} is opening a Claude Code window in the project's folder.`}
      </Text>
    </Stack>
  );
}

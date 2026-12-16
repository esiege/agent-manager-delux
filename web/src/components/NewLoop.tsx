// New loop: a step-by-step modal on the Loops tab. The owner names the loop, picks its project,
// writes what each run does and how often it runs; the manager keeps that as a draft, and the
// loop's first run takes its instructions from it. Saving asks a PC with messages on in that project
// to open the session itself, by default; the prompt to paste into Claude Code is the fallback. Until its first run
// comes in, the tab shows it as a placeholder card (PendingLoops), with how far starting it got.
// It can start as a copy of a loop in another project: Claude rewrites its instructions for this one
// (POST /loops/new-copy), and the modal shows the migration report beside them.

import {
  LOOP_DRAFT_CADENCES,
  LOOP_DRAFT_NAME,
  formatCadence,
  leadInstructionsTemplate,
  loopInstructionsTemplate,
  newLoopPrompt,
  type LoopCopyReport,
  type LoopCopyResponse,
  type LoopDraft,
  type LoopRunSettings,
  type LoopDraftResponse,
  type LoopDraftsResponse,
} from '@agent-manager-delux/shared';
import { Alert, Badge, Box, Button, Group, List, Loader, Modal, Paper, Radio, ScrollArea, SegmentedControl, Select, Stack, Stepper, Switch, Text, TextInput, Textarea, ThemeIcon } from '@mantine/core';
import { IconArrowRight, IconCircleCheck, IconCopy, IconCrown, IconPlayerPlay, IconPlus, IconRefresh, IconTrash } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySuccess } from '../lib/notify';
import { CopyField, CopyTextButton } from './Copy';
import { LoopRunSettingsFields } from './LoopRunSettings';
import { RelativeTime } from './Time';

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

/** `onChanged` runs once it's saved (the tab shows it as being set up) and again when its first run comes in. */
export function NewLoopButton({ project, onChanged }: { project: string | null; onChanged: () => void }) {
  const [opened, setOpened] = useState(false);
  return (
    <>
      <Button size="compact-sm" leftSection={<IconPlus size={14} />} onClick={() => setOpened(true)}>
        New loop
      </Button>
      <Modal opened={opened} onClose={() => setOpened(false)} title="New loop" size="min(960px, 94vw)" scrollAreaComponent={ScrollArea.Autosize} closeOnClickOutside={false}>
        {opened && <NewLoopWizard initialProject={project} onChanged={onChanged} onClose={() => setOpened(false)} />}
      </Modal>
    </>
  );
}

function NewLoopWizard({ initialProject, onChanged, onClose }: { initialProject: string | null; onChanged: () => void; onClose: () => void }) {
  const [info, setInfo] = useState<LoopDraftsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [project, setProject] = useState<string | null>(initialProject);
  const [goal, setGoal] = useState('');
  const [lead, setLead] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [cadence, setCadence] = useState(1200);
  const [runSettings, setRunSettings] = useState<LoopRunSettings>({});
  // The PC that starts it when it's saved: '' to paste the prompt instead; null until picked (the first PC that can).
  const [startOn, setStartOn] = useState<string | null>(null);
  const [saved, setSaved] = useState<LoopDraftResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Starting from a copy of another project's loop: the loop picked, and Claude's version of it for this project.
  const [from, setFrom] = useState<'blank' | 'copy'>('blank');
  const [copyFrom, setCopyFrom] = useState<string | null>(null);
  const [copied, setCopied] = useState<(LoopCopyResponse & { project: string }) | null>(null);
  const [copying, setCopying] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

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
    if (draft?.usedAt) onChanged();
  }, [draft?.usedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const projects = info?.projects ?? [];
  const chosenProject = project ?? (projects.length === 1 ? projects[0]!.project : null);
  const machines = projects.find((p) => p.project === chosenProject)?.machines ?? [];
  const startable = machines.filter((m) => m.canStart);
  // Started on a PC by default; pasting the prompt is the fallback.
  const startMachine = startOn === '' ? null : startable.find((m) => m.machine === startOn)?.machine ?? startable[0]?.machine ?? null;
  const cleanName = name.trim().replace(/\s+/g, ' ');
  const nameOk = LOOP_DRAFT_NAME.test(cleanName);

  const template = (asLead = lead) => (asLead ? leadInstructionsTemplate(goal, chosenProject) : loopInstructionsTemplate(goal));
  // Made as the lead (or not, again): instructions still as the template wrote them follow the switch.
  const pickLead = (on: boolean) => {
    if (instructions.trim() === template(!on).trim()) setInstructions(template(on));
    // A lead hands out the work for every loop: it gets the strongest model, unless one was picked.
    if (on && !runSettings.model) setRunSettings((r) => ({ ...r, model: 'claude-fable-5-2' }));
    setLead(on);
  };

  const copyable = (info?.loops ?? []).filter((l) => l.project !== chosenProject);
  const copyGroups = [...new Set(copyable.map((l) => l.project))].map((group) => ({
    group,
    items: copyable.filter((l) => l.project === group).map((l) => ({ value: l.id, label: `${l.title || l.name}${l.lead ? ' (lead)' : ''}` })),
  }));
  const isCopy = from === 'copy';
  // The copy in hand is for this loop and this project.
  const copyFresh = copied && copied.from.loop === copyFrom && copied.project === chosenProject ? copied : null;
  const report = isCopy ? copyFresh?.report ?? null : null;

  const canNext = [
    Boolean(chosenProject) && (isCopy ? Boolean(copyFrom) && info?.canCopy !== false && (!name.trim() || nameOk) : nameOk),
    instructions.trim().length > 0 && nameOk,
    true,
  ][step] ?? false;

  /** Has Claude rewrite the loop picked for this project, and fills the fields with it. */
  const copy = async () => {
    setCopying(true);
    setCopyError(null);
    try {
      const res = await api.copyLoopDraft({ loop: copyFrom!, project: chosenProject!, goal: goal.trim() || null });
      setCopied({ ...res, project: chosenProject! });
      if (!name.trim()) setName(res.name);
      if (!goal.trim()) setGoal(res.goal);
      setInstructions(res.instructions);
      setCadence(res.cadenceSeconds);
      if (res.runSettings) setRunSettings(res.runSettings);
      if (res.lead !== lead) setLead(res.lead);
      return true;
    } catch (err) {
      setCopyError((err as Error).message);
      return false;
    } finally {
      setCopying(false);
    }
  };

  const save = async (machine: string | null) => {
    setBusy(machine ?? 'save');
    setSaveError(null);
    try {
      const res = await api.saveLoopDraft({ name: cleanName, project: chosenProject!, goal: goal.trim() || null, instructions: instructions.trim(), cadenceSeconds: cadence, runSettings: Object.values(runSettings).some((v) => v !== null && v !== undefined) ? runSettings : null, ...(lead ? { lead: true } : {}), machine });
      setSaved(res);
      // The tab shows it as being set up from now on, modal open or not.
      onChanged();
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
    if (step === 0 && isCopy) {
      if (!copyFresh && !(await copy())) return;
      if (copyFresh && !name.trim()) setName(copyFresh.name);
      setStep(1);
      return;
    }
    if (step === 0 && !instructions.trim()) setInstructions(template());
    // Saved on the way to the last step, so its first run finds the instructions, and started on the PC picked.
    if (step === 2 && !(await save(startMachine))) return;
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
            <SegmentedControl
              value={from}
              onChange={(v) => setFrom(v as 'blank' | 'copy')}
              data={[
                { value: 'blank', label: 'A new loop' },
                { value: 'copy', label: 'A copy of a loop from another project' },
              ]}
              aria-label="Start from"
            />
            {isCopy && (
              <Paper withBorder radius="md" p="sm">
                <Stack gap="xs">
                  <Text size="sm" c="dimmed">
                    Claude reads the loop's instructions and what the manager knows of both projects, rewrites them for this project and leaves out what doesn't apply there. You get a migration report with it, and can edit the result before saving. It doesn't read the project's files.
                  </Text>
                  {info.canCopy === false ? (
                    <Alert color="orange" variant="light" p="sm">
                      Copying asks Claude in the cloud, which needs an API key: set one in Settings on the Chat tab.
                    </Alert>
                  ) : (
                    <Select
                      label="Loop to copy"
                      data={copyGroups}
                      value={copyFrom}
                      onChange={setCopyFrom}
                      searchable
                      placeholder={copyable.length ? 'Pick a loop' : 'No loop in another project has instructions to copy'}
                      nothingFoundMessage="No such loop"
                      leftSection={<IconCopy size={14} />}
                    />
                  )}
                  {copyFrom && chosenProject && (
                    <Text size="xs" c="dimmed">
                      {(() => {
                        const l = copyable.find((x) => x.id === copyFrom);
                        return l ? (
                          <>
                            {l.project} <IconArrowRight size={11} style={{ verticalAlign: 'middle' }} /> {chosenProject}
                            {l.summary ? ` · ${l.summary}` : ''}
                          </>
                        ) : null;
                      })()}
                    </Text>
                  )}
                  {copying && (
                    <Group gap={6}>
                      <Loader size="xs" />
                      <Text size="xs" c="dimmed">
                        Claude is rewriting it for {chosenProject}: this takes up to 40 seconds.
                      </Text>
                    </Group>
                  )}
                  {copyError && (
                    <Alert color="red" variant="light" p="sm">
                      {copyError}
                    </Alert>
                  )}
                </Stack>
              </Paper>
            )}
            <TextInput
              label="Name"
              description="Short and plain: it's how the loop shows on this tab, and what its agent names it each run."
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              placeholder={isCopy ? 'The copied loop\'s name, unless you give one' : 'Boss loop'}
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
            <Switch
              checked={lead}
              onChange={(e) => pickLead(e.currentTarget.checked)}
              label={
                <Group gap={6} component="span">
                  <IconCrown size={14} aria-hidden />
                  Make it the project's lead
                </Group>
              }
              description="The lead hands the project's tasks to its other loops, answers their questions and doesn't build. If the project has a lead, this one takes over at its first run."
            />
          </Stack>
        </Stepper.Step>

        <Stepper.Step label="Each run" description="Its instructions">
          <Stack gap="sm" mt="md">
            {report && copyFresh && <CopyReport report={report} from={copyFresh.from} to={chosenProject!} />}
            <Text size="sm" c="dimmed">
              What the agent does every run. It gets these at the start of each run, and you can change them on the loop's card later. Plain steps work best.
            </Text>
            <Textarea autosize minRows={10} maxRows={24} value={instructions} onChange={(e) => setInstructions(e.currentTarget.value)} styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 13 } }} />
            <Group gap="xs">
              {copyFresh ? (
                <Button size="compact-xs" variant="default" onClick={() => setInstructions(copyFresh.instructions)} disabled={instructions === copyFresh.instructions}>
                  Back to Claude's version
                </Button>
              ) : (
                <Button size="compact-xs" variant="default" onClick={() => setInstructions(template())}>
                  Start again from the template
                </Button>
              )}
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
            <Paper withBorder p="sm" radius="md">
              <Text size="sm" fw={600} mb={4}>
                Start it
              </Text>
              {startable.length > 0 ? (
                <Select
                  description="A PC with messages on opens a new Claude Code window in the project's folder and starts the loop as soon as it's saved. Windows only for now."
                  data={[...startable.map((m) => ({ value: m.machine, label: `On ${m.machine}, now` })), { value: '', label: "Don't start it: I'll paste the prompt myself" }]}
                  value={startMachine ?? ''}
                  onChange={(v) => setStartOn(v ?? '')}
                  allowDeselect={false}
                  aria-label="Start it"
                />
              ) : (
                <Text size="xs" c="dimmed">
                  {machines.length === 0
                    ? `No PC has reported from ${chosenProject ?? 'this project'} yet: you'll paste the prompt into a session there yourself.`
                    : `No PC can start it from here (${machines.map((m) => m.why).join('; ')}): you'll paste the prompt into a session there yourself.`}
                </Text>
              )}
            </Paper>
            {saveError && (
              <Alert color="red" variant="light" p="sm">
                {saveError}
              </Alert>
            )}
          </Stack>
        </Stepper.Step>

        <Stepper.Step label="Start it" description="Copy or start">
          {saved && report && copyFresh && (
            <Box mt="md">
              <CopyReport report={report} from={copyFresh.from} to={saved.draft.project} />
            </Box>
          )}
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
          <Button onClick={() => void next()} disabled={!canNext || copying} loading={busy !== null || copying}>
            {step === 0 && isCopy && !copyFresh ? `Adapt it for ${chosenProject ?? 'the project'}` : step !== 2 ? 'Next' : startMachine ? `Save and start on ${startMachine}` : 'Save and show the prompt'}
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

/** The migration report: what a copied loop kept, changed and dropped, and what to check before it runs. */
function CopyReport({ report, from, to }: { report: LoopCopyReport; from: LoopCopyResponse['from']; to: string }) {
  const parts: [string, string[], string][] = [
    ['Check before it runs', report.check, 'orange'],
    ['Changed for ' + to, report.changed, 'blue'],
    ['Left out', report.dropped, 'gray'],
    ['Kept as it was', report.kept, 'teal'],
  ];
  return (
    <Paper withBorder radius="md" p="sm" aria-label="Migration report">
      <Group gap={6} mb={4}>
        <IconCopy size={14} aria-hidden />
        <Text size="sm" fw={600}>
          Migration report: {from.name} from {from.project}
        </Text>
      </Group>
      {report.summary && (
        <Text size="sm" mb="xs">
          {report.summary}
        </Text>
      )}
      <Stack gap="xs">
        {parts
          .filter(([, items]) => items.length > 0)
          .map(([label, items, color]) => (
            <Box key={label}>
              <Badge variant="light" color={color} tt="none" mb={4}>
                {label} · {items.length}
              </Badge>
              <List size="sm" spacing={2}>
                {items.map((item, i) => (
                  <List.Item key={i}>{item}</List.Item>
                ))}
              </List>
            </Box>
          ))}
      </Stack>
    </Paper>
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
  const copy = (
    <Paper withBorder radius="md" p="md" key="copy">
      <Text fw={600} size="sm">
        {draft.start ? 'Or paste the prompt yourself' : 'Copy the prompt'}
      </Text>
      <Text size="xs" c="dimmed" mb="xs">
        {draft.start
          ? `If the PC can't start it: open a new Claude Code session in the project's folder (${draft.project}) and paste this as its first message.`
          : `Open a new Claude Code session in the project's folder (${draft.project}) and paste this as its first message. Until its first run starts, it shows on this tab as not started, where you can still copy the prompt or start it on a PC: you can close this.`}
      </Text>
      <CopyField value={prompt} label="Copy the prompt" />
      <Group mt="xs">
        <CopyTextButton value={prompt} size="xs">
          Copy prompt
        </CopyTextButton>
      </Group>
    </Paper>
  );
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

      {!draft.start && copy}

      <Paper withBorder radius="md" p="md">
        <Text fw={600} size="sm">
          {draft.start ? `Starting it on ${draft.start.machine}` : 'Or start it on a PC'}
        </Text>
        <Text size="xs" c="dimmed" mb="xs">
          {draft.start
            ? "It opens a new Claude Code window in the project's folder and starts the loop. You can close this: until its first run comes in, the tab shows how far it got."
            : "A PC with messages on opens a new Claude Code window in the project's folder and starts the loop. Windows only for now."}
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

      {draft.start && copy}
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
          The prompt still works: copy it and paste it into a session in {draft.project} yourself.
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

/** A session opened this long ago with no first run in means something went wrong. */
const NO_FIRST_RUN_MS = 10 * 60_000;

/** What looks wrong with a new loop a PC was asked to start, if anything. One nothing started says so on its card. */
export function pendingLoopProblem(draft: LoopDraft, now: number): { color: 'red' | 'orange'; title: string; text: string } | null {
  const s = draft.start;
  if (s?.status === 'failed') return null; // StartProgress says why
  if (s?.status === 'opened' && s.at && now - Date.parse(s.at) > NO_FIRST_RUN_MS) {
    return {
      color: 'orange',
      title: 'No first run yet',
      text: `${s.machine} said it opened the session, but no run of a loop named ${draft.name} has come in from ${draft.project}. Look at that window: a loop run under another name or from another folder doesn't pick up these instructions.`,
    };
  }
  return null;
}

type ProjectMachines = LoopDraftsResponse['projects'][number]['machines'];

/** New loops made on this tab that haven't had their first run: a placeholder card each. */
export function PendingLoops({ drafts, now, onChanged }: { drafts: LoopDraft[]; now: number; onChanged: () => void }) {
  // A loop nothing has started yet offers its project's PCs, to start it from its card.
  const [projects, setProjects] = useState<LoopDraftsResponse['projects'] | null>(null);
  const notStarted = drafts.some((d) => !d.start);
  useEffect(() => {
    if (!notStarted) return;
    const ctl = new AbortController();
    api
      .loopDrafts(ctl.signal)
      .then((res) => setProjects(res.projects))
      .catch(() => undefined);
    return () => ctl.abort();
  }, [notStarted]);
  if (drafts.length === 0) return null;
  return (
    <Stack gap="sm" mb="md">
      {drafts.map((d) => (
        <PendingLoopCard key={d.id} draft={d} now={now} machines={projects?.find((p) => p.project === d.project)?.machines ?? null} onChanged={onChanged} />
      ))}
    </Stack>
  );
}

function PendingLoopCard({ draft, now, machines, onChanged }: { draft: LoopDraft; now: number; machines: ProjectMachines | null; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const prompt = newLoopPrompt(draft.name, draft.cadenceSeconds);
  const problem = pendingLoopProblem(draft, now);
  const failed = draft.start?.status === 'failed';
  // Nothing starts it by itself: it waits for the prompt to be pasted, or a PC to be asked.
  const notStarted = !draft.start;

  const start = async (machine: string, again: boolean) => {
    setBusy(machine);
    try {
      await api.saveLoopDraft({
        name: draft.name,
        project: draft.project,
        goal: draft.goal,
        instructions: draft.instructions,
        cadenceSeconds: draft.cadenceSeconds,
        runSettings: draft.runSettings ?? null,
        ...(draft.lead ? { lead: true } : {}),
        machine,
      });
      notifySuccess(`Asked ${machine}${again ? ' again' : ''} to start ${draft.name}`);
      onChanged();
    } catch (err) {
      notifyError(err, again ? "Couldn't ask it again" : "Couldn't ask it to start");
    } finally {
      setBusy(null);
    }
  };
  const discard = async () => {
    if (!window.confirm(`Discard ${draft.name}? Its instructions go with it. A session already running its prompt would start a loop without them.`)) return;
    setBusy('discard');
    try {
      await api.discardLoopDraft(draft.id);
      onChanged();
    } catch (err) {
      notifyError(err, "Couldn't discard it");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Paper withBorder radius="md" p="md" style={{ borderStyle: 'dashed' }} aria-label={`${draft.name}: ${notStarted ? 'not started yet' : 'being set up'}`}>
      <Group justify="space-between" align="flex-start" gap="sm">
        <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
          <Group gap="xs">
            {!notStarted && !failed && !problem && <Loader size={12} />}
            <Text fw={600}>{draft.name}</Text>
            {draft.lead && (
              <Badge variant="filled" color="indigo" tt="none" leftSection={<IconCrown size={12} aria-hidden />}>
                Lead
              </Badge>
            )}
            <Badge variant="light" color={failed ? 'red' : problem ? problem.color : notStarted ? 'orange' : 'blue'} tt="none">
              {failed ? "Couldn't start" : problem ? problem.title : notStarted ? 'Not started' : 'Being set up'}
            </Badge>
          </Group>
          <Text size="xs" c="dimmed">
            {draft.project} · every {formatCadence(draft.cadenceSeconds)} · {draft.byAgent ? 'made by an agent you asked' : 'saved'} <RelativeTime iso={draft.createdAt} size="xs" />
          </Text>
        </Stack>
        <Group gap="xs">
          <CopyTextButton value={prompt} size="xs" variant="default">
            Copy prompt
          </CopyTextButton>
          {failed && (
            <Button size="xs" variant="default" leftSection={<IconRefresh size={14} />} loading={busy === draft.start!.machine} disabled={busy !== null} onClick={() => void start(draft.start!.machine, true)}>
              Try {draft.start!.machine} again
            </Button>
          )}
          <Button size="xs" variant="subtle" color="gray" leftSection={<IconTrash size={14} />} loading={busy === 'discard'} disabled={busy !== null} onClick={() => void discard()}>
            Discard
          </Button>
        </Group>
      </Group>
      <Box mt="sm">
        {draft.start ? (
          <StartProgress draft={draft} />
        ) : (
          <Stack gap={6}>
            <Text size="xs" c="dimmed">
              Nothing starts it by itself: paste the prompt into a new Claude Code session in {draft.project}, or start it on a PC. It turns into a loop card here once its first run starts. Pasted it already? Look at that session: it may be stopped on a question or a permission prompt.
            </Text>
            {machines && machines.length > 0 && (
              <Group gap="sm">
                {machines.map((m) => (
                  <Group key={m.machine} gap={6} wrap="nowrap">
                    <Button size="xs" leftSection={<IconPlayerPlay size={14} />} disabled={!m.canStart || busy !== null} loading={busy === m.machine} onClick={() => void start(m.machine, false)}>
                      Start on {m.machine}
                    </Button>
                    {m.why && (
                      <Text size="xs" c="dimmed">
                        {m.why}
                      </Text>
                    )}
                  </Group>
                ))}
              </Group>
            )}
          </Stack>
        )}
        {problem && (
          <Alert color={problem.color} variant="light" p="sm" mt={draft.start ? 'xs' : 0}>
            <Text size="sm">{problem.text}</Text>
          </Alert>
        )}
      </Box>
    </Paper>
  );
}

// The loop's own model, effort, fast mode and compact-at, picked on its card. The manager starts,
// resumes and restarts the loop's session with them (--model, --effort, --settings).

import { Anchor, Button, Group, Indicator, Modal, SegmentedControl, Select, Stack, Switch, Text, ThemeIcon, Tooltip } from '@mantine/core';
import { IconCpu, IconInfoCircle } from '@tabler/icons-react';
import { useState } from 'react';
import { TASK_LEVELS, TASK_LEVEL_ENGINE, TASK_LEVEL_LABEL, SUBS_AT_ONCE, SUB_CALLS, BALANCED_COMPACT_AT, COMPACT_BETWEEN, LOOP_COMPACT_AT, LOOP_EFFORTS, LOOP_MODELS, compactAtOf, describeLoopRunSettings, effortTestNow, type LoopCompactMode, type LoopEffort, type LoopRunSettings, type LoopView } from '@agent-manager-delux/shared';
import { lastEngines, sameModel, switchedModel } from '../lib/loopModel';

const DEFAULT = '';

const EFFORT_ABOUT: Record<string, string> = {
  low: 'Quickest and cheapest: fine for a loop that mostly checks and ends idle.',
  medium: 'A balance of speed and care.',
  high: 'More thinking per step: slower and dearer, for work that needs care.',
  xhigh: 'More again.',
  max: 'The most thinking the model allows: slowest and dearest.',
};

/** The models its latest runs used, as the usage reports them. */
function modelsUsed(loop: LoopView): string[] {
  // The model and effort its replies ran at, where the run kept them; else the models its tokens name.
  const withEngines = loop.runs.find((r) => r.engines?.length);
  if (withEngines) return withEngines.engines!.map((e) => `${LOOP_MODELS.find((m) => m.value === e.model)?.label ?? e.model}${e.effort ? ` at ${e.effort} effort` : ''}`);
  const run = loop.runs.find((r) => r.usage.length > 0);
  return run ? [...new Set(run.usage.map((u) => u.model))] : [];
}

const COMPACT_ABOUT: Record<LoopCompactMode | '', string> = {
  '': 'Its conversation grows until it reaches the limit below.',
  light: `Over ${COMPACT_BETWEEN.light / 1000}K tokens, it's summarised before the next run.`,
  balanced: `Over ${COMPACT_BETWEEN.balanced / 1000}K tokens, it's summarised before the next run. During a run, at ${BALANCED_COMPACT_AT / 1000}K unless you pick another limit below.`,
  fresh: 'Every run starts in a new session, knowing only its instructions and files. For loops that keep good notes.',
};

const kilo = (n: number) => `${Math.round(n / 1000)}K`;

/** How long the loop's conversation is, and what compacting has done to it lately. Null with nothing known. */
export function LoopContextLine({ loop }: { loop: LoopView }) {
  const since = Date.now() - 7 * 86_400_000;
  const recent = (loop.compactions ?? []).filter((c) => Date.parse(c.at) >= since);
  const said = (list: typeof recent, who: string) => (list[0] ? `${who} compacted ${list.length === 1 ? 'once' : `${list.length} times`} in 7 days, last from ${kilo(list[0].from)}${list[0].to ? ` to ${kilo(list[0].to)}` : ''}.` : null);
  const own = recent.filter((c) => !c.sub);
  const parts = [loop.context ? `Its conversation holds ${kilo(loop.context.tokens)} tokens.` : null, said(own, 'It was'), said(recent.filter((c) => c.sub), 'Its sub-agents were')].filter(Boolean);
  if (!parts.length) return null;
  const limits = [loop.runSettings?.compact && loop.runSettings.compact !== 'fresh' ? COMPACT_BETWEEN[loop.runSettings.compact] : null, compactAtOf(loop.runSettings)].filter((n): n is number => n !== null);
  const left = own[0]?.to ?? null;
  const low = left !== null && limits.length > 0 && Math.min(...limits) < left * 1.5;
  const subsLeft = recent.find((c) => c.sub)?.to ?? null;
  const subsAt = loop.runSettings?.compactSubsAt ?? null;
  const subsLow = subsLeft !== null && subsAt !== null && subsAt < subsLeft * 1.5;
  return (
    <Text size="xs" c={low || subsLow ? 'orange' : 'dimmed'}>
      {parts.join(' ')}
      {low && ` That leaves little room under ${kilo(Math.min(...limits))}, so it would compact over and over: pick a higher limit.`}
      {subsLow && ` Its sub-agents have little room under ${kilo(subsAt!)}: pick a higher limit for them.`}
    </Text>
  );
}

/** The sub-agents of the last week, and any that went past the loop's limit. Null with none; `overOnly` (on the card): or none over. */
export function LoopSubAgentsLine({ loop, overOnly = false }: { loop: LoopView; overOnly?: boolean }) {
  const since = Date.now() - 7 * 86_400_000;
  const recent = (loop.subAgents ?? []).filter((s) => Date.parse(s.at) >= since);
  if (!recent.length) return null;
  const limit = loop.runSettings?.subCalls ?? null;
  // Those that ran before the limit was set aren't over it.
  const over = limit ? recent.filter((s) => s.calls > limit && s.at > (loop.runSettingsAt ?? '')) : [];
  if (overOnly && !over.length) return null;
  const most = Math.max(...(over.length ? over : recent).map((s) => s.calls));
  return (
    <Text size="xs" c={over.length ? 'orange' : 'dimmed'}>
      {over.length
        ? `${over.length === 1 ? 'A sub-agent' : `${over.length} of its last ${recent.length} sub-agents`} went over its limit of ${limit} tool calls${over.length === 1 ? `: it made ${most}` : `, the longest with ${most}`}.${runSettingsPending(loop) ? " Its session hasn't restarted with the limit yet." : ' Smaller tasks for each would keep them under it.'}`
        : `Its last ${recent.length === 1 ? 'sub-agent' : `${recent.length} sub-agents`} made up to ${most} tool calls${recent.length === 1 ? '' : ' each'}${limit ? `, within its limit of ${limit}` : ''}.`}
    </Text>
  );
}

type EffortPair = [LoopEffort, LoopEffort];

/** Two different efforts: picking the other's swaps them. */
function EffortPairFields({ pair, onPair, disabled }: { pair: EffortPair; onPair: (pair: EffortPair) => void; disabled?: boolean }) {
  const pick = (i: 0 | 1, v: string) => {
    const e = v as LoopEffort;
    const other = pair[1 - i]!;
    const kept = e === other ? pair[i] : other;
    onPair(i === 0 ? [e, kept] : [kept, e]);
  };
  return (
    <Stack gap={6}>
      {([0, 1] as const).map((i) => (
        <div key={i}>
          <Text size="xs" c="dimmed">
            {i === 0 ? 'First day' : 'Next day'}
          </Text>
          <SegmentedControl size="xs" fullWidth disabled={disabled} data={[...LOOP_EFFORTS]} value={pair[i]} onChange={(v) => pick(i, v)} aria-label={i === 0 ? 'Effort on the first day' : 'Effort on the next day'} />
        </div>
      ))}
    </Stack>
  );
}

/** The fields, shared by the card's picker and the New loop modal. */
export function LoopRunSettingsFields({
  value,
  onChange,
  disabled,
  pair,
  onPair,
}: {
  value: LoopRunSettings;
  onChange: (next: LoopRunSettings) => void;
  disabled?: boolean;
  /** The two efforts it alternates by day, or null when it doesn't. */
  pair?: EffortPair | null;
  /** Given where a loop can alternate. */
  onPair?: (pair: EffortPair | null) => void;
}) {
  const set = (patch: LoopRunSettings) => onChange({ ...value, ...patch });
  const known = LOOP_MODELS.some((m) => m.value === value.model);
  return (
    <Stack gap="sm">
      <Select
        label="Model"
        description="Default: the project's setting, else your account's."
        size="xs"
        disabled={disabled}
        allowDeselect={false}
        comboboxProps={{ withinPortal: true }}
        data={[{ value: DEFAULT, label: 'Default' }, ...LOOP_MODELS, ...(value.model && !known ? [{ value: value.model, label: value.model }] : [])]}
        value={value.model ?? DEFAULT}
        onChange={(v) => set({ model: v || null })}
      />
      <div>
        <Text size="xs" fw={500}>
          Effort
        </Text>
        {onPair && (
          <Switch
            size="xs"
            my={6}
            disabled={disabled}
            label="Compare two efforts: alternate them by day"
            checked={Boolean(pair)}
            onChange={(e) => onPair(e.currentTarget.checked ? (value.effort && value.effort !== 'max' ? [value.effort, 'max'] : ['medium', 'max']) : null)}
          />
        )}
        {pair && onPair ? (
          <EffortPairFields pair={pair} onPair={onPair} disabled={disabled} />
        ) : (
        <SegmentedControl
          size="xs"
          fullWidth
          disabled={disabled}
          data={[{ value: DEFAULT, label: 'Default' }, ...LOOP_EFFORTS.map((e) => ({ value: e, label: e }))]}
          value={value.effort ?? DEFAULT}
          onChange={(v) => set({ effort: (v || null) as LoopRunSettings['effort'] })}
        />
        )}
        <Text size="xs" c="dimmed" mt={2}>
          {pair ? 'It works its normal queue, a day at each. Its session restarts between runs to switch. Compare them under Tasks > Metrics, with this loop picked.' : value.effort ? EFFORT_ABOUT[value.effort] : "The model's own default."}
        </Text>
      </div>
      <div>
        <Text size="xs" fw={500}>
          Fast mode
        </Text>
        <SegmentedControl
          size="xs"
          disabled={disabled}
          data={[
            { value: DEFAULT, label: 'Default' },
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
          value={value.fastMode === true ? 'on' : value.fastMode === false ? 'off' : DEFAULT}
          onChange={(v) => set({ fastMode: v === 'on' ? true : v === 'off' ? false : null })}
        />
        <Text size="xs" c={value.fastMode ? 'orange' : 'dimmed'} mt={2}>
          Each token counts twice against your limits, for up to 2.5 times faster output, and a model without it switches to Opus. Rarely worth it for a loop nobody watches.
        </Text>
      </div>
      <div>
        <Text size="xs" fw={500}>
          Between runs, shorten its conversation
        </Text>
        <SegmentedControl
          size="xs"
          fullWidth
          disabled={disabled}
          data={[
            { value: DEFAULT, label: 'Off' },
            { value: 'light', label: 'Light' },
            { value: 'balanced', label: 'Balanced' },
            { value: 'fresh', label: 'Aggressive' },
          ]}
          value={value.compact ?? DEFAULT}
          onChange={(v) => set({ compact: (v || null) as LoopRunSettings['compact'] })}
          aria-label="Between runs, shorten its conversation"
        />
        <Text size="xs" c="dimmed" mt={2}>
          {COMPACT_ABOUT[value.compact ?? '']}
          {value.compact ? ' Its session restarts for it, in a console.' : ''}
        </Text>
      </div>
      <Select
        label="During a run, compact at"
        description="How full the context gets before it's summarised. Lower keeps each run's re-read smaller (cheaper), at the cost of what it remembers."
        size="xs"
        disabled={disabled}
        allowDeselect={false}
        comboboxProps={{ withinPortal: true }}
        data={[
          { value: DEFAULT, label: value.compact === 'balanced' ? `Balanced's ${BALANCED_COMPACT_AT / 1000}K tokens` : "Default (the model's window)" },
          ...LOOP_COMPACT_AT.map((n) => ({
            value: String(n),
            label: `${n / 1000}K tokens`,
          })),
        ]}
        value={value.compactAt ? String(value.compactAt) : DEFAULT}
        onChange={(v) => set({ compactAt: v ? Number(v) : null })}
      />
      <Select
        label="Compact sub-agents at"
        description="A limit of their own for its general-purpose helpers, which do nearly all its sub-agent work. 200K suits most loops. They then get the manager's own version of that helper's instructions."
        size="xs"
        disabled={disabled}
        allowDeselect={false}
        comboboxProps={{ withinPortal: true }}
        data={[{ value: DEFAULT, label: 'Default (the same as during a run)' }, ...LOOP_COMPACT_AT.map((n) => ({ value: String(n), label: `${n / 1000}K tokens` }))]}
        value={value.compactSubsAt ? String(value.compactSubsAt) : DEFAULT}
        onChange={(v) => set({ compactSubsAt: v ? Number(v) : null })}
        error={value.compactSubsAt && value.compactSubsAt > (compactAtOf(value) ?? Infinity) ? `They compact at ${kilo(compactAtOf(value)!)} already, the limit during a run` : undefined}
      />
      <Select
        label="Sub-agents at once"
        description="Claude Code refuses to start more until one finishes."
        size="xs"
        disabled={disabled}
        allowDeselect={false}
        comboboxProps={{ withinPortal: true }}
        data={[{ value: DEFAULT, label: 'No limit of its own' }, ...SUBS_AT_ONCE.map((n) => ({ value: String(n), label: String(n) }))]}
        value={value.subsAtOnce ? String(value.subsAtOnce) : DEFAULT}
        onChange={(v) => set({ subsAtOnce: v ? Number(v) : null })}
      />
      <Select
        label="Tool calls for each sub-agent"
        description="Long sub-agents use the most tokens. Near the limit, one is told to write its notes and finish, and a fresh one carries on. It's never cut off. 100 suits most loops."
        size="xs"
        disabled={disabled}
        allowDeselect={false}
        comboboxProps={{ withinPortal: true }}
        data={[{ value: DEFAULT, label: 'No limit' }, ...SUB_CALLS.map((n) => ({ value: String(n), label: `About ${n}` }))]}
        value={value.subCalls ? String(value.subCalls) : DEFAULT}
        onChange={(v) => set({ subCalls: v ? Number(v) : null })}
      />
      <div>
        <Switch
          size="xs"
          label="Run each task at its level"
          disabled={disabled}
          checked={value.taskLevels === true}
          onChange={(e) => set({ taskLevels: e.currentTarget.checked || null })}
        />
        <Text size="xs" c="dimmed" mt={2}>
          Each task goes to a sub-agent with the model and effort its level needs ({TASK_LEVELS.map((l) => `${TASK_LEVEL_LABEL[l]}: ${TASK_LEVEL_ENGINE[l].label}`).join('; ')}). You see and change a task's level on the Tasks tab. Work the loop does itself, such as 1-point tasks, still runs on the model picked above.
        </Text>
      </div>
    </Stack>
  );
}


/**
 * Settings not in the loop's session: its latest run ran on another model or effort than the ones
 * set, whenever they were saved. What a run can't show (fast mode, compact-at, or no run yet) goes
 * by when they were saved and when the manager last started or resumed the session with them.
 */
export function runSettingsPending(loop: LoopView): boolean {
  // Switched in its session (/model) after running on the saved model: that's not waiting to apply.
  if (switchedModel(loop)) return false;
  const at = loop.runSettingsAt;
  const stamped = Boolean(at && !(loop.runSettingsAppliedAt && loop.runSettingsAppliedAt >= at));
  const s = loop.runSettings;
  const engines = lastEngines(loop);
  if (s && (s.model || s.effort) && engines) {
    if (!engines.every((e) => (!s.model || sameModel(s.model, e.model)) && (!s.effort || e.effort === s.effort))) return true;
    if (s.fastMode == null && compactAtOf(s) === null && s.compactSubsAt == null && s.subsAtOnce == null && s.subCalls == null && !s.taskLevels) return false;
  }
  return stamped;
}

/** Whether the loop's session can be restarted (or resumed) from here: a Claude Code session the manager knows. */
const canRestart = (loop: LoopView) => loop.kind === 'claude-code' && loop.agentState !== null;
const sessionOpen = (loop: LoopView) => loop.agentState !== null && loop.agentState !== 'stopped';

const clockOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/**
 * Where a restart (or resume) asked from here has got to, or null when none is. `forceable`: a
 * restart still waiting for a quiet moment, which Restart now can cut short.
 */
export function restartState(loop: Pick<LoopView, 'resume'>): { text: string; color: string; waiting: boolean; forceable: boolean } | null {
  const r = loop.resume;
  if (!r) return null;
  const verb = r.restart ? 'restart' : 'resume';
  if (r.fresh) {
    if (r.status === 'failed') return { text: `Couldn't restart it: ${r.reason ?? 'no reason given'}`, color: 'red', waiting: false, forceable: false };
    if (r.status === 'opened') return { text: `Restarted on ${r.machine} in a new session: it shows as running at its first run.`, color: 'dimmed', waiting: false, forceable: false };
    const now = r.force ? `${r.machine} closes its session within a minute or so and starts a new one.` : `Once its run is over, ${r.machine} closes its session and starts a new one.`;
    return { text: `Restarting: ${now}${r.waiting ? ` It said at ${clockOf(r.waiting.at)}: ${r.waiting.reason}.` : ''}`, color: 'blue', waiting: true, forceable: false };
  }
  if (r.status === 'failed') return { text: `Couldn't ${verb} it: ${r.reason ?? 'no reason given'}`, color: 'red', waiting: false, forceable: false };
  if (r.status === 'opened') return { text: `${r.restart ? 'Restarted' : 'Reopened'} on ${r.machine}: its next run shows what it runs on.`, color: 'dimmed', waiting: false, forceable: false };
  if (r.restart && r.force) return { text: `Restarting now: ${r.machine} ends its session at its next beat and reopens it with these, in a console window.`, color: 'blue', waiting: true, forceable: false };
  if (r.compact) return { text: `Compacting its conversation before its next run: once it's quiet, ${r.machine} closes its session, shortens it and reopens it.`, color: 'blue', waiting: true, forceable: false };
  if (r.restart) {
    // What the PC said it waits for (an up-to-date agentctl says), else what it's waiting for in general.
    const why = r.waiting ? ` ${r.machine} said at ${clockOf(r.waiting.at)}: ${r.waiting.reason}.` : '';
    return {
      text: `Waiting for a quiet moment between its runs: then ${r.machine} ends its session and reopens it with these, in a console window.${why} Restart now doesn't wait, and cuts off what it's doing.`,
      color: 'blue',
      waiting: true,
      forceable: true,
    };
  }
  return { text: r.sentAt ? `${r.machine} is reopening it…` : `Waiting for ${r.machine} to pick it up…`, color: 'dimmed', waiting: true, forceable: false };
}

/** The button on the card: what the loop runs with, and a popover to change it. */
export function LoopRunSettingsButton({
  loop,
  busy,
  onSave,
  onRestart,
}: {
  loop: LoopView;
  busy: boolean;
  /** `effortTest` is given when what it alternates changed: null stops it. */
  onSave: (settings: LoopRunSettings | null, effortTest?: EffortPair | null) => Promise<void>;
  /** Restarts its session with the settings saved (resumes a stopped one); cancel calls it off; force doesn't wait for a quiet moment. */
  onRestart: (cancel?: boolean, force?: boolean) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<LoopRunSettings>({});
  const [restarting, setRestarting] = useState(false);
  const [pair, setPair] = useState<EffortPair | null>(null);
  const test = loop.effortTest ?? null;
  const turn = test ? effortTestNow(test, Date.now()) : null;
  // While it alternates, both efforts are named rather than today's.
  const saved = test ? [describeLoopRunSettings({ ...loop.runSettings, effort: null }), `${test.efforts.join('/')} by day`].filter(Boolean).join(' · ') : describeLoopRunSettings(loop.runSettings);
  const used = modelsUsed(loop);
  const pending = runSettingsPending(loop);
  const restart = restartState(loop);
  const openNow = sessionOpen(loop);
  const pendingText = `Not in its session yet${used.length ? `: its last run used ${used.join(', ')}` : ''}. A session keeps the model and effort it started with, so ${
    canRestart(loop) ? `Save and ${openNow ? 'restart' : 'resume'} puts these in` : 'they apply when the manager next starts or resumes it'
  }. In a session open in VS Code, /model and /effort there switch it now.`;
  const start = () => {
    // The effort shown with alternating off is the one it goes back to.
    setDraft({ ...(loop.runSettings ?? {}), ...(test ? { effort: test.before } : {}) });
    setPair(test?.efforts ?? null);
    setOpen(true);
  };
  const cleaned = () => {
    const next = Object.fromEntries(Object.entries(draft).filter(([, v]) => v !== null && v !== undefined)) as LoopRunSettings;
    return Object.keys(next).length ? next : null;
  };
  const pairChanged = (pair?.join() ?? null) !== (test?.efforts.join() ?? null);
  /** What would be saved differs from what is. While it alternates, the effort is the test's. */
  const changed = () => {
    const as = (s: LoopRunSettings | null | undefined) => JSON.stringify([s?.model ?? null, pair ? null : (s?.effort ?? null), s?.fastMode ?? null, s?.compactAt ?? null, s?.compactSubsAt ?? null, s?.compact ?? null, s?.subsAtOnce ?? null, s?.subCalls ?? null, s?.taskLevels ?? null]);
    return pairChanged || as(cleaned()) !== as(loop.runSettings);
  };
  // Alternating the same two: today's effort goes back as it is, since another one would end it.
  const store = () => onSave(pair && !pairChanged ? { ...cleaned(), effort: loop.runSettings?.effort ?? null } : cleaned(), pairChanged ? pair : undefined);
  const save = async () => {
    try {
      await store();
      setOpen(false);
    } catch {
      // The error's shown; the popover stays open to try again.
    }
  };
  const saveAndRestart = async () => {
    setRestarting(true);
    try {
      if (changed()) await store();
      await onRestart();
      setOpen(false);
    } catch {
      // The error's shown; the popover stays open to try again.
    } finally {
      setRestarting(false);
    }
  };
  const info = `These are the loop's own, not the project's. They take effect when the manager starts, resumes or restarts its session, which opens it in a console with these settings. A session already running keeps what it started with: Save and restart ends it at a quiet moment between runs and reopens it with these (it needs messages on, on ${loop.machine}). A prompt you copy into a session yourself doesn't carry them.${used.length ? ` Its last run used ${used.join(', ')}.` : ''}`;
  return (
    <>
      <Tooltip
        label={`${restart?.waiting ? `${restart.text} ` : pending ? `${pendingText} ` : ''}${saved ? `Set: ${saved}` : 'Model, effort, fast mode and compact-at: the defaults'}${used.length ? `. Its last run used ${used.join(', ')}` : ''}`}
        multiline
        maw={300}
        openDelay={300}
      >
        <Indicator color="orange" size={9} offset={3} zIndex={1} processing disabled={!pending} label={undefined}>
          <Button
            size="xs"
            maw={220}
            styles={{ label: { overflow: 'hidden', textOverflow: 'ellipsis' } }}
            variant={saved ? 'light' : 'default'}
            leftSection={<IconCpu size={14} />}
            onClick={start}
            disabled={busy}
            aria-label={pending ? "The loop's model and effort: saved, not applied yet" : "The loop's model and effort"}
          >
            {saved ?? 'Model'}
          </Button>
        </Indicator>
      </Tooltip>
      <Modal
        opened={open}
        onClose={() => setOpen(false)}
        centered
        size={460}
        title={
          <Group gap={6} wrap="nowrap">
            <Text fw={600}>Model and effort: {loop.title ?? loop.name}</Text>
            <Tooltip label={info} multiline maw={340}>
              <ThemeIcon variant="subtle" color="gray" size="sm" aria-label="When these take effect" tabIndex={0}>
                <IconInfoCircle size={16} />
              </ThemeIcon>
            </Tooltip>
          </Group>
        }
      >
        <Stack gap="md">
          {restart ? (
            <Text size="xs" c={restart.color}>
              {restart.text}{' '}
              {restart.forceable && (
                <>
                  <Anchor component="button" type="button" size="xs" onClick={() => void onRestart(false, true).catch(() => undefined)}>
                    Restart now
                  </Anchor>
                  {' · '}
                </>
              )}
              {restart.waiting && (
                <Anchor component="button" type="button" size="xs" onClick={() => void onRestart(true).catch(() => undefined)}>
                  Call off
                </Anchor>
              )}
            </Text>
          ) : (
            pending && (
              <Text size="xs" c="orange">
                {pendingText}
              </Text>
            )
          )}
          {turn && (
            <Text size="xs" c="dimmed">
              Day {turn.day} of alternating: {turn.effort} until {new Date(turn.until).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.
            </Text>
          )}
          <LoopContextLine loop={loop} />
          <LoopSubAgentsLine loop={loop} />
          <LoopRunSettingsFields value={draft} onChange={setDraft} disabled={busy || restarting} pair={pair} onPair={loop.kind === 'claude-code' ? setPair : undefined} />
          <Group justify="flex-end" gap="xs">
            <Button size="xs" variant="subtle" color="gray" onClick={() => {
              setDraft({});
              setPair(null);
            }} disabled={busy || restarting}>
              All to default
            </Button>
            <Button size="xs" variant={canRestart(loop) ? 'default' : 'filled'} onClick={() => void save()} loading={busy && !restarting} disabled={restarting}>
              Save
            </Button>
            {canRestart(loop) && (
              <Tooltip
                label={
                  openNow
                    ? `Saves these, then at a quiet moment between its runs ${loop.machine} ends its session and reopens it with them, in a console window. It carries on the loop, history and all.`
                    : `Saves these, then ${loop.machine} reopens its session with them, in a console window, and it carries on the loop.`
                }
                multiline
                maw={300}
              >
                <Button size="xs" onClick={() => void saveAndRestart()} loading={restarting} disabled={busy && !restarting}>
                  {openNow ? 'Save and restart' : 'Save and resume'}
                </Button>
              </Tooltip>
            )}
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

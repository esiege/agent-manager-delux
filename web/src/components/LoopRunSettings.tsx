// The loop's own model, effort, fast mode and compact-at, picked on its card. The manager starts
// and resumes the loop's session with them (--model, --effort, --settings).

import {
  Button,
  Group,
  Popover,
  SegmentedControl,
  Select,
  Stack,
  Text,
  ThemeIcon,
  Tooltip,
} from "@mantine/core";
import { IconCpu, IconInfoCircle } from "@tabler/icons-react";
import { useState } from "react";
import {
  LOOP_COMPACT_AT,
  LOOP_EFFORTS,
  LOOP_MODELS,
  describeLoopRunSettings,
  type LoopRunSettings,
  type LoopView,
} from "@agent-manager-delux/shared";

const DEFAULT = "";

const EFFORT_ABOUT: Record<string, string> = {
  low: "Quickest and cheapest: fine for a loop that mostly checks and ends idle.",
  medium: "A balance of speed and care.",
  high: "More thinking per step: slower and dearer, for work that needs care.",
  xhigh: "More again.",
  max: "The most thinking the model allows: slowest and dearest.",
};

/** The models its latest runs used, as the usage reports them. */
function modelsUsed(loop: LoopView): string[] {
  const run = loop.runs.find((r) => r.usage.length > 0);
  return run ? [...new Set(run.usage.map((u) => u.model))] : [];
}

/** The fields, shared by the card's picker and the New loop modal. */
export function LoopRunSettingsFields({
  value,
  onChange,
  disabled,
}: {
  value: LoopRunSettings;
  onChange: (next: LoopRunSettings) => void;
  disabled?: boolean;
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
        comboboxProps={{ withinPortal: false }}
        data={[
          { value: DEFAULT, label: "Default" },
          ...LOOP_MODELS,
          ...(value.model && !known
            ? [{ value: value.model, label: value.model }]
            : []),
        ]}
        value={value.model ?? DEFAULT}
        onChange={(v) => set({ model: v || null })}
      />
      <div>
        <Text size="xs" fw={500}>
          Effort
        </Text>
        <SegmentedControl
          size="xs"
          fullWidth
          disabled={disabled}
          data={[
            { value: DEFAULT, label: "Default" },
            ...LOOP_EFFORTS.map((e) => ({ value: e, label: e })),
          ]}
          value={value.effort ?? DEFAULT}
          onChange={(v) =>
            set({ effort: (v || null) as LoopRunSettings["effort"] })
          }
        />
        <Text size="xs" c="dimmed" mt={2}>
          {value.effort
            ? EFFORT_ABOUT[value.effort]
            : "The model's own default."}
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
            { value: DEFAULT, label: "Default" },
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ]}
          value={
            value.fastMode === true
              ? "on"
              : value.fastMode === false
                ? "off"
                : DEFAULT
          }
          onChange={(v) =>
            set({ fastMode: v === "on" ? true : v === "off" ? false : null })
          }
        />
        <Text size="xs" c={value.fastMode ? "orange" : "dimmed"} mt={2}>
          Costs more: twice the price per token for up to 2.5 times faster
          output, and a model without it switches to Opus. Rarely worth it for a
          loop nobody watches.
        </Text>
      </div>
      <Select
        label="Compact at"
        description="How full the context gets before it's summarised. Lower keeps each run's re-read smaller (cheaper), at the cost of what it remembers."
        size="xs"
        disabled={disabled}
        allowDeselect={false}
        comboboxProps={{ withinPortal: false }}
        data={[
          { value: DEFAULT, label: "Default (the model's window)" },
          ...LOOP_COMPACT_AT.map((n) => ({
            value: String(n),
            label: `${n / 1000}K tokens`,
          })),
        ]}
        value={value.compactAt ? String(value.compactAt) : DEFAULT}
        onChange={(v) => set({ compactAt: v ? Number(v) : null })}
      />
    </Stack>
  );
}

/** The button on the card: what the loop runs with, and a popover to change it. */
export function LoopRunSettingsButton({
  loop,
  busy,
  onSave,
}: {
  loop: LoopView;
  busy: boolean;
  onSave: (settings: LoopRunSettings | null) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<LoopRunSettings>({});
  const saved = describeLoopRunSettings(loop.runSettings);
  const used = modelsUsed(loop);
  const start = () => {
    setDraft({ ...(loop.runSettings ?? {}) });
    setOpen(true);
  };
  const save = async () => {
    const next = Object.fromEntries(
      Object.entries(draft).filter(([, v]) => v !== null && v !== undefined),
    ) as LoopRunSettings;
    try {
      await onSave(Object.keys(next).length ? next : null);
      setOpen(false);
    } catch {
      // The error's shown; the popover stays open to try again.
    }
  };
  return (
    <Popover
      opened={open}
      onChange={setOpen}
      width={380}
      position="bottom-end"
      withArrow
      shadow="md"
      trapFocus
    >
      <Popover.Target>
        <Tooltip
          label={`${saved ? `Runs with: ${saved}` : "Model, effort, fast mode and compact-at: the defaults"}${used.length ? `. Its last run used ${used.join(", ")}` : ""}`}
          multiline
          maw={300}
          openDelay={300}
        >
          <Button
            size="xs"
            maw={220}
            styles={{ label: { overflow: "hidden", textOverflow: "ellipsis" } }}
            variant={saved ? "light" : "default"}
            leftSection={<IconCpu size={14} />}
            onClick={() => (open ? setOpen(false) : start())}
            disabled={busy}
            aria-label="The loop's model and effort"
          >
            {saved ?? "Model"}
          </Button>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="sm">
          <LoopRunSettingsFields
            value={draft}
            onChange={setDraft}
            disabled={busy}
          />
          <Group justify="space-between" gap="xs">
            <Tooltip
              multiline
              maw={320}
              withinPortal={false}
              label={`These are the loop's own, not the project's. They take effect when the manager next starts or resumes its session (Resume, or Start on a PC in New loop), which opens it in a console with these settings. A prompt you copy into a session yourself doesn't carry them. A session already running keeps what it started with: end it and Resume it to switch.${used.length ? ` Its last run used ${used.join(", ")}.` : ""}`}
            >
              <ThemeIcon
                variant="subtle"
                color="gray"
                size="sm"
                aria-label="When these take effect"
                tabIndex={0}
              >
                <IconInfoCircle size={16} />
              </ThemeIcon>
            </Tooltip>
            <Group gap="xs">
              <Button
                size="xs"
                variant="subtle"
                color="gray"
                onClick={() => setDraft({})}
                disabled={busy}
              >
                All to default
              </Button>
              <Button size="xs" onClick={() => void save()} loading={busy}>
                Save
              </Button>
            </Group>
          </Group>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

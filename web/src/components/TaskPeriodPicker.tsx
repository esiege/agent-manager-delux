// The Tasks tab's Metrics period: the presets (1 h to a year), and Custom, any length from 5
// minutes to a year, typed in minutes, hours or days. A custom period shows its length on its button;
// a click on it opens the box again to change it.

import { Button, Group, NumberInput, Popover, SegmentedControl, Select, Text } from '@mantine/core';
import { IconAdjustmentsHorizontal } from '@tabler/icons-react';
import { useState, type FormEvent } from 'react';
import { customPeriod, PERIOD_UNITS, periodParts, TASK_PERIODS, type PeriodUnit, type TaskPeriod } from '../lib/taskMetrics';

const CUSTOM = 'custom';
/** What the box starts at when no custom period is set. */
const START: { amount: number; unit: PeriodUnit } = { amount: 30, unit: 'm' };

export function TaskPeriodPicker({ period, onChange }: { period: TaskPeriod; onChange: (value: string) => void }) {
  const isCustom = !TASK_PERIODS.includes(period);
  const [opened, setOpened] = useState(false);
  const [amount, setAmount] = useState<number | string>(START.amount);
  const [unit, setUnit] = useState<PeriodUnit>(START.unit);
  const picked = typeof amount === 'number' ? customPeriod(amount, unit) : null;

  function open() {
    const parts = isCustom ? periodParts(period) : START;
    setAmount(parts.amount);
    setUnit(parts.unit);
    setOpened(true);
  }

  function apply(e: FormEvent) {
    e.preventDefault();
    if (!picked) return;
    onChange(picked.value);
    setOpened(false);
  }

  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" shadow="md" trapFocus withArrow>
      <Popover.Target>
        <SegmentedControl
          aria-label="Period"
          data={[
            ...TASK_PERIODS.map(({ value, label }) => ({ value, label })),
            {
              value: CUSTOM,
              label: (
                // A click on it opens the box, even when it's the period already.
                <Group gap={4} wrap="nowrap" onClick={open} title={isCustom ? 'Change the custom period' : 'Pick any period'}>
                  <IconAdjustmentsHorizontal size={14} />
                  {isCustom ? period.label : 'Custom'}
                </Group>
              ),
            },
          ]}
          value={isCustom ? CUSTOM : period.value}
          onChange={(v) => {
            if (v !== CUSTOM) onChange(v);
          }}
        />
      </Popover.Target>
      <Popover.Dropdown>
        <form onSubmit={apply}>
          <Text size="sm" fw={600} mb={6}>
            The last…
          </Text>
          <Group gap="xs" align="flex-start" wrap="nowrap">
            <NumberInput
              aria-label="How many"
              value={amount}
              onChange={setAmount}
              min={1}
              max={unit === 'd' ? 365 : unit === 'h' ? 8760 : 525600}
              allowDecimal={false}
              allowNegative={false}
              w={90}
              data-autofocus
            />
            <Select
              aria-label="Unit"
              data={PERIOD_UNITS}
              value={unit}
              onChange={(v) => v && setUnit(v as PeriodUnit)}
              allowDeselect={false}
              w={110}
              comboboxProps={{ withinPortal: false }}
            />
            <Button type="submit" disabled={!picked}>
              Show
            </Button>
          </Group>
          {!picked && (
            <Text size="xs" c="red" mt={6}>
              From 5 minutes to a year
            </Text>
          )}
        </form>
      </Popover.Dropdown>
    </Popover>
  );
}

// What a loop does after idle runs in a row: slows down, then stops until there's work. The card
// says so when it happens; its options menu turns it off, or changes after how many runs.

import { Button, Group, Menu, Modal, NumberInput, Stack, Switch, Text } from '@mantine/core';
import { IconZzz } from '@tabler/icons-react';
import { useState } from 'react';
import { IDLE_AFTER_MAX, IDLE_EARLY_RUNS, IDLE_SLOW_AFTER, IDLE_STOP_AFTER, checkLoopIdleSettings, earlyIdleRuns, formatCadence, idleSettingsOf, type LoopIdleSettings, type LoopView } from '@agent-manager-delux/shared';

/** On the card: that it's slowed down or stopped with nothing to do, or keeps coming back early. */
export function LoopIdleNote({ loop }: { loop: LoopView }) {
  if (loop.paused) return null;
  const slow = loop.idleSlow && !loop.idleSlow.over ? loop.idleSlow : null;
  const early = loop.idleSlow ? 0 : earlyIdleRuns(loop);
  const text = loop.idleStop
    ? `Stopped after ${loop.idleStop.runs} runs in a row with nothing to do. A queued task, a comment or an answer starts it again, and so does Run now.`
    : slow
      ? `Slowed to every ${formatCadence(slow.seconds)} after ${slow.runs} runs in a row with nothing to do. It goes back to every ${formatCadence(loop.cadenceSeconds!)} once it has work.`
      : early >= IDLE_EARLY_RUNS && idleSettingsOf(loop).on
        ? `Its last ${early} runs came early, each after one with nothing to do. It's told to keep one schedule.`
        : null;
  if (!text) return null;
  return (
    <Text size="xs" c={loop.idleStop || slow ? 'dimmed' : 'orange'} className="am-loop-resume-note">
      {text}
    </Text>
  );
}

/** The options menu's switch and, under it, the numbers. */
export function LoopIdleItems({ loop, busy, onSave, onNumbers }: { loop: LoopView; busy: boolean; onSave: (settings: LoopIdleSettings | null) => void; onNumbers: () => void }) {
  const { on, slowAfter, stopAfter } = idleSettingsOf(loop);
  const what = loop.lead ? 'Slow down when idle' : 'Slow down and stop when idle';
  const { off: _off, ...numbers } = loop.idleSettings ?? {};
  return (
    <>
      <Menu.Item
        leftSection={<IconZzz size={14} />}
        rightSection={<Switch size="xs" checked={on} readOnly tabIndex={-1} aria-hidden style={{ pointerEvents: 'none' }} />}
        aria-label={`${what}: ${on ? 'on' : 'off'}`}
        disabled={busy}
        closeMenuOnClick={false}
        onClick={() => onSave(on ? { ...numbers, off: true } : Object.keys(numbers).length ? numbers : null)}
      >
        {what}
      </Menu.Item>
      {on && (
        <Menu.Item leftSection={<span style={{ width: 14 }} />} onClick={onNumbers}>
          <Text size="xs" c="dimmed">
            {loop.lead ? `After ${slowAfter} idle runs. Change…` : `After ${slowAfter} and ${stopAfter} idle runs. Change…`}
          </Text>
        </Menu.Item>
      )}
    </>
  );
}

/** After how many idle runs it slows down, and stops. */
export function LoopIdleNumbers({ loop, opened, busy, onClose, onSave }: { loop: LoopView; opened: boolean; busy: boolean; onClose: () => void; onSave: (settings: LoopIdleSettings | null) => void }) {
  return (
    <Modal opened={opened} onClose={onClose} title={<Text fw={600}>When {loop.title?.trim() || loop.name} has nothing to do</Text>}>
      <Numbers loop={loop} busy={busy} onClose={onClose} onSave={onSave} />
    </Modal>
  );
}

function Numbers({ loop, busy, onClose, onSave }: { loop: LoopView; busy: boolean; onClose: () => void; onSave: (settings: LoopIdleSettings | null) => void }) {
  const now = idleSettingsOf(loop);
  const [slow, setSlow] = useState<number | string>(now.slowAfter);
  const [stop, setStop] = useState<number | string>(now.stopAfter);
  // A lead has no stop to set: the number it keeps only has to stay above the other.
  const stopAt = loop.lead ? Math.max(Number(stop), Math.min(IDLE_AFTER_MAX, Number(slow) + 1)) : Number(stop);
  const checked = slow === '' || stop === '' ? { ok: false as const, error: 'Give both numbers' } : checkLoopIdleSettings({ slowAfter: Number(slow), stopAfter: stopAt });
  const error = checked.ok ? null : slow !== '' && stop !== '' && stopAt <= Number(slow) ? 'It has to slow down before it stops: make this the larger one' : `A whole number from 1 to ${IDLE_AFTER_MAX}`;
  return (
    <Stack gap="md">
      <NumberInput
        label="Slow down after"
        description={`Idle runs in a row. Its wait then doubles at each one more, up to ${loop.lead ? '30 minutes' : '2 hours'}. Usually ${IDLE_SLOW_AFTER}.`}
        min={1}
        max={IDLE_AFTER_MAX}
        allowDecimal={false}
        value={slow}
        onChange={setSlow}
        error={loop.lead ? error : undefined}
      />
      {!loop.lead && (
        <NumberInput
          label="Stop after"
          description={`Idle runs in a row. New work starts it again. Usually ${IDLE_STOP_AFTER}.`}
          min={1}
          max={IDLE_AFTER_MAX}
          allowDecimal={false}
          value={stop}
          onChange={setStop}
          error={error}
        />
      )}
      <Text size="xs" c="dimmed">
        It isn't stopped while a job of its own is going or a task it could work is open, nor where messages are off on its PC: it only slows down then.
      </Text>
      <Group justify="flex-end" gap="xs">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button
          loading={busy}
          disabled={!checked.ok}
          onClick={() => {
            if (checked.ok) onSave(checked.value);
            onClose();
          }}
        >
          Save
        </Button>
      </Group>
    </Stack>
  );
}

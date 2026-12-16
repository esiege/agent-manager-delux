// What came of one review suggestion, the same on every review (Loops, Locks, Tasks, Tests tabs):
// the agent's answer, and whether the change is in. An answer that names tasks ("filed as T-12")
// is not done until those tasks are; only then is its effect measured, as the numbers before the
// review against those since it was done.

import { Badge, Paper, Table, Text, Tooltip } from '@mantine/core';
import { effectChange, effectValue, withoutMoney, type SuggestionEffect, type SuggestionProgress } from '@agent-manager-delux/shared';

const STATUS_LABEL: Record<string, string> = { new: 'New', doing: 'In progress', blocked: 'Blocked', done: 'Done', dropped: 'Dropped' };

/** When an asked suggestion's change was in: its progress when the server worked it out, else the answer (older servers). */
export function suggestionDoneAt(s: { progress?: SuggestionProgress | null }, repliedAt: string | null | undefined): string | null {
  return s.progress !== undefined ? (s.progress?.doneAt ?? null) : (repliedAt ?? null);
}

/** Whether a suggestion was filed as tasks that aren't done yet. */
export const filedNotDone = (s: { progress?: SuggestionProgress | null }) => Boolean(s.progress && !s.progress.doneAt && s.progress.tasks.length);

/** The answer to an asked suggestion, and whether that makes it done. */
export function AnswerLine({ reply, by, progress, waiting }: { reply: string | null | undefined; by: string; progress: SuggestionProgress | null | undefined; waiting: string }) {
  if (!reply) {
    return (
      <Text size="xs" mt={6} c="violet" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {waiting}
      </Text>
    );
  }
  const said = `${by}: ${withoutMoney(reply)}`;
  if (progress && !progress.doneAt && progress.tasks.length) {
    const tasks = progress.tasks.map((t) => `${t.key} (${STATUS_LABEL[t.status] ?? t.status})`).join(', ');
    return (
      <Text size="xs" mt={6} c={progress.dropped ? 'orange' : 'violet'} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {progress.dropped
          ? `Filed as ${tasks}, and dropped: not done. ${said}`
          : `Filed as ${tasks}: not done yet. It counts as done, and its effect is measured, once ${progress.tasks.length === 1 ? 'that task is' : 'those tasks are'} done. ${said}`}
      </Text>
    );
  }
  const as = progress?.tasks.length ? ` as ${progress.tasks.map((t) => `${t.key}${t.commit ? ` (${t.commit.slice(0, 7)})` : ''}`).join(', ')}` : '';
  return (
    <Text size="xs" mt={6} c="teal" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {`Done${as}. ${said}`}
    </Text>
  );
}

/** "Undoes 1.3": a suggestion that takes back one from an earlier review. */
export function UndoesBadge({ undoes }: { undoes?: string }) {
  if (!undoes) return null;
  return (
    <Tooltip label="Takes back a suggestion of an earlier review, numbered as this review was told them: review, then suggestion" multiline maw={260}>
      <Badge size="sm" variant="light" color="orange" tt="none">
        Undoes {undoes}
      </Badge>
    </Tooltip>
  );
}

/**
 * One suggestion's effect: the numbers before the review against those since it was done. `tooSoon`
 * says why there's nothing to show yet; `note` adds a line under the table.
 */
export function EffectTable({ effect, tooSoon, note }: { effect: SuggestionEffect; tooSoon: string; note?: string }) {
  if (!effect.enough) {
    return (
      <Text size="xs" c="dimmed" mt={6}>
        {tooSoon}
      </Text>
    );
  }
  const rows = effect.rows.filter((r) => r.before !== null && r.after !== null);
  return (
    <Paper withBorder radius="md" p="xs" mt={6}>
      <Text fw={600} size="xs" mb={2}>
        {effect.until ? 'Effect, from done to the next review' : 'Effect since it was done'}
      </Text>
      <Table withRowBorders={false} verticalSpacing={2} fz="xs" style={{ fontVariantNumeric: 'tabular-nums' }}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th />
            <Table.Th>Before ({effect.beforeText})</Table.Th>
            <Table.Th>After ({effect.afterText})</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r) => {
            const c = effectChange(r)!;
            return (
              <Table.Tr key={r.label}>
                <Table.Td>{r.label}</Table.Td>
                <Table.Td>{effectValue(r.unit, r.before)}</Table.Td>
                <Table.Td>{effectValue(r.unit, r.after)}</Table.Td>
                <Table.Td>
                  {c.moved ? (
                    <Text span size="xs" c={c.better === null ? 'dimmed' : c.better ? 'teal' : 'red'}>
                      {c.change > 0 ? '+' : '−'}
                      {Math.round(Math.abs(c.change) * 100)}%{c.better === null ? '' : ` · ${c.better ? 'better' : 'worse'}`}
                    </Text>
                  ) : (
                    <Text span size="xs" c="dimmed">
                      about the same
                    </Text>
                  )}
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
      <Text size="xs" c="dimmed" mt={4}>
        {note ? `${note} ` : ''}A short time moves a lot by chance, and other changes made then count here too: read it as a direction, not a result. The next review is told
        these numbers, and may suggest undoing a change that didn't help.
      </Text>
    </Paper>
  );
}

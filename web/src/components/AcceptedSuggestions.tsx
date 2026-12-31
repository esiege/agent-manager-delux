// Accepted suggestions, on the Efficiency subtab: each suggestion of a token review the person said
// yes to, with the project's tokens before it and since it was done.

import { effectChange, effectValue, type AcceptedSuggestion, type EffectRow } from '@agent-manager-delux/shared';
import { Badge, Button, Group, Paper, Stack, Text } from '@mantine/core';
import { useCallback, useState } from 'react';
import { api } from '../lib/api';
import { formatCount } from '../lib/reporting';
import { usePolling } from '../lib/usePolling';
import { EffectTable } from './SuggestionOutcome';
import { Panel } from './TokenUsageParts';

const POLL_MS = 5 * 60_000;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** The row that says most: per point when there are points on both sides, else per finished work, else per day. */
const headline = (rows: readonly EffectRow[]) =>
  ['Tokens per effort point', 'Tokens a finished piece of work', 'Tokens a day'].map((l) => rows.find((r) => r.label === l && r.before !== null && r.after !== null)).find(Boolean) ?? null;

/** What it's measured against, while there's nothing after it yet. */
function beforeText({ before: b }: AcceptedSuggestion): string {
  const days = `the ${b.days === 1 ? 'day' : `${Math.round(b.days)} days`} before`;
  return b.points ? `${formatCount(b.tokens / b.points)} tokens per point in ${days}` : `${formatCount(b.tokens / Math.max(1, b.days))} tokens a day in ${days}`;
}

function Change({ s }: { s: AcceptedSuggestion }) {
  const row = s.effect?.enough ? headline(s.effect.rows) : null;
  const c = row && effectChange(row);
  if (!row || !c) return <Text size="xs" c="dimmed">{`Before: ${beforeText(s)}`}</Text>;
  return (
    <Text size="xs">
      {row.label}: {effectValue(row.unit, row.before)} → {effectValue(row.unit, row.after)}{' '}
      <Text span size="xs" c={c.better === null ? 'dimmed' : c.better ? 'teal' : 'red'}>
        {c.moved ? `${c.change > 0 ? '+' : '−'}${Math.round(Math.abs(c.change) * 100)}%` : 'about the same'}
      </Text>
    </Text>
  );
}

function stateOf(s: AcceptedSuggestion): { text: string; color: string } {
  if (s.dropped) return { text: 'Dropped', color: 'orange' };
  if (!s.doneAt) return { text: 'Not done yet', color: 'violet' };
  if (s.final && s.effect) return { text: 'Measured', color: 'teal' };
  return { text: s.effect ? 'Measuring' : 'Done, not measured', color: s.effect ? 'blue' : 'gray' };
}

export function AcceptedSuggestions({ project }: { project: string | null }) {
  const load = useCallback((signal: AbortSignal) => api.acceptedSuggestions(project, signal), [project]);
  const { data, error } = usePolling(`tokens:accepted:${project?.toLowerCase() ?? ''}`, load, { intervalMs: POLL_MS });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Panel
      title="Accepted suggestions"
      description="Each suggestion from a token review that you said yes to. The project's tokens are saved when you accept it, and measured again for at least a week once the change is in. Other changes made then count too, so read it as a direction."
    >
      {!data ? (
        <Text size="sm" c="dimmed">
          {error ? "The suggestions didn't load. They're tried again in a few minutes." : 'Loading…'}
        </Text>
      ) : data.suggestions.length === 0 ? (
        <Text size="sm" c="dimmed">
          None yet. Use Review above, then Do it on a suggestion.
        </Text>
      ) : (
        <Stack gap="xs">
          {data.suggestions.map((s) => {
            const id = `${s.project}:${s.review}:${s.index}`;
            const state = stateOf(s);
            return (
              <Paper key={id} withBorder radius="md" p="xs">
                <Group justify="space-between" gap="sm" align="flex-start">
                  <Text size="sm" fw={500} style={{ flex: '1 1 240px', overflowWrap: 'anywhere' }}>
                    {s.text}
                  </Text>
                  <Badge size="sm" variant="light" color={state.color} tt="none">
                    {state.text}
                  </Badge>
                </Group>
                <Group gap="md" mt={2}>
                  <Text size="xs" c="dimmed">
                    {s.project} · accepted {day(s.acceptedAt)}
                    {s.doneAt ? ` · done ${day(s.doneAt)}` : ''}
                  </Text>
                  <Change s={s} />
                  {s.effect?.enough && (
                    <Button size="compact-xs" variant="subtle" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>
                      {open === id ? 'Hide the numbers' : 'All the numbers'}
                    </Button>
                  )}
                </Group>
                {open === id && s.effect && <EffectTable effect={s.effect} tooSoon="Its effect shows once a day has passed since it was done." />}
              </Paper>
            );
          })}
        </Stack>
      )}
    </Panel>
  );
}

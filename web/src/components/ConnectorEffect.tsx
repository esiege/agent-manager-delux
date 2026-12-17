// Is it worth it? A skill's (or server's) requests against the project's others: a badge for the
// table and a table of the numbers for its details, and the project before and after it was added
// (lib/connectorStats.ts).

import { Badge, Table, Text, Tooltip } from '@mantine/core';
import { deltaText, headline, metrics, MIN_REQUESTS, verdict, type Effect } from '../lib/connectorStats';

const TONE = { better: 'green', worse: 'red', same: 'gray', unknown: 'gray' } as const;

export function EffectBadge({ effect }: { effect: Effect }) {
  const h = headline(effect);
  if (h.tone === 'unknown') {
    return (
      <Text size="xs" c="dimmed">
        {h.text}
      </Text>
    );
  }
  return (
    <Tooltip
      label={`The ${effect.with.requests} finished requests that used it, against the ${effect.others.requests} other requests of the same projects and days: the two numbers that moved most. Open it for every number.`}
      multiline
      maw={300}
      openDelay={300}
    >
      <Badge size="sm" variant="light" color={TONE[h.tone]} tt="none">
        {h.text}
      </Badge>
    </Tooltip>
  );
}

const WHAT =
  'tokens, minutes, steps and tool calls per request, how many ended in a commit, how many your next prompt pushed back on, how many were cut off, how many tool calls and test runs failed';

export function EffectTable({ effect }: { effect: Effect }) {
  if (!effect.enough) {
    return (
      <Text size="xs" c="dimmed">
        Is it worth it? Once {MIN_REQUESTS} or more finished requests have used it (and as many haven't, in the same projects and days), this compares them:{' '}
        {WHAT}. So far: {effect.with.requests} with it, {effect.others.requests} without.
      </Text>
    );
  }
  return (
    <div>
      <NumbersTable effect={effect} labels={['With it', 'Others']} />
      <Text size="xs" c="dimmed" mt={4}>
        Requests that call it may be bigger or smaller jobs than the rest, so read it as a lead, not proof. Pushed back on: your next prompt in the session
        starts with a no, says it didn't work, or asks to undo it.
      </Text>
    </div>
  );
}

/** The project's requests since it was added against before (lib/connectorStats beforeAfter). */
export function BeforeAfterTable({ effect, since, guessed }: { effect: Effect; since: string; guessed: boolean }) {
  const when = new Date(`${since}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  if (!effect.enough) {
    return (
      <Text size="xs" c="dimmed">
        Before and after: once its projects have {MIN_REQUESTS} or more finished requests on each side of {when} (when it was {guessed ? 'first used' : 'added'}
        ), this compares them. So far: {effect.others.requests} before, {effect.with.requests} since. Request numbers started on Dec 16, so only skills added
        since then can have a before.
      </Text>
    );
  }
  return (
    <div>
      <NumbersTable effect={effect} labels={[`Since ${when}`, 'Before']} />
      <Text size="xs" c="dimmed" mt={4}>
        Every request in its projects, whether it called the skill or not, since it was {guessed ? 'first used' : 'added'} against before. Anything else that
        changed then (a new model, other skills) shows here too.
      </Text>
    </div>
  );
}

function NumbersTable({ effect, labels }: { effect: Effect; labels: [string, string] }) {
  return (
    <>
      <Table fz="xs" verticalSpacing={2} withRowBorders={false} aria-label={`${labels[0]} against ${labels[1]}`}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th />
            <Table.Th>
              {labels[0]} ({effect.with.requests})
            </Table.Th>
            <Table.Th>
              {labels[1]} ({effect.others.requests})
            </Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {metrics(effect).map((m) => {
            const v = verdict(m);
            return (
              <Table.Tr key={m.label}>
                <Table.Td>{m.label}</Table.Td>
                <Table.Td fw={600}>{m.withIt}</Table.Td>
                <Table.Td>{m.others}</Table.Td>
                <Table.Td c={v === 'better' ? 'green' : v === 'worse' ? 'red' : 'dimmed'} fw={600}>
                  {deltaText(m)}
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </>
  );
}

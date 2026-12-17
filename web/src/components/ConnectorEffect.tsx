// Is it worth it? A skill's (or server's) requests against the project's others: a badge for the
// table and a table of the numbers for its details (lib/connectorStats.ts).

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
      label={`The ${effect.with.requests} finished requests that used it, against the ${effect.others.requests} other requests of the same projects and days. Open the row for every number.`}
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

export function EffectTable({ effect }: { effect: Effect }) {
  if (!effect.enough) {
    return (
      <Text size="xs" c="dimmed">
        Is it worth it? Once {MIN_REQUESTS} or more finished requests have used it (and as many haven't, in the same projects and days), this compares them:
        tokens and minutes per request, how many ended in a commit, how many test runs failed. So far: {effect.with.requests} with it, {effect.others.requests}{' '}
        without.
      </Text>
    );
  }
  return (
    <div>
      <Table fz="xs" verticalSpacing={2} withRowBorders={false} aria-label="Requests with it and without">
        <Table.Thead>
          <Table.Tr>
            <Table.Th />
            <Table.Th>With it ({effect.with.requests})</Table.Th>
            <Table.Th>Others ({effect.others.requests})</Table.Th>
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
      <Text size="xs" c="dimmed" mt={4}>
        Requests that call it may be bigger or smaller jobs than the rest, so read it as a lead, not proof.
      </Text>
    </div>
  );
}

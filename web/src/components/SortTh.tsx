// Sortable headers for the plain Mantine tables: click a column's name to sort by it, again for the
// other way, a third time for the table's own order. Looks like DataTable's headers.
//
//   const { rows, sort } = useTableSort(loops, { name: (l) => l.name, runs: (l) => l.runs });
//   <SortTh sort={sort} col="runs" ta="right">Runs</SortTh>

import { Group, Table, UnstyledButton, type TableThProps } from '@mantine/core';
import { IconArrowDown, IconArrowUp, IconArrowsSort } from '@tabler/icons-react';
import { useMemo, useState, type ReactNode } from 'react';
import { firstDir, nextSort, sortRows, type SortDir, type SortState, type SortValue } from '../lib/tableSort';

export interface TableSort<K extends string> {
  key: K | null;
  dir: SortDir;
  // A method, so a header shared by tables with different columns can take any of them as TableSort<string>.
  toggle(key: K): void;
}

/** The rows sorted by the column picked, and the state the headers show and change. */
export function useTableSort<T, K extends string>(
  rows: readonly T[],
  by: Record<K, (row: T) => SortValue>,
  initial: SortState<K> = { key: null, dir: 'desc' },
): { rows: T[]; sort: TableSort<K> } {
  const [state, setState] = useState<SortState<K>>(initial);
  // The getters are usually written inline, so only the rows and the state decide when to sort again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sorted = useMemo(() => sortRows(rows, by, state), [rows, state.key, state.dir]);
  return {
    rows: sorted,
    sort: {
      key: state.key,
      dir: state.dir,
      // A column's first click goes the way its values call for (numbers biggest first, names A to Z).
      toggle: (key) => setState((s) => nextSort(s, key, firstDir(rows, by[key]))),
    },
  };
}

/** useTableSort for a table drawn where a hook can't be called (after an early return): renders children with the sorted rows. */
export function SortedRows<T, K extends string>({
  rows,
  by,
  children,
}: {
  rows: readonly T[];
  by: Record<K, (row: T) => SortValue>;
  children: (rows: T[], sort: TableSort<K>) => ReactNode;
}) {
  const sorted = useTableSort(rows, by);
  return <>{children(sorted.rows, sorted.sort)}</>;
}

type SortThProps<K extends string> = Omit<TableThProps, 'children'> & {
  sort: TableSort<K>;
  col: NoInfer<K>;
  children: ReactNode;
};

export function SortTh<K extends string>({ sort, col, children, ta, ...rest }: SortThProps<K>) {
  const on = sort.key === col;
  const Icon = !on ? IconArrowsSort : sort.dir === 'asc' ? IconArrowUp : IconArrowDown;
  return (
    <Table.Th ta={ta} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} {...rest}>
      <UnstyledButton onClick={() => sort.toggle(col)} title="Sort by this column" style={{ fontSize: 'inherit', fontWeight: 'inherit', whiteSpace: 'nowrap' }}>
        <Group gap={4} wrap="nowrap" justify={ta === 'right' ? 'flex-end' : undefined}>
          <span>{children}</span>
          <Icon size={14} style={{ opacity: on ? 1 : 0.35, flex: 'none' }} aria-hidden />
        </Group>
      </UnstyledButton>
    </Table.Th>
  );
}

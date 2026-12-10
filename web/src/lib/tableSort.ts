// Sorting for the plain tables (the TanStack ones sort through DataTable): what a column sorts by,
// and which way a first click sorts it. Empty values go last whichever way.

export type SortValue = number | string | boolean | null | undefined;
export type SortDir = 'asc' | 'desc';
export interface SortState<K extends string> {
  key: K | null;
  dir: SortDir;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const empty = (v: SortValue) => v === null || v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v));

/** Ascending order of two values: numbers by size, text as people read it ("loop 2" before "loop 10"). */
export function compareValues(a: SortValue, b: SortValue): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return collator.compare(String(a), String(b));
}

/**
 * The rows in the order asked for, the same order for ties as they came in, and empty values last
 * either way. With no column picked, the rows as they came.
 */
export function sortRows<T, K extends string>(rows: readonly T[], by: Record<K, (row: T) => SortValue>, state: SortState<K>): T[] {
  const get = state.key ? by[state.key] : undefined;
  if (!get) return [...rows];
  const sign = state.dir === 'asc' ? 1 : -1;
  return rows
    .map((row, i) => ({ row, i, v: get(row) }))
    .sort((a, b) => {
      const ea = empty(a.v);
      const eb = empty(b.v);
      if (ea || eb) return ea === eb ? a.i - b.i : ea ? 1 : -1;
      return sign * compareValues(a.v, b.v) || a.i - b.i;
    })
    .map((x) => x.row);
}

/** Numbers, times and yes/no go biggest (latest) first on a first click; names go A to Z. */
export function firstDir<T>(rows: readonly T[], get: (row: T) => SortValue): SortDir {
  for (const row of rows) {
    const v = get(row);
    if (!empty(v)) return typeof v === 'string' ? 'asc' : 'desc';
  }
  return 'desc';
}

/** What a click on a column's header does: sort by it, then the other way, then back to the table's own order. */
export function nextSort<K extends string>(state: SortState<K>, key: K, first: SortDir): SortState<K> {
  if (state.key !== key) return { key, dir: first };
  if (state.dir === first) return { key, dir: first === 'asc' ? 'desc' : 'asc' };
  return { key: null, dir: first };
}

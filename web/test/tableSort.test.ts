import { describe, expect, it } from 'vitest';
import { firstDir, nextSort, sortRows } from '../src/lib/tableSort';

type Row = { name: string; runs: number | null };
const rows: Row[] = [
  { name: 'Loop 10', runs: 3 },
  { name: 'loop 2', runs: null },
  { name: 'Boss', runs: 12 },
  { name: 'Art', runs: 3 },
];
const by = { name: (r: Row) => r.name, runs: (r: Row) => r.runs };
const names = (list: Row[]) => list.map((r) => r.name);

describe('sortRows', () => {
  it('keeps the rows as they came with no column picked', () => {
    expect(names(sortRows(rows, by, { key: null, dir: 'desc' }))).toEqual(['Loop 10', 'loop 2', 'Boss', 'Art']);
  });

  it('sorts numbers, keeping ties in their order and empty values last either way', () => {
    expect(names(sortRows(rows, by, { key: 'runs', dir: 'desc' }))).toEqual(['Boss', 'Loop 10', 'Art', 'loop 2']);
    expect(names(sortRows(rows, by, { key: 'runs', dir: 'asc' }))).toEqual(['Loop 10', 'Art', 'Boss', 'loop 2']);
  });

  it('sorts names as people read them: any case, and 2 before 10', () => {
    expect(names(sortRows(rows, by, { key: 'name', dir: 'asc' }))).toEqual(['Art', 'Boss', 'loop 2', 'Loop 10']);
  });
});

describe('a header click', () => {
  it('sorts numbers biggest first and names A to Z on the first click', () => {
    expect(firstDir(rows, by.runs)).toBe('desc');
    expect(firstDir(rows, by.name)).toBe('asc');
  });

  it('goes first way, the other way, then back to the table own order', () => {
    const one = nextSort({ key: null, dir: 'desc' }, 'runs', 'desc');
    expect(one).toEqual({ key: 'runs', dir: 'desc' });
    const two = nextSort(one, 'runs', 'desc');
    expect(two).toEqual({ key: 'runs', dir: 'asc' });
    expect(nextSort(two, 'runs', 'desc').key).toBeNull();
    // Another column starts over.
    expect(nextSort(two, 'name', 'asc')).toEqual({ key: 'name', dir: 'asc' });
  });
});

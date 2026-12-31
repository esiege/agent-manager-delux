import { describe, expect, it } from 'vitest';
import { LiveCopy, type CosmosDoc } from '../src/store/liveCopy';

interface Doc extends CosmosDoc {
  n: number;
}

/** A container: `put` writes at `ts` seconds. `slow` holds the next reads until released. */
function container(withIds = true) {
  const docs = new Map<string, Doc>();
  const calls: string[] = [];
  let gate: Promise<void> = Promise.resolve();
  const read = async (what: string, docs_: () => Doc[]) => {
    calls.push(what);
    const seen = docs_().map((d) => ({ ...d }));
    await gate;
    return seen;
  };
  return {
    docs,
    calls,
    put: (id: string, n: number, ts: number) => docs.set(id, { id, n, _ts: ts, _etag: `${id}${n}` }),
    hold() {
      let release!: () => void;
      gate = new Promise((r) => (release = r));
      return () => {
        gate = Promise.resolve();
        release();
      };
    },
    make() {
      return new LiveCopy<Doc, number>(
        {
          all: () => read('all', () => [...docs.values()]),
          since: (ts) => read('since', () => [...docs.values()].filter((d) => d._ts >= ts)),
          ...(withIds ? { ids: async () => (await read('ids', () => [...docs.values()])).map((d) => d.id) } : {}),
        },
        (d) => d.n,
      );
    },
  };
}
const values = (list: Doc[]) => Object.fromEntries(list.map((d) => [d.id, d.n]));

describe('the live copy of a container', () => {
  it('loads once, then asks only for what changed', async () => {
    const c = container();
    c.put('a', 1, 100);
    c.put('b', 1, 200);
    const copy = c.make();
    expect(copy.loaded).toBe(false);
    expect(values(await copy.list())).toEqual({ a: 1, b: 1 });
    c.put('a', 2, 201);
    c.put('new', 5, 201);
    expect(values(await copy.list())).toEqual({ a: 2, b: 1, new: 5 });
    expect(c.calls).toEqual(['all', 'since', 'ids']);
  });

  it('sees a second write in the same second, and one that surfaces late', async () => {
    const c = container();
    c.put('a', 1, 200);
    const copy = c.make();
    await copy.list();
    c.put('a', 2, 200);
    c.put('late', 1, 195);
    expect(values(await copy.list())).toEqual({ a: 2, late: 1 });
  });

  it('drops deleted ones, and starts over when one is there that no change brought', async () => {
    const c = container();
    c.put('a', 1, 200);
    c.put('b', 1, 200);
    const copy = c.make();
    await copy.list();
    c.docs.delete('a');
    expect(values(await copy.list())).toEqual({ b: 1 });
    c.put('old', 9, 50);
    expect(values(await copy.list())).toEqual({ b: 1, old: 9 });
    expect(c.calls.filter((x) => x === 'all')).toHaveLength(2);
  });

  it("gives each caller its own documents, so changing one changes no one else's", async () => {
    const c = container();
    c.put('a', 1, 100);
    const copy = c.make();
    (await copy.list())[0]!.n = 99;
    expect(values(await copy.list())).toEqual({ a: 1 });
  });

  it('a read made while another is under way still sees what was written before it', async () => {
    const c = container();
    c.put('a', 1, 100);
    const copy = c.make();
    await copy.list();
    const release = c.hold();
    const first = copy.list();
    c.put('a', 2, 101);
    const second = copy.list();
    const third = copy.list();
    release();
    expect(values(await first)).toEqual({ a: 1 });
    expect(values(await second)).toEqual({ a: 2 });
    expect(values(await third)).toEqual({ a: 2 });
    // The two that waited shared one update.
    expect(c.calls.filter((x) => x === 'since')).toHaveLength(2);
  });

  it('a failed read fails only its callers; the next one works', async () => {
    const c = container();
    c.put('a', 1, 100);
    let fail = true;
    const copy = new LiveCopy<Doc>({ all: async () => { if (fail) throw new Error('down'); return [...c.docs.values()]; }, since: async () => [] }, () => null);
    await expect(copy.list()).rejects.toThrow('down');
    fail = false;
    expect(values(await copy.list())).toEqual({ a: 1 });
  });

  it('picks without a deletion check where nothing is deleted', async () => {
    const c = container(false);
    c.put('a', 1, 100);
    c.put('b', 2, 100);
    const copy = c.make();
    expect(values(await copy.list((n) => n > 1))).toEqual({ b: 2 });
    await copy.list();
    expect(c.calls).toEqual(['all', 'since']);
  });
});

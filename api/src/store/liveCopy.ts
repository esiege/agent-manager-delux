// A copy of a Cosmos container (or part of it) kept in this instance's memory, brought up to date
// from the database before every read. The first read loads it whole; each one after asks only for
// documents changed since, which costs about 3 request units where the whole of loops costs about
// 190 and a month of agents over 1,000. What a read answers is as fresh as a query would be.

/** A document as Cosmos answers it: `_ts` is when it was last written, in seconds. */
export interface CosmosDoc {
  id: string;
  _ts: number;
  _etag: string;
}

/** Each update asks again for this much before the newest document it has: writes can surface out of order. */
export const OVERLAP_SECONDS = 10;

export interface LiveSource<T extends CosmosDoc> {
  /** Every document the copy is of. */
  all(): Promise<T[]>;
  /** Those written at `ts` (seconds) or later. */
  since(ts: number): Promise<T[]>;
  /** The ids there are now. Left out where documents are never deleted. */
  ids?(): Promise<string[]>;
}

interface Kept<M> {
  ts: number;
  /** As JSON: each read parses its own copy, so a caller can change what it gets. */
  json: string;
  meta: M;
}

export class LiveCopy<T extends CosmosDoc, M = null> {
  private docs = new Map<string, Kept<M>>();
  private newest = 0;
  private isLoaded = false;
  private running: Promise<void> | null = null;
  private next: Promise<void> | null = null;

  constructor(
    private readonly source: LiveSource<T>,
    /** What `list` can pick by without parsing a document. */
    private readonly metaOf: (doc: T) => M,
  ) {}

  /** It has been loaded once: a read now costs only the changes. */
  get loaded(): boolean {
    return this.isLoaded;
  }

  /** The documents `pick` wants, as the database has them now. */
  async list(pick: (meta: M) => boolean = () => true): Promise<T[]> {
    await this.refresh();
    const out: T[] = [];
    for (const d of this.docs.values()) if (pick(d.meta)) out.push(JSON.parse(d.json) as T);
    return out;
  }

  /**
   * One update at a time. A call made during one waits for the one after it, which all such calls
   * share: an update already under way may have missed a write made just before the call.
   */
  private refresh(): Promise<void> {
    if (!this.running) return this.start();
    this.next ??= this.running.catch(() => {}).then(() => {
      this.next = null;
      return this.start();
    });
    return this.next;
  }

  private start(): Promise<void> {
    const run = this.update().finally(() => {
      if (this.running === run) this.running = null;
    });
    this.running = run;
    return run;
  }

  private async update(): Promise<void> {
    if (!this.isLoaded) return this.load();
    const [changed, ids] = await Promise.all([this.source.since(this.newest - OVERLAP_SECONDS), this.source.ids?.()]);
    for (const d of changed) this.keep(d);
    if (!ids) return;
    // One there now that no change brought: something was missed, so start over.
    if (ids.some((id) => !this.docs.has(id))) return this.load();
    const there = new Set(ids);
    for (const id of [...this.docs.keys()]) if (!there.has(id)) this.docs.delete(id);
  }

  private async load(): Promise<void> {
    const all = await this.source.all();
    this.docs = new Map();
    this.newest = 0;
    for (const d of all) this.keep(d);
    this.isLoaded = true;
  }

  private keep(doc: T): void {
    const had = this.docs.get(doc.id);
    if (had && had.ts > doc._ts) return;
    this.docs.set(doc.id, { ts: doc._ts, json: JSON.stringify(doc), meta: this.metaOf(doc) });
    if (doc._ts > this.newest) this.newest = doc._ts;
  }
}

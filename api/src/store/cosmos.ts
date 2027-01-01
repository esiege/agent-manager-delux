// Cosmos DB (NoSQL API, serverless) store used in Azure.
// Containers: agents (/id), keys (/id), alerts (/id), events (/agentId, 30-day TTL),
// messages (/machine, 1-day TTL), perfSessions (/id, 1-year TTL), perfSamples (/sessionId, 30-day TTL),
// blockers (/id, 90-day TTL from the last change; feedback requests, named for the blockers they replaced),
// releases (/id, kept until deleted), loops (/id, kept until deleted), tasks (/id, kept until deleted),
// lockJobs (/loopId, LOCK_HISTORY_DAYS TTL).
// infra/main.bicep creates the same containers; ensure() creates them too when they're missing.

import { createHash } from 'node:crypto';
import { CosmosClient, type Container, type FeedOptions, type SqlParameter } from '@azure/cosmos';
import {
  FEEDBACK_DONE_STATUSES,
  feedbackFromStored,
  LOCK_HISTORY_DAYS,
  type Agent,
  type AgentEvent,
  type AgentKind,
  type AgentMessage,
  type AlertSubscription,
  type Asset,
  type CalendarEvent,
  type Retro,
  type RetroThemes,
  type AgentctlUpdateRequest,
  type ClaudeCodeUpdateRequest,
  type ClaudeReleaseInfo,
  type CrashRecord,
  type BottleneckReport,
  type TestCase,
  type ConnectorInventory,
  type Artifact,
  type ConnectorNote,
  type ConnectorInstall,
  type ConnectorUseDay,
  CONNECTOR_USE_RETENTION_DAYS,
  type TestRun,
  type JevRun,
  type JevSettings,
  TEST_RUN_RETENTION_DAYS,
  JEV_RUN_RETENTION_DAYS,
  type MachineHardware,
  type MachineRecord,
  type ProjectSettingsRecord,
  type ReleaseSettingsRecord,
  type SteamRecord,
  type EpicRecord,
  type SubscriptionsRecord,
  type SubscriptionHistory,
  type SignInRequest,
  type PingRequest,
  type SubscriptionUsage,
  type LoopDraft,
  type TaskStart,
  type Feedback,
  type LockJob,
  type LockLabel,
  type Loop,
  type PerfSample,
  type PerfSession,
  type Release,
  type Task,
  type TaskCommitsDoc,
  type TaskProject,
  type TaskSummary,
} from '@agent-manager-delux/shared';
import {
  FEEDBACK_RETENTION_SECONDS,
  isReportingEvent,
  MESSAGE_RETENTION_SECONDS,
  PERF_SAMPLE_RETENTION_SECONDS,
  CRASH_RETENTION_SECONDS,
  PERF_SESSION_RETENTION_SECONDS,
  REPORTING_RETENTION_DAYS,
  RETENTION_DAYS,
  type AssetStorageRecord,
  PROJECT_ANYWHERE,
  projectFieldOf,
  type ProjectContainer,
  type ProjectDoc,
  type ProjectMention,
  type FinishedWork,
  type YouTubeRecord,
  type MessageFilter,
  type Store,
  type StoredKey,
  type RunEngines,
  type TaskSteps,
  type TaskText,
  type ReportingEvent,
  type ResultEvent,
  type WorkEvent,
  type UsageEvent,
} from './types';

import { LiveCopy, type CosmosDoc } from './liveCopy';

const TTL_SECONDS = RETENTION_DAYS * 86_400;

/**
 * Query options with 1,000 items per round trip. Without them the SDK fetches a query that spans
 * partitions (every list here) 10 items at a time, one call after another: the Tasks list took about
 * 5 s, the Feedback list 2.6 s. A page still stops at 4 MB. Not -1: the SDK's paging loop never runs
 * with it. A new object each time, as the SDK writes to the options it's given.
 */
const paged = (partitionKey?: string): FeedOptions => ({ maxItemCount: 1000, ...(partitionKey ? { partitionKey } : {}) });
/** Per-item TTL on reporting events, which overrides the events container's default. */
const REPORTING_TTL_SECONDS = REPORTING_RETENTION_DAYS * 86_400;

/** An event as stored: reporting events carry their own, longer TTL. */
export function eventDoc(e: AgentEvent): AgentEvent & { ttl?: number } {
  return isReportingEvent(e) ? { ...e, ttl: REPORTING_TTL_SECONDS } : e;
}

const CONTAINERS = {
  agents: { partitionKey: '/id' },
  keys: { partitionKey: '/id' },
  alerts: { partitionKey: '/id' },
  events: { partitionKey: '/agentId', defaultTtl: TTL_SECONDS },
  messages: { partitionKey: '/machine', defaultTtl: MESSAGE_RETENTION_SECONDS },
  perfSessions: { partitionKey: '/id', defaultTtl: PERF_SESSION_RETENTION_SECONDS },
  perfSamples: { partitionKey: '/sessionId', defaultTtl: PERF_SAMPLE_RETENTION_SECONDS },
  // Feedback requests. The container keeps the name of the blockers they replaced.
  blockers: { partitionKey: '/id', defaultTtl: FEEDBACK_RETENTION_SECONDS },
  // Each PC's agentctl, from its heartbeats; a PC not heard from in 90 days drops out.
  machines: { partitionKey: '/id', defaultTtl: 90 * 86_400 },
  // Single documents of settings, such as the owner's update request.
  settings: { partitionKey: '/id' },
  // Releases agents announce. Small, and the history is the point: kept until the owner deletes one.
  releases: { partitionKey: '/id' },
  // Loops agents run, with their instructions, latest runs and totals: kept until the owner deletes one.
  loops: { partitionKey: '/id' },
  crashes: { partitionKey: '/id', defaultTtl: CRASH_RETENTION_SECONDS },
  // Loops' jobs, kept past the latest few each loop holds, for the Locks tab.
  lockJobs: { partitionKey: '/loopId', defaultTtl: LOCK_HISTORY_DAYS * 86_400 },
  // Each project's backlog: kept until the owner deletes a task.
  tasks: { partitionKey: '/id' },
  // Each project's comments and reviews on the Tasks tab.
  taskProjects: { partitionKey: '/id' },
  // Each task's commits, under the task's id: kept apart so saving a task never drops them.
  taskCommits: { partitionKey: '/id' },
  // Events: shutdowns, reservations and announcements, gone half a year after their last change.
  calendar: { partitionKey: '/id', defaultTtl: 180 * 86_400 },
  // Each loop's daily retro.
  retros: { partitionKey: '/id', defaultTtl: 365 * 86_400 },
  // The lead's themes over them.
  retroThemes: { partitionKey: '/id', defaultTtl: 365 * 86_400 },
  // The Assets tab: kept until the owner deletes one, like the files themselves.
  assets: { partitionKey: '/id' },
  // The Artifacts tab: Claude artifacts agents published, kept for good.
  artifacts: { partitionKey: '/id' },
  // The Tests tab: agents' test runs, gone two months after they ran.
  testRuns: { partitionKey: '/id', defaultTtl: TEST_RUN_RETENTION_DAYS * 86_400 },
  // Reporting's Jev tab: each batch of decisions, by Jev or by Claude, for a year.
  jevRuns: { partitionKey: '/id', defaultTtl: JEV_RUN_RETENTION_DAYS * 86_400 },
  // Each run's output, kept as long as the run.
  testLogs: { partitionKey: '/id', defaultTtl: TEST_RUN_RETENTION_DAYS * 86_400 },
  // The Tests tab's catalog: each test with its source and description, until a scan finds it gone.
  testCases: { partitionKey: '/id' },
  // The Connectors tab: each PC's skills, plugins and MCP servers; their uses by day; the owner's notes.
  connectorInventories: { partitionKey: '/id' },
  connectorUse: { partitionKey: '/id', defaultTtl: CONNECTOR_USE_RETENTION_DAYS * 86_400 },
  connectorNotes: { partitionKey: '/id' },
  // Installs asked for on the Connectors tab, by the chat or by agents; history after two weeks, gone after a year.
  connectorInstalls: { partitionKey: '/id', defaultTtl: 365 * 86_400 },
  // The Bottlenecks tab's reports: the latest few are kept (BOTTLENECK_REPORTS_KEPT).
  bottlenecks: { partitionKey: '/id' },
} as const;

/** How often updateTaskProject tries again when other saves keep getting in first. */
const UPDATE_ATTEMPTS = 10;

/** How many parts listWorkEvents reads its period in at once. */
const WORK_READ_PARTS = 4;

/** What task lists read: everything but the body and history, which only one task's page needs. */
const TASK_SUMMARY_FIELDS: readonly (keyof TaskSummary)[] = [
  'id', 'project', 'key', 'title', 'bodyChars', 'status', 'type', 'group', 'source', 'note',
  'agentId', 'agentName', 'createdAt', 'updatedAt', 'startedAt', 'doneAt', 'workedAt', 'ownSession', 'keyName', 'commentCount', 'openComments', 'importedDone',
  'loop', 'commit', 'commitUrl', 'priority', 'points', 'pointsGuessed', 'level', 'jevLevel', 'reopens', 'ranAt', 'engines', 'mediaCount', 'related', 'dependsOn', 'rating',
];

type Name = keyof typeof CONTAINERS;

/** Drops Cosmos system fields (_rid, _etag, _ts...) from an item. */
function clean<T>(item: T & Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) if (!k.startsWith('_')) out[k] = v;
  return out as T;
}

// Cosmos document ids can't contain / \ # ?, but agent ids do ("pc/claude/<session>").
// Agents are stored under a hash of their id, with the real id kept in agentId.
export function agentDocId(agentId: string): string {
  return createHash('sha256').update(agentId).digest('hex');
}

type AgentDoc = Omit<Agent, 'id'> & { id: string; agentId: string };

/** The agents kept in memory: seen within this many days, or not stopped. Nothing but Reporting looks further back. */
const AGENT_COPY_DAYS = 31;
/** A list this recent is a cheap query, not worth loading the whole copy for. */
const AGENT_QUERY_DAYS = 2;
/** Documents kept in memory for reads by id. */
const KEPT_READS = 200;

export function toAgentDoc(agent: Agent): AgentDoc {
  return { ...agent, id: agentDocId(agent.id), agentId: agent.id };
}

export function fromAgentDoc(doc: AgentDoc): Agent {
  const { agentId, ...rest } = doc;
  return { ...rest, id: agentId };
}

export class CosmosStore implements Store {
  private readonly client: CosmosClient;
  private ready: Promise<Record<Name, Container>> | undefined;

  constructor(
    endpoint: string,
    key: string,
    private readonly databaseId: string,
  ) {
    this.client = new CosmosClient({ endpoint, key });
  }

  private containers(): Promise<Record<Name, Container>> {
    this.ready ??= (async () => {
      const { database } = await this.client.databases.createIfNotExists({ id: this.databaseId });
      const entries = await Promise.all(
        (Object.keys(CONTAINERS) as Name[]).map(async (name) => {
          const def = CONTAINERS[name];
          try {
            const { container } = await database.containers.createIfNotExists({
              id: name,
              partitionKey: { paths: [def.partitionKey] },
              ...('defaultTtl' in def ? { defaultTtl: def.defaultTtl } : {}),
            });
            return [name, container] as const;
          } catch (e) {
            // Another instance created it between our read and our create: it's there now.
            if ((e as { code?: number }).code !== 409) throw e;
            return [name, database.container(name)] as const;
          }
        }),
      );
      return Object.fromEntries(entries) as Record<Name, Container>;
    })().catch((e) => {
      this.ready = undefined; // retry on the next call
      throw e;
    });
    return this.ready;
  }

  private async c(name: Name) {
    return (await this.containers())[name];
  }

  private async query<T>(name: Name, sql: string, parameters: SqlParameter[], partitionKey?: string): Promise<T[]> {
    const container = await this.c(name);
    const { resources } = await container.items
      .query<T & Record<string, unknown>>({ query: sql, parameters }, paged(partitionKey))
      .fetchAll();
    return resources.map(clean<T>);
  }

  /** What readKept read last, by container and id, with the version it was. */
  private readonly kept = new Map<string, { etag: string; json: string }>();

  /**
   * Reads a big document that's read far more often than it changes. Cosmos sends it again only
   * when it changed since this instance read it: 1 request unit when it didn't, not up to 150.
   */
  private async readKept<T>(name: Name, id: string): Promise<{ doc: T; etag: string } | null> {
    const key = `${name}/${id}`;
    const had = this.kept.get(key);
    const item = (await this.c(name)).item(id, id);
    const res = await item.read<T & Record<string, unknown>>(had ? { accessCondition: { type: 'IfNoneMatch', condition: had.etag } } : undefined);
    this.kept.delete(key);
    if (had && res.statusCode === 304) {
      this.kept.set(key, had);
      return { doc: JSON.parse(had.json) as T, etag: had.etag };
    }
    if (!res.resource) return null;
    const doc = clean<T>(res.resource);
    const etag = res.etag;
    if (etag) this.kept.set(key, { etag, json: JSON.stringify(doc) });
    // The one read longest ago goes.
    if (this.kept.size > KEPT_READS) this.kept.delete(this.kept.keys().next().value!);
    return { doc, etag };
  }

  private async read<T>(name: Name, id: string, partitionKey: string): Promise<T | null> {
    const container = await this.c(name);
    const { resource } = await container.item(id, partitionKey).read<T & Record<string, unknown>>();
    return resource ? clean<T>(resource) : null;
  }

  async getProjectNames() {
    return (await this.read<{ id: string; record: ProjectNamesRecord }>('settings', PROJECT_NAMES_ID, PROJECT_NAMES_ID))?.record ?? null;
  }
  async putProjectNames(record: ProjectNamesRecord) {
    await (await this.c('settings')).items.upsert({ id: PROJECT_NAMES_ID, record });
  }
  async findProjectDocs(container: ProjectContainer, project: string, fields?: readonly string[]) {
    const select = fields ? fields.map((f) => `c["${f}"]`).join(', ') : '*';
    if (PROJECT_ANYWHERE.includes(container)) return (await this.raw<ProjectDoc>(container, `SELECT ${select} FROM c`)).filter((d) => d.id !== PROJECT_NAMES_ID);
    return this.raw<ProjectDoc>(container, `SELECT ${select} FROM c WHERE StringEquals(c.${projectFieldOf(container)}, @project, true)`, [{ name: '@project', value: project }]);
  }
  /** Only for containers partitioned by id. */
  async getProjectDoc(container: ProjectContainer, id: string) {
    return (await (await this.c(container)).item(id, id).read<ProjectDoc>()).resource ?? null;
  }
  async listProjectMentions(container: ProjectContainer) {
    const field = projectFieldOf(container);
    const rows = await this.raw<{ name: string; machine?: unknown; lastSeen?: string; updatedAt?: string; lastAt?: string; at?: string }>(
      container,
      `SELECT c.${field} AS name, c.machine, c.lastSeen, c.updatedAt, c.lastAt, c["at"] FROM c WHERE IS_STRING(c.${field})`,
    );
    return rows.map((r): ProjectMention => ({ name: r.name, machine: typeof r.machine === 'string' ? r.machine : null, at: r.lastSeen ?? r.updatedAt ?? r.lastAt ?? r.at ?? null }));
  }
  private async projectItem(container: ProjectContainer, doc: ProjectDoc) {
    const field = CONTAINERS[container].partitionKey.slice(1);
    return (await this.c(container)).item(doc.id, doc[field] as string);
  }
  async saveProjectDoc(container: ProjectContainer, doc: ProjectDoc) {
    try {
      await (await this.projectItem(container, doc)).replace(clean(doc), { accessCondition: { type: 'IfMatch', condition: doc._etag as string } });
      return true;
    } catch (e) {
      if ([404, 412].includes((e as { code?: number }).code ?? 0)) return false;
      throw e;
    }
  }
  async addProjectDoc(container: ProjectContainer, doc: ProjectDoc) {
    try {
      await (await this.c(container)).items.create(clean(doc));
      return true;
    } catch (e) {
      if (Number((e as { code?: number | string }).code) === 409) return false;
      throw e;
    }
  }
  async deleteProjectDoc(container: ProjectContainer, doc: ProjectDoc) {
    try {
      await (await this.projectItem(container, doc)).delete({ accessCondition: { type: 'IfMatch', condition: doc._etag as string } });
      return true;
    } catch (e) {
      const code = (e as { code?: number }).code;
      if (code === 404) return true;
      if (code === 412) return false;
      throw e;
    }
  }
  async deleteTaskCommits(id: string) {
    await (await this.c('taskCommits')).item(id, id).delete().catch((e: { code?: number }) => {
      if (e.code !== 404) throw e;
    });
  }

  getKey(id: string) {
    return this.read<StoredKey>('keys', id, id);
  }
  listKeys() {
    return this.query<StoredKey>('keys', 'SELECT * FROM c', []);
  }
  async putKey(key: StoredKey) {
    await (await this.c('keys')).items.upsert(key);
  }

  async getAgent(id: string) {
    const docId = agentDocId(id);
    const doc = await this.read<AgentDoc>('agents', docId, docId);
    return doc ? fromAgentDoc(doc) : null;
  }
  async putAgent(agent: Agent) {
    await (await this.c('agents')).items.upsert(toAgentDoc(agent));
  }
  /** A query's documents with their system fields, for the copies kept in memory. */
  private async raw<T>(name: Name, sql: string, parameters: SqlParameter[] = []): Promise<T[]> {
    return (await (await this.c(name)).items.query<T>({ query: sql, parameters }, paged()).fetchAll()).resources;
  }

  private readonly loopCopy = new LiveCopy<Loop & CosmosDoc>(
    {
      all: () => this.raw('loops', 'SELECT * FROM c'),
      since: (ts) => this.raw('loops', 'SELECT * FROM c WHERE c._ts >= @ts', [{ name: '@ts', value: ts }]),
      ids: async () => (await this.raw<{ id: string }>('loops', 'SELECT c.id FROM c')).map((d) => d.id),
    },
    () => null,
  );

  /** Agents are never deleted, so there are no ids to check. */
  private readonly agentCopy = new LiveCopy<AgentDoc & CosmosDoc, Pick<Agent, 'lastSeen' | 'machine' | 'kind'>>(
    {
      all: () => this.raw('agents', "SELECT * FROM c WHERE c.lastSeen >= @since OR c.state != 'stopped'", [{ name: '@since', value: new Date(Date.now() - AGENT_COPY_DAYS * 86_400_000).toISOString() }]),
      since: (ts) => this.raw('agents', 'SELECT * FROM c WHERE c._ts >= @ts', [{ name: '@ts', value: ts }]),
    },
    (a) => ({ lastSeen: a.lastSeen, machine: a.machine, kind: a.kind }),
  );

  private async queryAgents(sql: string, parameters: SqlParameter[]) {
    return (await this.query<AgentDoc>('agents', sql, parameters)).map(fromAgentDoc);
  }
  listAgentsSeenSince(since: string) {
    const days = (Date.now() - Date.parse(since)) / 86_400_000;
    // The copy reaches a day less back than it was loaded for, as an instance can live a while.
    if (days <= AGENT_COPY_DAYS - 1 && (this.agentCopy.loaded || days > AGENT_QUERY_DAYS)) return this.copiedAgents((a) => a.lastSeen >= since);
    return this.queryAgents('SELECT * FROM c WHERE c.lastSeen >= @since', [{ name: '@since', value: since }]);
  }
  private async copiedAgents(pick: (a: Pick<Agent, 'lastSeen' | 'machine' | 'kind'>) => boolean): Promise<Agent[]> {
    return (await this.agentCopy.list(pick)).map((d) => fromAgentDoc(clean<AgentDoc>(d as AgentDoc & CosmosDoc & Record<string, unknown>)));
  }
  listAgentsOn(machine: string, kind: AgentKind) {
    return this.copiedAgents((a) => a.machine === machine && a.kind === kind);
  }
  listChildren(parentId: string) {
    return this.queryAgents('SELECT * FROM c WHERE c.parentId = @parentId', [{ name: '@parentId', value: parentId }]);
  }

  async addEvents(events: AgentEvent[]) {
    const container = await this.c('events');
    await Promise.all(events.map((e) => container.items.create(eventDoc(e))));
  }
  listEvents(agentId: string, limit: number, range?: { from: string; to: string }) {
    return this.query<AgentEvent>(
      'events',
      `SELECT TOP @limit * FROM c WHERE c.agentId = @agentId${range ? ' AND c.at >= @from AND c.at <= @to' : ''} ORDER BY c.at DESC`,
      [
        { name: '@limit', value: limit },
        { name: '@agentId', value: agentId },
        ...(range
          ? [
              { name: '@from', value: range.from },
              { name: '@to', value: range.to },
            ]
          : []),
      ],
      agentId,
    );
  }

  async listFinishedWork(since: string) {
    const container = await this.c('events');
    const { resources } = await container.items
      .query<FinishedWork>(
        {
          query: "SELECT c.id, c.agentId, c.at, c.story, c.result.title FROM c WHERE c.type = 'result' AND c.at >= @since AND IS_OBJECT(c.result)",
          parameters: [{ name: '@since', value: since }],
        },
        paged(),
      )
      .fetchAll();
    return resources;
  }
  async listReportingEvents(since: string, opts: { breakdowns?: boolean } = {}): Promise<ReportingEvent[]> {
    const container = await this.c('events');
    const where = "c.at >= @since AND (c.type = 'turn' OR c.type = 'result' OR ARRAY_LENGTH(c.usage) > 0 OR IS_OBJECT(c.managerUsage))";
    const parameters = [{ name: '@since', value: since }];
    // Only what reports use: a whole event is several times the size, most of it its breakdown.
    const { resources } = await container.items
      .query<Omit<ReportingEvent, 'effort'> & { ttl?: number; efforts?: string[] }>({
        query: `SELECT c.id, c.agentId, c.type, c.at, c.story, c.workType, c.turn, c.result, c.usage, c.managerUsage, c.loop, c.ttl, ARRAY(SELECT VALUE b.effort FROM b IN c.breakdown WHERE IS_STRING(b.effort)) AS efforts${opts.breakdowns ? ', c.breakdown' : ''} FROM c WHERE ${where}`,
        parameters,
      }, paged())
      .fetchAll();
    // Events stored before reporting kept them longer still expire with the container's default:
    // write them once more, whole, with the longer TTL (the clock restarts from the write).
    if (resources.some((r) => r.ttl === undefined)) {
      const { resources: old } = await container.items
        .query<AgentEvent & Record<string, unknown>>({ query: `SELECT * FROM c WHERE ${where} AND NOT IS_DEFINED(c.ttl)`, parameters }, paged())
        .fetchAll();
      for (let i = 0; i < old.length; i += 50) {
        await Promise.all(old.slice(i, i + 50).map((r) => container.items.upsert(eventDoc(clean<AgentEvent>(r)))));
      }
    }
    return resources.map(({ ttl: _ttl, efforts, ...event }) => ({ ...event, effort: efforts?.[0] ?? null }));
  }

  async listUsageEvents(sessions: string[], since: string) {
    if (!sessions.length) return [];
    const container = await this.c('events');
    const prefixes = sessions.map((s, i) => `STARTSWITH(c.agentId, @p${i})`).join(' OR ');
    const { resources } = await container.items
      .query<UsageEvent>({
        query: `SELECT c.agentId, c.at, c.usage, c.loop FROM c WHERE c.at >= @since AND ARRAY_LENGTH(c.usage) > 0 AND (ARRAY_CONTAINS(@ids, c.agentId) OR ${prefixes})`,
        parameters: [
          { name: '@since', value: since },
          { name: '@ids', value: sessions },
          ...sessions.map((s, i) => ({ name: `@p${i}`, value: `${s}/` })),
        ],
      }, paged())
      .fetchAll();
    return resources.map((r) => ({ agentId: r.agentId, at: r.at, usage: r.usage, ...(r.loop ? { loop: r.loop } : {}) }));
  }

  async listResultEvents(sessions: string[], since: string) {
    if (!sessions.length) return [];
    const container = await this.c('events');
    const prefixes = sessions.map((s, i) => `STARTSWITH(c.agentId, @p${i})`).join(' OR ');
    const { resources } = await container.items
      .query<ResultEvent>({
        query: `SELECT c.agentId, c.at, c.loop FROM c WHERE c.at >= @since AND c.type = 'result' AND (ARRAY_CONTAINS(@ids, c.agentId) OR ${prefixes})`,
        parameters: [
          { name: '@since', value: since },
          { name: '@ids', value: sessions },
          ...sessions.map((s, i) => ({ name: `@p${i}`, value: `${s}/` })),
        ],
      }, paged())
      .fetchAll();
    return resources.map((r) => ({ agentId: r.agentId, at: r.at, ...(r.loop ? { loop: r.loop } : {}) }));
  }

  async listWorkEvents(since: string): Promise<WorkEvent[]> {
    const container = await this.c('events');
    const read = async (query: string, from: string, to?: string) =>
      (
        await container.items
          .query<WorkEvent>({ query, parameters: [{ name: '@from', value: from }, ...(to ? [{ name: '@to', value: to }] : [])] }, paged())
          .fetchAll()
      ).resources;
    const work =
      "SELECT c.agentId, c.type, c.at, c.story, c.turn.startedAt AS startedAt, c.turn.endedAt AS endedAt, c.result.title AS title, c.turn.outcome AS outcome, c.turn.engines AS engines, LEFT(c.turn.prompt, 400) AS prompt FROM c WHERE c.at >= @from AND (c.type = 'turn' OR c.type = 'result')";
    const usage =
      'SELECT c.agentId, c.at, (SELECT VALUE SUM(u.input + u.output + u.cacheWrite) FROM u IN c.usage) AS tokens FROM c WHERE c.at >= @from AND ARRAY_LENGTH(c.usage) > 0';
    // Pages of one query come one after another, so the period is read in parts, side by side.
    const start = Date.parse(since);
    const step = Math.max(1, (Date.now() - start) / WORK_READ_PARTS);
    const edges = Array.from({ length: WORK_READ_PARTS }, (_, i) => (i ? new Date(start + i * step).toISOString() : since));
    const parts = await Promise.all(
      edges.flatMap((from, i) => {
        const to = edges[i + 1];
        const until = to ? ' AND c.at < @to' : '';
        return [read(work + until, from, to), read(usage + until, from, to).then((list) => list.map((r) => ({ ...r, type: 'usage' as const })))];
      }),
    );
    return parts.flat().map((r) => ({
      agentId: r.agentId,
      type: r.type,
      at: r.at,
      story: r.story ?? null,
      ...(r.type === 'turn'
        ? { startedAt: r.startedAt ?? null, endedAt: r.endedAt ?? null, outcome: r.outcome ?? null, prompt: r.prompt ?? null, ...(r.engines ? { engines: r.engines } : {}) }
        : r.type === 'usage'
          ? { tokens: r.tokens ?? 0 }
          : { title: r.title ?? null }),
    }));
  }

  getAlert(id: string) {
    return this.read<AlertSubscription>('alerts', id, id);
  }
  listAlerts() {
    return this.query<AlertSubscription>('alerts', 'SELECT * FROM c', []);
  }
  async putAlert(subscription: AlertSubscription) {
    await (await this.c('alerts')).items.upsert(subscription);
  }
  async deleteAlert(id: string) {
    try {
      await (await this.c('alerts')).item(id, id).delete();
    } catch (e) {
      if ((e as { code?: number }).code !== 404) throw e; // already gone
    }
  }

  getMessage(machine: string, id: string) {
    return this.read<AgentMessage>('messages', id, machine);
  }
  async getMessages(ids: string[]) {
    if (ids.length === 0) return [];
    return this.query<AgentMessage>('messages', 'SELECT * FROM c WHERE ARRAY_CONTAINS(@ids, c.id)', [{ name: '@ids', value: ids }]);
  }
  async putMessage(message: AgentMessage) {
    await (await this.c('messages')).items.upsert(message);
  }
  listMessages(machine: string, f: MessageFilter) {
    const where = ['c.machine = @machine'];
    const parameters: SqlParameter[] = [
      { name: '@limit', value: f.limit },
      { name: '@machine', value: machine },
    ];
    if (f.agentId) {
      where.push('c.agentId = @agentId');
      parameters.push({ name: '@agentId', value: f.agentId });
    }
    if (f.status) {
      where.push('c.status = @status');
      parameters.push({ name: '@status', value: f.status });
    }
    const sql = `SELECT TOP @limit * FROM c WHERE ${where.join(' AND ')} ORDER BY c.createdAt DESC`;
    return this.query<AgentMessage>('messages', sql, parameters, machine);
  }

  async getFeedback(id: string) {
    const doc = await this.read<Feedback>('blockers', id, id);
    return doc && feedbackFromStored(doc);
  }
  async putFeedback(feedback: Feedback) {
    await (await this.c('blockers')).items.upsert(feedback);
  }
  async deleteFeedback(id: string) {
    try {
      await (await this.c('blockers')).item(id, id).delete();
    } catch (e) {
      if ((e as { code?: number }).code !== 404) throw e; // already gone
    }
  }
  // Blockers stored before feedback have no history: open ones are still open, answered ones done.
  async listFeedback(since: string) {
    const docs = await this.query<Feedback>(
      'blockers',
      `SELECT * FROM c WHERE c.status = 'open'
         OR (IS_DEFINED(c.history) AND (NOT ARRAY_CONTAINS(@done, c.status) OR c.updatedAt >= @since))
         OR (NOT IS_DEFINED(c.history) AND c.resolvedAt >= @since)
       ORDER BY c.createdAt DESC`,
      [
        { name: '@since', value: since },
        { name: '@done', value: [...FEEDBACK_DONE_STATUSES] },
      ],
    );
    return docs.map(feedbackFromStored);
  }
  async listFeedbackFor(keyName: string) {
    const docs = await this.query<Feedback>(
      'blockers',
      `SELECT * FROM c WHERE c.keyName = @key AND (c.status = 'open' OR (IS_DEFINED(c.history) AND NOT ARRAY_CONTAINS(@done, c.status)))
       ORDER BY c.createdAt DESC`,
      [
        { name: '@key', value: keyName },
        { name: '@done', value: [...FEEDBACK_DONE_STATUSES] },
      ],
    );
    return docs.map(feedbackFromStored);
  }

  async listOwnerNotes() {
    const docs = await this.query<Feedback>('blockers', 'SELECT * FROM c WHERE (IS_DEFINED(c.release) AND NOT IS_NULL(c.release)) OR (IS_DEFINED(c.artifact) AND NOT IS_NULL(c.artifact)) ORDER BY c.createdAt ASC', []);
    return docs.map(feedbackFromStored);
  }
  async listFeedbackMentioning(text: string, limit: number) {
    const docs = await this.query<Feedback>('blockers', 'SELECT * FROM c WHERE CONTAINS(c.body, @text) ORDER BY c.createdAt DESC OFFSET 0 LIMIT @limit', [
      { name: '@text', value: text },
      { name: '@limit', value: limit },
    ]);
    return docs.map(feedbackFromStored);
  }
  async listFeedbackAbout(project: string, key: string, limit: number) {
    const docs = await this.query<Feedback>(
      'blockers',
      `SELECT * FROM c WHERE EXISTS(SELECT VALUE t FROM t IN c.tasks WHERE StringEquals(t["key"], @key, true) AND StringEquals(t.project, @project, true))
         OR (StringEquals(c.holds["key"], @key, true) AND StringEquals(c.holds.project, @project, true))
         OR (StringEquals(c.project, @project, true) AND (CONTAINS(c.title, @key, true) OR CONTAINS(c.body, @key, true)))
       ORDER BY c.createdAt DESC OFFSET 0 LIMIT @limit`,
      [
        { name: '@project', value: project.trim() },
        { name: '@key', value: key.trim() },
        { name: '@limit', value: limit },
      ],
    );
    return docs.map(feedbackFromStored);
  }

  getPerfSession(id: string) {
    return this.read<PerfSession>('perfSessions', id, id);
  }
  async putPerfSession(session: PerfSession) {
    await (await this.c('perfSessions')).items.upsert(session);
  }
  listPerfSessions(since: string, limit: number) {
    return this.query<PerfSession>('perfSessions', 'SELECT TOP @limit * FROM c WHERE c.lastSeen >= @since ORDER BY c.lastSeen DESC', [
      { name: '@limit', value: limit },
      { name: '@since', value: since },
    ]);
  }
  listPerfHardware(since: string) {
    return this.query<MachineHardware>(
      'perfSessions',
      'SELECT c.machine, c.cpu, c.gpu, c.ramMb, c.lastSeen FROM c WHERE c.lastSeen >= @since ORDER BY c.lastSeen DESC',
      [{ name: '@since', value: since }],
    );
  }
  async addPerfSamples(samples: PerfSample[]) {
    const container = await this.c('perfSamples');
    const added: PerfSample[] = [];
    // Create, not upsert: a sample that is already there (a batch sent twice) answers 409 and is left out.
    for (let i = 0; i < samples.length; i += 50) {
      await Promise.all(
        samples.slice(i, i + 50).map(async (sample) => {
          try {
            await container.items.create(sample);
            added.push(sample);
          } catch (e) {
            if ((e as { code?: number }).code !== 409) throw e;
          }
        }),
      );
    }
    return added;
  }
  async listPerfSamples(sessionId: string, limit: number) {
    const latest = await this.query<PerfSample>(
      'perfSamples',
      'SELECT TOP @limit * FROM c WHERE c.sessionId = @sessionId ORDER BY c.t DESC',
      [
        { name: '@limit', value: limit },
        { name: '@sessionId', value: sessionId },
      ],
      sessionId,
    );
    return latest.reverse();
  }

  async getLoop(id: string) {
    return (await this.readKept<Loop>('loops', id))?.doc ?? null;
  }
  async putLoop(loop: Loop) {
    await (await this.c('loops')).items.upsert(loop);
  }
  async listLoops(limit: number) {
    return (await this.loopCopy.list()).slice(0, limit).map((d) => clean<Loop>(d as Loop & CosmosDoc & Record<string, unknown>));
  }
  async listRunEngines() {
    const loops = await this.query<{ runs: RunEngines[] }>('loops', 'SELECT ARRAY(SELECT r.agentId, r.startedAt, r.engines FROM r IN c.runs WHERE ARRAY_LENGTH(r.engines) > 0) AS runs FROM c', []);
    return loops.flatMap((l) => l.runs);
  }
  async deleteLoop(id: string) {
    try {
      await (await this.c('loops')).item(id, id).delete();
    } catch (e) {
      if ((e as { code?: number }).code !== 404) throw e; // already gone
    }
  }

  getTask(id: string) {
    return this.read<Task>('tasks', id, id);
  }
  getTaskCommits(id: string) {
    return this.read<TaskCommitsDoc>('taskCommits', id, id);
  }
  async putTaskCommits(doc: TaskCommitsDoc) {
    await (await this.c('taskCommits')).items.upsert(doc);
  }
  async addTask(task: Task) {
    try {
      await (await this.c('tasks')).items.create(task);
      return true;
    } catch (e) {
      if ((e as { code?: number | string }).code === 409) return false;
      throw e;
    }
  }
  async putTask(task: Task) {
    await (await this.c('tasks')).items.upsert(task);
  }
  listTasks(limit: number) {
    // Field names in brackets: some ("group", "key") are words of the query language.
    const fields = TASK_SUMMARY_FIELDS.map((f) => `c["${f}"]`).join(', ');
    return this.query<TaskSummary>('tasks', `SELECT TOP @limit ${fields} FROM c ORDER BY c.updatedAt DESC`, [{ name: '@limit', value: limit }]);
  }
  async getTaskSummaries(ids: string[]) {
    if (ids.length === 0) return [];
    const fields = TASK_SUMMARY_FIELDS.map((f) => `c["${f}"]`).join(', ');
    return this.query<TaskSummary>('tasks', `SELECT ${fields} FROM c WHERE ARRAY_CONTAINS(@ids, c.id)`, [{ name: '@ids', value: [...new Set(ids)] }]);
  }
  listUrgentTasks() {
    const fields = TASK_SUMMARY_FIELDS.map((f) => `c["${f}"]`).join(', ');
    return this.query<TaskSummary>(
      'tasks',
      `SELECT ${fields} FROM c WHERE (c.priority = 'high' OR c.priority = 'extra-high') AND (c.status = 'new' OR c.status = 'doing' OR c.status = 'blocked')`,
      [],
    );
  }
  listTaskSteps(since: string) {
    return this.query<TaskSteps>('tasks', 'SELECT c.id, ARRAY(SELECT h["at"], h.status FROM h IN c.history) AS steps FROM c WHERE c.updatedAt >= @since', [{ name: '@since', value: since }]);
  }
  listTaskTexts() {
    return this.query<TaskText>('tasks', 'SELECT c.id, c.project, c["key"], c.title, c.body, c.agentName, c.createdAt, c["group"], c.note FROM c', []);
  }
  async deleteTask(id: string) {
    try {
      await (await this.c('tasks')).item(id, id).delete();
    } catch (e) {
      if ((e as { code?: number }).code !== 404) throw e; // already gone
    }
  }

  async getTaskProject(id: string) {
    return (await this.readKept<TaskProject>('taskProjects', id))?.doc ?? null;
  }
  async putTaskProject(project: TaskProject) {
    await (await this.c('taskProjects')).items.upsert(project);
  }
  async updateTaskProject(id: string, change: (current: TaskProject) => TaskProject | null) {
    const item = (await this.c('taskProjects')).item(id, id);
    for (let attempt = 1; ; attempt++) {
      const found = await this.readKept<TaskProject>('taskProjects', id);
      const next = found ? change(found.doc) : null;
      if (!next) return null;
      try {
        await item.replace(next, { accessCondition: { type: 'IfMatch', condition: found!.etag } });
        return next;
      } catch (e) {
        // 412: another save got in between; read it again and change that.
        if ((e as { code?: number }).code !== 412 || attempt >= UPDATE_ATTEMPTS) throw e;
      }
    }
  }
  listTaskProjects() {
    return this.query<TaskProject>('taskProjects', 'SELECT TOP 500 * FROM c', []);
  }

  getRelease(id: string) {
    return this.read<Release>('releases', id, id);
  }
  async putRelease(release: Release) {
    await (await this.c('releases')).items.upsert(release);
  }
  listReleases(limit: number) {
    return this.query<Release>('releases', 'SELECT TOP @limit * FROM c ORDER BY c.createdAt DESC', [{ name: '@limit', value: limit }]);
  }
  async deleteRelease(id: string) {
    try {
      await (await this.c('releases')).item(id, id).delete();
    } catch (e) {
      if ((e as { code?: number }).code !== 404) throw e; // already gone
    }
  }

  async putMachine(record: MachineRecord) {
    const id = agentDocId(`${record.kind}:${record.machine}`);
    await (await this.c('machines')).items.upsert({ ...record, id });
  }
  async listMachines() {
    const docs = await this.query<MachineRecord & { id: string }>('machines', 'SELECT * FROM c', []);
    return docs.map(({ id: _id, ...m }) => m);
  }

  async getUpdateRequest() {
    const doc = await this.read<AgentctlUpdateRequest & { id: string }>('settings', UPDATE_REQUEST_ID, UPDATE_REQUEST_ID);
    if (!doc) return null;
    const { id: _id, ...request } = doc;
    return request;
  }
  async putUpdateRequest(request: AgentctlUpdateRequest) {
    await (await this.c('settings')).items.upsert({ ...request, id: UPDATE_REQUEST_ID });
  }

  async getClaudeReleases() {
    const doc = await this.read<ClaudeReleaseInfo & { id: string }>('settings', CLAUDE_RELEASES_ID, CLAUDE_RELEASES_ID);
    if (!doc) return null;
    const { id: _id, ...info } = doc;
    return info;
  }
  async putClaudeReleases(info: ClaudeReleaseInfo) {
    await (await this.c('settings')).items.upsert({ ...info, id: CLAUDE_RELEASES_ID });
  }
  async getClaudeCodeUpdateRequest() {
    const doc = await this.read<ClaudeCodeUpdateRequest & { id: string }>('settings', CLAUDE_UPDATE_REQUEST_ID, CLAUDE_UPDATE_REQUEST_ID);
    if (!doc) return null;
    const { id: _id, ...request } = doc;
    return request;
  }
  async putClaudeCodeUpdateRequest(request: ClaudeCodeUpdateRequest) {
    await (await this.c('settings')).items.upsert({ ...request, id: CLAUDE_UPDATE_REQUEST_ID });
  }

  async putLockJob(job: LockJob) {
    await (await this.c('lockJobs')).items.upsert(job);
  }
  listLockJobs(since: string) {
    return this.query<LockJob>('lockJobs', 'SELECT * FROM c WHERE c.queuedAt >= @since', [{ name: '@since', value: since }]);
  }

  async putTestRuns(runs: TestRun[]) {
    const container = await this.c('testRuns');
    for (const run of runs) await container.items.upsert(run);
  }
  listTestRuns(since: string, limit: number) {
    return this.query<TestRun>('testRuns', 'SELECT TOP @limit * FROM c WHERE c.at >= @since ORDER BY c.at DESC', [
      { name: '@since', value: since },
      { name: '@limit', value: limit },
    ]);
  }

  async getJevSettings() {
    return (await this.read<{ id: string; settings: JevSettings }>('settings', JEV_SETTINGS_ID, JEV_SETTINGS_ID))?.settings ?? null;
  }
  async putJevSettings(settings: JevSettings) {
    await (await this.c('settings')).items.upsert({ id: JEV_SETTINGS_ID, settings });
  }
  async putJevRuns(runs: JevRun[]) {
    const container = await this.c('jevRuns');
    for (const run of runs) await container.items.upsert(run);
  }
  listJevRuns(since: string, limit: number) {
    return this.query<JevRun>('jevRuns', 'SELECT TOP @limit * FROM c WHERE c.at >= @since ORDER BY c.at DESC', [
      { name: '@since', value: since },
      { name: '@limit', value: limit },
    ]);
  }

  async putTestLog(id: string, log: string) {
    await (await this.c('testLogs')).items.upsert({ id, log });
  }
  async getTestLog(id: string) {
    const doc = await this.read<{ id: string; log: string }>('testLogs', id, id);
    return doc?.log ?? null;
  }
  listTestCases(project: string | null) {
    const fields = 'c.id, c.project, c.file, c.language, c.name, c.line, c.description, c.describedBy, c.describedAt, c.descriptionStale, c.sourceHash, c.updatedAt';
    return project === null
      ? this.query<TestCase>('testCases', `SELECT ${fields} FROM c`, [])
      : this.query<TestCase>('testCases', `SELECT ${fields} FROM c WHERE c.project = @project`, [{ name: '@project', value: project }]);
  }
  getTestCase(id: string) {
    return this.read<TestCase>('testCases', id, id);
  }
  async putTestCases(cases: TestCase[]) {
    const container = await this.c('testCases');
    for (const c of cases) await container.items.upsert(c);
  }
  async deleteTestCases(ids: string[]) {
    const container = await this.c('testCases');
    for (const id of ids) {
      try {
        await container.item(id, id).delete();
      } catch (e) {
        if ((e as { code?: number }).code !== 404) throw e;
      }
    }
  }

  listBottleneckReports() {
    return this.query<BottleneckReport>('bottlenecks', 'SELECT * FROM c ORDER BY c.createdAt DESC', []);
  }
  async putBottleneckReport(report: BottleneckReport) {
    await (await this.c('bottlenecks')).items.upsert(report);
  }
  async deleteBottleneckReport(id: string) {
    try {
      await (await this.c('bottlenecks')).item(id, id).delete();
    } catch (e) {
      if ((e as { code?: number }).code !== 404) throw e;
    }
  }

  async putConnectorInventory(inv: ConnectorInventory) {
    await (await this.c('connectorInventories')).items.upsert(inv);
  }
  listConnectorInventories() {
    return this.query<ConnectorInventory>('connectorInventories', 'SELECT * FROM c', []);
  }
  async getConnectorUseDays(ids: string[]) {
    const found = await Promise.all(ids.map((id) => this.read<ConnectorUseDay>('connectorUse', id, id)));
    return found.filter((d): d is ConnectorUseDay => d !== null);
  }
  async putConnectorUseDays(days: ConnectorUseDay[]) {
    const container = await this.c('connectorUse');
    for (const d of days) await container.items.upsert(d);
  }
  listConnectorUse(since: string) {
    return this.query<ConnectorUseDay>('connectorUse', 'SELECT * FROM c WHERE c.day >= @since', [{ name: '@since', value: since }]);
  }
  listArtifacts() {
    return this.query<Artifact>('artifacts', 'SELECT * FROM c', []);
  }
  async putArtifact(artifact: Artifact) {
    await (await this.c('artifacts')).items.upsert(artifact);
  }
  listConnectorNotes() {
    return this.query<ConnectorNote>('connectorNotes', 'SELECT * FROM c', []);
  }
  async putConnectorNote(note: ConnectorNote) {
    await (await this.c('connectorNotes')).items.upsert(note);
  }

  getConnectorInstall(id: string) {
    return this.read<ConnectorInstall>('connectorInstalls', id, id);
  }
  async putConnectorInstall(install: ConnectorInstall) {
    await (await this.c('connectorInstalls')).items.upsert(install);
  }
  listConnectorInstalls(since: string) {
    return this.query<ConnectorInstall>('connectorInstalls', 'SELECT * FROM c WHERE c.createdAt >= @since', [{ name: '@since', value: since }]);
  }

  getCrash(id: string) {
    return this.read<CrashRecord>('crashes', id, id);
  }
  async putCrash(crash: CrashRecord) {
    await (await this.c('crashes')).items.upsert(crash);
  }
  listCrashes(since: string, limit: number) {
    return this.query<CrashRecord>('crashes', 'SELECT TOP @limit * FROM c WHERE c.at >= @since ORDER BY c.at DESC', [
      { name: '@since', value: since },
      { name: '@limit', value: limit },
    ]);
  }

  async getMachineNames() {
    const doc = await this.read<{ id: string; names: Record<string, string> }>('settings', MACHINE_NAMES_ID, MACHINE_NAMES_ID);
    return doc?.names ?? {};
  }
  async putMachineNames(names: Record<string, string>) {
    await (await this.c('settings')).items.upsert({ id: MACHINE_NAMES_ID, names });
  }
  async getLockLabels() {
    const doc = await this.read<{ id: string; labels: LockLabel[] }>('settings', LOCK_LABELS_ID, LOCK_LABELS_ID);
    return doc?.labels ?? [];
  }
  async putLockLabels(labels: LockLabel[]) {
    await (await this.c('settings')).items.upsert({ id: LOCK_LABELS_ID, labels });
  }
  async getProjectSettings() {
    const doc = await this.read<{ id: string; records: ProjectSettingsRecord[] }>('settings', PROJECT_SETTINGS_ID, PROJECT_SETTINGS_ID);
    return doc?.records ?? [];
  }
  async putProjectSettings(records: ProjectSettingsRecord[]) {
    await (await this.c('settings')).items.upsert({ id: PROJECT_SETTINGS_ID, records });
  }
  async getEpicRecords() {
    const doc = await this.read<{ id: string; records: EpicRecord[] }>('settings', EPIC_ID, EPIC_ID);
    return doc?.records ?? [];
  }
  async putEpicRecords(records: EpicRecord[]) {
    await (await this.c('settings')).items.upsert({ id: EPIC_ID, records });
  }
  async getYouTube() {
    const doc = await this.read<{ id: string; record: YouTubeRecord }>('settings', YOUTUBE_ID, YOUTUBE_ID);
    return doc?.record ?? null;
  }
  async putYouTube(record: YouTubeRecord) {
    await (await this.c('settings')).items.upsert({ id: YOUTUBE_ID, record });
  }
  async getSteamDoc<T>(name: string) {
    const id = `${STEAM_ID}-${name}`;
    return (await this.read<{ id: string; value: T }>('settings', id, id))?.value ?? null;
  }
  async putSteamDoc(name: string, value: unknown) {
    await (await this.c('settings')).items.upsert({ id: `${STEAM_ID}-${name}`, value });
  }
  async getYouTubeDoc<T>(name: string) {
    const id = `${YOUTUBE_ID}-${name}`;
    return (await this.read<{ id: string; value: T }>('settings', id, id))?.value ?? null;
  }
  async putYouTubeDoc(name: string, value: unknown) {
    await (await this.c('settings')).items.upsert({ id: `${YOUTUBE_ID}-${name}`, value });
  }
  async deleteYouTubeDoc(name: string) {
    const id = `${YOUTUBE_ID}-${name}`;
    await (await this.c('settings')).item(id, id).delete().catch((e: { code?: number }) => {
      if (e.code !== 404) throw e;
    });
  }
  async getSteamRecords() {
    const doc = await this.read<{ id: string; records: SteamRecord[] }>('settings', STEAM_ID, STEAM_ID);
    return doc?.records ?? [];
  }
  async putSteamRecords(records: SteamRecord[]) {
    await (await this.c('settings')).items.upsert({ id: STEAM_ID, records });
  }
  async getReleaseSettings() {
    const doc = await this.read<{ id: string; records: ReleaseSettingsRecord[] }>('settings', RELEASE_SETTINGS_ID, RELEASE_SETTINGS_ID);
    return doc?.records ?? [];
  }
  async putReleaseSettings(records: ReleaseSettingsRecord[]) {
    await (await this.c('settings')).items.upsert({ id: RELEASE_SETTINGS_ID, records });
  }
  getCalendarEvent(id: string) {
    return this.read<CalendarEvent>('calendar', id, id);
  }
  async putCalendarEvent(event: CalendarEvent) {
    await (await this.c('calendar')).items.upsert(event);
  }
  getRetro(id: string) {
    return this.read<Retro>('retros', id, id);
  }
  async putRetro(retro: Retro) {
    await (await this.c('retros')).items.upsert(retro);
  }
  listRetros(since: string) {
    return this.query<Retro>('retros', 'SELECT * FROM c WHERE c.day >= @since', [{ name: '@since', value: since }]);
  }
  getRetroThemes(id: string) {
    return this.read<RetroThemes>('retroThemes', id, id);
  }
  async putRetroThemes(themes: RetroThemes) {
    await (await this.c('retroThemes')).items.upsert(themes);
  }
  listRetroThemes(since: string) {
    return this.query<RetroThemes>('retroThemes', 'SELECT * FROM c WHERE c.day >= @since', [{ name: '@since', value: since }]);
  }
  listCalendarEvents() {
    return this.query<CalendarEvent>('calendar', 'SELECT * FROM c', []);
  }

  getAsset(id: string) {
    return this.read<Asset>('assets', id, id);
  }
  async putAsset(asset: Asset) {
    await (await this.c('assets')).items.upsert(asset);
  }
  async deleteAsset(id: string) {
    try {
      await (await this.c('assets')).item(id, id).delete();
    } catch (e) {
      if ((e as { code?: number }).code !== 404) throw e;
    }
  }
  listAssets() {
    return this.query<Asset>('assets', 'SELECT * FROM c', []);
  }
  async getAssetStorage() {
    const doc = await this.read<{ id: string; record: AssetStorageRecord }>('settings', ASSET_STORAGE_ID, ASSET_STORAGE_ID);
    return doc?.record ?? null;
  }
  async putAssetStorage(record: AssetStorageRecord) {
    await (await this.c('settings')).items.upsert({ id: ASSET_STORAGE_ID, record });
  }
  async getLoopDrafts() {
    const doc = await this.read<{ id: string; drafts: LoopDraft[] }>('settings', LOOP_DRAFTS_ID, LOOP_DRAFTS_ID);
    return doc?.drafts ?? [];
  }
  async putLoopDrafts(drafts: LoopDraft[]) {
    await (await this.c('settings')).items.upsert({ id: LOOP_DRAFTS_ID, drafts });
  }
  async getTaskStarts() {
    const doc = await this.read<{ id: string; starts: TaskStart[] }>('settings', TASK_STARTS_ID, TASK_STARTS_ID);
    return doc?.starts ?? [];
  }
  async putTaskStarts(starts: TaskStart[]) {
    await (await this.c('settings')).items.upsert({ id: TASK_STARTS_ID, starts });
  }
  async getChatKey() {
    const doc = await this.read<{ id: string; record: ChatKeyRecord | null }>('settings', CHAT_KEY_ID, CHAT_KEY_ID);
    return doc?.record ?? null;
  }
  async putChatKey(record: ChatKeyRecord | null) {
    await (await this.c('settings')).items.upsert({ id: CHAT_KEY_ID, record });
  }
  async getChatSettings() {
    const doc = await this.read<{ id: string; settings: ChatSettings }>('settings', CHAT_SETTINGS_ID, CHAT_SETTINGS_ID);
    return doc?.settings ?? null;
  }
  async putChatSettings(settings: ChatSettings) {
    await (await this.c('settings')).items.upsert({ id: CHAT_SETTINGS_ID, settings });
  }
  async getSubscriptions() {
    const doc = await this.read<{ id: string; record: SubscriptionsRecord }>('settings', SUBSCRIPTIONS_ID, SUBSCRIPTIONS_ID);
    return doc?.record ?? null;
  }
  async putSubscriptions(record: SubscriptionsRecord) {
    await (await this.c('settings')).items.upsert({ id: SUBSCRIPTIONS_ID, record });
  }
  async getSubscriptionUsage() {
    const doc = await this.read<{ id: string; usage: SubscriptionUsage[] }>('settings', SUBSCRIPTION_USAGE_ID, SUBSCRIPTION_USAGE_ID);
    return doc?.usage ?? [];
  }
  async putSubscriptionUsage(usage: SubscriptionUsage[]) {
    await (await this.c('settings')).items.upsert({ id: SUBSCRIPTION_USAGE_ID, usage });
  }
  async getSubscriptionHistory() {
    const doc = await this.read<{ id: string; history: SubscriptionHistory[] }>('settings', SUBSCRIPTION_HISTORY_ID, SUBSCRIPTION_HISTORY_ID);
    return doc?.history ?? [];
  }
  async putSubscriptionHistory(history: SubscriptionHistory[]) {
    await (await this.c('settings')).items.upsert({ id: SUBSCRIPTION_HISTORY_ID, history });
  }
  async getSignIns() {
    const doc = await this.read<{ id: string; requests: SignInRequest[] }>('settings', SIGN_INS_ID, SIGN_INS_ID);
    return doc?.requests ?? [];
  }
  async putSignIns(requests: SignInRequest[]) {
    await (await this.c('settings')).items.upsert({ id: SIGN_INS_ID, requests });
  }
  async getPings() {
    const doc = await this.read<{ id: string; pings: PingRequest[] }>('settings', PINGS_ID, PINGS_ID);
    return doc?.pings ?? [];
  }
  async putPings(pings: PingRequest[]) {
    await (await this.c('settings')).items.upsert({ id: PINGS_ID, pings });
  }
}

type ProjectNamesRecord = import('@agent-manager-delux/shared').ProjectNamesRecord;
const PROJECT_NAMES_ID = 'project-names';
const UPDATE_REQUEST_ID = 'agentctl-update-request';
const CLAUDE_RELEASES_ID = 'claude-releases';
const CLAUDE_UPDATE_REQUEST_ID = 'claude-code-update-request';
const MACHINE_NAMES_ID = 'machine-names';
const LOCK_LABELS_ID = 'lock-labels';
const PROJECT_SETTINGS_ID = 'project-settings';
const LOOP_DRAFTS_ID = 'loop-drafts';
const TASK_STARTS_ID = 'task-starts';
const CHAT_KEY_ID = 'chat-key';
const ASSET_STORAGE_ID = 'asset-storage';
const CHAT_SETTINGS_ID = 'chat-settings';
type ChatKeyRecord = import('@agent-manager-delux/shared').ChatKeyRecord;
type ChatSettings = import('@agent-manager-delux/shared').ChatSettings;
const RELEASE_SETTINGS_ID = 'release-settings';
const STEAM_ID = 'steam';
const YOUTUBE_ID = 'youtube';
const EPIC_ID = 'epic';
const JEV_SETTINGS_ID = 'jev-settings';
const SUBSCRIPTIONS_ID = 'subscriptions';
const SUBSCRIPTION_USAGE_ID = 'subscription-usage';
const SUBSCRIPTION_HISTORY_ID = 'subscription-history';
const SIGN_INS_ID = 'subscription-sign-ins';
const PINGS_ID = 'subscription-pings';


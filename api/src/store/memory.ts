// In-memory store for local development and tests. With a file path it survives restarts.
// Never used in Azure: see store/index.ts.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  FEEDBACK_DONE_STATUSES,
  feedbackFromStored,
  LOCK_HISTORY_DAYS,
  totalTokens,
  type LockJob,
  type LockLabel,
  type Agent,
  type AgentEvent,
  type AgentKind,
  type AgentMessage,
  type AgentctlUpdateRequest,
  type ClaudeCodeUpdateRequest,
  type ClaudeReleaseInfo,
  type CrashRecord,
  type BottleneckReport,
  type TestCase,
  type ConnectorInventory,
  type Artifact,
  isOwnerNote,
  type ConnectorNote,
  type ConnectorInstall,
  type ConnectorUseDay,
  type TestRun,
  type JevRun,
  type JevSettings,
  type AlertSubscription,
  type Asset,
  type CalendarEvent,
  type Retro,
  type RetroThemes,
  type Feedback,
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
  type PerfSample,
  type PerfSession,
  type Loop,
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
  ofSessions,
  PERF_SAMPLE_RETENTION_SECONDS,
  PERF_SESSION_RETENTION_SECONDS,
  REPORTING_RETENTION_DAYS,
  RETENTION_DAYS,
  type AssetStorageRecord,
  PROJECT_ANYWHERE,
  projectFieldOf,
  type ProjectContainer,
  type ProjectDoc,
  type ProjectMention,
  type YouTubeRecord,
  type MessageFilter,
  type Store,
  type StoredKey,
  type TaskSteps,
  type TaskText,
  type ReportingEvent,
  type ResultEvent,
  type WorkEvent,
  type UsageEvent,
} from './types';

type ProjectNamesRecord = import('@agent-manager-delux/shared').ProjectNamesRecord;

export interface Snapshot {
  projectNames?: ProjectNamesRecord | null;
  keys: StoredKey[];
  agents: Agent[];
  events: AgentEvent[];
  /** Missing in files saved before alerts existed. */
  alerts?: AlertSubscription[];
  /** Missing in files saved before messages existed. */
  messages?: AgentMessage[];
  /** Missing in files saved before performance data existed. */
  perfSessions?: PerfSession[];
  perfSamples?: PerfSample[];
  /**
   * Feedback requests. Named for blockers, which they replaced: files saved before hold those,
   * and they're read with feedbackFromStored. Missing in files saved before blockers existed.
   */
  blockers?: Feedback[];
  /** Missing in files saved before self-updates existed. */
  machines?: MachineRecord[];
  updateRequest?: AgentctlUpdateRequest | null;
  claudeReleases?: ClaudeReleaseInfo | null;
  claudeCodeUpdateRequest?: ClaudeCodeUpdateRequest | null;
  /** Missing in files saved before releases existed. */
  releases?: Release[];
  /** Missing in files saved before loops existed. */
  loops?: Loop[];
  /** Missing in files saved before tasks existed. */
  tasks?: Task[];
  taskProjects?: TaskProject[];
  taskCommits?: TaskCommitsDoc[];
  crashes?: CrashRecord[];
  testRuns?: TestRun[];
  jevRuns?: JevRun[];
  jevSettings?: JevSettings | null;
  testLogs?: Record<string, string>;
  testCases?: TestCase[];
  connectorInventories?: ConnectorInventory[];
  connectorUse?: ConnectorUseDay[];
  connectorNotes?: ConnectorNote[];
  artifacts?: Artifact[];
  connectorInstalls?: ConnectorInstall[];
  bottlenecks?: BottleneckReport[];
  /** Missing in files saved before the Locks tab existed. */
  lockJobs?: LockJob[];
  lockLabels?: LockLabel[];
  calendar?: CalendarEvent[];
  retros?: Retro[];
  retroThemes?: RetroThemes[];
  assets?: Asset[];
  assetStorage?: AssetStorageRecord | null;
  machineNames?: Record<string, string>;
  projectSettings?: ProjectSettingsRecord[];
  releaseSettings?: ReleaseSettingsRecord[];
  steam?: SteamRecord[];
  youtube?: YouTubeRecord | null;
  youtubeDocs?: Record<string, unknown>;
  epic?: EpicRecord[];
  loopDrafts?: LoopDraft[];
  taskStarts?: TaskStart[];
  chatKey?: import('@agent-manager-delux/shared').ChatKeyRecord | null;
  chatSettings?: import('@agent-manager-delux/shared').ChatSettings | null;
  subscriptions?: SubscriptionsRecord | null;
  subscriptionUsage?: SubscriptionUsage[];
  subscriptionHistory?: SubscriptionHistory[];
  signIns?: SignInRequest[];
  pings?: PingRequest[];
}

export class MemoryStore implements Store {
  private projectNames: ProjectNamesRecord | null = null;
  private keys = new Map<string, StoredKey>();
  private agents = new Map<string, Agent>();
  private events: AgentEvent[] = [];
  private alerts = new Map<string, AlertSubscription>();
  private messages: AgentMessage[] = [];
  private perfSessions = new Map<string, PerfSession>();
  private perfSamples = new Map<string, PerfSample>();
  private feedback = new Map<string, Feedback>();
  private machines = new Map<string, MachineRecord>();
  private updateRequest: AgentctlUpdateRequest | null = null;
  private claudeReleases: ClaudeReleaseInfo | null = null;
  private claudeCodeUpdateRequest: ClaudeCodeUpdateRequest | null = null;
  private releases = new Map<string, Release>();
  private loops = new Map<string, Loop>();
  private tasks = new Map<string, Task>();
  private taskProjects = new Map<string, TaskProject>();
  private taskCommits = new Map<string, TaskCommitsDoc>();
  private crashes = new Map<string, CrashRecord>();
  private readonly testRuns = new Map<string, TestRun>();
  private readonly jevRuns = new Map<string, JevRun>();
  private jevSettings: JevSettings | null = null;
  private readonly testLogs = new Map<string, string>();
  private readonly testCases = new Map<string, TestCase>();
  private readonly connectorInventories = new Map<string, ConnectorInventory>();
  private readonly connectorUse = new Map<string, ConnectorUseDay>();
  private readonly connectorNotes = new Map<string, ConnectorNote>();
  private readonly artifacts = new Map<string, Artifact>();
  private readonly connectorInstalls = new Map<string, ConnectorInstall>();
  private readonly bottlenecks = new Map<string, BottleneckReport>();
  private lockJobs = new Map<string, LockJob>();
  private lockLabels: LockLabel[] = [];
  private readonly calendar = new Map<string, CalendarEvent>();
  private readonly retros = new Map<string, Retro>();
  private readonly retroThemes = new Map<string, RetroThemes>();
  private readonly assets = new Map<string, Asset>();
  private assetStorage: AssetStorageRecord | null = null;
  private machineNames: Record<string, string> = {};
  private projectSettings: ProjectSettingsRecord[] = [];
  private releaseSettings: ReleaseSettingsRecord[] = [];
  private steam: SteamRecord[] = [];
  private youtube: YouTubeRecord | null = null;
  private youtubeDocs: Record<string, unknown> = {};
  private epic: EpicRecord[] = [];
  private loopDrafts: LoopDraft[] = [];
  private taskStarts: TaskStart[] = [];
  private chatKey: import('@agent-manager-delux/shared').ChatKeyRecord | null = null;
  private chatSettings: import('@agent-manager-delux/shared').ChatSettings | null = null;
  private subscriptions: SubscriptionsRecord | null = null;
  private subscriptionUsage: SubscriptionUsage[] = [];
  private subscriptionHistory: SubscriptionHistory[] = [];
  private signIns: SignInRequest[] = [];
  private pings: PingRequest[] = [];

  constructor(
    private readonly file?: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (file && existsSync(file)) {
      const snap = JSON.parse(readFileSync(file, 'utf8')) as Snapshot;
      for (const k of snap.keys) this.keys.set(k.id, k);
      for (const a of snap.agents) this.agents.set(a.id, a);
      for (const s of snap.alerts ?? []) this.alerts.set(s.id, s);
      this.events = snap.events;
      this.messages = snap.messages ?? [];
      for (const p of snap.perfSessions ?? []) this.perfSessions.set(p.id, p);
      for (const p of snap.perfSamples ?? []) this.perfSamples.set(p.id, p);
      for (const b of snap.blockers ?? []) this.feedback.set(b.id, feedbackFromStored(b));
      for (const m of snap.machines ?? []) this.machines.set(machineKey(m), m);
      this.updateRequest = snap.updateRequest ?? null;
      this.claudeReleases = snap.claudeReleases ?? null;
      this.claudeCodeUpdateRequest = snap.claudeCodeUpdateRequest ?? null;
      for (const r of snap.releases ?? []) this.releases.set(r.id, r);
      for (const l of snap.loops ?? []) this.loops.set(l.id, l);
      for (const t of snap.tasks ?? []) this.tasks.set(t.id, t);
      for (const p of snap.taskProjects ?? []) this.taskProjects.set(p.id, p);
      for (const c of snap.taskCommits ?? []) this.taskCommits.set(c.id, c);
      for (const c of snap.crashes ?? []) this.crashes.set(c.id, c);
      for (const j of snap.lockJobs ?? []) this.lockJobs.set(j.id, j);
      this.machineNames = snap.machineNames ?? {};
      this.lockLabels = snap.lockLabels ?? [];
      for (const e of snap.calendar ?? []) this.calendar.set(e.id, e);
      for (const r of snap.retros ?? []) this.retros.set(r.id, r);
      for (const t of snap.retroThemes ?? []) this.retroThemes.set(t.id, t);
      for (const a of snap.assets ?? []) this.assets.set(a.id, a);
      this.assetStorage = snap.assetStorage ?? null;
      for (const t of snap.testRuns ?? []) this.testRuns.set(t.id, t);
      for (const r of snap.jevRuns ?? []) this.jevRuns.set(r.id, r);
      this.jevSettings = snap.jevSettings ?? null;
      for (const [id, log] of Object.entries(snap.testLogs ?? {})) this.testLogs.set(id, log);
      for (const c of snap.testCases ?? []) this.testCases.set(c.id, c);
      for (const c of snap.connectorInventories ?? []) this.connectorInventories.set(c.id, c);
      for (const c of snap.connectorUse ?? []) this.connectorUse.set(c.id, c);
      for (const c of snap.connectorNotes ?? []) this.connectorNotes.set(c.id, c);
      for (const a of snap.artifacts ?? []) this.artifacts.set(a.id, a);
      for (const c of snap.connectorInstalls ?? []) this.connectorInstalls.set(c.id, c);
      for (const r of snap.bottlenecks ?? []) this.bottlenecks.set(r.id, r);
      this.projectNames = snap.projectNames ?? null;
      this.projectSettings = snap.projectSettings ?? [];
      this.releaseSettings = snap.releaseSettings ?? [];
      this.steam = snap.steam ?? [];
      this.youtube = snap.youtube ?? null;
      this.youtubeDocs = snap.youtubeDocs ?? {};
      this.epic = snap.epic ?? [];
      this.loopDrafts = snap.loopDrafts ?? [];
      this.taskStarts = snap.taskStarts ?? [];
      this.chatKey = snap.chatKey ?? null;
      this.chatSettings = snap.chatSettings ?? null;
      this.subscriptions = snap.subscriptions ?? null;
      this.subscriptionUsage = snap.subscriptionUsage ?? [];
      this.subscriptionHistory = snap.subscriptionHistory ?? [];
      this.signIns = snap.signIns ?? [];
      this.pings = snap.pings ?? [];
      this.prune();
    }
  }

  private prune() {
    const cutoff = new Date(this.now().getTime() - RETENTION_DAYS * 86_400_000).toISOString();
    const reportingCutoff = new Date(this.now().getTime() - REPORTING_RETENTION_DAYS * 86_400_000).toISOString();
    this.events = this.events.filter((e) => e.receivedAt >= (isReportingEvent(e) ? reportingCutoff : cutoff));
    const messageCutoff = new Date(this.now().getTime() - MESSAGE_RETENTION_SECONDS * 1000).toISOString();
    this.messages = this.messages.filter((m) => m.createdAt >= messageCutoff);
    const ago = (seconds: number) => new Date(this.now().getTime() - seconds * 1000).toISOString();
    for (const [id, p] of this.perfSessions) if (p.lastSeen < ago(PERF_SESSION_RETENTION_SECONDS)) this.perfSessions.delete(id);
    for (const [id, p] of this.perfSamples) if (p.receivedAt < ago(PERF_SAMPLE_RETENTION_SECONDS)) this.perfSamples.delete(id);
    for (const [id, f] of this.feedback) if (f.updatedAt < ago(FEEDBACK_RETENTION_SECONDS)) this.feedback.delete(id);
  }

  private save() {
    if (!this.file) return;
    const snap: Snapshot = {
      keys: [...this.keys.values()],
      agents: [...this.agents.values()],
      events: this.events,
      alerts: [...this.alerts.values()],
      messages: this.messages,
      perfSessions: [...this.perfSessions.values()],
      perfSamples: [...this.perfSamples.values()],
      blockers: [...this.feedback.values()],
      machines: [...this.machines.values()],
      updateRequest: this.updateRequest,
      claudeReleases: this.claudeReleases,
      claudeCodeUpdateRequest: this.claudeCodeUpdateRequest,
      releases: [...this.releases.values()],
      loops: [...this.loops.values()],
      tasks: [...this.tasks.values()],
      taskProjects: [...this.taskProjects.values()],
      taskCommits: [...this.taskCommits.values()],
      crashes: [...this.crashes.values()],
      lockJobs: [...this.lockJobs.values()],
      machineNames: this.machineNames,
      lockLabels: this.lockLabels,
      calendar: [...this.calendar.values()],
      retros: [...this.retros.values()],
      retroThemes: [...this.retroThemes.values()],
      assets: [...this.assets.values()],
      assetStorage: this.assetStorage,
      testRuns: [...this.testRuns.values()],
      jevRuns: [...this.jevRuns.values()],
      jevSettings: this.jevSettings,
      testLogs: Object.fromEntries(this.testLogs),
      testCases: [...this.testCases.values()],
      connectorInventories: [...this.connectorInventories.values()],
      connectorUse: [...this.connectorUse.values()],
      connectorNotes: [...this.connectorNotes.values()],
      artifacts: [...this.artifacts.values()],
      connectorInstalls: [...this.connectorInstalls.values()],
      bottlenecks: [...this.bottlenecks.values()],
      projectNames: this.projectNames,
      projectSettings: this.projectSettings,
      releaseSettings: this.releaseSettings,
      steam: this.steam,
      youtube: this.youtube,
      youtubeDocs: this.youtubeDocs,
      epic: this.epic,
      loopDrafts: this.loopDrafts,
      taskStarts: this.taskStarts,
      chatKey: this.chatKey,
      chatSettings: this.chatSettings,
      subscriptions: this.subscriptions,
      subscriptionUsage: this.subscriptionUsage,
      subscriptionHistory: this.subscriptionHistory,
      signIns: this.signIns,
      pings: this.pings,
    };
    writeFileSync(this.file, JSON.stringify(snap));
  }

  async getProjectNames() {
    return structuredClone(this.projectNames);
  }
  async putProjectNames(record: ProjectNamesRecord) {
    this.projectNames = structuredClone(record);
    this.save();
  }
  /** Each setting as the document Cosmos keeps it in, near enough: its id, and the value. */
  private settingDocs(): Record<string, { get: () => unknown; set: (v: unknown) => void }> {
    const field = <K extends 'projectSettings' | 'releaseSettings' | 'steam' | 'epic' | 'lockLabels' | 'loopDrafts' | 'taskStarts' | 'assetStorage'>(k: K) => ({
      get: () => this[k] as unknown,
      set: (v: unknown) => void ((this as unknown as Record<string, unknown>)[k] = v),
    });
    return {
      'project-settings': field('projectSettings'),
      'release-settings': field('releaseSettings'),
      steam: field('steam'),
      epic: field('epic'),
      'lock-labels': field('lockLabels'),
      'loop-drafts': field('loopDrafts'),
      'task-starts': field('taskStarts'),
      'asset-storage': field('assetStorage'),
      ...Object.fromEntries(Object.keys(this.youtubeDocs).map((name) => [name, { get: () => this.youtubeDocs[name], set: (v: unknown) => void (v === undefined ? delete this.youtubeDocs[name] : (this.youtubeDocs[name] = v)) }])),
    };
  }
  private projectMap(container: ProjectContainer): Map<string, { id: string }> {
    const maps: Record<Exclude<ProjectContainer, 'settings' | 'messages'>, Map<string, { id: string }>> = {
      tasks: this.tasks, loops: this.loops, releases: this.releases, assets: this.assets, blockers: this.feedback, agents: this.agents, taskProjects: this.taskProjects,
      artifacts: this.artifacts, testRuns: this.testRuns, testCases: this.testCases, perfSessions: this.perfSessions, crashes: this.crashes,
      connectorInventories: this.connectorInventories, connectorUse: this.connectorUse, connectorInstalls: this.connectorInstalls, lockJobs: this.lockJobs,
      retros: this.retros, retroThemes: this.retroThemes, calendar: this.calendar, jevRuns: this.jevRuns, bottlenecks: this.bottlenecks, alerts: this.alerts,
    };
    if (container === 'messages') return new Map(this.messages.map((m) => [m.id, m]));
    if (container === 'settings') return new Map(Object.entries(this.settingDocs()).flatMap(([id, d]) => (d.get() ? [[id, { id, value: d.get() }] as const] : [])));
    return maps[container];
  }
  async findProjectDocs(container: ProjectContainer, project: string, fields?: readonly string[]) {
    const wanted = project.trim().toLowerCase();
    const field = projectFieldOf(container);
    const docs = [...this.projectMap(container).values()] as ProjectDoc[];
    const mine = PROJECT_ANYWHERE.includes(container) ? docs : docs.filter((d) => typeof d[field] === 'string' && d[field].toLowerCase() === wanted);
    return structuredClone(fields ? mine.map((d) => Object.fromEntries(fields.map((f) => [f, d[f]])) as ProjectDoc) : mine);
  }
  async getProjectDoc(container: ProjectContainer, id: string) {
    return structuredClone((this.projectMap(container).get(id) as ProjectDoc | undefined) ?? null);
  }
  async listProjectMentions(container: ProjectContainer) {
    const field = projectFieldOf(container);
    return ([...this.projectMap(container).values()] as ProjectDoc[]).flatMap((d): ProjectMention[] =>
      typeof d[field] === 'string' ? [{ name: d[field], machine: typeof d.machine === 'string' ? d.machine : null, at: (d.lastSeen ?? d.updatedAt ?? d.lastAt ?? d.at ?? null) as string | null }] : [],
    );
  }
  async saveProjectDoc(container: ProjectContainer, doc: ProjectDoc) {
    const copy = structuredClone(doc);
    if (container === 'messages') this.messages = this.messages.map((m) => (m.id === doc.id ? (copy as unknown as AgentMessage) : m));
    else if (container === 'settings') {
      const found = this.settingDocs()[doc.id];
      if (found) found.set(copy.value);
      else this.youtubeDocs[doc.id] = copy.value;
    } else this.projectMap(container).set(doc.id, copy);
    this.save();
    return true;
  }
  async addProjectDoc(container: ProjectContainer, doc: ProjectDoc) {
    return this.projectMap(container).has(doc.id) ? false : this.saveProjectDoc(container, doc);
  }
  async deleteProjectDoc(container: ProjectContainer, doc: ProjectDoc) {
    if (container === 'settings') this.settingDocs()[doc.id]?.set(undefined);
    else this.projectMap(container).delete(doc.id);
    this.save();
    return true;
  }
  async deleteTaskCommits(id: string) {
    this.taskCommits.delete(id);
    this.save();
  }

  async getKey(id: string) {
    return structuredClone(this.keys.get(id) ?? null);
  }
  async listKeys() {
    return structuredClone([...this.keys.values()]);
  }
  async putKey(key: StoredKey) {
    this.keys.set(key.id, structuredClone(key));
    this.save();
  }

  async getAgent(id: string) {
    return structuredClone(this.agents.get(id) ?? null);
  }
  async putAgent(agent: Agent) {
    this.agents.set(agent.id, structuredClone(agent));
    this.save();
  }
  async listAgentsSeenSince(since: string) {
    return structuredClone([...this.agents.values()].filter((a) => a.lastSeen >= since));
  }
  async listAgentsOn(machine: string, kind: AgentKind) {
    return structuredClone([...this.agents.values()].filter((a) => a.machine === machine && a.kind === kind));
  }
  async listChildren(parentId: string) {
    return structuredClone([...this.agents.values()].filter((a) => a.parentId === parentId));
  }

  async addEvents(events: AgentEvent[]) {
    this.events.push(...structuredClone(events));
    this.prune();
    this.save();
  }
  async listEvents(agentId: string, limit: number, range?: { from: string; to: string }) {
    return structuredClone(
      this.events
        .filter((e) => e.agentId === agentId && (!range || (e.at >= range.from && e.at <= range.to)))
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, limit),
    );
  }

  async listReportingEvents(since: string, opts: { breakdowns?: boolean } = {}): Promise<ReportingEvent[]> {
    return structuredClone(
      this.events
        .filter((e) => e.at >= since && isReportingEvent(e))
        .map(({ breakdown, ...e }) => ({ ...e, effort: breakdown?.find((b) => b.effort)?.effort ?? null, ...(opts.breakdowns ? { breakdown } : {}) })),
    );
  }
  async listFinishedWork(since: string) {
    return this.events
      .filter((e) => e.type === 'result' && e.result && e.at >= since)
      .map((e) => ({ id: e.id, agentId: e.agentId, at: e.at, story: e.story ?? null, title: e.result!.title }));
  }
  async listUsageEvents(sessions: string[], since: string): Promise<UsageEvent[]> {
    return this.events
      .filter((e) => e.at >= since && e.usage?.length && ofSessions(e.agentId, sessions))
      .map((e) => structuredClone({ agentId: e.agentId, at: e.at, usage: e.usage!, ...(e.loop ? { loop: e.loop } : {}) }));
  }

  async listWorkEvents(since: string): Promise<WorkEvent[]> {
    return this.events
      .filter((e) => e.at >= since)
      .flatMap((e): WorkEvent[] => {
        const of = { agentId: e.agentId, at: e.at, story: e.story ?? null };
        const out: WorkEvent[] = [];
        if (e.type === 'turn' && e.turn) {
          const { startedAt, endedAt, outcome, prompt, engines } = e.turn;
          out.push({ ...of, type: 'turn', startedAt, endedAt, outcome, prompt: prompt?.slice(0, 400) ?? null, ...(engines ? { engines } : {}) });
        }
        if (e.type === 'result') out.push({ ...of, type: 'result', title: e.result?.title ?? null });
        if (e.usage?.length) out.push({ ...of, type: 'usage', tokens: e.usage.reduce((sum, u) => sum + totalTokens(u), 0) });
        return out;
      });
  }

  async listResultEvents(sessions: string[], since: string): Promise<ResultEvent[]> {
    return this.events
      .filter((e) => e.at >= since && e.type === 'result' && ofSessions(e.agentId, sessions))
      .map((e) => ({ agentId: e.agentId, at: e.at, ...(e.loop ? { loop: e.loop } : {}) }));
  }

  async getAlert(id: string) {
    return structuredClone(this.alerts.get(id) ?? null);
  }
  async listAlerts() {
    return structuredClone([...this.alerts.values()]);
  }
  async putAlert(subscription: AlertSubscription) {
    this.alerts.set(subscription.id, structuredClone(subscription));
    this.save();
  }
  async deleteAlert(id: string) {
    this.alerts.delete(id);
    this.save();
  }

  async getMessage(machine: string, id: string) {
    return structuredClone(this.messages.find((m) => m.machine === machine && m.id === id) ?? null);
  }
  async getMessages(ids: string[]) {
    const want = new Set(ids);
    return structuredClone(this.messages.filter((m) => want.has(m.id)));
  }
  async putMessage(message: AgentMessage) {
    this.messages = [...this.messages.filter((m) => m.id !== message.id), structuredClone(message)];
    this.prune();
    this.save();
  }
  async listMessages(machine: string, f: MessageFilter) {
    return structuredClone(
      this.messages
        .filter((m) => m.machine === machine && (!f.agentId || m.agentId === f.agentId) && (!f.status || m.status === f.status))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, f.limit),
    );
  }

  async getFeedback(id: string) {
    const f = this.feedback.get(id);
    return f ? feedbackFromStored(structuredClone(f)) : null;
  }
  async putFeedback(feedback: Feedback) {
    this.feedback.set(feedback.id, structuredClone(feedback));
    this.prune();
    this.save();
  }
  async deleteFeedback(id: string) {
    this.feedback.delete(id);
    this.save();
  }
  async listFeedback(since: string) {
    return structuredClone(
      [...this.feedback.values()]
        .map(feedbackFromStored)
        .filter((f) => !FEEDBACK_DONE_STATUSES.includes(f.status) || f.updatedAt >= since)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    );
  }
  async listFeedbackFor(keyName: string) {
    return structuredClone(
      [...this.feedback.values()]
        .map(feedbackFromStored)
        .filter((f) => f.keyName === keyName && !FEEDBACK_DONE_STATUSES.includes(f.status))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    );
  }

  async listOwnerNotes() {
    return structuredClone(
      [...this.feedback.values()]
        .map(feedbackFromStored)
        .filter(isOwnerNote)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    );
  }
  async listFeedbackMentioning(text: string, limit: number) {
    return structuredClone(
      [...this.feedback.values()]
        .map(feedbackFromStored)
        .filter((f) => f.body?.includes(text))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit),
    );
  }
  async listFeedbackAbout(project: string, key: string, limit: number) {
    const p = project.trim().toLowerCase();
    const k = key.trim().toLowerCase();
    const isTask = (t: { project: string; key: string }) => t.project.toLowerCase() === p && t.key.toLowerCase() === k;
    return structuredClone(
      [...this.feedback.values()]
        .map(feedbackFromStored)
        .filter((f) => f.tasks?.some(isTask) || (f.holds && isTask(f.holds)) || (f.project?.toLowerCase() === p && `${f.title}\n${f.body ?? ''}`.toLowerCase().includes(k)))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit),
    );
  }

  async getPerfSession(id: string) {
    return structuredClone(this.perfSessions.get(id) ?? null);
  }
  async putPerfSession(session: PerfSession) {
    this.perfSessions.set(session.id, structuredClone(session));
    this.save();
  }
  async listPerfSessions(since: string, limit: number) {
    return structuredClone(
      [...this.perfSessions.values()]
        .filter((p) => p.lastSeen >= since)
        .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
        .slice(0, limit),
    );
  }
  async listPerfHardware(since: string) {
    return (await this.listPerfSessions(since, Number.MAX_SAFE_INTEGER)).map(({ machine, cpu, gpu, ramMb }) => ({ machine, cpu, gpu, ramMb }));
  }
  async addPerfSamples(samples: PerfSample[]) {
    const added: PerfSample[] = [];
    for (const sample of samples) {
      if (this.perfSamples.has(sample.id)) continue;
      this.perfSamples.set(sample.id, structuredClone(sample));
      added.push(sample);
    }
    this.prune();
    this.save();
    return added;
  }
  async listPerfSamples(sessionId: string, limit: number) {
    return structuredClone(
      [...this.perfSamples.values()]
        .filter((p) => p.sessionId === sessionId)
        .sort((a, b) => a.t - b.t)
        .slice(-limit),
    );
  }

  async getTask(id: string) {
    return structuredClone(this.tasks.get(id) ?? null);
  }
  async getTaskCommits(id: string) {
    return structuredClone(this.taskCommits.get(id) ?? null);
  }
  async putTaskCommits(doc: TaskCommitsDoc) {
    this.taskCommits.set(doc.id, structuredClone(doc));
    this.save();
  }
  async addTask(task: Task) {
    if (this.tasks.has(task.id)) return false;
    await this.putTask(task);
    return true;
  }
  async putTask(task: Task) {
    this.tasks.set(task.id, structuredClone(task));
    this.save();
  }
  async listTasks(limit: number) {
    const list = [...this.tasks.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
    return list.map(({ body: _body, history: _history, comments: _comments, media: _media, ...summary }): TaskSummary => structuredClone(summary));
  }
  async getTaskSummaries(ids: string[]) {
    const wanted = new Set(ids);
    return (await this.listTasks(Number.MAX_SAFE_INTEGER)).filter((t) => wanted.has(t.id));
  }
  async listUrgentTasks() {
    const open = new Set(['new', 'doing', 'blocked']);
    return (await this.listTasks(Number.MAX_SAFE_INTEGER)).filter((t) => (t.priority === 'high' || t.priority === 'extra-high') && open.has(t.status));
  }
  async listTaskSteps(since: string) {
    return [...this.tasks.values()].filter((t) => t.updatedAt >= since).map((t): TaskSteps => ({ id: t.id, steps: t.history.map(({ at, status }) => ({ at, status })) }));
  }
  async listTaskTexts() {
    return [...this.tasks.values()].map(({ id, project, key, title, body, agentName, createdAt, group, note }): TaskText => ({ id, project, key, title, body, agentName, createdAt, group, note }));
  }
  async deleteTask(id: string) {
    this.tasks.delete(id);
    this.save();
  }

  async getTaskProject(id: string) {
    return structuredClone(this.taskProjects.get(id) ?? null);
  }
  async putTaskProject(project: TaskProject) {
    this.taskProjects.set(project.id, structuredClone(project));
    this.save();
  }
  async updateTaskProject(id: string, change: (current: TaskProject) => TaskProject | null) {
    const current = this.taskProjects.get(id);
    const next = current ? change(structuredClone(current)) : null;
    if (next) await this.putTaskProject(next);
    return next;
  }
  async listTaskProjects() {
    return structuredClone([...this.taskProjects.values()]);
  }

  async getLoop(id: string) {
    return structuredClone(this.loops.get(id) ?? null);
  }
  async putLoop(loop: Loop) {
    this.loops.set(loop.id, structuredClone(loop));
    this.save();
  }
  async listLoops(limit: number) {
    return structuredClone([...this.loops.values()].slice(0, limit));
  }
  async listRunEngines() {
    return [...this.loops.values()].flatMap((l) => l.runs).flatMap(({ agentId, startedAt, engines }) => (engines?.length ? [{ agentId, startedAt, engines }] : []));
  }
  async deleteLoop(id: string) {
    this.loops.delete(id);
    this.save();
  }

  async getRelease(id: string) {
    return structuredClone(this.releases.get(id) ?? null);
  }
  async putRelease(release: Release) {
    this.releases.set(release.id, structuredClone(release));
    this.save();
  }
  async listReleases(limit: number) {
    return structuredClone([...this.releases.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit));
  }
  async deleteRelease(id: string) {
    this.releases.delete(id);
    this.save();
  }

  async putMachine(record: MachineRecord) {
    this.machines.set(machineKey(record), structuredClone(record));
    this.save();
  }
  async listMachines() {
    return structuredClone([...this.machines.values()]);
  }

  async getUpdateRequest() {
    return structuredClone(this.updateRequest);
  }
  async putUpdateRequest(request: AgentctlUpdateRequest) {
    this.updateRequest = structuredClone(request);
    this.save();
  }

  async getClaudeReleases() {
    return structuredClone(this.claudeReleases);
  }
  async putClaudeReleases(info: ClaudeReleaseInfo) {
    this.claudeReleases = structuredClone(info);
    this.save();
  }
  async getClaudeCodeUpdateRequest() {
    return structuredClone(this.claudeCodeUpdateRequest);
  }
  async putClaudeCodeUpdateRequest(request: ClaudeCodeUpdateRequest) {
    this.claudeCodeUpdateRequest = structuredClone(request);
    this.save();
  }

  async putLockJob(job: LockJob) {
    this.lockJobs.set(job.id, structuredClone(job));
    // Kept as long as the history in Azure keeps them.
    const cutoff = new Date(this.now().getTime() - LOCK_HISTORY_DAYS * 86_400_000).toISOString();
    for (const [id, j] of this.lockJobs) if (j.queuedAt < cutoff) this.lockJobs.delete(id);
    this.save();
  }
  async listLockJobs(since: string) {
    return structuredClone([...this.lockJobs.values()].filter((j) => j.queuedAt >= since));
  }

  async putTestRuns(runs: TestRun[]) {
    for (const run of runs) this.testRuns.set(run.id, structuredClone(run));
    this.save();
  }
  async listTestRuns(since: string, limit: number) {
    return structuredClone(
      [...this.testRuns.values()]
        .filter((t) => t.at >= since)
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, limit),
    );
  }

  async getJevSettings() {
    return structuredClone(this.jevSettings);
  }
  async putJevSettings(settings: JevSettings) {
    this.jevSettings = structuredClone(settings);
    this.save();
  }
  async putJevRuns(runs: JevRun[]) {
    for (const run of runs) this.jevRuns.set(run.id, structuredClone(run));
    this.save();
  }
  async listJevRuns(since: string, limit: number) {
    return structuredClone(
      [...this.jevRuns.values()]
        .filter((r) => r.at >= since)
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, limit),
    );
  }

  async putTestLog(id: string, log: string) {
    this.testLogs.set(id, log);
    this.save();
  }
  async getTestLog(id: string) {
    return this.testLogs.get(id) ?? null;
  }
  async listTestCases(project: string | null) {
    return [...this.testCases.values()]
      .filter((c) => project === null || c.project === project)
      .map(({ source: _source, ...rest }) => structuredClone(rest));
  }
  async getTestCase(id: string) {
    const c = this.testCases.get(id);
    return c ? structuredClone(c) : null;
  }
  async putTestCases(cases: TestCase[]) {
    for (const c of cases) this.testCases.set(c.id, structuredClone(c));
    this.save();
  }
  async deleteTestCases(ids: string[]) {
    for (const id of ids) this.testCases.delete(id);
    this.save();
  }

  async listBottleneckReports() {
    return structuredClone([...this.bottlenecks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }
  async putBottleneckReport(report: BottleneckReport) {
    this.bottlenecks.set(report.id, structuredClone(report));
    this.save();
  }
  async deleteBottleneckReport(id: string) {
    this.bottlenecks.delete(id);
    this.save();
  }

  async putConnectorInventory(inv: ConnectorInventory) {
    this.connectorInventories.set(inv.id, structuredClone(inv));
    this.save();
  }
  async listConnectorInventories() {
    return structuredClone([...this.connectorInventories.values()]);
  }
  async getConnectorUseDays(ids: string[]) {
    return structuredClone(ids.map((id) => this.connectorUse.get(id)).filter((d): d is ConnectorUseDay => Boolean(d)));
  }
  async putConnectorUseDays(days: ConnectorUseDay[]) {
    for (const d of days) this.connectorUse.set(d.id, structuredClone(d));
    this.save();
  }
  async listConnectorUse(since: string) {
    return structuredClone([...this.connectorUse.values()].filter((d) => d.day >= since));
  }
  async listArtifacts() {
    return structuredClone([...this.artifacts.values()]);
  }
  async putArtifact(artifact: Artifact) {
    this.artifacts.set(artifact.id, structuredClone(artifact));
    this.save();
  }
  async listConnectorNotes() {
    return structuredClone([...this.connectorNotes.values()]);
  }
  async putConnectorNote(note: ConnectorNote) {
    this.connectorNotes.set(note.id, structuredClone(note));
    this.save();
  }

  async getConnectorInstall(id: string) {
    return structuredClone(this.connectorInstalls.get(id) ?? null);
  }
  async putConnectorInstall(install: ConnectorInstall) {
    this.connectorInstalls.set(install.id, structuredClone(install));
    this.save();
  }
  async listConnectorInstalls(since: string) {
    return structuredClone([...this.connectorInstalls.values()].filter((i) => i.createdAt >= since));
  }

  async getCrash(id: string) {
    return structuredClone(this.crashes.get(id) ?? null);
  }
  async putCrash(crash: CrashRecord) {
    this.crashes.set(crash.id, structuredClone(crash));
    this.save();
  }
  async listCrashes(since: string, limit: number) {
    return structuredClone(
      [...this.crashes.values()]
        .filter((c) => c.at >= since)
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, limit),
    );
  }

  async getMachineNames() {
    return { ...this.machineNames };
  }
  async putMachineNames(names: Record<string, string>) {
    this.machineNames = { ...names };
    this.save();
  }
  async getLockLabels() {
    return this.lockLabels.map((l) => ({ ...l }));
  }
  async putLockLabels(labels: LockLabel[]) {
    this.lockLabels = labels.map((l) => ({ ...l }));
    this.save();
  }
  async getCalendarEvent(id: string) {
    const e = this.calendar.get(id);
    return e ? structuredClone(e) : null;
  }
  async putCalendarEvent(event: CalendarEvent) {
    this.calendar.set(event.id, structuredClone(event));
    this.save();
  }
  async getRetro(id: string) {
    return structuredClone(this.retros.get(id) ?? null);
  }
  async putRetro(retro: Retro) {
    this.retros.set(retro.id, structuredClone(retro));
    this.save();
  }
  async listRetros(since: string) {
    return structuredClone([...this.retros.values()].filter((r) => r.day >= since));
  }
  async getRetroThemes(id: string) {
    return structuredClone(this.retroThemes.get(id) ?? null);
  }
  async putRetroThemes(themes: RetroThemes) {
    this.retroThemes.set(themes.id, structuredClone(themes));
    this.save();
  }
  async listRetroThemes(since: string) {
    return structuredClone([...this.retroThemes.values()].filter((t) => t.day >= since));
  }
  async listCalendarEvents() {
    return structuredClone([...this.calendar.values()]);
  }
  async getAsset(id: string) {
    const a = this.assets.get(id);
    return a ? structuredClone(a) : null;
  }
  async putAsset(asset: Asset) {
    this.assets.set(asset.id, structuredClone(asset));
    this.save();
  }
  async deleteAsset(id: string) {
    this.assets.delete(id);
    this.save();
  }
  async listAssets() {
    return structuredClone([...this.assets.values()]);
  }
  async getAssetStorage() {
    return this.assetStorage ? structuredClone(this.assetStorage) : null;
  }
  async putAssetStorage(record: AssetStorageRecord) {
    this.assetStorage = structuredClone(record);
    this.save();
  }
  async getProjectSettings() {
    return structuredClone(this.projectSettings);
  }
  async putProjectSettings(records: ProjectSettingsRecord[]) {
    this.projectSettings = structuredClone(records);
    this.save();
  }
  async getEpicRecords() {
    return structuredClone(this.epic);
  }
  async putEpicRecords(records: EpicRecord[]) {
    this.epic = structuredClone(records);
    this.save();
  }
  async getYouTube() {
    return structuredClone(this.youtube);
  }
  async putYouTube(record: YouTubeRecord) {
    this.youtube = structuredClone(record);
    this.save();
  }
  async getSteamDoc<T>(name: string) {
    return this.getYouTubeDoc<T>(`steam:${name}`);
  }
  async putSteamDoc(name: string, value: unknown) {
    await this.putYouTubeDoc(`steam:${name}`, value);
  }
  async getYouTubeDoc<T>(name: string) {
    return structuredClone((this.youtubeDocs[name] as T | undefined) ?? null);
  }
  async putYouTubeDoc(name: string, value: unknown) {
    this.youtubeDocs[name] = structuredClone(value);
    this.save();
  }
  async deleteYouTubeDoc(name: string) {
    delete this.youtubeDocs[name];
    this.save();
  }
  async getSteamRecords() {
    return structuredClone(this.steam);
  }
  async putSteamRecords(records: SteamRecord[]) {
    this.steam = structuredClone(records);
    this.save();
  }
  async getReleaseSettings() {
    return structuredClone(this.releaseSettings);
  }
  async putReleaseSettings(records: ReleaseSettingsRecord[]) {
    this.releaseSettings = structuredClone(records);
    this.save();
  }
  async getTaskStarts() {
    return structuredClone(this.taskStarts);
  }
  async putTaskStarts(starts: TaskStart[]) {
    this.taskStarts = structuredClone(starts);
    this.save();
  }
  async getLoopDrafts() {
    return structuredClone(this.loopDrafts);
  }
  async putLoopDrafts(drafts: LoopDraft[]) {
    this.loopDrafts = structuredClone(drafts);
    this.save();
  }
  async getChatKey() {
    return this.chatKey ? structuredClone(this.chatKey) : null;
  }
  async putChatKey(record: import('@agent-manager-delux/shared').ChatKeyRecord | null) {
    this.chatKey = record ? structuredClone(record) : null;
    this.save();
  }
  async getChatSettings() {
    return this.chatSettings ? structuredClone(this.chatSettings) : null;
  }
  async putChatSettings(settings: import('@agent-manager-delux/shared').ChatSettings) {
    this.chatSettings = structuredClone(settings);
    this.save();
  }
  async getSubscriptions() {
    return this.subscriptions ? structuredClone(this.subscriptions) : null;
  }
  async putSubscriptions(record: SubscriptionsRecord) {
    this.subscriptions = structuredClone(record);
    this.save();
  }
  async getSubscriptionUsage() {
    return structuredClone(this.subscriptionUsage);
  }
  async putSubscriptionUsage(usage: SubscriptionUsage[]) {
    this.subscriptionUsage = structuredClone(usage);
    this.save();
  }
  async getSubscriptionHistory() {
    return structuredClone(this.subscriptionHistory);
  }
  async putSubscriptionHistory(history: SubscriptionHistory[]) {
    this.subscriptionHistory = structuredClone(history);
    this.save();
  }
  async getSignIns() {
    return structuredClone(this.signIns);
  }
  async putSignIns(requests: SignInRequest[]) {
    this.signIns = structuredClone(requests);
    this.save();
  }
  async getPings() {
    return structuredClone(this.pings);
  }
  async putPings(pings: PingRequest[]) {
    this.pings = structuredClone(pings);
    this.save();
  }
}

function machineKey(m: Pick<MachineRecord, 'machine' | 'kind'>): string {
  return `${m.kind}:${m.machine}`;
}


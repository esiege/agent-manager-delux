import {
  PERF_MAX_DAYS,
  PERF_SAMPLE_DAYS,
  REPORTING_MAX_DAYS,
  type Agent,
  type AgentEvent,
  type AgentKind,
  type AgentctlUpdateRequest,
  type CrashRecord,
  type BottleneckReport,
  type TestCase,
  type ConnectorInventory,
  type Artifact,
  type ConnectorNote,
  type ConnectorInstall,
  type ConnectorUseDay,
  type TestRun,
  type JevRun,
  type JevSettings,
  type AgentMessage,
  type AlertSubscription,
  type Asset,
  type CalendarEvent,
  type Retro,
  type RetroThemes,
  type Feedback,
  type KeyScope,
  type LockJob,
  type LockLabel,
  type Loop,
  type LoopRun,
  type MachineKey,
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
  type MessageStatus,
  type PerfSample,
  type PerfSession,
  type Release,
  type Task,
  type TaskCommitsDoc,
  type TaskProject,
  type TaskStep,
  type TaskSummary,
  type TurnOutcome,
  type RunEngine,
} from '@agent-manager-delux/shared';

/** A machine key as stored: the key's metadata plus a SHA-256 hash of the secret. */
export interface StoredKey extends Omit<MachineKey, 'scope'> {
  /** Missing on keys made before scopes existed: those do everything. */
  scope?: KeyScope;
  hash: string;
}

/** A task's words, as Store.listTaskTexts gives them: for feedback links and searches. */
export type TaskText = Pick<Task, 'id' | 'project' | 'key' | 'title' | 'body' | 'agentName' | 'createdAt' | 'group' | 'note'>;

export interface MessageFilter {
  agentId?: string;
  status?: MessageStatus;
  limit: number;
}

/** Events older than this are dropped (Non-functional: Retention). */
export const RETENTION_DAYS = 30;

/**
 * What the Reporting tab reads is kept longer: turns, finished work and token usage are small,
 * and a year of them is what makes the report worth having.
 */
export const REPORTING_RETENTION_DAYS = REPORTING_MAX_DAYS;

/** Events the Reporting tab reads. */
export function isReportingEvent(e: AgentEvent): boolean {
  return e.type === 'turn' || e.type === 'result' || Boolean(e.usage?.length) || Boolean(e.managerUsage);
}

/** A report's tokens, as listUsageEvents gives them. */
export type UsageEvent = Pick<AgentEvent, 'agentId' | 'at' | 'loop'> & { usage: NonNullable<AgentEvent['usage']> };

/** A report of finished work, for counting it on the loop run it came in or after. */
export type ResultEvent = Pick<AgentEvent, 'agentId' | 'at' | 'loop'>;

/**
 * A request (turn), a report of finished work, or tokens used, as listWorkEvents gives them: who,
 * when, the story then, and the request's span or the report's title. For counting what each task took.
 */
export interface WorkEvent {
  agentId: string;
  /** "usage" is the tokens a report carried, in an entry of its own whatever else the report was. */
  type: 'turn' | 'result' | 'usage';
  at: string;
  story: string | null;
  /** A usage entry's: totalTokens of what was reported (no cache reads). */
  tokens?: number;
  /** A turn's. */
  startedAt?: string | null;
  endedAt?: string | null;
  outcome?: TurnOutcome | null;
  engines?: RunEngine[];
  /** The start of its prompt, to tell a correction. */
  prompt?: string | null;
  /** A report's. */
  title?: string | null;
}

/** What a loop's run ran at, as listRunEngines gives it. */
export type RunEngines = Pick<LoopRun, 'agentId' | 'startedAt'> & { engines: RunEngine[] };

/** When a task went to each status, oldest first, as listTaskSteps gives it. */
export interface TaskSteps {
  id: string;
  steps: Pick<TaskStep, 'at' | 'status'>[];
}

/** Whether an agent is one of these sessions or a sub-agent of one ("<session>/<sub-agent>"). */
export function ofSessions(agentId: string, sessions: readonly string[]): boolean {
  return sessions.some((s) => agentId === s || agentId.startsWith(`${s}/`));
}

/** Messages to agents are kept a day: long enough to see what happened to them, no longer. */
export const MESSAGE_RETENTION_SECONDS = 86_400;

/**
 * Feedback requests are kept this long after their last change, open or not. Their files are
 * deleted on the same schedule (infra/main.bicep sets a lifecycle rule on the blob container).
 */
export const FEEDBACK_RETENTION_DAYS = 90;
export const FEEDBACK_RETENTION_SECONDS = FEEDBACK_RETENTION_DAYS * 86_400;

/** Performance sessions are small and carry their totals; samples are the bulk. Counted from the last write. */
export const PERF_SESSION_RETENTION_SECONDS = PERF_MAX_DAYS * 86_400;
export const PERF_SAMPLE_RETENTION_SECONDS = PERF_SAMPLE_DAYS * 86_400;
/** Crashes are kept as long as the sessions they belong to. */
export const CRASH_RETENTION_SECONDS = PERF_MAX_DAYS * 86_400;

/** An event as reports read it, with the effort its tokens ran at. */
export type ReportingEvent = Pick<
  AgentEvent,
  'id' | 'agentId' | 'type' | 'at' | 'story' | 'workType' | 'turn' | 'result' | 'usage' | 'managerUsage' | 'loop' | 'breakdown'
> & { effort?: string | null };

/** Where documents name a project, for renaming one (handlers/projectNames.ts). Named as in Cosmos. */
export const PROJECT_CONTAINERS = [
  'tasks', 'loops', 'releases', 'assets', 'blockers', 'agents', 'taskProjects', 'artifacts', 'testRuns', 'testCases', 'perfSessions', 'crashes',
  'connectorInventories', 'connectorUse', 'connectorInstalls', 'lockJobs', 'retros', 'retroThemes', 'calendar', 'jevRuns', 'bottlenecks', 'messages', 'alerts', 'settings',
] as const;
export type ProjectContainer = (typeof PROJECT_CONTAINERS)[number];
/** Containers whose documents name projects anywhere in them: read whole. The others have it in one field. */
export const PROJECT_ANYWHERE: readonly ProjectContainer[] = ['blockers', 'taskProjects', 'calendar', 'bottlenecks', 'messages', 'alerts', 'settings'];
export const projectFieldOf = (c: ProjectContainer): 'project' | 'game' => (c === 'perfSessions' || c === 'crashes' ? 'game' : 'project');
/** A document as stored, with the version it was read at. */
export type ProjectDoc = Record<string, unknown> & { id: string };
export interface ProjectMention {
  name: string;
  at: string | null;
  machine: string | null;
}

export interface Store {
  /** Names projects were renamed from, and a rename under way. */
  getProjectNames(): Promise<import('@agent-manager-delux/shared').ProjectNamesRecord | null>;
  putProjectNames(record: import('@agent-manager-delux/shared').ProjectNamesRecord): Promise<void>;
  /** The container's documents of this project, whatever the case; every document where they name it anywhere (PROJECT_ANYWHERE). `fields`: only these. */
  findProjectDocs(container: ProjectContainer, project: string, fields?: readonly string[]): Promise<ProjectDoc[]>;
  getProjectDoc(container: ProjectContainer, id: string): Promise<ProjectDoc | null>;
  /** The project each document is of, where it has one. */
  listProjectMentions(container: ProjectContainer): Promise<ProjectMention[]>;
  /** Stores a document read with findProjectDocs, under its id; false when it changed since it was read, and is left. */
  saveProjectDoc(container: ProjectContainer, doc: ProjectDoc): Promise<boolean>;
  /** Stores a new document; false when there's one with its id. */
  addProjectDoc(container: ProjectContainer, doc: ProjectDoc): Promise<boolean>;
  /** Deletes a document read with findProjectDocs; false when it changed since, and is left. */
  deleteProjectDoc(container: ProjectContainer, doc: ProjectDoc): Promise<boolean>;
  deleteTaskCommits(id: string): Promise<void>;

  getKey(id: string): Promise<StoredKey | null>;
  listKeys(): Promise<StoredKey[]>;
  putKey(key: StoredKey): Promise<void>;

  getAgent(id: string): Promise<Agent | null>;
  putAgent(agent: Agent): Promise<void>;
  /** Agents whose lastSeen is at or after `since` (ISO time). */
  listAgentsSeenSince(since: string): Promise<Agent[]>;
  /** A PC's agents of a kind. In Cosmos: those seen in the last month, or not stopped. */
  listAgentsOn(machine: string, kind: AgentKind): Promise<Agent[]>;
  listChildren(parentId: string): Promise<Agent[]>;

  addEvents(events: AgentEvent[]): Promise<void>;
  /** Newest first; with `range`, only those with `at` from `range.from` to `range.to`, both included. */
  listEvents(agentId: string, limit: number, range?: { from: string; to: string }): Promise<AgentEvent[]>;
  /**
   * Every agent's reporting events (isReportingEvent) at or after `since`, in no order: only what
   * reports are made from. The breakdowns of their tokens are big, so they come only when asked for.
   */
  listReportingEvents(since: string, opts?: { breakdowns?: boolean }): Promise<ReportingEvent[]>;
  /**
   * The reports with tokens at or after `since` of these sessions and their sub-agents (ids that
   * start with "<session>/"), in no order: only who, when, the tokens and the loop.
   */
  listUsageEvents(sessions: string[], since: string): Promise<UsageEvent[]>;
  /** The reports of finished work by these sessions and their sub-agents since then. */
  listResultEvents(sessions: string[], since: string): Promise<ResultEvent[]>;
  /** Every agent's reports of finished work at or after `since`, in no order: whose, when, the story and the title. */
  listFinishedWork(since: string): Promise<FinishedWork[]>;
  /** Every agent's requests and reports of finished work at or after `since`, in no order. */
  listWorkEvents(since: string): Promise<WorkEvent[]>;
  /** The status changes of every task changed at or after `since`. */
  listTaskSteps(since: string): Promise<TaskSteps[]>;
  /** Every loop's runs that say what they ran at: only that much of them, since loops are big. */
  listRunEngines(): Promise<RunEngines[]>;

  getAlert(id: string): Promise<AlertSubscription | null>;
  listAlerts(): Promise<AlertSubscription[]>;
  putAlert(subscription: AlertSubscription): Promise<void>;
  deleteAlert(id: string): Promise<void>;

  getMessage(machine: string, id: string): Promise<AgentMessage | null>;
  /** Several messages by id in one read; ids that aren't found are left out. */
  getMessages(ids: string[]): Promise<AgentMessage[]>;
  putMessage(message: AgentMessage): Promise<void>;
  /** The messages for agents on one machine, newest first. */
  listMessages(machine: string, filter: MessageFilter): Promise<AgentMessage[]>;

  /** Requests stored as blockers, before feedback, come back as Feedback (feedbackFromStored). */
  getFeedback(id: string): Promise<Feedback | null>;
  putFeedback(feedback: Feedback): Promise<void>;
  /** Gone for good: a playtest note the owner took back. Its files are the caller's to delete. */
  deleteFeedback(id: string): Promise<void>;
  /** Requests not closed or followed up, and those changed at or after `since`, newest first. */
  listFeedback(since: string): Promise<Feedback[]>;
  /** One machine key's requests that aren't closed or followed up, newest first. */
  listFeedbackFor(keyName: string): Promise<Feedback[]>;
  /** Every playtest note (a request with a release) and comment on an artifact, whatever its status or age, oldest first. */
  listOwnerNotes(): Promise<Feedback[]>;
  /**
   * Requests that may have to do with a task, whatever their status, newest first, at most `limit`:
   * filed as it, holding it, or of its project with its key somewhere in the title or text ("T-1"
   * is in "T-12" too: taskFeedbackWhy decides).
   */
  listFeedbackAbout(project: string, key: string, limit: number): Promise<Feedback[]>;
  /** Requests whose text contains `text`, whatever their status, newest first. */
  listFeedbackMentioning(text: string, limit: number): Promise<Feedback[]>;

  getPerfSession(id: string): Promise<PerfSession | null>;
  putPerfSession(session: PerfSession): Promise<void>;
  /** Sessions whose lastSeen is at or after `since`, newest first. */
  listPerfSessions(since: string, limit: number): Promise<PerfSession[]>;
  /** The machine and hardware of every session whose lastSeen is at or after `since`, newest first. */
  listPerfHardware(since: string): Promise<MachineHardware[]>;
  /** Stores the samples that aren't stored yet (by id) and returns those. */
  addPerfSamples(samples: PerfSample[]): Promise<PerfSample[]>;
  /** The session's latest `limit` samples, oldest first. */
  listPerfSamples(sessionId: string, limit: number): Promise<PerfSample[]>;

  getRelease(id: string): Promise<Release | null>;
  putRelease(release: Release): Promise<void>;
  /** Newest first (by when it was first sent). */
  listReleases(limit: number): Promise<Release[]>;
  deleteRelease(id: string): Promise<void>;

  getTask(id: string): Promise<Task | null>;
  putTask(task: Task): Promise<void>;
  /** Stores a new task; false, and nothing stored, when there's one with its id already. */
  addTask(task: Task): Promise<boolean>;
  /** Every project's tasks without their body and history, latest change first. */
  listTasks(limit: number): Promise<TaskSummary[]>;
  /** These tasks (by id), without their body and history; ids with no task are left out. */
  getTaskSummaries(ids: string[]): Promise<TaskSummary[]>;
  /** Every project's open tasks (New, In progress, Blocked) whose priority is High or Extra high, without their body and history. */
  listUrgentTasks(): Promise<TaskSummary[]>;
  /** Every task's key, title and description, to find what they cite. */
  listTaskTexts(): Promise<TaskText[]>;
  deleteTask(id: string): Promise<void>;

  /** A task's commits (every one whose subject names it), under the task's id. */
  getTaskCommits(id: string): Promise<TaskCommitsDoc | null>;
  putTaskCommits(doc: TaskCommitsDoc): Promise<void>;

  /** Each project's comments and reviews on the Tasks tab, one document per project. */
  getTaskProject(id: string): Promise<TaskProject | null>;
  putTaskProject(project: TaskProject): Promise<void>;
  /**
   * Changes the document as it is now, so a save going on at the same time isn't written over: `change` runs again
   * when another got in first, so it must do nothing else. It returns null to change nothing. Resolves to what was saved, or null.
   */
  updateTaskProject(id: string, change: (current: TaskProject) => TaskProject | null): Promise<TaskProject | null>;
  listTaskProjects(): Promise<TaskProject[]>;

  getLoop(id: string): Promise<Loop | null>;
  putLoop(loop: Loop): Promise<void>;
  listLoops(limit: number): Promise<Loop[]>;
  deleteLoop(id: string): Promise<void>;

  /** Each PC's agentctl, from its latest heartbeat. One record per machine name and kind. */
  putMachine(record: MachineRecord): Promise<void>;
  listMachines(): Promise<MachineRecord[]>;

  /** The owner's latest "Auto-update all PCs", or null. */
  getUpdateRequest(): Promise<AgentctlUpdateRequest | null>;
  putUpdateRequest(request: AgentctlUpdateRequest): Promise<void>;

  /** What was last read of Claude Code's releases (claudeReleases.ts), or null. */
  getClaudeReleases(): Promise<import('@agent-manager-delux/shared').ClaudeReleaseInfo | null>;
  putClaudeReleases(info: import('@agent-manager-delux/shared').ClaudeReleaseInfo): Promise<void>;
  /** The owner's latest "Update Claude Code on all PCs", or null. */
  getClaudeCodeUpdateRequest(): Promise<import('@agent-manager-delux/shared').ClaudeCodeUpdateRequest | null>;
  putClaudeCodeUpdateRequest(request: import('@agent-manager-delux/shared').ClaudeCodeUpdateRequest): Promise<void>;

  /** A loop job as the lock history keeps it (LOCK_HISTORY_DAYS), written as it's queued, runs and ends. */
  putLockJob(job: LockJob): Promise<void>;
  /** Jobs queued at or after `since`, in no order. */
  listLockJobs(since: string): Promise<LockJob[]>;

  /** Shutdowns and other events (calendar.ts), in no order. */
  getCalendarEvent(id: string): Promise<CalendarEvent | null>;
  putCalendarEvent(event: CalendarEvent): Promise<void>;
  listCalendarEvents(): Promise<CalendarEvent[]>;
  /** The Retro tab's days, one per loop and day; `since` is a YYYY-MM-DD, in no order. */
  getRetro(id: string): Promise<Retro | null>;
  putRetro(retro: Retro): Promise<void>;
  listRetros(since: string): Promise<Retro[]>;
  /** The lead's themes over a round of retros; `since` as above. */
  getRetroThemes(id: string): Promise<RetroThemes | null>;
  putRetroThemes(themes: RetroThemes): Promise<void>;
  listRetroThemes(since: string): Promise<RetroThemes[]>;

  /** The Assets tab's entries (assets.ts), in no order; the files are in the asset media store. */
  getAsset(id: string): Promise<Asset | null>;
  putAsset(asset: Asset): Promise<void>;
  deleteAsset(id: string): Promise<void>;
  listAssets(): Promise<Asset[]>;
  /** Where asset files go, and the Google Drive sign-in (assetStorage.ts); null until set. */
  getAssetStorage(): Promise<AssetStorageRecord | null>;
  putAssetStorage(record: AssetStorageRecord): Promise<void>;

  /** The Tests tab's runs (testRuns.ts), each under its own id: putting one again replaces it. */
  putTestRuns(runs: TestRun[]): Promise<void>;
  /** Runs whose `at` is at or after `since`, newest first. */
  listTestRuns(since: string, limit: number): Promise<TestRun[]>;
  /** Which functions Jev has (jev.ts); null until a switch is used. */
  getJevSettings(): Promise<JevSettings | null>;
  putJevSettings(settings: JevSettings): Promise<void>;
  putJevRuns(runs: JevRun[]): Promise<void>;
  /** Runs whose `at` is at or after `since`, newest first. */
  listJevRuns(since: string, limit: number): Promise<JevRun[]>;
  /** A run's output, under the run's id. */
  putTestLog(id: string, log: string): Promise<void>;
  getTestLog(id: string): Promise<string | null>;
  /** The Tests tab's catalog: each test a scan found, with its source. Lists leave the source out. */
  listTestCases(project: string | null): Promise<TestCase[]>;
  getTestCase(id: string): Promise<TestCase | null>;
  putTestCases(cases: TestCase[]): Promise<void>;
  deleteTestCases(ids: string[]): Promise<void>;

  /** The Bottlenecks tab's reports, newest first. */
  listBottleneckReports(): Promise<BottleneckReport[]>;
  putBottleneckReport(report: BottleneckReport): Promise<void>;
  deleteBottleneckReport(id: string): Promise<void>;

  /** The Artifacts tab: every artifact published, kept for good. */
  listArtifacts(): Promise<Artifact[]>;
  putArtifact(artifact: Artifact): Promise<void>;

  /** The Connectors tab: each PC's inventory (and each repo's on it), replaced when it's sent again. */
  putConnectorInventory(inv: ConnectorInventory): Promise<void>;
  listConnectorInventories(): Promise<ConnectorInventory[]>;
  /** Uses per day, connector, project and PC. */
  getConnectorUseDays(ids: string[]): Promise<ConnectorUseDay[]>;
  putConnectorUseDays(days: ConnectorUseDay[]): Promise<void>;
  /** The days from `since` (YYYY-MM-DD) on. */
  listConnectorUse(since: string): Promise<ConnectorUseDay[]>;
  listConnectorNotes(): Promise<ConnectorNote[]>;
  putConnectorNote(note: ConnectorNote): Promise<void>;
  getConnectorInstall(id: string): Promise<ConnectorInstall | null>;
  putConnectorInstall(install: ConnectorInstall): Promise<void>;
  /** Installs made at or after `since`. */
  listConnectorInstalls(since: string): Promise<ConnectorInstall[]>;

  getCrash(id: string): Promise<CrashRecord | null>;
  putCrash(crash: CrashRecord): Promise<void>;
  /** Crashes whose `at` is at or after `since`, newest first. */
  listCrashes(since: string, limit: number): Promise<CrashRecord[]>;

  /** Nicknames by machine name. */
  getMachineNames(): Promise<Record<string, string>>;
  putMachineNames(names: Record<string, string>): Promise<void>;

  /** The person's names for groups of jobs on the Locks tab (locks.ts). */
  getLockLabels(): Promise<LockLabel[]>;
  putLockLabels(labels: LockLabel[]): Promise<void>;

  /** Claude Code settings by project (projectSettings.ts). */
  getProjectSettings(): Promise<ProjectSettingsRecord[]>;
  putProjectSettings(records: ProjectSettingsRecord[]): Promise<void>;

  /** Release cadence and versioning by game (releaseSettings.ts). */
  getReleaseSettings(): Promise<ReleaseSettingsRecord[]>;
  putReleaseSettings(records: ReleaseSettingsRecord[]): Promise<void>;
  /** The YouTube channel videos are uploaded to, with its sign-in (youtube.ts); null before it's connected. */
  getYouTube(): Promise<YouTubeRecord | null>;
  putYouTube(record: YouTubeRecord): Promise<void>;
  /** The YouTube batches' own documents (youtubeBatch.ts), by name. */
  getYouTubeDoc<T>(name: string): Promise<T | null>;
  putYouTubeDoc(name: string, value: unknown): Promise<void>;
  deleteYouTubeDoc(name: string): Promise<void>;
  /** Documents of the Steam uploads (steamUpload.ts) and the release instructions (releaseInstructions.ts), by name. */
  getSteamDoc<T>(name: string): Promise<T | null>;
  putSteamDoc(name: string, value: unknown): Promise<void>;
  /** Games promoted on Steam, with what waits and what went live (steam.ts). */
  getSteamRecords(): Promise<SteamRecord[]>;
  putSteamRecords(records: SteamRecord[]): Promise<void>;
  /** Games on the Epic Games Store, with the versions the owner said are live (epic.ts). */
  getEpicRecords(): Promise<EpicRecord[]>;
  putEpicRecords(records: EpicRecord[]): Promise<void>;

  /** New loops made on the Loops tab, newest first (loopDraft.ts). */
  getLoopDrafts(): Promise<LoopDraft[]>;
  /** The API key Chat tab answers in the cloud run on (handlers/chat.ts); null when none is set there. */
  getChatKey(): Promise<import('@agent-manager-delux/shared').ChatKeyRecord | null>;
  putChatKey(record: import('@agent-manager-delux/shared').ChatKeyRecord | null): Promise<void>;
  /** The Chat tab's settings (its capabilities); null when never set. */
  getChatSettings(): Promise<import('@agent-manager-delux/shared').ChatSettings | null>;
  putChatSettings(settings: import('@agent-manager-delux/shared').ChatSettings): Promise<void>;
  putLoopDrafts(drafts: LoopDraft[]): Promise<void>;
  /** Tasks started in sessions of their own, newest first (taskStart.ts). */
  getTaskStarts(): Promise<TaskStart[]>;
  putTaskStarts(starts: TaskStart[]): Promise<void>;

  /** The owner's subscriptions (subscriptions.ts); null until first saved. */
  getSubscriptions(): Promise<SubscriptionsRecord | null>;
  putSubscriptions(record: SubscriptionsRecord): Promise<void>;
  /** The latest seen of each subscription's limits. */
  getSubscriptionUsage(): Promise<SubscriptionUsage[]>;
  putSubscriptionUsage(usage: SubscriptionUsage[]): Promise<void>;
  /** Each subscription's use hour by hour. */
  getSubscriptionHistory(): Promise<SubscriptionHistory[]>;
  putSubscriptionHistory(history: SubscriptionHistory[]): Promise<void>;
  /** Sign-ins asked for from the Subscriptions tab, newest first. */
  getSignIns(): Promise<SignInRequest[]>;
  putSignIns(requests: SignInRequest[]): Promise<void>;
  /** Pings of accounts for their limits, newest first. */
  getPings(): Promise<PingRequest[]>;
  putPings(pings: PingRequest[]): Promise<void>;
}

/** The Assets tab's storage settings. Holds secrets: never sent to the page as is (AssetStorageView). */
/** A report of finished work, as a release plan counts them. */
export interface FinishedWork {
  id: string;
  agentId: string;
  at: string;
  story: string | null;
  title: string;
}

/** One connected YouTube channel and its sign-in. */
export interface YouTubeAccount {
  channel: { id: string; title: string };
  /** Encrypted (secretBox.ts). */
  refreshToken: string;
  playlists: boolean;
  email: string | null;
  connectedAt: string | null;
  error: string | null;
}

/** The owner's YouTube sign-ins: the default channel's in the fields here, the rest in `others`. Its Google client is the one in AssetStorageRecord.drive. */
export interface YouTubeRecord {
  /** The client it was made with: with another one saved, it no longer works. */
  clientId: string;
  /** Encrypted (secretBox.ts). */
  refreshToken: string | null;
  /** It covers playlists too. */
  playlists?: boolean;
  /** When the owner said a test video wasn't locked to private: batches wait for it. */
  testConfirmedAt?: string | null;
  email: string | null;
  channel: { id: string; title: string } | null;
  connectedAt: string | null;
  error: string | null;
  others?: YouTubeAccount[];
  /** A sign-in under way; `tab`: it runs in a tab of its own, opened from the upload dialog. */
  state: { value: string; expiresAt: string; tab?: boolean } | null;
}

export interface AssetStorageRecord {
  use: import('@agent-manager-delux/shared').AssetStorage;
  drive: {
    clientId: string;
    clientSecret: string;
    refreshToken: string | null;
    email: string | null;
    /** The manager's folder in the Drive. */
    folderId: string | null;
    connectedAt: string | null;
    syncedAt: string | null;
    error: string | null;
    /** The sign-in under way: what Google must send back, and until when. */
    state: { value: string; expiresAt: string } | null;
  } | null;
  /** Before folders had projects: Shared's folders kept while empty. Read into `projectFolders`. */
  folders?: string[];
  /** Folders (categories) kept even while empty: made by the person, or found in the Drive folder. */
  projectFolders?: import('@agent-manager-delux/shared').AssetFolder[];
  /** Projects kept on the Assets tab even while they have no files. */
  projects?: string[];
  /** 2 once the Drive files sit in project folders (Drive folder / project / folder / file). */
  driveLayout?: number;
}

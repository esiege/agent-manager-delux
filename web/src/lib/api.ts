// Typed client for the Agent Manager Delux read API (same origin, signed in as the owner).

import {
  type AgentctlStatusResponse,
  type LiveResponse,
  type ChatAskResponse,
  type ChatFeedbackResponse,
  type ChatMediaResponse,
  type ChatPartialResponse,
  type ChatTextResponse,
  type ChatUnreadResponse,
  type ChatSend,
  type ChatChangeResponse,
  type ChatChange,
  type ChatChangeInput,
  type ChatCloud,
  type ChatEditInput,
  type ChatStopResponse,
  type ChatSettings,
  type ChatSettingsInput,
  type ChatThread,
  type ChatResponse,
  type ChatWhere,
  type CrashDetailResponse,
  type CrashesResponse,
  type MachineNamesResponse,
  type AgentctlUpdateResponse,
  type ClaudeCodeUpdateResponse,
  type ClaudeReleasesResponse,
  type ApprovalsAskResponse,
  API_BASE,
  OWNER_WRITE_HEADER,
  type SendMessageInput,
  type SendMessageResponse,
  type AgentDetailResponse,
  type AgentsResponse,
  type BlockedResponse,
  type AlertsResponse,
  type AssetCreateInput,
  type AssetFromFeedbackInput,
  type AssetFolderInput,
  type AssetFolderResponse,
  type AssetMoveResponse,
  type AssetProjectResponse,
  type AssetStorageInput,
  type AssetStorageView,
  type ArtifactEdit,
  type ArtifactsResponse,
  type AssetsResponse,
  type TestRunsResponse,
  type ConnectorsResponse,
  ConnectorSource,
  type ConnectorNote,
  type ConnectorReviewStatus,
  type ConnectorInstall,
  type ConnectorInstallInput,
  type BottleneckReport,
  type BottleneckReportsResponse,
  type TestCasesResponse,
  type TestCaseResponse,
  type TestDescribeResponse,
  type TestLogResponse,
  type AssetUpdateInput,
  type AssetVersionInput,
  type AssetWriteResponse,
  type YouTubeBatchControl,
  type YouTubeBatchesView,
  type YouTubeBatchInput,
  type YouTubeUploadInput,
  type YouTubeUploadRef,
  type YouTubeUploadResponse,
  type YouTubeView,
  type AlertSubscription,
  type AlertSubscriptionInput,
  type ApiError,
  type CalendarInput,
  type RetroKind,
  type RetroResponse,
  type RetroThemesResponse,
  type RetrosResponse,
  type CalendarResponse,
  type CalendarWriteResponse,
  type CloseManyFeedbackInput,
  type CloseManyFeedbackResponse,
  type Feedback,
  type FeedbackListResponse,
  type FeedbackMedia,
  type RespondFeedbackInput,
  type RespondFeedbackResponse,
  type ReleaseLoopResponse,
  type ReleaseNotesListResponse,
  type ReleaseNoteDeleteResponse,
  type ReleaseNotesResponse,
  type ReleasePlan,
  type ReleaseRequestResponse,
  type ReleaseCancelResponse,
  type IncomingReleasesResponse,
  type ReleaseInstructionInput,
  type ReleaseInstructionsResponse,
  type ReleaseSettingsInput,
  type ReleaseSettingsRecord,
  type ReleaseSettingsResponse,
  type EpicGameView,
  type EpicLiveInput,
  type EpicResponse,
  type EpicSettingsInput,
  type SteamGameView,
  type SteamPromoteInput,
  type SteamResponse,
  type SteamSettingsInput,
  type SteamUploadStartInput,
  type JevResponse,
  type JevSettings,
  type JevSettingsInput,
  type CreateKeyResponse,
  type HideAgentsResponse,
  type KeysResponse,
  type ProjectNameRule,
  type ProjectNamesResponse,
  type ProjectRenameCheck,
  type ProjectRenameInput,
  type ProjectRenameProgress,
  type ProjectSettingsInput,
  type LoopDraftInput,
  type TaskStartInput,
  type TaskStartResponse,
  type TaskStartsResponse,
  type LoopDraftResponse,
  type LoopDraftsResponse,
  type ProjectSettingsRecord,
  type ProjectSettingsResponse,
  type KnownProjectsResponse,
  type LoopCommentResponse,
  type LoopQueueResponse,
  type LoopReview,
  type LoopReviewAskInput,
  type LoopReviewSuggestionInput,
  type LoopRunDetailResponse,
  type LoopUpdateInput,
  type LoopCadenceAllResponse,
  type LoopApproveAllResponse,
  type LoopSetAllInput,
  type LoopSetAllResponse,
  type LoopView,
  type LoopsResponse,
  type LocksResponse,
  type LockLabel,
  type LockLabelInput,
  type LockReview,
  type LockReviewAskInput,
  type LockReviewsResponse,
  type LockReviewSuggestionInput,
  type TokenPartsResponse,
  type TokenReview,
  type TokenReviewAskInput,
  type TokenReviewsResponse,
  type TokenReviewSuggestionInput,
  type TestReview,
  type TestReviewAskInput,
  type TestReviewsResponse,
  type TestReviewSuggestionInput,
  type SubscriptionsInput,
  type SignInInput,
  type SignInRequest,
  type PingRequest,
  type SubscriptionsRecord,
  type SubscriptionsResponse,
  type MachineKey,
  type KeyScope,
  type MeResponse,
  type PerfSessionDetailResponse,
  type PerfSessionsResponse,
  type ReleasesResponse,
  type ReleaseUpload,
  type ReleaseUploadOwnerInput,
  type ReportingResponse,
  type ResolvePermissionInput,
  type ResolvePermissionResponse,
  type TaskDetailResponse,
  type TaskMediaResponse,
  type Task,
  type TaskEffortResponse,
  type TaskRateInput,
  type AcceptedSuggestionsResponse,
  type TaskCommentInput,
  type TaskCommentResponse,
  type TaskProject,
  type TaskProjectCommentResponse,
  type TaskProjectResponse,
  type TaskReview,
  type TaskReviewAskInput,
  type TaskReviewSuggestionInput,
  type TaskInput,
  type TasksResponse,
  type TaskSearchResponse,
  type TaskWriteResponse,
  type TaskMoveResponse,
} from '@agent-manager-delux/shared';
import {
  base64ToBlob,
  blobToBase64,
  flushOffline,
  hasWaiting,
  keepChange,
  MAX_QUEUED_FILE_BYTES,
  QueuedOfflineError,
  setOfflineSender,
  type QueuedChange,
} from './offlineQueue';

/** A failed request. `status` is 0 when the server couldn't be reached. */
export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export function toRequestError(e: unknown): ApiRequestError {
  if (e instanceof ApiRequestError) return e;
  return new ApiRequestError(e instanceof Error ? e.message : String(e), 0);
}

// The sign-in gate listens for 401 and 403 so an expired session shows the sign-in card.
type AuthListener = (status: 401 | 403) => void;
const authListeners = new Set<AuthListener>();

export function onAuthProblem(listener: AuthListener): () => void {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

function isApiError(body: unknown): body is ApiError {
  return typeof body === 'object' && body !== null && typeof (body as ApiError).error === 'string';
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal;
}

interface RawFile {
  bytes: Blob;
  contentType: string;
}

/** Statuses that mean the manager couldn't be reached (or its gateway couldn't), so a change can wait and go later. */
function unreachable(status: number): boolean {
  return status === 0 || status === 502 || status === 503 || status === 504;
}

/** Keeps a change in this browser to send later; null when it can't be kept. */
async function keepForLater(path: string, body: unknown, file?: RawFile): Promise<QueuedChange | null> {
  if (!file) return keepChange(path, body);
  if (file.bytes.size > MAX_QUEUED_FILE_BYTES) return null;
  try {
    return keepChange(path, undefined, { base64: await blobToBase64(file.bytes), contentType: file.contentType, size: file.bytes.size });
  } catch {
    return null;
  }
}

/**
 * Sends a request. A change (a POST) that can't reach the manager, or that would jump ahead of changes
 * already kept offline, is kept in this browser and sent later: it throws QueuedOfflineError, which
 * notifyError shows as "saved offline". A change with an abort signal is a live step and is never kept.
 */
async function request<T>(path: string, options: RequestOptions = {}, file?: RawFile): Promise<T> {
  const write = !!file || (options.method ?? 'GET') !== 'GET';
  if (!write || options.signal) return send<T>(path, options, file);
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (!offline && hasWaiting()) await flushOffline();
  if (offline || hasWaiting()) {
    const kept = await keepForLater(path, options.body, file);
    if (kept) throw new QueuedOfflineError(kept);
  }
  try {
    return await send<T>(path, options, file);
  } catch (e) {
    if (!(e instanceof ApiRequestError) || !unreachable(e.status)) throw e;
    const kept = await keepForLater(path, options.body, file);
    if (kept) {
      void flushOffline();
      throw new QueuedOfflineError(kept);
    }
    throw e;
  }
}

// How a kept change is sent when the connection is back.
setOfflineSender(async (change) => {
  try {
    await send<unknown>(
      change.path,
      { method: 'POST', body: change.body },
      change.file ? { bytes: base64ToBlob(change.file.base64, change.file.contentType), contentType: change.file.contentType } : undefined,
    );
    if (change.path.startsWith('/feedback')) feedbackChanged(null);
    if (change.path.startsWith('/chat')) chatChanged(null);
    return { ok: true };
  } catch (e) {
    const error = toRequestError(e);
    return {
      ok: false,
      network: unreachable(error.status),
      auth: error.status === 401 || error.status === 403,
      message: error.message,
    };
  }
});

async function send<T>(path: string, { method = 'GET', body, signal }: RequestOptions = {}, file?: RawFile): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method: file ? 'POST' : method,
      signal,
      credentials: 'same-origin',
      // A redirect here means the sign-in expired and the site is sending us to the login page.
      redirect: 'manual',
      // Every change carries OWNER_WRITE_HEADER, which the API requires so other sites can't post here.
      headers: file
        ? { Accept: 'application/json', 'Content-Type': file.contentType, [OWNER_WRITE_HEADER]: '1' }
        : method === 'GET'
          ? { Accept: 'application/json' }
          : { Accept: 'application/json', 'Content-Type': 'application/json', [OWNER_WRITE_HEADER]: '1' },
      body: file ? file.bytes : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiRequestError("Can't reach Agent Manager Delux. Check your connection.", 0);
  }

  if (res.type === 'opaqueredirect') {
    authListeners.forEach((l) => l(401));
    throw new ApiRequestError('Your sign-in has expired.', 401);
  }

  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }

  if (!res.ok) {
    const message = isApiError(parsed) ? parsed.error : `${res.status} ${res.statusText || 'error'}`.trim();
    if (res.status === 401 || res.status === 403) {
      const status = res.status;
      authListeners.forEach((l) => l(status));
    }
    throw new ApiRequestError(message, res.status);
  }
  if (parsed === undefined) throw new ApiRequestError('The server sent a response that isn’t JSON.', res.status);
  return parsed as T;
}

export const api = {
  me: (signal?: AbortSignal) => request<MeResponse>('/me', { signal }),
  agents: (days: number, signal?: AbortSignal) => request<AgentsResponse>(`/agents?days=${days}`, { signal }),
  /** The sessions stopped on a prompt, waiting on you (hooks/useBlocked.tsx loads it for every page). */
  blocked: (signal?: AbortSignal) => request<BlockedResponse>('/agents/blocked', { signal }),
  agent: (id: string, signal?: AbortSignal) =>
    request<AgentDetailResponse>(`/agent?${new URLSearchParams({ id }).toString()}`, { signal }),
  reporting: (days: number, signal?: AbortSignal) => request<ReportingResponse>(`/reporting?days=${days}`, { signal }),
  perfSessions: (days: number, signal?: AbortSignal, tests = false) =>
    request<PerfSessionsResponse>(`/perf/sessions?days=${days}${tests ? '&tests=1' : ''}`, { signal }),
  crashes: (days: number, signal?: AbortSignal, tests = false) => request<CrashesResponse>(`/perf/crashes?days=${days}${tests ? '&tests=1' : ''}`, { signal }),
  crash: (id: string, signal?: AbortSignal) => request<CrashDetailResponse>(`/perf/crash?${new URLSearchParams({ id }).toString()}`, { signal }),
  /** Names a machine ("gaming rig"); an empty name clears it. */
  setMachineName: (machine: string, name: string) => request<MachineNamesResponse>('/machine-names', { method: 'POST', body: { machine, name } }),
  /** Gives several machines one name, so they count as one machine. */
  nameMachines: (machines: string[], name: string) => request<MachineNamesResponse>('/machine-names', { method: 'POST', body: { machines, name } }),
  perfSession: (id: string, signal?: AbortSignal) =>
    request<PerfSessionDetailResponse>(`/perf/session?${new URLSearchParams({ id }).toString()}`, { signal }),
  knownProjects: (signal?: AbortSignal) => request<KnownProjectsResponse>('/projects', { signal }),
  projectNames: (signal?: AbortSignal) => request<ProjectNamesResponse>('/projects/names', { signal }),
  // Live steps: with a signal, so they're never kept to send later.
  checkProjectRename: (from: string, to: string | null) => request<ProjectRenameCheck>('/projects/names', { method: 'POST', body: { from, to, check: true } satisfies ProjectRenameInput, signal: new AbortController().signal }),
  renameProject: (input: ProjectRenameInput) => request<ProjectRenameProgress>('/projects/names', { method: 'POST', body: input, signal: new AbortController().signal }),
  stepProjectRename: (signal: AbortSignal) => request<ProjectRenameProgress>('/projects/names/step', { method: 'POST', body: {}, signal }),
  forgetProjectName: (from: string) => request<{ rules: ProjectNameRule[] }>('/projects/names/forget', { method: 'POST', body: { from }, signal: new AbortController().signal }),
  projectSettings: (signal?: AbortSignal) => request<ProjectSettingsResponse>('/projects/settings', { signal }),
  saveProjectSettings: (input: ProjectSettingsInput) => request<{ settings: ProjectSettingsRecord }>('/projects/settings', { method: 'POST', body: input }),
  releaseInstructions: (game: string, signal?: AbortSignal) => request<ReleaseInstructionsResponse>(`/releases/instructions?${new URLSearchParams({ game })}`, { signal }),
  saveReleaseInstruction: (input: ReleaseInstructionInput) => request<ReleaseInstructionsResponse>('/releases/instructions', { method: 'POST', body: input, signal: new AbortController().signal }),
  releaseSettings: (signal?: AbortSignal) => request<ReleaseSettingsResponse>('/releases/settings', { signal }),
  saveReleaseSettings: (input: ReleaseSettingsInput) => request<{ settings: ReleaseSettingsRecord | null }>('/releases/settings', { method: 'POST', body: input }),
  /** What Steam has live on staging and for players, for each game set up for it. */
  steam: (signal?: AbortSignal) => request<SteamResponse>('/releases/steam', { signal }),
  // The Steam changes carry a signal, so they're never kept offline: a promotion sent hours later could surprise players.
  saveSteamSettings: (input: SteamSettingsInput) => request<{ ok: true }>('/releases/steam/settings', { method: 'POST', body: input, signal: new AbortController().signal }),
  promoteSteam: (input: SteamPromoteInput) => request<SteamGameView>('/releases/steam/promote', { method: 'POST', body: input, signal: new AbortController().signal }),
  startSteamUpload: (input: SteamUploadStartInput) => request<unknown>('/releases/steam/upload', { method: 'POST', body: input, signal: new AbortController().signal }),
  stopSteamUpload: (game: string) => request<unknown>('/releases/steam/upload/stop', { method: 'POST', body: { game }, signal: new AbortController().signal }),
  steamBranchMade: (game: string, run: string) => request<unknown>('/releases/steam/upload/branch-made', { method: 'POST', body: { game, run }, signal: new AbortController().signal }),
  stopSteamWait: (game: string) => request<SteamGameView>('/releases/steam/stop', { method: 'POST', body: { game }, signal: new AbortController().signal }),
  epic: (signal?: AbortSignal) => request<EpicResponse>('/releases/epic', { signal }),
  saveEpicSettings: (input: EpicSettingsInput) => request<{ ok: true }>('/releases/epic/settings', { method: 'POST', body: input, signal: new AbortController().signal }),
  markEpicLive: (input: EpicLiveInput) => request<EpicGameView>('/releases/epic/live', { method: 'POST', body: input, signal: new AbortController().signal }),
  releasePlan: (game: string, signal?: AbortSignal) => request<ReleasePlan>(`/releases/plan?${new URLSearchParams({ game }).toString()}`, { signal }),
  /** Request one now: a High priority release task for the game, and its lead loop asked. */
  requestRelease: (game: string) => request<ReleaseRequestResponse>('/releases/request', { method: 'POST', body: { game } }),
  /** Cancel, on an incoming release: drops its task and tells those asked not to release. */
  cancelReleaseRequest: (game: string) => request<ReleaseCancelResponse>('/releases/cancel', { method: 'POST', body: { game } }),
  /** Releases asked for that haven't gone out, with a guess of when they will. */
  incomingReleases: (signal?: AbortSignal) => request<IncomingReleasesResponse>('/releases/incoming', { signal }),
  keys: (signal?: AbortSignal) => request<KeysResponse>('/keys', { signal }),
  createKey: (name: string, scope: KeyScope = 'all') => request<CreateKeyResponse>('/keys', { method: 'POST', body: { name, scope } }),
  revokeKey: (id: string) => request<{ key: MachineKey }>('/keys/revoke', { method: 'POST', body: { id } }),
  alerts: (signal?: AbortSignal) => request<AlertsResponse>('/alerts', { signal }),
  saveAlert: (input: AlertSubscriptionInput) =>
    request<{ subscription: AlertSubscription }>('/alerts', { method: 'POST', body: input }),
  deleteAlert: (id: string) => request<{ ok: true }>('/alerts/delete', { method: 'POST', body: { id } }),
  testAlert: (id: string) => request<{ subscription: AlertSubscription }>('/alerts/test', { method: 'POST', body: { id } }),
  hideAgents: (agentIds: string[], hidden: boolean) =>
    request<HideAgentsResponse>('/agents/hide', { method: 'POST', body: { agentIds, hidden } }),
  /** Approves or denies a prompt a session is stopped on; a question comes back as a feedback request to answer. */
  resolvePermission: (input: ResolvePermissionInput) => request<ResolvePermissionResponse>('/agents/permission', { method: 'POST', body: input }),
  agentctl: (signal?: AbortSignal) => request<AgentctlStatusResponse>('/agentctl', { signal }),
  /** "Update all PCs": each PC with self-updates on moves to the agentctl deployed now. `auto` turns auto-update on or off. */
  /** Asks one PC to turn approvals on: a window there asks whoever is at it, Y or N. */
  askApprovals: (machine: string) => request<ApprovalsAskResponse>('/agentctl/approvals', { method: 'POST', body: { machine } }),
  updateAllPcs: (auto?: boolean) => request<AgentctlUpdateResponse>('/agentctl/update', { method: 'POST', body: auto === undefined ? {} : { auto } }),
  /** New Claude models, each PC's Claude Code, and loops pinned to an older model (the Overview's notice). */
  claudeReleases: (signal?: AbortSignal) => request<ClaudeReleasesResponse>('/claude-releases', { signal }),
  /** "Update Claude Code on all PCs": each PC on an older one moves to this version (npm's latest when left out). */
  updateClaudeCode: (version?: string) => request<ClaudeCodeUpdateResponse>('/claude-releases/update', { method: 'POST', body: version ? { version } : {} }),
  /** What a session is doing with a comment or message it was sent. */
  messageLive: (id: string, signal?: AbortSignal) => request<LiveResponse>(`/messages/live?${new URLSearchParams({ id }).toString()}`, { signal }),
  sendMessage: (input: SendMessageInput) => request<SendMessageResponse>('/messages', { method: 'POST', body: input }),
  chats: (project: string | null, signal?: AbortSignal) => request<ChatResponse>(`/chat${project ? `?${new URLSearchParams({ project })}` : ''}`, { signal }),
  askChat: (project: string, text: string, thread?: string, where?: ChatWhere, media?: FeedbackMedia[], send?: ChatSend) =>
    request<ChatAskResponse>('/chat', {
      method: 'POST',
      body: { project, text, ...(thread ? { thread } : {}), ...(where ? { where } : {}), ...(media?.length ? { media } : {}), ...(send === 'now' ? { send } : {}) },
    }),
  /** "Chat about it": a feedback request becomes the first message of a chat. Carries a signal, so it's never kept offline: the page opens the chat it makes. */
  chatAboutFeedback: (id: string) =>
    request<ChatFeedbackResponse>('/chat/feedback', { method: 'POST', body: { id }, signal: new AbortController().signal }).then(feedbackChanged),
  /** Uploads a picture for a chat question; it's sent with the question after. */
  addChatMedia: (project: string, file: File, contentType: string) =>
    request<ChatMediaResponse>(`/chat/media?${new URLSearchParams({ project, name: file.name }).toString()}`, {}, { bytes: file, contentType }),
  /** Has the question waiting in the cloud answered: returns when it is (up to about 40 seconds). */
  /** A long message's whole text (its thread has only the start). */
  chatText: (project: string, id: string) => request<ChatTextResponse>(`/chat/text?${new URLSearchParams({ project, id }).toString()}`).then((r) => r.text),
  /** Chats with an answer not read yet, for the tab's badge. */
  unreadChats: (signal?: AbortSignal) => request<ChatUnreadResponse>('/chat/unread', { signal }),
  /** The person read the thread: the tab's badge counts again. */
  seenChat: (project: string, thread: string) => request<{ thread: ChatThread }>('/chat/seen', { method: 'POST', body: { project, thread } }).then(chatChanged),
  /** The answer so far to a question being answered. */
  chatPartial: (project: string, thread: string, question: string, signal?: AbortSignal) =>
    request<ChatPartialResponse>(`/chat/partial?${new URLSearchParams({ project, thread, question }).toString()}`, { signal }),
  answerChatInCloud: (project: string, thread: string, question?: string) =>
    request<{ ok: true }>('/chat/cloud', { method: 'POST', body: { project, thread, ...(question ? { question } : {}) } }),
  /** Sets the API key cloud answers run on; an empty key removes it. */
  setChatKey: (key: string) => request<{ cloud: ChatCloud }>('/chat/key', { method: 'POST', body: { key } }),
  /** Turns chat capabilities on or off; only those given change. */
  setChatSettings: (capabilities: ChatSettingsInput['capabilities']) => request<{ settings: ChatSettings }>('/chat/settings', { method: 'POST', body: { capabilities } }),
  /** Turns "Auto-approve tasks" on or off. */
  setChatAutoTasks: (autoTasks: boolean) => request<{ settings: ChatSettings }>('/chat/settings', { method: 'POST', body: { autoTasks } }),
  /** Applies or dismisses a change an answer proposed. */
  actOnChatChange: (input: ChatChangeInput) => request<ChatChangeResponse>('/chat/change', { method: 'POST', body: input }),
  /** Stops the question waiting; the queued messages come back, for the input box. */
  stopChat: (project: string, thread: string) => request<ChatStopResponse>('/chat/stop', { method: 'POST', body: { project, thread } }),
  /** Rewrites a question: the chat goes back to it and asks again. */
  editChat: (input: ChatEditInput) => request<ChatAskResponse>('/chat/edit', { method: 'POST', body: input }),
  unqueueChat: (project: string, thread: string, id: string) => request<{ thread: ChatThread }>('/chat/unqueue', { method: 'POST', body: { project, thread, id } }),
  /** Sends a queued message now: it joins the question waiting, for one answer. */
  sendQueuedChat: (project: string, thread: string, id: string) => request<ChatAskResponse>('/chat/send-queued', { method: 'POST', body: { project, thread, id } }),
  /** Claude reads the whole chat and names it: named when this returns (cloud), or `naming` until a PC has (up to a minute or so). */
  nameChat: (project: string, thread: string, where: ChatWhere) =>
    request<{ thread: ChatThread | null }>('/chat/name', { method: 'POST', body: { project, thread, where } }),
  deleteChat: (project: string, thread: string) => request<{ ok: true }>('/chat/delete', { method: 'POST', body: { project, thread } }),
  feedback: (signal?: AbortSignal) => request<FeedbackListResponse>('/feedback', { signal }),
  /** With tasks, the tasks their change notes name too, for the Releases tab's links. */
  releases: (signal?: AbortSignal, opts: { tasks?: boolean } = {}) => request<ReleasesResponse>(`/releases?limit=500${opts.tasks ? '&tasks=1' : ''}`, { signal }),
  /** Cancels a release's upload to Google Drive, or starts it again. */
  setReleaseUpload: (input: ReleaseUploadOwnerInput) => request<{ upload: ReleaseUpload }>('/releases/upload', { method: 'POST', body: input }),
  /** Every playtest note on every release, whatever its status or age, with the tasks they were filed as. */
  releaseNotes: (signal?: AbortSignal) => request<ReleaseNotesListResponse>('/releases/notes', { signal }),
  /** Playtest notes on a release. `draft` keeps them open, to attach pictures to before sending each (respondFeedback). */
  addReleaseNotes: (id: string, notes: string[], draft = false) =>
    request<ReleaseNotesResponse>('/releases/notes', { method: 'POST', body: { id, notes, ...(draft ? { draft: true } : {}) } }),
  /** Takes back a playtest note (posted on the wrong release): deleted, and the agent told to drop it. */
  deleteReleaseNote: (id: string) => request<ReleaseNoteDeleteResponse>('/releases/notes/delete', { method: 'POST', body: { id } }),
  /** Hands a release to a loop: its playtest notes go to the session running that loop, the unread ones now. */
  setReleaseLoop: (id: string, loop: string) => request<ReleaseLoopResponse>('/releases/loop', { method: 'POST', body: { id, loop } }),
  loops: (signal?: AbortSignal) => request<LoopsResponse>('/loops', { signal }),
  /** The waits for locks over the last `days` days (5 minutes to a year: 1/24 for an hour), and each loop's Locked time. */
  assets: (signal?: AbortSignal) => request<AssetsResponse>('/assets', { signal }),
  /** The test runs agents made in the last `days` days, newest first (the Tests tab). */
  testRuns: (days: number, signal?: AbortSignal) => request<TestRunsResponse>(`/tests?days=${days}`, { signal }),
  /** The Artifacts tab: every Claude artifact agents published, the latest first. */
  artifacts: (signal?: AbortSignal) => request<ArtifactsResponse>('/artifacts', { signal }),
  /** Hides an artifact or shows it again, or says which project it's for. */
  editArtifact: (edit: ArtifactEdit) => request<{ ok: true }>('/artifacts/edit', { method: 'POST', body: edit }),
  /** Comments on an artifact: each goes to the agent that made it, with a task to update it. Drafts are held open for their pictures. */
  addArtifactComments: (url: string, notes: string[], draft = false) =>
    request<ReleaseNotesResponse>('/artifacts/comments', { method: 'POST', body: { url, notes, ...(draft ? { draft: true } : {}) } }),
  /** The Connectors tab: every PC's skills, plugins and MCP servers, their uses over `days`, the owner's reviews. */
  connectors: (days: number, signal?: AbortSignal) => request<ConnectorsResponse>(`/connectors?days=${days}`, { signal }),
  connectorSource: (key: string, project: string | null, signal?: AbortSignal) =>
    request<{ sources: ConnectorSource[] }>(`/connectors/source?key=${encodeURIComponent(key)}${project ? `&project=${encodeURIComponent(project)}` : ''}`, { signal }),
  /** Adds a skill, plugin or MCP server: a project's skill as a task, the rest through the PCs' heartbeats. */
  addConnectorInstall: (input: ConnectorInstallInput) => request<{ ok: true; install: ConnectorInstall; label: string }>('/connectors/install', { method: 'POST', body: input }),
  cancelConnectorInstall: (id: string) => request<{ ok: true; install: ConnectorInstall }>('/connectors/install-cancel', { method: 'POST', body: { id } }),
  setConnectorNote: (key: string, status: ConnectorReviewStatus | null, note: string) => request<{ ok: true; note: ConnectorNote }>('/connectors/note', { method: 'POST', body: { key, status, note } }),
  bottlenecks: (signal?: AbortSignal) => request<BottleneckReportsResponse>('/bottlenecks', { signal }),
  /** Runs a Bottlenecks report now: over `days`, for one project or all. */
  runBottleneckReport: (days: number, project: string | null) => request<{ report: BottleneckReport }>('/bottlenecks', { method: 'POST', body: { days, project } }),
  deleteBottleneckReport: (id: string) => request<{ ok: true }>('/bottlenecks/delete', { method: 'POST', body: { id } }),
  /** A run's output; 404 when none was kept. */
  testLog: (id: string, signal?: AbortSignal) => request<TestLogResponse>(`/tests/log?id=${encodeURIComponent(id)}`, { signal }),
  /** The tests catalogued for a project (all projects with none), without their code. */
  testCases: (project: string | null, signal?: AbortSignal) => request<TestCasesResponse>(`/tests/cases${project ? `?project=${encodeURIComponent(project)}` : ''}`, { signal }),
  testCase: (id: string, signal?: AbortSignal) => request<TestCaseResponse>(`/tests/case?id=${encodeURIComponent(id)}`, { signal }),
  /** Has Claude describe these tests (up to 30), on the Chat tab's key. */
  describeTests: (ids: string[], force = false) => request<TestDescribeResponse>('/tests/describe', { method: 'POST', body: { ids, force } }),
  setTestDescription: (id: string, description: string) => request<{ ok: true; described: number }>('/tests/descriptions', { method: 'POST', body: { descriptions: [{ id, description }] } }),
  /** Starts an upload: send `parts` parts of `partBytes` each with assetPart, then finishAsset. */
  createAsset: (input: AssetCreateInput) => request<AssetWriteResponse & { parts: number; partBytes: number }>('/assets', { method: 'POST', body: input }),
  assetPart: (id: string, part: number, bytes: Blob, signal?: AbortSignal) =>
    request<{ ok: true }>(`/assets/part?${new URLSearchParams({ id, part: String(part) }).toString()}`, { signal }, { bytes, contentType: 'application/octet-stream' }),
  finishAsset: (id: string) => request<AssetWriteResponse>('/assets/done', { method: 'POST', body: { id } }),
  updateAsset: (input: AssetUpdateInput) => request<AssetWriteResponse>('/assets/update', { method: 'POST', body: input }),
  deleteAsset: (id: string) => request<{ ok: true }>('/assets/delete', { method: 'POST', body: { id } }),
  /** Makes an earlier version of an asset's file current again (restore), or deletes it (remove). */
  assetVersion: (input: AssetVersionInput) => request<AssetWriteResponse>('/assets/version', { method: 'POST', body: input }),
  /** Moves one part of an asset's file to the storage Settings picks; call again until done. */
  moveAsset: (id: string) => request<AssetMoveResponse>('/assets/move', { method: 'POST', body: { id } }),
  /** Makes, renames (moving its files) or deletes (when empty) a folder. */
  assetFolder: (input: AssetFolderInput) => request<AssetFolderResponse>('/assets/folder', { method: 'POST', body: input }),
  /** Makes a project on the Assets tab (in Drive, its folder). */
  assetProject: (name: string) => request<AssetProjectResponse>('/assets/project', { method: 'POST', body: { name } }),
  assetStorage: (signal?: AbortSignal) => request<AssetStorageView>('/assets/storage', { signal }),
  saveAssetStorage: (input: AssetStorageInput) => request<AssetStorageView>('/assets/storage', { method: 'POST', body: input }),
  /** Reads the Drive folder now, for files added there. */
  syncDrive: () => request<AssetStorageView>('/assets/drive/sync', { method: 'POST', body: {} }),
  /** The YouTube channel videos go to. */
  youtube: (signal?: AbortSignal) => request<YouTubeView>('/assets/youtube', { signal }),
  // The YouTube changes carry a signal, so they're never kept offline: a video published hours later could surprise.
  defaultYouTube: (channelId: string) => request<YouTubeView>('/assets/youtube/default', { method: 'POST', body: { channelId }, signal: new AbortController().signal }),
  disconnectYouTube: (channelId: string) => request<YouTubeView>('/assets/youtube/disconnect', { method: 'POST', body: { channelId }, signal: new AbortController().signal }),
  startYouTubeUpload: (input: YouTubeUploadInput) => request<YouTubeUploadResponse>('/assets/youtube/upload', { method: 'POST', body: input, signal: new AbortController().signal }),
  /** Sends the next part of an upload; call it until done. */
  sendYouTubePart: (ref: YouTubeUploadRef) => request<YouTubeUploadResponse>('/assets/youtube/part', { method: 'POST', body: ref, signal: new AbortController().signal }),
  /** Batches of videos from a PC's folder, and what's needed to start one. */
  youtubeBatches: (signal?: AbortSignal) => request<YouTubeBatchesView>('/youtube/batches', { signal }),
  youtubePlaylists: (signal?: AbortSignal) => request<{ playlists: { id: string; title: string }[] }>('/youtube/playlists', { signal }),
  confirmYouTubeTest: (yes: boolean) => request<YouTubeBatchesView>('/youtube/test', { method: 'POST', body: { ok: yes }, signal: new AbortController().signal }),
  scanForYouTube: (machine: string, folder: string) => request<YouTubeBatchesView>('/youtube/scan', { method: 'POST', body: { machine, folder }, signal: new AbortController().signal }),
  startYouTubeBatch: (input: YouTubeBatchInput) => request<YouTubeBatchesView>('/youtube/batches', { method: 'POST', body: input, signal: new AbortController().signal }),
  controlYouTubeBatch: (input: YouTubeBatchControl) => request<YouTubeBatchesView>('/youtube/batches/control', { method: 'POST', body: input, signal: new AbortController().signal }),
  stopYouTubeUpload: (ref: YouTubeUploadRef) => request<YouTubeUploadResponse>('/assets/youtube/stop', { method: 'POST', body: ref, signal: new AbortController().signal }),
  /** Keeps a feedback request's file as an asset (once: a second call answers the same asset). */
  assetFromFeedback: (input: AssetFromFeedbackInput) => request<AssetWriteResponse>('/assets/from-feedback', { method: 'POST', body: input }),
  retros: (signal?: AbortSignal) => request<RetrosResponse>('/retros', { signal }),
  decideRetro: (retro: string, item: string, action: 'approve' | 'reject', note?: string) =>
    request<RetroResponse>('/retros/decide', { method: 'POST', body: { retro, item, action, ...(note ? { note } : {}) } }),
  decideRetroTheme: (themes: string, theme: string, action: 'approve' | 'reject', note?: string) =>
    request<RetroThemesResponse>('/retros/themes/decide', { method: 'POST', body: { themes, theme, action, ...(note ? { note } : {}) } }),
  addRetroItem: (input: { loop: string; day: string; kind: RetroKind; text: string }) => request<RetroResponse>('/retros/item', { method: 'POST', body: input }),
  calendar: (signal?: AbortSignal) => request<CalendarResponse>('/calendar', { signal }),
  createCalendarEvent: (input: CalendarInput) => request<CalendarWriteResponse>('/calendar', { method: 'POST', body: input }),
  endCalendarEvent: (id: string, cancel: boolean) => request<CalendarWriteResponse>('/calendar/end', { method: 'POST', body: { id, cancel } }),
  locks: (days: number, signal?: AbortSignal) => request<LocksResponse>(`/locks?days=${days}`, { signal }),
  labelLocks: (input: LockLabelInput) => request<{ labels: LockLabel[] }>('/locks/label', { method: 'POST', body: input }),
  lockReviews: (project: string, signal?: AbortSignal) => request<LockReviewsResponse>(`/locks/reviews?${new URLSearchParams({ project })}`, { signal }),
  askLockReview: (input: LockReviewAskInput) => request<LockReviewsResponse & { review: LockReview; delivery: string }>('/locks/review', { method: 'POST', body: input }),
  cancelLockReview: (project: string, review: string) => request<LockReviewsResponse>('/locks/review-cancel', { method: 'POST', body: { project, review } }),
  lockReviewSuggestion: (input: LockReviewSuggestionInput) => request<LockReviewsResponse & { delivery: string }>('/locks/review-suggestion', { method: 'POST', body: input }),
  tokenParts: (q: { days: number; minutes: number; project: string | null; model: string | null }, signal?: AbortSignal) =>
    request<TokenPartsResponse>(
      `/reporting/tokens?${new URLSearchParams({ days: String(q.days), minutes: String(q.minutes), ...(q.project ? { project: q.project } : {}), ...(q.model ? { model: q.model } : {}) })}`,
      { signal },
    ),
  tokenReviews: (project: string, days: number | null, signal?: AbortSignal) =>
    request<TokenReviewsResponse>(`/tokens/reviews?${new URLSearchParams({ project, ...(days ? { days: String(days) } : {}) })}`, { signal }),
  /** Every suggestion accepted from token reviews, with the tokens before and after. */
  acceptedSuggestions: (project: string | null, signal?: AbortSignal) =>
    request<AcceptedSuggestionsResponse>(`/tokens/accepted${project ? `?${new URLSearchParams({ project })}` : ''}`, { signal }),
  askTokenReview: (input: TokenReviewAskInput) => request<TokenReviewsResponse & { review: TokenReview; delivery: string }>('/tokens/review', { method: 'POST', body: input }),
  cancelTokenReview: (project: string, review: string) => request<TokenReviewsResponse>('/tokens/review-cancel', { method: 'POST', body: { project, review } }),
  tokenReviewSuggestion: (input: TokenReviewSuggestionInput) => request<TokenReviewsResponse & { delivery: string }>('/tokens/review-suggestion', { method: 'POST', body: input }),
  testReviews: (project: string, signal?: AbortSignal) => request<TestReviewsResponse>(`/tests/reviews?${new URLSearchParams({ project })}`, { signal }),
  askTestReview: (input: TestReviewAskInput) => request<TestReviewsResponse & { review: TestReview; delivery: string }>('/tests/review', { method: 'POST', body: input }),
  cancelTestReview: (project: string, review: string) => request<TestReviewsResponse>('/tests/review-cancel', { method: 'POST', body: { project, review } }),
  testReviewSuggestion: (input: TestReviewSuggestionInput) => request<TestReviewsResponse & { delivery: string }>('/tests/review-suggestion', { method: 'POST', body: input }),
  /** What the agent did during one run of a loop. */
  loopRun: (loop: string, run: string, signal?: AbortSignal) =>
    request<LoopRunDetailResponse>(`/loops/run?loop=${encodeURIComponent(loop)}&run=${encodeURIComponent(run)}`, { signal }),
  /** Edits a loop's instructions, asks for another cadence, or pauses it. Only what's given changes. */
  updateLoop: (id: string, change: Omit<LoopUpdateInput, 'id'>) => request<{ loop: LoopView; delivery?: string }>('/loops/update', { method: 'POST', body: { id, ...change } }),
  /** One cadence for every loop of a project. */
  setProjectCadence: (project: string, cadenceSeconds: number) => request<LoopCadenceAllResponse>('/loops/cadence', { method: 'POST', body: { project, cadenceSeconds } }),
  setAllLoops: (change: LoopSetAllInput) => request<LoopSetAllResponse>('/loops/set-all', { method: 'POST', body: change }),
  commentOnLoop: (id: string, text: string) => request<LoopCommentResponse>('/loops/comment', { method: 'POST', body: { id, text } }),
  /** The tasks queued for a loop, in order, in place of what it had. */
  setLoopQueue: (loop: string, keys: string[], over = false) => request<LoopQueueResponse>('/loops/queue', { method: 'POST', body: { loop, keys, ...(over ? { over: true } : {}) } }),
  loopDrafts: (signal?: AbortSignal) => request<LoopDraftsResponse>('/loops/new', { signal }),
  saveLoopDraft: (input: LoopDraftInput) => request<LoopDraftResponse>('/loops/new', { method: 'POST', body: input }),
  discardLoopDraft: (id: string) => request<{ ok: true }>('/loops/new-discard', { method: 'POST', body: { id } }),
  askLoopReview: (input: LoopReviewAskInput) => request<{ loop: LoopView; review: LoopReview; delivery: string }>('/loops/review', { method: 'POST', body: input }),
  askWhy: (input: { id: string; problem: { key: string; title: string }; question: string }) => request<{ loop: LoopView; via: 'agent' | 'session'; delivery: string }>('/loops/ask-why', { method: 'POST', body: input }),
  loopReviews: (id: string, signal?: AbortSignal) => request<{ reviews: LoopReview[] }>(`/loops/reviews?id=${encodeURIComponent(id)}`, { signal }),
  cancelLoopReview: (id: string, review: string) => request<{ loop: LoopView }>('/loops/review-cancel', { method: 'POST', body: { id, review } }),
  reviewSuggestion: (input: LoopReviewSuggestionInput) =>
    request<{ loop: LoopView; reviews: LoopReview[]; delivery: string }>('/loops/review-suggestion', { method: 'POST', body: input }),
  /** Approves every review suggestion still waiting on these loops. */
  approveAllSuggestions: (ids: string[]) => request<LoopApproveAllResponse>('/loops/approve-suggestions', { method: 'POST', body: { ids } }),
  /**
   * Resumes a loop whose session is gone; with restart, one still open is ended between runs and
   * reopened (to take its settings); with force too, now, whatever it's doing.
   */
  resumeLoop: (id: string, cancel = false, restart = false, force = false) =>
    request<{ loop: LoopView }>('/loops/resume', { method: 'POST', body: { id, ...(cancel ? { cancel } : {}), ...(restart ? { restart } : {}), ...(restart && force ? { force } : {}) } }),
  /** Closes a loop's session, whatever it's doing (or, with wait, once its run is over), and starts the loop in a new one. */
  restartLoopFresh: (id: string, wait = false) => request<{ loop: LoopView }>('/loops/resume', { method: 'POST', body: { id, fresh: true, ...(wait ? {} : { force: true }) } }),
  /** Asks a loop's session, waiting between runs, to start its next run now. */
  runLoopNow: (id: string) => request<{ loop: LoopView; delivery: string }>('/loops/run-now', { method: 'POST', body: { id } }),
  deleteLoop: (id: string) => request<{ ok: true }>('/loops/delete', { method: 'POST', body: { id } }),
  /** The Claude subscriptions loops run on, and what PCs last saw of each one's limits. */
  subscriptions: (signal?: AbortSignal) => request<SubscriptionsResponse>('/subscriptions', { signal }),
  saveSubscriptions: (input: SubscriptionsInput) => request<{ settings: SubscriptionsRecord }>('/subscriptions', { method: 'POST', body: input }),
  /** Asks a PC to sign an account in: it opens Claude Code's sign-in there and saves the token itself. */
  askSignIn: (input: SignInInput) => request<{ signIn: SignInRequest }>('/subscriptions/sign-in', { method: 'POST', body: input }),
  /** Check now: a PC that has the account signed in pings it for its use and reset times. */
  askPing: (subscription: string) => request<{ ping: PingRequest }>('/subscriptions/ping', { method: 'POST', body: { subscription } }),
  /** Every project's tasks, without their descriptions. */
  tasks: (signal?: AbortSignal) => request<TasksResponse>('/tasks', { signal }),
  /** Every project's tasks with these words, descriptions too. */
  searchTasks: (q: string, signal?: AbortSignal) => request<TaskSearchResponse>(`/tasks/search?${new URLSearchParams({ q })}`, { signal }),
  /** One task with its description and history. */
  task: (id: string, signal?: AbortSignal) => request<TaskDetailResponse>(`/tasks/item?${new URLSearchParams({ id }).toString()}`, { signal }),
  /** The same, found by its project and key. */
  taskByKey: (project: string, key: string, signal?: AbortSignal) =>
    request<TaskDetailResponse>(`/tasks/item?${new URLSearchParams({ project, key }).toString()}`, { signal }),
  /** The agent time of the tasks done in the last `days` days (at most TASK_EFFORT_MAX_DAYS). */
  /** Reporting's Jev tab: its switches, and what Jev and Claude decided. */
  jev: (days: number, signal?: AbortSignal) => request<JevResponse>(`/jev?days=${days}`, { signal }),
  saveJevSettings: (input: JevSettingsInput) => request<{ settings: JevSettings }>('/jev/settings', { method: 'POST', body: input }),
  taskEffort: (days: number, signal?: AbortSignal) => request<TaskEffortResponse>(`/tasks/effort?days=${days}`, { signal }),
  /** Adds a task, or changes the one with this project and key. Only what's given changes. */
  saveTask: (input: TaskInput) => request<TaskWriteResponse>('/tasks', { method: 'POST', body: input }),
  /** Your rating of how a finished task came out; null takes it back. */
  rateTask: (input: TaskRateInput) => request<{ task: Task }>('/tasks/rate', { method: 'POST', body: input }),
  /** The task's latest start in a session of its own, and the PCs that can start it. */
  taskStarts: (id: string, signal?: AbortSignal) => request<TaskStartsResponse>(`/tasks/start?${new URLSearchParams({ id })}`, { signal }),
  /** Start task: a PC opens a new session for it, past the loops. */
  startTask: (input: TaskStartInput) => request<TaskStartResponse>('/tasks/start', { method: 'POST', body: input }),
  deleteTask: (id: string) => request<{ ok: true }>('/tasks/delete', { method: 'POST', body: { id } }),
  moveTask: (id: string, project: string) => request<TaskMoveResponse>('/tasks/move', { method: 'POST', body: { id, project } }),
  /** Attaches a picture to a task (one pasted into a new task). */
  addTaskMedia: (project: string, key: string, file: File, contentType: string) =>
    request<TaskMediaResponse>(`/tasks/media?${new URLSearchParams({ project, key, name: file.name }).toString()}`, {}, { bytes: file, contentType }),
  /** Your comment on a task: posted into an agent's session (`to`, or the one on the task). */
  commentOnTask: (input: TaskCommentInput) => request<TaskCommentResponse>('/tasks/comment', { method: 'POST', body: input }),
  /** A project's comments and reviews; brief leaves the reviews' facts and answers out. */
  taskProject: (project: string, brief: boolean, signal?: AbortSignal) =>
    request<TaskProjectResponse>(`/tasks/project?${new URLSearchParams({ project, ...(brief ? { brief: '1' } : {}) }).toString()}`, { signal }),
  /** Your comment on a project's tasks: posted into a running session of the project. */
  commentOnProject: (project: string, text: string) => request<TaskProjectCommentResponse>('/tasks/project-comment', { method: 'POST', body: { project, text } }),
  /** Asks a PC with a session of the project to guess the effort points of its tasks that have none. */
  askTaskEstimate: (project: string) => request<{ ok: true; project: string; remaining: number }>('/tasks/estimate', { method: 'POST', body: { project } }),
  askTaskReview: (input: TaskReviewAskInput) => request<{ project: TaskProject; review: TaskReview; delivery: string }>('/tasks/review', { method: 'POST', body: input }),
  cancelTaskReview: (project: string, review: string) => request<TaskProjectResponse>('/tasks/review-cancel', { method: 'POST', body: { project, review } }),
  taskReviewSuggestion: (input: TaskReviewSuggestionInput) => request<{ project: TaskProject; delivery: string }>('/tasks/review-suggestion', { method: 'POST', body: input }),
  respondFeedback: (input: RespondFeedbackInput) =>
    request<RespondFeedbackResponse>('/feedback/respond', { method: 'POST', body: input }).then(feedbackChanged),
  /** Attaches a file to your answer, while the request is open. */
  /** Closes many requests at once (Auto-close). Done or gone ones come back as skipped. */
  closeManyFeedback: (input: CloseManyFeedbackInput) =>
    request<CloseManyFeedbackResponse>('/feedback/close-many', { method: 'POST', body: input }).then(feedbackChanged),
  addAnswerMedia: (feedbackId: string, file: File, contentType: string) =>
    request<{ stored: FeedbackMedia }>(
      `/feedback/answer-media?${new URLSearchParams({ id: feedbackId, name: file.name }).toString()}`,
      {},
      { bytes: file, contentType },
    ),
  removeAnswerMedia: (feedbackId: string, mediaId: string) =>
    request<{ feedback: Feedback }>('/feedback/answer-media/remove', { method: 'POST', body: { id: feedbackId, media: mediaId } }),
};

/** Fired on window when you read a chat, so the tab's badge counts again at once. */
export const CHAT_CHANGED_EVENT = 'agent-manager:chat-changed';

function chatChanged<T>(result: T): T {
  window.dispatchEvent(new Event(CHAT_CHANGED_EVENT));
  return result;
}

/** Fired on window when you answer, close or reopen feedback, so the tab's badge counts again at once. */
export const FEEDBACK_CHANGED_EVENT = 'agent-manager:feedback-changed';

function feedbackChanged<T>(result: T): T {
  window.dispatchEvent(new Event(FEEDBACK_CHANGED_EVENT));
  return result;
}

/** A picture sent in a chat, for <img> (same origin, so the sign-in cookie goes along). */
export function chatMediaUrl(project: string, mediaId: string): string {
  return `${API_BASE}/chat/media?${new URLSearchParams({ project, media: mediaId }).toString()}`;
}

/** A task's picture, for <img> (same origin, so the sign-in cookie goes along). */
export function taskMediaUrl(project: string, key: string, mediaId: string): string {
  return `${API_BASE}/tasks/media?${new URLSearchParams({ project, key, media: mediaId }).toString()}`;
}

/** A request's picture, clip or sound, for <img>, <video> or <audio> (same origin, so the sign-in cookie goes along). */
export function feedbackMediaUrl(feedbackId: string, mediaId: string): string {
  return `${API_BASE}/feedback/media?${new URLSearchParams({ id: feedbackId, media: mediaId }).toString()}`;
}

/** Where the browser goes to allow Google Drive; Google sends it back to Settings. */
export const DRIVE_CONNECT_URL = `${API_BASE}/assets/drive/connect`;
export const YOUTUBE_CONNECT_URL = `${API_BASE}/assets/youtube/connect`;
/** The same sign-in in a tab of its own, so the page that opened it keeps what's filled in. */
export const youtubeConnectTabUrl = (playlists: boolean) => `${YOUTUBE_CONNECT_URL}?tab=1${playlists ? '&playlists=1' : ''}`;
/** The same sign-in, also asking to make playlists and add videos to them. */
export const YOUTUBE_PLAYLISTS_URL = `${YOUTUBE_CONNECT_URL}?playlists=1`;

/**
 * An asset's file, for <img>, <video> or <audio>, or a download. The API sends the browser on to
 * storage. With `version`, that version's file (the browser keeps it); without, always the latest.
 */
export function assetFileUrl(id: string, download = false, version?: number): string {
  return `${API_BASE}/assets/file?${new URLSearchParams({ id, ...(download ? { download: '1' } : {}), ...(version ? { version: String(version) } : {}) }).toString()}`;
}

/** An asset's link to copy and paste: opened in a tab it's always served by the manager, never sent to storage. */
export function assetLinkUrl(id: string): string {
  return `${location.origin}${API_BASE}/assets/file?${new URLSearchParams({ id, link: '1' }).toString()}`;
}

/** A release's screenshot, for <img> (same origin, so the sign-in cookie goes along). */
export function releaseScreenshotUrl(releaseId: string, shotId: string): string {
  return `${API_BASE}/releases/screenshot?${new URLSearchParams({ id: releaseId, shot: shotId }).toString()}`;
}

/** Who is signed in, from the site's built-in auth. Used to name a non-owner account. */
export async function fetchSignedInName(): Promise<string | null> {
  try {
    const res = await fetch('/.auth/me', { credentials: 'same-origin' });
    if (!res.ok) return null;
    const body = (await res.json()) as { clientPrincipal?: { userDetails?: unknown } | null };
    const name = body.clientPrincipal?.userDetails;
    return typeof name === 'string' && name ? name : null;
  } catch {
    return null;
  }
}

export function loginUrl(returnTo: string): string {
  return `/.auth/login/github?post_login_redirect_uri=${encodeURIComponent(returnTo)}`;
}

export const LOGOUT_URL = '/.auth/logout';

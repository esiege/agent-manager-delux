// The Chat tab: the person asks a project's agent anything ("where's the UI story at?"). Each question
// goes to a PC that has a session of the project, as a message in its inbox; that PC's agentctl starts
// a fresh, read-only Claude Code session in the project's folder (agentctl chat-run), which gets the
// manager's state of the project (sessions, loops, tasks, feedback) and answers in Markdown. The
// answer names tasks, loops, sessions and feedback requests as tags ([[task:T-12]]), which the page
// shows as small badges that open them. Threads are kept on the project's document (TaskProject.chats).

import { connectorSpecLabel, readConnectorSpec } from './connectors';
import type { Asset } from './assets';
import type { Agent, Feedback, FeedbackMedia, Loop, Release } from './contract';
import { RELEASE_TYPE_LABEL, releasedAtOf, releaseTypeOf } from './contract';
import type { ReleaseRequest } from './releaseSettings';
import { checkEpicConfig, type EpicConfig } from './epic';
import { checkSteamConfig, type SteamConfig } from './steam';
import { effectiveState } from './state';
import { WORK_TYPES, type WorkType } from './contract';
import { TASK_PRIORITIES, TASK_PRIORITY_LABEL, TASK_STATUSES, TASK_STATUS_LABEL, type TaskPoints, type TaskPriority, type TaskStatus, type TaskSummary, taskPointsOf } from './tasks';

export const CHAT_LIMITS = {
  /** Threads kept per project, newest first. */
  threadsKept: 20,
  /** Messages kept per thread, oldest dropped first. */
  messagesKept: 40,
  /** A question's text. Past `inlineLength` it's kept in the media store (ChatLongText), so it doesn't fill the project's document. */
  questionLength: 2_000_000,
  inlineLength: 8000,
  /** What a long message shows until all of it is asked for. */
  previewLength: 1500,
  /** Long messages up to this much together go in a PC's prompt; past it they're files the session reads in parts. */
  promptLength: 300_000,
  /** A question carried in the Chat tab's address (?ask=). */
  askLength: 4000,
  /** Pictures on one question. */
  pictures: 6,
  /** A picture's size, uploaded. */
  pictureBytes: 10 * 1024 * 1024,
  /** The largest picture the cloud is sent (the API takes 5 MB a picture, in base64). */
  cloudPictureBytes: 3_700_000,
  answerLength: 60_000,
  /** The answer so far shown while it's written. */
  partialLength: 60_000,
  /** A loop's instructions, in a change an answer proposes. */
  changeLength: 40_000,
  /** Changes one answer may propose. */
  changesPerAnswer: 25,
  titleLength: 80,
  /** Messages queued while a question waits. */
  queued: 10,
  /** A question no PC picked up in this long has failed. */
  pickUpMs: 5 * 60_000,
  /** A question picked up and not answered in this long has failed. */
  answerMs: 15 * 60_000,
  /** A question asked in the cloud and not answered in this long has failed (the page that asked was closed). */
  cloudMs: 3 * 60_000,
  /** A new name for a chat that hasn't come in this long isn't coming. */
  nameMs: 5 * 60_000,
  /** How much of a chat is read to name it; past it, its longest messages lose their middles. */
  nameReads: 300_000,
} as const;

/** Where a question is answered: a PC with a session of the project (the cloud when none can), only a PC, or the cloud. */
export type ChatWhere = 'auto' | 'pc' | 'cloud';
export const CHAT_WHERE: readonly ChatWhere[] = ['auto', 'pc', 'cloud'];
/** While a question waits, what a new message does: wait in the queue, or join it, so one answer covers both. */
export type ChatSend = 'queue' | 'now';

/** Every question of the thread waiting for an answer: the first, then those sent alongside it. */
export function chatWaiting(t: Pick<ChatThread, 'pending' | 'alongside'>): ChatPending[] {
  return [...(t.pending ? [t.pending] : []), ...(t.alongside ?? [])];
}

/** The answerer's name for a question asked in the cloud, where a PC's name goes otherwise. */
export const CHAT_CLOUD = 'cloud';

export const CHAT_TAG_KINDS = ['task', 'loop', 'agent', 'feedback', 'asset', 'release'] as const;
export type ChatTagKind = (typeof CHAT_TAG_KINDS)[number];

/** What a tag in an answer stands for, as the manager knew it when the answer came. */
export interface ChatRef {
  kind: ChatTagKind;
  id: string;
  label: string;
  /** A word or two: the task's status, the session's state, the loop's status. */
  status?: string | null;
  /** For a task: its title. */
  detail?: string | null;
  /** For a task: its effort points, when it has them. */
  points?: TaskPoints;
  /** For an asset: what the page shows under the answer (a picture, a player, or a download). */
  media?: import('./assets').AssetKind;
}

/** A message too long for the thread: its `text` is only the start, and the whole is at GET /chat/text. */
export interface ChatLongText {
  id: string;
  /** The whole text's length. */
  chars: number;
}

/** GET /api/v1/chat/text?project=&id=, as the owner or with a machine key: a long message's whole text. */
export interface ChatTextResponse {
  text: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'agent';
  text: string;
  /** Set when `text` is only the start of a long message. */
  long?: ChatLongText;
  at: string;
  /** The person's login, for a question. */
  by?: string;
  /** For an answer: the PC it ran on and how long it took. */
  machine?: string;
  seconds?: number | null;
  /** The tags its text has that the manager knows. */
  refs?: ChatRef[];
  /** For an answer: the changes it makes (tasks) or proposes, which the person applies or dismisses. */
  changes?: ChatChange[];
  /** For a question: the pictures the person sent with it (GET /chat/media). For a feedback request brought here: all its files. */
  media?: FeedbackMedia[];
  /** The feedback request this message is, brought here with "Chat about it": nothing was asked yet. */
  feedback?: { id: string; title: string; agentName: string };
  /** Captions for `media`, by file name. */
  captions?: Record<string, string>;
  /** For an answer: the question it answers. Missing from older answers (they answer the question before them). */
  answers?: string;
}

// ---- Capabilities: what the chat may do beyond answering, each turned on in its settings ----

export const CHAT_CAPABILITIES = ['loop-instructions', 'tasks', 'connectors', 'stores'] as const;
export type ChatCapability = (typeof CHAT_CAPABILITIES)[number];

export const CHAT_CAPABILITY_INFO: Record<ChatCapability, { title: string; detail: string }> = {
  'loop-instructions': {
    title: 'Change loops’ instructions',
    detail:
      'When you ask for it, or agree to a change it suggests, the agent writes a loop’s new instructions. The change shows under its answer; nothing changes until you apply it.',
  },
  tasks: {
    title: 'Add and edit tasks',
    detail:
      'When you ask for it, or agree to one it suggests, the agent writes new tasks for the Tasks tab, or changes to tasks there (status, priority, title, loop, a line added to the description). Each shows under its answer. A new task waits for you to approve it, unless Auto-approve tasks is on; a change to a task is made at once. A cheaper way to do a task waits for you to approve it too.',
  },
  connectors: {
    title: 'Add skills, plugins and MCP servers',
    detail:
      'When you ask for one, or the work needs one, the agent proposes a skill, a plugin or an MCP server to add, for this project or every session. Each shows under its answer; applied, it goes to the PCs (a project’s skill goes to its repo as a task). PCs add them only with messages on.',
  },
  stores: {
    title: 'Set up Steam and Epic releases',
    detail:
      'Ask it to set up a release profile for a game, and it guides you through it. The profile shows under its answer; nothing is saved until you apply it. It can’t release anything to players.',
  },
};

/** On until the person turns it off: it only answers someone who asks to set a store up, and nothing is saved until Apply. */
const ON_AT_FIRST: readonly ChatCapability[] = ['stores'];
export const chatCapabilityOn = (s: Pick<ChatSettings, 'capabilities'>, c: ChatCapability): boolean => s.capabilities[c] ?? ON_AT_FIRST.includes(c);

/** The Chat tab's settings: the capabilities turned on or off (chatCapabilityOn says what one is before that). */
export interface ChatSettings {
  capabilities: Partial<Record<ChatCapability, boolean>>;
  /**
   * "Auto-approve tasks", the switch by the chat's box: new tasks go on the board as the answer comes, without waiting for Approve.
   * The chat may add tasks (as with the tasks capability), and is asked to add one whenever the talk turns up work worth doing, not
   * only when the person asks.
   */
  autoTasks?: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export const CHAT_SETTINGS_DEFAULT: ChatSettings = { capabilities: {}, updatedAt: null, updatedBy: null };

/** POST /api/v1/chat/settings: only the capabilities given change. */
export interface ChatSettingsInput {
  capabilities?: Partial<Record<ChatCapability, boolean>>;
  autoTasks?: boolean;
}

interface ChatChangeBase {
  id: string;
  status: 'proposed' | 'applied' | 'dismissed';
  doneAt?: string | null;
  doneBy?: string | null;
  /** Applied by itself when the answer came (a task added or changed). */
  auto?: boolean;
  /** The PC asked to open a session of its own for the task ("Start task"). */
  started?: string;
}

/** New instructions for a loop. */
export interface ChatLoopChange extends ChatChangeBase {
  kind: 'loop-instructions';
  /** The loop's id and name. */
  loop: string;
  loopName: string;
  /** The loop's instructions as the answer would have them. */
  text: string;
  /** Its instructions when the answer came, and their revision: applying fails if they changed since. */
  before: string;
  baseRev: number;
}

/** What a chat may set on a task. */
export interface ChatTaskFields {
  title?: string;
  /** A new task's description (Markdown). */
  body?: string;
  /** Added to an existing task's description, as a paragraph of its own. */
  bodyAppend?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  group?: string | null;
  loop?: string | null;
  points?: TaskPoints | null;
  type?: WorkType | null;
  note?: string | null;
}

export const CHAT_TASK_FIELDS = ['title', 'body', 'bodyAppend', 'status', 'priority', 'group', 'loop', 'points', 'type', 'note'] as const;

/** A new task, or a change to one. */
export interface ChatTaskChange extends ChatChangeBase {
  kind: 'task';
  /** The task changed; null for a new one (its key once applied: `created`). */
  key: string | null;
  /** Its title, for the card: the new one, else the one it has. */
  title: string;
  fields: ChatTaskFields;
  /** For a change: what the fields changed held when the answer came. Applying fails if one changed since. */
  before: ChatTaskFields | null;
  /** For a change that leaves its effort as it was: the points the task has. */
  points?: TaskPoints;
  /** The key the new task got. */
  created?: string | null;
}

/** A cheaper way to do a task: one press swaps it into the task and brings its effort down. */
export interface ChatSavingChange extends ChatChangeBase {
  kind: 'saving';
  /** The task's key; null while it's one the same answer adds that isn't on the board (`newTask`). */
  key: string | null;
  /** The id of the change, in the same answer, that adds the task. */
  newTask?: string;
  taskTitle: string;
  /** The idea in a few words ("Use the backgrounds we have"), and what it means, given up included. */
  title: string;
  idea: string;
  /** The task's effort now and with this. Applying fails if the task's changed since. */
  from: TaskPoints;
  to: TaskPoints;
}

/** A skill, plugin or MCP server to add (the Connectors tab). */
export interface ChatConnectorChange extends ChatChangeBase {
  kind: 'connector';
  title: string;
  spec: import('./connectors').ConnectorSpec;
  /** The project it's for; null: every session on the PCs. */
  project: string | null;
  /** The install it made, once applied, and the task a project's skill made. */
  install?: string | null;
  created?: string | null;
}

/** A change an answer proposes. */
export type ChatChange = ChatLoopChange | ChatTaskChange | ChatConnectorChange | ChatSavingChange | ChatStoreChange;

/** A game's release profile for a store (the Releases tab). Promotions, and starting an upload, aren't the chat's to do. */
export interface ChatStoreChange extends ChatChangeBase {
  kind: 'store';
  title: string;
  profile: ({ store: 'steam' } & Omit<SteamConfig, 'game' | 'promotions'>) | ({ store: 'epic' } & Omit<EpicConfig, 'game'>);
}

/** POST /api/v1/chat/change: the person applies or dismisses a proposed change. */
export interface ChatChangeInput {
  project: string;
  thread: string;
  message: string;
  /** The change's id, or CHAT_ALL_CHANGES for every one still proposed on the message. */
  change: string;
  /** start ("Start task"): applies it if it isn't yet, then starts its task as Start task does. One task at a time. */
  action: 'apply' | 'dismiss' | 'start';
}

/** ChatChangeInput.change for all of a message's proposed changes at once. */
export const CHAT_ALL_CHANGES = '*';

/** POST /api/v1/chat/change's answer. */
export interface ChatChangeResponse {
  thread: ChatThread;
  /** The change acted on; with CHAT_ALL_CHANGES, the last one done. */
  change: ChatChange | null;
  /** With CHAT_ALL_CHANGES: those done, and why each other one couldn't be. */
  done?: ChatChange[];
  failed?: { change: string; title: string; reason: string }[];
  /** With start: why the task, though approved, wasn't started. */
  notStarted?: string;
}

/** The question waiting for an answer. */
export interface ChatPending {
  /** The question's message id; when several are answered together, the latest's. */
  question: string;
  /** Earlier messages the same answer covers: a message sent at once joins the question waiting. */
  also?: string[];
  /** Answered in the cloud on the API key, not on a PC: machine is CHAT_CLOUD and agentId, messageId empty. */
  cloud?: boolean;
  askedAt: string;
  machine: string;
  agentId: string;
  /** The queued inbox message that carries it. */
  messageId: string;
  /** When the PC picked it up and started its session. */
  startedAt: string | null;
}

/** A new name for the chat on its way: Claude is reading the thread, on a PC or in the cloud. */
export interface ChatNaming {
  /** Stands where a question's id goes (the inbox message, chat/job and chat/answer), so any agentctl that answers chats can do it. */
  id: string;
  askedAt: string;
  /** CHAT_CLOUD in the cloud. */
  machine: string;
}

export interface ChatThread {
  id: string;
  /** The first question, cut short, until the person has the chat renamed. */
  title: string;
  by: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
  pending: ChatPending | null;
  /** Why the latest question got no answer. Cleared by the next one. */
  failed: string | null;
  /** The Claude Code session that answered last, and its PC: a follow-up there resumes it. */
  sessionId: string | null;
  machine: string | null;
  /** Messages the person sent while a question waited: they go out together, as the next question, when it's answered. */
  queue?: ChatQueued[];
  /** The question the person stopped: a late answer to it is dropped. */
  stopped?: string | null;
  /** Only on chats from before 1.54.63: questions sent while `pending` waited, each answered on its own. The next message joins them all. */
  alongside?: ChatPending[];
  /** Pictures on no message now (queued and stopped, or on a question edited away): still served, so they can be sent again. */
  held?: FeedbackMedia[];
  /** When the person last read it; an answer after it is unread. Chats from before it was kept are read. */
  seenAt?: string;
  /** Set while a new name is being made. */
  naming?: ChatNaming | null;
  /** Why the last new name asked for didn't come. */
  nameFailed?: string | null;
}

/** How many answers came that the person hasn't read. */
export function chatUnreadCount(t: ChatThread): number {
  const seen = t.seenAt;
  if (!seen) return 0;
  return t.messages.filter((m) => m.role === 'agent' && m.at > seen).length;
}

/** An answer came that the person hasn't read. */
export const chatUnread = (t: ChatThread): boolean => chatUnreadCount(t) > 0;

/** GET /chat/unread: chats with an answer not read yet, in all and by project. */
export interface ChatUnreadResponse {
  count: number;
  projects: Record<string, number>;
}

/** A message sent while the chat was busy. */
export interface ChatQueued {
  id: string;
  text: string;
  /** As ChatMessage's. */
  long?: ChatLongText;
  at: string;
  by: string;
  where: ChatWhere;
  media?: FeedbackMedia[];
}

/** The thread's `failed` when the person stopped the question. */
export const CHAT_STOPPED = 'Stopped';

/** POST /api/v1/chat/stop {"project","thread"}: stops the question waiting; the queued messages come back, for the input box. */
export interface ChatStopResponse {
  thread: ChatThread;
  queued: string[];
  /** The queued messages' pictures, for the input box. */
  queuedMedia?: FeedbackMedia[];
}

/** POST /api/v1/chat/edit: the person rewrites one of their questions; the chat goes back to it and asks again. */
export interface ChatEditInput {
  project: string;
  thread: string;
  message: string;
  text: string;
  where?: ChatWhere;
  /** Its pictures; missing: those it had. */
  media?: FeedbackMedia[];
}

/**
 * POST /api/v1/chat/unqueue {"project","thread","id"}: takes a queued message out.
 * POST /api/v1/chat/send-queued, the same body: sends it now, joining the question waiting. Both answer 409 once it's gone out.
 */
export interface ChatUnqueueInput {
  project: string;
  thread: string;
  id: string;
}

/** GET /api/v1/chat?project=: the project's threads, newest first; and the projects there are to chat with. */
export interface ChatResponse {
  project: string | null;
  threads: ChatThread[];
  projects: string[];
  /** Whether questions can be answered in the cloud, and the key's last characters. Missing from an older API. */
  cloud?: ChatCloud;
  /** Missing from an older API. */
  settings?: ChatSettings;
  /** The status now of each task the threads' cards added, changed or offer a cheaper way for, by key. One that's gone isn't there. */
  taskStatus?: Record<string, TaskStatus>;
  /** Those of them in the queue of a loop that is running (loopAtWork), by key, with the loop's name: the cards leave these to it. */
  taskLoop?: Record<string, string>;
}

/** The key of the task a change is about; null for other changes, and a task not added yet. */
export const chatChangeTask = (c: ChatChange): string | null => (c.kind === 'task' ? (c.created ?? c.key) : c.kind === 'saving' ? c.key : null);

export interface ChatCloud {
  /** An API key is set: on the Chat tab, or as the site's ANTHROPIC_API_KEY. */
  ready: boolean;
  /** Its last four characters. */
  hint: string | null;
  /** Set on the Chat tab (it can be changed there) or by the site's settings. */
  from: 'tab' | 'site' | null;
}

/** The API key cloud answers run on, as it's kept (never sent to the page). */
export interface ChatKeyRecord {
  key: string;
  setAt: string;
  setBy: string;
}

/** POST /api/v1/chat/key {"key"}: sets the key; an empty key removes it. */
export interface ChatKeyInput {
  key: string;
}

/** POST /api/v1/chat, as the owner: a question, in a new thread or a thread of the project. */
export interface ChatAskInput {
  project: string;
  thread?: string;
  /** May be empty when it has pictures. */
  text: string;
  /** Missing: auto. */
  where?: ChatWhere;
  /** While a question waits: "queue" (missing) holds it until the answer comes; "now" sends it at once: the answer starts over and covers both. */
  send?: ChatSend;
  /** Pictures uploaded first with POST /chat/media, as it answered. */
  media?: FeedbackMedia[];
}

/** POST /api/v1/chat/media?project=&name=, as the owner: the picture itself is the body. */
/** GET /chat/partial: the answer so far, empty when there's none yet. */
export interface ChatPartialResponse {
  text: string;
  /** What the session is doing now, on a PC: "Reading ChatPage.tsx". */
  doing?: string | null;
  /** What it did on the way, oldest first: what it thought, the files it read and searched, what it wrote between. */
  steps?: ChatStep[];
}

/** One step on the way to an answer, shown while it's written. */
export interface ChatStep {
  /** Its place among all the steps, from 0: stays the same as more come. */
  n: number;
  kind: 'thinking' | 'tool' | 'note';
  /** "Thinking", "Reading ChatPage.tsx", "Wrote". */
  title: string;
  /** What it thought, what the tool was given, or what it wrote. */
  detail: string;
  /** What the tool gave back, cut short; null while it runs. */
  result?: string | null;
  /** From a working session (live.ts): only what the tool was for is sent, never what it was given or gave back. */
  brief?: boolean;
}

/** The steps kept for the page: the latest, each cut short. */
export const CHAT_STEP_LIMITS = { steps: 40, detail: 3000, result: 1200, title: 120 } as const;

const cutTo = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** Steps as sent and kept: the latest CHAT_STEP_LIMITS.steps, each field cut short; anything malformed left out. */
export function clipSteps(raw: unknown): ChatStep[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatStep[] = [];
  for (const v of raw) {
    if (!v || typeof v !== 'object') continue;
    const s = v as Record<string, unknown>;
    if (typeof s.n !== 'number' || !Number.isFinite(s.n) || typeof s.title !== 'string' || typeof s.detail !== 'string') continue;
    if (s.kind !== 'thinking' && s.kind !== 'tool' && s.kind !== 'note') continue;
    out.push({
      n: Math.max(0, Math.round(s.n)),
      kind: s.kind,
      title: cutTo(s.title, CHAT_STEP_LIMITS.title),
      detail: cutTo(s.detail, CHAT_STEP_LIMITS.detail),
      ...(typeof s.result === 'string' ? { result: cutTo(s.result, CHAT_STEP_LIMITS.result) } : s.kind === 'tool' ? { result: null } : {}),
      ...(s.brief === true ? { brief: true } : {}),
    });
  }
  return out.slice(-CHAT_STEP_LIMITS.steps);
}

/** POST /api/v1/chat/feedback {"id"}, as the owner: a feedback request, as the first message of a chat. */
export interface ChatFeedbackResponse {
  project: string;
  thread: ChatThread;
  /** As it is now: closed as moved, or still open when it's a blocker. */
  feedback: Feedback;
}

export interface ChatMediaResponse {
  stored: FeedbackMedia;
}

export interface ChatAskResponse {
  thread: ChatThread;
  /** The chat was busy: the message waits in its queue. */
  queued?: boolean;
  /** Where the question went, in a sentence. */
  delivery: string;
  /** The page asks POST /api/v1/chat/cloud next, which answers it. */
  cloud?: boolean;
}

/** What an inbox message carries when it's a chat question for agentctl to answer, not text for a session. */
export interface ChatMessageOrder {
  project: string;
  thread: string;
  question: string;
}

/** GET /api/v1/chat/job?project=&thread=, with a machine key. */
export interface ChatJob {
  prompt: string;
  /** The session to resume: the one that answered the thread last, when it ran on this PC. */
  resume: string | null;
  /** As LoopReviewJob's: the API key reviews run on, from the Subscriptions tab. */
  apiKey?: { id: string; name: string } | null;
  /** As LoopReviewJob's. */
  plans?: { id: string; name: string }[];
  /** Pictures for the session to look at: the question's, and those on the tasks it names. Missing from an older API. */
  pictures?: ChatPicture[];
  /** Messages too long for the prompt, for agentctl to save as files the session reads. Only when asked for with files=1. */
  texts?: ChatTextFile[];
}

/** A long message given to a session as a file. */
export interface ChatTextFile {
  id: string;
  chars: number;
  /** The file's name, as the prompt calls it. */
  name: string;
  /** Its address under /api/v1, for a machine key: a ChatTextResponse. */
  path: string;
}

/** A picture a chat session is shown, and where agentctl fetches it. */
export interface ChatPicture {
  id: string;
  contentType: string;
  name: string | null;
  bytes: number;
  /** Its address under /api/v1, for a machine key. */
  path: string;
  /** What it is, for the prompt: "sent with the question", "on T-12". */
  about: string;
}

/** POST /api/v1/chat/answer, with a machine key: the answer, or why there is none. */
export interface ChatAnswerInput {
  project: string;
  thread: string;
  question: string;
  machine: string;
  text?: string;
  failed?: string;
  sessionId?: string | null;
  seconds?: number | null;
}

// ---- Tags ----

const TAG = /\[\[(task|loop|agent|feedback|asset|release):([^\]|\n]{1,120})(?:\|([^\]\n]{1,120}))?\]\]/g;

export interface ChatTagMatch {
  kind: ChatTagKind;
  id: string;
  /** The label the answer gave it, if any. */
  label: string | null;
  start: number;
  end: number;
}

/** The tags a text has, in order: [[task:T-12]], [[loop:<id>|Boss loop]]. */
export function chatTagsIn(text: string): ChatTagMatch[] {
  return [...text.matchAll(TAG)].map((m) => ({
    kind: m[1] as ChatTagKind,
    id: m[2]!.trim(),
    label: m[3]?.trim() || null,
    start: m.index!,
    end: m.index! + m[0].length,
  }));
}

// ---- Changes an answer proposes ----

const CHANGE_START = /^\s*\[\[change:(loop-instructions|task|connector|saving|store)(?::(\[\[loop:[^\]\n]{1,120}\]\]|[^\]\n]{1,120}))?\]\]\s*$/;
const CHANGE_END = /^\s*\[\[\/change\]\]\s*$/;
const FENCE = /^\s*(```|~~~)[\w-]*\s*$/;

export interface ChatChangeMatch {
  kind: 'loop-instructions' | 'task' | 'connector' | 'saving' | 'store';
  /** For loop instructions: the loop's id or name, as the answer gave it. */
  arg: string;
  text: string;
}

/**
 * The change blocks an answer has, and its text without them. Forgiving: a block in a code fence, or
 * with no closing line (it runs to the end), still counts.
 */
export function chatChangesIn(answer: string): { text: string; changes: ChatChangeMatch[] } {
  const lines = answer.split(/\r?\n/);
  const kept: string[] = [];
  const changes: ChatChangeMatch[] = [];
  let open: { kind: ChatChangeMatch['kind']; arg: string; body: string[] } | null = null;
  /** A block just ended: a fence line right after it closes the fence it was in. */
  let justClosed = false;
  const close = () => {
    if (!open) return;
    const body = [...open.body];
    while (body.length && !body[0]!.trim()) body.shift();
    while (body.length && !body.at(-1)!.trim()) body.pop();
    // A fence around the whole body is the block's, not the text's.
    if (body.length > 1 && FENCE.test(body[0]!) && FENCE.test(body.at(-1)!)) {
      body.shift();
      body.pop();
    }
    // The tag form of a loop, [[loop:<id>]] or loop:<id>, names it too.
    const arg = open.arg.trim().replace(/^\[*loop:/, '').replace(/\]+$/, '').trim();
    changes.push({ kind: open.kind, arg, text: body.join('\n').trim() });
    open = null;
    justClosed = true;
  };
  for (const line of lines) {
    if (open) {
      if (CHANGE_END.test(line)) close();
      else open.body.push(line);
      continue;
    }
    const start = CHANGE_START.exec(line) ?? CHANGE_START.exec(line.replace(/^\s*(```|~~~)[\w-]*\s*/, ''));
    if (start) {
      // A fence opened just before the block is the block's.
      if (kept.length && FENCE.test(kept.at(-1)!)) kept.pop();
      open = { kind: start[1] as ChatChangeMatch['kind'], arg: start[2] ?? '', body: [] };
      continue;
    }
    if (justClosed && FENCE.test(line)) {
      justClosed = false;
      continue;
    }
    if (line.trim()) justClosed = false;
    kept.push(line);
  }
  close();
  return { text: kept.join('\n').replace(/\n{3,}/g, '\n\n').trim(), changes };
}
/** What a chat may do, for reading its changes: the capabilities on. */
export type ChatCan = Partial<Record<ChatCapability, boolean>>;

/**
 * The proposed changes the state knows how to make (one per loop, the last given; tasks in order),
 * and a line for each one that couldn't be read, for the person.
 */
export function chatChanges(found: ChatChangeMatch[], state: ChatState, can: ChatCan, makeId: () => string): { changes: ChatChange[]; problems: string[] } {
  const loops = new Map<string, ChatLoopChange>();
  const tasks: ChatTaskChange[] = [];
  const connectors: ChatConnectorChange[] = [];
  const savings: string[] = [];
  /** One for each store, the last given. */
  const stores = new Map<string, ChatStoreChange>();
  const problems: string[] = [];
  for (const c of found) {
    if (c.kind === 'loop-instructions') {
      if (!can['loop-instructions']) continue;
      const l = state.loops.find((x) => x.id === c.arg) ?? state.loops.find((x) => fold(x.name) === fold(c.arg) || fold(x.title) === fold(c.arg));
      if (!l) {
        problems.push(`New instructions were written for a loop the manager doesn't know ("${clip(c.arg, 60)}")`);
        continue;
      }
      if (!c.text || c.text.length > CHAT_LIMITS.changeLength) {
        problems.push(`The new instructions for ${l.title || l.name} were ${c.text ? 'too long' : 'empty'}`);
        continue;
      }
      if ((l.instructions ?? '').trim() === c.text) continue;
      loops.set(l.id, { id: makeId(), kind: 'loop-instructions', loop: l.id, loopName: l.title || l.name, text: c.text, before: l.instructions ?? '', baseRev: l.instructionsRev, status: 'proposed' });
    } else if (c.kind === 'connector') {
      if (!can.connectors) continue;
      const k = chatConnectorChange(c.text, state, makeId);
      if (typeof k === 'string') problems.push(k);
      else connectors.push(k);
    } else if (c.kind === 'store') {
      if (!can.stores) continue;
      const s = chatStoreChange(c.text, makeId);
      if (typeof s === 'string') problems.push(s);
      else stores.set(s.profile.store, s);
    } else if (c.kind === 'saving') {
      if (can.tasks) savings.push(c.text);
    } else {
      if (!can.tasks) continue;
      const t = chatTaskChange(c.text, state, makeId);
      if (typeof t === 'string') problems.push(t);
      else if (t) tasks.push(t);
    }
  }
  // Read last: a saving can be on a task this answer adds or makes bigger.
  const cheaper: ChatSavingChange[] = [];
  for (const text of savings) {
    const s = chatSavingChange(text, state, tasks, makeId);
    if (typeof s === 'string') problems.push(s);
    else cheaper.push(s);
  }
  const changes = [...loops.values(), ...tasks, ...connectors, ...stores.values(), ...cheaper];
  if (changes.length > CHAT_LIMITS.changesPerAnswer) problems.push(`Only the first ${CHAT_LIMITS.changesPerAnswer} changes are shown`);
  return { changes: changes.slice(0, CHAT_LIMITS.changesPerAnswer), problems };
}

const oneOf = <T>(list: readonly T[], v: unknown): v is T => list.includes(v as T);

/** A store block's JSON as a change, or why it can't be one. */
function chatStoreChange(text: string, makeId: () => string): ChatStoreChange | string {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return 'A release profile wasn’t valid JSON';
  }
  if (raw?.store === 'steam') {
    // Models write the app ID as text as often as not. The SteamID must be text: as a number it loses digits.
    const checked = checkSteamConfig({ ...raw, appId: Number(raw.appId), promotions: false });
    if (!checked.ok) return `The Steam profile couldn’t be read (${checked.error})`;
    const { promotions: _, ...value } = checked.value;
    return { id: makeId(), kind: 'store', title: 'Steam release profile', profile: { store: 'steam', ...value }, status: 'proposed' };
  }
  if (raw?.store === 'epic') {
    const checked = checkEpicConfig(raw);
    if (!checked.ok) return `The Epic profile couldn’t be read (${checked.error})`;
    return { id: makeId(), kind: 'store', title: 'Epic release profile', profile: { store: 'epic', ...checked.value }, status: 'proposed' };
  }
  return 'A release profile was for a store the manager doesn’t know';
}

/** A connector block's JSON as a change, or why it can't be one. "forProject": false makes it for every session. */
function chatConnectorChange(text: string, state: ChatState, makeId: () => string): ChatConnectorChange | string {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return 'A connector to add wasn’t valid JSON';
  }
  const spec = readConnectorSpec(raw);
  if (typeof spec === 'string') return `A connector to add couldn’t be read (${spec})`;
  const project = (raw as Record<string, unknown>).forProject === false ? null : state.project;
  return { id: makeId(), kind: 'connector', title: connectorSpecLabel(spec), spec, project, status: 'proposed' };
}

/** A saving block's JSON as a change, or why it can't be one. "task" is a key, or the title of a task the same answer adds. */
function chatSavingChange(text: string, state: ChatState, tasks: ChatTaskChange[], makeId: () => string): ChatSavingChange | string {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return 'A cheaper way wasn’t valid JSON';
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'A cheaper way wasn’t a JSON object';
  const r = raw as Record<string, unknown>;
  const word = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const named = word(r.task ?? r.key, 200);
  const title = word(r.title, 120);
  const idea = word(r.idea, 2000);
  const to = taskPointsOf(r.points);
  if (!named || !title || !idea || !to) return 'A cheaper way was missing its task, title, idea or points';
  const task = state.tasks.find((t) => fold(t.key) === fold(named));
  const change = task ? tasks.filter((c) => c.key === task.key && c.fields.points !== undefined).at(-1) : tasks.find((c) => !c.key && fold(c.title) === fold(named));
  if (!task && !change) return `A cheaper way was written for a task the manager doesn't know (${clip(named, 60)})`;
  const from = (change ? change.fields.points : task?.points) ?? null;
  if (!from || to >= from) return `The cheaper way "${clip(title, 60)}" doesn't bring the task's effort down`;
  return { id: makeId(), kind: 'saving', key: task?.key ?? null, ...(task ? {} : { newTask: change!.id }), taskTitle: task?.title ?? change!.title, title, idea, from, to, status: 'proposed' };
}

/** A task block's JSON as a change, or why it can't be one; null when it changes nothing. */
function chatTaskChange(text: string, state: ChatState, makeId: () => string): ChatTaskChange | string | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return 'A task change wasn’t valid JSON';
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'A task change wasn’t a JSON object';
  const r = raw as Record<string, unknown>;
  const fields: ChatTaskFields = {};
  const text_ = (name: 'title' | 'body' | 'bodyAppend', max: number) => {
    const v = r[name];
    if (typeof v === 'string' && v.trim()) fields[name] = v.trim().slice(0, max);
  };
  text_('title', 200);
  text_('body', 20_000);
  text_('bodyAppend', 20_000);
  for (const name of ['group', 'loop', 'note'] as const) {
    const v = r[name];
    if (v === null) fields[name] = null;
    else if (typeof v === 'string') fields[name] = v.trim().slice(0, name === 'note' ? 500 : 120) || null;
  }
  if (oneOf(TASK_STATUSES, r.status)) fields.status = r.status;
  if (oneOf(TASK_PRIORITIES, r.priority)) fields.priority = r.priority;
  if (r.points === null) fields.points = null;
  else fields.points = taskPointsOf(r.points) ?? undefined;
  if (fields.points === undefined) delete fields.points;
  if (r.type === null) fields.type = null;
  else if (oneOf(WORK_TYPES, r.type)) fields.type = r.type;
  const key = typeof r.key === 'string' && r.key.trim() ? r.key.trim() : null;
  if (!key) {
    if (!fields.title) return 'A new task had no title';
    delete fields.bodyAppend;
    return { id: makeId(), kind: 'task', key: null, title: fields.title, fields, before: null, status: 'proposed' };
  }
  const t = state.tasks.find((x) => fold(x.key) === fold(key));
  if (!t) return `A change was written for a task the manager doesn't know (${clip(key, 20)})`;
  // A task's description isn't in the state: it can be added to, not replaced.
  delete fields.body;
  const before: ChatTaskFields = {};
  const now: Record<string, unknown> = { title: t.title, status: t.status, priority: t.priority ?? 'normal', group: t.group, loop: t.loop ?? null, points: t.points ?? null, type: t.type, note: t.note };
  for (const name of Object.keys(fields) as (keyof ChatTaskFields)[]) {
    if (name === 'bodyAppend') continue;
    if ((now[name] ?? null) === (fields[name] ?? null)) delete fields[name];
    else (before as Record<string, unknown>)[name] = now[name] ?? null;
  }
  if (!Object.keys(fields).length) return null;
  return { id: makeId(), kind: 'task', key: t.key, title: fields.title ?? t.title, fields, before, ...(fields.points === undefined && t.points ? { points: t.points } : {}), status: 'proposed' };
}

const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** What the manager knows of a project, for the prompt and for resolving an answer's tags. */
export interface ChatState {
  project: string;
  agents: Agent[];
  loops: Loop[];
  tasks: TaskSummary[];
  feedback: Feedback[];
  /** The Assets tab's files for the project (and those for any project); left out by older callers. */
  assets?: Asset[];
  /** Where new asset files go. */
  assetStorage?: 'manager' | 'drive';
  /** The project's releases (the Releases tab), and the release the person asked for that hasn't gone out. */
  releases?: Release[];
  releaseRequest?: (ReleaseRequest & { taskStatus: TaskStatus | null }) | null;
}

/** The refs an answer's tags stand for; tags the state doesn't know are left out (the page shows them as text). */
export function chatRefs(text: string, state: ChatState, now: number): ChatRef[] {
  const out: ChatRef[] = [];
  const seen = new Set<string>();
  for (const tag of chatTagsIn(text)) {
    const ref = resolve(tag, state, now);
    // Named once by id and once by name, it's still one.
    if (!ref || seen.has(`${ref.kind}:${ref.id}`)) continue;
    seen.add(`${ref.kind}:${ref.id}`);
    out.push(ref);
  }
  return out;
}

function resolve(tag: ChatTagMatch, state: ChatState, now: number): ChatRef | null {
  switch (tag.kind) {
    case 'task': {
      const t = state.tasks.find((x) => fold(x.key) === fold(tag.id));
      return t ? { kind: 'task', id: t.key, label: t.key, status: TASK_STATUS_LABEL[t.status], detail: t.title, ...(t.points ? { points: t.points } : {}) } : null;
    }
    case 'loop': {
      const l = state.loops.find((x) => x.id === tag.id) ?? state.loops.find((x) => fold(x.name) === fold(tag.id));
      return l ? { kind: 'loop', id: l.id, label: l.name, status: loopStatus(l) } : null;
    }
    case 'agent': {
      const a = state.agents.find((x) => x.id === tag.id);
      return a ? { kind: 'agent', id: a.id, label: a.name, status: effectiveState(a, now), detail: a.story } : null;
    }
    case 'feedback': {
      const f = state.feedback.find((x) => x.id === tag.id);
      return f ? { kind: 'feedback', id: f.id, label: f.title, status: f.status } : null;
    }
    case 'release': {
      const all = state.releases ?? [];
      const r = all.find((x) => x.id === tag.id) ?? all.find((x) => fold(x.version) === fold(tag.id).replace(/^v/, '') || fold(`v${x.version}`) === fold(tag.id));
      return r ? { kind: 'release', id: r.id, label: r.product ? `${r.product} ${r.version}` : r.version, status: RELEASE_TYPE_LABEL[releaseTypeOf(r)], detail: r.title } : null;
    }
    case 'asset': {
      const ready = (state.assets ?? []).filter((x) => x.status === 'ready');
      const a = ready.find((x) => x.id === tag.id) ?? ready.find((x) => fold(x.name) === fold(tag.id));
      return a ? { kind: 'asset', id: a.id, label: a.name, status: a.category, detail: a.notes || a.fileName, media: a.kind } : null;
    }
  }
}

function loopStatus(l: Loop): string {
  if (l.paused) return 'paused';
  return l.status?.name ?? (l.lastRunAt ? 'between runs' : 'not run yet');
}

// ---- The state, as the prompt gives it ----

const clip = (s: string, n: number) => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
};
const when = (iso: string | null | undefined) => (iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : 'never');

const OPEN_ORDER = ['doing', 'blocked', 'new'] as const;
/** Finished tasks listed, newest first: enough for "what got done lately". */
const DONE_LISTED = 40;
const OPEN_LISTED = 300;

/** The project's state, in Markdown, every item with the tag to name it by. */
export function chatFacts(state: ChatState, now: number): string {
  const lines: string[] = [];
  const agents = state.agents.filter((a) => !a.hiddenAt).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  lines.push(`### Sessions (Claude Code and other agents), latest seen first`);
  if (!agents.length) lines.push('None seen lately.');
  for (const a of agents.slice(0, 30)) {
    const state = effectiveState(a, now);
    const story = a.story ? `, story "${clip(a.story, 140)}"` : '';
    const step = a.task ? `, step "${clip(a.task, 100)}"` : '';
    const loop = state !== 'stopped' && a.loopRan ? ', runs a loop' : '';
    lines.push(`- [[agent:${a.id}]] "${clip(a.name, 60)}" on ${a.machine}: ${state}${loop}${story}${step}; last seen ${when(a.lastSeen)}`);
  }

  lines.push('', '### Loops (work repeated on a schedule)');
  if (!state.loops.length) lines.push('None.');
  for (const l of state.loops) {
    const run = l.runs[0];
    const doing = run && !run.endedAt ? `running since ${when(run.startedAt)}${run.task ? ` on ${run.task}` : ''}` : `last run ${when(l.lastRunAt)}${run?.task ? ` (on ${run.task})` : ''}`;
    const status = l.status ? `, status "${l.status.name}"${l.status.lock ? ` waiting for lock ${l.status.lock}` : ''}` : '';
    const what = l.summary ? `: ${clip(l.summary, 160)}` : l.title ? `: ${clip(l.title, 160)}` : '';
    lines.push(`- [[loop:${l.id}]] "${l.name}"${l.lead ? ' (lead)' : ''} on ${l.machine}${l.paused ? ', paused' : ''}, ${doing}${status}${what}`);
  }

  lines.push('', '### Tasks');
  const open = state.tasks.filter((t) => t.status !== 'done' && t.status !== 'dropped');
  const done = state.tasks.filter((t) => t.status === 'done').sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));
  if (!state.tasks.length) lines.push('None on the Tasks tab.');
  const task = (t: TaskSummary) => {
    const bits = [
      t.points ? `effort ${t.points}${t.pointsGuessed ? ', a guess' : ''}` : '',
      t.loop ? `loop ${t.loop}` : '',
      t.group ? `group "${clip(t.group, 60)}"` : '',
      t.priority && t.priority !== 'normal' ? `${TASK_PRIORITY_LABEL[t.priority].toLowerCase()} priority` : '',
      t.note ? `note "${clip(t.note, 100)}"` : '',
      t.status === 'done' ? `done ${when(t.doneAt)}` : '',
    ].filter(Boolean);
    return `- [[task:${t.key}]] ${clip(t.title, 120)}${bits.length ? ` (${bits.join(', ')})` : ''}`;
  };
  let listed = 0;
  for (const status of OPEN_ORDER) {
    const these = open.filter((t) => t.status === status);
    if (!these.length) continue;
    lines.push(`${TASK_STATUS_LABEL[status]} (${these.length}):`);
    for (const t of these) {
      if (listed++ >= OPEN_LISTED) break;
      lines.push(task(t));
    }
  }
  if (open.length > OPEN_LISTED) lines.push(`(${open.length - OPEN_LISTED} more open tasks not listed)`);
  if (done.length) {
    lines.push(`Done (${done.length}; the latest ${Math.min(done.length, DONE_LISTED)}):`);
    for (const t of done.slice(0, DONE_LISTED)) lines.push(task(t));
  }

  const asks = state.feedback.filter((f) => f.status !== 'closed' && f.status !== 'dismissed').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  lines.push('', '### Open feedback requests (questions agents asked the person)');
  if (!asks.length) lines.push('None.');
  for (const f of asks.slice(0, 30)) lines.push(`- [[feedback:${f.id}]] "${clip(f.title, 120)}" from ${f.agentName}: ${f.status}, asked ${when(f.createdAt)}`);

  lines.push('', ...releaseFacts(state));
  lines.push('', ...assetFacts(state));
  return lines.join('\n');
}

/** Releases listed, newest first. */
const RELEASES_LISTED = 15;

/** The Releases tab: what went out, and the release asked for that hasn't yet. */
function releaseFacts(state: ChatState): string[] {
  const lines = ['### Releases (the Releases tab), newest first'];
  const ask = state.releaseRequest;
  if (ask) {
    lines.push(
      `Requested and not out yet: the person asked for a release ${when(ask.at)} (Request one now)` +
        (ask.task ? `, task [[task:${ask.task}]]${ask.taskStatus ? ` is ${TASK_STATUS_LABEL[ask.taskStatus].toLowerCase()}` : ''}` : '') +
        '. The Releases tab shows it as incoming until an agent announces the release.',
    );
  }
  const releases = [...(state.releases ?? [])].sort((a, b) => releasedAtOf(b).localeCompare(releasedAtOf(a)));
  if (!releases.length) lines.push(ask ? 'None announced yet.' : 'None.');
  for (const r of releases.slice(0, RELEASES_LISTED)) {
    const name = r.product ? `${r.product} ${r.version}` : r.version;
    lines.push(
      `- [[release:${r.id}]] ${name} (${RELEASE_TYPE_LABEL[releaseTypeOf(r)].toLowerCase()})${r.title ? ` "${clip(r.title, 80)}"` : ''}, released ${when(releasedAtOf(r))} by ${r.agentName}` +
        `${r.url ? `, at ${r.url}` : ''}${r.notes ? `; notes: ${clip(r.notes, 200)}` : ''}`,
    );
  }
  if (releases.length > RELEASES_LISTED) lines.push(`(${releases.length - RELEASES_LISTED} older releases not listed)`);
  return lines;
}

/** The Assets tab: what's there, and how the person and agents add and fetch files. */
function assetFacts(state: ChatState): string[] {
  const assets = (state.assets ?? []).filter((a) => a.status === 'ready');
  const where = state.assetStorage === 'drive' ? "the person's Google Drive folder" : "the manager's own storage";
  const lines = [
    '### Assets (the Assets tab: music, sound effects, pictures and videos the person and agents share for the game)',
    `Kept in ${where}. The person drops files on the Assets tab, or uses "Keep as asset" on a feedback clip. ` +
      `Agents use agentctl: \`agentctl assets\` lists them with ids, \`agentctl assets get <id> --save <folder>\` downloads one, ` +
      `\`agentctl assets add <file> --category "<name>" --game ${state.project}\` adds one (up to 2 GB). ` +
      'Worth adding: finished promo clips and trailers, music, sound effects, key art; not raw footage or test captures.',
    'To show the person one, name it by its tag ([[asset:<id>]]): the Chat page shows the picture, or plays the sound or video, ' +
      'under your answer, straight from where it is kept. No download is needed for that.',
  ];
  if (!assets.length) {
    lines.push('None yet.');
    return lines;
  }
  const counts = new Map<string, number>();
  for (const a of assets) counts.set(a.category, (counts.get(a.category) ?? 0) + 1);
  lines.push(`${assets.length} files: ${[...counts].sort(([a], [b]) => a.localeCompare(b)).map(([c, n]) => `${c} (${n})`).join(', ')}. The latest${assets.length > 40 ? ' 40' : ''}:`);
  for (const a of [...assets].sort((x, y) => y.createdAt.localeCompare(x.createdAt)).slice(0, 40)) {
    lines.push(`- [[asset:${a.id}]] "${clip(a.name, 80)}" in ${a.category} (${a.kind}${a.project ? `, ${a.project}` : ''}), added ${when(a.createdAt)} by ${a.by}`);
  }
  return lines;
}

/** Each loop's whole instructions, for a chat that may change them. */
export function chatLoopInstructions(state: ChatState): string {
  const lines = ['### Loop instructions in force (the text a change replaces)'];
  if (!state.loops.length) lines.push('None.');
  for (const l of state.loops) {
    const text = l.instructions?.trim();
    lines.push('', `#### [[loop:${l.id}]] "${l.title || l.name}", revision ${l.instructionsRev}`);
    lines.push(text ? (text.length > CHAT_LIMITS.changeLength ? `${text.slice(0, CHAT_LIMITS.changeLength)}\n(cut short here)` : text) : '(None saved with the manager.)');
  }
  return lines.join('\n');
}

/** POST /api/v1/chat/name: Claude reads the whole thread and names it. The thread comes back with the name (cloud), or `naming` set (a PC). */
export interface ChatNameInput {
  project: string;
  thread: string;
  where?: ChatWhere;
}

/** The name in what Claude replied: its first line, without quotes, Markdown, tags or a full stop. Null when there's none. */
export function chatName(reply: string): string | null {
  const plain = (line: string) =>
    line
      .replace(TAG, (_all, _kind, id: string, label?: string) => (label ?? id).trim())
      .replace(/^[\s#>*_`"'“”‘’-]+/, '')
      .replace(/^(?:name|title)\s*:\s*/i, '')
      .replace(/^[\s*_`"'“”‘’]+|[\s*_`"'“”‘’.]+$/g, '');
  const name = reply.split(/\r?\n/).map(plain).find((line) => line && !line.endsWith(':'));
  return name ? clip(name, CHAT_LIMITS.titleLength) : null;
}

/** Messages as one text of about `max` characters at most: when they're more, the longest lose their middles, so every message is still there. */
export function chatTranscript(messages: readonly Pick<ChatMessage, 'role' | 'text'>[], max: number): string {
  let room = max;
  let left = messages.length;
  let share = max;
  // Short messages leave their room to the longer ones.
  for (const n of messages.map((m) => m.text.length).sort((a, b) => a - b)) {
    share = Math.floor(room / left);
    if (n > share) break;
    room -= n;
    left--;
  }
  const fit = (t: string) => (t.length <= share ? t : `${t.slice(0, Math.ceil(share / 2))}\n(…)\n${t.slice(t.length - Math.floor(share / 2))}`);
  return messages.map((m) => `${m.role === 'user' ? 'Person' : 'Agent'}: ${fit(m.text)}`).join('\n\n');
}

/** A thread's title: its first question, cut short. */
export function chatTitle(text: string): string {
  return clip(text, CHAT_LIMITS.titleLength);
}

/**
 * Sends the latest text at most once every `everyMs`, one send at a time: for the answer so far while
 * it's written. `stop` drops what's not sent yet and waits for the send under way.
 */
export function throttledText(send: (text: string) => Promise<unknown>, everyMs = 800): { push(text: string): void; stop(): Promise<void> } {
  let latest: string | null = null;
  let sent: string | null = null;
  let busy: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = 0;
  let over = false;
  const run = () => {
    timer = null;
    if (over || busy || latest === null || latest === sent) return;
    const text = latest;
    last = Date.now();
    busy = send(text)
      .then(() => void (sent = text), () => undefined)
      .finally(() => {
        busy = null;
        schedule();
      });
  };
  const schedule = () => {
    if (over || timer || busy || latest === null || latest === sent) return;
    timer = setTimeout(run, Math.max(0, last + everyMs - Date.now()));
  };
  return {
    push(text) {
      latest = text;
      schedule();
    },
    async stop() {
      over = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await busy;
    },
  };
}

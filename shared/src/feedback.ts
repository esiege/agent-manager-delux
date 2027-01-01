// Feedback requests: checking the questions an agent sends, reading requests stored before
// feedback replaced blockers, and the text an agent reads back (agentctl and session messages).

import {
  FEEDBACK_AGENT_STATUSES,
  LIMITS,
  type Feedback,
  type FeedbackAnswerValue,
  type FeedbackOption,
  type FeedbackQuestion,
  type FeedbackStatus,
  type FeedbackStep,
  type FeedbackTaskLink,
} from './contract';
import { maskSecrets } from './mask';
import { TASK_PRIORITY_LABEL } from './tasks';

/**
 * A blocker: work stands still until it's answered. A task waits on it (asked with --task), or a
 * session's prompt does. Other questions don't stop anything: the agent goes on with its default.
 */
export function isBlocker(f: Pick<Feedback, 'holds' | 'permission'>): boolean {
  return Boolean(f.holds || f.permission);
}

/** How agents run agentctl, in text written for them. */
export const AGENTCTL_COMMAND = 'node "$HOME/.agent-manager/agentctl.js"';

/** How each status reads on the page and to the agent. */
export const FEEDBACK_STATUS_LABEL: Record<FeedbackStatus, string> = {
  open: 'Waiting on you',
  sent: 'Sent',
  dismissed: 'Dismissed',
  viewed: 'Agent viewed',
  planning: 'Agent planning',
  implementing: 'Agent implementing',
  filed: 'Filed as task',
  closed: 'Approved and closed',
  followup: 'Follow-up questions',
  skipped: 'Not relevant',
};

/** A filed request whose tasks were all on the board before it was made: it asked for what one already covers. */
export const FEEDBACK_EXISTING_TASK_LABEL = 'Task already exists';

/** A request closed by moving it to a chat ("Chat about it"): nothing was approved. */
export const FEEDBACK_CHAT_LABEL = 'Moved to chat';

/** How a request's status reads: "Task already exists" for a filed one whose tasks were all there before it, "Moved to chat" for one closed that way. */
export function feedbackStatusLabel(f: Pick<Feedback, 'status' | 'tasks' | 'chat'>): string {
  if (f.status === 'closed' && f.chat?.moved) return FEEDBACK_CHAT_LABEL;
  if (f.status === 'filed' && f.tasks?.length && f.tasks.every((t) => t.existing)) return FEEDBACK_EXISTING_TASK_LABEL;
  return FEEDBACK_STATUS_LABEL[f.status];
}

export class FeedbackFormError extends Error {}

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const MEDIA_NAMES_PER_QUESTION = 6;
/** "Off below VERY HIGH (recommended)": how Claude Code marks the option it recommends. */
const RECOMMENDED_LABEL = /\s*\(recommended\)\s*$/i;

function obj(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new FeedbackFormError(`${what} must be an object`);
  return v as Record<string, unknown>;
}

function text(r: Record<string, unknown>, name: string, what: string, max: number, required: boolean): string | null {
  const v = r[name];
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
    if (required) throw new FeedbackFormError(`${what}.${name} is required`);
    return null;
  }
  if (typeof v !== 'string') throw new FeedbackFormError(`${what}.${name} must be a string`);
  if (v.length > max) throw new FeedbackFormError(`${what}.${name} is longer than ${max} characters`);
  return maskSecrets(v.trim());
}

function id(r: Record<string, unknown>, what: string, fallback: string, taken: Set<string>): string {
  // A number is fine too: "id": 1 is "1".
  const v = typeof r.id === 'number' && Number.isInteger(r.id) ? String(r.id) : r.id;
  let out = fallback;
  if (v !== undefined && v !== null) {
    if (typeof v !== 'string' || !ID.test(v)) throw new FeedbackFormError(`${what}.id must be 1 to 40 letters, digits, - or _ (or leave it out: it's filled in)`);
    out = v;
  }
  if (taken.has(out)) throw new FeedbackFormError(`${what}.id "${out}" is used twice`);
  taken.add(out);
  return out;
}

/** Just the file's name, as it was attached: folders are dropped. */
export function feedbackFileName(path: string): string {
  return path.replace(/\\/g, '/').split('/').pop()!.trim();
}

/** Captions found while reading a form, by file name. */
type Captions = Record<string, string>;

/**
 * A file a question or option points at: a name, or { "file": "<name>", "caption": "<text>" }.
 * Returns the name; a caption goes into `captions`.
 */
function mediaName(v: unknown, what: string, captions: Captions): string {
  let file = v;
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    const r = v as Record<string, unknown>;
    file = r.file ?? r.name;
    const caption = text(r, 'caption', what, LIMITS.feedbackCaptionLength, false);
    if (typeof file === 'string' && caption) captions[feedbackFileName(file)] = caption;
  }
  if (typeof file !== 'string' || file.trim() === '') throw new FeedbackFormError(`${what} must be a file name, or { "file": "<name>", "caption": "<text>" }`);
  const name = feedbackFileName(file);
  if (!name || name.length > 120) throw new FeedbackFormError(`${what} must be a file name of at most 120 characters`);
  return name;
}

function mediaList(r: Record<string, unknown>, what: string, captions: Captions): string[] | undefined {
  const v = r.media;
  if (v === undefined || v === null) return undefined;
  const list = Array.isArray(v) ? v : [v];
  if (list.length > MEDIA_NAMES_PER_QUESTION) throw new FeedbackFormError(`${what}.media has more than ${MEDIA_NAMES_PER_QUESTION} files`);
  const names = list.map((m, i) => mediaName(m, `${what}.media[${i}]`, captions));
  return names.length ? names : undefined;
}

function option(raw: unknown, what: string, index: number, taken: Set<string>, captions: Captions): FeedbackOption {
  // A bare string is a label.
  const r = typeof raw === 'string' ? { label: raw } : obj(raw, what);
  const out: FeedbackOption = { id: id(r, what, String(index + 1), taken), label: text(r, 'label', what, LIMITS.feedbackOptionLength, true)! };
  const detail = text(r, 'detail', what, LIMITS.feedbackOptionDetailLength, false);
  if (detail) out.detail = detail;
  if (r.media !== undefined && r.media !== null) out.media = mediaName(r.media, `${what}.media`, captions);
  return out;
}

/** Captions sent on their own, as { "<file name>": "<caption>" }. */
export function readFeedbackCaptions(raw: unknown): Captions {
  if (raw === undefined || raw === null) return {};
  const r = obj(raw, 'captions');
  const out: Captions = {};
  for (const [name, caption] of Object.entries(r)) {
    if (typeof caption !== 'string') throw new FeedbackFormError(`captions.${name} must be text`);
    if (caption.length > LIMITS.feedbackCaptionLength) throw new FeedbackFormError(`captions.${name} is longer than ${LIMITS.feedbackCaptionLength} characters`);
    if (caption.trim()) out[feedbackFileName(name)] = maskSecrets(caption.trim());
  }
  return out;
}

/** Checks and tidies the questions an agent sends; see readFeedbackForm. */
export function readFeedbackQuestions(raw: unknown): FeedbackQuestion[] {
  return readFeedbackForm(raw).questions;
}

/**
 * Checks and tidies the questions an agent sends. Ids are optional (q1, q2… and 1, 2…; numbers are
 * fine), a choice option can be a bare string, "recommended" can be an option's id or its label,
 * and a rating's max defaults to 5. Files can carry captions: { "file", "caption" }, which come
 * back in `captions`. A label ending in "(recommended)" marks that option. `notes` says what was
 * worked out for the agent (two options marked recommended). Throws FeedbackFormError.
 */
export function readFeedbackForm(raw: unknown): { questions: FeedbackQuestion[]; captions: Captions; notes: string[] } {
  const captions: Captions = {};
  const notes: string[] = [];
  if (raw === undefined || raw === null) return { questions: [], captions, notes };
  if (!Array.isArray(raw)) throw new FeedbackFormError('questions must be a list');
  if (raw.length > LIMITS.feedbackQuestions) throw new FeedbackFormError(`questions holds at most ${LIMITS.feedbackQuestions}`);
  const taken = new Set<string>();
  const questions = raw.map((item, i): FeedbackQuestion => {
    const what = `questions[${i}]`;
    const r = obj(item, what);
    const media = mediaList(r, what, captions);
    const base = {
      id: id(r, what, `q${i + 1}`, taken),
      prompt: text(r, 'prompt', what, LIMITS.feedbackPromptLength, true)!,
      ...(media ? { media } : {}),
    };
    const type = r.type ?? (r.options ? 'choice' : 'text');
    if (type === 'text') {
      const placeholder = text(r, 'placeholder', what, LIMITS.feedbackOptionLength, false);
      return { ...base, type, ...(placeholder ? { placeholder } : {}) };
    }
    if (type === 'choice') {
      if (!Array.isArray(r.options) || r.options.length < 2 || r.options.length > LIMITS.feedbackOptions) {
        throw new FeedbackFormError(`${what}.options must hold 2 to ${LIMITS.feedbackOptions} options`);
      }
      const ids = new Set<string>();
      const options = r.options.map((o, j) => option(o, `${what}.options[${j}]`, j, ids, captions));
      let recommended: string | null = null;
      if (r.recommended !== undefined && r.recommended !== null) {
        // The option's id, or its label.
        const want = String(r.recommended);
        const match = options.find((o) => o.id === want) ?? options.find((o) => o.label.toLowerCase() === want.toLowerCase());
        if (!match) {
          throw new FeedbackFormError(`${what}.recommended must be an option's label or id: ${options.map((o) => `"${o.label}" (${o.id})`).join(', ')}`);
        }
        recommended = match.id;
      }
      // Agents also write "(recommended)" at the end of a label, as Claude Code's own questions do.
      // That marks it too, and wins over a "recommended" naming another option: the words are on
      // purpose, while a * on the last option is often copied from the example.
      const marked = options.filter((o) => RECOMMENDED_LABEL.test(o.label) && o.label.replace(RECOMMENDED_LABEL, '') !== '');
      for (const o of marked) o.label = o.label.replace(RECOMMENDED_LABEL, '');
      const starred = options.find((o) => o.id === recommended);
      if (marked.length && !(starred && marked.includes(starred))) {
        const pick = marked[0]!;
        if (starred) {
          notes.push(`"${base.prompt}": "${pick.label}" said (recommended) in its label, but the * (or "recommended") named "${starred.label}". "${pick.label}" is the recommended one: mark only one.`);
        } else if (marked.length > 1) {
          notes.push(`"${base.prompt}": more than one label said (recommended). "${pick.label}", the first, is the recommended one.`);
        }
        recommended = pick.id;
      }
      if (r.multiple !== undefined && typeof r.multiple !== 'boolean') throw new FeedbackFormError(`${what}.multiple must be true or false`);
      return { ...base, type, options, ...(r.multiple ? { multiple: true } : {}), ...(recommended ? { recommended } : {}) };
    }
    if (type === 'rating') {
      const max = r.max ?? 5;
      if (typeof max !== 'number' || !Number.isInteger(max) || max < 2 || max > LIMITS.feedbackRatingMax) {
        throw new FeedbackFormError(`${what}.max must be a whole number from 2 to ${LIMITS.feedbackRatingMax}`);
      }
      const low = text(r, 'low', what, LIMITS.feedbackOptionLength, false);
      const high = text(r, 'high', what, LIMITS.feedbackOptionLength, false);
      // true for the usual words, or the words to use.
      const na =
        r.notApplicable === true
          ? "Didn't see it"
          : r.notApplicable === false || r.notApplicable === undefined
            ? null
            : text(r, 'notApplicable', what, LIMITS.feedbackOptionLength, false);
      return { ...base, type, max, ...(low ? { low } : {}), ...(high ? { high } : {}), ...(na ? { notApplicable: na } : {}) };
    }
    throw new FeedbackFormError(`${what}.type must be text, choice or rating`);
  });
  return { questions, captions, notes };
}

/**
 * Checks the owner's answers against the questions. Unknown question ids, options that aren't
 * offered and scores out of range are refused; blank text answers are dropped.
 */
export function readFeedbackAnswers(questions: FeedbackQuestion[], raw: unknown): Record<string, FeedbackAnswerValue> {
  if (raw === undefined || raw === null) return {};
  const r = obj(raw, 'answers');
  const out: Record<string, FeedbackAnswerValue> = {};
  for (const [qid, value] of Object.entries(r)) {
    const q = questions.find((x) => x.id === qid);
    if (!q) throw new FeedbackFormError(`answers.${qid}: there's no question with that id`);
    const what = `answers.${qid}`;
    if (q.type === 'text') {
      if (typeof value !== 'string') throw new FeedbackFormError(`${what} must be text`);
      if (value.length > LIMITS.feedbackAnswerLength) throw new FeedbackFormError(`${what} is longer than ${LIMITS.feedbackAnswerLength} characters`);
      if (value.trim()) out[qid] = value.trim();
    } else if (q.type === 'choice') {
      const picked = Array.isArray(value) ? value : [value];
      if (picked.some((p) => typeof p !== 'string' || !q.options.some((o) => o.id === p))) {
        throw new FeedbackFormError(`${what} must be one of ${q.options.map((o) => o.id).join(', ')}`);
      }
      if (!q.multiple && picked.length > 1) throw new FeedbackFormError(`${what} takes one option`);
      if (picked.length) out[qid] = q.multiple ? [...new Set(picked as string[])] : (picked[0] as string);
    } else {
      if (value === 'n/a' && q.notApplicable) {
        out[qid] = 'n/a';
        continue;
      }
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > q.max) {
        throw new FeedbackFormError(`${what} must be a whole number from 1 to ${q.max}${q.notApplicable ? ', or "n/a"' : ''}`);
      }
      out[qid] = value;
    }
  }
  return out;
}

/** Notes under questions, by question id. Blank ones are dropped. */
export function readFeedbackNotes(questions: FeedbackQuestion[], raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  const r = obj(raw, 'notes');
  const out: Record<string, string> = {};
  for (const [qid, value] of Object.entries(r)) {
    if (!questions.some((q) => q.id === qid)) throw new FeedbackFormError(`notes.${qid}: there's no question with that id`);
    if (typeof value !== 'string') throw new FeedbackFormError(`notes.${qid} must be text`);
    if (value.length > LIMITS.feedbackQuestionNoteLength) {
      throw new FeedbackFormError(`notes.${qid} is longer than ${LIMITS.feedbackQuestionNoteLength} characters`);
    }
    if (value.trim()) out[qid] = value.trim();
  }
  return out;
}

/** Whether an agent may move a request from one status to the next. */
export function canAgentMove(from: FeedbackStatus, to: FeedbackStatus): boolean {
  if (!(FEEDBACK_AGENT_STATUSES as readonly string[]).includes(to)) return false;
  // A filed one can be filed as another task too, and closed once its work is done.
  if (from === 'filed') return to === 'filed' || to === 'closed';
  if (from === 'closed' || from === 'followup' || from === 'skipped') return false;
  // The agent can withdraw a request nobody has answered yet, or say it has more questions.
  if (from === 'open') return to === 'closed' || to === 'followup';
  if (to === 'viewed') return from === 'sent' || from === 'dismissed';
  return true;
}

// ---- Requests stored before feedback replaced blockers ----

interface LegacyBlocker {
  id: string;
  agentId: string;
  agentName: string;
  kind: Feedback['kind'];
  project: string | null;
  machine: string;
  title: string;
  details: string | null;
  media: Feedback['media'];
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolution: string | null;
  delivery: string | null;
  messageId: string | null;
  keyName: string;
}

/**
 * A stored request as a Feedback. Blockers from before (no history) become requests: an open one
 * stays open; an answered one is closed, since no agent will move it on now.
 */
export function feedbackFromStored(doc: Feedback | LegacyBlocker): Feedback {
  if ('history' in doc && Array.isArray(doc.history)) return doc;
  const b = doc as LegacyBlocker;
  const history: FeedbackStep[] = [{ status: 'open', at: b.createdAt, by: b.agentName, note: null }];
  const answered = b.status !== 'open' && b.resolvedAt !== null;
  if (answered) {
    history.push({ status: b.status === 'resolved' ? 'sent' : 'dismissed', at: b.resolvedAt!, by: b.resolvedBy ?? 'owner', note: null });
    history.push({ status: 'closed', at: b.resolvedAt!, by: b.resolvedBy ?? 'owner', note: 'Answered as a blocker, before feedback' });
  }
  return {
    id: b.id,
    agentId: b.agentId,
    agentName: b.agentName,
    kind: b.kind,
    project: b.project,
    machine: b.machine,
    title: b.title,
    body: b.details,
    questions: [],
    media: b.media ?? [],
    status: answered ? 'closed' : 'open',
    createdAt: b.createdAt,
    updatedAt: b.resolvedAt ?? b.createdAt,
    history,
    response:
      answered && b.status === 'resolved' ? { answers: {}, note: b.resolution, by: b.resolvedBy ?? 'owner', at: b.resolvedAt! } : null,
    follows: null,
    followedBy: null,
    delivery: b.delivery,
    messageId: b.messageId,
    keyName: b.keyName,
  };
}

// ---- What the agent reads ----

function answerLine(q: FeedbackQuestion, value: FeedbackAnswerValue | undefined): string {
  if (value === undefined) return '(no answer)';
  if (q.type === 'text') return String(value);
  if (q.type === 'rating' && value === 'n/a') return q.notApplicable ?? 'n/a';
  if (q.type === 'rating') return `${value} of ${q.max}${value === q.max && q.high ? ` (${q.high})` : value === 1 && q.low ? ` (${q.low})` : ''}`;
  const ids = Array.isArray(value) ? value : [String(value)];
  return ids
    .map((v) => {
      const o = q.options.find((x) => x.id === v);
      const label = o ? `${o.label} [${o.id}]` : v;
      return q.recommended === v ? `${label} (your recommendation)` : label;
    })
    .join(', ');
}

/** The owner's answer, question by question, for the agent. */
export function describeFeedbackAnswer(f: Feedback): string {
  if (f.status === 'skipped') return "They marked it not relevant: it's out of date. Don't act on it or ask it again.";
  if (f.status === 'dismissed' || (f.response === null && f.history.some((s) => s.status === 'dismissed'))) {
    return 'They dismissed it: no opinion. Go ahead with your default.';
  }
  if (!f.response) return 'No answer yet.';
  const lines: string[] = [];
  for (const q of f.questions) {
    lines.push(`- ${q.prompt}\n  ${answerLine(q, f.response.answers[q.id]).replace(/\n/g, '\n  ')}`);
    const note = f.response.notes?.[q.id];
    if (note) lines.push(`  Note: ${note.replace(/\n/g, '\n  ')}`);
  }
  if (f.response.note) lines.push(f.questions.length ? `Their note:\n${f.response.note}` : f.response.note);
  const files = f.answerMedia ?? [];
  if (files.length) {
    lines.push(`They attached ${files.map((m) => m.name ?? m.kind).join(', ')}. Download them with: agentctl feedback ${f.id} --save <folder>`);
  }
  if (lines.length === 0) lines.push('They sent it without a note: what you showed is good as it is.');
  return lines.join('\n');
}

/** A note the owner wrote on their own (a playtest note on a release, a comment on an artifact), not an answer to an agent: it gets a task. */
export const isOwnerNote = (f: Pick<Feedback, 'release' | 'artifact'>): boolean => Boolean(f.release || f.artifact);

/** The task the manager made for a note when it was sent, while it's still the note's. */
export function madeTaskOf(f: Pick<Feedback, 'tasks'>): FeedbackTaskLink | null {
  return f.tasks?.find((t) => t.made) ?? null;
}

/** What to run next, so the person can see where their feedback got to. */
export function feedbackNextSteps(f: Feedback, agentctl = 'agentctl'): string {
  const cmd = `${agentctl} feedback status ${f.id}`;
  const made = madeTaskOf(f);
  const task = made
    ? [
        `Its task is ${made.key} ("${made.title}") on the Tasks tab, made for it when it was sent: work it as that task, and don't file another (${agentctl} tasks show ${made.key} --game "${made.project}").`,
        `If you keep task files, name the file after its key (${made.key}-<a few words>.md), so an import updates ${made.key} instead of adding a task.`,
        '',
      ]
    : [];
  const priority = f.priority
    ? [
        `The person gave it ${TASK_PRIORITY_LABEL[f.priority]} priority: a task you add for it takes --priority ${f.priority} (the tasks it's filed as get it by themselves).`,
        '',
      ]
    : [];
  const artifact = f.artifact
    ? [`It's about the artifact "${f.artifact.title}": ${f.artifact.url}. Read it as it is now, then publish the change as a new version of that artifact, so its link stays the same. Don't make a new one.`, '']
    : [];
  return [
    ...artifact,
    ...task,
    ...priority,
    'Keep the person posted on this feedback as you go:',
    `  ${cmd} planning                 when you start planning the change`,
    `  ${cmd} implementing             when you start building it${made ? ` (${made.key} goes to In progress)` : ''}`,
    `  ${cmd} closed --note "<what you did, in their words>"   when it's done${made ? ` (${made.key} goes to Done)` : ''}`,
    made
      ? `  ${cmd} filed --task <key>       if a task you have already covers it (${made.key} is dropped, while nobody has worked on it)`
      : `  ${cmd} filed --task <key>       if you file it as a task instead, or a task already covers it (a task that cites ${f.id} links by itself)`,
    `  ${agentctl} feedback ask "<title>" --follows ${f.id} ...   if you have follow-up questions`,
  ].join('\n');
}

/** A request's id, as feedback ids are made (a UUID). */
const FEEDBACK_ID_IN_TEXT = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** The feedback ids a text cites (a task's description: "(Feedback 55f94c27-…)"), each once, in lower case. */
export function feedbackIdsIn(text: string | null | undefined): string[] {
  return [...new Set((text ?? '').match(FEEDBACK_ID_IN_TEXT)?.map((id) => id.toLowerCase()) ?? [])];
}

/**
 * How a request has to do with a task: "waiting" (the task is held until it's answered), "filed" (it
 * was filed as the task), "cited" (the task's description cites its id) or "named" (it's from the
 * task's project, and its title or text names the task's key).
 */
export type TaskFeedbackWhy = 'waiting' | 'filed' | 'cited' | 'named';

/** A request that has to do with a task, for the task's page. */
export interface TaskFeedback {
  feedback: Feedback;
  why: TaskFeedbackWhy;
}

/** How a request has to do with a task, the closest way first; null when it doesn't. */
export function taskFeedbackWhy(f: Pick<Feedback, 'id' | 'project' | 'title' | 'body' | 'tasks' | 'holds'>, task: { project: string; key: string; body?: string | null }): TaskFeedbackWhy | null {
  const fold = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
  const isTask = (t: { project: string; key: string }) => fold(t.project) === fold(task.project) && fold(t.key) === fold(task.key);
  if (f.holds && isTask(f.holds)) return 'waiting';
  if (f.tasks?.some(isTask)) return 'filed';
  if (feedbackIdsIn(task.body).includes(f.id.toLowerCase())) return 'cited';
  if (fold(f.project) !== fold(task.project)) return null;
  // The whole key: T-1 isn't named by "T-12" or "PT-1".
  const key = task.key.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9-])${key}(?![A-Za-z0-9]|-[A-Za-z0-9])`, 'i').test(`${f.title}\n${f.body ?? ''}`) ? 'named' : null;
}

/** Everything about one request, for `agentctl feedback <id>` and the message to the session. */
export function describeFeedback(f: Feedback, agentctl = 'agentctl'): string {
  const head = `Feedback ${f.id}: "${f.title}". Status: ${feedbackStatusLabel(f)}.${f.priority ? ` Priority: ${TASK_PRIORITY_LABEL[f.priority]}.` : ''}`;
  if (f.status === 'open') {
    const reopened = f.history.slice(1).some((s) => s.status === 'open');
    return reopened
      ? `${head}\nThe person reopened it to change their answer: their earlier answer is withdrawn. Wait for the new one.`
      : `${head}\nThe person hasn't answered yet.`;
  }
  const answer = f.response ?? null;
  const by = answer ? `${answer.by} answered at ${answer.at}:` : 'Their answer:';
  const lines = [head, by, describeFeedbackAnswer(f)];
  const last = f.history[f.history.length - 1];
  const made = madeTaskOf(f);
  const filed = (f.tasks ?? []).filter((t) => !t.made);
  if (made) lines.push(`Its task: ${made.key} ("${made.title}"), made for it when it was sent.`);
  if (filed.length) lines.push(`Filed as ${filed.map((t) => `${t.key} ("${t.title}"${t.existing ? ', a task already' : ''})`).join(', ')}: the task carries it.`);
  if (f.status === 'closed' || f.status === 'followup' || f.status === 'filed' || f.status === 'skipped') {
    if (last?.note) lines.push(`Closing note: ${last.note}`);
    if (f.followedBy) lines.push(`Followed up in ${f.followedBy}.`);
  } else {
    lines.push('', feedbackNextSteps(f, agentctl));
  }
  return lines.join('\n');
}

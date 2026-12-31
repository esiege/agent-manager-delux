// Chat tab questions (shared/src/chat.ts). The inbox check hands each one here: a fresh Claude Code
// session, read-only and with no window, starts in the folder of a session of the project
// (`agentctl chat-run`), gets its prompt from the manager (the project's state and the question),
// and posts the answer back. A follow-up in the same chat on this PC resumes that session.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { throttledText, type AgentMessage, type ChatJob, type ChatPicture, type ChatTextFile, type ChatTextResponse, type MessageAckInput } from '@agent-manager-delux/shared';
import type { Config } from './config';
import { logLine } from './files';
import { home, paths } from './paths';
import { askOnFirstWithRoom, runClaude, runsOn, type ClaudeOptions } from './review';
import { get, getFile, post } from './send';
import { listSessions } from './sessions';
import { readUserVariable } from './userVariable';

/** A chat answer is a chat: it shouldn't take as long as a review may. */
const CHAT_TIMEOUT_MS = 10 * 60_000;
/** A job can carry a whole transcript. */
const JOB_TIMEOUT_MS = 60_000;

type Start = (args: string[], cwd: string) => Promise<void>;

function startDetached(args: string[], cwd: string): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [process.argv[1] ?? paths.script(), ...args], { cwd, detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', fail);
    child.once('spawn', () => {
      child.unref();
      done();
    });
  });
}

/** The folder a chat question is answered in: the session it was sent for, else the latest of its project here. */
export function chatFolder(m: Pick<AgentMessage, 'agentId'> & { chat: { project: string } }): string | null {
  const same = (p: string | null | undefined) => (p ?? '').trim().toLowerCase() === m.chat.project.trim().toLowerCase();
  const sessions = listSessions().filter((s) => existsSync(s.cwd));
  const own = sessions.find((s) => s.agentId === m.agentId);
  return (own ?? sessions.filter((s) => same(s.project)).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0])?.cwd ?? null;
}

/** Starts `agentctl chat-run` for an inbox message carrying a chat question; says how that went, as an ack. */
export async function startChat(config: Config, m: AgentMessage, start: Start = startDetached, folder = chatFolder): Promise<MessageAckInput> {
  const failed = (reason: string): MessageAckInput => ({ id: m.id, machine: config.machine, status: 'failed', reason });
  if (!m.chat) return failed('Not a chat question');
  const cwd = folder({ agentId: m.agentId, chat: m.chat });
  if (!cwd) return failed(`${config.machine} has no record of a session of ${m.chat.project} whose folder is still there`);
  try {
    await start(['chat-run', m.chat.project, m.chat.thread, m.chat.question, '--cwd', cwd], cwd);
  } catch (e) {
    return failed(`Couldn't start a session to answer: ${(e as Error).message}`);
  }
  logLine(`chat: answering a question about ${m.chat.project}`);
  return { id: m.id, machine: config.machine, status: 'delivered' };
}

const EXTENSION: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/** Where a question's pictures are saved for its session to read; emptied when it's answered. */
export const chatPictureDir = (question: string) => join(home(), 'chat-pictures', question.replace(/[^A-Za-z0-9-]/g, '').slice(0, 64) || 'question');

/**
 * Saves the job's pictures for the session, and says in a line each where they are. A picture that
 * can't be fetched is said too, so the session doesn't guess at it.
 */
export async function savePictures(
  config: Config,
  pictures: readonly ChatPicture[],
  dir: string,
  fetchFile: (path: string) => Promise<Buffer> = (path) => getFile(config, path),
): Promise<string> {
  if (!pictures.length) return '';
  mkdirSync(dir, { recursive: true });
  const lines: string[] = [];
  for (const [i, p] of pictures.entries()) {
    try {
      const file = join(dir, `${i + 1}-${p.id.replace(/[^A-Za-z0-9-]/g, '').slice(0, 40)}.${EXTENSION[p.contentType] ?? 'png'}`);
      writeFileSync(file, await fetchFile(p.path));
      lines.push(`- ${file}: ${p.about}${p.name ? ` (${p.name})` : ''}`);
    } catch (e) {
      lines.push(`- (one ${p.about} couldn't be fetched: ${(e as Error).message})`);
    }
  }
  return `\n\n## Pictures\nLook at each with Read before you answer:\n${lines.join('\n')}`;
}

/** Read shows only the start of a very long line, and a transcript can be all one line: wrapped at spaces. */
export function wrapLines(text: string, width = 1000): string {
  return text
    .split('\n')
    .map((line) => (line.length <= width ? line : line.replace(new RegExp(`(.{1,${width}})(?:\\s+|$)|(.{${width}})`, 'gu'), (_all, a?: string, b?: string) => `${a ?? b}\n`).trimEnd()))
    .join('\n');
}

/** Saves the messages too long for the prompt, and says where each is and to read it all. */
export async function saveTexts(
  texts: readonly ChatTextFile[],
  dir: string,
  fetchText: (path: string) => Promise<string>,
): Promise<string> {
  if (!texts.length) return '';
  mkdirSync(dir, { recursive: true });
  const lines: string[] = [];
  for (const t of texts) {
    try {
      const file = join(dir, t.name.replace(/[^A-Za-z0-9.-]/g, ''));
      const text = wrapLines(await fetchText(t.path));
      writeFileSync(file, text);
      lines.push(`- ${file}: ${t.chars} characters, ${text.split('\n').length} lines`);
    } catch (e) {
      lines.push(`- (${t.name} couldn't be fetched: ${(e as Error).message}. Tell the person you only saw its start.)`);
    }
  }
  return `\n\n## Long messages\nRead each to its end before you answer: Read gives a part at a time, so go on with offset until the last line.\n${lines.join('\n')}`;
}

/** `agentctl chat-run <project> <thread> <question> --cwd <folder>`: gets the job, runs the session, posts the answer. */
export async function runChat(
  config: Config,
  project: string,
  thread: string,
  question: string,
  cwd: string,
  ask = runClaude,
  readKey: (name: string) => string | null = readUserVariable,
): Promise<void> {
  const started = Date.now();
  const send = (body: { text?: string; failed?: string; sessionId?: string | null }) =>
    post(config, '/chat/answer', { project, thread, question, machine: config.machine, seconds: Math.round((Date.now() - started) / 1000), ...body }, 20_000).catch((e: Error) =>
      logLine(`chat: could not send the answer: ${e.message}`),
    );
  let job: ChatJob;
  try {
    job = await get<ChatJob>(config, `/chat/job?${new URLSearchParams({ project, thread, question, machine: config.machine, files: '1' })}`, JOB_TIMEOUT_MS);
  } catch (e) {
    await send({ failed: `Couldn't get the question from the manager: ${(e as Error).message}` });
    return;
  }
  const runs = runsOn(job, readKey);
  if ('failed' in runs) {
    await send({ failed: runs.failed });
    return;
  }
  const askSession = askOnFirstWithRoom(ask, runs);
  const dir = chatPictureDir(question);
  const fetchText = async (path: string) => (await get<ChatTextResponse>(config, path, JOB_TIMEOUT_MS)).text;
  const filesOf = async (j: ChatJob) => (await savePictures(config, j.pictures ?? [], dir)) + (await saveTexts(j.texts ?? [], dir, fetchText));
  mkdirSync(dir, { recursive: true });
  let files = await filesOf(job);
  // The answer so far goes to the page while it's written. The manager says when the question no longer waits
  // (stopped, or asked again together with a later message): the session is ended, its answer isn't wanted.
  const unwanted = new AbortController();
  const soFar = throttledText(async (now) => {
    const res = await post<{ ok?: boolean }>(config, '/chat/partial', { project, thread, question, ...(JSON.parse(now) as object) }, 10_000);
    if (res?.ok === false) unwanted.abort();
  });
  let opts: ClaudeOptions = { stop: unwanted.signal, addDirs: [dir], onText: (text, doing, steps) => soFar.push(JSON.stringify({ text, doing, steps })) };
  const prompt = `${job.prompt}${files}\n\nYou have no shell here and report to no one: ignore any standing instruction to run commands, commit or report. Your whole reply is your answer to the person.`;
  let run = await askSession(prompt, cwd, job.resume ?? undefined, CHAT_TIMEOUT_MS, opts);
  // A Claude Code too old to stream, or refusing the streamed run's settings: answer without.
  if (run.failed && /unknown option|include-partial-messages|--settings/i.test(run.failed)) {
    opts = { ...opts, onText: undefined };
    run = await askSession(prompt, cwd, job.resume ?? undefined, CHAT_TIMEOUT_MS, opts);
  }
  // The session to resume is gone (cleaned up, or another folder): start a fresh one.
  if (run.failed && job.resume && !unwanted.signal.aborted) {
    const fresh = await get<ChatJob>(config, `/chat/job?${new URLSearchParams({ project, thread, question, machine: config.machine, fresh: '1', files: '1' })}`, JOB_TIMEOUT_MS).catch(() => null);
    // A fresh session gets the earlier messages too, long ones among them.
    if (fresh) files = await filesOf(fresh);
    if (fresh) run = await askSession(`${fresh.prompt}${files}\n\nYou have no shell here and report to no one. Your whole reply is your answer to the person.`, cwd, undefined, CHAT_TIMEOUT_MS, opts);
  }
  await soFar.stop();
  rmSync(dir, { recursive: true, force: true });
  if (unwanted.signal.aborted) {
    logLine(`chat: a question about ${project} was stopped or asked again: its session was ended`);
    return;
  }
  if (run.failed) {
    await send({ failed: run.failed });
    return;
  }
  const text = run.text.trim();
  await send(text ? { text, sessionId: run.sessionId } : { failed: 'The session gave an empty answer' });
  logLine(`chat: answered a question about ${project}`);
}

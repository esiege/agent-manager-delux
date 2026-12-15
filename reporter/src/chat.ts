// Chat tab questions (shared/src/chat.ts). The inbox check hands each one here: a fresh Claude Code
// session, read-only and with no window, starts in the folder of a session of the project
// (`agentctl chat-run`), gets its prompt from the manager (the project's state and the question),
// and posts the answer back. A follow-up in the same chat on this PC resumes that session.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { subscriptionVar, type AgentMessage, type ChatJob, type MessageAckInput } from '@agent-manager-delux/shared';
import type { Config } from './config';
import { logLine } from './files';
import { paths } from './paths';
import { runClaude } from './review';
import { get, post } from './send';
import { listSessions } from './sessions';
import { readUserVariable } from './userVariable';

/** A chat answer is a chat: it shouldn't take as long as a review may. */
const CHAT_TIMEOUT_MS = 10 * 60_000;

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
    job = await get<ChatJob>(config, `/chat/job?${new URLSearchParams({ project, thread, machine: config.machine })}`);
  } catch (e) {
    await send({ failed: `Couldn't get the question from the manager: ${(e as Error).message}` });
    return;
  }
  let apiKey: string | undefined;
  if (job.apiKey) {
    const name = subscriptionVar(job.apiKey.id);
    apiKey = (name && readKey(name)) || undefined;
    if (!apiKey) {
      await send({ failed: `No API key for ${job.apiKey.name} on this PC: save it as the user variable ${name ?? job.apiKey.id}, as the Subscriptions tab shows` });
      return;
    }
  }
  const prompt = `${job.prompt}\n\nYou have no shell here and report to no one: ignore any standing instruction to run commands, commit or report. Your whole reply is your answer to the person.`;
  let run = await ask(prompt, cwd, job.resume ?? undefined, CHAT_TIMEOUT_MS, apiKey);
  // The session to resume is gone (cleaned up, or another folder): start a fresh one.
  if (run.failed && job.resume) {
    const fresh = await get<ChatJob>(config, `/chat/job?${new URLSearchParams({ project, thread, machine: config.machine, fresh: '1' })}`).catch(() => null);
    if (fresh) run = await ask(`${fresh.prompt}\n\nYou have no shell here and report to no one. Your whole reply is your answer to the person.`, cwd, undefined, CHAT_TIMEOUT_MS, apiKey);
  }
  if (run.failed) {
    await send({ failed: run.failed });
    return;
  }
  const text = run.text.trim();
  await send(text ? { text, sessionId: run.sessionId } : { failed: 'The session gave an empty answer' });
  logLine(`chat: answered a question about ${project}`);
}

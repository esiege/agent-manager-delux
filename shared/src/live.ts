// What a working session does with a message from the person (a comment on a task, a loop or a
// project, or a message on its page), shown under it while it works, as the Chat tab shows an
// answer being written. agentctl on the session's PC follows its transcript from the message on.

import type { ChatStep } from './chat';

/** A message not answered in this long stops showing what its session is doing. */
export const LIVE_MS = 30 * 60_000;

/** POST /api/v1/messages/live, with a machine key. Answers {ok: false} when nobody waits for it any more. */
export interface LiveInput {
  /** The message's id. */
  id: string;
  machine: string;
  /** The message under way, or the turn's last. */
  text: string;
  doing: string | null;
  steps: ChatStep[];
  /** The session's turn is over: nothing more comes. */
  done?: boolean;
}

/** GET /api/v1/messages/live?id=, as the owner. */
export interface LiveResponse {
  /** False once it's answered, the session's turn is over, or it never got there. */
  live: boolean;
  /** The session has read the message. */
  read: boolean;
  text: string;
  doing: string | null;
  steps: ChatStep[];
  /** Why the message never got to the session. */
  failed?: string;
}

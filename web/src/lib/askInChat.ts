// Ask why, on the Loops and Bottlenecks tabs: opens the Chat tab with the question, which sends it
// as a new chat at once, so the answer and any follow-up live there.

import { CHAT_LIMITS } from '@agent-manager-delux/shared';

/** The Chat tab's address that asks this question of the project's agent (no project: the Chat tab's own pick). */
export function askInChatPath(project: string | null | undefined, question: string): string {
  const q = new URLSearchParams();
  if (project) q.set('project', project);
  q.set('ask', question.slice(0, CHAT_LIMITS.askLength));
  return `/chat?${q}`;
}

/** The Chat tab's address of one chat. */
export const chatThreadPath = (project: string, thread: string): string => `/chat?${new URLSearchParams({ project, thread })}`;

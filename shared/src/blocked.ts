// A session stopped on a permission prompt or a question, waiting on the person. Every page goes by
// this one rule (the API's GET /api/v1/agents/blocked), whatever a task's or a feedback request's own
// status says: Blocked comes before Working, Implementing and Done.

import type { Agent, AgentPermission, AgentView } from './contract';
import { effectiveState } from './state';
import { taskKeyOf } from './tasks';

/** GET /api/v1/agents/blocked: one session waiting on the person. */
export interface BlockedSession extends Pick<AgentView, 'id' | 'kind' | 'name' | 'machine' | 'project' | 'story' | 'task' | 'activity' | 'effectiveState'> {
  permissions: AgentPermission[];
  /** The task its story names, when it names one. */
  taskKey: string | null;
  /** When it stopped: its oldest prompt, or when it began waiting. */
  since: string;
}

export interface BlockedResponse {
  now: string;
  /** Longest waiting first. */
  blocked: BlockedSession[];
}

/** Since when the agent has waited on the person. */
export function blockedSince(agent: Pick<Agent, 'permissions' | 'waitingAt' | 'lastReportAt'>): string {
  const asked = (agent.permissions ?? []).map((p) => p.at).sort()[0];
  return asked ?? agent.waitingAt ?? agent.lastReportAt;
}

/** The sessions waiting on the person now, longest waiting first. Not sub-agents, hidden ones, or any that stopped or went silent. */
export function blockedSessions(agents: readonly Agent[], now: number): BlockedSession[] {
  return agents
    .filter((a) => !a.parentId && !a.hiddenAt && effectiveState(a, now) === 'waiting')
    .map((a) => ({
      id: a.id,
      kind: a.kind,
      name: a.name,
      machine: a.machine,
      project: a.project,
      story: a.story ?? null,
      task: a.task ?? null,
      activity: a.activity,
      effectiveState: 'waiting' as const,
      permissions: a.permissions ?? [],
      taskKey: taskKeyOf(a.story),
      since: blockedSince(a),
    }))
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since) || a.id.localeCompare(b.id));
}

/** What a session is stopped on, in a few words: the question, or the tool and its own description. */
export function permissionText(p: Pick<AgentPermission, 'tool' | 'summary' | 'questions'>): string {
  if (p.questions?.length) return p.questions[0]!.question;
  return p.summary && p.summary !== p.tool ? `${p.tool}: ${p.summary}` : p.tool;
}

export function blockedOn(b: Pick<BlockedSession, 'permissions' | 'activity'>): string {
  const first = b.permissions[0];
  return first ? permissionText(first) : (b.activity ?? 'Waiting for you');
}

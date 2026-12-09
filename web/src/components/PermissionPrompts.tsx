// What a Claude Code session is stopped on, with buttons to resolve it from here: approve or deny
// a permission prompt, or send a question to the Feedback tab to answer. agentctl on the session's
// PC holds the prompt open for the decision (approvals must be on there).

import { MESSAGE_TTL_SECONDS, isRunning, type AgentPermission, type AgentView } from '@agent-manager-delux/shared';
import { Alert, Anchor, Button, Code, Group, List, Loader, Stack, Text } from '@mantine/core';
import { IconCheck, IconHandStop, IconMessageQuestion, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';

import { RelativeTime } from './Time';

function feedbackPath(id: string): string {
  return `/feedback?${new URLSearchParams({ id }).toString()}`;
}

/** A decision is on its way to the PC until its message would have expired. */
function inFlight(p: AgentPermission): boolean {
  return Boolean(p.decision && p.decidedAt && Date.now() - Date.parse(p.decidedAt) < MESSAGE_TTL_SECONDS * 1000);
}

/** The session's fields these need: an agent's page has them all, a loop's card these. */
export type PromptAgent = Pick<AgentView, 'id' | 'kind' | 'machine' | 'effectiveState' | 'permissions'>;

function Prompt({ agent, p, onChange }: { agent: PromptAgent; p: AgentPermission; onChange: () => void }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const question = Boolean(p.questions?.length);
  const sending = inFlight(p);

  async function resolve(action: 'approve' | 'deny') {
    if (busy) return;
    setBusy(action);
    try {
      const res = await api.resolvePermission({ agentId: agent.id, requestId: p.id, action });
      if (res.feedbackId) navigate(feedbackPath(res.feedbackId));
      else onChange();
    } catch (err) {
      notifyError(err, question && action === 'approve' ? "Couldn't send the question to the Feedback tab" : `Couldn't ${action} it`);
      onChange();
    } finally {
      setBusy(null);
    }
  }

  return (
    <Stack gap={6}>
      {question ? (
        p.questions!.map((q) => (
          <div key={q.question}>
            <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
              {q.question}
            </Text>
            {q.options.length > 0 && (
              <List size="sm" spacing={2} withPadding>
                {q.options.map((o) => (
                  <List.Item key={o.label}>
                    {o.label}
                    {o.description && (
                      <Text span size="sm" c="dimmed">
                        {' '}
                        · {o.description}
                      </Text>
                    )}
                  </List.Item>
                ))}
              </List>
            )}
          </div>
        ))
      ) : (
        <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
          <Text span fw={600} ff="monospace" size="sm">
            {p.tool}
          </Text>
          {p.summary && p.summary !== p.tool ? `: ${p.summary}` : ''}
        </Text>
      )}
      <Group gap="xs" align="center">
        {sending ? (
          <Group gap={6} wrap="nowrap">
            <Loader size={14} />
            <Text size="sm">
              {p.decision === 'allow' ? (question ? 'Answer sent' : 'Approved') : 'Denied'} by {p.decidedBy}: waiting for {agent.machine} to pick it up (about 5 seconds).
            </Text>
          </Group>
        ) : question ? (
          <>
            {p.feedbackId ? (
              <Button component={Link} to={feedbackPath(p.feedbackId)} size="xs" leftSection={<IconMessageQuestion size={14} />}>
                Answer it on the Feedback tab
              </Button>
            ) : (
              <Button size="xs" loading={busy === 'approve'} onClick={() => void resolve('approve')} leftSection={<IconMessageQuestion size={14} />}>
                Resolve: answer on the Feedback tab
              </Button>
            )}
            <Button size="xs" variant="default" loading={busy === 'deny'} onClick={() => void resolve('deny')} leftSection={<IconX size={14} />}>
              Skip the question
            </Button>
          </>
        ) : (
          <>
            <Button size="xs" color="teal" loading={busy === 'approve'} onClick={() => void resolve('approve')} leftSection={<IconCheck size={14} />}>
              Resolve and approve
            </Button>
            <Button size="xs" variant="default" loading={busy === 'deny'} onClick={() => void resolve('deny')} leftSection={<IconX size={14} />}>
              Deny
            </Button>
          </>
        )}
        <Text size="xs" c="dimmed">
          asked <RelativeTime iso={p.at} span size="xs" />
        </Text>
      </Group>
    </Stack>
  );
}

/** For a top-level Claude Code session; shows nothing when it isn't stopped on anything. `bare`: no box of its own, inside another alert. */
export function PermissionPrompts({ agent, onChange, bare = false }: { agent: PromptAgent; onChange: () => void; bare?: boolean }) {
  if (agent.kind !== 'claude-code' || !isRunning(agent.effectiveState)) return null;
  const prompts = agent.permissions ?? [];
  if (prompts.length === 0) {
    if (agent.effectiveState !== 'waiting') return null;
    // Stopped on something this page wasn't told about: approvals are off on its PC, or it's an old agentctl.
    return (
      <Text size="sm" c="dimmed">
        Open the session to answer its prompt. To answer prompts like this from here, turn on approvals on {agent.machine}:{' '}
        <Code>agentctl install --allow-approvals</Code>{' '}
        <Anchor href="/instructions.md" target="_blank" size="sm">
          How it works
        </Anchor>
      </Text>
    );
  }
  const list = (
    <Stack gap="md">
      {prompts.map((p) => (
        <Prompt key={p.id} agent={agent} p={p} onChange={onChange} />
      ))}
      <Text size="xs" c="dimmed">
        Only the tool&apos;s name and its own description leave {agent.machine}, never the command or file. The prompt in the session stays open too: whichever is answered first wins.
      </Text>
    </Stack>
  );
  if (bare) return list;
  return (
    <Alert id="permission-prompts" color="yellow" variant="light" icon={<IconHandStop size={18} />} title={prompts.length === 1 ? 'Stopped, waiting on you' : `Stopped on ${prompts.length} prompts, waiting on you`}>
      {list}
    </Alert>
  );
}

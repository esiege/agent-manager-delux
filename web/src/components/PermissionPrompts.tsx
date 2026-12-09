// What a Claude Code session is stopped on, with buttons to resolve it from here: approve or deny
// a permission prompt, or send a question to the Feedback tab to answer. agentctl on the session's
// PC holds the prompt open for the decision (approvals must be on there).

import { MESSAGE_TTL_SECONDS, isRunning, type AgentPermission, type AgentView, type AgentctlStatusResponse } from '@agent-manager-delux/shared';
import { Alert, Anchor, Button, Code, Group, List, Loader, Stack, Text } from '@mantine/core';
import { IconCheck, IconHandStop, IconMessageQuestion, IconShieldCheck, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../lib/api';
import { notifyError } from '../lib/notify';
import { usePolling } from '../lib/usePolling';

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
    return <TurnOnApprovals machine={agent.machine} />;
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

/** An ask the PC hasn't answered in this long: its agentctl may be too old to know it. */
const NO_WORD_MS = 5 * 60_000;

/**
 * For a session stopped on a prompt this page can't see: asks its PC to turn approvals on. The PC
 * opens a window that asks whoever is there, Y or N; the site can't turn them on by itself.
 */
function TurnOnApprovals({ machine }: { machine: string }) {
  const pcs = usePolling<AgentctlStatusResponse>('approvals-pcs', (signal) => api.agentctl(signal), { intervalMs: 10_000 });
  const [busy, setBusy] = useState(false);
  const m = pcs.data?.machines.find((x) => x.kind === 'claude-code' && x.machine.toLowerCase() === machine.toLowerCase());
  const ask = m?.approvalsAsk;
  const how = (
    <Anchor href="/instructions.md" target="_blank" size="sm">
      How it works
    </Anchor>
  );

  async function askNow() {
    setBusy(true);
    try {
      await api.askApprovals(machine);
    } catch (err) {
      notifyError(err, `Couldn't ask ${machine}`);
    } finally {
      setBusy(false);
      pcs.refresh();
    }
  }

  if (m?.agentctl.approvals || ask?.status === 'on') {
    return (
      <Text size="sm" c="dimmed">
        Open the session to answer its prompt. Approvals are on for {machine}, but this session started before they were: its prompts show here once it restarts.
      </Text>
    );
  }
  if (!m || m.agentctl.messages !== true) {
    return (
      <Text size="sm" c="dimmed">
        Open the session to answer its prompt. To answer prompts like this from here, turn on approvals on {machine}: <Code>agentctl install --allow-approvals</Code> {how}
      </Text>
    );
  }
  const waiting = ask && (ask.status === 'asked' || ask.status === 'opened');
  const status = !ask
    ? null
    : ask.status === 'asked'
      ? Date.now() - Date.parse(ask.askedAt) > NO_WORD_MS
        ? `No word from ${machine} yet. Its agentctl may be older than this: update it with Update all PCs on the Keys tab.`
        : `Asked ${machine}: a window opens there at its next heartbeat.`
      : ask.status === 'opened'
        ? `A window on ${machine} asks to turn approvals on: press Y there.`
        : ask.status === 'declined'
          ? `Declined on ${machine}.`
          : (ask.reason ?? `It failed on ${machine}.`);
  return (
    <Stack gap={6}>
      <Text size="sm" c="dimmed">
        Open the session to answer its prompt, or turn on approvals on {machine} to answer prompts like this from here. A window opens there that asks first; nothing changes until someone presses Y. {how}
      </Text>
      <Group gap="xs">
        <Button size="xs" variant="light" leftSection={waiting ? <Loader size={12} /> : <IconShieldCheck size={14} />} loading={busy} disabled={Boolean(waiting)} onClick={() => void askNow()}>
          {ask && !waiting ? 'Ask again' : `Turn on approvals on ${machine}`}
        </Button>
        {status && (
          <Text size="xs" c={ask?.status === 'failed' || ask?.status === 'declined' ? 'orange' : 'dimmed'}>
            {status}
          </Text>
        )}
      </Group>
    </Stack>
  );
}
